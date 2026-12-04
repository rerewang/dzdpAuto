import { getSettings, getState } from './shared.js';

const IDLE_REASONS = { empty: '暂无任务', daily_pages: '今天的抓取上限已用完', hourly_pages: '近 1 小时的抓取上限已用完' };
const ERRORS = {
  runner_auth_required: '插件令牌无效或已作废',
  login_required: '浏览器没有登录点评',
  verification_required: '点评要求验证码',
  url_not_allowed: '后台下发了不允许打开的地址',
  capture_failed: '页面没能打开'
};
const $ = id => document.getElementById(id);
const time = ms => ms ? new Date(ms).toLocaleString('zh-CN', { hour12: false }) : '—';

async function render(message) {
  const [settings, state] = await Promise.all([getSettings(), getState()]);
  const configured = settings.backend && settings.token;
  let status;
  if (!configured) status = '还没有设置后台地址和令牌';
  else if (settings.paused) status = `已暂停${state.last_error ? '：' + (ERRORS[state.last_error] || state.last_error) : ''}`;
  else if (state.status === 'working') status = '正在抓取页面…';
  else if (state.status === 'error') status = `出错：${ERRORS[state.last_error] || state.last_error}`;
  else status = `运行中 · ${IDLE_REASONS[state.idle_reason] || '等待任务'}`;
  $('status').textContent = message || status;
  $('status').className = 'status ' + (settings.paused || state.status === 'error' ? 'warn' : 'ok');
  const today = new Date().toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' });
  $('info').innerHTML = '';
  for (const [k, v] of [
    ['后台', settings.backend || '—'],
    ['今天抓取', `${state.today === today ? state.today_pages || 0 : 0} 页`],
    ['最近抓取', time(state.last_job_at)],
    ['最近询问', time(state.last_poll_at)]
  ]) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    $('info').append(dt, dd);
  }
  $('toggle').textContent = settings.paused ? '继续' : '暂停';
  $('toggle').disabled = !configured;
  $('runNow').disabled = !configured;
}

$('toggle').onclick = async () => {
  const { paused } = await getSettings();
  await chrome.storage.local.set({ paused: !paused });
  render();
};
$('runNow').onclick = async () => {
  $('runNow').disabled = true;
  $('status').textContent = '正在领取…（打开页面前会随机等 5–10 秒）';
  const res = await chrome.runtime.sendMessage({ type: 'run-now' });
  render(res?.ok ? (res.job ? '已抓取 1 个页面' : IDLE_REASONS[res.reason] || '暂无任务') : `没有完成：${ERRORS[res?.reason] || res?.reason || '未知原因'}`);
};
$('openOptions').onclick = event => { event.preventDefault(); chrome.runtime.openOptionsPage(); };
render();
