// 每个管理员自己的 Agent 对话。只存用户原文、回复和步骤摘要，不存工具返回的原始数据。
import { text } from '../common.js';

const ID_RE = /^[0-9a-f]{12}$/;
const LIST_LIMIT = 50;
const TITLE_LIMIT = 40;
const CONTENT_LIMIT = 4000;

export function newConversationId() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export function conversationTitle(content) {
  const title = String(content || '').replace(/\s+/g, ' ').trim().slice(0, TITLE_LIMIT);
  return title || '新对话';
}

export function readConversationTitle(input) {
  const title = text(input?.title).replace(/\s+/g, ' ').trim().slice(0, TITLE_LIMIT);
  if (!title) return { error: 'invalid_conversation', field: 'title' };
  return { title };
}

export function readChatInput(input) {
  const content = text(input?.content).slice(0, CONTENT_LIMIT);
  if (!content) return { error: 'invalid_chat', field: 'content' };
  const id = text(input?.conversation_id);
  if (id && !ID_RE.test(id)) return { error: 'invalid_chat', field: 'conversation_id' };
  return { content, conversation_id: id || null };
}

function conversationView(row) {
  return { id: row.id, title: row.title, created_at: row.created_at, updated_at: row.updated_at };
}

function messageView(row) {
  let steps = null;
  if (row.steps_json) {
    try { steps = JSON.parse(row.steps_json); } catch { steps = null; }
  }
  return { role: row.role, content: row.content, ...(Array.isArray(steps) && steps.length ? { steps } : {}), created_at: row.created_at };
}

export async function listConversations(env, admin, query) {
  const q = text(query).slice(0, TITLE_LIMIT);
  const like = `%${q.replace(/[\\%_]/g, ch => `\\${ch}`)}%`;
  const sql = q
    ? `SELECT id, title, created_at, updated_at FROM agent_conversations
        WHERE admin_id = ? AND title LIKE ? ESCAPE '\\' ORDER BY updated_at DESC, id DESC LIMIT ?`
    : `SELECT id, title, created_at, updated_at FROM agent_conversations
        WHERE admin_id = ? ORDER BY updated_at DESC, id DESC LIMIT ?`;
  const { results } = q
    ? await env.DB.prepare(sql).bind(admin.id, like, LIST_LIMIT).all()
    : await env.DB.prepare(sql).bind(admin.id, LIST_LIMIT).all();
  return results.map(conversationView);
}

export async function getConversation(env, admin, id) {
  if (!ID_RE.test(id || '')) return null;
  const row = await env.DB.prepare('SELECT id, title, created_at, updated_at FROM agent_conversations WHERE id = ? AND admin_id = ?')
    .bind(id, admin.id).first();
  if (!row) return null;
  const { results } = await env.DB.prepare('SELECT role, content, steps_json, created_at FROM agent_messages WHERE conversation_id = ? ORDER BY id')
    .bind(id).all();
  return { ...conversationView(row), messages: results.map(messageView) };
}

export async function recentMessages(env, id) {
  const { results } = await env.DB.prepare('SELECT role, content FROM agent_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 20')
    .bind(id).all();
  return results.reverse()
    .filter(row => (row.role === 'user' || row.role === 'assistant') && String(row.content || '').trim())
    .map(row => ({ role: row.role, content: String(row.content).trim().slice(0, CONTENT_LIMIT) }));
}

export async function renameConversation(env, admin, id, title) {
  if (!ID_RE.test(id || '')) return null;
  const existing = await env.DB.prepare('SELECT id FROM agent_conversations WHERE id = ? AND admin_id = ?').bind(id, admin.id).first();
  if (!existing) return null;
  await env.DB.prepare('UPDATE agent_conversations SET title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND admin_id = ?')
    .bind(title, id, admin.id).run();
  return getConversation(env, admin, id);
}

export async function deleteConversation(env, admin, id) {
  if (!ID_RE.test(id || '')) return false;
  const row = await env.DB.prepare('SELECT id FROM agent_conversations WHERE id = ? AND admin_id = ?').bind(id, admin.id).first();
  if (!row) return false;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM agent_messages WHERE conversation_id = ?').bind(id),
    env.DB.prepare('DELETE FROM agent_conversations WHERE id = ? AND admin_id = ?').bind(id, admin.id)
  ]);
  return true;
}

async function saveChatTurn(env, admin, { conversationId, content, reply, steps }) {
  const title = conversationTitle(content);
  const stepsJson = steps?.length ? JSON.stringify(steps) : null;
  let id = conversationId;
  if (!id) {
    id = newConversationId();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO agent_conversations (id, admin_id, title, created_at, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)')
        .bind(id, admin.id, title),
      env.DB.prepare('INSERT INTO agent_messages (conversation_id, role, content, created_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)')
        .bind(id, 'user', content),
      env.DB.prepare('INSERT INTO agent_messages (conversation_id, role, content, steps_json, created_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)')
        .bind(id, 'assistant', reply, stepsJson)
    ]);
  } else {
    const existing = await env.DB.prepare('SELECT id, title FROM agent_conversations WHERE id = ? AND admin_id = ?').bind(id, admin.id).first();
    if (!existing) return { error: 'conversation_not_found', status: 404 };
    await env.DB.batch([
      env.DB.prepare('INSERT INTO agent_messages (conversation_id, role, content, created_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)')
        .bind(id, 'user', content),
      env.DB.prepare('INSERT INTO agent_messages (conversation_id, role, content, steps_json, created_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)')
        .bind(id, 'assistant', reply, stepsJson),
      env.DB.prepare('UPDATE agent_conversations SET title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND admin_id = ?')
        .bind(existing.title === '新对话' ? title : existing.title, id, admin.id)
    ]);
  }
  return { conversation: await getConversation(env, admin, id) };
}

// 模型成功后才写入。run 收到的历史来自数据库，不采用浏览器传来的消息。
export async function completeChatTurn(env, admin, input, run) {
  const parsed = readChatInput(input);
  if (parsed.error) return { error: parsed.error, status: 400 };
  if (parsed.conversation_id) {
    const owned = await env.DB.prepare('SELECT id FROM agent_conversations WHERE id = ? AND admin_id = ?')
      .bind(parsed.conversation_id, admin.id).first();
    if (!owned) return { error: 'conversation_not_found', status: 404 };
  }
  const prior = parsed.conversation_id ? await recentMessages(env, parsed.conversation_id) : [];
  const messages = [...prior, { role: 'user', content: parsed.content }].slice(-20);
  const result = await run(messages);
  if (result?.error) return { error: result.error, detail: result.detail, status: result.status || 502 };
  if (result?.cancelled) {
    const saved = await saveChatTurn(env, admin, {
      conversationId: parsed.conversation_id,
      content: parsed.content,
      reply: result.reply || '已停止。',
      steps: result.steps || []
    });
    if (saved.error) return saved;
    return { cancelled: true, reply: result.reply || '已停止。', steps: result.steps || [], conversation: saved.conversation };
  }
  const saved = await saveChatTurn(env, admin, {
    conversationId: parsed.conversation_id,
    content: parsed.content,
    reply: result.reply,
    steps: result.steps || []
  });
  if (saved.error) return saved;
  return { reply: result.reply, steps: result.steps || [], conversation: saved.conversation };
}
