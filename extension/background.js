// 每 30 秒问后台要一个抓页任务：后台标签页打开 → 取整页 HTML → 交回后台 → 关闭标签页。
// 一次只处理一个页面，打开前随机等 5–10 秒，遇到登录页或验证码立即暂停并通知，等人工处理。
import { ALLOWED_URL, getSettings, setState, backendFetch } from './shared.js';

const ALARM = 'dzdp-poll';
const LOAD_TIMEOUT_MS = 25_000;
const BLOCKED_URL = /verify\.meituan\.com|\/yoda\/|account\.dianping\.com|passport\.dianping\.com|\/login/i;
let busy = false;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const randomDelay = () => 5000 + Math.floor(Math.random() * 5000);

function ensureAlarm() {
  chrome.alarms.get(ALARM, alarm => { if (!alarm) chrome.alarms.create(ALARM, { periodInMinutes: 0.5 }); });
}
chrome.runtime.onInstalled.addListener(ensureAlarm);
chrome.runtime.onStartup.addListener(ensureAlarm);
chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === ALARM) tick(); });
chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message?.type === 'run-now') { tick({ manual: true }).then(reply); return true; }
  return false;
});

function notify(title, message) {
  chrome.notifications.create({ type: 'basic', iconUrl: 'icon.png', title, message, priority: 2 });
}

async function pause(reason, message) {
  await chrome.storage.local.set({ paused: true });
  await setState({ status: 'paused', current: null, last_error: reason });
  notify('dzdp 采集已暂停', message);
}

function waitForLoad(tabId) {
  return new Promise(resolve => {
    const timer = setTimeout(done, LOAD_TIMEOUT_MS);
    function done() {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }
    function listener(id, info) { if (id === tabId && info.status === 'complete') done(); }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

// 被跳到登录或验证页时只返回地址：那些域名不在插件权限里，也不需要读取内容
async function capture(url) {
  const tab = await chrome.tabs.create({ url, active: false });
  try {
    await waitForLoad(tab.id);
    await sleep(1500);
    const finalUrl = (await chrome.tabs.get(tab.id)).url || '';
    if (!finalUrl.startsWith('https://www.dianping.com/')) return { html: null, url: finalUrl };
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({ html: document.documentElement.outerHTML, url: location.href, title: document.title })
    });
    return result?.result || null;
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
}

async function tick({ manual = false } = {}) {
  if (busy) return { ok: false, reason: 'busy' };
  const settings = await getSettings();
  if (!settings.backend || !settings.token) return { ok: false, reason: 'not_configured' };
  if (settings.paused && !manual) return { ok: false, reason: 'paused' };
  busy = true;
  try {
    const claim = await backendFetch(settings, '/api/agent/browser-jobs/claim', { method: 'POST', json: {} });
    if (claim.status === 401) {
      await pause('runner_auth_required', '插件令牌无效或已作废，请在后台重新创建并填到插件设置里。');
      return { ok: false, reason: 'runner_auth_required' };
    }
    if (claim.status !== 200) throw new Error(`claim_${claim.status}`);
    const job = claim.data.job;
    if (!job) {
      await setState({ status: 'idle', idle_reason: claim.data.reason, last_poll_at: Date.now(), last_error: null });
      return { ok: true, reason: claim.data.reason };
    }
    if (!ALLOWED_URL.test(job.url)) {
      await backendFetch(settings, `/api/agent/browser-jobs/${job.id}/blocked`, { method: 'POST', json: { reason: 'url_not_allowed' } });
      await setState({ status: 'idle', last_error: 'url_not_allowed' });
      return { ok: false, reason: 'url_not_allowed' };
    }
    await setState({ status: 'working', current: job.url, last_poll_at: Date.now() });
    await sleep(randomDelay());
    const page = await capture(job.url);
    if (!page) throw new Error('capture_failed');
    if (page.html == null || (BLOCKED_URL.test(page.url) && !ALLOWED_URL.test(page.url.split('#')[0]))) {
      const reason = /verify|yoda/i.test(page.url) ? 'verification_required' : 'login_required';
      await backendFetch(settings, `/api/agent/browser-jobs/${job.id}/blocked`, { method: 'POST', json: { reason } });
      await pause(reason, reason === 'verification_required'
        ? '点评要求滑块或验证码。请在浏览器里打开点评完成验证，然后在插件里点「继续」，并在后台对这条检查点「重试」。'
        : '浏览器没有登录点评。请先登录，然后在插件里点「继续」，并在后台对这条检查点「重试」。');
      return { ok: false, reason };
    }
    const sent = await backendFetch(settings, `/api/agent/browser-jobs/${job.id}/html?final_url=${encodeURIComponent(page.url)}`, { method: 'POST', body: page.html });
    if (sent.data?.blocked) {
      await pause(sent.data.blocked, '后台识别到登录页或验证码，采集已暂停。处理后在插件里点「继续」，并在后台对这条检查点「重试」。');
      return { ok: false, reason: sent.data.blocked };
    }
    if (sent.status !== 200) throw new Error(sent.data?.error || `upload_${sent.status}`);
    const today = new Date().toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' });
    const { state = {} } = await chrome.storage.local.get('state');
    const count = state.today === today ? (state.today_pages || 0) + 1 : 1;
    await setState({ status: 'idle', current: null, last_job_at: Date.now(), last_job_url: job.url, last_error: null, today, today_pages: count });
    return { ok: true, job: job.url };
  } catch (error) {
    await setState({ status: 'error', current: null, last_error: String(error?.message || error) });
    return { ok: false, reason: String(error?.message || error) };
  } finally {
    busy = false;
  }
}
