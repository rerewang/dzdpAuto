// 执行单与执行步骤（migrations/0008_execution_orders.sql、0016_execution_steps.sql）
// 执行单按「任务 + 平台账号」生成；按任务类型分步骤推进，可一次跨过多个步骤，跨过的步骤记为同一天完成
import { json, body, text, optionalText, idList, isValidDate, beijingToday } from './common.js';
import { attachIdentity } from './identity.js';
import { ensureTaskShopColumns, centsToYuan, parseAmountCents } from './shops.js';
import { ensureTaskCopies, copyExecutionOrders, releaseOrderCopy, applyOrderCopyText } from './copies.js';
import { canRunTask, visibleWorkSql } from './assignment.js';

export const EXECUTION_STATUSES = new Set(['pending', 'completed', 'cancelled']);
export const CANCEL_REASONS = new Set(['operator', 'flaked']);
export const MAX_EXECUTION_BATCH = 200;

// 取消仍是 cancelled。不传原因时，新取消记为我们取消；已经取消的保持原原因（旧单为 null）。
// 恢复或改成其他状态时清掉原因。已完成的单不能标成鸽了。
export function nextCancelReason(currentStatus, currentReason, nextStatus, inputReason) {
  if (nextStatus !== 'cancelled') return { cancelReason: null };
  if (inputReason === undefined) return { cancelReason: currentStatus === 'cancelled' ? (currentReason || null) : 'operator' };
  const reason = text(inputReason);
  if (!CANCEL_REASONS.has(reason)) return { error: 'invalid_cancel_reason' };
  if (reason === 'flaked' && currentStatus === 'completed') return { error: 'cannot_flake_completed' };
  return { cancelReason: reason };
}
const MAX_EXECUTION_NOTE = 500;

export const STEP_LABELS = { dispatch: '派单', prepare: '前置', redeem: '核销', visit: '到店', review: '发评', accept: '验收', settle: '结算' };
// 线上：派单 → 前置（浏览/咨询/买券）→ 核销（仅买券）→ 发评 → 验收 → 结算；线下：核销包含在到店里
export function stepsFor(taskType, voucherRequired) {
  if (taskType === 'offline') return ['dispatch', 'prepare', 'visit', 'review', 'accept', 'settle'];
  return ['dispatch', 'prepare', ...(voucherRequired ? ['redeem'] : []), 'review', 'accept', 'settle'];
}

// 旧任务没有类型字段，只识别开头明确标注的到店单。
export const EXECUTION_TASK_TYPE_SQL = `CASE WHEN NULLIF(TRIM(t.task_type), '') IS NULL AND (
  TRIM(t.title) GLOB '到店单*' OR TRIM(t.title) GLOB '线下到店单*'
  OR TRIM(t.title) LIKE '【到店单】%' OR TRIM(t.title) LIKE '【线下到店单】%'
  OR TRIM(t.content) GLOB '到店单*' OR TRIM(t.content) GLOB '线下到店单*'
  OR TRIM(t.content) LIKE '【到店单】%' OR TRIM(t.content) LIKE '【线下到店单】%'
) THEN 'offline' ELSE t.task_type END`;

let executionReady = false;
// CI 只部署代码不跑迁移：这里幂等建表补列
export async function ensureExecutionOrders(env) {
  if (executionReady) return;
  await ensureTaskShopColumns(env);
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS execution_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      member_id INTEGER NOT NULL,
      platform_account_id INTEGER NOT NULL,
      registration_id INTEGER,
      status TEXT NOT NULL DEFAULT 'pending',
      note TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      completed_at TEXT,
      FOREIGN KEY (task_id) REFERENCES tasks(id),
      FOREIGN KEY (member_id) REFERENCES members(id),
      FOREIGN KEY (platform_account_id) REFERENCES platform_accounts(id),
      FOREIGN KEY (registration_id) REFERENCES task_registrations(id)
    )`),
    env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS execution_orders_active_unique ON execution_orders(task_id, platform_account_id) WHERE status <> 'cancelled'"),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS execution_orders_member_id ON execution_orders(member_id)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS execution_orders_task_id ON execution_orders(task_id)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS execution_orders_platform_account_id ON execution_orders(platform_account_id)'),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS execution_steps (
      order_id INTEGER NOT NULL,
      step TEXT NOT NULL,
      planned_date TEXT,
      done_on TEXT,
      merged_into TEXT,
      done_batch TEXT,
      updated_by INTEGER,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (order_id, step),
      FOREIGN KEY (order_id) REFERENCES execution_orders(id)
    )`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS execution_steps_planned_date ON execution_steps(planned_date)')
  ]);
  const cols = await env.DB.prepare('PRAGMA table_info(execution_orders)').all();
  const names = new Set((cols.results || []).map(col => col.name));
  for (const [name, type] of [['voucher_required', 'INTEGER NOT NULL DEFAULT 0'], ['current_step', 'TEXT'], ['settle_amount', 'INTEGER'], ['settle_note', 'TEXT'], ['settled_on', 'TEXT'], ['cancel_reason', 'TEXT']]) {
    if (!names.has(name)) await env.DB.prepare(`ALTER TABLE execution_orders ADD COLUMN ${name} ${type}`).run();
  }
  // 迁移前的老执行单：未完成的从派单开始，已完成的视为全部完成
  await env.DB.prepare("UPDATE execution_orders SET current_step = CASE WHEN status = 'completed' THEN 'done' ELSE 'dispatch' END WHERE current_step IS NULL").run();
  await ensureTaskCopies(env);
  executionReady = true;
}

export const EXECUTION_SELECT = `SELECT e.id, e.status, e.cancel_reason, e.note, e.created_at, e.updated_at, e.completed_at, e.registration_id,
  e.voucher_required, e.current_step, e.settle_amount, e.settle_note, e.settled_on, e.copy_id, e.copy_text, e.copied_at,
  t.task_code, t.title, ${EXECUTION_TASK_TYPE_SQL} AS task_type, t.status AS task_status, t.owner_admin_id, t.assignee_admin_id, t.settle_amount AS task_settle_amount, t.shop_id, s.name AS shop_name,
  oa.username AS owner_username, oa.display_name AS owner_display_name,
  COALESCE(asg.display_name, asg.username) AS assignee_name,
  m.id AS member_id, m.member_code, m.wechat_id, m.wechat_nickname,
  pa.id AS platform_account_id, pa.phone AS platform_phone, pa.phone_tail AS platform_phone_tail, pa.uid AS platform_uid, pa.nickname AS platform_nickname, pa.vip_level
  FROM execution_orders e
  JOIN tasks t ON t.id = e.task_id
  LEFT JOIN shops s ON s.id = t.shop_id
  LEFT JOIN admins oa ON oa.id = t.owner_admin_id
  LEFT JOIN admins asg ON asg.id = t.assignee_admin_id
  JOIN members m ON m.id = e.member_id
  JOIN platform_accounts pa ON pa.id = e.platform_account_id`;

async function loadStepRows(env, orderIds) {
  const byOrder = new Map();
  if (!orderIds.length) return byOrder;
  const { results } = await env.DB.prepare('SELECT order_id, step, planned_date, done_on, merged_into, done_batch FROM execution_steps WHERE order_id IN (SELECT value FROM json_each(?))')
    .bind(idList(orderIds)).all();
  for (const row of results) {
    if (!byOrder.has(row.order_id)) byOrder.set(row.order_id, new Map());
    byOrder.get(row.order_id).set(row.step, row);
  }
  return byOrder;
}

// 当前步骤 = 第一个未完成的步骤；已完成（结算）的执行单没有当前步骤
function progress(order, stepRows = new Map()) {
  const steps = stepsFor(order.task_type, Boolean(order.voucher_required)).map(key => {
    const row = stepRows.get(key) || {};
    return { step: key, label: STEP_LABELS[key], planned_date: row.planned_date || null, done_on: row.done_on || null, merged_into: row.merged_into || null, done_batch: row.done_batch || null };
  });
  const current = order.status === 'completed' ? null : steps.find(item => !item.done_on) || null;
  return { steps, current };
}
const currentStepKey = (order, stepRows) => order.status === 'completed' ? 'done' : (progress(order, stepRows).current?.step || 'done');

// 给执行单列表补上步骤进度、当前步骤、计划日期与是否逾期（北京时间）
export async function attachSteps(env, rows) {
  const stepsByOrder = await loadStepRows(env, rows.map(row => row.id));
  const today = beijingToday();
  return rows.map(row => {
    const { steps, current } = progress(row, stepsByOrder.get(row.id));
    const settled = steps.find(item => item.step === 'settle')?.done_on;
    return {
      ...row,
      voucher_required: Boolean(row.voucher_required),
      settle_amount: centsToYuan(row.settle_amount),
      task_settle_amount: centsToYuan(row.task_settle_amount),
      steps: steps.map(({ done_batch, ...item }) => item),
      current_step: current?.step || 'done',
      current_label: row.status === 'completed' ? (settled ? '已结算' : '已完成')
        : row.status === 'cancelled' ? (row.cancel_reason === 'flaked' ? '鸽了' : row.cancel_reason === 'operator' ? '我们取消' : '已取消')
        : `待${current?.label || '结算'}`,
      current_planned_date: current?.planned_date || null,
      overdue: row.status === 'pending' && Boolean(current?.planned_date) && current.planned_date < today
    };
  });
}

// 批量写操作的入参与权限：任意一张不存在返回 404，普通运营操作他人任务的执行单返回 403，整批都不写入
async function loadOrdersForWrite(env, input, admin) {
  const ids = Array.isArray(input.ids) ? input.ids : [];
  if (!ids.length) return { response: json({ error: 'items_required' }, 400) };
  if (ids.length > MAX_EXECUTION_BATCH) return { response: json({ error: 'too_many_items' }, 400) };
  if (ids.some(id => !Number.isInteger(Number(id)))) return { response: json({ error: 'invalid_item' }, 400) };
  const unique = [...new Set(ids.map(Number))];
  const { results } = await env.DB.prepare(`SELECT e.id, e.status, e.cancel_reason, e.note, e.voucher_required, e.settle_amount, e.settle_note, e.settled_on, e.copy_id, e.copy_text, e.copied_at, ${EXECUTION_TASK_TYPE_SQL} AS task_type, t.owner_admin_id, t.assignee_admin_id, t.settle_amount AS task_settle_amount
    FROM execution_orders e JOIN tasks t ON t.id = e.task_id WHERE e.id IN (SELECT value FROM json_each(?))`).bind(idList(unique)).all();
  if (results.length !== unique.length) return { response: json({ error: 'execution_order_not_found' }, 404) };
  if (results.some(order => !canRunTask(admin, order))) return { response: json({ error: 'admin_forbidden' }, 403) };
  const stepsByOrder = await loadStepRows(env, unique);
  return { orders: results.map(order => ({ ...order, stepRows: stepsByOrder.get(order.id) || new Map() })) };
}

const STEP_DONE_SQL = `INSERT INTO execution_steps (order_id, step, done_on, merged_into, done_batch, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
  ON CONFLICT(order_id, step) DO UPDATE SET done_on = excluded.done_on, merged_into = excluded.merged_into, done_batch = excluded.done_batch, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`;
const STEP_PLAN_SQL = `INSERT INTO execution_steps (order_id, step, planned_date, updated_by, updated_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
  ON CONFLICT(order_id, step) DO UPDATE SET planned_date = excluded.planned_date, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`;

export function shiftDate(date, offset) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
}

export function readPlanDate(value) {
  if (value == null || value === '') return '';
  const date = String(value).trim();
  return isValidDate(date) ? date : null;
}

// 生成执行单时的默认步骤日期。派单一律写今天。
// 线上：不传 reviewOn 时，前置（买券则含核销）是今天，发评、验收、结算是明天。
//       传了 reviewOn 时，发评、验收、结算用这一天，前置和核销用前一天，但不早于今天。
// 线下：传 visitOn 时，前置是今天，发评、验收、结算是到店次日。
//       只传 reviewOn（补齐对齐名额）时，到店用发评前一天，不早于今天。
export function defaultStepPlans({ taskType, voucherRequired = false, today, reviewOn = '', visitOn = '' } = {}) {
  const notBefore = date => (date < today ? today : date);
  if (taskType === 'offline') {
    if (visitOn) {
      const review = shiftDate(visitOn, 1);
      return {
        plans: { dispatch: today, prepare: today, visit: visitOn, review, accept: review, settle: review },
        review
      };
    }
    if (!reviewOn) return { error: 'visit_date_required' };
    const review = notBefore(reviewOn);
    return {
      plans: { dispatch: today, prepare: today, visit: notBefore(shiftDate(review, -1)), review, accept: review, settle: review },
      review
    };
  }
  const review = notBefore(reviewOn || shiftDate(today, 1));
  const prepare = notBefore(shiftDate(review, -1));
  const plans = { dispatch: today, prepare, review, accept: review, settle: review };
  if (voucherRequired) plans.redeem = prepare;
  return { plans, review };
}

function summarizePlans(list) {
  if (!list.length) return null;
  const signature = plans => ['prepare', 'redeem', 'visit', 'review'].map(step => plans[step] || '').join('|');
  const first = list[0];
  if (list.some(plans => signature(plans) !== signature(first))) return { varied: true };
  return {
    varied: false,
    prepare: first.prepare || null,
    redeem: first.redeem || null,
    visit: first.visit || null,
    review: first.review || null
  };
}

export async function writeOrderStepPlans(env, adminId, rows) {
  const today = beijingToday();
  const statements = [];
  const plans = [];
  let placedLater = 0;
  for (const row of rows) {
    const planned = defaultStepPlans({
      taskType: row.task_type === 'offline' ? 'offline' : 'online',
      voucherRequired: Boolean(row.voucher_required),
      today,
      reviewOn: row.review_date || '',
      visitOn: row.visit_date || ''
    });
    if (planned.error) continue;
    if (planned.review > today) placedLater += 1;
    plans.push(planned.plans);
    for (const [step, date] of Object.entries(planned.plans)) {
      statements.push(env.DB.prepare(`${STEP_PLAN_SQL} WHERE execution_steps.done_on IS NULL`).bind(row.id, step, date, adminId));
    }
  }
  for (let index = 0; index < statements.length; index += 80) {
    await env.DB.batch(statements.slice(index, index + 80));
  }
  return { placed_later: placedLater, schedule: summarizePlans(plans) };
}
const STEP_CLEAR_SQL = 'UPDATE execution_steps SET done_on = NULL, merged_into = NULL, done_batch = NULL, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE order_id = ? AND step = ?';
const setRow = (stepRows, step, patch) => stepRows.set(step, { ...(stepRows.get(step) || { step }), ...patch });

// 把 order 推进到 toStep（含）：未完成的步骤都记为 doneOn，跨过的步骤 merged_into = toStep。返回要执行的语句，不适用或已完成返回 null
function advanceStatements(env, order, toStep, doneOn, batchId, adminId) {
  if (order.status !== 'pending') return null;
  const keys = stepsFor(order.task_type, Boolean(order.voucher_required));
  const index = keys.indexOf(toStep);
  if (index < 0) return null;
  const pending = keys.slice(0, index + 1).filter(key => !order.stepRows.get(key)?.done_on);
  if (!pending.length) return null;
  const statements = pending.map(key => {
    const mergedInto = key === toStep ? null : toStep;
    setRow(order.stepRows, key, { done_on: doneOn, merged_into: mergedInto, done_batch: batchId });
    return env.DB.prepare(STEP_DONE_SQL).bind(order.id, key, doneOn, mergedInto, batchId, adminId);
  });
  return { statements, nextStep: keys[index + 1] || null };
}

export async function handleExecutionRoutes(request, env, url, path, admin) {
  if (!path.startsWith('/api/admin/execution-orders')) return null;

  if (request.method === 'POST' && path === '/api/admin/execution-orders/copy') {
    await ensureExecutionOrders(env);
    return copyExecutionOrders(request, env, admin);
  }

  if (request.method === 'GET' && path === '/api/admin/execution-orders') {
    await ensureExecutionOrders(env);
    const where = [], params = [];
    const taskCode = url.searchParams.get('task_code'), memberId = url.searchParams.get('member_id'), status = url.searchParams.get('status'), ownerParam = url.searchParams.get('owner_admin_id');
    if (!admin.isSuper) {
      const scope = visibleWorkSql(admin.id);
      where.push(scope.sql);
      params.push(...scope.params);
    } else if (ownerParam && /^\d+$/.test(ownerParam)) {
      where.push('t.owner_admin_id = ?');
      params.push(Number(ownerParam));
    }
    if (taskCode) { where.push('t.task_code = ?'); params.push(taskCode); }
    if (memberId && /^\d+$/.test(memberId)) { where.push('e.member_id = ?'); params.push(Number(memberId)); }
    if (status) {
      if (!EXECUTION_STATUSES.has(status)) return json({ error: 'invalid_status' }, 400);
      where.push('e.status = ?'); params.push(status);
    }
    const step = url.searchParams.get('step');
    if (step) {
      if (!STEP_LABELS[step] && step !== 'done') return json({ error: 'invalid_step' }, 400);
      where.push('e.current_step = ?'); params.push(step);
    }
    if (['1', 'true'].includes(url.searchParams.get('overdue'))) {
      where.push("e.status = 'pending' AND EXISTS (SELECT 1 FROM execution_steps cs WHERE cs.order_id = e.id AND cs.step = e.current_step AND cs.done_on IS NULL AND cs.planned_date < ?)");
      params.push(beijingToday());
    }
    // from/to：任一未完成步骤的计划日期落在区间内（日历视图）
    const from = url.searchParams.get('from'), to = url.searchParams.get('to');
    if (from || to) {
      if ((from && !isValidDate(from)) || (to && !isValidDate(to))) return json({ error: 'invalid_date' }, 400);
      where.push('EXISTS (SELECT 1 FROM execution_steps ps WHERE ps.order_id = e.id AND ps.done_on IS NULL AND ps.planned_date >= ? AND ps.planned_date <= ?)');
      params.push(from || '0000-01-01', to || '9999-12-31');
    }
    const { results } = await env.DB.prepare(`${EXECUTION_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY e.id DESC`).bind(...params).all();
    await attachIdentity(env, results, admin);
    return json({ execution_orders: await attachSteps(env, results) });
  }

  if (request.method === 'POST' && path === '/api/admin/execution-orders/advance') {
    await ensureExecutionOrders(env);
    const input = await body(request);
    const toStep = text(input.to_step);
    if (!STEP_LABELS[toStep]) return json({ error: 'invalid_step' }, 400);
    // 结算要登记金额，走结算接口
    if (toStep === 'settle') return json({ error: 'use_settle_api' }, 400);
    const doneOn = input.done_on === undefined || input.done_on === null || input.done_on === '' ? beijingToday() : text(input.done_on);
    if (!isValidDate(doneOn)) return json({ error: 'invalid_date' }, 400);
    const nextPlanned = input.next_planned_date === undefined || input.next_planned_date === null || input.next_planned_date === '' ? null : text(input.next_planned_date);
    if (nextPlanned && !isValidDate(nextPlanned)) return json({ error: 'invalid_date' }, 400);
    const note = input.note === undefined ? undefined : optionalText(input.note);
    if (note && note.length > MAX_EXECUTION_NOTE) return json({ error: 'note_too_long' }, 400);
    const loaded = await loadOrdersForWrite(env, input, admin);
    if (loaded.response) return loaded.response;
    const batchId = crypto.randomUUID();
    const statements = [];
    let updated = 0;
    for (const order of loaded.orders) {
      const plan = advanceStatements(env, order, toStep, doneOn, batchId, admin.id);
      if (!plan) continue;
      updated += 1;
      statements.push(...plan.statements);
      if (nextPlanned && plan.nextStep) {
        setRow(order.stepRows, plan.nextStep, { planned_date: nextPlanned });
        statements.push(env.DB.prepare(STEP_PLAN_SQL).bind(order.id, plan.nextStep, nextPlanned, admin.id));
      }
      const current = currentStepKey(order, order.stepRows);
      statements.push(note === undefined
        ? env.DB.prepare('UPDATE execution_orders SET current_step = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(current, order.id)
        : env.DB.prepare('UPDATE execution_orders SET current_step = ?, note = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(current, note, order.id));
    }
    if (statements.length) await env.DB.batch(statements);
    return json({ updated, skipped: loaded.orders.length - updated });
  }

  // 结算：未完成的步骤一并记为完成（并入结算），执行单变为已完成。金额默认取执行单已有金额，其次任务结算价
  if (request.method === 'POST' && path === '/api/admin/execution-orders/settle') {
    await ensureExecutionOrders(env);
    const input = await body(request);
    const settledOn = input.settled_on === undefined || input.settled_on === null || input.settled_on === '' ? beijingToday() : text(input.settled_on);
    if (!isValidDate(settledOn)) return json({ error: 'invalid_date' }, 400);
    let amount;
    if (input.amount !== undefined && input.amount !== null && input.amount !== '') {
      amount = parseAmountCents(input.amount);
      if (amount === null) return json({ error: 'invalid_settle_amount' }, 400);
    }
    // amounts：逐单金额 { "执行单ID": "金额" }，优先于 amount
    const amounts = new Map();
    if (input.amounts !== undefined && input.amounts !== null) {
      if (typeof input.amounts !== 'object' || Array.isArray(input.amounts)) return json({ error: 'invalid_settle_amount' }, 400);
      for (const [id, raw] of Object.entries(input.amounts)) {
        if (raw === null || raw === '') continue;
        const cents = parseAmountCents(raw);
        if (cents === null) return json({ error: 'invalid_settle_amount' }, 400);
        amounts.set(Number(id), cents);
      }
    }
    const note = input.note === undefined ? undefined : optionalText(input.note);
    if (note && note.length > MAX_EXECUTION_NOTE) return json({ error: 'note_too_long' }, 400);
    const loaded = await loadOrdersForWrite(env, input, admin);
    if (loaded.response) return loaded.response;
    const batchId = crypto.randomUUID();
    const statements = [];
    let updated = 0;
    for (const order of loaded.orders) {
      if (order.status !== 'pending') continue;
      const keys = stepsFor(order.task_type, Boolean(order.voucher_required));
      updated += 1;
      for (const key of keys.filter(item => !order.stepRows.get(item)?.done_on)) {
        statements.push(env.DB.prepare(STEP_DONE_SQL).bind(order.id, key, settledOn, key === 'settle' ? null : 'settle', batchId, admin.id));
      }
      const finalAmount = amounts.has(order.id) ? amounts.get(order.id) : amount !== undefined ? amount : (order.settle_amount ?? order.task_settle_amount ?? null);
      statements.push(env.DB.prepare(`UPDATE execution_orders SET status = 'completed', current_step = 'done', settle_amount = ?, settle_note = COALESCE(?, settle_note), settled_on = ?,
        completed_at = COALESCE(completed_at, CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(finalAmount, note === undefined ? null : note, settledOn, order.id));
    }
    if (statements.length) await env.DB.batch(statements);
    return json({ updated, skipped: loaded.orders.length - updated });
  }

  // 撤销最近一次推进（纠正误点）：清掉最后一个已完成步骤所在那一批推进的全部步骤
  if (request.method === 'POST' && path === '/api/admin/execution-orders/undo') {
    await ensureExecutionOrders(env);
    const input = await body(request);
    const loaded = await loadOrdersForWrite(env, { ids: input.id === undefined ? [] : [input.id] }, admin);
    if (loaded.response) return loaded.response;
    const order = loaded.orders[0];
    if (order.status === 'cancelled') return json({ error: 'execution_order_cancelled' }, 409);
    const keys = stepsFor(order.task_type, Boolean(order.voucher_required));
    const last = [...keys].reverse().find(key => order.stepRows.get(key)?.done_on);
    if (!last) return json({ error: 'nothing_to_undo' }, 409);
    const batch = order.stepRows.get(last).done_batch;
    const targets = batch ? keys.filter(key => order.stepRows.get(key)?.done_batch === batch) : [last];
    const statements = targets.map(key => {
      setRow(order.stepRows, key, { done_on: null, merged_into: null, done_batch: null });
      return env.DB.prepare(STEP_CLEAR_SQL).bind(admin.id, order.id, key);
    });
    const reopened = targets.includes('settle') && order.status === 'completed';
    if (reopened) order.status = 'pending';
    statements.push(reopened
      ? env.DB.prepare("UPDATE execution_orders SET status = 'pending', completed_at = NULL, settled_on = NULL, current_step = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(currentStepKey(order, order.stepRows), order.id)
      : env.DB.prepare('UPDATE execution_orders SET current_step = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(currentStepKey(order, order.stepRows), order.id));
    await env.DB.batch(statements);
    return json({ undone: targets });
  }

  // 设置或清空计划日期；不传 step 时针对每张执行单的当前步骤
  if (request.method === 'PUT' && path === '/api/admin/execution-orders/plan') {
    await ensureExecutionOrders(env);
    const input = await body(request);
    const multiStep = input.plans !== undefined;
    const entries = multiStep ? input.plans : [input];
    if (!Array.isArray(entries) || !entries.length || entries.length > Object.keys(STEP_LABELS).length) return json({ error: 'invalid_step' }, 400);
    const plans = new Map();
    for (const entry of entries) {
      const step = text(entry?.step) || null;
      if ((multiStep && !step) || (step && !Object.hasOwn(STEP_LABELS, step)) || plans.has(step)) return json({ error: 'invalid_step' }, 400);
      const value = entry?.planned_date;
      const date = value === null || value === '' ? null : value;
      if (date !== null && (typeof date !== 'string' || !isValidDate(date))) return json({ error: 'invalid_date' }, 400);
      plans.set(step, date);
    }
    const loaded = await loadOrdersForWrite(env, input, admin);
    if (loaded.response) return loaded.response;
    if (multiStep && loaded.orders.length !== 1) return json({ error: 'invalid_plan_orders' }, 400);
    const statements = [];
    for (const order of loaded.orders) {
      if (order.status !== 'pending') continue;
      const keys = stepsFor(order.task_type, Boolean(order.voucher_required));
      for (const [step, date] of plans) {
        const target = step || progress(order, order.stepRows).current?.step;
        if (!target || !keys.includes(target) || order.stepRows.get(target)?.done_on) continue;
        statements.push(env.DB.prepare(`${STEP_PLAN_SQL} WHERE execution_steps.done_on IS NULL`).bind(order.id, target, date, admin.id));
      }
    }
    const results = statements.length ? await env.DB.batch(statements) : [];
    const updated = results.reduce((total, result) => total + result.meta.changes, 0);
    return json({ updated, skipped: loaded.orders.length * plans.size - updated });
  }

  const executionMatch = path.match(/^\/api\/admin\/execution-orders\/(\d+)$/);
  if (request.method === 'GET' && executionMatch) {
    await ensureExecutionOrders(env);
    const where = ['e.id = ?'], params = [Number(executionMatch[1])];
    if (!admin.isSuper) {
      const scope = visibleWorkSql(admin.id);
      where.push(scope.sql);
      params.push(...scope.params);
    }
    const row = await env.DB.prepare(`${EXECUTION_SELECT} WHERE ${where.join(' AND ')}`).bind(...params).first();
    if (!row) return json({ error: 'execution_order_not_found' }, 404);
    await attachIdentity(env, [row], admin);
    const [order] = await attachSteps(env, [row]);
    return json({ execution_order: order });
  }
  if (request.method === 'PUT' && executionMatch) {
    const input = await body(request);
    await ensureExecutionOrders(env);
    const loaded = await loadOrdersForWrite(env, { ids: [Number(executionMatch[1])] }, admin);
    if (loaded.response) return loaded.response;
    const current = loaded.orders[0];
    const status = input.status === undefined ? current.status : text(input.status);
    if (!EXECUTION_STATUSES.has(status)) return json({ error: 'invalid_status' }, 400);
    const reasonResult = nextCancelReason(current.status, current.cancel_reason, status, Object.prototype.hasOwnProperty.call(input, 'cancel_reason') ? input.cancel_reason : undefined);
    if (reasonResult.error) return json({ error: reasonResult.error }, reasonResult.error === 'cannot_flake_completed' ? 409 : 400);
    const note = input.note === undefined ? current.note : optionalText(input.note);
    if (note && note.length > MAX_EXECUTION_NOTE) return json({ error: 'note_too_long' }, 400);
    const voucherRequired = input.voucher_required === undefined ? Number(current.voucher_required) : ([true, 1, '1', 'true'].includes(input.voucher_required) ? 1 : 0);
    let settleAmount = current.settle_amount;
    if (input.settle_amount !== undefined) {
      settleAmount = input.settle_amount === null || input.settle_amount === '' ? null : parseAmountCents(input.settle_amount);
      if (settleAmount === null && input.settle_amount !== null && input.settle_amount !== '') return json({ error: 'invalid_settle_amount' }, 400);
    }
    const settleNote = input.settle_note === undefined ? current.settle_note : optionalText(input.settle_note);
    if (settleNote && settleNote.length > MAX_EXECUTION_NOTE) return json({ error: 'note_too_long' }, 400);
    let settledOn = current.settled_on || null;
    if (status === 'completed' && input.settled_on !== undefined && input.settled_on !== null && input.settled_on !== '') {
      settledOn = text(input.settled_on);
      if (!isValidDate(settledOn)) return json({ error: 'invalid_date' }, 400);
    }
    if (input.copy_text !== undefined) {
      const applied = await applyOrderCopyText(env, current, input.copy_text);
      if (applied.error) return json({ error: applied.error }, applied.error === 'copy_already_sent' ? 409 : 400);
    }
    if (status === 'cancelled' && current.status !== 'cancelled' && input.copy_text === undefined && !current.copied_at) {
      await releaseOrderCopy(env, current);
    }
    const next = { ...current, status, voucher_required: voucherRequired };
    const statements = [env.DB.prepare(`UPDATE execution_orders SET status = ?, cancel_reason = ?, note = ?, voucher_required = ?, current_step = ?, settle_amount = ?, settle_note = ?, settled_on = ?, updated_at = CURRENT_TIMESTAMP,
        completed_at = CASE WHEN ? = 'completed' THEN COALESCE(completed_at, CURRENT_TIMESTAMP) ELSE NULL END WHERE id = ?`)
      .bind(status, reasonResult.cancelReason, note, voucherRequired, currentStepKey(next, current.stepRows), settleAmount, settleNote, settledOn, status, current.id)];
    if (status === 'completed' && settledOn && settledOn !== (current.settled_on || null)) {
      const keys = stepsFor(current.task_type, Boolean(voucherRequired));
      const settleRow = current.stepRows.get('settle');
      const batch = settleRow?.done_batch;
      const targets = batch ? keys.filter(key => current.stepRows.get(key)?.done_batch === batch) : (settleRow?.done_on ? ['settle'] : []);
      for (const key of targets) {
        statements.push(env.DB.prepare('UPDATE execution_steps SET done_on = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE order_id = ? AND step = ?')
          .bind(settledOn, admin.id, current.id, key));
      }
    }
    try {
      await env.DB.batch(statements);
    } catch (error) {
      if (/UNIQUE/i.test(String(error.message))) return json({ error: 'execution_order_exists' }, 409);
      throw error;
    }
    const updated = await env.DB.prepare(`${EXECUTION_SELECT} WHERE e.id = ?`).bind(current.id).first();
    return json({ execution_order: (await attachSteps(env, [updated]))[0] });
  }

  return null;
}
