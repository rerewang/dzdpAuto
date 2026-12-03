import { beijingToday, body, isValidDate, json } from './common.js';
import { EXECUTION_TASK_TYPE_SQL } from './executions.js';

const validDate = value => typeof value === 'string' && isValidDate(value);
const shiftDay = (date, offset) => new Date(Date.parse(date + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
const weekday = date => new Date(date + 'T00:00:00Z').getUTCDay();
const monday = date => shiftDay(date, -((weekday(date) + 6) % 7));

export function summarizeSchedule(goal, days, counts) {
  const activeDays = days.filter(date => date >= goal.start_on && (!goal.end_on || date <= goal.end_on));
  const buckets = (goal.cadence === 'daily' ? activeDays.filter(date => goal.include_weekends || ![0, 6].includes(weekday(date))).map(date => [date]) : [activeDays])
    .filter(dates => dates.length)
    .map(dates => {
      const completed = dates.reduce((sum, date) => sum + (counts?.get(date)?.completed || 0), 0);
      const scheduled = dates.reduce((sum, date) => sum + (counts?.get(date)?.scheduled || 0), 0);
      return { date: dates[0], target: goal.quantity, completed, scheduled,
        missing: Math.max(0, goal.quantity - completed - scheduled),
        remaining: Math.max(0, goal.quantity - completed) };
    });
  const totals = { target: 0, completed: 0, scheduled: 0, missing: 0, remaining: 0 };
  for (const bucket of buckets) for (const key of Object.keys(totals)) totals[key] += bucket[key];
  return { ...totals, buckets, unplanned: counts?.get(null)?.scheduled || 0 };
}

export async function handleTaskSchedule(request, env, url, path, admin) {
  const match = path.match(/^\/api\/admin\/tasks\/([A-Za-z0-9]{6})\/schedule-goal$/);
  if (match && ['GET', 'PUT'].includes(request.method)) {
    const task = await env.DB.prepare(`SELECT t.id, t.owner_admin_id, ${EXECUTION_TASK_TYPE_SQL} AS task_type FROM tasks t WHERE t.task_code = ?`).bind(match[1]).first();
    if (!task) return json({ error: 'task_not_found' }, 404);
    if (!admin.isSuper && Number(task.owner_admin_id) !== Number(admin.id)) return json({ error: 'admin_forbidden' }, 403);
    if (request.method === 'GET') {
      const goal = await env.DB.prepare('SELECT cadence, quantity, step, start_on, end_on, include_weekends FROM task_schedule_goals WHERE task_id = ?').bind(task.id).first();
      return json({ goal, can_visit: task.task_type === 'offline' });
    }
    const input = await body(request);
    if (input.cadence === 'off') {
      await env.DB.prepare('DELETE FROM task_schedule_goals WHERE task_id = ?').bind(task.id).run();
      return json({ goal: null });
    }
    const { cadence, quantity, step, start_on, include_weekends = true } = input;
    const end_on = input.end_on || null;
    if (!['daily', 'weekly'].includes(cadence) || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000 ||
        !['review', 'visit'].includes(step) || (step === 'visit' && task.task_type !== 'offline') ||
        !validDate(start_on) || (end_on !== null && (!validDate(end_on) || end_on < start_on)) || typeof include_weekends !== 'boolean') {
      return json({ error: 'invalid_schedule_goal' }, 400);
    }
    const goal = { cadence, quantity, step, start_on, end_on, include_weekends: Number(include_weekends) };
    await env.DB.prepare(`INSERT INTO task_schedule_goals (task_id, cadence, quantity, step, start_on, end_on, include_weekends)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET cadence=excluded.cadence, quantity=excluded.quantity,
      step=excluded.step, start_on=excluded.start_on, end_on=excluded.end_on, include_weekends=excluded.include_weekends`)
      .bind(task.id, cadence, quantity, step, start_on, end_on, goal.include_weekends).run();
    return json({ goal });
  }

  if (path !== '/api/admin/schedule' || request.method !== 'GET') return null;
  const day = url.searchParams.get('week') ?? beijingToday();
  if (!validDate(day) || day < '1900-01-01' || day > '9998-12-31') return json({ error: 'invalid_date' }, 400);
  const start = monday(day), end = shiftDay(start, 6);
  const days = Array.from({ length: 7 }, (_, index) => shiftDay(start, index));
  const scope = admin.isSuper ? '' : ' AND t.owner_admin_id = ?';
  const params = admin.isSuper ? [] : [admin.id];
  const goals = await env.DB.prepare(`SELECT g.*, t.task_code, t.title, t.status, t.shop_id, s.name AS shop_name
    FROM task_schedule_goals g JOIN tasks t ON t.id = g.task_id LEFT JOIN shops s ON s.id = t.shop_id
    WHERE g.start_on <= ? AND (g.end_on IS NULL OR g.end_on >= ?)
      AND (g.step = 'review' OR ${EXECUTION_TASK_TYPE_SQL} = 'offline')${scope}`).bind(end, start, ...params).all();
  const { results } = await env.DB.prepare(`SELECT e.task_id, COALESCE(st.done_on, st.planned_date) AS date,
    SUM(CASE WHEN st.done_on IS NOT NULL THEN 1 ELSE 0 END) AS completed,
    SUM(CASE WHEN st.done_on IS NULL THEN 1 ELSE 0 END) AS scheduled
    FROM task_schedule_goals g JOIN tasks t ON t.id = g.task_id JOIN execution_orders e ON e.task_id = t.id
    LEFT JOIN execution_steps st ON st.order_id = e.id AND st.step = g.step
    WHERE g.start_on <= ? AND (g.end_on IS NULL OR g.end_on >= ?)${scope}
      AND e.status IN ('pending', 'completed') AND (e.status = 'pending' OR st.done_on IS NOT NULL)
      AND (COALESCE(st.done_on, st.planned_date) BETWEEN ? AND ? OR COALESCE(st.done_on, st.planned_date) IS NULL)
    GROUP BY e.task_id, date`).bind(end, start, ...params, start, end).all();
  const byTask = new Map();
  for (const row of results) {
    if (!byTask.has(row.task_id)) byTask.set(row.task_id, new Map());
    byTask.get(row.task_id).set(row.date, row);
  }
  const tasks = goals.results.map(({ task_id, ...goal }) => ({ ...goal, ...summarizeSchedule(goal, days, byTask.get(task_id)) }))
    .filter(task => task.target > 0).sort((a, b) => b.missing - a.missing || a.task_code.localeCompare(b.task_code));
  return json({ start, end, tasks });
}
