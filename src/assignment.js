// 协助与执行人。归属 owner_admin_id 不变；assignee_admin_id 表示这张任务现在谁在做。
// 按店指派只是把这家店里归属人的任务一次性写上执行人，不另存一份店的负责人。
import { json, body, text, idList } from './common.js';

let assignmentReady = false;

export async function ensureAssignmentSchema(env) {
  if (assignmentReady) return;
  const taskCols = await env.DB.prepare('PRAGMA table_info(tasks)').all();
  if (!(taskCols.results || []).some(col => col.name === 'assignee_admin_id')) {
    await env.DB.prepare('ALTER TABLE tasks ADD COLUMN assignee_admin_id INTEGER').run();
  }
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS tasks_assignee_admin_id ON tasks(assignee_admin_id)').run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS admin_assistants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    principal_admin_id INTEGER NOT NULL,
    assistant_admin_id INTEGER NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (principal_admin_id) REFERENCES admins(id),
    FOREIGN KEY (assistant_admin_id) REFERENCES admins(id)
  )`).run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS admin_assistants_principal ON admin_assistants(principal_admin_id)').run();
  const noteTable = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'operator_notes'").first();
  if (noteTable) {
    const noteCols = await env.DB.prepare('PRAGMA table_info(operator_notes)').all();
    if (!(noteCols.results || []).some(col => col.name === 'assignee_admin_id')) {
      await env.DB.prepare('ALTER TABLE operator_notes ADD COLUMN assignee_admin_id INTEGER').run();
    }
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS operator_notes_assignee_due ON operator_notes(assignee_admin_id, due_on)').run();
  }
  assignmentReady = true;
}

export function canRunTask(admin, task) {
  if (!admin || !task) return false;
  if (admin.isSuper) return true;
  return Number(task.owner_admin_id) === Number(admin.id) || Number(task.assignee_admin_id) === Number(admin.id);
}

// 普通运营能看见的任务：自己归属的，或执行人是自己的。
export function visibleWorkSql(adminId, alias = 't') {
  return {
    sql: `(${alias}.owner_admin_id = ? OR ${alias}.assignee_admin_id = ?)`,
    params: [adminId, adminId]
  };
}

// 今天要自己做的：归属是我且没交给别人，或执行人是我。
export function myWorkSql(adminId, alias = 't') {
  return {
    sql: `((${alias}.owner_admin_id = ? AND (${alias}.assignee_admin_id IS NULL OR ${alias}.assignee_admin_id = ?)) OR ${alias}.assignee_admin_id = ?)`,
    params: [adminId, adminId, adminId]
  };
}

// 飞书：普通运营跟今天同一范围。超级管理员仍看其他人的任务，但自己交出去的不再推。
export function digestWorkSql(admin, alias = 't') {
  if (admin.isSuper) {
    return {
      sql: `NOT (${alias}.owner_admin_id = ? AND ${alias}.assignee_admin_id IS NOT NULL AND ${alias}.assignee_admin_id <> ?)`,
      params: [admin.id, admin.id]
    };
  }
  return myWorkSql(admin.id, alias);
}

export async function readAssignee(env, principalId, value) {
  await ensureAssignmentSchema(env);
  if (value === null || value === '') return { assigneeId: null };
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) return { error: 'invalid_assignee' };
  const row = await env.DB.prepare(`SELECT a.id FROM admin_assistants x
    JOIN admins a ON a.id = x.assistant_admin_id
    WHERE x.principal_admin_id = ? AND x.assistant_admin_id = ? AND a.status = 'active'`).bind(principalId, id).first();
  if (!row) return { error: 'invalid_assignee' };
  return { assigneeId: id };
}

async function notesReady(env) {
  return Boolean(await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'operator_notes'").first());
}

async function moveTaskNotes(env, principalId, taskIds, assigneeId) {
  if (!taskIds.length || !await notesReady(env)) return;
  await env.DB.prepare(`UPDATE operator_notes SET assignee_admin_id = ?, updated_at = CURRENT_TIMESTAMP
    WHERE admin_id = ? AND done_on IS NULL AND task_id IN (SELECT value FROM json_each(?))`)
    .bind(assigneeId, principalId, idList(taskIds)).run();
}

export async function setTaskAssignee(env, taskId, principalId, assigneeId) {
  await ensureAssignmentSchema(env);
  await env.DB.prepare('UPDATE tasks SET assignee_admin_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_admin_id = ?')
    .bind(assigneeId, taskId, principalId).run();
  await moveTaskNotes(env, principalId, [taskId], assigneeId);
}

// 转交归属或停用协助时，未勾完、已经交出的便签回到写下的人。协助自己写的便签不动。
export async function clearTaskAssignee(env, taskId) {
  await ensureAssignmentSchema(env);
  const statements = [env.DB.prepare('UPDATE tasks SET assignee_admin_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(taskId)];
  if (await notesReady(env)) {
    statements.push(env.DB.prepare(`UPDATE operator_notes SET assignee_admin_id = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE task_id = ? AND done_on IS NULL AND assignee_admin_id IS NOT NULL`).bind(taskId));
  }
  await env.DB.batch(statements);
}

export async function assignOwnedShop(env, admin, shopId, assigneeId) {
  await ensureAssignmentSchema(env);
  const { results } = await env.DB.prepare('SELECT id FROM tasks WHERE shop_id = ? AND owner_admin_id = ?').bind(shopId, admin.id).all();
  const ids = results.map(row => row.id);
  if (ids.length) {
    await env.DB.prepare(`UPDATE tasks SET assignee_admin_id = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id IN (SELECT value FROM json_each(?))`).bind(assigneeId, idList(ids)).run();
  }
  if (await notesReady(env)) {
    await env.DB.prepare(`UPDATE operator_notes SET assignee_admin_id = ?, updated_at = CURRENT_TIMESTAMP
      WHERE admin_id = ? AND done_on IS NULL AND (
        shop_id = ? OR task_id IN (SELECT value FROM json_each(?))
      )`).bind(assigneeId, admin.id, shopId, idList(ids)).run();
  }
  return ids.length;
}

export async function clearWorkForAssistant(env, assistantId) {
  await ensureAssignmentSchema(env);
  const statements = [
    env.DB.prepare('UPDATE tasks SET assignee_admin_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE assignee_admin_id = ?').bind(assistantId),
    env.DB.prepare('DELETE FROM admin_assistants WHERE assistant_admin_id = ?').bind(assistantId)
  ];
  if (await notesReady(env)) {
    statements.splice(1, 0, env.DB.prepare(`UPDATE operator_notes SET assignee_admin_id = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE assignee_admin_id = ?`).bind(assistantId));
  }
  await env.DB.batch(statements);
}

// 达人是否在某位管理员能用来排人的范围内：自己代建的，或出现在他能做的任务上。
export async function memberVisibleTo(env, memberId, adminId) {
  const row = await env.DB.prepare(`SELECT 1 AS ok FROM members m WHERE m.id = ? AND (
    m.created_by_admin_id = ?
    OR EXISTS (
      SELECT 1 FROM task_registrations r JOIN tasks t ON t.id = r.task_id
      WHERE r.member_id = m.id AND (t.owner_admin_id = ? OR t.assignee_admin_id = ?)
    )
    OR EXISTS (
      SELECT 1 FROM execution_orders e JOIN tasks t ON t.id = e.task_id
      WHERE e.member_id = m.id AND (t.owner_admin_id = ? OR t.assignee_admin_id = ?)
    )
  )`).bind(memberId, adminId, adminId, adminId, adminId, adminId).first();
  return Boolean(row);
}

// 在交给她的任务里填编号：超管归属能看见所有达人；普通运营归属只看见对方自己能看见的。
export async function canUseMemberOnTask(env, admin, task, memberId) {
  if (!canRunTask(admin, task)) return false;
  if (admin.isSuper || Number(task.owner_admin_id) === Number(admin.id)) {
    if (admin.isSuper) return true;
    return memberVisibleTo(env, memberId, admin.id);
  }
  const owner = await env.DB.prepare('SELECT role FROM admins WHERE id = ?').bind(task.owner_admin_id).first();
  if (owner?.role === 'super_admin') return true;
  return memberVisibleTo(env, memberId, task.owner_admin_id);
}

export function summarizeDelegated(tasks, notes, openItems, seats) {
  const byCode = new Map();
  for (const task of tasks || []) {
    byCode.set(task.task_code, {
      task_code: task.task_code,
      title: task.title,
      shop_id: task.shop_id || null,
      shop_name: task.shop_name || null,
      assignee_admin_id: task.assignee_admin_id,
      assignee_name: task.assignee_name || null,
      remaining: 0,
      notes: []
    });
  }
  for (const item of openItems || []) {
    const row = byCode.get(item.task_code);
    if (row) row.remaining += 1;
  }
  for (const seat of seats || []) {
    const row = byCode.get(seat.task_code);
    if (row) row.remaining += Number(seat.gap || 0);
  }
  const loose = [];
  for (const note of notes || []) {
    const row = note.task_code ? byCode.get(note.task_code) : null;
    if (row) row.notes.push(note);
    else loose.push(note);
  }
  return { tasks: [...byCode.values()], notes: loose };
}

const ASSISTANT_SELECT = `SELECT a.id, a.username, a.display_name, a.role, a.status, x.created_at
  FROM admin_assistants x JOIN admins a ON a.id = x.assistant_admin_id`;

export async function handleAssignmentRoutes(request, env, url, path, admin) {
  if (!admin) return null;
  await ensureAssignmentSchema(env);

  if (path === '/api/admin/assistants' && request.method === 'GET') {
    const { results } = await env.DB.prepare(`${ASSISTANT_SELECT} WHERE x.principal_admin_id = ? ORDER BY a.id`)
      .bind(admin.id).all();
    return json({ assistants: results });
  }

  if (path === '/api/admin/assistants' && request.method === 'POST') {
    const input = await body(request);
    const assistantId = Number(input.assistant_id);
    if (!Number.isInteger(assistantId) || assistantId <= 0 || assistantId === Number(admin.id)) {
      return json({ error: 'invalid_assignee' }, 400);
    }
    const target = await env.DB.prepare("SELECT id, username, display_name, role, status FROM admins WHERE id = ?").bind(assistantId).first();
    if (!target || target.status !== 'active' || target.role !== 'operator') return json({ error: 'invalid_assignee' }, 400);
    const existing = await env.DB.prepare('SELECT principal_admin_id FROM admin_assistants WHERE assistant_admin_id = ?').bind(assistantId).first();
    if (existing && Number(existing.principal_admin_id) !== Number(admin.id)) return json({ error: 'assistant_taken' }, 409);
    if (!existing) {
      await env.DB.prepare('INSERT INTO admin_assistants (principal_admin_id, assistant_admin_id) VALUES (?, ?)').bind(admin.id, assistantId).run();
    }
    const row = await env.DB.prepare(`${ASSISTANT_SELECT} WHERE x.principal_admin_id = ? AND x.assistant_admin_id = ?`)
      .bind(admin.id, assistantId).first();
    return json({ assistant: row }, existing ? 200 : 201);
  }

  const removeMatch = path.match(/^\/api\/admin\/assistants\/(\d+)$/);
  if (removeMatch && request.method === 'DELETE') {
    const assistantId = Number(removeMatch[1]);
    const existing = await env.DB.prepare('SELECT id FROM admin_assistants WHERE principal_admin_id = ? AND assistant_admin_id = ?')
      .bind(admin.id, assistantId).first();
    if (!existing) return json({ error: 'assistant_not_found' }, 404);
    await clearWorkForAssistant(env, assistantId);
    return json({ deleted: true });
  }

  const shopAssign = path.match(/^\/api\/admin\/shops\/(\d+)\/assign$/);
  if (shopAssign && request.method === 'POST') {
    const input = await body(request);
    if (!Object.prototype.hasOwnProperty.call(input, 'assignee_admin_id')) return json({ error: 'invalid_assignee' }, 400);
    const shop = await env.DB.prepare('SELECT id, owner_admin_id FROM shops WHERE id = ?').bind(Number(shopAssign[1])).first();
    if (!shop || (!admin.isSuper && Number(shop.owner_admin_id) !== Number(admin.id))) return json({ error: 'shop_not_found' }, 404);
    const parsed = await readAssignee(env, admin.id, input.assignee_admin_id);
    if (parsed.error) return json({ error: parsed.error }, 400);
    const updated = await assignOwnedShop(env, admin, shop.id, parsed.assigneeId);
    return json({ updated, assignee_admin_id: parsed.assigneeId });
  }

  const memberLookup = path.match(/^\/api\/admin\/tasks\/([^/]+)\/member$/);
  if (memberLookup && request.method === 'GET') {
    const task = await env.DB.prepare('SELECT id, task_code, owner_admin_id, assignee_admin_id FROM tasks WHERE task_code = ?')
      .bind(decodeURIComponent(memberLookup[1])).first();
    if (!task || !canRunTask(admin, task)) return json({ error: 'task_not_found' }, 404);
    const raw = text(url.searchParams.get('member_code'));
    const code = /^\d+$/.test(raw) ? raw.replace(/^0+(?=\d)/, '').padStart(3, '0') : '';
    if (!code) return json({ error: 'invalid_member_code' }, 400);
    const member = await env.DB.prepare('SELECT id, member_code, wechat_id, wechat_nickname FROM members WHERE member_code = ?').bind(code).first();
    if (!member || !await canUseMemberOnTask(env, admin, task, member.id)) return json({ error: 'member_not_found' }, 404);
    const { results: accounts } = await env.DB.prepare(`SELECT id, nickname, phone, phone_tail, uid, vip_level, review_status
      FROM platform_accounts WHERE member_id = ? AND platform = 'dianping' ORDER BY id`).bind(member.id).all();
    const { results: executions } = await env.DB.prepare(`SELECT id, platform_account_id, status, ? AS task_code
      FROM execution_orders WHERE member_id = ? AND task_id = ?`).bind(task.task_code, member.id, task.id).all();
    return json({ member, accounts, executions });
  }

  return null;
}
