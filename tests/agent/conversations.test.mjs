import assert from 'node:assert/strict';
import test from 'node:test';
import { completeChatTurn, conversationTitle, deleteConversation, getConversation, listConversations, readConversationTitle, renameConversation } from '../../src/agent/conversations.js';

function memoryDb() {
  const convs = [];
  const msgs = [];
  let clock = 0;
  let msgId = 0;
  const now = () => {
    clock += 1;
    return new Date(Date.UTC(2026, 0, 1, 0, 0, clock)).toISOString().slice(0, 19).replace('T', ' ');
  };
  const owned = (id, adminId) => convs.find(row => row.id === id && row.admin_id === adminId) || null;
  function exec(sql, args) {
    const q = sql.replace(/\s+/g, ' ');
    if (q.includes('INSERT INTO agent_conversations')) {
      const at = now();
      convs.push({ id: args[0], admin_id: args[1], title: args[2], created_at: at, updated_at: at });
      return { run: 1 };
    }
    if (q.includes('INSERT INTO agent_messages') && q.includes('steps_json')) {
      msgs.push({ id: ++msgId, conversation_id: args[0], role: args[1], content: args[2], steps_json: args[3], created_at: now() });
      return { run: 1 };
    }
    if (q.includes('INSERT INTO agent_messages')) {
      msgs.push({ id: ++msgId, conversation_id: args[0], role: args[1], content: args[2], steps_json: null, created_at: now() });
      return { run: 1 };
    }
    if (q.includes('UPDATE agent_conversations SET title')) {
      const row = owned(args[1], args[2]);
      if (row) { row.title = args[0]; row.updated_at = now(); }
      return { run: row ? 1 : 0 };
    }
    if (q.includes('DELETE FROM agent_messages')) {
      for (let i = msgs.length - 1; i >= 0; i -= 1) if (msgs[i].conversation_id === args[0]) msgs.splice(i, 1);
      return { run: 1 };
    }
    if (q.includes('DELETE FROM agent_conversations')) {
      const index = convs.findIndex(row => row.id === args[0] && row.admin_id === args[1]);
      if (index >= 0) convs.splice(index, 1);
      return { run: index >= 0 ? 1 : 0 };
    }
    if (q.includes('SELECT role, content, steps_json')) {
      return { all: msgs.filter(row => row.conversation_id === args[0]).sort((a, b) => a.id - b.id) };
    }
    if (q.includes('SELECT role, content FROM agent_messages')) {
      return { all: msgs.filter(row => row.conversation_id === args[0]).sort((a, b) => b.id - a.id).slice(0, 20) };
    }
    if (q.includes('title LIKE')) {
      const needle = String(args[1]).replace(/^%/, '').replace(/%$/, '').replace(/\\([%_\\])/g, '$1');
      return { all: convs.filter(row => row.admin_id === args[0] && row.title.includes(needle)).sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id.localeCompare(a.id)).slice(0, args[2]) };
    }
    if (q.includes('SELECT id, title, created_at, updated_at FROM agent_conversations WHERE id')) {
      const row = owned(args[0], args[1]);
      return { first: row ? { id: row.id, title: row.title, created_at: row.created_at, updated_at: row.updated_at } : null };
    }
    if (q.includes('SELECT id, title FROM agent_conversations')) {
      const row = owned(args[0], args[1]);
      return { first: row ? { id: row.id, title: row.title } : null };
    }
    if (q.includes('SELECT id FROM agent_conversations')) {
      const row = owned(args[0], args[1]);
      return { first: row ? { id: row.id } : null };
    }
    if (q.includes('SELECT id, title, created_at, updated_at FROM agent_conversations')) {
      return { all: convs.filter(row => row.admin_id === args[0]).sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id.localeCompare(a.id)).slice(0, args[1]) };
    }
    throw new Error(`未识别的 SQL：${q}`);
  }
  return {
    prepare(sql) {
      return { bind(...args) {
        const run = async () => ({ meta: { changes: exec(sql, args).run || 0 } });
        return {
          first: async () => exec(sql, args).first ?? null,
          all: async () => ({ results: exec(sql, args).all || [] }),
          run,
          sql, args
        };
      } };
    },
    async batch(statements) {
      for (const statement of statements) await statement.run();
    }
  };
}

const admin = { id: 7 };
const other = { id: 8 };

test('第一条消息成为标题，别人看不到这条对话', async () => {
  const env = { DB: memoryDb() };
  const saved = await completeChatTurn(env, admin, { content: '今天哪些任务还缺名额' }, async () => ({ reply: '还缺 2 个', steps: [{ name: 'dzdp_list_quotas', ok: true }] }));
  assert.equal(saved.conversation.title, '今天哪些任务还缺名额');
  assert.equal(saved.conversation.messages.length, 2);
  assert.deepEqual(saved.conversation.messages[1].steps, [{ name: 'dzdp_list_quotas', ok: true }]);
  assert.equal(await getConversation(env, other, saved.conversation.id), null);
  assert.deepEqual(await listConversations(env, other, ''), []);
  assert.equal(await deleteConversation(env, other, saved.conversation.id), false);
  const found = await listConversations(env, admin, '名额');
  assert.equal(found.length, 1);
  assert.deepEqual(await listConversations(env, admin, '没有'), []);
});

test('模型失败时不写入对话', async () => {
  const env = { DB: memoryDb() };
  const failed = await completeChatTurn(env, admin, { content: '你好' }, async () => ({ error: 'model_request_failed', status: 502 }));
  assert.equal(failed.error, 'model_request_failed');
  assert.deepEqual(await listConversations(env, admin, ''), []);
  const missing = await completeChatTurn(env, admin, { conversation_id: 'abc123abc123', content: '再试' }, async () => ({ reply: '不该出现' }));
  assert.equal(missing.error, 'conversation_not_found');
});

test('再次打开时模型只看到库里最近 20 条', async () => {
  const env = { DB: memoryDb() };
  let id = null;
  for (let i = 0; i < 12; i += 1) {
    const saved = await completeChatTurn(env, admin, { conversation_id: id, content: `问 ${i}` }, async () => ({ reply: `答 ${i}`, steps: [] }));
    id = saved.conversation.id;
  }
  let seen = [];
  await completeChatTurn(env, admin, { conversation_id: id, content: '最新的问题' }, async messages => {
    seen = messages;
    return { reply: '好', steps: [] };
  });
  assert.equal(seen.length, 20);
  assert.equal(seen.at(-1).content, '最新的问题');
  assert.equal(seen.some(item => item.content === '问 0'), false);
  assert.equal(seen.some(item => item.content === '问 2'), false);
  assert.equal(seen.some(item => item.content === '问 3'), true);
});

test('改名只影响自己的对话，标题去掉多余空白', async () => {
  const env = { DB: memoryDb() };
  const saved = await completeChatTurn(env, admin, { content: '  第一句\n还很长  ' }, async () => ({ reply: '收到', steps: [] }));
  assert.equal(conversationTitle('  第一句\n还很长  '), '第一句 还很长');
  assert.equal(readConversationTitle({ title: '  名额  ' }).title, '名额');
  assert.equal(readConversationTitle({ title: '   ' }).error, 'invalid_conversation');
  assert.equal(saved.conversation.title, '第一句 还很长');
  const renamed = await renameConversation(env, admin, saved.conversation.id, '名额');
  assert.equal(renamed.title, '名额');
  assert.equal(await renameConversation(env, other, saved.conversation.id, '别人的'), null);
  assert.equal((await getConversation(env, admin, saved.conversation.id)).title, '名额');
});
