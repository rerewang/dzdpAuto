import { getSettings, backendFetch } from './shared.js';

const form = document.getElementById('form');
const result = document.getElementById('result');

getSettings().then(s => {
  form.backend.value = s.backend;
  form.token.value = s.token;
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  const backend = form.backend.value.trim().replace(/\/+$/, '');
  const token = form.token.value.trim();
  let origin;
  try { origin = new URL(backend).origin; } catch { result.textContent = '后台地址格式不正确'; return; }
  if (!token.startsWith('dzdpr_')) { result.textContent = '插件令牌应以 dzdpr_ 开头'; return; }
  // 后台域名不固定，需要用户授权插件访问它
  const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
  if (!granted) { result.textContent = '没有授权访问后台地址，插件无法领取任务'; return; }
  await chrome.storage.local.set({ backend: origin, token, paused: false });
  result.textContent = '正在测试连接…';
  try {
    const { status, data } = await backendFetch({ backend: origin, token }, '/api/agent/ping');
    result.textContent = status === 200 ? `已连接，插件名称：${data.runner.name}。可以关闭这个页面了。` : status === 401 ? '令牌无效或已作废' : `连接失败（${status}）`;
  } catch (error) {
    result.textContent = `连接失败：${error.message}`;
  }
});
