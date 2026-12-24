// 运营从微信记下的意向：谁想做哪张任务。不选账号、不写日期，排人之后才生成执行单。
import { json, body, text } from './common.js';
import { canRunTask, canUseMemberOnTask, memberVisibleTo, myWorkSql, visibleWorkSql } from './assignment.js';

const WHO_MAX = 60;
const NOTE_MAX = 200;

let intentsReady = false;
export async function ensureTaskIntents(env) {
  if (intentsReady) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS task_intents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id INTEGER NOT NULL,
    task_id INTEGER,
    shop_id INTEGER,
    member_id INTEGER,
    who_text TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (admin_id) REFERENCES admins(id)
  )`).run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS task_intents_task_status ON task_intents(task_id, status)').run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS task_intents_shop_status ON task_intents(shop_id, status)').run();
  await env.DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS task_intents_open_member
    ON task_intents(task_id, member_id) WHERE status = 'open' AND member_id IS NOT NULL AND task_id IS NOT NULL`).run();
  await env.DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS task_intents_open_who
    ON task_intents(task_id, who_text) WHERE status = 'open' AND member_id IS NULL AND task_id IS NOT NULL`).run();
  intentsReady = true;
}

export function normalizeMemberCode(value) {
  const raw = text(value);
  return /^\d+$/.test(raw) ? raw.replace(/^0+(?=\d)/, '').padStart(3, '0') : null;
}

export function intentWhoKind(who) {
  const raw = text(who);
  if (!raw) return 'empty';
  if (normalizeMemberCode(raw)) return 'code';
  return 'text';
}

function optionalId(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : false;
}

const INTENT_SELECT = `SELECT i.id, i.admin_id, i.task_id, i.shop_id, i.member_id, i.who_text, i.note, i.status,
  i.created_at, i.updated_at,
  t.task_code, t.title AS task_title, t.status AS task_status, t.task_type, t.owner_admin_id, t.assignee_admin_id,
  COALESCE(s.name, ts.name) AS shop_name, s.owner_admin_id AS shop_owner_admin_id,
  m.member_code, m.wechat_id, m.wechat_nickname
  FROM task_intents i
  LEFT JOIN tasks t ON t.id = i.task_id
  LEFT JOIN shops s ON s.id = i.shop_id
  LEFT JOIN shops ts ON ts.id = t.shop_id
  LEFT JOIN members m ON m.id = i.member_id`;

export function intentPriorLabel(status) {
  if (status === 'completed') return '做过';
  if (status === 'pending') return '进行中';
  return '';
}

function intentView(row, prior = null) {
  return {
    id: row.id,
    who_text: row.who_text,
    note: row.note || '',
    status: row.status,
    member_id: row.member_id || null,
    member_code: row.member_code || null,
    wechat_id: row.wechat_id || null,
    wechat_nickname: row.wechat_nickname || null,
    unmatched: !row.member_id,
    task_id: row.task_id || null,
    task_code: row.task_code || null,
    task_title: row.task_title || null,
    task_type: row.task_type || null,
    shop_id: row.shop_id || null,
    shop_name: row.shop_name || null,
    prior_order_id: prior?.id || null,
    prior_status: prior?.status || null,
    created_at: row.created_at
  };
}

async function loadTask(env, { taskId, taskCode }) {
  if (taskCode) {
    return env.DB.prepare(`SELECT t.id, t.task_code, t.title, t.status, t.shop_id, t.owner_admin_id, t.assignee_admin_id, t.task_type
      FROM tasks t WHERE t.task_code = ?`).bind(taskCode).first();
  }
  if (taskId) {
    return env.DB.prepare(`SELECT t.id, t.task_code, t.title, t.status, t.shop_id, t.owner_admin_id, t.assignee_admin_id, t.task_type
      FROM tasks t WHERE t.id = ?`).bind(taskId).first();
  }
  return null;
}

async function ownedShop(env, admin, shopId) {
  if (!shopId) return null;
  const shop = await env.DB.prepare('SELECT id, owner_admin_id, status FROM shops WHERE id = ?').bind(shopId).first();
  if (!shop || shop.status !== 'active') return false;
  if (admin.isSuper) return shop;
  if (Number(shop.owner_admin_id) === Number(admin.id)) return shop;
  const task = await env.DB.prepare(`SELECT id FROM tasks WHERE shop_id = ? AND (owner_admin_id = ? OR assignee_admin_id = ?) LIMIT 1`)
    .bind(shopId, admin.id, admin.id).first();
  return task ? shop : false;
}

async function soleTaskOnShop(env, admin, shopId) {
  const work = admin.isSuper ? { sql: '', params: [] } : visibleWorkSql(admin.id, 't');
  const extra = work.sql ? ` AND ${work.sql}` : '';
  const { results } = await env.DB.prepare(`SELECT t.id, t.task_code, t.title, t.status, t.shop_id, t.owner_admin_id, t.assignee_admin_id, t.task_type
    FROM tasks t WHERE t.shop_id = ? AND t.status = 'active'${extra} ORDER BY t.id DESC LIMIT 2`).bind(shopId, ...work.params).all();
  return results.length === 1 ? results[0] : null;
}

async function memberVisible(env, admin, task, memberId) {
  if (task) return canUseMemberOnTask(env, admin, task, memberId);
  if (admin.isSuper) return true;
  return memberVisibleTo(env, memberId, admin.id);
}

async function findMember(env, admin, task, who) {
  const code = normalizeMemberCode(who);
  if (code) {
    const member = await env.DB.prepare('SELECT id, member_code, wechat_id, wechat_nickname FROM members WHERE member_code = ?').bind(code).first();
    if (member && await memberVisible(env, admin, task, member.id)) return member;
    return null;
  }
  const byWechat = await env.DB.prepare('SELECT id, member_code, wechat_id, wechat_nickname FROM members WHERE wechat_id = ?').bind(who).first();
  if (byWechat && await memberVisible(env, admin, task, byWechat.id)) return byWechat;
  const { results } = await env.DB.prepare('SELECT id, member_code, wechat_id, wechat_nickname FROM members WHERE wechat_nickname = ? LIMIT 3').bind(who).all();
  const visible = [];
  for (const member of results || []) {
    if (await memberVisible(env, admin, task, member.id)) visible.push(member);
  }
  return visible.length === 1 ? visible[0] : null;
}

async function priorOrder(env, taskId, memberId) {
  if (!taskId || !memberId) return null;
  return env.DB.prepare(`SELECT id, status, created_at FROM execution_orders
    WHERE task_id = ? AND member_id = ? AND status <> 'cancelled'
    ORDER BY id DESC LIMIT 1`).bind(taskId, memberId).first();
}

async function assignedAfterIntent(env, taskId, memberId, intentCreatedAt) {
  if (!taskId || !memberId || !intentCreatedAt) return false;
  const row = await env.DB.prepare(`SELECT id FROM execution_orders
    WHERE task_id = ? AND member_id = ? AND status <> 'cancelled' AND created_at > ? LIMIT 1`)
    .bind(taskId, memberId, intentCreatedAt).first();
  return Boolean(row);
}

async function intentPayload(env, row) {
  return intentView(row, await priorOrder(env, row.task_id, row.member_id));
}

async function openDuplicate(env, { taskId, shopId, memberId, whoText, exceptId }) {
  if (taskId && memberId) {
    const row = await env.DB.prepare(`SELECT id FROM task_intents WHERE status = 'open' AND task_id = ? AND member_id = ? AND id <> ? LIMIT 1`)
      .bind(taskId, memberId, exceptId || 0).first();
    if (row) return row;
  }
  if (taskId && !memberId) {
    const row = await env.DB.prepare(`SELECT id FROM task_intents WHERE status = 'open' AND task_id = ? AND member_id IS NULL AND who_text = ? AND id <> ? LIMIT 1`)
      .bind(taskId, whoText, exceptId || 0).first();
    if (row) return row;
  }
  if (!taskId && shopId && memberId) {
    const row = await env.DB.prepare(`SELECT id FROM task_intents WHERE status = 'open' AND task_id IS NULL AND shop_id = ? AND member_id = ? AND id <> ? LIMIT 1`)
      .bind(shopId, memberId, exceptId || 0).first();
    if (row) return row;
  }
  if (!taskId && shopId && !memberId) {
    const row = await env.DB.prepare(`SELECT id FROM task_intents WHERE status = 'open' AND task_id IS NULL AND shop_id = ? AND member_id IS NULL AND who_text = ? AND id <> ? LIMIT 1`)
      .bind(shopId, whoText, exceptId || 0).first();
    if (row) return row;
  }
  return null;
}

export async function placeMemberIntents(env, taskId, memberId) {
  if (!taskId || !memberId) return;
  await ensureTaskIntents(env);
  await env.DB.prepare(`UPDATE task_intents SET status = 'placed', updated_at = CURRENT_TIMESTAMP
    WHERE status = 'open' AND task_id = ? AND member_id = ?`).bind(taskId, memberId).run();
}

async function sweepPlaced(env) {
  await env.DB.prepare(`UPDATE task_intents SET status = 'placed', updated_at = CURRENT_TIMESTAMP
    WHERE status = 'open' AND member_id IS NOT NULL AND task_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM execution_orders e
        WHERE e.task_id = task_intents.task_id AND e.member_id = task_intents.member_id
          AND e.status <> 'cancelled' AND e.created_at > task_intents.created_at
      )`).run();
}

function canSeeIntent(admin, row, mine) {
  if (!row.task_id && !row.shop_id) return Number(row.admin_id) === Number(admin.id) || admin.isSuper;
  if (row.task_id) {
    if (admin.isSuper && !mine) return true;
    if (mine) {
      const owner = Number(row.owner_admin_id);
      const assignee = row.assignee_admin_id == null ? null : Number(row.assignee_admin_id);
      return (owner === Number(admin.id) && (assignee == null || assignee === Number(admin.id))) || assignee === Number(admin.id);
    }
    return canRunTask(admin, row);
  }
  if (admin.isSuper && !mine) return true;
  return Number(row.admin_id) === Number(admin.id) || Number(row.shop_owner_admin_id) === Number(admin.id);
}

export async function listOpenIntents(env, admin, { mine = true, taskCode = '', status = 'open' } = {}) {
  await ensureTaskIntents(env);
  await sweepPlaced(env);
  const where = [];
  const params = [];
  if (status === 'all') where.push("i.status IN ('open', 'dismissed', 'placed')");
  else {
    where.push('i.status = ?');
    params.push(status);
  }
  if (taskCode) {
    where.push('t.task_code = ?');
    params.push(taskCode);
  } else if (!(admin.isSuper && !mine)) {
    const work = mine || !admin.isSuper ? myWorkSql(admin.id, 't') : visibleWorkSql(admin.id, 't');
    where.push(`((i.task_id IS NOT NULL AND ${work.sql}) OR (i.task_id IS NULL AND (i.admin_id = ? OR s.owner_admin_id = ?)))`);
    params.push(...work.params, admin.id, admin.id);
  }
  const { results } = await env.DB.prepare(`${INTENT_SELECT} WHERE ${where.join(' AND ')} ORDER BY i.id DESC LIMIT 300`).bind(...params).all();
  const visible = (results || []).filter(row => canSeeIntent(admin, row, mine && !taskCode));
  const views = [];
  for (const row of visible) views.push(await intentPayload(env, row));
  return views;
}

async function readIntent(env, id) {
  return env.DB.prepare(`${INTENT_SELECT} WHERE i.id = ?`).bind(id).first();
}

async function resolveTarget(env, admin, input) {
  const taskId = optionalId(input.task_id);
  const shopId = optionalId(input.shop_id);
  if (taskId === false) return { error: 'invalid_task' };
  if (shopId === false) return { error: 'invalid_shop' };
  const taskCode = text(input.task_code);
  let task = await loadTask(env, { taskId, taskCode });
  if ((taskId || taskCode) && !task) return { error: 'invalid_task' };
  if (task && !canRunTask(admin, task)) return { error: 'invalid_task' };
  let shop = null;
  if (shopId) {
    shop = await ownedShop(env, admin, shopId);
    if (shop === false) return { error: 'invalid_shop' };
  }
  if (!task && shop) task = await soleTaskOnShop(env, admin, shop.id);
  if (!task && !shop) return { error: 'intent_target_required' };
  if (task && shop && task.shop_id && Number(task.shop_id) !== Number(shop.id)) return { error: 'invalid_shop' };
  if (task && task.status !== 'active') return { error: 'task_closed', status: 409 };
  return {
    task,
    shopId: shop?.id || task?.shop_id || null
  };
}

export async function handleIntentRoutes(request, env, url, path, admin) {
  if (!admin) return null;
  if (path !== '/api/admin/intents' && !path.startsWith('/api/admin/intents/')) return null;
  await ensureTaskIntents(env);

  if (request.method === 'GET' && path === '/api/admin/intents') {
    const taskCode = text(url.searchParams.get('task_code'));
    const status = text(url.searchParams.get('status')) || 'open';
    if (!['open', 'dismissed', 'placed', 'all'].includes(status)) return json({ error: 'invalid_status' }, 400);
    if (taskCode) {
      const task = await loadTask(env, { taskCode });
      if (!task || !canRunTask(admin, task)) return json({ error: 'task_not_found' }, 404);
    }
    const mine = !admin.isSuper || url.searchParams.get('scope') !== 'all';
    return json({ intents: await listOpenIntents(env, admin, { mine, taskCode, status }) });
  }

  if (request.method === 'POST' && path === '/api/admin/intents') {
    const input = await body(request);
    const who = text(input.who);
    if (!who) return json({ error: 'intent_who_required' }, 400);
    if (who.length > WHO_MAX) return json({ error: 'intent_who_too_long' }, 400);
    const note = text(input.note);
    if (note.length > NOTE_MAX) return json({ error: 'intent_note_too_long' }, 400);
    const target = await resolveTarget(env, admin, input);
    if (target.error) return json({ error: target.error }, target.status || 400);
    const member = await findMember(env, admin, target.task, who);
    const dup = await openDuplicate(env, {
      taskId: target.task?.id || null,
      shopId: target.shopId,
      memberId: member?.id || null,
      whoText: who
    });
    if (dup) return json({ error: 'intent_exists', intent_id: dup.id }, 409);
    try {
      const result = await env.DB.prepare(`INSERT INTO task_intents (admin_id, task_id, shop_id, member_id, who_text, note)
        VALUES (?, ?, ?, ?, ?, ?)`).bind(admin.id, target.task?.id || null, target.shopId, member?.id || null, who, note).run();
      const row = await readIntent(env, result.meta.last_row_id);
      return json({ intent: await intentPayload(env, row) }, 201);
    } catch (error) {
      if (String(error).includes('UNIQUE')) return json({ error: 'intent_exists' }, 409);
      throw error;
    }
  }

  const match = path.match(/^\/api\/admin\/intents\/(\d+)$/);
  if (!match) return json({ error: 'not_found' }, 404);
  const intentId = Number(match[1]);
  const existing = await readIntent(env, intentId);
  if (!existing || !canSeeIntent(admin, existing, false)) return json({ error: 'intent_not_found' }, 404);
  if (existing.task_id && !canRunTask(admin, existing) && !admin.isSuper) return json({ error: 'intent_not_found' }, 404);

  if (request.method !== 'PUT') return json({ error: 'not_found' }, 404);
  const input = await body(request);
  const next = {
    task_id: existing.task_id,
    shop_id: existing.shop_id,
    member_id: existing.member_id,
    who_text: existing.who_text,
    note: existing.note || '',
    status: existing.status
  };

  if (input.note !== undefined) {
    next.note = text(input.note);
    if (next.note.length > NOTE_MAX) return json({ error: 'intent_note_too_long' }, 400);
  }
  if (input.status !== undefined) {
    const status = text(input.status);
    if (!['open', 'dismissed'].includes(status)) return json({ error: 'invalid_status' }, 400);
    next.status = status;
  }
  if (input.task_id !== undefined || input.task_code !== undefined || input.shop_id !== undefined) {
    const target = await resolveTarget(env, admin, {
      task_id: input.task_id !== undefined ? input.task_id : existing.task_id,
      task_code: input.task_code,
      shop_id: input.shop_id !== undefined ? input.shop_id : existing.shop_id
    });
    if (target.error) return json({ error: target.error }, target.status || 400);
    next.task_id = target.task?.id || null;
    next.shop_id = target.shopId;
  }
  if (input.member_id !== undefined) {
    const memberId = optionalId(input.member_id);
    if (memberId === false || memberId == null) return json({ error: 'member_not_found' }, 404);
    const task = next.task_id ? await loadTask(env, { taskId: next.task_id }) : null;
    if (!await memberVisible(env, admin, task, memberId)) return json({ error: 'member_not_found' }, 404);
    next.member_id = memberId;
  } else if (!next.member_id && (input.who !== undefined || next.task_id !== existing.task_id)) {
    const who = input.who !== undefined ? text(input.who) : next.who_text;
    if (input.who !== undefined) {
      if (!who) return json({ error: 'intent_who_required' }, 400);
      if (who.length > WHO_MAX) return json({ error: 'intent_who_too_long' }, 400);
      next.who_text = who;
    }
    const task = next.task_id ? await loadTask(env, { taskId: next.task_id }) : null;
    const member = await findMember(env, admin, task, next.who_text);
    if (member) next.member_id = member.id;
  }

  if (next.member_id && next.task_id && next.status === 'open' && await assignedAfterIntent(env, next.task_id, next.member_id, existing.created_at)) {
    next.status = 'placed';
  }
  if (next.status === 'open') {
    const dup = await openDuplicate(env, {
      taskId: next.task_id,
      shopId: next.shop_id,
      memberId: next.member_id,
      whoText: next.who_text,
      exceptId: intentId
    });
    if (dup) return json({ error: 'intent_exists', intent_id: dup.id }, 409);
  }

  await env.DB.prepare(`UPDATE task_intents SET task_id = ?, shop_id = ?, member_id = ?, who_text = ?, note = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .bind(next.task_id, next.shop_id, next.member_id, next.who_text, next.note, next.status, intentId).run();
  const row = await readIntent(env, intentId);
  return json({ intent: await intentPayload(env, row) });
}
