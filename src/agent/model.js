// 对话框和评价判断共用的模型接口。兼容 OpenAI Chat Completions，密钥只存 app_settings，读接口不回明文。
import { getSetting, setSetting } from '../common.js';

export const MODEL_KEY = 'agent_model';

export async function getModelConfig(env) {
  const raw = await getSetting(env, MODEL_KEY);
  let saved = {};
  try { saved = raw ? JSON.parse(raw) : {}; } catch {}
  const config = {
    base_url: typeof saved.base_url === 'string' ? saved.base_url : '',
    model: typeof saved.model === 'string' ? saved.model : '',
    api_key: typeof saved.api_key === 'string' ? saved.api_key : ''
  };
  config.configured = Boolean(config.base_url && config.model && config.api_key);
  return config;
}

export function modelView(config, { reveal = false } = {}) {
  if (!reveal) return { configured: Boolean(config.configured) };
  const key = config.api_key || '';
  return {
    configured: Boolean(config.configured),
    base_url: config.base_url || '',
    model: config.model || '',
    key_hint: key ? `····${key.slice(-4)}` : ''
  };
}

export function readModelConfig(input, current) {
  const next = {
    base_url: current.base_url || '',
    model: current.model || '',
    api_key: current.api_key || ''
  };
  if (input.base_url !== undefined) {
    const url = String(input.base_url || '').trim().replace(/\/+$/, '');
    if (url && !/^https:\/\/\S+$/.test(url)) return { error: 'invalid_model_config', field: 'base_url' };
    if (url.length > 200) return { error: 'invalid_model_config', field: 'base_url' };
    next.base_url = url;
  }
  if (input.model !== undefined) {
    const model = String(input.model || '').trim();
    if (model.length > 80) return { error: 'invalid_model_config', field: 'model' };
    next.model = model;
  }
  if (input.clear_key) next.api_key = '';
  else if (input.api_key !== undefined && String(input.api_key).trim()) {
    const key = String(input.api_key).trim();
    if (key.length > 300) return { error: 'invalid_model_config', field: 'api_key' };
    next.api_key = key;
  }
  return { config: next };
}

export async function saveModelConfig(env, config) {
  await setSetting(env, MODEL_KEY, JSON.stringify({
    base_url: config.base_url || '',
    model: config.model || '',
    api_key: config.api_key || ''
  }));
}

export function parseJsonObject(text) {
  const raw = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(part => part?.text || part?.content || '').join('');
  return '';
}

function safeMessage(error, apiKey) {
  let message = String(error?.message || error || 'model_request_failed');
  if (apiKey) message = message.split(apiKey).join('***');
  return message.slice(0, 180);
}

// 返回模型的 message；失败抛出带 code 的 Error，消息里不含密钥
export async function completeChat(config, { messages, tools, signal }) {
  const url = `${config.base_url.replace(/\/+$/, '')}/chat/completions`;
  const payload = { model: config.model, messages, temperature: 0.2 };
  if (tools?.length) payload.tools = tools;
  const signals = [AbortSignal.timeout(90000)];
  if (signal) signals.push(signal);
  let response, raw = '';
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.api_key}`, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.any(signals)
    });
    raw = await response.text();
  } catch (error) {
    if (signal?.aborted) {
      const aborted = new Error('aborted');
      aborted.code = 'aborted';
      throw aborted;
    }
    const failed = new Error(safeMessage(error, config.api_key));
    failed.code = 'model_request_failed';
    throw failed;
  }
  let data = null;
  try { data = JSON.parse(raw); } catch {}
  if (!response.ok) {
    const detail = data?.error?.message || data?.error || raw;
    const failed = new Error(safeMessage(detail, config.api_key));
    failed.code = 'model_request_failed';
    throw failed;
  }
  const message = data?.choices?.[0]?.message;
  if (!message) {
    const failed = new Error('模型没有返回内容');
    failed.code = 'model_request_failed';
    throw failed;
  }
  message.content = textOf(message.content);
  return message;
}
