// 后台对话框：用已配置的模型接口，按当前登录管理员的权限调用现有管理工具。
import { ADMIN_TOOLS, callAdminTool } from '../mcp.js';
import { completeChat, getModelConfig } from './model.js';

export function chatSseFrame(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export const CHAT_TOOL_SKIP = new Set([
  'dzdp_claim_llm_job',
  'dzdp_submit_llm_job',
  'dzdp_set_group_qr',
  'dzdp_update_agent_model',
  'dzdp_list_agent_conversations',
  'dzdp_get_agent_conversation',
  'dzdp_update_agent_conversation',
  'dzdp_delete_agent_conversation'
]);

export const CHAT_SYSTEM = [
  '你是群任务报名台的后台助手，正在和一位已登录的管理员对话。用简体中文，先给结论，再补必要的依据。',
  '你能做的不限于账号检查：可以查看和办理任务、名额、报名、执行单、达人、门店、微信群、提醒和运营设置。权限跟当前这位管理员一样，工具被拒绝时如实说明，不要换种方式重试。',
  '账号检查是其中一件事：用 dzdp_check_account 发起。打开点评页面由采集插件完成；评价内容的判断由已配置的模型接口自动完成，你不用自己领取判断任务。结论只是派单建议，不要改账号审核状态，除非用户明确说要通过审核。',
  '删除达人或账号、停用运营、重置密码之前，必须先在对话里确认，并使用用户给出的确认内容。',
  '不要编造工具没返回的数据。工具结果里的找回码、密码、密钥不要写进回复。',
  '用户只能看到你写出来的话，看不到工具返回的原文。查完数据后必须在这一轮直接回答，不要停下来让用户看步骤。同一个查询不要重复调用。结果被截断时，按已有内容回答，并说明可能不全。'
].join('\n');

const SECRET_KEYS = new Set(['recovery_code', 'password', 'password_hash', 'api_key', 'secret', 'token', 'webhook']);

export function chatMessages(input) {
  const list = Array.isArray(input) ? input : [];
  const messages = [];
  for (const item of list.slice(-20)) {
    if (!item || (item.role !== 'user' && item.role !== 'assistant')) continue;
    const content = String(item.content || '').trim().slice(0, 4000);
    if (!content) continue;
    messages.push({ role: item.role, content });
  }
  if (!messages.length || messages[messages.length - 1].role !== 'user') return { error: 'invalid_chat' };
  return { messages };
}

export function openAiTools(tools = ADMIN_TOOLS) {
  return tools.filter(tool => !CHAT_TOOL_SKIP.has(tool.name)).map(tool => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.inputSchema }
  }));
}

export function redactSecrets(value) {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = SECRET_KEYS.has(key) ? '已隐藏' : redactSecrets(item);
    return out;
  }
  return value;
}

function clip(text) {
  const value = String(text || '');
  return value.length > 6000 ? `${value.slice(0, 6000)}…（已截断）` : value;
}

function stableArgs(value) {
  if (Array.isArray(value)) return value.map(stableArgs);
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((out, key) => { out[key] = stableArgs(value[key]); return out; }, {});
  }
  return value;
}

const TOOL_ROUNDS = 4;

// 查完工具后必须再要一次纯文字回答。用户看不到工具原文，只看见这句话。
async function answerFromSteps(config, messages) {
  messages.push({
    role: 'user',
    content: '请只根据上面已经查到的数据，直接回答我的问题。不要再调用工具，也不要让我再发一句。数据被截断时，按已有部分回答，并说明可能不全。'
  });
  const message = await completeChat(config, { messages });
  return String(message.content || '').trim();
}

export async function runChatLoop(config, history, { tools, invoke, onStep, onStatus }) {
  const messages = [{ role: 'system', content: CHAT_SYSTEM }, ...history];
  const steps = [];
  const seen = new Set();
  for (let round = 0; round < TOOL_ROUNDS; round++) {
    const message = await completeChat(config, { messages, tools });
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls.slice(0, 6) : [];
    if (!calls.length) return { reply: message.content.trim() || '（没有回复）', steps };
    messages.push({ role: 'assistant', content: message.content || null, tool_calls: calls });
    for (const call of calls) {
      const name = call.function?.name || call.name || '';
      let args = call.function?.arguments ?? call.arguments ?? {};
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
      const key = `${name}\n${JSON.stringify(stableArgs(args))}`;
      if (seen.has(key)) {
        messages.push({ role: 'tool', tool_call_id: call.id || name, content: '同样的查询刚才已经返回过。请直接根据那次结果回答用户，不要再调用这个工具。' });
        continue;
      }
      seen.add(key);
      const result = await invoke(name, args);
      const payload = redactSecrets(result.payload ?? { error: 'tool_not_available' });
      const ok = Boolean(result.ok) && !payload?.error;
      const step = { name, ok, ...(ok ? {} : { error: payload?.error || result.error || 'failed' }) };
      steps.push(step);
      onStep?.(step);
      messages.push({ role: 'tool', tool_call_id: call.id || name, content: clip(JSON.stringify(payload)) });
    }
  }
  onStatus?.('正在写结论…');
  const reply = await answerFromSteps(config, messages);
  return { reply: reply || '查到的数据还不够整理成结论。换个更具体的问题再试一次。', steps };
}

export async function runChat(env, request, dispatch, rawMessages, hooks = {}) {
  const parsed = chatMessages(rawMessages);
  if (parsed.error) return { error: parsed.error, status: 400 };
  const config = await getModelConfig(env);
  if (!config.configured) return { error: 'model_not_configured', status: 409 };
  try {
    return await runChatLoop(config, parsed.messages, {
      tools: openAiTools(),
      onStep: hooks.onStep,
      onStatus: hooks.onStatus,
      invoke: async (name, args) => {
        const toolDef = ADMIN_TOOLS.find(item => item.name === name);
        if (!toolDef || CHAT_TOOL_SKIP.has(name)) return { ok: false, payload: { error: 'tool_not_available' } };
        const result = await callAdminTool(toolDef, args, request, env, dispatch);
        return { ok: !result.isError, payload: result.structuredContent ?? {} };
      }
    });
  } catch (error) {
    return { error: error.code || 'model_request_failed', detail: String(error.message || error).slice(0, 180), status: 502 };
  }
}
