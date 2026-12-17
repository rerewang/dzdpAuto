// 发评文案（migrations/0029_task_copies.sql）
// 文案只放在任务里。执行单点「复制给达人」时自动取下一条未用文案，并生成可以直接发微信的消息。
import { json, body, optionalText, idList } from './common.js';
import { canRunTask } from './assignment.js';

export const COPY_BODY_MAX = 2000;
export const COPY_COUNT_MAX = 200;
const WEEKDAYS = '日一二三四五六';

let copiesReady = false;
export async function ensureTaskCopies(env) {
  if (copiesReady) return;
  // 不在这里声明外键：执行单表由 executions.js 补建，两边互相引用会在空库上失败。迁移文件里有外键。
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS task_copies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    order_id INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS task_copies_task_id ON task_copies(task_id, id)').run();
  await env.DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS task_copies_order ON task_copies(order_id) WHERE order_id IS NOT NULL').run();
  const taskCols = new Set((await env.DB.prepare('PRAGMA table_info(tasks)').all()).results.map(col => col.name));
  if (!taskCols.has('copy_outline_only')) await env.DB.prepare('ALTER TABLE tasks ADD COLUMN copy_outline_only INTEGER NOT NULL DEFAULT 0').run();
  if (!taskCols.has('copy_image_count')) await env.DB.prepare('ALTER TABLE tasks ADD COLUMN copy_image_count INTEGER').run();
  const orderTable = await env.DB.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'execution_orders'").first();
  if (!orderTable) return;
  const orderCols = new Set((await env.DB.prepare('PRAGMA table_info(execution_orders)').all()).results.map(col => col.name));
  for (const [name, type] of [['copy_id', 'INTEGER'], ['copy_text', 'TEXT'], ['copied_at', 'TEXT']]) {
    if (!orderCols.has(name)) await env.DB.prepare(`ALTER TABLE execution_orders ADD COLUMN ${name} ${type}`).run();
  }
  copiesReady = true;
}

// 完整文案按空行拆开；只给要点时整段是一条
export function splitCopies(value) {
  return String(value || '').replace(/\r\n/g, '\n').split(/\n[ \t]*\n/).map(part => part.trim()).filter(Boolean);
}

const truthy = value => [true, 1, '1', 'true', 'on'].includes(value);

function normalizeBodies(value, outlineOnly) {
  let bodies;
  if (Array.isArray(value)) {
    const parts = value.map(item => String(item ?? '').trim()).filter(Boolean);
    bodies = outlineOnly ? (parts.length ? [parts.join('\n\n')] : []) : parts;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    bodies = outlineOnly ? (trimmed ? [trimmed] : []) : splitCopies(value);
  } else return { error: 'invalid_copies' };
  if (bodies.length > COPY_COUNT_MAX) return { error: 'too_many_copies' };
  if (bodies.some(item => item.length > COPY_BODY_MAX)) return { error: 'copy_too_long' };
  return { bodies };
}

// 三个字段都没传时不改文案。currentOutline 用于只提交文案、没带开关时沿用任务当前模式
export function readCopyInput(input, currentOutline = false) {
  if (!['copies', 'copy_outline_only', 'copy_image_count'].some(key => input[key] !== undefined)) return null;
  const outlineOnly = input.copy_outline_only === undefined ? Boolean(currentOutline) : truthy(input.copy_outline_only);
  let imageCount;
  if (input.copy_image_count !== undefined) {
    const raw = input.copy_image_count;
    if (raw === null || raw === '') imageCount = null;
    else {
      const count = Number(raw);
      if (!Number.isInteger(count) || count < 0 || count > 30) return { error: 'invalid_copy_image_count' };
      imageCount = count;
    }
  }
  const parsed = input.copies === undefined ? null : normalizeBodies(input.copies, outlineOnly);
  if (parsed?.error) return parsed;
  return {
    outlineOnly: input.copy_outline_only === undefined ? undefined : outlineOnly,
    imageCount,
    bodies: parsed ? parsed.bodies : undefined
  };
}

export async function saveTaskCopies(env, taskId, input) {
  await ensureTaskCopies(env);
  const sets = [], params = [];
  if (input.outlineOnly !== undefined) { sets.push('copy_outline_only = ?'); params.push(input.outlineOnly ? 1 : 0); }
  if (input.imageCount !== undefined) { sets.push('copy_image_count = ?'); params.push(input.imageCount); }
  if (sets.length) await env.DB.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).bind(...params, taskId).run();
  if (!input.bodies) return;
  await env.DB.prepare('DELETE FROM task_copies WHERE task_id = ? AND order_id IS NULL').bind(taskId).run();
  if (input.bodies.length) await env.DB.batch(input.bodies.map(item => env.DB.prepare('INSERT INTO task_copies (task_id, body) VALUES (?, ?)').bind(taskId, item)));
}

export async function attachTaskCopies(env, tasks) {
  await ensureTaskCopies(env);
  if (!tasks.length) return tasks;
  const { results } = await env.DB.prepare(`SELECT c.id, c.task_id, c.body, c.order_id, m.member_code, m.wechat_nickname
    FROM task_copies c
    LEFT JOIN execution_orders e ON e.id = c.order_id
    LEFT JOIN members m ON m.id = e.member_id
    WHERE c.task_id IN (SELECT value FROM json_each(?))
    ORDER BY c.id`).bind(idList(tasks.map(task => task.id))).all();
  const byTask = new Map();
  for (const row of results || []) {
    if (!byTask.has(row.task_id)) byTask.set(row.task_id, []);
    byTask.get(row.task_id).push(row);
  }
  return tasks.map(task => {
    const rows = byTask.get(task.id) || [];
    const unused = rows.filter(row => !row.order_id);
    const outline = Boolean(task.copy_outline_only);
    return {
      ...task,
      copy_outline_only: outline,
      copy_image_count: task.copy_image_count == null ? null : Number(task.copy_image_count),
      copies_text: outline ? (unused[0]?.body || '') : unused.map(row => row.body).join('\n\n'),
      unused_copies: unused.map(row => row.body),
      used_copies: rows.filter(row => row.order_id).map(row => ({
        id: row.id, body: row.body, order_id: row.order_id, member_code: row.member_code, wechat_nickname: row.wechat_nickname
      })),
      unused_copy_count: unused.length
    };
  });
}

export function formatReviewDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
  if (!match) return null;
  const month = Number(match[2]), day = Number(match[3]);
  const weekday = new Date(Date.UTC(Number(match[1]), month - 1, day)).getUTCDay();
  return `${month}月${day}日（周${WEEKDAYS[weekday]}）`;
}

export function buildReviewMessage({ shopName, title, reviewDate, imageCount, outlineOnly, body }) {
  const lines = [`【${String(shopName || title || '探店').trim()}】发评文案`];
  const date = formatReviewDate(reviewDate);
  if (date) lines.push(`发评日期：${date}`);
  if (Number(imageCount) > 0) lines.push(`图片：${imageCount} 张，我单独发你`);
  lines.push('');
  if (outlineOnly) lines.push('要点，请用自己的话写：', body);
  else lines.push(body);
  return lines.join('\n');
}

// 还没复制过的文案退回任务。已经复制过的可能已经发给达人，不退回
export async function releaseOrderCopy(env, order) {
  await ensureTaskCopies(env);
  if (order.copy_id) await env.DB.prepare('UPDATE task_copies SET order_id = NULL WHERE id = ? AND order_id = ?').bind(order.copy_id, order.id).run();
  await env.DB.prepare('UPDATE execution_orders SET copy_id = NULL, copy_text = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(order.id).run();
}

export async function applyOrderCopyText(env, order, raw) {
  const value = optionalText(raw);
  if (value && value.length > COPY_BODY_MAX) return { error: 'copy_too_long' };
  if (!value) {
    if (order.copied_at) return { error: 'copy_already_sent' };
    await releaseOrderCopy(env, order);
    return {};
  }
  await env.DB.prepare('UPDATE execution_orders SET copy_text = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(value, order.id).run();
  return {};
}

async function claimCopy(env, taskId, orderId) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await env.DB.prepare('SELECT id, body FROM task_copies WHERE task_id = ? AND order_id IS NULL ORDER BY id LIMIT 1').bind(taskId).first();
    if (!row) return null;
    const result = await env.DB.prepare('UPDATE task_copies SET order_id = ? WHERE id = ? AND order_id IS NULL').bind(orderId, row.id).run();
    if (result.meta.changes) return row;
  }
  return null;
}

export async function copyExecutionOrders(request, env, admin) {
  await ensureTaskCopies(env);
  const input = await body(request);
  const ids = Array.isArray(input.ids) ? input.ids : [];
  if (!ids.length) return json({ error: 'items_required' }, 400);
  if (ids.length > 200) return json({ error: 'too_many_items' }, 400);
  if (ids.some(id => !Number.isInteger(Number(id)))) return json({ error: 'invalid_item' }, 400);
  const unique = [...new Set(ids.map(Number))];
  const { results } = await env.DB.prepare(`SELECT e.id, e.status, e.member_id, e.copy_id, e.copy_text,
      t.id AS task_id, t.title, t.owner_admin_id, t.assignee_admin_id, t.copy_outline_only, t.copy_image_count, s.name AS shop_name,
      m.member_code, m.wechat_nickname,
      (SELECT planned_date FROM execution_steps WHERE order_id = e.id AND step = 'review') AS review_date
    FROM execution_orders e
    JOIN tasks t ON t.id = e.task_id
    LEFT JOIN shops s ON s.id = t.shop_id
    JOIN members m ON m.id = e.member_id
    WHERE e.id IN (SELECT value FROM json_each(?))`).bind(idList(unique)).all();
  if ((results || []).length !== unique.length) return json({ error: 'execution_order_not_found' }, 404);
  if (results.some(order => !canRunTask(admin, order))) return json({ error: 'admin_forbidden' }, 403);
  const byId = new Map(results.map(order => [order.id, order]));
  const copied = [], noCopyIds = [], skippedIds = [];
  for (const order of unique.map(id => byId.get(id))) {
    if (order.status === 'cancelled') { skippedIds.push(order.id); continue; }
    let copyId = order.copy_id, text = order.copy_text;
    if (!text) {
      if (order.copy_outline_only) {
        const outline = await env.DB.prepare('SELECT id, body FROM task_copies WHERE task_id = ? AND order_id IS NULL ORDER BY id LIMIT 1').bind(order.task_id).first();
        if (!outline) { noCopyIds.push(order.id); continue; }
        copyId = outline.id;
        text = outline.body;
      } else {
        const claimed = await claimCopy(env, order.task_id, order.id);
        if (!claimed) { noCopyIds.push(order.id); continue; }
        copyId = claimed.id;
        text = claimed.body;
      }
      await env.DB.prepare('UPDATE execution_orders SET copy_id = ?, copy_text = ?, copied_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .bind(copyId, text, order.id).run();
    } else {
      await env.DB.prepare('UPDATE execution_orders SET copied_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(order.id).run();
    }
    copied.push({
      id: order.id,
      member_id: order.member_id,
      member_code: order.member_code,
      wechat_nickname: order.wechat_nickname || '',
      message: buildReviewMessage({
        shopName: order.shop_name, title: order.title, reviewDate: order.review_date,
        imageCount: order.copy_image_count, outlineOnly: order.copy_outline_only, body: text
      })
    });
  }
  const groups = [];
  const index = new Map();
  for (const item of copied) {
    if (!index.has(item.member_id)) {
      index.set(item.member_id, groups.length);
      groups.push({ member_code: item.member_code, wechat_nickname: item.wechat_nickname, parts: [] });
    }
    groups[index.get(item.member_id)].parts.push(item.message);
  }
  return json({
    groups: groups.map(group => ({ member_code: group.member_code, wechat_nickname: group.wechat_nickname, text: group.parts.join('\n\n') })),
    copied_ids: copied.map(item => item.id),
    no_copy_ids: noCopyIds,
    skipped_ids: skippedIds
  });
}
