// 插件各页面共用：设置读写和后台请求
export const VERSION = chrome.runtime.getManifest().version;

// 只打开点评的达人主页和评价页，后台下发其他地址一律拒绝
export const ALLOWED_URL = /^https:\/\/www\.dianping\.com\/member\/\d{1,20}(\/reviews(\?pg=\d{1,2})?)?$/;

export async function getSettings() {
  const s = await chrome.storage.local.get(['backend', 'token', 'paused']);
  return { backend: (s.backend || '').replace(/\/+$/, ''), token: s.token || '', paused: Boolean(s.paused) };
}

export async function getState() {
  const { state } = await chrome.storage.local.get('state');
  return state || {};
}

export async function setState(patch) {
  const state = { ...(await getState()), ...patch, updated_at: Date.now() };
  await chrome.storage.local.set({ state });
  return state;
}

export async function backendFetch(settings, path, { method = 'GET', body, json } = {}) {
  const sep = path.includes('?') ? '&' : '?';
  const res = await fetch(`${settings.backend}${path}${sep}v=${encodeURIComponent(VERSION)}`, {
    method,
    headers: {
      Authorization: `Bearer ${settings.token}`,
      'Content-Type': json !== undefined ? 'application/json' : 'text/html; charset=utf-8'
    },
    body: json !== undefined ? JSON.stringify(json) : body
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
