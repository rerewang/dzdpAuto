// 名额：任务要几个账号。补齐按推荐分从高到低生成执行单，红色冲突默认跳过。
import { body, idList, json } from './common.js';
import { attachMatches } from './matching.js';
import { ensureExecutionOrders } from './executions.js';

let headcountReady = false;
export async function ensureTaskHeadcount(env) {
  if (headcountReady) return;
  const cols = await env.DB.prepare('PRAGMA table_info(tasks)').all();
  const names = new Set((cols.results || []).map(col => col.name));
  if (!names.has('headcount')) await env.DB.prepare('ALTER TABLE tasks ADD COLUMN headcount INTEGER').run();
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
  const task = await env.DB.prepare('SELECT id, task_code, title, status, owner_admin_id, headcount, voucher_default, requirement_ids FROM tasks WHERE task_code = ?').bind(taskCode).first();
  if (!task) return { error: json({ error: 'task_not_found' }, 404) };
  if (!admin.isSuper && Number(task.owner_admin_id) !== Number(admin.id)) return { error: json({ error: 'admin_forbidden' }, 403) };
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

function pickFill(rows, gap, oneAccount, alreadySelectedMembers) {
  const open = rows.filter(row => row.platform_account_id && !row.execution_order_id && !row.rejected_at);
  const conflicts = open.filter(hasConflict);
  const clean = open.filter(row => !hasConflict(row)).sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0) || String(a.created_at).localeCompare(String(b.created_at)));
  const picked = [];
  const seenMembers = new Set(alreadySelectedMembers);
  for (const row of clean) {
    if (picked.length >= gap) break;
    if (oneAccount && seenMembers.has(row.member_id)) continue;
    picked.push(row);
    seenMembers.add(row.member_id);
  }
  return { picked, skipped_conflict: conflicts.length };
}

export async function handleQuotaRoutes(request, env, url, path, admin) {
  if (!admin) return null;
  await ensureTaskHeadcount(env);
  if (request.method === 'GET' && path === '/api/admin/quotas') {
    await ensureExecutionOrders(env);
    const scope = admin.isSuper ? '' : ' AND t.owner_admin_id = ?';
    const params = admin.isSuper ? [] : [admin.id];
    const { results: tasks } = await env.DB.prepare(`SELECT t.id, t.task_code, t.title, t.status, t.headcount, t.requirement_ids, s.name AS shop_name,
      (SELECT COUNT(*) FROM execution_orders e WHERE e.task_id = t.id AND e.status <> 'cancelled') AS selected
      FROM tasks t LEFT JOIN shops s ON s.id = t.shop_id
      WHERE t.status = 'active'${scope} ORDER BY t.id DESC`).bind(...params).all();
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
    const byTask = new Map();
    for (const row of candidates) {
      if (!byTask.has(row.task_id)) byTask.set(row.task_id, []);
      byTask.get(row.task_id).push(row);
    }
    const view = tasks.map(task => {
      const headcount = task.headcount == null ? null : Number(task.headcount);
      const selected = Number(task.selected) || 0;
      const gap = headcount == null ? null : Math.max(0, headcount - selected);
      const rows = byTask.get(task.id) || [];
      const oneAccount = requirementIds(task.requirement_ids).includes('one_person_one_account');
      const selectedMembers = seatedByTask.get(task.id) || new Set();
      const fillable = gap == null ? 0 : pickFill(rows, gap, oneAccount, selectedMembers).picked.length;
      return {
        task_code: task.task_code, title: task.title, status: task.status, shop_name: task.shop_name || null,
        headcount, selected, gap, over: headcount == null ? 0 : Math.max(0, selected - headcount), fillable
      };
    }).sort((a, b) => (b.gap ?? -1) - (a.gap ?? -1) || a.task_code.localeCompare(b.task_code));
    return json({ tasks: view });
  }

  const match = path.match(/^\/api\/admin\/tasks\/([A-Za-z0-9]{6})\/quota(\/fill)?$/);
  if (!match) return null;
  const found = await visibleTask(env, match[1], admin);
  if (found.error) return found.error;
  const task = found.task;

  if (request.method === 'PUT' && !match[2]) {
    const input = await body(request);
    if (input.headcount === null || input.headcount === '') {
      await env.DB.prepare('UPDATE tasks SET headcount = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(task.id).run();
      return json({ headcount: null });
    }
    const headcount = Number(input.headcount);
    if (!Number.isInteger(headcount) || headcount < 1 || headcount > 500) return json({ error: 'invalid_quota' }, 400);
    await env.DB.prepare('UPDATE tasks SET headcount = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(headcount, task.id).run();
    return json({ headcount });
  }

  if (request.method === 'POST' && match[2] === '/fill') {
    if (task.headcount == null) return json({ error: 'quota_required' }, 400);
    await ensureExecutionOrders(env);
    const selectedRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM execution_orders WHERE task_id = ? AND status <> 'cancelled'").bind(task.id).first();
    const selected = Number(selectedRow?.n) || 0;
    const gap = Math.max(0, Number(task.headcount) - selected);
    const { results } = await env.DB.prepare(`${CANDIDATE_SQL} WHERE t.id = ?`).bind(task.id).all();
    await attachMatches(env, results, admin);
    const oneAccount = requirementIds(task.requirement_ids).includes('one_person_one_account');
    const seated = await env.DB.prepare("SELECT member_id FROM execution_orders WHERE task_id = ? AND status <> 'cancelled'").bind(task.id).all();
    const selectedMembers = new Set((seated.results || []).map(row => row.member_id));
    const { picked, skipped_conflict } = pickFill(results, gap, oneAccount, selectedMembers);
    if (picked.length) {
      const voucher = task.voucher_default ? 1 : 0;
      await env.DB.batch(picked.flatMap(row => [
        env.DB.prepare(`INSERT OR IGNORE INTO execution_orders (task_id, member_id, platform_account_id, registration_id, voucher_required, current_step)
          VALUES (?, ?, ?, ?, ?, 'dispatch')`).bind(task.id, row.member_id, row.platform_account_id, row.id, voucher),
        env.DB.prepare('UPDATE registration_accounts SET rejected_at = NULL WHERE registration_id = ? AND platform_account_id = ?').bind(row.id, row.platform_account_id)
      ]));
    }
    const after = await env.DB.prepare("SELECT COUNT(*) AS n FROM execution_orders WHERE task_id = ? AND status <> 'cancelled'").bind(task.id).first();
    const selectedAfter = Number(after?.n) || selected;
    return json({
      created: Math.max(0, selectedAfter - selected),
      skipped_conflict,
      selected: selectedAfter,
      gap: Math.max(0, Number(task.headcount) - selectedAfter)
    });
  }
  return null;
}
