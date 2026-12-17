// 执行提醒：飞书群机器人每日推送（cron）与 iCal 日历订阅
// 配置存 app_settings：feishu_webhook:{admin_id}、feishu_secret:{admin_id}、ical_token:{admin_id} 与反查 ical_owner:{token}
import { json, body, text, getSetting, ensureSettings, upsertSettingSql, beijingToday } from './common.js';
import { ensureExecutionOrders, EXECUTION_TASK_TYPE_SQL, STEP_LABELS, stepsFor } from './executions.js';
import { listQuotas } from './quotas.js';
import { digestWorkSql, ensureAssignmentSchema } from './assignment.js';

const FEISHU_WEBHOOK_PATTERN = /^https:\/\/open\.(feishu\.cn|larksuite\.com)\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9-]{8,80}$/;
// cron 没有请求上下文，保存配置时记下后台地址，用于消息里的跳转链接
const PUBLIC_ORIGIN_KEY = 'public_origin';
const displayCode = code => /^\d+$/.test(String(code || '')) ? String(Number(code)).padStart(3, '0') : String(code || '');

async function icalUrl(env, origin, adminId) {
  const token = await getSetting(env, `ical_token:${adminId}`);
  return token ? `${origin}/ical/${token}.ics` : null;
}

// 可见范围内、计划日期不为空且未完成的步骤；onlyCurrent 时只取每张执行单的当前步骤
async function plannedSteps(env, admin, { onlyCurrent = false, from = null } = {}) {
  await ensureExecutionOrders(env);
  await ensureAssignmentSchema(env);
  const where = ["e.status = 'pending'", 'st.done_on IS NULL', 'st.planned_date IS NOT NULL'], params = [];
  if (onlyCurrent) where.push('st.step = e.current_step');
  if (from) { where.push('st.planned_date >= ?'); params.push(from); }
  const work = digestWorkSql(admin);
  where.push(work.sql);
  params.push(...work.params);
  const { results } = await env.DB.prepare(`SELECT e.id, e.voucher_required, e.current_step, st.step, st.planned_date,
      t.title, t.task_code, ${EXECUTION_TASK_TYPE_SQL} AS task_type, s.name AS shop_name, m.member_code
    FROM execution_steps st
    JOIN execution_orders e ON e.id = st.order_id
    JOIN tasks t ON t.id = e.task_id
    LEFT JOIN shops s ON s.id = t.shop_id
    JOIN members m ON m.id = e.member_id
    WHERE ${where.join(' AND ')} ORDER BY st.planned_date, e.id`).bind(...params).all();
  return results.filter(row => stepsFor(row.task_type, Boolean(row.voucher_required)).includes(row.step));
}

const stepLine = row => `待${STEP_LABELS[row.step]} · ${row.title}${row.shop_name ? `（${row.shop_name}）` : ''} · 达人 ${displayCode(row.member_code)}`;
const shopSortKey = row => row.shop_name || '\uffff';

// 飞书卡片按门店、任务分组；未关联门店的放在最后。同组按计划日期和达人编号排。
export function formatDigestLines(rows, withDate) {
  const sorted = [...rows].sort((a, b) => shopSortKey(a).localeCompare(shopSortKey(b), 'zh')
    || String(a.title).localeCompare(String(b.title), 'zh')
    || String(a.task_code).localeCompare(String(b.task_code))
    || String(a.planned_date).localeCompare(String(b.planned_date))
    || displayCode(a.member_code).localeCompare(displayCode(b.member_code)));
  const lines = [];
  let lastKey = null;
  for (const row of sorted) {
    const key = `${row.shop_name || ''}\0${row.task_code}`;
    if (key !== lastKey) {
      lines.push(`**${row.shop_name ? `${row.shop_name} · ` : ''}${row.title}**`);
      lastKey = key;
    }
    lines.push(`- ${withDate ? `[${row.planned_date.slice(5)}] ` : ''}待${STEP_LABELS[row.step]} · 达人 ${displayCode(row.member_code)}`);
  }
  return lines.join('\n');
}

// 只列已开放日期里还缺的那几天。名额为 0、未选周期、或已开放日期都满的不出现。
export function formatQuotaLines(tasks) {
  const open = tasks.filter(task => task.open_gap > 0);
  const sorted = [...open].sort((a, b) => shopSortKey(a).localeCompare(shopSortKey(b), 'zh')
    || String(a.title).localeCompare(String(b.title), 'zh')
    || String(a.task_code).localeCompare(String(b.task_code)));
  return sorted.map(task => {
    const short = (task.periods || []).filter(period => period.gap > 0).map(period => `${period.label}还缺 ${period.gap}`);
    return `**${task.shop_name ? `${task.shop_name} · ` : ''}${task.title}**\n- ${[...short, `报名里可补 ${task.fillable}`].join('，')}`;
  }).join('\n');
}

export async function buildDigest(env, admin) {
  const today = beijingToday();
  const rows = await plannedSteps(env, admin, { onlyCurrent: true });
  const quotas = (await listQuotas(env, admin, null, { digest: true })).filter(task => task.open_gap > 0);
  return { today, due: rows.filter(row => row.planned_date === today), overdue: rows.filter(row => row.planned_date < today), quotas };
}

function digestCard(digest, origin, { showEmptyQuota = false } = {}) {
  const list = (rows, withDate) => formatDigestLines(rows, withDate);
  const parts = [`**今日待办 ${digest.due.length} 张**`, digest.due.length ? list(digest.due, false) : '今天没有计划中的步骤'];
  if (digest.overdue.length) parts.push(`**逾期 ${digest.overdue.length} 张**`, list(digest.overdue, true));
  if (digest.quotas.length) parts.push(`**名额还缺 ${digest.quotas.length} 个任务**`, formatQuotaLines(digest.quotas));
  else if (showEmptyQuota) parts.push('**名额还缺 0 个任务**', '已开放的日期没有还缺的名额');
  const elements = [{ tag: 'markdown', content: parts.join('\n') }];
  if (origin) elements.push({ tag: 'action', actions: [
    { tag: 'button', text: { tag: 'plain_text', content: '打开执行单' }, url: `${origin}/admin/executions`, type: 'primary' },
    { tag: 'button', text: { tag: 'plain_text', content: '打开名额' }, url: `${origin}/admin/schedule`, type: 'default' }
  ] });
  return {
    msg_type: 'interactive',
    card: { header: { title: { tag: 'plain_text', content: `今日提醒 ${digest.today}` }, template: digest.overdue.length ? 'red' : 'blue' }, elements }
  };
}

async function feishuSign(secret, timestamp) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(`${timestamp}\n${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new Uint8Array());
  return btoa(String.fromCharCode(...new Uint8Array(signature)));
}

async function sendFeishu(webhook, secret, payload) {
  const message = { ...payload };
  if (secret) {
    message.timestamp = String(Math.floor(Date.now() / 1000));
    message.sign = await feishuSign(secret, message.timestamp);
  }
  const response = await fetch(webhook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(message) });
  const result = await response.json().catch(() => ({}));
  const code = result.code ?? result.StatusCode;
  return response.ok && (code === 0 || code === undefined) ? { ok: true } : { ok: false, detail: String(result.msg || result.StatusMessage || response.status).slice(0, 200) };
}

async function sendDigestTo(env, admin, { force = false } = {}) {
  const webhook = await getSetting(env, `feishu_webhook:${admin.id}`);
  if (!webhook) return { ok: false, detail: 'not_configured' };
  const digest = await buildDigest(env, admin);
  // 定时推送时，今天没有待办、没有逾期、已开放的名额也不缺，就不发
  if (!force && !digest.due.length && !digest.overdue.length && !digest.quotas.length) return { ok: true, skipped: true };
  return sendFeishu(webhook, await getSetting(env, `feishu_secret:${admin.id}`), digestCard(digest, await getSetting(env, PUBLIC_ORIGIN_KEY), { showEmptyQuota: force }));
}

// cron 入口：给每个配置了飞书机器人的启用中管理员推送当日待办、逾期和还缺的名额
export async function runDailyReminders(env) {
  await ensureSettings(env);
  const { results } = await env.DB.prepare(`SELECT a.id, a.role FROM app_settings st
    JOIN admins a ON a.id = CAST(substr(st.key, 16) AS INTEGER)
    WHERE st.key LIKE 'feishu_webhook:%' AND a.status = 'active'`).all();
  const outcomes = [];
  for (const row of results) {
    try {
      outcomes.push({ admin_id: row.id, ...(await sendDigestTo(env, { id: row.id, isSuper: row.role === 'super_admin' })) });
    } catch (error) {
      outcomes.push({ admin_id: row.id, ok: false, detail: String(error.message || error).slice(0, 200) });
    }
  }
  return outcomes;
}

const icsEscape = value => String(value || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
// RFC 5545：每行最多 75 字节，续行以空格开头
function icsFold(line) {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out = [];
  let current = '', size = 0;
  for (const char of line) {
    const charSize = new TextEncoder().encode(char).length;
    if (size + charSize > (out.length ? 74 : 75)) { out.push(current); current = ''; size = 0; }
    current += char; size += charSize;
  }
  out.push(current);
  return out.join('\r\n ');
}

async function icalFeed(env, admin, origin) {
  const rows = await plannedSteps(env, admin, { from: beijingToday(-60) });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//dzdpAuto//execution-steps//CN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:执行单计划', 'X-WR-TIMEZONE:Asia/Shanghai'];
  for (const row of rows) {
    const day = row.planned_date.replace(/-/g, '');
    const next = new Date(`${row.planned_date}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    lines.push('BEGIN:VEVENT', `UID:ex${row.id}-${row.step}@dzdp-auto`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${day}`,
      `DTEND;VALUE=DATE:${next.toISOString().slice(0, 10).replace(/-/g, '')}`, `SUMMARY:${icsEscape(stepLine(row))}`,
      `DESCRIPTION:${icsEscape(`执行单 EX${String(row.id).padStart(4, '0')}，任务码 ${row.task_code}`)}`, `URL:${origin}/admin/executions?task=${row.task_code}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(icsFold).join('\r\n') + '\r\n';
}

// iCal 订阅地址不带登录态，凭私密 token 访问；无效 token 一律 404
export async function handleIcal(request, env, url, path) {
  const match = path.match(/^\/ical\/([A-Za-z0-9-]{20,80})\.ics$/);
  if (!match || request.method !== 'GET') return null;
  const adminId = await getSetting(env, `ical_owner:${match[1]}`);
  const admin = adminId ? await env.DB.prepare("SELECT id, role FROM admins WHERE id = ? AND status = 'active'").bind(Number(adminId)).first() : null;
  if (!admin) return new Response('Not found', { status: 404 });
  const feed = await icalFeed(env, { id: admin.id, isSuper: admin.role === 'super_admin' }, url.origin);
  return new Response(feed, { headers: { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'private, max-age=300' } });
}

export async function handleReminderRoutes(request, env, url, path, admin) {
  if (!path.startsWith('/api/admin/reminders')) return null;
  await ensureSettings(env);
  const ownKey = name => `${name}:${admin.id}`;

  if (request.method === 'GET' && path === '/api/admin/reminders') {
    return json({
      feishu_webhook: await getSetting(env, ownKey('feishu_webhook')),
      has_feishu_secret: Boolean(await getSetting(env, ownKey('feishu_secret'))),
      ical_url: await icalUrl(env, url.origin, admin.id)
    });
  }

  // 保存或清空飞书机器人；secret 为签名校验密钥（可选），不传则保持不变，传空清除
  if (request.method === 'PUT' && path === '/api/admin/reminders/feishu') {
    const input = await body(request);
    const webhook = input.webhook === null ? '' : text(input.webhook);
    if (!webhook) {
      await env.DB.batch([env.DB.prepare('DELETE FROM app_settings WHERE key IN (?, ?)').bind(ownKey('feishu_webhook'), ownKey('feishu_secret'))]);
      return json({ feishu_webhook: null, has_feishu_secret: false });
    }
    if (!FEISHU_WEBHOOK_PATTERN.test(webhook)) return json({ error: 'invalid_webhook' }, 400);
    const statements = [env.DB.prepare(upsertSettingSql).bind(ownKey('feishu_webhook'), webhook), env.DB.prepare(upsertSettingSql).bind(PUBLIC_ORIGIN_KEY, url.origin)];
    if (input.secret !== undefined) {
      const secret = text(input.secret);
      if (secret.length > 100) return json({ error: 'invalid_secret' }, 400);
      statements.push(secret ? env.DB.prepare(upsertSettingSql).bind(ownKey('feishu_secret'), secret) : env.DB.prepare('DELETE FROM app_settings WHERE key = ?').bind(ownKey('feishu_secret')));
    }
    await env.DB.batch(statements);
    return json({ feishu_webhook: webhook, has_feishu_secret: Boolean(await getSetting(env, ownKey('feishu_secret'))) });
  }

  // 立即发送一次（即使没有待办），用于验证机器人配置
  if (request.method === 'POST' && path === '/api/admin/reminders/feishu/test') {
    const result = await sendDigestTo(env, admin, { force: true });
    if (result.detail === 'not_configured') return json({ error: 'feishu_not_configured' }, 400);
    if (!result.ok) return json({ error: 'feishu_send_failed', detail: result.detail }, 502);
    return json({ sent: true });
  }

  // 生成或重置 iCal 私密地址：旧地址立即失效
  if (request.method === 'POST' && path === '/api/admin/reminders/ical/reset') {
    const old = await getSetting(env, ownKey('ical_token'));
    const token = `${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, '').slice(0, 40);
    const statements = [env.DB.prepare(upsertSettingSql).bind(ownKey('ical_token'), token), env.DB.prepare(upsertSettingSql).bind(`ical_owner:${token}`, String(admin.id))];
    if (old) statements.push(env.DB.prepare('DELETE FROM app_settings WHERE key = ?').bind(`ical_owner:${old}`));
    await env.DB.batch(statements);
    return json({ ical_url: `${url.origin}/ical/${token}.ics` });
  }

  if (request.method === 'DELETE' && path === '/api/admin/reminders/ical') {
    const old = await getSetting(env, ownKey('ical_token'));
    if (old) await env.DB.prepare('DELETE FROM app_settings WHERE key IN (?, ?)').bind(ownKey('ical_token'), `ical_owner:${old}`).run();
    return json({ ical_url: null });
  }

  return null;
}
