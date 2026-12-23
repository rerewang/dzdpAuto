// 运营主页：今天的安排有没有做完，以及今天实际做完了什么（结算单独列出）。
// 待办不新造状态，从执行单当前步骤的计划日期和完成日期推导。便签只属于当前管理员。
import { json, body, text, idList, isValidDate, beijingToday } from './common.js';
import { ensureExecutionOrders, EXECUTION_SELECT, attachSteps, STEP_LABELS, EXECUTION_TASK_TYPE_SQL } from './executions.js';
import { loadHomeQuotaBoard, homeQuotaBoard, loadReviewRows } from './quotas.js';
import { ensureAssignmentSchema, myWorkSql, readAssignee, summarizeDelegated } from './assignment.js';
import { listOpenIntents } from './intents.js';

const NOTE_MAX = 200;
const STEP_RANK = { dispatch: 0, prepare: 1, redeem: 2, visit: 2, review: 3, accept: 4, settle: 5 };

let notesReady = false;
export async function ensureOperatorNotes(env) {
  if (notesReady) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS operator_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    shop_id INTEGER,
    task_id INTEGER,
    due_on TEXT NOT NULL,
    done_on TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (admin_id) REFERENCES admins(id)
  )`).run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS operator_notes_admin_due ON operator_notes(admin_id, due_on)').run();
  const noteCols = await env.DB.prepare('PRAGMA table_info(operator_notes)').all();
  if (!(noteCols.results || []).some(col => col.name === 'assignee_admin_id')) {
    await env.DB.prepare('ALTER TABLE operator_notes ADD COLUMN assignee_admin_id INTEGER').run();
  }
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS operator_notes_assignee_due ON operator_notes(assignee_admin_id, due_on)').run();
  notesReady = true;
}

const furthestStep = steps => steps.reduce((best, item) => (STEP_RANK[item.step] ?? 0) > (STEP_RANK[best.step] ?? 0) ? item : best);
const byOpen = (a, b) => Number(b.overdue) - Number(a.overdue) || (a.planned_date || '9999-99-99').localeCompare(b.planned_date || '9999-99-99') || (a.shop_name || '').localeCompare(b.shop_name || '') || a.id - b.id;
const byDone = (a, b) => Number(b.kind === 'settle') - Number(a.kind === 'settle') || String(b.done_on).localeCompare(String(a.done_on)) || a.id - b.id;

function currentStep(order) {
  const steps = order.steps || [];
  return steps.find(step => step.step === order.current_step) || steps.find(step => !step.done_on);
}

function openItem(order, current) {
  return {
    ...orderBrief(order),
    kind: 'open',
    step: current.step,
    step_label: current.label || STEP_LABELS[current.step] || current.step,
    planned_date: current.planned_date,
    overdue: false,
    note: order.note || '',
    settle_amount: order.settle_amount ?? null,
    task_settle_amount: order.task_settle_amount ?? null,
    settle_note: order.settle_note || ''
  };
}

function visitDateOf(order) {
  const visit = (order.steps || []).find(item => item.step === 'visit');
  return visit?.planned_date || visit?.done_on || null;
}

function orderBrief(order) {
  return {
    id: order.id,
    task_code: order.task_code,
    title: order.title,
    shop_id: order.shop_id || null,
    shop_name: order.shop_name || null,
    member_id: order.member_id,
    member_code: order.member_code,
    wechat_nickname: order.wechat_nickname || null,
    owner_admin_id: order.owner_admin_id ?? null,
    owner_name: order.owner_display_name || order.owner_username || null,
    assignee_admin_id: order.assignee_admin_id || null,
    assignee_name: order.assignee_name || null,
    visit_date: visitDateOf(order)
  };
}

// 一张执行单今天最多贡献一条「还没做完」和一条「做完了」。
// 安排 = 当前步骤计划在今天的 + 计划在今天且今天做完的（每单算一件）。昨天或更早做完的不进今天。逾期另计，不加进安排。
// 当前步骤是派单或结算、还没写日期的，也进今天的待办；不算进没写日期。计划在今天之后的不进今天。
export function classifyDay(orders, today) {
  const open = [];
  const done = [];
  let unplanned = 0;
  for (const order of orders) {
    const steps = order.steps || [];
    const todayDone = steps.filter(step => step.done_on === today);
    const plannedDone = steps.filter(step => step.planned_date === today && step.done_on === today);
    const settleStep = steps.find(step => step.step === 'settle');
    const settledToday = order.settled_on === today || settleStep?.done_on === today;
    if (order.status === 'pending') {
      const current = steps.find(step => step.step === order.current_step) || steps.find(step => !step.done_on);
      const listedWithoutDate = current && !current.done_on && (current.step === 'dispatch' || current.step === 'settle');
      if (!current || current.done_on || (!current.planned_date && !listedWithoutDate)) unplanned += 1;
      else if ((listedWithoutDate && !current.planned_date) || current.planned_date <= today) {
        open.push({
          ...orderBrief(order),
          kind: 'open',
          step: current.step,
          step_label: current.label || STEP_LABELS[current.step] || current.step,
          planned_date: current.planned_date,
          overdue: !!current.planned_date && current.planned_date < today,
          settle_amount: order.settle_amount ?? null,
          task_settle_amount: order.task_settle_amount ?? null,
          settle_note: order.settle_note || ''
        });
      }
    }
    if (settledToday) {
      done.push({
        ...orderBrief(order),
        kind: 'settle',
        step: 'settle',
        step_label: '结算',
        done_on: order.settled_on || settleStep?.done_on || today,
        included: todayDone.filter(step => step.step !== 'settle').map(step => step.label || STEP_LABELS[step.step]),
        settle_amount: order.settle_amount ?? null,
        settle_note: order.settle_note || '',
        counts_as_plan: plannedDone.length > 0
      });
    } else if (todayDone.length || plannedDone.length) {
      const pool = todayDone.length ? todayDone : plannedDone;
      const furthest = furthestStep(pool);
      const rank = STEP_RANK[furthest.step] ?? 0;
      done.push({
        ...orderBrief(order),
        kind: 'step',
        step: furthest.step,
        step_label: furthest.label || STEP_LABELS[furthest.step] || furthest.step,
        done_on: furthest.done_on,
        included: pool.filter(step => step !== furthest && (STEP_RANK[step.step] ?? 0) < rank).map(step => step.label || STEP_LABELS[step.step]),
        settle_amount: null,
        settle_note: '',
        counts_as_plan: plannedDone.length > 0
      });
    }
  }
  open.sort(byOpen);
  done.sort(byDone);
  const remaining = open.filter(item => !item.overdue).length;
  const finished = done.filter(item => item.counts_as_plan).length;
  const settled = done.filter(item => item.kind === 'settle');
  const amountRows = settled.filter(item => item.settle_amount != null);
  return {
    open,
    done,
    summary: {
      planned: remaining + finished,
      done: finished,
      remaining,
      overdue: open.filter(item => item.overdue).length,
      unplanned,
      settled_count: settled.length,
      settled_amount: amountRows.length ? Math.round(amountRows.reduce((sum, item) => sum + Number(item.settle_amount), 0) * 100) / 100 : null
    }
  };
}

// 明天：还没做完、且有步骤计划在明天的才出现。上一步没做完也算进待办，展示计划在明天的那一步。
// 计划在明天但今天已经做完的留在今天，不进明天。完成日就是明天的，完成区每张单只留最后一步。
export function classifyTomorrow(orders, tomorrow) {
  const open = [];
  const done = [];
  for (const order of orders) {
    const planned = (order.steps || []).filter(step => step.planned_date === tomorrow);
    if (!planned.length) continue;
    const unfinished = planned.filter(step => !step.done_on).sort((a, b) => (STEP_RANK[a.step] ?? 0) - (STEP_RANK[b.step] ?? 0));
    if (order.status === 'pending' && unfinished.length) {
      const target = unfinished[0];
      const current = currentStep(order);
      const item = openItem(order, target);
      if (current && !current.done_on && current.step !== target.step && (STEP_RANK[current.step] ?? 0) < (STEP_RANK[target.step] ?? 0)) {
        item.waiting_on = current.label || STEP_LABELS[current.step] || current.step;
        item.action_step = current.step;
        item.action_label = current.label || STEP_LABELS[current.step] || current.step;
      }
      open.push(item);
      continue;
    }
    const plannedDone = planned.filter(step => step.done_on);
    if (!plannedDone.length) continue;
    const furthest = furthestStep(plannedDone);
    if ((furthest.done_on || '') < tomorrow) continue;
    const rank = STEP_RANK[furthest.step] ?? 0;
    const settled = furthest.step === 'settle';
    done.push({
      ...orderBrief(order),
      kind: settled ? 'settle' : 'step',
      step: furthest.step,
      step_label: furthest.label || STEP_LABELS[furthest.step] || furthest.step,
      done_on: furthest.done_on,
      included: plannedDone.filter(step => step !== furthest && (STEP_RANK[step.step] ?? 0) < rank).map(step => step.label || STEP_LABELS[step.step]),
      settle_amount: settled ? (order.settle_amount ?? null) : null,
      settle_note: settled ? (order.settle_note || '') : '',
      counts_as_plan: true
    });
  }
  open.sort(byOpen);
  done.sort(byDone);
  const settledRows = done.filter(item => item.kind === 'settle');
  const amountRows = settledRows.filter(item => item.settle_amount != null);
  return {
    open,
    done,
    summary: {
      planned: open.length + done.length,
      done: done.length,
      remaining: open.length,
      overdue: 0,
      unplanned: 0,
      settled_count: settledRows.length,
      settled_amount: amountRows.length ? Math.round(amountRows.reduce((sum, item) => sum + Number(item.settle_amount), 0) * 100) / 100 : null
    }
  };
}

function mineOnly(admin, url) {
  return !admin.isSuper || url.searchParams.get('scope') !== 'all';
}

async function loadScopedOrders(env, today, tomorrow, extraSql, extraParams) {
  await ensureExecutionOrders(env);
  const params = [today, today, tomorrow, today, tomorrow, ...extraParams];
  const { results: ids } = await env.DB.prepare(`SELECT e.id FROM execution_orders e JOIN tasks t ON t.id = e.task_id
    WHERE e.status <> 'cancelled' AND (
      e.settled_on = ?
      OR EXISTS (SELECT 1 FROM execution_steps st WHERE st.order_id = e.id AND (st.done_on = ? OR st.planned_date = ?))
      OR (e.status = 'pending' AND (
        NOT EXISTS (SELECT 1 FROM execution_steps cs WHERE cs.order_id = e.id AND cs.step = e.current_step AND cs.planned_date > ?)
        OR EXISTS (SELECT 1 FROM execution_steps cs WHERE cs.order_id = e.id AND cs.step = e.current_step AND cs.planned_date = ?)
      ))
    )${extraSql}`).bind(...params).all();
  if (!ids.length) return [];
  const { results } = await env.DB.prepare(`${EXECUTION_SELECT} WHERE e.id IN (SELECT value FROM json_each(?))`).bind(idList(ids.map(row => row.id))).all();
  return attachSteps(env, results);
}

async function loadDayOrders(env, admin, url, today, tomorrow) {
  const mine = mineOnly(admin, url);
  const work = mine ? myWorkSql(admin.id) : { sql: '', params: [] };
  return loadScopedOrders(env, today, tomorrow, work.sql ? ` AND ${work.sql}` : '', work.params);
}

function markDelegated(items, admin) {
  for (const item of items || []) {
    item.delegated = Number(item.assignee_admin_id) === Number(admin.id) && Number(item.owner_admin_id) !== Number(admin.id);
  }
}

async function loadTargets(env, admin, url) {
  const mine = mineOnly(admin, url);
  const work = mine ? myWorkSql(admin.id, 't') : { sql: '', params: [] };
  const taskOwner = work.sql ? ` AND ${work.sql}` : '';
  const params = work.params;
  const { results: tasks } = await env.DB.prepare(`SELECT t.id, t.task_code, t.title, t.shop_id, s.name AS shop_name
    FROM tasks t LEFT JOIN shops s ON s.id = t.shop_id
    WHERE t.status = 'active'${taskOwner} ORDER BY t.id DESC LIMIT 300`).bind(...params).all();
  let shops;
  if (!mine) {
    shops = (await env.DB.prepare(`SELECT id, name FROM shops WHERE status = 'active' ORDER BY name`).all()).results;
  } else {
    const shopIds = [...new Set(tasks.map(task => task.shop_id).filter(Boolean))];
    const extra = shopIds.length ? ' OR id IN (SELECT value FROM json_each(?))' : '';
    const shopParams = [admin.id];
    if (shopIds.length) shopParams.push(idList(shopIds));
    shops = (await env.DB.prepare(`SELECT id, name FROM shops WHERE status = 'active' AND (owner_admin_id = ?${extra}) ORDER BY name`).bind(...shopParams).all()).results;
  }
  return {
    tasks: tasks.map(task => ({ id: task.id, task_code: task.task_code, title: task.title, shop_id: task.shop_id || null, shop_name: task.shop_name || null })),
    shops: shops.map(shop => ({ id: shop.id, name: shop.name }))
  };
}

const NOTE_SELECT = `SELECT n.id, n.admin_id, n.body, n.shop_id, n.task_id, n.due_on, n.done_on, n.assignee_admin_id,
  t.task_code, t.title AS task_title, t.owner_admin_id, COALESCE(s.name, ts.name) AS shop_name,
  COALESCE(au.display_name, au.username) AS author_name, COALESCE(asg.display_name, asg.username) AS assignee_name
  FROM operator_notes n
  LEFT JOIN tasks t ON t.id = n.task_id
  LEFT JOIN shops s ON s.id = n.shop_id
  LEFT JOIN shops ts ON ts.id = t.shop_id
  LEFT JOIN admins au ON au.id = n.admin_id
  LEFT JOIN admins asg ON asg.id = n.assignee_admin_id`;

function noteView(row, admin) {
  const assigneeId = row.assignee_admin_id || null;
  const authorId = row.admin_id;
  return {
    id: row.id,
    body: row.body,
    shop_id: row.shop_id || null,
    task_id: row.task_id || null,
    due_on: row.due_on,
    done_on: row.done_on || null,
    task_code: row.task_code || null,
    task_title: row.task_title || null,
    shop_name: row.shop_name || null,
    author_admin_id: authorId,
    author_name: row.author_name || null,
    assignee_admin_id: assigneeId,
    assignee_name: row.assignee_name || null,
    delegated: Boolean(admin) && Number(assigneeId) === Number(admin.id) && Number(authorId) !== Number(admin.id)
  };
}

// 没勾完、而且应做日期已经过去的便签，顺延到今天。记在今天或以后的不动，勾完的也不改。
export function rollNoteDue(dueOn, doneOn, today) {
  if (!doneOn && dueOn < today) return today;
  return dueOn;
}

async function listNotes(env, admin, today) {
  await ensureOperatorNotes(env);
  await env.DB.prepare(`UPDATE operator_notes SET due_on = ?, updated_at = CURRENT_TIMESTAMP
    WHERE (admin_id = ? OR assignee_admin_id = ?) AND done_on IS NULL AND due_on < ?`).bind(today, admin.id, admin.id, today).run();
  const { results } = await env.DB.prepare(`${NOTE_SELECT}
    WHERE ((n.admin_id = ? AND (n.assignee_admin_id IS NULL OR n.assignee_admin_id = ?)) OR n.assignee_admin_id = ?)
      AND (n.done_on IS NULL OR n.done_on = ?)
    ORDER BY n.done_on IS NOT NULL, n.due_on, n.id DESC LIMIT 200`).bind(admin.id, admin.id, admin.id, today).all();
  return results.map(row => noteView(row, admin));
}

async function handedNotes(env, admin, today) {
  await ensureOperatorNotes(env);
  const { results } = await env.DB.prepare(`${NOTE_SELECT}
    WHERE n.admin_id = ? AND n.assignee_admin_id IS NOT NULL AND n.assignee_admin_id <> ?
      AND (n.done_on IS NULL OR n.done_on = ?)
    ORDER BY n.done_on IS NOT NULL, n.due_on, n.id DESC LIMIT 200`).bind(admin.id, admin.id, today).all();
  return results.map(row => noteView(row, admin));
}

function optionalId(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : false;
}

async function ownedTask(env, admin, taskId) {
  if (!taskId) return null;
  const task = await env.DB.prepare('SELECT id, owner_admin_id, shop_id FROM tasks WHERE id = ?').bind(taskId).first();
  if (!task) return false;
  if (!admin.isSuper && Number(task.owner_admin_id) !== Number(admin.id)) return false;
  return task;
}

async function ownedShop(env, admin, shopId) {
  if (!shopId) return null;
  const shop = await env.DB.prepare('SELECT id, owner_admin_id, status FROM shops WHERE id = ?').bind(shopId).first();
  if (!shop || shop.status !== 'active') return false;
  if (!admin.isSuper && Number(shop.owner_admin_id) !== Number(admin.id)) return false;
  return shop;
}

export function seatIntentBrief(intent) {
  return {
    id: intent.id,
    who_text: intent.who_text,
    note: intent.note || '',
    member_id: intent.member_id || null,
    member_code: intent.member_code || null,
    wechat_id: intent.wechat_id || null,
    wechat_nickname: intent.wechat_nickname || null,
    unmatched: Boolean(intent.unmatched),
    task_code: intent.task_code || null,
    task_type: intent.task_type || null
  };
}

// 待排人带上这张任务还没排上的意向。只挂店、还没挂任务的意向不进空位。
export function attachSeatIntents(board, intents) {
  const byTask = new Map();
  for (const intent of intents || []) {
    if (!intent.task_code) continue;
    if (!byTask.has(intent.task_code)) byTask.set(intent.task_code, []);
    byTask.get(intent.task_code).push(seatIntentBrief(intent));
  }
  const attach = seats => (seats || []).map(seat => {
    const list = byTask.get(seat.task_code) || [];
    return {
      ...seat,
      intents: list,
      intent_count: list.length,
      unmatched_intent_count: list.filter(item => item.unmatched).length
    };
  });
  return {
    ...board,
    today: attach(board?.today),
    tomorrow: attach(board?.tomorrow),
    later: attach(board?.later)
  };
}

// 空名额按缺口人数计入安排和还剩。不写入执行单。
export function applySeatCounts(summary, seats) {
  const unfilled = (seats || []).reduce((sum, seat) => sum + Number(seat.gap || 0), 0);
  summary.unfilled = unfilled;
  summary.planned += unfilled;
  summary.remaining += unfilled;
  return summary;
}

export async function handleHomeRoutes(request, env, url, path, admin) {
  if (!admin) return null;
  const today = beijingToday();
  const tomorrow = beijingToday(1);
  if (request.method === 'GET' && path === '/api/admin/home') {
    const scope = mineOnly(admin, url) ? 'mine' : 'all';
    const mine = mineOnly(admin, url);
    const [orders, targets, notes, quotaBoard, intents] = await Promise.all([
      loadDayOrders(env, admin, url, today, tomorrow),
      loadTargets(env, admin, url),
      listNotes(env, admin, today),
      loadHomeQuotaBoard(env, admin, mine, today),
      listOpenIntents(env, admin, { mine })
    ]);
    const seats = attachSeatIntents(quotaBoard, intents);
    const day = classifyDay(orders, today);
    const nextDay = classifyTomorrow(orders, tomorrow);
    applySeatCounts(day.summary, seats.today);
    applySeatCounts(nextDay.summary, seats.tomorrow);
    for (const list of [day.open, day.done, nextDay.open, nextDay.done, seats.today, seats.tomorrow]) markDelegated(list, admin);
    let delegated = { tasks: [], notes: [] };
    if (mine) {
      const handedOrders = await loadScopedOrders(env, today, tomorrow, ' AND t.owner_admin_id = ? AND t.assignee_admin_id IS NOT NULL AND t.assignee_admin_id <> ?', [admin.id, admin.id]);
      const handedDay = classifyDay(handedOrders, today);
      const { results: handedTasks } = await env.DB.prepare(`SELECT t.id, t.task_code, t.title, t.content, t.shop_id, t.headcount, t.quota_cadence, t.created_at, t.voucher_default,
          t.owner_admin_id, t.assignee_admin_id, ${EXECUTION_TASK_TYPE_SQL} AS task_type,
          s.name AS shop_name, COALESCE(asg.display_name, asg.username) AS assignee_name
        FROM tasks t
        LEFT JOIN shops s ON s.id = t.shop_id
        LEFT JOIN admins asg ON asg.id = t.assignee_admin_id
        WHERE t.owner_admin_id = ? AND t.assignee_admin_id IS NOT NULL AND t.assignee_admin_id <> ?
          AND (t.status = 'active' OR EXISTS (SELECT 1 FROM execution_orders e WHERE e.task_id = t.id AND e.status <> 'cancelled'))`).bind(admin.id, admin.id).all();
      const reviews = await loadReviewRows(env, handedTasks.map(task => task.id));
      const byTask = new Map();
      for (const row of reviews) {
        const taskId = Number(row.task_id);
        if (!byTask.has(taskId)) byTask.set(taskId, []);
        byTask.get(taskId).push(row);
      }
      delegated = summarizeDelegated(handedTasks, await handedNotes(env, admin, today), handedDay.open, homeQuotaBoard(handedTasks, byTask, today).today);
    }
    return json({ today, tomorrow, scope, ...day, next_day: nextDay, notes, intents, targets, seats, delegated });
  }

  if (!path.startsWith('/api/admin/notes')) return null;
  await ensureOperatorNotes(env);

  if (request.method === 'POST' && path === '/api/admin/notes') {
    const input = await body(request);
    const noteBody = text(input.body);
    if (!noteBody) return json({ error: 'note_required' }, 400);
    if (noteBody.length > NOTE_MAX) return json({ error: 'operator_note_too_long' }, 400);
    const dueOn = input.due_on ? text(input.due_on) : today;
    if (!isValidDate(dueOn)) return json({ error: 'invalid_date' }, 400);
    const taskId = optionalId(input.task_id);
    const shopId = optionalId(input.shop_id);
    if (taskId === false) return json({ error: 'invalid_task' }, 400);
    if (shopId === false) return json({ error: 'invalid_shop' }, 400);
    const task = await ownedTask(env, admin, taskId);
    if (task === false) return json({ error: 'invalid_task' }, 400);
    const shop = await ownedShop(env, admin, shopId);
    if (shop === false) return json({ error: 'invalid_shop' }, 400);
    const linkedShop = shopId || task?.shop_id || null;
    let assigneeId = null;
    if (input.assignee_admin_id !== undefined && input.assignee_admin_id !== null && input.assignee_admin_id !== '') {
      const assignee = await readAssignee(env, admin.id, input.assignee_admin_id);
      if (assignee.error) return json({ error: assignee.error }, 400);
      assigneeId = assignee.id;
    }
    const result = await env.DB.prepare('INSERT INTO operator_notes (admin_id, body, shop_id, task_id, due_on, assignee_admin_id) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(admin.id, noteBody, linkedShop, taskId || null, dueOn, assigneeId).run();
    const row = await env.DB.prepare(`${NOTE_SELECT} WHERE n.id = ?`).bind(result.meta.last_row_id).first();
    return json({ note: noteView(row, admin) }, 201);
  }

  const match = path.match(/^\/api\/admin\/notes\/(\d+)$/);
  if (!match) return json({ error: 'not_found' }, 404);
  const noteId = Number(match[1]);
  const existing = await env.DB.prepare('SELECT id, admin_id, body, shop_id, task_id, due_on, done_on, assignee_admin_id FROM operator_notes WHERE id = ?').bind(noteId).first();
  const isAuthor = existing && Number(existing.admin_id) === Number(admin.id);
  const isAssignee = existing && Number(existing.assignee_admin_id) === Number(admin.id);
  if (!existing || (!isAuthor && !isAssignee)) return json({ error: 'note_not_found' }, 404);

  if (request.method === 'DELETE') {
    if (!isAuthor) return json({ error: 'note_forbidden' }, 403);
    await env.DB.prepare('DELETE FROM operator_notes WHERE id = ? AND admin_id = ?').bind(noteId, admin.id).run();
    return json({ deleted: true });
  }

  if (request.method !== 'PUT') return null;
  const input = await body(request);
  if (!isAuthor && Object.keys(input).some(key => key !== 'done' && input[key] !== undefined)) return json({ error: 'note_forbidden' }, 403);
  const next = { body: existing.body, shop_id: existing.shop_id, task_id: existing.task_id, due_on: existing.due_on, done_on: existing.done_on, assignee_admin_id: existing.assignee_admin_id || null };
  if (input.body !== undefined) {
    next.body = text(input.body);
    if (!next.body) return json({ error: 'note_required' }, 400);
    if (next.body.length > NOTE_MAX) return json({ error: 'operator_note_too_long' }, 400);
  }
  if (input.due_on !== undefined) {
    next.due_on = text(input.due_on);
    if (!isValidDate(next.due_on)) return json({ error: 'invalid_date' }, 400);
  }
  if (input.task_id !== undefined) {
    const taskId = optionalId(input.task_id);
    if (taskId === false) return json({ error: 'invalid_task' }, 400);
    const task = await ownedTask(env, admin, taskId);
    if (task === false) return json({ error: 'invalid_task' }, 400);
    next.task_id = taskId;
    if (input.shop_id === undefined && task?.shop_id) next.shop_id = task.shop_id;
  }
  if (input.shop_id !== undefined) {
    const shopId = optionalId(input.shop_id);
    if (shopId === false) return json({ error: 'invalid_shop' }, 400);
    const shop = await ownedShop(env, admin, shopId);
    if (shop === false) return json({ error: 'invalid_shop' }, 400);
    next.shop_id = shopId;
  }
  if (input.done !== undefined) next.done_on = input.done ? today : null;
  if (isAuthor && input.assignee_admin_id !== undefined) {
    if (input.assignee_admin_id === null || input.assignee_admin_id === '') next.assignee_admin_id = null;
    else {
      const assignee = await readAssignee(env, admin.id, input.assignee_admin_id);
      if (assignee.error) return json({ error: assignee.error }, 400);
      next.assignee_admin_id = assignee.id;
    }
  }
  await env.DB.prepare('UPDATE operator_notes SET body = ?, shop_id = ?, task_id = ?, due_on = ?, done_on = ?, assignee_admin_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .bind(next.body, next.shop_id, next.task_id, next.due_on, next.done_on, next.assignee_admin_id, noteId).run();
  const row = await env.DB.prepare(`${NOTE_SELECT} WHERE n.id = ?`).bind(noteId).first();
  return json({ note: noteView(row, admin) });
}
