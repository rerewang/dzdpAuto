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
  '用户只能看到你写出来的话，看不到工具返回的原文。查完数据后必须在这一轮直接回答，不要停下来让用户看步骤。同一个查询不要重复调用。',
  '查名额、查任务的结果由页面画成表。你只写一句结论，不要逐条抄列表，也不要说结果被截断。',
  '准备调用工具时，先用一两句说明这一步要查什么。这几句会显示在调查过程里，不要在这里写最终结论。',
  '做法、规则和文案写法先用 dzdp_search_knowledge 检索知识库。回答里写出篇名。知识库里没有就说明没有，不要编。',
  '补齐名额调用 dzdp_fill_quota，拒绝报名调用 dzdp_decide_registrations。这两件事要等用户在页面上确认后才会写入。工具返回 needs_confirm 时，用一句话说明将要做什么，不要说已经完成。',
  '用户说安排任务、批准报名或指派达人时：线上单如果没指定日期，就今天前置、买券的话今天核销，明天发评、验收和结算，调用时不必传日期。线下单必须先问清到店日，把到店日放在 visit_date；发评、验收、结算是到店的下一天，前置是今天。不要自己编日期。'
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

export function needsChatConfirm(name, args) {
  if (name === 'dzdp_fill_quota') return true;
  if (name === 'dzdp_decide_registrations' && args?.action === 'reject') return true;
  return false;
}

export function confirmPayload(name, args) {
  if (name === 'dzdp_fill_quota') {
    return { needs_confirm: true, action: 'fill', task_code: String(args?.task_code || '').slice(0, 6) };
  }
  const items = (Array.isArray(args?.items) ? args.items : []).slice(0, 50).map(item => ({
    registration_id: Number(item?.registration_id),
    platform_account_id: Number(item?.platform_account_id)
  })).filter(item => item.registration_id && item.platform_account_id);
  return { needs_confirm: true, action: 'reject', count: items.length, items };
}

// 给模型一份短结果，给页面一张小卡片。名额和任务不再把整份 JSON 裁断后交给模型。
export function presentToolResult(name, payload, ok) {
  if (!ok) {
    const summary = payload?.error === 'knowledge_quota_exceeded' ? '本月检索已用完' : '';
    return { step: { name, ok: false, error: payload?.error || 'failed', summary }, model: payload };
  }
  if (name === 'dzdp_search_knowledge' && Array.isArray(payload?.results)) {
    const rows = payload.results.slice(0, 8).map(row => ({
      doc_id: row.doc_id,
      title: row.title || '',
      kind: row.kind || '',
      excerpt: row.excerpt || '',
      task_code: row.task_code || '',
      template_id: row.template_id || null
    }));
    return {
      step: { name, ok: true, summary: rows.length ? `${rows.length} 条知识` : '知识库里没有', card: { kind: 'knowledge', rows } },
      model: { semantic: Boolean(payload.semantic), count: rows.length, results: rows }
    };
  }
  if (payload?.needs_confirm) {
    const card = payload.action === 'reject'
      ? { kind: 'confirm', action: 'reject', count: payload.count || 0, items: payload.items || [] }
      : { kind: 'confirm', action: 'fill', task_code: payload.task_code || '' };
    return {
      step: { name, ok: true, summary: '等待确认', card },
      model: { needs_confirm: true, action: payload.action, task_code: payload.task_code, count: payload.count }
    };
  }
  if (name === 'dzdp_list_quotas' && Array.isArray(payload?.tasks)) {
    const tasks = payload.tasks;
    const shortAll = tasks.filter(task => Number(task.open_gap) > 0);
    const rows = shortAll.slice(0, 40).map(task => ({
      task_code: task.task_code,
      title: task.title || '',
      shop_name: task.shop_name || '',
      open_gap: Number(task.open_gap)
    }));
    return {
      step: { name, ok: true, summary: `${shortAll.length} 个任务还缺`, card: { kind: 'quotas', total: tasks.length, rows } },
      model: { total: tasks.length, short_count: shortAll.length, shown: rows.length, short: rows }
    };
  }
  if (name === 'dzdp_list_tasks' && Array.isArray(payload?.tasks)) {
    const tasks = payload.tasks;
    const short = tasks.filter(task => Number(task.open_gap) > 0).length;
    const rows = tasks.slice(0, 40).map(task => ({
      task_code: task.task_code,
      title: task.title || '',
      status: task.status || '',
      shop_name: task.shop_name || '',
      open_gap: task.open_gap ?? null,
      headcount: task.headcount ?? null
    }));
    return {
      step: { name, ok: true, summary: `${tasks.length} 个任务，${short} 个还缺` },
      model: { total: tasks.length, short_count: short, shown: rows.length, tasks: rows }
    };
  }
  if (name === 'dzdp_whoami') {
    const who = payload.display_name || payload.username || payload.name || '';
    return { step: { name, ok: true, summary: who ? `当前是 ${who}` : '已确认' }, model: payload };
  }
  return { step: { name, ok: true, summary: '完成' }, model: payload };
}

function stableArgs(value) {
  if (Array.isArray(value)) return value.map(stableArgs);
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((out, key) => { out[key] = stableArgs(value[key]); return out; }, {});
  }
  return value;
}

const TOOL_ROUNDS = 4;

function asideText(message) {
  const written = String(message?.content || '').trim();
  if (written) return written;
  return String(message?.reasoning_content || message?.reasoning || '').trim();
}

function takeNote(message) {
  const text = asideText(message);
  if (!text) return null;
  return { kind: 'note', text: text.length > 400 ? `${text.slice(0, 400)}…` : text };
}

// 查完工具后必须再要一次纯文字回答。用户看不到工具原文，只看见这句话。
async function answerFromSteps(config, messages, signal) {
  messages.push({
    role: 'user',
    content: '请只根据上面已经查到的数据，直接回答我的问题。不要再调用工具，也不要让我再发一句。名额和任务由页面画成表，你只写一句结论。'
  });
  const message = await completeChat(config, { messages, signal });
  return String(message.content || '').trim();
}

export async function runChatLoop(config, history, { tools, invoke, onStep, onStatus, signal }) {
  const messages = [{ role: 'system', content: CHAT_SYSTEM }, ...history];
  const steps = [];
  const seen = new Set();
  const stopped = () => signal?.aborted ? { cancelled: true, reply: '已停止。', steps } : null;
  try {
    for (let round = 0; round < TOOL_ROUNDS; round++) {
      const early = stopped();
      if (early) return early;
      if (steps.length) onStatus?.('正在写结论…');
      const message = await completeChat(config, { messages, tools, signal });
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls.slice(0, 6) : [];
      if (!calls.length) return { reply: asideText(message) || '（没有回复）', steps };
      const note = takeNote(message);
      if (note) {
        steps.push(note);
        onStep?.(note);
      }
      messages.push({ role: 'assistant', content: message.content || null, tool_calls: calls });
      for (const call of calls) {
        const halt = stopped();
        if (halt) return halt;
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
        const view = presentToolResult(name, payload, Boolean(result.ok) && !payload?.error);
        steps.push(view.step);
        onStep?.(view.step);
        messages.push({ role: 'tool', tool_call_id: call.id || name, content: clip(JSON.stringify(view.model)) });
      }
    }
    const halt = stopped();
    if (halt) return halt;
    onStatus?.('正在写结论…');
    const reply = await answerFromSteps(config, messages, signal);
    return { reply: reply || '查到的数据还不够整理成结论。换个更具体的问题再试一次。', steps };
  } catch (error) {
    if (error.code === 'aborted') return { cancelled: true, reply: '已停止。', steps };
    if (steps.length) {
      const detail = String(error.message || '');
      const reply = /timeout|aborted/i.test(detail)
        ? '写结论超时了。上面是已经查到的过程。'
        : `结论没有写成：${detail.slice(0, 120)}`;
      return { reply, steps };
    }
    throw error;
  }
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
      signal: request?.signal,
      invoke: async (name, args) => {
        const toolDef = ADMIN_TOOLS.find(item => item.name === name);
        if (!toolDef || CHAT_TOOL_SKIP.has(name)) return { ok: false, payload: { error: 'tool_not_available' } };
        if (needsChatConfirm(name, args)) return { ok: true, payload: confirmPayload(name, args) };
        const result = await callAdminTool(toolDef, args, request, env, dispatch);
        return { ok: !result.isError, payload: result.structuredContent ?? {} };
      }
    });
  } catch (error) {
    return { error: error.code || 'model_request_failed', detail: String(error.message || error).slice(0, 180), status: 502 };
  }
}
