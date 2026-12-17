import { json, body, text, idList } from './common.js';

let identityReady = false;

export async function ensureMemberIdentity(env) {
  if (identityReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS member_identity_groups (
      id INTEGER PRIMARY KEY,
      note TEXT,
      created_by_admin_id INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS member_identity_members (
      group_id INTEGER NOT NULL,
      member_id INTEGER NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_identity_members_group ON member_identity_members(group_id)')
  ]);
  identityReady = true;
}

const normalizeMemberCode = value => {
  const raw = text(value);
  return /^\d+$/.test(raw) ? raw.replace(/^0+(?=\d)/, '').padStart(3, '0') : null;
};

async function memberByCode(env, code) {
  const normalized = normalizeMemberCode(code);
  if (!normalized) return { error: 'invalid_member_code' };
  const member = await env.DB.prepare('SELECT id, member_code, wechat_id, wechat_nickname FROM members WHERE member_code = ?').bind(normalized).first();
  return member ? { member } : { error: 'member_not_found' };
}

async function canSeeMember(env, admin, memberId) {
  if (admin?.isSuper) return true;
  const row = await env.DB.prepare(`SELECT 1 AS ok FROM members m WHERE m.id = ? AND (
    m.created_by_admin_id = ? OR EXISTS (
      SELECT 1 FROM task_registrations r JOIN tasks t ON t.id = r.task_id
      WHERE r.member_id = m.id AND (t.owner_admin_id = ? OR t.assignee_admin_id = ?)
    )
  )`).bind(memberId, admin.id, admin.id, admin.id).first();
  return Boolean(row);
}

async function visibleMemberIds(env, admin, memberIds) {
  const ids = [...new Set(memberIds.map(Number).filter(Number.isInteger))];
  if (!ids.length || !admin) return new Set();
  if (admin?.isSuper) return new Set(ids);
  const { results } = await env.DB.prepare(`SELECT m.id FROM members m
    WHERE m.id IN (SELECT value FROM json_each(?)) AND (
      m.created_by_admin_id = ? OR EXISTS (
        SELECT 1 FROM task_registrations r JOIN tasks t ON t.id = r.task_id
        WHERE r.member_id = m.id AND (t.owner_admin_id = ? OR t.assignee_admin_id = ?)
      )
    )`).bind(idList(ids), admin.id, admin.id, admin.id).all();
  return new Set(results.map(row => Number(row.id)));
}

function publicMember(row, admin, visible) {
  if (!visible.has(Number(row.member_id))) return { hidden: true };
  return {
    member_id: Number(row.member_id),
    member_code: row.member_code,
    wechat_nickname: row.wechat_nickname || null,
    ...(admin?.isSuper ? { wechat_id: row.wechat_id } : {})
  };
}

async function groupView(env, admin, groupId) {
  const { results } = await env.DB.prepare(`SELECT g.note, m.id AS member_id, m.member_code, m.wechat_nickname, m.wechat_id
    FROM member_identity_members x
    JOIN member_identity_groups g ON g.id = x.group_id
    JOIN members m ON m.id = x.member_id
    WHERE x.group_id = ? ORDER BY m.id`).bind(groupId).all();
  const visible = await visibleMemberIds(env, admin, results.map(row => row.member_id));
  return {
    group_id: Number(groupId),
    note: results[0]?.note || null,
    members: results.map(row => publicMember(row, admin, visible))
  };
}

export async function loadGroupByMember(env, memberIds) {
  await ensureMemberIdentity(env);
  const ids = [...new Set(memberIds.map(Number).filter(Number.isInteger))];
  if (!ids.length) return new Map();
  const { results } = await env.DB.prepare(`SELECT member_id, group_id FROM member_identity_members
    WHERE member_id IN (SELECT value FROM json_each(?))`).bind(idList(ids)).all();
  return new Map(results.map(row => [Number(row.member_id), Number(row.group_id)]));
}

export const personKey = (memberId, groupByMember) => {
  const groupId = groupByMember.get(Number(memberId));
  return groupId ? `g${groupId}` : `m${memberId}`;
};

export async function linkedOrderHistory(env, memberIds) {
  await ensureMemberIdentity(env);
  const ids = [...new Set(memberIds.map(Number).filter(Number.isInteger))];
  const grouped = new Map();
  if (!ids.length) return grouped;
  const { results } = await env.DB.prepare(`SELECT src.member_id AS source_member_id, e.task_id, e.status, e.cancel_reason, e.completed_at, e.member_id,
      t.task_code, t.owner_admin_id, t.shop_id, s.dianping_shop_id, s.name AS shop_name, s.industry_id, review.done_on AS reviewed_on
    FROM member_identity_members src
    JOIN member_identity_members peer ON peer.group_id = src.group_id AND peer.member_id <> src.member_id
    JOIN execution_orders e ON e.member_id = peer.member_id
    JOIN tasks t ON t.id = e.task_id
    LEFT JOIN shops s ON s.id = t.shop_id
    LEFT JOIN execution_steps review ON review.order_id = e.id AND review.step = 'review'
    WHERE src.member_id IN (SELECT value FROM json_each(?))`).bind(idList(ids)).all();
  for (const row of results) {
    const key = Number(row.source_member_id);
    const list = grouped.get(key) || [];
    list.push({ ...row, linked: true });
    grouped.set(key, list);
  }
  return grouped;
}

export async function attachIdentity(env, rows, admin, memberIdField = 'member_id') {
  await ensureMemberIdentity(env);
  const ids = [...new Set(rows.map(row => Number(row[memberIdField])).filter(Number.isInteger))];
  if (!ids.length) return rows;
  const { results } = await env.DB.prepare(`SELECT src.member_id AS source_member_id, g.note,
      peer.member_id, m.member_code, m.wechat_nickname, m.wechat_id
    FROM member_identity_members src
    JOIN member_identity_groups g ON g.id = src.group_id
    JOIN member_identity_members peer ON peer.group_id = src.group_id AND peer.member_id <> src.member_id
    JOIN members m ON m.id = peer.member_id
    WHERE src.member_id IN (SELECT value FROM json_each(?))`).bind(idList(ids)).all();
  const visible = await visibleMemberIds(env, admin, results.map(row => row.member_id));
  const bySource = new Map();
  for (const row of results) {
    const key = Number(row.source_member_id);
    const current = bySource.get(key) || { note: row.note || null, members: [] };
    current.members.push(publicMember(row, admin, visible));
    bySource.set(key, current);
  }
  for (const row of rows) row.identity = bySource.get(Number(row[memberIdField])) || null;
  return rows;
}

export async function identityForMember(env, admin, memberId) {
  const rows = [{ member_id: memberId }];
  await attachIdentity(env, rows, admin);
  return rows[0].identity;
}

export async function samePersonOnTask(env, admin, taskId, memberId) {
  await ensureMemberIdentity(env);
  const { results } = await env.DB.prepare(`SELECT DISTINCT m.id AS member_id, m.member_code, m.wechat_nickname, m.wechat_id
    FROM member_identity_members src
    JOIN member_identity_members peer ON peer.group_id = src.group_id AND peer.member_id <> src.member_id
    JOIN members m ON m.id = peer.member_id
    JOIN execution_orders e ON e.member_id = peer.member_id AND e.task_id = ? AND e.status <> 'cancelled'
    WHERE src.member_id = ?`).bind(taskId, memberId).all();
  const visible = await visibleMemberIds(env, admin, results.map(row => row.member_id));
  return results.map(row => publicMember(row, admin, visible));
}

export async function identityRemovalStatements(env, memberId) {
  await ensureMemberIdentity(env);
  const row = await env.DB.prepare('SELECT group_id FROM member_identity_members WHERE member_id = ?').bind(memberId).first();
  if (!row) return [];
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM member_identity_members WHERE group_id = ?').bind(row.group_id).first();
  if (Number(count.n) <= 2) {
    return [
      env.DB.prepare('DELETE FROM member_identity_members WHERE group_id = ?').bind(row.group_id),
      env.DB.prepare('DELETE FROM member_identity_groups WHERE id = ?').bind(row.group_id)
    ];
  }
  return [env.DB.prepare('DELETE FROM member_identity_members WHERE member_id = ?').bind(memberId)];
}

function readNote(input) {
  if (!Object.prototype.hasOwnProperty.call(input, 'note')) return { provided: false, note: null };
  const raw = text(input.note);
  if (raw.length > 200) return { error: 'identity_note_too_long' };
  return { provided: true, note: raw || null };
}

export async function handleIdentityRoutes(request, env, path, admin) {
  if (path !== '/api/admin/member-links') return null;
  if (!admin) return json({ error: 'admin_auth_required' }, 401);
  await ensureMemberIdentity(env);
  const input = await body(request);

  if (request.method === 'POST') {
    const note = readNote(input);
    if (note.error) return json({ error: note.error }, 400);
    const left = await memberByCode(env, input.member_code);
    const right = await memberByCode(env, input.other_member_code);
    if (left.error) return json({ error: left.error }, left.error === 'invalid_member_code' ? 400 : 404);
    if (right.error) return json({ error: right.error }, right.error === 'invalid_member_code' ? 400 : 404);
    if (left.member.id === right.member.id) return json({ error: 'same_member' }, 400);
    if (!await canSeeMember(env, admin, left.member.id) || !await canSeeMember(env, admin, right.member.id)) {
      return json({ error: 'member_not_found' }, 404);
    }
    const groups = await loadGroupByMember(env, [left.member.id, right.member.id]);
    const leftGroup = groups.get(left.member.id) || null;
    const rightGroup = groups.get(right.member.id) || null;
    let groupId = leftGroup || rightGroup;
    let already = false;
    if (leftGroup && rightGroup && leftGroup === rightGroup) {
      already = true;
      groupId = leftGroup;
    } else if (leftGroup && rightGroup) {
      groupId = leftGroup;
      await env.DB.batch([
        env.DB.prepare('UPDATE member_identity_members SET group_id = ? WHERE group_id = ?').bind(leftGroup, rightGroup),
        env.DB.prepare('DELETE FROM member_identity_groups WHERE id = ?').bind(rightGroup)
      ]);
    } else if (groupId) {
      const missingId = leftGroup ? right.member.id : left.member.id;
      await env.DB.prepare('INSERT INTO member_identity_members (group_id, member_id) VALUES (?, ?)').bind(groupId, missingId).run();
    } else {
      const inserted = await env.DB.prepare(
        'INSERT INTO member_identity_groups (note, created_by_admin_id) VALUES (?, ?)'
      ).bind(note.provided ? note.note : null, admin.id).run();
      groupId = inserted.meta.last_row_id;
      await env.DB.batch([
        env.DB.prepare('INSERT INTO member_identity_members (group_id, member_id) VALUES (?, ?)').bind(groupId, left.member.id),
        env.DB.prepare('INSERT INTO member_identity_members (group_id, member_id) VALUES (?, ?)').bind(groupId, right.member.id)
      ]);
    }
    if (note.note && (already || leftGroup || rightGroup)) {
      await env.DB.prepare('UPDATE member_identity_groups SET note = ? WHERE id = ?').bind(note.note, groupId).run();
    }
    return json({ linked: true, already, ...(await groupView(env, admin, groupId)) });
  }

  if (request.method === 'DELETE') {
    const found = await memberByCode(env, input.member_code);
    if (found.error) return json({ error: found.error }, found.error === 'invalid_member_code' ? 400 : 404);
    if (!await canSeeMember(env, admin, found.member.id)) return json({ error: 'member_not_found' }, 404);
    const row = await env.DB.prepare('SELECT group_id FROM member_identity_members WHERE member_id = ?').bind(found.member.id).first();
    if (!row) return json({ error: 'not_linked' }, 404);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM member_identity_members WHERE group_id = ?').bind(row.group_id).first();
    if (Number(count.n) <= 2) {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM member_identity_members WHERE group_id = ?').bind(row.group_id),
        env.DB.prepare('DELETE FROM member_identity_groups WHERE id = ?').bind(row.group_id)
      ]);
    } else {
      await env.DB.prepare('DELETE FROM member_identity_members WHERE member_id = ?').bind(found.member.id).run();
    }
    return json({ unlinked: true });
  }

  return null;
}
