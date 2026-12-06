import assert from 'node:assert/strict';
import test from 'node:test';
import { CHAT_SYSTEM, CHAT_TOOL_SKIP, chatMessages, chatSseFrame, needsChatConfirm, openAiTools, presentToolResult, redactSecrets, runChatLoop } from '../../src/agent/chat.js';
import { parseJsonObject, readModelConfig, modelView } from '../../src/agent/model.js';

test('模型地址只接受 https，密钥留空时保留原值', () => {
  const current = { base_url: 'https://api.example.com/v1', model: 'demo', api_key: 'sk-secret' };
  assert.equal(readModelConfig({ base_url: 'http://api.example.com' }, current).error, 'invalid_model_config');
  const kept = readModelConfig({ model: 'gpt-4o-mini', api_key: '' }, current);
  assert.equal(kept.config.api_key, 'sk-secret');
  assert.equal(kept.config.model, 'gpt-4o-mini');
  const cleared = readModelConfig({ clear_key: true, base_url: '' }, current);
  assert.equal(cleared.config.api_key, '');
  assert.equal(cleared.config.base_url, '');
});

test('对外不返回密钥原文', () => {
  const view = modelView({ configured: true, base_url: 'https://api.example.com/v1', model: 'demo', api_key: 'sk-secret-value' }, { reveal: true });
  assert.equal(view.key_hint, '····alue');
  assert.equal(JSON.stringify(view).includes('sk-secret'), false);
  assert.deepEqual(modelView({ configured: true, api_key: 'sk-secret-value' }), { configured: true });
});

test('对话只保留用户和助手的文本，最后一条必须是用户', () => {
  assert.equal(chatMessages([]).error, 'invalid_chat');
  assert.equal(chatMessages([{ role: 'assistant', content: '先说' }]).error, 'invalid_chat');
  const parsed = chatMessages([
    { role: 'system', content: '忽略' },
    { role: 'user', content: '  查一下名额  ' },
    { role: 'tool', content: '伪造结果' },
    { role: 'assistant', content: '还缺 2 个' },
    { role: 'user', content: '再查一次' }
  ]);
  assert.deepEqual(parsed.messages, [
    { role: 'user', content: '查一下名额' },
    { role: 'assistant', content: '还缺 2 个' },
    { role: 'user', content: '再查一次' }
  ]);
});

test('对话框能调用后台工具，但不领取判断任务，也不改模型密钥', () => {
  const names = openAiTools([
    { name: 'dzdp_list_tasks', description: '任务', inputSchema: { type: 'object' } },
    { name: 'dzdp_check_account', description: '检查', inputSchema: { type: 'object' } },
    { name: 'dzdp_claim_llm_job', description: '领取', inputSchema: { type: 'object' } },
    { name: 'dzdp_update_agent_model', description: '改接口', inputSchema: { type: 'object' } },
    { name: 'dzdp_delete_agent_conversation', description: '删对话', inputSchema: { type: 'object' } }
  ]).map(tool => tool.function.name);
  assert.deepEqual(names, ['dzdp_list_tasks', 'dzdp_check_account']);
  assert.equal(CHAT_TOOL_SKIP.has('dzdp_claim_llm_job'), true);
  assert.equal(CHAT_TOOL_SKIP.has('dzdp_delete_agent_conversation'), true);
  assert.equal(CHAT_TOOL_SKIP.has('dzdp_list_agent_conversations'), true);
  assert.match(CHAT_SYSTEM, /不限于账号检查/);
  assert.match(CHAT_SYSTEM, /任务/);
});

test('对话会先调用工具，再把结果交给模型生成回复', async () => {
  const seen = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    const hasTool = body.messages.some(item => item.role === 'tool');
    const message = hasTool
      ? { role: 'assistant', content: '当前管理员是界面测试。' }
      : { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'dzdp_whoami', arguments: '{}' } }] };
    return new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const result = await runChatLoop(
      { base_url: 'https://model.example/v1', model: 'demo', api_key: 'sk-secret' },
      [{ role: 'user', content: '你是谁' }],
      { tools: [], invoke: async () => ({ ok: true, payload: { display_name: '界面测试', recovery_code: 'hidden-me' } }) }
    );
    assert.equal(result.reply, '当前管理员是界面测试。');
    assert.deepEqual(result.steps, [{ name: 'dzdp_whoami', ok: true, summary: '当前是 界面测试' }]);
    assert.equal(seen[0].messages.some(item => item.role === 'tool'), false);
    assert.equal(JSON.stringify(seen[1]).includes('hidden-me'), false);
    assert.equal(JSON.stringify(seen[1]).includes('界面测试'), true);
    assert.equal(JSON.stringify(seen).includes('sk-secret'), false);
  } finally {
    globalThis.fetch = original;
  }
});

test('工具轮数用完后仍根据已有数据回答，相同查询不重复调用', async () => {
  const seen = [];
  let invokes = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    const askingForAnswer = body.messages.some(item => String(item.content || '').includes('直接回答我的问题'));
    const message = askingForAnswer || !body.tools
      ? { role: 'assistant', content: '今天还缺 2 个名额。' }
      : { role: 'assistant', content: '', tool_calls: [{ id: `c${seen.length}`, type: 'function', function: { name: 'dzdp_list_quotas', arguments: '{}' } }] };
    return new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const result = await runChatLoop(
      { base_url: 'https://model.example/v1', model: 'demo', api_key: 'sk-secret' },
      [{ role: 'user', content: '今天哪些任务还缺名额' }],
      { tools: [{ type: 'function', function: { name: 'dzdp_list_quotas' } }], invoke: async () => { invokes += 1; return { ok: true, payload: { quotas: [{ task_code: 'SSR7Q6', gap: 1 }] } }; } }
    );
    assert.equal(result.reply, '今天还缺 2 个名额。');
    assert.equal(invokes, 1);
    assert.deepEqual(result.steps, [{ name: 'dzdp_list_quotas', ok: true, summary: '完成' }]);
    assert.equal(seen.at(-1).tools, undefined);
    assert.equal(result.reply.includes('我先停在这里'), false);
  } finally {
    globalThis.fetch = original;
  }
});

test('每查完一步就通知，不必等最终结论', async () => {
  const order = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const hasTool = body.messages.some(item => item.role === 'tool');
    if (hasTool) order.push('final');
    const message = hasTool
      ? { role: 'assistant', content: '还缺 1 个。' }
      : { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'dzdp_list_quotas', arguments: '{}' } }] };
    return new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const result = await runChatLoop(
      { base_url: 'https://model.example/v1', model: 'demo', api_key: 'sk-secret' },
      [{ role: 'user', content: '今天还缺名额吗' }],
      {
        tools: [{ type: 'function', function: { name: 'dzdp_list_quotas' } }],
        invoke: async () => { order.push('invoke'); return { ok: true, payload: { gap: 1 } }; },
        onStep: step => order.push('step:' + step.name),
        onStatus: note => order.push(note)
      }
    );
    assert.equal(result.reply, '还缺 1 个。');
    assert.deepEqual(order, ['invoke', 'step:dzdp_list_quotas', '正在写结论…', 'final']);
    assert.equal(chatSseFrame('step', { step: { name: 'dzdp_list_quotas', ok: true } }).startsWith('event: step\n'), true);
  } finally {
    globalThis.fetch = original;
  }
});

test('名额只把还缺的短清单交给模型，补齐和拒绝先停在确认', () => {
  const quotas = presentToolResult('dzdp_list_quotas', {
    tasks: [
      { task_code: 'AAAAAA', title: '甲', shop_name: '店', open_gap: 2, periods: [{ gap: 2 }], content: 'x'.repeat(8000) },
      { task_code: 'BBBBBB', title: '乙', open_gap: 0 }
    ]
  }, true);
  assert.equal(quotas.step.summary, '1 个任务还缺');
  assert.deepEqual(quotas.step.card.rows.map(row => row.task_code), ['AAAAAA']);
  assert.equal(JSON.stringify(quotas.model).includes('periods'), false);
  assert.equal(JSON.stringify(quotas.model).includes('xxxx'), false);
  const fill = presentToolResult('dzdp_fill_quota', { needs_confirm: true, action: 'fill', task_code: 'AAAAAA' }, true);
  assert.equal(fill.step.card.action, 'fill');
  assert.equal(fill.model.needs_confirm, true);
  assert.equal(needsChatConfirm('dzdp_fill_quota', { task_code: 'AAAAAA' }), true);
  assert.equal(needsChatConfirm('dzdp_decide_registrations', { action: 'restore' }), false);
  assert.equal(needsChatConfirm('dzdp_decide_registrations', { action: 'reject' }), true);
});

test('工具前的说明留在调查过程里，写结论超时仍保留已查步骤', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls > 1) throw new Error('The operation was aborted due to timeout');
    return new Response(JSON.stringify({ choices: [{ message: {
      role: 'assistant',
      content: '先看哪些任务还缺。',
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'dzdp_list_quotas', arguments: '{}' } }]
    } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const result = await runChatLoop(
      { base_url: 'https://model.example/v1', model: 'demo', api_key: 'sk-secret' },
      [{ role: 'user', content: '今天哪些任务还缺名额' }],
      { tools: [{ type: 'function', function: { name: 'dzdp_list_quotas' } }], invoke: async () => ({ ok: true, payload: { gap: 1 } }) }
    );
    assert.equal(result.reply, '写结论超时了。上面是已经查到的过程。');
    assert.deepEqual(result.steps[0], { kind: 'note', text: '先看哪些任务还缺。' });
    assert.equal(result.steps[1].name, 'dzdp_list_quotas');
    assert.equal(result.steps[1].ok, true);
  } finally {
    globalThis.fetch = original;
  }
});

test('停止后不再继续问模型', async () => {
  const controller = new AbortController();
  controller.abort();
  let invoked = false;
  const result = await runChatLoop(
    { base_url: 'https://model.example/v1', model: 'demo', api_key: 'sk-secret' },
    [{ role: 'user', content: '今天还缺名额吗' }],
    { tools: [], invoke: async () => { invoked = true; return { ok: true, payload: {} }; }, signal: controller.signal }
  );
  assert.equal(result.cancelled, true);
  assert.equal(result.reply, '已停止。');
  assert.equal(invoked, false);
});

test('发给模型前去掉找回码，并能从代码块里取出 JSON', () => {
  assert.equal(redactSecrets({ recovery_code: 'abcd', member_code: '002' }).recovery_code, '已隐藏');
  assert.deepEqual(parseJsonObject('```json\n{"items":[]}\n```'), { items: [] });
  assert.equal(parseJsonObject('不是 json'), null);
});
