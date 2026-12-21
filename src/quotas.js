// 名额：固定任务填一次「几个 + 每天/每周/每月」。按天开放今天起 7 天，按周、按月开放这一期和下一期。
import { beijingToday, body, idList, json, text } from './common.js';
import { attachMatches } from './matching.js';
import { loadGroupByMember, personKey } from './identity.js';
import { ensureExecutionOrders, EXECUTION_TASK_TYPE_SQL, writeOrderStepPlans } from './executions.js';
import { canRunTask, visibleWorkSql, myWorkSql, digestWorkSql } from './assignment.js';
import { placeMemberIntents } from './intents.js';

const CADENCES = new Set(['daily', 'weekly', 'monthly']);
const DAILY_OPEN_DAYS = 7;
const shiftDay = (date, offset) => new Date(Date.parse(date + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
const weekday = date => new Date(date + 'T00:00:00Z').getUTCDay();

export function quotaPeriod(cadence, today = beijingToday()) {
  if (cadence === 'daily') return { start: today, end: today, label: '今天' };
  if (cadence === 'weekly') {
    const start = shiftDay(today, -((weekday(today) + 6) % 7));
    return { start, end: shiftDay(start, 6), label: '本周' };
  }
  if (cadence === 'monthly') {
    const [year, month] = today.split('-').map(Number);
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return { start: `${today.slice(0, 8)}01`, end: `${today.slice(0, 8)}${String(last).padStart(2, '0')}`, label: '本月' };
  }
  return null;
}

export function nextQuotaPeriod(cadence, today = beijingToday()) {
  const current = quotaPeriod(cadence, today);
  if (!current) return null;
  if (cadence === 'daily') {
    const start = shiftDay(today, 1);
    return { start, end: start, label: '明天' };
  }
  if (cadence === 'weekly') {
    const start = shiftDay(current.end, 1);
    return { start, end: shiftDay(start, 6), label: '下周' };
  }
  const [year, month] = today.split('-').map(Number);
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  const last = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  const mm = String(nextMonth).padStart(2, '0');
  return { start: `${nextYear}-${mm}-01`, end: `${nextYear}-${mm}-${String(last).padStart(2, '0')}`, label: '下月' };
}

function dailyLabel(date, today) {
  const diff = Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === 2) return '后天';
  const dt = new Date(date + 'T00:00:00Z');
  return `${dt.getUTCMonth() + 1}/${dt.getUTCDate()}`;
}

// 补齐默认覆盖已开放的每一期。传了某一期的开始日，就只补那一期。
export function quotaPeriodsForFill(cadence, periodStart, today = beijingToday()) {
  const open = openQuotaPeriods(cadence, today);
  if (!open.length) return { error: 'quota_required' };
  const start = text(periodStart);
  if (!start) return { periods: open };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return { error: 'invalid_quota_period' };
  const periods = open.filter(period => period.start === start);
  if (!periods.length) return { error: 'invalid_quota_period' };
  return { periods };
}

export function openQuotaPeriods(cadence, today = beijingToday()) {
  if (cadence === 'daily') {
    return Array.from({ length: DAILY_OPEN_DAYS }, (_, offset) => {
      const start = shiftDay(today, offset);
      return { start, end: start, label: dailyLabel(start, today) };
    });
  }
  return [quotaPeriod(cadence, today), nextQuotaPeriod(cadence, today)].filter(Boolean);
}

const inPeriod = (date, period) => Boolean(date) && date >= period.start && date <= period.end;
export function beijingDateOf(value) {
  if (!value) return null;
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(text) ? text : `${text.replace(' ', 'T')}Z`;
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return null;
  return new Date(time + 8 * 3600_000).toISOString().slice(0, 10);
}

// 发评完成日优先；未完成看发评计划日；都没有时，按执行单创建日归到那一期。
// 发评日或创建日已经不在当前这一期的，不再占用名额。
export function quotaSlot(row, period) {
  if (!period) return null;
  if (row.done_on) return inPeriod(row.done_on, period) ? 'completed' : null;
  if (row.planned_date) return inPeriod(row.planned_date, period) ? 'scheduled' : null;
  return inPeriod(beijingDateOf(row.created_at), period) ? 'scheduled' : null;
}

export function tallyQuota(rows, period) {
  let completed = 0;
  let scheduled = 0;
  for (const row of rows || []) {
    const slot = quotaSlot(row, period);
    if (slot === 'completed') completed += 1;
    else if (slot === 'scheduled') scheduled += 1;
  }
  return { completed, scheduled, occupied: completed + scheduled };
}

const byShopName = (a, b) => (a.shop_name || '').localeCompare(b.shop_name || '', 'zh') || a.task_code.localeCompare(b.task_code);

function quotaSeat(task, rows, period, headcount) {
  const occupied = tallyQuota(rows, period).occupied;
  const gap = Math.max(0, headcount - occupied);
  if (!gap) return null;
  return {
    task_code: task.task_code,
    title: task.title,
    shop_id: task.shop_id || null,
    shop_name: task.shop_name || null,
    owner_admin_id: task.owner_admin_id ?? null,
    owner_name: task.owner_name || null,
    assignee_admin_id: task.assignee_admin_id || null,
    assignee_name: task.assignee_name || null,
    task_type: task.task_type === 'offline' ? 'offline' : 'online',
    voucher_default: Boolean(Number(task.voucher_default)),
    cadence: task.quota_cadence,
    headcount,
    occupied,
    gap,
    period_start: period.start,
    period_end: period.end,
    period_label: period.label
  };
}

// 今天的待排人：按天的今天还缺，再加上明天还缺（明天发评要今天排人）。
// 按周最后两天、按月最后三天还缺的也算进今天。其余按周、按月放在 later，不占今天的件数。
// 昨天没排上的只记有几家，不生成待办。
export function homeQuotaBoard(tasks, reviewsByTask = new Map(), today = beijingToday()) {
  const yesterday = shiftDay(today, -1);
  const tomorrow = shiftDay(today, 1);
  const weekDay = weekday(today);
  const weekUrgent = weekDay === 0 || weekDay === 6;
  const month = quotaPeriod('monthly', today);
  const monthUrgent = Boolean(month) && today >= shiftDay(month.end, -2);
  const todaySeats = [];
  const tomorrowSeats = [];
  const later = [];
  const missedShops = new Set();
  for (const task of tasks || []) {
    const headcount = Number(task.headcount);
    if (!Number.isInteger(headcount) || headcount <= 0) continue;
    if (!openQuotaPeriods(task.quota_cadence, today).length) continue;
    const rows = reviewsByTask.get(task.id) || reviewsByTask.get(Number(task.id)) || [];
    if (task.quota_cadence === 'daily') {
      const born = beijingDateOf(task.created_at);
      const yesterdayGap = Math.max(0, headcount - tallyQuota(rows, { start: yesterday, end: yesterday }).occupied);
      if (yesterdayGap > 0 && (!born || born <= yesterday)) missedShops.add(task.shop_id || `task:${task.task_code}`);
      const todaySeat = quotaSeat(task, rows, { start: today, end: today, label: '今天' }, headcount);
      if (todaySeat) todaySeats.push(todaySeat);
      const tomorrowSeat = quotaSeat(task, rows, { start: tomorrow, end: tomorrow, label: '明天' }, headcount);
      if (tomorrowSeat) {
        tomorrowSeats.push(tomorrowSeat);
        todaySeats.push(tomorrowSeat);
      }
      continue;
    }
    const current = quotaPeriod(task.quota_cadence, today);
    const urgent = task.quota_cadence === 'weekly' ? weekUrgent : monthUrgent;
    const seat = quotaSeat(task, rows, current, headcount);
    if (!seat) continue;
    if (urgent) todaySeats.push(seat);
    else later.push(seat);
  }
  todaySeats.sort((a, b) => a.period_start.localeCompare(b.period_start) || byShopName(a, b));
  tomorrowSeats.sort(byShopName);
  later.sort(byShopName);
  return { today: todaySeats, tomorrow: tomorrowSeats, later, missed_yesterday: missedShops.size };
}

let headcountReady = false;
export async function ensureTaskHeadcount(env) {
  if (headcountReady) return;
  const cols = await env.DB.prepare('PRAGMA table_info(tasks)').all();
  const names = new Set((cols.results || []).map(col => col.name));
  if (!names.has('headcount')) await env.DB.prepare('ALTER TABLE tasks ADD COLUMN headcount INTEGER').run();
  if (!names.has('quota_cadence')) await env.DB.prepare('ALTER TABLE tasks ADD COLUMN quota_cadence TEXT').run();
  headcountReady = true;
}

const hasConflict = row => (row.match?.tags || []).some(tag => tag.level === 'conflict');
const requirementIds = value => {
  try {
    const list = JSON.parse(value || '[]');
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
};

async function visibleTask(env, taskCode, admin) {
  await ensureTaskHeadcount(env);
  const task = await env.DB.prepare(`SELECT t.id, t.task_code, t.title, t.status, t.owner_admin_id, t.assignee_admin_id, t.headcount, t.quota_cadence, t.voucher_default, t.requirement_ids, ${EXECUTION_TASK_TYPE_SQL} AS task_type FROM tasks t WHERE t.task_code = ?`).bind(taskCode).first();
  if (!task) return { error: json({ error: 'task_not_found' }, 404) };
  if (!canRunTask(admin, task)) return { error: json({ error: 'admin_forbidden' }, 403) };
  return { task };
}

const CANDIDATE_SQL = `SELECT r.id, r.task_id, r.member_id, r.created_at,
  pa.id AS platform_account_id, pa.vip_level, pa.review_status, ra.rejected_at,
  eo.id AS execution_order_id,
  t.requirement_ids, t.shop_id, s.name AS shop_name, s.dianping_shop_id AS shop_dianping_id, s.industry_id AS shop_industry_id
  FROM task_registrations r
  JOIN tasks t ON t.id = r.task_id
  LEFT JOIN shops s ON s.id = t.shop_id
  JOIN registration_accounts ra ON ra.registration_id = r.id
  JOIN platform_accounts pa ON pa.id = ra.platform_account_id
  LEFT JOIN execution_orders eo ON eo.task_id = r.task_id AND eo.platform_account_id = pa.id AND eo.status <> 'cancelled'`;

function pickFill(rows, gap, oneAccount, alreadySelectedMembers, groupByMember = new Map()) {
  const open = rows.filter(row => row.platform_account_id && !row.execution_order_id && !row.rejected_at);
  const conflicts = open.filter(hasConflict);
  const clean = open.filter(row => !hasConflict(row)).sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0) || String(a.created_at).localeCompare(String(b.created_at)));
  const picked = [];
  const seenMembers = new Set([...alreadySelectedMembers].map(id => personKey(id, groupByMember)));
  for (const row of clean) {
    if (picked.length >= gap) break;
    const key = personKey(row.member_id, groupByMember);
    if (oneAccount && seenMembers.has(key)) continue;
    picked.push(row);
    seenMembers.add(key);
  }
  return { picked, skipped_conflict: conflicts.length };
}

export async function loadReviewRows(env, taskIds) {
  if (!taskIds.length) return [];
  await ensureExecutionOrders(env);
  const { results } = await env.DB.prepare(`SELECT e.id, e.task_id, e.created_at, st.done_on, st.planned_date
    FROM execution_orders e
    LEFT JOIN execution_steps st ON st.order_id = e.id AND st.step = 'review'
    WHERE e.status <> 'cancelled' AND e.task_id IN (SELECT value FROM json_each(?))`).bind(idList(taskIds)).all();
  return results;
}

export async function loadHomeQuotaBoard(env, admin, mine, today = beijingToday()) {
  await ensureTaskHeadcount(env);
  const work = mine ? myWorkSql(admin.id) : { sql: '', params: [] };
  const scope = work.sql ? ` AND ${work.sql}` : '';
  const params = work.params;
  const { results: tasks } = await env.DB.prepare(`SELECT t.id, t.task_code, t.title, t.content, t.shop_id, t.headcount, t.quota_cadence, t.created_at, t.voucher_default,
      t.owner_admin_id, t.assignee_admin_id, ${EXECUTION_TASK_TYPE_SQL} AS task_type,
      s.name AS shop_name, COALESCE(a.display_name, a.username) AS owner_name, COALESCE(asg.display_name, asg.username) AS assignee_name
    FROM tasks t
    LEFT JOIN shops s ON s.id = t.shop_id
    LEFT JOIN admins a ON a.id = t.owner_admin_id
    LEFT JOIN admins asg ON asg.id = t.assignee_admin_id
    WHERE t.status = 'active' AND t.headcount > 0 AND t.quota_cadence IS NOT NULL${scope}`).bind(...params).all();
  const reviews = await loadReviewRows(env, tasks.map(task => task.id));
  const byTask = new Map();
  for (const row of reviews) {
    const taskId = Number(row.task_id);
    if (!byTask.has(taskId)) byTask.set(taskId, []);
    byTask.get(taskId).push(row);
  }
  return homeQuotaBoard(tasks, byTask, today);
}

// 新执行单从最早还有空位的已开放日期开始排。都满了也不拒绝，全部落到最后一个已开放日期。
export function reviewDatesForNewOrders(rows, cadence, headcount, count, today = beijingToday()) {
  const periods = openQuotaPeriods(cadence, today);
  if (headcount == null || !periods.length || count <= 0) return [];
  const remaining = periods.map(period => Math.max(0, Number(headcount) - tallyQuota(rows, period).occupied));
  const dates = [];
  for (let index = 0; index < count; index += 1) {
    let slot = remaining.findIndex(gap => gap > 0);
    if (slot < 0) slot = periods.length - 1;
    const start = periods[slot].start;
    dates.push(start < today ? today : start);
    if (remaining[slot] > 0) remaining[slot] -= 1;
  }
  return dates;
}

const REVIEW_PLAN_SQL = `INSERT INTO execution_steps (order_id, step, planned_date, updated_by, updated_at)
  VALUES (?, 'review', ?, ?, CURRENT_TIMESTAMP)
  ON CONFLICT(order_id, step) DO UPDATE SET planned_date = excluded.planned_date, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP
  WHERE execution_steps.done_on IS NULL`;

// created: [{ task_id, order_id }]，按批准顺序。没设名额或周期的任务不写发评日期。
export async function assignOpenReviewDates(env, adminId, created) {
  if (!created.length) return { placed_later: 0 };
  await ensureExecutionOrders(env);
  await ensureTaskHeadcount(env);
  const taskIds = [...new Set(created.map(item => item.task_id))];
  const { results: tasks } = await env.DB.prepare(`SELECT id, headcount, quota_cadence FROM tasks WHERE id IN (SELECT value FROM json_each(?))`).bind(idList(taskIds)).all();
  const taskById = new Map(tasks.map(task => [task.id, task]));
  const today = beijingToday();
  const statements = [];
  let placedLater = 0;
  for (const taskId of taskIds) {
    const task = taskById.get(taskId);
    const orderIds = created.filter(item => item.task_id === taskId).map(item => item.order_id);
    if (!task || task.headcount == null || !openQuotaPeriods(task.quota_cadence).length) continue;
    const fresh = new Set(orderIds.map(Number));
    const existing = (await loadReviewRows(env, [taskId])).filter(row => !fresh.has(Number(row.id)));
    const dates = reviewDatesForNewOrders(existing, task.quota_cadence, Number(task.headcount), orderIds.length, today);
    orderIds.forEach((orderId, index) => {
      if (dates[index] > today) placedLater += 1;
      statements.push(env.DB.prepare(REVIEW_PLAN_SQL).bind(orderId, dates[index], adminId));
    });
  }
  if (statements.length) await env.DB.batch(statements);
  return { placed_later: placedLater };
}

export async function taskListQuota(env, tasks) {
  const ids = tasks.map(task => task.id);
  const registrants = new Map();
  const gaps = new Map();
  if (!ids.length) return { registrants, gaps };
  const { results } = await env.DB.prepare(`SELECT task_id, COUNT(DISTINCT member_id) AS registrant_count
    FROM task_registrations WHERE task_id IN (SELECT value FROM json_each(?)) GROUP BY task_id`).bind(idList(ids)).all();
  for (const row of results) registrants.set(row.task_id, Number(row.registrant_count));
  const measured = tasks.filter(task => task.status === 'active' && task.headcount != null && openQuotaPeriods(task.quota_cadence).length);
  const reviews = await loadReviewRows(env, measured.map(task => task.id));
  const byTask = new Map();
  for (const row of reviews) {
    if (!byTask.has(row.task_id)) byTask.set(row.task_id, []);
    byTask.get(row.task_id).push(row);
  }
  for (const task of measured) {
    const openGap = openQuotaPeriods(task.quota_cadence).reduce((sum, period) => sum + Math.max(0, Number(task.headcount) - tallyQuota(byTask.get(task.id) || [], period).occupied), 0);
    gaps.set(task.id, openGap);
  }
  return { registrants, gaps };
}

function periodSnapshot(rows, period, headcount) {
  if (!period) return { period: null, counts: { completed: null, scheduled: null, occupied: null }, gap: null, over: 0 };
  const counts = tallyQuota(rows, period);
  return { period, counts, gap: Math.max(0, headcount - counts.occupied), over: Math.max(0, counts.occupied - headcount) };
}

function quotaView(task, rows) {
  const headcount = task.headcount == null ? null : Number(task.headcount);
  const periods = headcount == null ? [] : openQuotaPeriods(task.quota_cadence).map(period => periodSnapshot(rows, period, headcount));
  return { headcount, periods };
}

function splitFillAcross(rows, gaps, oneAccount, selectedMembers, groupByMember = new Map()) {
  let pool = rows;
  const seen = new Set(selectedMembers);
  let skipped = 0;
  const groups = gaps.map((gap, index) => {
    const pick = pickFill(pool, gap || 0, oneAccount, seen, groupByMember);
    if (index === 0) skipped = pick.skipped_conflict;
    const used = new Set(pick.picked.map(row => row.platform_account_id));
    for (const row of pick.picked) seen.add(row.member_id);
    pool = pool.filter(row => !used.has(row.platform_account_id));
    return pick.picked;
  });
  return { groups, skipped_conflict: skipped };
}

export async function filterPlazaTasks(env, tasks) {
  await ensureTaskHeadcount(env);
  const measured = tasks.filter(task => task.headcount != null && Number(task.headcount) > 0 && quotaPeriod(task.quota_cadence));
  const rows = await loadReviewRows(env, measured.map(task => task.id));
  const byTask = new Map();
  for (const row of rows) {
    if (!byTask.has(row.task_id)) byTask.set(row.task_id, []);
    byTask.get(row.task_id).push(row);
  }
  return tasks.filter(task => {
    const headcount = task.headcount == null ? null : Number(task.headcount);
    if (headcount === 0) return false;
    const periods = openQuotaPeriods(task.quota_cadence);
    if (headcount == null || !periods.length) return true;
    const rows = byTask.get(task.id) || [];
    return periods.some(period => tallyQuota(rows, period).occupied < headcount);
  });
}

export async function listQuotas(env, admin, taskCode = null, { digest = false } = {}) {
  await ensureTaskHeadcount(env);
  await ensureExecutionOrders(env);
  const work = digest ? digestWorkSql(admin) : (admin.isSuper ? { sql: '', params: [] } : visibleWorkSql(admin.id));
  const scope = work.sql ? ` AND ${work.sql}` : '';
  const params = [...work.params];
  if (taskCode) params.push(taskCode);
    const { results: tasks } = await env.DB.prepare(`SELECT t.id, t.task_code, t.title, t.status, t.headcount, t.quota_cadence, t.requirement_ids, t.plaza_visible, s.name AS shop_name
      FROM tasks t LEFT JOIN shops s ON s.id = t.shop_id
      WHERE t.status = 'active'${scope}${taskCode ? ' AND t.task_code = ?' : ''} ORDER BY t.id DESC`).bind(...params).all();
    const ids = tasks.map(task => task.id);
    let candidates = [];
    const seatedByTask = new Map();
    if (ids.length) {
      const { results } = await env.DB.prepare(`${CANDIDATE_SQL} WHERE t.id IN (SELECT value FROM json_each(?))`).bind(idList(ids)).all();
      candidates = results;
      await attachMatches(env, candidates, admin);
      const { results: seated } = await env.DB.prepare("SELECT task_id, member_id FROM execution_orders WHERE status <> 'cancelled' AND task_id IN (SELECT value FROM json_each(?))").bind(idList(ids)).all();
      for (const row of seated) {
        if (!seatedByTask.has(row.task_id)) seatedByTask.set(row.task_id, new Set());
        seatedByTask.get(row.task_id).add(row.member_id);
      }
    }
    const groupByMember = await loadGroupByMember(env, [
      ...candidates.map(row => row.member_id),
      ...[...seatedByTask.values()].flatMap(set => [...set])
    ]);
    const byTask = new Map();
    for (const row of candidates) {
      if (!byTask.has(row.task_id)) byTask.set(row.task_id, []);
      byTask.get(row.task_id).push(row);
    }
    const reviews = await loadReviewRows(env, ids);
    const reviewsByTask = new Map();
    for (const row of reviews) {
      if (!reviewsByTask.has(row.task_id)) reviewsByTask.set(row.task_id, []);
      reviewsByTask.get(row.task_id).push(row);
    }
    const view = tasks.map(task => {
      const { headcount, periods } = quotaView(task, reviewsByTask.get(task.id) || []);
      const rows = byTask.get(task.id) || [];
      const oneAccount = requirementIds(task.requirement_ids).includes('one_person_one_account');
      const selectedMembers = seatedByTask.get(task.id) || new Set();
      const planned = periods.length ? splitFillAcross(rows, periods.map(item => item.gap), oneAccount, selectedMembers, groupByMember) : { groups: [] };
      const fillable = planned.groups.reduce((sum, group) => sum + group.length, 0);
      const current = periods[0] || periodSnapshot(rows, null, 0);
      const next = periods[1] || periodSnapshot(rows, null, 0);
      const laterGap = periods.length > 1 ? periods.slice(1).reduce((sum, item) => sum + item.gap, 0) : null;
      const openGap = periods.reduce((sum, item) => sum + (item.gap || 0), 0);
      return {
        task_code: task.task_code, title: task.title, status: task.status, shop_name: task.shop_name || null,
        headcount, cadence: task.quota_cadence || null, plaza_visible: Boolean(task.plaza_visible),
        period_start: current.period?.start || null, period_end: current.period?.end || null, period_label: current.period?.label || null,
        completed: current.counts.completed, scheduled: current.counts.scheduled, occupied: current.counts.occupied, selected: current.counts.occupied || 0,
        gap: current.gap, over: current.over,
        next_period_start: next.period?.start || null, next_period_end: next.period?.end || null, next_period_label: next.period?.label || null,
        next_completed: next.counts.completed, next_scheduled: next.counts.scheduled, next_occupied: next.counts.occupied,
        next_gap: next.gap, next_over: next.over, later_gap: laterGap, fillable,
        periods: periods.map(item => ({
          start: item.period.start, end: item.period.end, label: item.period.label,
          completed: item.counts.completed, scheduled: item.counts.scheduled, occupied: item.counts.occupied,
          gap: item.gap, over: item.over
        })),
        open_gap: periods.length ? openGap : null
      };
    }).sort((a, b) => (b.open_gap ?? -1) - (a.open_gap ?? -1) || a.task_code.localeCompare(b.task_code));
  return view;
}

export async function handleQuotaRoutes(request, env, url, path, admin) {
  if (!admin) return null;
  await ensureTaskHeadcount(env);
  if (request.method === 'GET' && path === '/api/admin/quotas') {
    const only = url.searchParams.get('task_code');
    if (only && !/^[A-Za-z0-9]{6}$/.test(only)) return json({ error: 'task_not_found' }, 404);
    return json({ tasks: await listQuotas(env, admin, only) });
  }

  const match = path.match(/^\/api\/admin\/tasks\/([A-Za-z0-9]{6})\/quota(\/fill)?$/);
  if (!match) return null;
  const found = await visibleTask(env, match[1], admin);
  if (found.error) return found.error;
  const task = found.task;

  if (request.method === 'PUT' && !match[2]) {
    const input = await body(request);
    if (input.headcount === null || input.headcount === '') {
      await env.DB.prepare('UPDATE tasks SET headcount = NULL, quota_cadence = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(task.id).run();
      return json({ headcount: null, cadence: null });
    }
    const headcount = Number(input.headcount);
    const cadence = input.cadence;
    if (!Number.isInteger(headcount) || headcount < 0 || headcount > 500 || !CADENCES.has(cadence)) return json({ error: 'invalid_quota' }, 400);
    await env.DB.prepare('UPDATE tasks SET headcount = ?, quota_cadence = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(headcount, cadence, task.id).run();
    return json({ headcount, cadence });
  }

  if (request.method === 'POST' && match[2] === '/fill') {
    const input = await body(request);
    if (task.headcount == null) return json({ error: 'quota_required' }, 400);
    const picked = quotaPeriodsForFill(task.quota_cadence, input.period_start);
    if (picked.error) return json({ error: picked.error }, 400);
    const periods = picked.periods;
    await ensureExecutionOrders(env);
    const beforeRows = await loadReviewRows(env, [task.id]);
    const before = periods.map(period => tallyQuota(beforeRows, period));
    const headcount = Number(task.headcount);
    const gaps = before.map(counts => Math.max(0, headcount - counts.occupied));
    const { results } = await env.DB.prepare(`${CANDIDATE_SQL} WHERE t.id = ?`).bind(task.id).all();
    await attachMatches(env, results, admin);
    const oneAccount = requirementIds(task.requirement_ids).includes('one_person_one_account');
    const seated = await env.DB.prepare("SELECT member_id FROM execution_orders WHERE task_id = ? AND status <> 'cancelled'").bind(task.id).all();
    const selectedMembers = new Set((seated.results || []).map(row => row.member_id));
    const groupByMember = await loadGroupByMember(env, [...results.map(row => row.member_id), ...selectedMembers]);
    const { groups, skipped_conflict } = splitFillAcross(results, gaps, oneAccount, selectedMembers, groupByMember);
    const voucher = task.voucher_default ? 1 : 0;
    const today = beijingToday();
    const place = async (picked, plannedDate) => {
      if (!picked.length) return;
      await env.DB.batch(picked.flatMap(row => [
        env.DB.prepare(`INSERT OR IGNORE INTO execution_orders (task_id, member_id, platform_account_id, registration_id, voucher_required, current_step)
          VALUES (?, ?, ?, ?, ?, 'dispatch')`).bind(task.id, row.member_id, row.platform_account_id, row.id, voucher),
        env.DB.prepare('UPDATE registration_accounts SET rejected_at = NULL WHERE registration_id = ? AND platform_account_id = ?').bind(row.id, row.platform_account_id)
      ]));
      const { results: orders } = await env.DB.prepare(`SELECT id FROM execution_orders
        WHERE task_id = ? AND status <> 'cancelled' AND platform_account_id IN (SELECT value FROM json_each(?))`).bind(task.id, idList(picked.map(row => row.platform_account_id))).all();
      if (orders.length) {
        await writeOrderStepPlans(env, admin.id, orders.map(order => ({
          id: order.id, task_type: task.task_type, voucher_required: voucher, review_date: plannedDate, visit_date: ''
        })));
      }
      for (const memberId of new Set(picked.map(row => row.member_id))) await placeMemberIntents(env, task.id, memberId);
    };
    for (let index = 0; index < groups.length; index += 1) {
      const start = periods[index].start;
      await place(groups[index], start < today ? today : start);
    }
    const afterRows = await loadReviewRows(env, [task.id]);
    const createdEach = periods.map((period, index) => Math.max(0, tallyQuota(afterRows, period).occupied - before[index].occupied));
    const createdNow = createdEach[0] || 0;
    const createdLater = createdEach.slice(1).reduce((sum, count) => sum + count, 0);
    const afterNext = periods[1] ? tallyQuota(afterRows, periods[1]) : null;
    return json({
      created: createdNow + createdLater,
      created_next: createdLater,
      skipped_conflict,
      selected: tallyQuota(afterRows, periods[0]).occupied,
      gap: Math.max(0, headcount - tallyQuota(afterRows, periods[0]).occupied),
      next_selected: afterNext ? afterNext.occupied : 0,
      next_gap: afterNext ? Math.max(0, headcount - afterNext.occupied) : null
    });
  }
  return null;
}
