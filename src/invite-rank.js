// 邀约排序：已报名和未报名分开排。先看 7 天单量，再看 14 天、30 天。红色冲突不进入名单。
import { beijingToday, idList, json, text } from './common.js';
import { ensureExecutionOrders } from './executions.js';
import { attachMatches } from './matching.js';
import { canRunTask } from './assignment.js';
import { ensureMemberIdentity, loadGroupByMember, personKey, linkedOrderHistory } from './identity.js';

const INVITE_LIMIT = 20;
const hasConflict = row => (row.match?.tags || []).some(tag => tag.level === 'conflict');

let inviteAccountReady = false;
async function ensureInviteAccountFields(env) {
  if (inviteAccountReady) return;
  const cols = await env.DB.prepare('PRAGMA table_info(platform_accounts)').all();
  const names = new Set((cols.results || []).map(col => col.name));
  if (!names.has('meituan_level')) await env.DB.prepare('ALTER TABLE platform_accounts ADD COLUMN meituan_level TEXT').run();
  if (!names.has('nickname')) await env.DB.prepare('ALTER TABLE platform_accounts ADD COLUMN nickname TEXT').run();
  if (!names.has('review_status')) await env.DB.prepare("ALTER TABLE platform_accounts ADD COLUMN review_status TEXT NOT NULL DEFAULT 'approved'").run();
  inviteAccountReady = true;
}

export function parseMemberCodes(value) {
  if (value == null || value === '') return [];
  let raw = value;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try { raw = JSON.parse(trimmed); } catch { raw = trimmed.split(/[,\s]+/); }
    } else {
      raw = trimmed.split(/[,\s]+/);
    }
  }
  if (!Array.isArray(raw)) return [];
  const codes = [];
  const seen = new Set();
  for (const item of raw) {
    const digits = text(item);
    if (!/^\d+$/.test(digits)) continue;
    const code = digits.replace(/^0+(?=\d)/, '').padStart(3, '0');
    if (seen.has(code)) continue;
    seen.add(code);
    codes.push(code);
  }
  return codes;
}

const emptyStats = () => ({ completed_count: 0, pending_count: 0, orders_7d: 0, orders_14d: 0, orders_30d: 0, recent_7d: 0, last_done_on: '' });

function orderDay(order) {
  if (order.reviewed_on) return String(order.reviewed_on).slice(0, 10);
  if (order.status === 'completed') return String(order.completed_at || '').slice(0, 10);
  if (order.created_at) return String(order.created_at).slice(0, 10);
  return order.status === 'pending' ? beijingToday() : '';
}

function addOrderStats(item, order, windows) {
  if (order.status === 'cancelled') return;
  if (order.status === 'completed') item.completed_count += 1;
  if (order.status === 'pending') item.pending_count += 1;
  const day = orderDay(order);
  if (!day) return;
  if (day >= windows.d7) item.orders_7d += 1;
  if (day >= windows.d14) item.orders_14d += 1;
  if (day >= windows.d30) item.orders_30d += 1;
  item.recent_7d = item.orders_7d;
  if (day > item.last_done_on) item.last_done_on = day;
}

export function compareInviteRows(a, b) {
  return Number(a.orders_7d || 0) - Number(b.orders_7d || 0)
    || Number(a.orders_14d || 0) - Number(b.orders_14d || 0)
    || Number(a.orders_30d || 0) - Number(b.orders_30d || 0)
    || String(a.last_done_on || '').localeCompare(String(b.last_done_on || ''))
    || (a.review_status === 'approved' ? 0 : 1) - (b.review_status === 'approved' ? 0 : 1)
    || Number(a.member_id) - Number(b.member_id)
    || Number(a.platform_account_id) - Number(b.platform_account_id);
}

export function pickBestPerPerson(rows, groupByMember = new Map()) {
  const best = new Map();
  for (const row of rows) {
    const key = personKey(row.member_id, groupByMember);
    const prev = best.get(key);
    if (!prev || compareInviteRows(row, prev) < 0) best.set(key, row);
  }
  return [...best.values()].sort(compareInviteRows);
}

function inviteView(row) {
  return {
    member_id: row.member_id,
    member_code: row.member_code,
    wechat_id: row.wechat_id,
    wechat_nickname: row.wechat_nickname || null,
    platform_account_id: row.platform_account_id,
    phone: row.phone,
    uid: row.uid,
    vip_level: row.vip_level || null,
    meituan_level: row.meituan_level || null,
    nickname: row.nickname || null,
    review_status: row.review_status,
    registered: Boolean(row.registered),
    completed_count: Number(row.completed_count || 0),
    pending_count: Number(row.pending_count || 0),
    orders_7d: Number(row.orders_7d || 0),
    orders_14d: Number(row.orders_14d || 0),
    orders_30d: Number(row.orders_30d || 0),
    recent_7d: Number(row.orders_7d || row.recent_7d || 0),
    last_done_on: row.last_done_on || null,
    match: row.match
  };
}

async function loadVisibleAccounts(env, task, admin) {
  let scopeAdmin = admin;
  if (!admin.isSuper && Number(task.assignee_admin_id) === Number(admin.id) && Number(task.owner_admin_id) !== Number(admin.id)) {
    const owner = await env.DB.prepare('SELECT role FROM admins WHERE id = ?').bind(task.owner_admin_id).first();
    scopeAdmin = { id: task.owner_admin_id, isSuper: owner?.role === 'super_admin' };
  }
  const binds = [];
  let scope = '';
  if (!scopeAdmin.isSuper) {
    scope = ` AND (m.created_by_admin_id = ? OR EXISTS (
        SELECT 1 FROM task_registrations r JOIN tasks ot ON ot.id = r.task_id
        WHERE r.member_id = m.id AND (ot.owner_admin_id = ? OR ot.assignee_admin_id = ?)))`;
    binds.push(scopeAdmin.id, scopeAdmin.id, scopeAdmin.id);
  }
  const { results } = await env.DB.prepare(`SELECT m.id AS member_id, m.member_code, m.wechat_id, m.wechat_nickname,
      pa.id AS platform_account_id, pa.phone, pa.uid, pa.vip_level, pa.meituan_level, pa.nickname, pa.review_status
    FROM members m
    JOIN platform_accounts pa ON pa.member_id = m.id AND pa.platform = 'dianping'
    WHERE m.status = 'active'${scope}`).bind(...binds).all();
  return { rows: results, scope: scopeAdmin.isSuper ? 'all' : 'own' };
}

export async function rankInviteTalents(env, task, admin, { memberCodes = [], limit = INVITE_LIMIT } = {}) {
  await ensureExecutionOrders(env);
  await ensureMemberIdentity(env);
  await ensureInviteAccountFields(env);
  const { rows, scope } = await loadVisibleAccounts(env, task, admin);
  const memberIds = [...new Set(rows.map(row => Number(row.member_id)))];
  const groupByMember = await loadGroupByMember(env, memberIds);
  const registeredIds = new Set();
  if (memberIds.length) {
    const { results: regs } = await env.DB.prepare(`SELECT DISTINCT r.member_id
      FROM task_registrations r
      JOIN registration_accounts ra ON ra.registration_id = r.id
      WHERE r.task_id = ? AND ra.rejected_at IS NULL`).bind(task.id).all();
    for (const row of regs) registeredIds.add(Number(row.member_id));
  }
  const named = new Set(memberCodes);
  const namedFound = new Set();
  for (const row of rows) {
    const code = String(row.member_code).padStart(3, '0');
    if (!named.has(code)) continue;
    registeredIds.add(Number(row.member_id));
    namedFound.add(code);
  }
  const assigned = new Set();
  if (memberIds.length) {
    const { results: orders } = await env.DB.prepare(`SELECT DISTINCT member_id FROM execution_orders
      WHERE task_id = ? AND status <> 'cancelled'`).bind(task.id).all();
    for (const row of orders) assigned.add(Number(row.member_id));
  }

  const windows = { d7: beijingToday(-7), d14: beijingToday(-14), d30: beijingToday(-30) };
  const stats = new Map();
  if (memberIds.length) {
    const scopeSql = admin.isSuper ? '' : ' AND t.owner_admin_id = ?';
    const params = admin.isSuper ? [idList(memberIds)] : [idList(memberIds), admin.id];
    const { results: history } = await env.DB.prepare(`SELECT e.member_id, e.status, e.completed_at, e.created_at,
        (SELECT done_on FROM execution_steps st WHERE st.order_id = e.id AND st.step = 'review' AND st.done_on IS NOT NULL LIMIT 1) AS reviewed_on
      FROM execution_orders e JOIN tasks t ON t.id = e.task_id
      WHERE e.status <> 'cancelled' AND e.member_id IN (SELECT value FROM json_each(?))${scopeSql}`).bind(...params).all();
    for (const order of history) {
      const id = Number(order.member_id);
      if (!stats.has(id)) stats.set(id, emptyStats());
      addOrderStats(stats.get(id), order, windows);
    }
    const linked = await linkedOrderHistory(env, memberIds);
    for (const [memberId, orders] of linked) {
      if (!stats.has(memberId)) stats.set(memberId, emptyStats());
      const item = stats.get(memberId);
      for (const order of orders) {
        if (!admin.isSuper && Number(order.owner_admin_id) !== Number(admin.id)) continue;
        addOrderStats(item, order, windows);
      }
    }
  }

  const scored = rows.map(row => {
    const item = stats.get(Number(row.member_id)) || emptyStats();
    return {
      ...row,
      ...item,
      registered: registeredIds.has(Number(row.member_id)),
      task_id: task.id,
      requirement_ids: task.requirement_ids,
      shop_id: task.shop_id,
      shop_name: task.shop_name,
      shop_dianping_id: task.shop_dianping_id,
      shop_industry_id: task.shop_industry_id
    };
  });
  await attachMatches(env, scored, admin);

  const skipped = [];
  const skippedKeys = new Set();
  const skip = item => {
    const key = `${item.member_code}:${item.reason}`;
    if (skippedKeys.has(key)) return;
    skippedKeys.add(key);
    skipped.push(item);
  };
  for (const code of memberCodes) {
    if (!namedFound.has(code)) skip({ member_code: code, reason: 'member_not_found' });
  }

  const usable = [];
  for (const row of scored) {
    const code = String(row.member_code).padStart(3, '0');
    if (assigned.has(Number(row.member_id))) {
      if (row.registered) skip({ member_code: code, reason: 'already_assigned' });
      continue;
    }
    if (hasConflict(row)) {
      if (row.registered) {
        const tag = (row.match?.tags || []).find(item => item.level === 'conflict');
        skip({ member_code: code, reason: tag?.code || 'conflict', text: tag?.text || '' });
      }
      continue;
    }
    usable.push(row);
  }

  const registered = pickBestPerPerson(usable.filter(row => row.registered), groupByMember);
  const unregistered = pickBestPerPerson(usable.filter(row => !row.registered), groupByMember);
  const notes = [];
  if (String(task.extra_requirements || '').trim()) notes.push('补充要求需要人工对照');
  return {
    task_code: task.task_code,
    title: task.title,
    status: task.status,
    scope,
    notes,
    registered: registered.slice(0, limit).map(inviteView),
    unregistered: unregistered.slice(0, limit).map(inviteView),
    registered_total: registered.length,
    unregistered_total: unregistered.length,
    skipped
  };
}

export async function handleInviteRankRoutes(request, env, url, path, admin) {
  if (!admin || request.method !== 'GET') return null;
  const match = path.match(/^\/api\/admin\/tasks\/([A-Za-z0-9]{6})\/invite-ranks$/);
  if (!match) return null;
  const task = await env.DB.prepare(`SELECT t.id, t.task_code, t.title, t.status, t.owner_admin_id, t.assignee_admin_id, t.requirement_ids, t.extra_requirements,
      t.shop_id, s.name AS shop_name, s.dianping_shop_id AS shop_dianping_id, s.industry_id AS shop_industry_id
    FROM tasks t LEFT JOIN shops s ON s.id = t.shop_id WHERE t.task_code = ?`).bind(match[1]).first();
  if (!task) return json({ error: 'task_not_found' }, 404);
  if (!canRunTask(admin, task)) return json({ error: 'admin_forbidden' }, 403);
  const memberCodes = parseMemberCodes(url.searchParams.get('member_codes'));
  const limitRaw = Number(url.searchParams.get('limit') || INVITE_LIMIT);
  const limit = Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 50 ? limitRaw : INVITE_LIMIT;
  return json(await rankInviteTalents(env, task, admin, { memberCodes, limit }));
}
