import { json, body, text, optionalText, ensureSettings, beijingToday } from './src/common.js';
import { ensureTaskShopColumns, handleShopRoutes, readTaskShopFields, centsToYuan } from './src/shops.js';
import { ensureExecutionOrders, EXECUTION_SELECT, attachSteps, handleExecutionRoutes, MAX_EXECUTION_BATCH, STEP_LABELS, EXECUTION_TASK_TYPE_SQL, readPlanDate, writeOrderStepPlans } from './src/executions.js';
import { ensureTaskCopies, readCopyInput, saveTaskCopies, attachTaskCopies } from './src/copies.js';
import { ensureTaskHeadcount, filterPlazaTasks, handleQuotaRoutes, taskListQuota } from './src/quotas.js';
import { handleHomeRoutes } from './src/home.js';
import { handleIntentRoutes, placeMemberIntents } from './src/intents.js';
import { ensureAssignmentSchema, clearTaskAssignee, clearWorkForAssistant, setTaskAssignee, readAssignee, canUseMemberOnTask, handleAssignmentRoutes } from './src/assignment.js';
import { handleIcal, handleReminderRoutes, runDailyReminders } from './src/reminders.js';
import { attachMatches, attachMemberSummaries, handleRecommendationRoutes } from './src/matching.js';
import { handleInviteRankRoutes } from './src/invite-rank.js';
import { memberTaskStats } from './src/member-stats.js';
import { attachIdentity, handleIdentityRoutes, identityForMember, identityRemovalStatements, samePersonOnTask } from './src/identity.js';
import { adminFromApiToken, handleApiTokenRoutes, handleMcp } from './src/mcp.js';
import { handleRunnerRoutes, handleAgentAdminRoutes, attachAccountChecks, startAccountCheck, sweepAgent, agentCleanupStatements } from './src/agent/runs.js';
import { executeQueuedLabel } from './src/agent/label-exec.js';
import { getLimits } from './src/agent/store.js';
import { handleMedia } from './src/assets.js';
import { ensureBriefs, applyTaskBrief, handleBriefRoutes, renderTaskBrief, normalizeSteps, normalizeBody, stepsToBody, syncTaskBrief } from './src/briefs.js';
import { handleKnowledgeRoutes, queueTaskKnowledge } from './src/knowledge.js';

const code = (length = 6) => Array.from(crypto.getRandomValues(new Uint8Array(length)), n => (n % 36).toString(36)).join('').toUpperCase();
const ADMIN_LOGIN_PAGE = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>管理员登录 · 群任务报名台</title><link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect x='4' y='4' width='56' height='56' rx='16' fill='%230f766e'/%3E%3Ctext x='32' y='42' font-size='30' font-weight='700' text-anchor='middle' fill='%23ffffff' font-family='-apple-system,BlinkMacSystemFont,PingFang SC,Microsoft YaHei,sans-serif'%3E%E7%AE%A1%3C/text%3E%3C/svg%3E"><script>(()=>{try{const p=localStorage.getItem('dzdp_theme')||'auto';const d=p==='dark'||(p==='auto'&&matchMedia('(prefers-color-scheme:dark)').matches);document.documentElement.dataset.theme=d?'dark':'light';document.documentElement.dataset.themePref=p}catch{}})()</script><style>:root{color-scheme:light;--bg:#f7f8fa;--surface:#ffffff;--subtle:#f2f4f7;--border:#e5e7eb;--border-strong:#d1d5db;--text:#111827;--text-2:#374151;--muted:#6b7280;--accent:#0f766e;--accent-solid:#0f766e;--accent-hover:#115e59;--ring:rgba(15,118,110,.14);--danger:#b91c1c;--danger-bg:#fef2f2;--danger-border:#fecaca;--shadow:0 4px 20px rgba(16,24,40,.06)}:root[data-theme="dark"]{color-scheme:dark;--bg:#0f1115;--surface:#161a22;--subtle:#1b202b;--border:#262d3b;--border-strong:#374151;--text:#f3f4f6;--text-2:#cbd5e1;--muted:#94a3b8;--accent:#2dd4bf;--accent-solid:#0d9488;--accent-hover:#0f766e;--ring:rgba(45,212,191,.22);--danger:#f87171;--danger-bg:rgba(239,68,68,.14);--danger-border:rgba(248,113,113,.32);--shadow:0 8px 28px rgba(0,0,0,.45)}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:var(--bg);color:var(--text);font:14px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}.card{width:min(380px,100%);background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:28px 26px;box-shadow:var(--shadow)}.head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:20px}.brand{display:flex;align-items:center;gap:10px}.mark{width:30px;height:30px;border-radius:8px;background:var(--accent-solid);color:#fff;display:grid;place-items:center;font-size:14px;font-weight:700}.brand span{font-size:14px;font-weight:600;color:var(--text)}.theme-toggle{border:1px solid var(--border-strong);background:var(--subtle);color:var(--text-2);border-radius:8px;padding:5px 10px;font:inherit;font-size:12px;font-weight:500;cursor:pointer}.theme-toggle:hover{border-color:var(--accent);color:var(--accent)}h1{margin:0 0 4px;font-size:20px;font-weight:600;letter-spacing:-.02em}.sub{margin:0 0 22px;font-size:13px;color:var(--muted)}.field{margin-bottom:14px}.field label{display:block;font-size:12.5px;font-weight:500;color:var(--text-2);margin-bottom:6px}.field input{width:100%;min-height:44px;padding:10px 12px;border:1px solid var(--border-strong);border-radius:8px;background:var(--surface);color:var(--text);font:inherit;font-size:16px;transition:border-color .15s,box-shadow .15s}.field input:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--ring)}.btn{width:100%;min-height:44px;margin-top:6px;border:0;border-radius:8px;padding:11px 16px;background:var(--accent-solid);color:#fff;font:inherit;font-size:14px;font-weight:600;cursor:pointer;transition:background .15s}.btn:hover{background:var(--accent-hover)}.btn:disabled{opacity:.55;cursor:not-allowed}.error{display:none;margin:14px 0 0;padding:10px 12px;border-radius:8px;background:var(--danger-bg);border:1px solid var(--danger-border);color:var(--danger);font-size:13px}.error.show{display:block}</style></head><body><form class="card" id="f"><div class="head"><div class="brand"><div class="mark" aria-hidden="true">管</div><span>群任务报名台</span></div><button type="button" class="theme-toggle" id="themeBtn" aria-label="切换主题">主题：跟随</button></div><h1>管理员登录</h1><p class="sub">输入后台账号和密码进入工作台</p><div class="field"><label for="u">账号</label><input id="u" name="username" placeholder="请输入账号" autocomplete="username" required autofocus></div><div class="field"><label for="p">密码</label><input id="p" name="password" type="password" placeholder="请输入密码" autocomplete="current-password" required></div><button class="btn" type="submit">登录后台</button><p class="error" id="e" role="alert"></p></form><script>const mq=matchMedia('(prefers-color-scheme:dark)');const labels={auto:'主题：跟随',light:'主题：浅色',dark:'主题：深色'};const nextMode={auto:'dark',dark:'light',light:'auto'};const themeBtn=document.getElementById('themeBtn');function applyTheme(pref){const mode=pref==='light'||pref==='dark'?pref:'auto';const isDark=mode==='dark'||(mode==='auto'&&mq.matches);document.documentElement.dataset.theme=isDark?'dark':'light';document.documentElement.dataset.themePref=mode;themeBtn.textContent=labels[mode];try{localStorage.setItem('dzdp_theme',mode)}catch{}}themeBtn.onclick=()=>applyTheme(nextMode[document.documentElement.dataset.themePref||'auto']);mq.addEventListener?.('change',()=>{if((document.documentElement.dataset.themePref||'auto')==='auto')applyTheme('auto')});applyTheme(document.documentElement.dataset.themePref||'auto');const loginForm=document.getElementById('f');const loginError=document.getElementById('e');loginForm.addEventListener('submit',async event=>{event.preventDefault();loginError.classList.remove('show');const btn=loginForm.querySelector('button[type="submit"]');btn.disabled=true;try{const response=await fetch('/api/admin/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(loginForm)))});const data=await response.json();if(!response.ok){loginError.textContent='账号或密码错误';loginError.classList.add('show');btn.disabled=false;return}document.cookie='admin_token='+data.token+'; Path=/; SameSite=Lax';try{sessionStorage.setItem('admin_token',data.token)}catch{}location.href='/admin'}catch{loginError.textContent='网络异常，请稍后重试';loginError.classList.add('show');btn.disabled=false}})</script></body></html>`;
async function hashPassword(value) { const data = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)); return [...new Uint8Array(data)].map(x => x.toString(16).padStart(2, '0')).join(''); }

// D1 单个字段上限 2MB，截图以字符串保存，超限直接拒绝，避免返回 500
const MAX_SCREENSHOT_CHARS = 1_000_000;
const screenshotTooLarge = value => typeof value === 'string' && value.length > MAX_SCREENSHOT_CHARS;
const bearerToken = request => (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
const cookieValue = (request, name) => (request.headers.get('cookie') || '').split(';').map(x => x.trim()).find(x => x.startsWith(`${name}=`))?.slice(name.length + 1) || '';

// 成员编号按数字等价：2、002、0002 都对应数据库中的 printf('%03d', id)
const normalizeMemberCode = value => {
  const raw = text(value);
  return /^\d+$/.test(raw) ? raw.replace(/^0+(?=\d)/, '').padStart(3, '0') : null;
};
const normalizeMemberContact = value => {
  const contact = text(value);
  if (!contact) return { error: 'member_contact_required' };
  if (/^\d{11}$/.test(contact)) return { contact_phone: contact, wechat_id: contact };
  return { contact_phone: null, wechat_id: contact };
};
// 分开传 wechat_id 和 contact_phone 时，手机号可以空着。只传 contact 时仍走上面的兼容规则。
const readMemberContact = input => {
  if (input && Object.prototype.hasOwnProperty.call(input, 'contact_phone')) {
    const wechatId = text(input.wechat_id);
    if (!wechatId) return { error: 'member_contact_required' };
    if (wechatId.length > 100) return { error: 'wechat_id_too_long' };
    const phone = text(input.contact_phone);
    if (phone && !/^\d{11}$/.test(phone)) return { error: 'invalid_contact_phone' };
    return { wechat_id: wechatId, contact_phone: phone || null };
  }
  const contact = normalizeMemberContact(input?.contact ?? input?.wechat_id);
  if (contact.wechat_id && contact.wechat_id.length > 100) return { error: 'wechat_id_too_long' };
  return contact;
};
const memberContactError = contact => contact.error === 'wechat_id_too_long' || contact.error === 'invalid_contact_phone' ? contact.error : '';
const optionalMemberPhone = value => {
  const phone = text(value);
  if (!phone) return null;
  return /^\d{11}$/.test(phone) ? phone : null;
};

// 多管理员分权（migrations/0009_admin_roles_and_ownership.sql）：CI 只部署代码不跑迁移，这里幂等补齐列与索引
const ADMIN_ROLES = new Set(['super_admin', 'operator']);
const ADMIN_STATUSES = new Set(['active', 'disabled']);
let rbacSchemaReady = false;
let hasSuperAdmin = false;
let memberReferralSchemaReady = false;
async function ensureMemberReferralSchema(env) {
  if (memberReferralSchemaReady) return;
  const cols = await env.DB.prepare('PRAGMA table_info(members)').all();
  const names = new Set((cols.results || []).map(col => col.name));
  if (!names.has('settlement_qr_url')) {
    await env.DB.prepare('ALTER TABLE members ADD COLUMN settlement_qr_url TEXT').run();
  }
  if (!names.has('activity_area')) {
    await env.DB.prepare('ALTER TABLE members ADD COLUMN activity_area TEXT').run();
  }
  memberReferralSchemaReady = true;
}
// 普通运营可见的达人：自己代建的，或报名过自己名下任务的
async function operatorCanSeeMember(env, memberId, adminId) {
  await ensureMemberReferralSchema(env);
  const row = await env.DB.prepare(`SELECT 1 FROM members m WHERE m.id = ? AND (m.created_by_admin_id = ?
    OR EXISTS (SELECT 1 FROM task_registrations r JOIN tasks t ON t.id = r.task_id WHERE r.member_id = m.id AND (t.owner_admin_id = ? OR t.assignee_admin_id = ?))
    OR EXISTS (SELECT 1 FROM execution_orders e JOIN tasks t ON t.id = e.task_id WHERE e.member_id = m.id AND (t.owner_admin_id = ? OR t.assignee_admin_id = ?)))`)
    .bind(memberId, adminId, adminId, adminId, adminId, adminId).first();
  return Boolean(row);
}
async function ensureAdminRbac(env) {
  await ensureAssignmentSchema(env);
  if (!rbacSchemaReady) {
    const [adminCols, taskCols, groupCols] = await Promise.all([
      env.DB.prepare('PRAGMA table_info(admins)').all(),
      env.DB.prepare('PRAGMA table_info(tasks)').all(),
      env.DB.prepare('PRAGMA table_info(groups)').all()
    ]);
    const hasCol = (rows, name) => (rows.results || []).some(col => col.name === name);
    if (!hasCol(adminCols, 'role')) {
      await env.DB.prepare("ALTER TABLE admins ADD COLUMN role TEXT NOT NULL DEFAULT 'operator'").run();
      // 升级前已存在的管理员全部提升为超级管理员
      await env.DB.prepare("UPDATE admins SET role = 'super_admin'").run();
    }
    if (!hasCol(adminCols, 'display_name')) {
      await env.DB.prepare('ALTER TABLE admins ADD COLUMN display_name TEXT').run();
    }
    if (!hasCol(taskCols, 'owner_admin_id')) {
      await env.DB.prepare('ALTER TABLE tasks ADD COLUMN owner_admin_id INTEGER').run();
    }
    if (!hasCol(groupCols, 'owner_admin_id')) {
      await env.DB.prepare('ALTER TABLE groups ADD COLUMN owner_admin_id INTEGER').run();
    }
    await env.DB.batch([
      env.DB.prepare('CREATE INDEX IF NOT EXISTS tasks_owner_admin_id ON tasks(owner_admin_id)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS groups_owner_admin_id ON groups(owner_admin_id)')
    ]);
    rbacSchemaReady = true;
  }
  if (!hasSuperAdmin) {
    let superRow = await env.DB.prepare("SELECT id FROM admins WHERE role = 'super_admin' AND status = 'active' ORDER BY id LIMIT 1").first();
    if (!superRow) {
      // 全新初始化库首次插入管理员时可能未指定 role，自动将最早的启用管理员提升为超管，避免无人可管
      await env.DB.prepare("UPDATE admins SET role = 'super_admin' WHERE id = (SELECT MIN(id) FROM admins WHERE status = 'active')").run();
      superRow = await env.DB.prepare("SELECT id FROM admins WHERE role = 'super_admin' AND status = 'active' ORDER BY id LIMIT 1").first();
    }
    if (superRow) {
      await env.DB.batch([
        env.DB.prepare('UPDATE tasks SET owner_admin_id = ? WHERE owner_admin_id IS NULL').bind(superRow.id),
        env.DB.prepare('UPDATE groups SET owner_admin_id = ? WHERE owner_admin_id IS NULL').bind(superRow.id)
      ]);
      hasSuperAdmin = true;
    }
  }
}

async function getAdminFromRequest(request, env, { cookieOnly = false } = {}) {
  await ensureAdminRbac(env);
  const cToken = cookieValue(request, 'admin_token');
  const bearer = bearerToken(request);
  // dzdp_ 开头是接口令牌，供 MCP 和脚本使用，不走登录会话
  if (!cookieOnly && bearer.startsWith('dzdp_')) return adminFromApiToken(env, bearer);
  const token = cookieOnly ? cToken : (bearer || cToken);
  if (!token || token.startsWith('dzdp_')) return null;
  const admin = await env.DB.prepare(
    "SELECT a.id, a.username, a.display_name, a.role, a.status FROM admin_sessions s JOIN admins a ON a.id = s.admin_id WHERE s.token = ? AND s.expires_at > datetime('now') AND a.status = 'active'"
  ).bind(token).first();
  return admin ? { ...admin, isSuper: admin.role === 'super_admin' } : null;
}

// 微信群二维码：每个运营可独立配置 group_qr:{admin_id}，未配置时回退到超管默认二维码 group_qr
const MAX_GROUP_QR_CHARS = 600_000;
const GROUP_QR_PATTERN = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
async function getSuperFallbackQr(env) {
  await ensureSettings(env);
  const globalRow = await env.DB.prepare("SELECT value FROM app_settings WHERE key = 'group_qr'").first();
  if (globalRow?.value) return globalRow.value;
  await ensureAdminRbac(env);
  const superRow = await env.DB.prepare(
    "SELECT s.value FROM app_settings s JOIN admins a ON s.key = ('group_qr:' || a.id) WHERE a.role = 'super_admin' AND a.status = 'active' ORDER BY a.id LIMIT 1"
  ).first();
  return superRow?.value || null;
}
async function getAdminOwnQr(env, admin) {
  await ensureSettings(env);
  const ownRow = await env.DB.prepare('SELECT value FROM app_settings WHERE key = ?').bind(`group_qr:${admin.id}`).first();
  if (ownRow?.value) return ownRow.value;
  if (admin.isSuper) {
    const globalRow = await env.DB.prepare("SELECT value FROM app_settings WHERE key = 'group_qr'").first();
    return globalRow?.value || null;
  }
  return null;
}
const beijingDateOf = sqlTime => {
  if (!sqlTime) return null;
  const raw = String(sqlTime).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return raw.slice(0, 10);
  return new Date(time + 8 * 3600_000).toISOString().slice(0, 10);
};
const dayNumber = value => {
  const [year, month, day] = String(value || '').slice(0, 10).split('-').map(Number);
  if (!year || !month || !day) return null;
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
};
// 群二维码按上传日算 7 天。days_left 为距离过期还剩几天，负数表示已过期天数
async function adminQrPayload(env, admin) {
  await ensureSettings(env);
  const own = await env.DB.prepare('SELECT value, updated_at FROM app_settings WHERE key = ?').bind(`group_qr:${admin.id}`).first();
  let record = own?.value ? own : null;
  if (!record && admin.isSuper) {
    const fallback = await env.DB.prepare("SELECT value, updated_at FROM app_settings WHERE key = 'group_qr'").first();
    if (fallback?.value) record = fallback;
  }
  const uploadedOn = record ? beijingDateOf(record.updated_at) : null;
  const todayNum = dayNumber(beijingToday());
  const uploadedNum = uploadedOn == null ? null : dayNumber(uploadedOn);
  return {
    group_qr_url: record?.value || null,
    has_fallback_qr: Boolean(await getSuperFallbackQr(env)),
    group_qr_uploaded_on: uploadedOn,
    group_qr_days_left: uploadedNum == null || todayNum == null ? null : uploadedNum + 7 - todayNum
  };
}
async function getTaskGroupQr(env, taskCode) {
  await ensureSettings(env);
  await ensureAdminRbac(env);
  if (taskCode) {
    const task = await env.DB.prepare('SELECT owner_admin_id FROM tasks WHERE task_code = ?').bind(taskCode).first();
    if (task?.owner_admin_id) {
      const ownRow = await env.DB.prepare('SELECT value FROM app_settings WHERE key = ?').bind(`group_qr:${task.owner_admin_id}`).first();
      if (ownRow?.value) return ownRow.value;
    }
  }
  return getSuperFallbackQr(env);
}

// 任务模板：创建时选择线上/线下、勾选要求项、补充文本；正文由服务端统一拼装，前台展示与后台预览共用同一出口
const TASK_TYPE_LABELS = { online: '线上单', offline: '线下到店单' };
const TASK_LIMITS = { title: 100, internal_quote: 100, visit_address: 200, visit_time: 100, extra_requirements: 1000, free_text: 2000, legacy_content: 5000, task_steps: 20000 };
const TASK_OPTION_TEXT_MAX = 60;
const TASK_OPTION_MAX_PER_GROUP = 30;
const TASK_OPTIONS_KEY = 'task_requirement_options';
// 默认配置（超管未保存前使用）。选项只能停用，不能删除，避免已发布任务丢失要求
const TASK_OPTION_GROUPS = [
  { id: 'basic', label: '基础要求', options: [
    { id: 'shanghai_ip', text: '限上海IP', enabled: true, default: true },
    { id: 'no_shop_review', text: '限未评过本店', enabled: true, default: true },
    { id: 'no_industry_30d', text: '限1个月内未评过同行业', enabled: true, default: true }
  ] },
  { id: 'optional', label: '可选要求', options: [
    { id: 'one_person_one_account', text: '只收一人一号', enabled: true, default: false },
    { id: 'multi_account', text: '可收多号（多号要求一人一机一卡一号）', enabled: true, default: false },
    { id: 'vip_v2_up', text: 'V2以上', enabled: true, default: false },
    { id: 'vip_v2_v6', text: 'V2-V6', enabled: true, default: false }
  ] }
];
const TASK_TEMPLATE_COLUMNS = [['task_type', 'TEXT'], ['requirement_ids', 'TEXT'], ['extra_requirements', 'TEXT'], ['visit_address', 'TEXT'], ['visit_time', 'TEXT'], ['free_text', 'TEXT'], ['task_steps', 'TEXT'], ['plaza_visible', 'INTEGER NOT NULL DEFAULT 0']];
const TASK_FORM_KEYS = ['title', 'task_type', 'content', 'requirement_ids', 'extra_requirements', 'visit_address', 'visit_time', 'free_text', 'task_steps', 'brief_body', 'internal_quote'];
const TASK_ADMIN_SELECT = `SELECT t.id, t.task_code, t.title, t.content, t.internal_quote, t.status, t.created_at, t.updated_at,
  t.owner_admin_id, a.username AS owner_username, a.display_name AS owner_display_name,
  t.assignee_admin_id, ag.username AS assignee_username, ag.display_name AS assignee_display_name,
  t.task_type, t.requirement_ids, t.extra_requirements, t.visit_address, t.visit_time, t.free_text, t.task_steps, t.brief_body, t.plaza_visible,
  t.shop_id, t.voucher_default, t.settle_amount, t.headcount, t.quota_cadence, t.copy_outline_only, t.copy_image_count, s.name AS shop_name, s.industry_id AS shop_industry_id,
  t.package_id, p.name AS package_name, p.price AS package_price, s.address AS shop_address, s.merchant_id, m.name AS merchant_name,
  t.brief_template_id, t.brief_template_version, bt.name AS brief_template_name, bt.version AS brief_template_latest_version,
  (SELECT COUNT(*) FROM registration_accounts ra JOIN task_registrations r ON r.id = ra.registration_id WHERE r.task_id = t.id) AS registration_count,
  (SELECT COUNT(*) FROM registration_accounts ra JOIN task_registrations r ON r.id = ra.registration_id WHERE r.task_id = t.id AND ra.rejected_at IS NULL AND NOT EXISTS (
    SELECT 1 FROM execution_orders eo WHERE eo.task_id = r.task_id AND eo.platform_account_id = ra.platform_account_id AND eo.status <> 'cancelled'
  )) AS pending_count,
  (SELECT COUNT(*) FROM execution_orders eo WHERE eo.task_id = t.id AND eo.status <> 'cancelled') AS selected_count
  FROM tasks t LEFT JOIN admins a ON a.id = t.owner_admin_id
  LEFT JOIN admins ag ON ag.id = t.assignee_admin_id LEFT JOIN shops s ON s.id = t.shop_id
  LEFT JOIN shop_packages p ON p.id = t.package_id LEFT JOIN merchants m ON m.id = s.merchant_id
  LEFT JOIN brief_templates bt ON bt.id = t.brief_template_id`;
let taskTemplateReady = false;
// CI 只部署代码不跑迁移：这里幂等补齐任务模板字段（迁移 migrations/0010_task_templates.sql）
async function ensureTaskTemplates(env) {
  await ensureBriefs(env);
  if (taskTemplateReady) return;
  // 门店、默认是否买券、达人结算价见 migrations/0015_shops.sql
  await ensureTaskShopColumns(env);
  await ensureTaskHeadcount(env);
  await ensureBriefs(env);
  await ensureTaskCopies(env);
  const cols = await env.DB.prepare('PRAGMA table_info(tasks)').all();
  const names = new Set((cols.results || []).map(col => col.name));
  for (const [name, type] of TASK_TEMPLATE_COLUMNS) {
    if (!names.has(name)) await env.DB.prepare(`ALTER TABLE tasks ADD COLUMN ${name} ${type}`).run();
  }
  taskTemplateReady = true;
}
const allTaskOptions = config => config.groups.flatMap(group => group.options);
const itemLines = value => String(value || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
function parseRequirementIds(value) {
  if (Array.isArray(value)) return value.map(String);
  try {
    const list = JSON.parse(value || '[]');
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
}
function apiError(result) {
  const status = result.status || (result.error === 'brief_template_not_found' ? 404 : (result.error === 'brief_template_exists' || result.error === 'brief_template_ambiguous' ? 409 : 400));
  const payload = { error: result.error };
  for (const key of ['field', 'index', 'placeholder', 'asset_id', 'template_id', 'template_ids']) if (result[key] !== undefined) payload[key] = result[key];
  return json(payload, status);
}
async function getTaskOptions(env) {
  await ensureSettings(env);
  const row = await env.DB.prepare('SELECT value FROM app_settings WHERE key = ?').bind(TASK_OPTIONS_KEY).first();
  if (row?.value) {
    try {
      const parsed = JSON.parse(row.value);
      if (Array.isArray(parsed?.groups) && parsed.groups.length === TASK_OPTION_GROUPS.length) return parsed;
    } catch {}
  }
  return structuredClone({ groups: TASK_OPTION_GROUPS });
}
// 正文拼装：旧任务（task_type 为空）原样返回 content；新任务按类型、地址/时间、要求项、补充要求、自由填写组装
function renderTaskBody(task, config) {
  if (!task.task_type) return task.content || '';
  const selected = new Set(parseRequirementIds(task.requirement_ids));
  const items = allTaskOptions(config).filter(opt => selected.has(opt.id)).map(opt => opt.text);
  items.push(...itemLines(task.extra_requirements));
  const lines = [`【${TASK_TYPE_LABELS[task.task_type] || '任务'}】`];
  if (task.task_type === 'offline') {
    if (String(task.visit_address || '').trim()) lines.push(`地址：${String(task.visit_address).trim()}`);
    if (String(task.visit_time || '').trim()) lines.push(`到店时间：${String(task.visit_time).trim()}`);
  }
  if (items.length) lines.push('', '报名要求：', ...items.map((item, index) => `${index + 1}. ${item}`));
  const free = String(task.free_text || '').trim();
  if (free) lines.push('', free);
  return lines.join('\n');
}
// 表单校验：POST 为新建；PUT 为整体替换（前台表单总是提交全部字段）。旧版调用只传 content 仍按自由正文保存
function readTaskForm(input, config, previousIds = new Set()) {
  const title = text(input.title);
  if (!title) return { error: 'title_required' };
  if (title.length > TASK_LIMITS.title) return { error: 'task_field_too_long', field: 'title' };
  const internalQuote = optionalText(input.internal_quote);
  if (internalQuote && internalQuote.length > TASK_LIMITS.internal_quote) return { error: 'task_field_too_long', field: 'internal_quote' };
  const taskType = text(input.task_type);
  if (!taskType) {
    if (input.content === undefined) return { error: 'task_type_required' };
    const content = text(input.content);
    if (!content) return { error: 'title_and_content_required' };
    if (content.length > TASK_LIMITS.legacy_content) return { error: 'task_field_too_long', field: 'content' };
    return { fields: { title, content, task_type: null, requirement_ids: null, extra_requirements: null, visit_address: null, visit_time: null, free_text: null, internal_quote: internalQuote } };
  }
  if (!TASK_TYPE_LABELS[taskType]) return { error: 'invalid_task_type' };
  const options = new Map(allTaskOptions(config).map(opt => [opt.id, opt]));
  const requested = input.requirement_ids === undefined || input.requirement_ids === null ? [] : input.requirement_ids;
  if (!Array.isArray(requested)) return { error: 'invalid_requirement' };
  const requirementIds = [...new Set(requested.map(id => text(id)).filter(Boolean))];
  for (const id of requirementIds) {
    const option = options.get(id);
    // 已停用的选项只允许保留在已选中的旧任务上，新勾选不可用
    if (!option || (!option.enabled && !previousIds.has(id))) return { error: 'invalid_requirement' };
  }
  const isOffline = taskType === 'offline';
  const fields = {
    title,
    content: '',
    task_type: taskType,
    requirement_ids: JSON.stringify(requirementIds),
    extra_requirements: optionalText(input.extra_requirements),
    visit_address: isOffline ? optionalText(input.visit_address) : null,
    visit_time: isOffline ? optionalText(input.visit_time) : null,
    free_text: optionalText(input.free_text),
    internal_quote: internalQuote
  };
  for (const [field, limit] of [['visit_address', TASK_LIMITS.visit_address], ['visit_time', TASK_LIMITS.visit_time], ['extra_requirements', TASK_LIMITS.extra_requirements], ['free_text', TASK_LIMITS.free_text]]) {
    if (fields[field] && fields[field].length > limit) return { error: 'task_field_too_long', field };
  }
  return { fields };
}
// 要求选项配置：分组固定，选项可新增、改文字、设默认勾选、停用；已存在的选项不能删除
function readTaskOptions(input, current) {
  if (!Array.isArray(input?.groups)) return { error: 'invalid_task_options' };
  const currentIds = new Set(allTaskOptions(current).map(opt => opt.id));
  const seen = new Set();
  const groups = [];
  for (const def of TASK_OPTION_GROUPS) {
    const incoming = input.groups.find(group => group && group.id === def.id);
    if (!incoming || !Array.isArray(incoming.options)) return { error: 'invalid_task_options' };
    if (incoming.options.length > TASK_OPTION_MAX_PER_GROUP) return { error: 'too_many_options' };
    const options = [];
    for (const opt of incoming.options) {
      const label = text(opt?.text);
      if (!label || label.length > TASK_OPTION_TEXT_MAX) return { error: 'invalid_option_text' };
      const id = text(opt?.id) || `opt_${crypto.randomUUID().slice(0, 8)}`;
      if (seen.has(id)) return { error: 'invalid_task_options' };
      seen.add(id);
      options.push({ id, text: label, enabled: opt.enabled !== false, default: opt.default === true });
    }
    groups.push({ id: def.id, label: def.label, options });
  }
  for (const id of currentIds) if (!seen.has(id)) return { error: 'option_cannot_be_removed' };
  return { config: { groups } };
}
const taskAdminView = (task, config) => ({
  id: task.id,
  task_code: task.task_code,
  title: task.title,
  status: task.status,
  created_at: task.created_at,
  updated_at: task.updated_at,
  internal_quote: task.internal_quote || null,
  owner_admin_id: task.owner_admin_id,
  owner_username: task.owner_username,
  owner_display_name: task.owner_display_name,
  assignee_admin_id: task.assignee_admin_id || null,
  assignee_name: task.assignee_display_name || task.assignee_username || null,
  task_type: task.task_type || null,
  requirement_ids: parseRequirementIds(task.requirement_ids),
  extra_requirements: task.extra_requirements || '',
  visit_address: task.visit_address || '',
  visit_time: task.visit_time || '',
  free_text: task.free_text || '',
  task_steps: normalizeSteps(task.task_steps).steps || [],
  brief_body: task.brief_body != null ? task.brief_body : stepsToBody(normalizeSteps(task.task_steps).steps || []),
  brief_template_id: task.brief_template_id || null,
  brief_template_name: task.brief_template_name || null,
  brief_template_version: task.brief_template_version ?? null,
  brief_template_latest_version: task.brief_template_latest_version ?? null,
  plaza_visible: Boolean(task.plaza_visible),
  shop_id: task.shop_id || null,
  shop_name: task.shop_name || null,
  shop_industry_id: task.shop_industry_id || null,
  package_id: task.package_id || null,
  package_name: task.package_name || null,
  merchant_id: task.merchant_id || null,
  merchant_name: task.merchant_name || null,
  voucher_default: Boolean(task.voucher_default),
  settle_amount: centsToYuan(task.settle_amount),
  headcount: task.headcount == null ? null : Number(task.headcount),
  quota_cadence: task.quota_cadence || null,
  registration_count: Number(task.registration_count) || 0,
  pending_count: Number(task.pending_count) || 0,
  selected_count: Number(task.selected_count) || 0,
  copy_outline_only: Boolean(task.copy_outline_only),
  copy_image_count: task.copy_image_count == null ? null : Number(task.copy_image_count),
  copies_text: task.copies_text || '',
  unused_copies: Array.isArray(task.unused_copies) ? task.unused_copies : [],
  used_copies: task.used_copies || [],
  unused_copy_count: Number(task.unused_copy_count || 0),
  content: renderTaskBody(task, config)
});
function presentTask(task, config, admin) {
  const view = taskAdminView(task, config);
  const delegated = Boolean(admin) && !admin.isSuper && Number(task.assignee_admin_id) === Number(admin.id) && Number(task.owner_admin_id) !== Number(admin.id);
  if (delegated) view.internal_quote = null;
  view.delegated = delegated;
  return view;
}

// 报名账号拒绝标记（migrations/0014_registration_rejection.sql）：CI 不跑迁移，这里幂等补列
let registrationDecisionReady = false;
async function ensureRegistrationDecisions(env) {
  if (registrationDecisionReady) return;
  const cols = await env.DB.prepare('PRAGMA table_info(registration_accounts)').all();
  if (!(cols.results || []).some(col => col.name === 'rejected_at')) await env.DB.prepare('ALTER TABLE registration_accounts ADD COLUMN rejected_at TEXT').run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS task_registrations_member_id ON task_registrations(member_id)').run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS registration_accounts_platform_account_id ON registration_accounts(platform_account_id)').run();
  registrationDecisionReady = true;
}
// 校验一批「报名 + 账号」：账号必须属于该报名，普通运营只能操作自己名下任务的报名。返回 { resolved } 或 { response }
async function resolveRegistrationItems(env, items, admin) {
  const resolved = [];
  for (const item of items) {
    const registrationId = Number(item?.registration_id), accountId = Number(item?.platform_account_id);
    if (!Number.isInteger(registrationId) || !Number.isInteger(accountId)) return { response: json({ error: 'invalid_item' }, 400) };
    const row = await env.DB.prepare(`SELECT r.task_id, r.member_id, t.owner_admin_id, t.assignee_admin_id FROM task_registrations r
      JOIN tasks t ON t.id = r.task_id
      JOIN registration_accounts ra ON ra.registration_id = r.id WHERE r.id = ? AND ra.platform_account_id = ?`).bind(registrationId, accountId).first();
    if (!row) return { response: json({ error: 'registration_account_not_found' }, 400) };
    if (!admin.isSuper && Number(row.owner_admin_id) !== Number(admin.id) && Number(row.assignee_admin_id) !== Number(admin.id)) return { response: json({ error: 'admin_forbidden' }, 403) };
    resolved.push({ ...row, registrationId, accountId });
  }
  return { resolved };
}
// 刚生成的执行单写入默认步骤日期。线上不传 review_date 时明天发评；线下必须已有 visit_date。
async function scheduleCreatedOrders(env, adminId, pairs) {
  if (!pairs.length) return { placed_later: 0, schedule: null };
  const taskIds = [...new Set(pairs.map(item => item.task_id))];
  const accountIds = [...new Set(pairs.map(item => item.accountId))];
  const { results } = await env.DB.prepare(`SELECT id, task_id, platform_account_id FROM execution_orders
    WHERE status <> 'cancelled' AND task_id IN (${taskIds.map(() => '?').join(',')})
    AND platform_account_id IN (${accountIds.map(() => '?').join(',')})`).bind(...taskIds, ...accountIds).all();
  const byKey = new Map(results.map(row => [`${Number(row.task_id)}:${Number(row.platform_account_id)}`, row.id]));
  const { results: tasks } = await env.DB.prepare(`SELECT t.id, t.voucher_default, ${EXECUTION_TASK_TYPE_SQL} AS task_type FROM tasks t WHERE t.id IN (${taskIds.map(() => '?').join(',')})`).bind(...taskIds).all();
  const taskById = new Map(tasks.map(task => [Number(task.id), task]));
  const rows = [];
  for (const pair of pairs) {
    const orderId = byKey.get(`${Number(pair.task_id)}:${Number(pair.accountId)}`);
    const task = taskById.get(Number(pair.task_id));
    if (!orderId || !task) continue;
    rows.push({
      id: orderId,
      task_type: task.task_type,
      voucher_required: task.voucher_default,
      review_date: pair.review_date || '',
      visit_date: pair.visit_date || ''
    });
  }
  return writeOrderStepPlans(env, adminId, rows);
}

async function attachPlanDates(env, resolved, input) {
  const sharedReview = readPlanDate(input?.review_date);
  const sharedVisit = readPlanDate(input?.visit_date);
  if (sharedReview === null || sharedVisit === null) return { response: json({ error: 'invalid_date' }, 400) };
  const taskIds = [...new Set(resolved.map(item => Number(item.task_id)))];
  const { results } = await env.DB.prepare(`SELECT t.id, ${EXECUTION_TASK_TYPE_SQL} AS task_type FROM tasks t WHERE t.id IN (${taskIds.map(() => '?').join(',')})`).bind(...taskIds).all();
  const typeById = new Map(results.map(task => [Number(task.id), task.task_type]));
  for (const item of resolved) {
    const itemReview = item.review_date === undefined ? sharedReview : readPlanDate(item.review_date);
    const itemVisit = item.visit_date === undefined ? sharedVisit : readPlanDate(item.visit_date);
    if (itemReview === null || itemVisit === null) return { response: json({ error: 'invalid_date' }, 400) };
    const offline = typeById.get(Number(item.task_id)) === 'offline';
    if (offline && !itemVisit) return { response: json({ error: 'visit_date_required' }, 400) };
    item.review_date = offline ? '' : itemReview;
    item.visit_date = offline ? itemVisit : '';
  }
  return {};
}

// 白名单之外的仓库文件（源码、建库脚本、文档）一律不对外提供
const PUBLIC_ASSETS = new Set(['/admin-ui-polish.css', '/plaza.html']);

// 大众点评账号扩展字段（migrations/0011_meituan_level.sql）：CI 不跑迁移，这里幂等补列
const MAX_MEITUAN_LEVEL_CHARS = 30;
let platformAccountColumnsReady = false;
async function ensurePlatformAccountColumns(env) {
  if (platformAccountColumnsReady) return;
  const cols = await env.DB.prepare('PRAGMA table_info(platform_accounts)').all();
  const names = new Set((cols.results || []).map(col => col.name));
  if (!names.has('meituan_level')) await env.DB.prepare('ALTER TABLE platform_accounts ADD COLUMN meituan_level TEXT').run();
  if (!names.has('meituan_nickname')) await env.DB.prepare('ALTER TABLE platform_accounts ADD COLUMN meituan_nickname TEXT').run();
  if (!names.has('nickname')) await env.DB.prepare('ALTER TABLE platform_accounts ADD COLUMN nickname TEXT').run();
  // 审核状态（migrations/0013_account_review.sql）：历史账号默认视为已审核
  if (!names.has('review_status')) await env.DB.prepare("ALTER TABLE platform_accounts ADD COLUMN review_status TEXT NOT NULL DEFAULT 'approved'").run();
  if (!names.has('review_snapshot')) await env.DB.prepare('ALTER TABLE platform_accounts ADD COLUMN review_snapshot TEXT').run();
  if (!names.has('reviewed_at')) await env.DB.prepare('ALTER TABLE platform_accounts ADD COLUMN reviewed_at TEXT').run();
  // 尾号（migrations/0027_account_phone_tail.sql）：完整号码继续放 phone，后 4 位另外记下
  if (!names.has('phone_tail')) await env.DB.prepare('ALTER TABLE platform_accounts ADD COLUMN phone_tail TEXT').run();
  await env.DB.prepare("UPDATE platform_accounts SET phone_tail = substr(phone, -4) WHERE (phone_tail IS NULL OR phone_tail = '') AND length(phone) >= 4 AND phone NOT GLOB '*[^0-9]*'").run();
  // 完整 11 位手机号唯一；只登记后 4 位时不参与唯一约束。历史数据已有重复的 11 位号码时，建索引会失败，由接口层查重兜底
  try {
    const row = await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'platform_accounts_phone_unique'").first();
    if (!/length\s*\(\s*phone\s*\)\s*=\s*11/i.test(row?.sql || '')) {
      if (row) await env.DB.prepare('DROP INDEX platform_accounts_phone_unique').run();
      await env.DB.prepare('CREATE UNIQUE INDEX platform_accounts_phone_unique ON platform_accounts(platform, phone) WHERE length(phone) = 11').run();
    }
  } catch {}
  try {
    await env.DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS platform_accounts_uid_unique ON platform_accounts(platform, uid)').run();
  } catch {}
  platformAccountColumnsReady = true;
}

// 大众点评账号：手机号为 11 位完整号码，或只登记后 4 位。UID 是纯数字（位数不固定，最多 20 位）。
// 完整号码和 UID 在同一平台内唯一；尾号允许重复，不能用来判断是不是同一个号。
const PHONE_FULL = /^\d{11}$/;
const PHONE_TAIL = /^\d{4}$/;
const UID_PATTERN = /^\d{1,20}$/;
const isFullPhone = phone => PHONE_FULL.test(phone || '');
const isTailPhone = phone => PHONE_TAIL.test(phone || '');
const phoneTailOf = phone => (isFullPhone(phone) || isTailPhone(phone)) ? String(phone).slice(-4) : '';
const accountFormatError = (phone, uid) => (!isFullPhone(phone) && !isTailPhone(phone)) ? 'invalid_phone' : !UID_PATTERN.test(uid) ? 'invalid_uid' : null;
const accountNicknameError = nickname => (nickname && nickname.length > 60) ? 'account_nickname_too_long' : null;
const meituanNicknameError = nickname => (nickname && nickname.length > 60) ? 'meituan_nickname_too_long' : null;
const activityAreaError = value => (value && value.length > 60) ? 'activity_area_too_long' : null;
// 同一次提交里，只有完整号码参与查重
const duplicateFullPhone = (seen, phone) => {
  if (!isFullPhone(phone)) return false;
  if (seen.has(phone)) return true;
  seen.add(phone);
  return false;
};
// 只检查传入的字段；excludeAccountId 用于修改自己的账号时排除自身。尾号不查重。
async function findAccountConflict(env, { phone, uid }, excludeAccountId = 0) {
  if (isFullPhone(phone)) {
    const hit = await env.DB.prepare("SELECT id FROM platform_accounts WHERE platform = 'dianping' AND phone = ? AND id <> ? LIMIT 1").bind(phone, excludeAccountId).first();
    if (hit) return 'phone_exists';
  }
  if (uid) {
    const hit = await env.DB.prepare("SELECT id FROM platform_accounts WHERE platform = 'dianping' AND uid = ? AND id <> ? LIMIT 1").bind(uid, excludeAccountId).first();
    if (hit) return 'uid_exists';
  }
  return null;
}
// 并发写入撞上唯一索引时，把数据库错误转换成稳定的错误码
const accountUniqueViolation = error => {
  const message = String(error);
  if (message.includes('platform_accounts.phone')) return 'phone_exists';
  if (message.includes('platform_accounts.uid')) return 'uid_exists';
  return null;
};

// 账号审核：达人在前台新增/修改账号后为 pending，超管在后台审核通过后为 approved。
// 前台始终看到修改后的内容；review_snapshot 保存修改前最近一次审核通过的内容，后台据此展示前后变化。
const ACCOUNT_COLUMNS = 'id, platform, nickname, phone, phone_tail, uid, vip_level, meituan_level, meituan_nickname, screenshot_url, status, review_status, review_snapshot, reviewed_at';
const ADMIN_ACCOUNT_COLUMNS = ACCOUNT_COLUMNS + ', check_report, checked_at';
const REVIEW_FIELDS = ['phone', 'uid', 'vip_level', 'meituan_level'];
const normField = value => value == null ? '' : String(value);
const reviewSnapshot = row => JSON.stringify(Object.fromEntries(REVIEW_FIELDS.map(field => [field, row[field] ?? null])));
const parseSnapshot = value => { try { return value ? JSON.parse(value) : null; } catch { return null; } };
// 对外的账号结构：后台额外带上 review_previous（修改前的内容，新增账号为 null）
function accountView(row, { admin = false } = {}) {
  const { review_snapshot, ...rest } = row;
  return admin ? { ...rest, review_previous: parseSnapshot(review_snapshot) } : rest;
}
async function loadMemberAccounts(env, memberId, { admin = false, withCounts = false } = {}) {
  await ensurePlatformAccountColumns(env);
  const counts = withCounts
    ? ', (SELECT COUNT(*) FROM registration_accounts ra WHERE ra.platform_account_id = platform_accounts.id) AS registration_count, (SELECT COUNT(*) FROM execution_orders e WHERE e.platform_account_id = platform_accounts.id) AS execution_count'
    : '';
  const columns = admin ? ADMIN_ACCOUNT_COLUMNS : ACCOUNT_COLUMNS;
  const { results } = await env.DB.prepare(`SELECT ${columns}${counts} FROM platform_accounts WHERE member_id = ? ORDER BY id`).bind(memberId).all();
  return results.map(row => accountView(row, { admin }));
}

// 修改平台账号（达人本人和超管共用同一套校验）。达人改动 手机号/UID/VIP/美团等级 后变为待审核；超管修改不改变审核状态。
async function updatePlatformAccount(env, memberId, accountId, input, byAdmin) {
  const hasCheckReport = byAdmin && input.check_report !== undefined;
  if (hasCheckReport && input.check_report !== null && typeof input.check_report !== 'string') return json({ error: 'invalid_check_report' }, 400);
  const checkReport = hasCheckReport ? optionalText(input.check_report) : null;
  if (checkReport && checkReport.length > 10000) return json({ error: 'check_report_too_long' }, 400);
  // 昵称只用于认出账号，达人和超管都可以改；不参与审核，省略时保留原值
  const changeNickname = input.nickname !== undefined;
  const nickname = changeNickname ? optionalText(input.nickname) : null;
  if (nickname && nickname.length > 60) return json({ error: 'account_nickname_too_long' }, 400);
  const changeMeituanNickname = input.meituan_nickname !== undefined;
  const meituanNickname = changeMeituanNickname ? optionalText(input.meituan_nickname) : null;
  if (meituanNicknameError(meituanNickname)) return json({ error: 'meituan_nickname_too_long' }, 400);
  const phone = text(input.phone), uid = text(input.uid);
  if (!phone || !uid) return json({ error: 'platform_phone_and_uid_required' }, 400);
  const vipLevel = optionalText(input.vip_level), meituanLevel = optionalText(input.meituan_level), screenshotUrl = optionalText(input.screenshot_url);
  if (meituanLevel && meituanLevel.length > MAX_MEITUAN_LEVEL_CHARS) return json({ error: 'meituan_level_too_long' }, 400);
  if (screenshotTooLarge(screenshotUrl)) return json({ error: 'screenshot_too_large' }, 400);
  const account = await env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM platform_accounts WHERE id = ? AND member_id = ?`).bind(accountId, memberId).first();
  if (!account) return json({ error: 'platform_account_not_found' }, 404);
  // 只校验本次改动的手机号/UID；没改的历史数据不会因为修改 VIP 等无关字段被拦下
  const phoneChanged = phone !== account.phone, uidChanged = uid !== account.uid;
  // 尾号补成完整号码时，号码对不上原来的 4 位也允许保存，按一次手机号修改进入审核
  if (phoneChanged && !isFullPhone(phone) && !isTailPhone(phone)) return json({ error: 'invalid_phone' }, 400);
  if (uidChanged && !UID_PATTERN.test(uid)) return json({ error: 'invalid_uid' }, 400);
  const conflict = await findAccountConflict(env, { phone: phoneChanged ? phone : null, uid: uidChanged ? uid : null }, accountId);
  if (conflict) return json({ error: conflict }, 409);

  let reviewStatus = account.review_status, snapshot = account.review_snapshot, reviewed = false;
  if (!byAdmin) {
    const next = { phone, uid, vip_level: vipLevel, meituan_level: meituanLevel };
    if (REVIEW_FIELDS.some(field => normField(next[field]) !== normField(account[field]))) {
      // 首次修改：记下修改前的内容；已在待审核中再次修改：保留最初那份作为对比基准，不被覆盖
      if (reviewStatus !== 'pending') { reviewStatus = 'pending'; snapshot = reviewSnapshot(account); }
      const base = parseSnapshot(snapshot);
      // 改回了最初审核通过的内容，不需要再审核
      if (base && REVIEW_FIELDS.every(field => normField(next[field]) === normField(base[field]))) { reviewStatus = 'approved'; snapshot = null; reviewed = true; }
    }
  }
  try {
    const checkFields = hasCheckReport
      ? "checked_at = CASE WHEN ? IS NULL THEN NULL WHEN check_report IS NOT ? THEN CURRENT_TIMESTAMP ELSE checked_at END, check_report = ?, "
      : '';
    const nextTail = phoneTailOf(phone) || account.phone_tail || null;
    await env.DB.prepare(`UPDATE platform_accounts SET ${checkFields}nickname = CASE WHEN ? THEN ? ELSE nickname END, meituan_nickname = CASE WHEN ? THEN ? ELSE meituan_nickname END, phone = ?, phone_tail = ?, uid = ?, vip_level = ?, meituan_level = ?, screenshot_url = COALESCE(?, screenshot_url),
      review_status = ?, review_snapshot = ?, reviewed_at = CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE reviewed_at END WHERE id = ? AND member_id = ?`)
      .bind(...(hasCheckReport ? [checkReport, checkReport, checkReport] : []), changeNickname ? 1 : 0, nickname, changeMeituanNickname ? 1 : 0, meituanNickname, phone, nextTail, uid, vipLevel, meituanLevel, screenshotUrl, reviewStatus, snapshot, reviewed ? 1 : 0, accountId, memberId).run();
  } catch (error) {
    const violation = accountUniqueViolation(error);
    if (violation) return json({ error: violation }, 409);
    throw error;
  }
  const updated = await env.DB.prepare(`SELECT ${byAdmin ? ADMIN_ACCOUNT_COLUMNS : ACCOUNT_COLUMNS} FROM platform_accounts WHERE id = ?`).bind(accountId).first();
  return json({ success: true, review_status: updated.review_status, account: accountView(updated, { admin: byAdmin }) });
}

async function createMemberSession(env, memberId) {
  const token = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO member_sessions (token, member_id, expires_at) VALUES (?, ?, datetime('now', '+90 days'))").bind(token, memberId).run();
  return token;
}

async function requireMember(request, env, memberId) {
  const token = bearerToken(request);
  const session = token ? await env.DB.prepare(
    "SELECT s.member_id FROM member_sessions s JOIN members m ON m.id = s.member_id WHERE s.token = ? AND s.expires_at > datetime('now') AND m.status = 'active'"
  ).bind(token).first() : null;
  if (!session) return json({ error: 'member_auth_required' }, 401);
  if (Number(session.member_id) !== Number(memberId)) return json({ error: 'member_forbidden' }, 403);
  return null;
}

async function memberFromRequest(request, env) {
  const token = bearerToken(request);
  if (!token || token.startsWith('dzdp_')) return null;
  return env.DB.prepare(`SELECT m.id, m.member_code, m.wechat_nickname FROM member_sessions s
    JOIN members m ON m.id = s.member_id WHERE s.token = ? AND s.expires_at > datetime('now') AND m.status = 'active'`).bind(token).first();
}

const displayMemberCode = code => String(code ?? '').padStart(3, '0');
function progressAccount(row) {
  if (row.execution_status === 'completed') return { status: 'completed', step: null, step_label: '已完成' };
  if (row.execution_status === 'pending') {
    const label = STEP_LABELS[row.current_step];
    return { status: 'selected', step: row.current_step || null, step_label: label ? `待${label}` : '已入选' };
  }
  if (row.rejected_at) return { status: 'rejected', step: null, step_label: '未入选' };
  return { status: 'waiting', step: null, step_label: '待筛选' };
}

// 达人新增账号或改了 UID 后自动排一次账号检查；只在后台上限设置里打开「自动」时生效，失败不影响达人的请求
function autoCheckAccounts(env, ctx, accountIds) {
  if (!accountIds.length) return;
  const task = (async () => {
    if ((await getLimits(env)).auto_mode !== 'auto') return;
    for (const accountId of accountIds) await startAccountCheck(env, { accountId, trigger: 'account_changed' });
  })().catch(() => {});
  if (ctx?.waitUntil) ctx.waitUntil(task);
}

async function handleRequest(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
        'access-control-allow-headers': 'content-type, authorization'
      }});
    }

    try {
      if (path === '/mcp') return handleMcp(request, env, handleRequest);
      if (path.startsWith('/api/agent/')) return handleRunnerRoutes(request, env, path, ctx);

      if (path.startsWith('/media/')) return handleMedia(request, env, path);

      if (path.startsWith('/ical/')) {
        const icalResponse = await handleIcal(request, env, url, path);
        return icalResponse || new Response('Not found', { status: 404 });
      }

      if (request.method === 'POST' && path === '/api/admin/login') {
        await ensureAdminRbac(env);
        const input = await body(request);
        const admin = await env.DB.prepare(
          'SELECT id, username, display_name, role, password_hash FROM admins WHERE username = ? AND status = ?'
        ).bind(text(input.username), 'active').first();
        if (!admin || admin.password_hash !== await hashPassword(input.password || '')) return json({ error: 'invalid_credentials' }, 401);
        const token = crypto.randomUUID();
        await env.DB.prepare("INSERT INTO admin_sessions (token, admin_id, expires_at) VALUES (?, ?, datetime('now', '+7 days'))").bind(token, admin.id).run();
        return json({ token, username: admin.username, display_name: admin.display_name, role: admin.role });
      }

      let currentAdmin = null;
      if (path.startsWith('/api/admin/')) {
        currentAdmin = await getAdminFromRequest(request, env);
        if (!currentAdmin) return json({ error: 'admin_auth_required' }, 401);
      }

      if (request.method === 'GET' && path === '/api/admin/me') {
        return json({
          admin: {
            id: currentAdmin.id,
            username: currentAdmin.username,
            display_name: currentAdmin.display_name,
            role: currentAdmin.role
          }
        });
      }

      if (request.method === 'POST' && path === '/api/admin/change-password') {
        const sessionAdmin = await getAdminFromRequest(request, env, { cookieOnly: true });
        if (!sessionAdmin) return json({ error: 'session_required' }, 401);
        const input = await body(request);
        const nextPwd = String(input.new_password || '');
        if (!nextPwd) return json({ error: 'invalid_password_request' }, 400);
        if (nextPwd.length < 8) return json({ error: 'password_too_short' }, 400);
        const admin = await env.DB.prepare('SELECT password_hash FROM admins WHERE id = ?').bind(sessionAdmin.id).first();
        if (!admin || admin.password_hash !== await hashPassword(input.current_password || '')) return json({ error: 'current_password_incorrect' }, 401);
        await env.DB.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').bind(await hashPassword(nextPwd), sessionAdmin.id).run();
        await env.DB.prepare('DELETE FROM admin_sessions WHERE admin_id = ?').bind(sessionAdmin.id).run();
        return json({ success: true });
      }

      if (path === '/api/admin/api-tokens' || path.startsWith('/api/admin/api-tokens/')) {
        const sessionAdmin = await getAdminFromRequest(request, env, { cookieOnly: true });
        if (!sessionAdmin) return json({ error: 'session_required' }, 401);
        return handleApiTokenRoutes(request, env, sessionAdmin, path);
      }

      if (path === '/api/admin/operators' || path.startsWith('/api/admin/operators/')) {
        if (!currentAdmin.isSuper) return json({ error: 'super_admin_required' }, 403);

        if (request.method === 'GET' && path === '/api/admin/operators') {
          const { results } = await env.DB.prepare(`SELECT a.id, a.username, a.display_name, a.role, a.status, a.created_at,
            (SELECT COUNT(*) FROM tasks t WHERE t.owner_admin_id = a.id) AS task_count,
            (SELECT COUNT(*) FROM groups g WHERE g.owner_admin_id = a.id) AS group_count
            FROM admins a
            ORDER BY CASE WHEN a.role = 'super_admin' THEN 0 ELSE 1 END, a.id ASC`).all();
          return json({ operators: results });
        }

        if (request.method === 'POST' && path === '/api/admin/operators') {
          const input = await body(request);
          const username = text(input.username);
          const displayName = optionalText(input.display_name);
          const password = String(input.password || '');
          const role = input.role === undefined ? 'operator' : text(input.role);
          if (!username || username.length < 2 || username.length > 40 || /\s/.test(username)) {
            return json({ error: 'invalid_username' }, 400);
          }
          if (password.length < 8) return json({ error: 'password_too_short' }, 400);
          if (!ADMIN_ROLES.has(role)) return json({ error: 'invalid_role' }, 400);
          const exists = await env.DB.prepare('SELECT id FROM admins WHERE username = ?').bind(username).first();
          if (exists) return json({ error: 'username_exists' }, 409);
          const result = await env.DB.prepare(
            "INSERT INTO admins (username, display_name, password_hash, role, status) VALUES (?, ?, ?, ?, 'active')"
          ).bind(username, displayName, await hashPassword(password), role).run();
          return json({
            operator: { id: result.meta.last_row_id, username, display_name: displayName, role, status: 'active' }
          }, 201);
        }

        const opMatch = path.match(/^\/api\/admin\/operators\/(\d+)$/);
        if (request.method === 'PUT' && opMatch) {
          const targetId = Number(opMatch[1]);
          const target = await env.DB.prepare('SELECT id, username, display_name, role, status FROM admins WHERE id = ?').bind(targetId).first();
          if (!target) return json({ error: 'operator_not_found' }, 404);
          const input = await body(request);
          const nextStatus = input.status === undefined ? target.status : text(input.status);
          const nextRole = input.role === undefined ? target.role : text(input.role);
          const nextName = input.display_name === undefined ? target.display_name : optionalText(input.display_name);
          if (!ADMIN_STATUSES.has(nextStatus)) return json({ error: 'invalid_status' }, 400);
          if (!ADMIN_ROLES.has(nextRole)) return json({ error: 'invalid_role' }, 400);
          if (target.id === currentAdmin.id && nextStatus !== 'active') return json({ error: 'cannot_disable_self' }, 400);
          if (target.id === currentAdmin.id && nextRole !== 'super_admin') return json({ error: 'cannot_demote_self' }, 400);

          let newHash = null;
          if (input.password !== undefined && input.password !== '') {
            const pwd = String(input.password);
            if (pwd.length < 8) return json({ error: 'password_too_short' }, 400);
            newHash = await hashPassword(pwd);
          }

          const statements = [
            newHash
              ? env.DB.prepare('UPDATE admins SET display_name = ?, role = ?, status = ?, password_hash = ? WHERE id = ?').bind(nextName, nextRole, nextStatus, newHash, target.id)
              : env.DB.prepare('UPDATE admins SET display_name = ?, role = ?, status = ? WHERE id = ?').bind(nextName, nextRole, nextStatus, target.id)
          ];
          if (nextStatus !== 'active' || newHash) {
            statements.push(env.DB.prepare('DELETE FROM admin_sessions WHERE admin_id = ?').bind(target.id));
          }
          await env.DB.batch(statements);
          if (nextStatus !== 'active') await clearWorkForAssistant(env, target.id);
          return json({
            operator: { id: target.id, username: target.username, display_name: nextName, role: nextRole, status: nextStatus }
          });
        }
      }

      if (request.method === 'GET' && path === '/api/public-config') {
        const taskCode = text(url.searchParams.get('task_code'));
        return json({ group_qr_url: await getTaskGroupQr(env, taskCode) });
      }

      if (request.method === 'GET' && path === '/api/admin/settings') {
        return json(await adminQrPayload(env, currentAdmin));
      }

      if (request.method === 'PUT' && path === '/api/admin/settings/group-qr') {
        const input = await body(request);
        await ensureSettings(env);
        const ownKey = `group_qr:${currentAdmin.id}`;
        if (input.image === null || input.image === '') {
          const stmts = [env.DB.prepare('DELETE FROM app_settings WHERE key = ?').bind(ownKey)];
          if (currentAdmin.isSuper) stmts.push(env.DB.prepare("DELETE FROM app_settings WHERE key = 'group_qr'"));
          await env.DB.batch(stmts);
          return json(await adminQrPayload(env, currentAdmin));
        }
        const image = text(input.image);
        if (!GROUP_QR_PATTERN.test(image)) return json({ error: 'invalid_image' }, 400);
        if (image.length > MAX_GROUP_QR_CHARS) return json({ error: 'image_too_large' }, 400);
        const upsertSql = 'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP';
        const stmts = [env.DB.prepare(upsertSql).bind(ownKey, image)];
        if (currentAdmin.isSuper) stmts.push(env.DB.prepare(upsertSql).bind('group_qr', image));
        await env.DB.batch(stmts);
        return json(await adminQrPayload(env, currentAdmin));
      }

      if (path === '/api/admin/task-options') {
        if (request.method === 'GET') return json({ groups: (await getTaskOptions(env)).groups });
        if (request.method === 'PUT') {
          if (!currentAdmin.isSuper) return json({ error: 'super_admin_required' }, 403);
          const result = readTaskOptions(await body(request), await getTaskOptions(env));
          if (result.error) return json({ error: result.error }, 400);
          await ensureSettings(env);
          await env.DB.prepare('INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP')
            .bind(TASK_OPTIONS_KEY, JSON.stringify(result.config)).run();
          return json({ groups: result.config.groups });
        }
      }

      if (currentAdmin) {
        const shopResponse = await handleShopRoutes(request, env, url, path, currentAdmin);
        if (shopResponse) return shopResponse;
        const knowledgeResponse = await handleKnowledgeRoutes(request, env, url, path, currentAdmin, ctx);
        if (knowledgeResponse) return knowledgeResponse;
        const briefResponse = await handleBriefRoutes(request, env, url, path, currentAdmin, ctx);
        if (briefResponse) return briefResponse;
        const agentResponse = await handleAgentAdminRoutes(request, env, url, path, currentAdmin, {
          canSeeMember: memberId => operatorCanSeeMember(env, memberId, currentAdmin.id),
          dispatch: handleRequest
        });
        if (agentResponse) return agentResponse;
      }

      if (request.method === 'GET' && (path === '/admin' || path.startsWith('/admin/'))) {
        const sessionAdmin = await getAdminFromRequest(request, env, { cookieOnly: true });
        if (!sessionAdmin) return new Response(ADMIN_LOGIN_PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } });
        if (env.ASSETS) {
          const adminResponse = await env.ASSETS.fetch(new Request(new URL('/admin-v2?v=57', request.url), request));
          if (adminResponse.ok) {
            const adminHtml = await adminResponse.text();
            return new Response(adminHtml.replace('</style>', '</style><link rel="stylesheet" href="/admin-ui-polish.css?v=60">'), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
          }
          return adminResponse;
        }
      }

      if (request.method === 'GET' && path === '/api/admin/tasks') {
        await ensureTaskTemplates(env);
        await ensureExecutionOrders(env);
        await ensureRegistrationDecisions(env);
        const ownerParam = url.searchParams.get('owner_admin_id');
        const where = [], params = [];
        if (!currentAdmin.isSuper) {
          where.push('(t.owner_admin_id = ? OR t.assignee_admin_id = ?)');
          params.push(currentAdmin.id, currentAdmin.id);
        } else if (ownerParam && /^\d+$/.test(ownerParam)) {
          where.push('t.owner_admin_id = ?');
          params.push(Number(ownerParam));
        }
        const { results } = await env.DB.prepare(`${TASK_ADMIN_SELECT}
          ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
          ORDER BY t.id DESC`).bind(...params).all();
        const config = await getTaskOptions(env);
        const tasks = await attachTaskCopies(env, results);
        const quota = await taskListQuota(env, tasks);
        return json({ tasks: tasks.map(task => ({
          ...presentTask(task, config, currentAdmin),
          open_gap: quota.gaps.has(task.id) ? quota.gaps.get(task.id) : null
        })) });
      }

      if (request.method === 'GET' && path === '/api/plaza/tasks') {
        await ensureTaskTemplates(env);
        await ensureTaskHeadcount(env);
        const { results } = await env.DB.prepare(`SELECT id, task_code, title, task_type, visit_address, headcount, quota_cadence
          FROM tasks WHERE status = 'active' AND plaza_visible = 1 ORDER BY id DESC`).all();
        const open = await filterPlazaTasks(env, results);
        return json({ tasks: open.map(({ task_code, title, task_type, visit_address }) => ({ task_code, title, task_type, visit_address })) });
      }

      if (request.method === 'POST' && path === '/api/admin/tasks') {
        await ensureTaskTemplates(env);
        const input = await body(request);
        const copyInput = readCopyInput(input, false);
        if (copyInput?.error) return json({ error: copyInput.error }, 400);
        const form = readTaskForm(input, await getTaskOptions(env));
        if (form.error) return json({ error: form.error, ...(form.field ? { field: form.field } : {}) }, 400);
        const brief = await applyTaskBrief(env, input, currentAdmin);
        if (brief.error) return apiError(brief);
        if ((brief.fields.task_steps || '').length > TASK_LIMITS.task_steps) return json({ error: 'task_field_too_long', field: 'task_steps' }, 400);
        const shopForm = await readTaskShopFields(env, input, currentAdmin);
        if (shopForm.error) return json({ error: shopForm.error }, 400);
        let ownerAdminId = currentAdmin.id;
        if (currentAdmin.isSuper && input.owner_admin_id !== undefined && input.owner_admin_id !== '' && input.owner_admin_id !== null) {
          const ownerRow = await env.DB.prepare("SELECT id FROM admins WHERE id = ? AND status = 'active'").bind(Number(input.owner_admin_id)).first();
          if (!ownerRow) return json({ error: 'invalid_owner_admin' }, 400);
          ownerAdminId = ownerRow.id;
        }
        let assigneeId = null;
        if (input.assignee_admin_id !== undefined && input.assignee_admin_id !== null && input.assignee_admin_id !== '') {
          if (Number(ownerAdminId) !== Number(currentAdmin.id)) return json({ error: 'invalid_assignee' }, 400);
          const parsed = await readAssignee(env, currentAdmin.id, input.assignee_admin_id);
          if (parsed.error) return json({ error: parsed.error }, 400);
          assigneeId = parsed.assigneeId;
        }
        let taskCode;
        for (let attempt = 0; attempt < 10; attempt++) {
          const candidate = code(6);
          const exists = await env.DB.prepare('SELECT id FROM tasks WHERE task_code = ?').bind(candidate).first();
          if (!exists) { taskCode = candidate; break; }
        }
        if (!taskCode) return json({ error: 'task_code_generation_failed' }, 500);
        const f = { ...form.fields, ...brief.fields }, s = shopForm.fields;
        const result = await env.DB.prepare(
          'INSERT INTO tasks (task_code, title, content, internal_quote, owner_admin_id, assignee_admin_id, task_type, requirement_ids, extra_requirements, visit_address, visit_time, free_text, task_steps, brief_body, plaza_visible, shop_id, voucher_default, settle_amount, package_id, brief_template_id, brief_template_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).bind(taskCode, f.title, f.content, f.internal_quote, ownerAdminId, assigneeId, f.task_type, f.requirement_ids, f.extra_requirements, f.visit_address, f.visit_time, f.free_text,
          f.task_steps, f.brief_body ?? null, 0, s.shop_id ?? null, s.voucher_default ?? 0, s.settle_amount ?? null, s.package_id ?? null, f.brief_template_id, f.brief_template_version).run();
        if (copyInput) await saveTaskCopies(env, result.meta.last_row_id, copyInput);
        queueTaskKnowledge(env, ctx, result.meta.last_row_id);
        return json({ task_id: result.meta.last_row_id, task_code: taskCode, owner_admin_id: ownerAdminId, assignee_admin_id: assigneeId }, 201);
      }

      if (request.method === 'POST' && path === '/api/admin/task-preview') {
        // 表单实时预览：与前台展示、复制文案使用同一套拼装逻辑
        const input = await body(request);
        const taskType = text(input.task_type);
        const draft = {
          task_type: taskType,
          requirement_ids: Array.isArray(input.requirement_ids) ? input.requirement_ids : [],
          extra_requirements: input.extra_requirements,
          visit_address: input.visit_address,
          visit_time: input.visit_time,
          free_text: input.free_text,
          task_steps: input.task_steps,
          brief_body: input.brief_body,
          voucher_default: [true, 1, '1', 'true'].includes(input.voucher_default) ? 1 : 0,
          shop_id: input.shop_id ? Number(input.shop_id) : null,
          package_id: input.package_id ? Number(input.package_id) : null
        };
        if (input.brief_body !== undefined) {
          const parsed = normalizeBody(input.brief_body);
          if (parsed.error) return json({ error: parsed.error, ...(parsed.field ? { field: parsed.field } : {}), ...(parsed.placeholder ? { placeholder: parsed.placeholder } : {}) }, 400);
          draft.brief_body = parsed.body;
        } else if (draft.brief_body === undefined) draft.brief_body = null;
        if (draft.shop_id || draft.package_id || draft.brief_body != null) {
          const shop = draft.shop_id ? await env.DB.prepare('SELECT name, address FROM shops WHERE id = ?').bind(draft.shop_id).first() : null;
          const pkg = draft.package_id ? await env.DB.prepare('SELECT name, price FROM shop_packages WHERE id = ?').bind(draft.package_id).first() : null;
          draft.shop_name = shop?.name || '';
          draft.shop_address = shop?.address || '';
          draft.package_name = pkg?.name || text(input.package);
          draft.package_price = pkg?.price ?? null;
        }
        const rendered = (draft.shop_id || draft.package_id || draft.brief_body != null || draft.task_steps) ? await renderTaskBrief(env, draft) : null;
        const content = taskType ? renderTaskBody(draft, await getTaskOptions(env)) : '';
        return json({ content, guide: rendered?.guide || [], steps: rendered?.steps || [], warnings: rendered?.warnings || [] });
      }

      const adminTaskMatch = path.match(/^\/api\/admin\/tasks\/([^/]+)$/);
      if (request.method === 'PUT' && adminTaskMatch) {
        await ensureTaskTemplates(env);
        await ensureExecutionOrders(env);
        await ensureRegistrationDecisions(env);
        const taskCode = decodeURIComponent(adminTaskMatch[1]);
        const task = await env.DB.prepare('SELECT id, task_code, owner_admin_id, status, task_type, requirement_ids, shop_id, package_id, task_steps, brief_body, brief_template_id, brief_template_version, copy_outline_only FROM tasks WHERE task_code = ?').bind(taskCode).first();
        if (!task) return json({ error: 'task_not_found' }, 404);
        const input = await body(request);
        const copyInput = readCopyInput(input, task.copy_outline_only);
        if (copyInput?.error) return json({ error: copyInput.error }, 400);
        if (input.owner_admin_id !== undefined && !currentAdmin.isSuper) return json({ error: 'super_admin_required' }, 403);
        if (!currentAdmin.isSuper && Number(task.owner_admin_id) !== Number(currentAdmin.id)) {
          return json({ error: 'admin_forbidden' }, 403);
        }
        const shopForm = await readTaskShopFields(env, input, currentAdmin, task);
        if (shopForm.error) return json({ error: shopForm.error }, 400);
        if (input.status !== undefined && !['active', 'closed'].includes(text(input.status))) return json({ error: 'invalid_status' }, 400);
        let nextOwner = task.owner_admin_id;
        if (input.owner_admin_id !== undefined) {
          const ownerRow = await env.DB.prepare("SELECT id FROM admins WHERE id = ? AND status = 'active'").bind(Number(input.owner_admin_id)).first();
          if (!ownerRow) return json({ error: 'invalid_owner_admin' }, 400);
          nextOwner = ownerRow.id;
        }
        const ownerChanging = Number(nextOwner) !== Number(task.owner_admin_id);
        let nextAssignee;
        if (!ownerChanging && Object.prototype.hasOwnProperty.call(input, 'assignee_admin_id')) {
          if (Number(task.owner_admin_id) !== Number(currentAdmin.id)) return json({ error: 'admin_forbidden' }, 403);
          const parsed = await readAssignee(env, currentAdmin.id, input.assignee_admin_id);
          if (parsed.error) return json({ error: parsed.error }, 400);
          nextAssignee = parsed.assigneeId;
        }
        if (TASK_FORM_KEYS.some(key => input[key] !== undefined) || input.brief_template !== undefined || input.brief_template_id !== undefined || input.task_steps !== undefined) {
          const form = readTaskForm(input, await getTaskOptions(env), new Set(parseRequirementIds(task.requirement_ids)));
          if (form.error) return json({ error: form.error, ...(form.field ? { field: form.field } : {}) }, 400);
          const brief = await applyTaskBrief(env, input, currentAdmin, task);
          if (brief.error) return apiError(brief);
          if ((brief.fields.task_steps || '').length > TASK_LIMITS.task_steps) return json({ error: 'task_field_too_long', field: 'task_steps' }, 400);
          const f = { ...form.fields, ...brief.fields };
          await env.DB.prepare(`UPDATE tasks SET title = ?, content = ?, task_type = ?, requirement_ids = ?, extra_requirements = ?,
            visit_address = ?, visit_time = ?, free_text = ?, task_steps = ?, brief_body = ?, internal_quote = ?, owner_admin_id = ?, brief_template_id = ?, brief_template_version = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
            .bind(f.title, f.content, f.task_type, f.requirement_ids, f.extra_requirements, f.visit_address, f.visit_time, f.free_text, f.task_steps, f.brief_body ?? null, f.internal_quote, nextOwner, f.brief_template_id, f.brief_template_version, task.id).run();
        } else {
          await env.DB.prepare('UPDATE tasks SET owner_admin_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(nextOwner, task.id).run();
        }
        if (input.plaza_visible !== undefined) {
          if (![true, false, 0, 1].includes(input.plaza_visible)) return json({ error: 'invalid_plaza_visible' }, 400);
          await env.DB.prepare('UPDATE tasks SET plaza_visible = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(input.plaza_visible === true || input.plaza_visible === 1 ? 1 : 0, task.id).run();
        }
        if (input.status !== undefined) {
          await env.DB.prepare('UPDATE tasks SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(text(input.status), task.id).run();
        }
        const shopKeys = Object.keys(shopForm.fields);
        if (shopKeys.length) {
          await env.DB.prepare(`UPDATE tasks SET ${shopKeys.map(key => `${key} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
            .bind(...shopKeys.map(key => shopForm.fields[key]), task.id).run();
        }
        if (copyInput) await saveTaskCopies(env, task.id, copyInput);
        if (ownerChanging) await clearTaskAssignee(env, task.id);
        else if (nextAssignee !== undefined) await setTaskAssignee(env, task.id, currentAdmin.id, nextAssignee);
        queueTaskKnowledge(env, ctx, task.id);
        const updated = await env.DB.prepare(`${TASK_ADMIN_SELECT} WHERE t.id = ?`).bind(task.id).first();
        const [withCopies] = await attachTaskCopies(env, [updated]);
        return json({ task: presentTask(withCopies, await getTaskOptions(env), currentAdmin) });
      }

      const briefSyncMatch = path.match(/^\/api\/admin\/tasks\/([^/]+)\/brief\/sync$/);
      if (request.method === 'POST' && briefSyncMatch) {
        await ensureTaskTemplates(env);
        const task = await env.DB.prepare('SELECT id, owner_admin_id, task_steps, brief_template_id FROM tasks WHERE task_code = ?').bind(decodeURIComponent(briefSyncMatch[1])).first();
        if (!task) return json({ error: 'task_not_found' }, 404);
        if (!currentAdmin.isSuper && Number(task.owner_admin_id) !== Number(currentAdmin.id)) return json({ error: 'admin_forbidden' }, 403);
        const synced = await syncTaskBrief(env, task, currentAdmin);
        if (synced.error) return apiError(synced);
        queueTaskKnowledge(env, ctx, task.id);
        const updated = await env.DB.prepare(`${TASK_ADMIN_SELECT} WHERE t.id = ?`).bind(task.id).first();
        return json({ task: taskAdminView(updated, await getTaskOptions(env)) });
      }

      if (request.method === 'GET' && path === '/api/admin/member-task-stats') {
        await ensureMemberReferralSchema(env);
        await ensurePlatformAccountColumns(env);
        return json(await memberTaskStats(env, currentAdmin));
      }

      if (request.method === 'GET' && path === '/api/admin/members') {
        await ensureMemberReferralSchema(env);
        await ensurePlatformAccountColumns(env);
        if (currentAdmin.isSuper) {
          const { results } = await env.DB.prepare(`SELECT m.id, m.member_code, m.wechat_id, m.contact_phone, m.wechat_nickname, m.status, m.created_at,
            m.activity_area,
            COUNT(DISTINCT pa.id) AS account_count, COUNT(DISTINCT CASE WHEN pa.review_status = 'pending' THEN pa.id END) AS pending_review_count,
            COUNT(DISTINCT r.task_id) AS task_count,
            MAX(r.created_at) AS last_registration,
            GROUP_CONCAT(DISTINCT pa.uid) AS account_uids,
            GROUP_CONCAT(DISTINCT pa.phone) AS account_phones
            FROM members m LEFT JOIN platform_accounts pa ON pa.member_id=m.id
            LEFT JOIN task_registrations r ON r.member_id=m.id
            GROUP BY m.id ORDER BY m.id DESC`).all();
          await ensureExecutionOrders(env);
          await attachMemberSummaries(env, results, currentAdmin);
          await attachIdentity(env, results, currentAdmin, 'id');
          return json({ members: results });
        }
        // 普通运营只能看到自己代建或报名过自己名下任务的达人，任务数与最近报名时间也仅统计自己的任务
        const { results } = await env.DB.prepare(`SELECT m.id, m.member_code, m.wechat_id, m.contact_phone, m.wechat_nickname, m.status, m.created_at,
          m.activity_area,
          COUNT(DISTINCT pa.id) AS account_count, COUNT(DISTINCT CASE WHEN pa.review_status = 'pending' THEN pa.id END) AS pending_review_count,
          COUNT(DISTINCT t.id) AS task_count,
          MAX(CASE WHEN t.id IS NOT NULL THEN r.created_at END) AS last_registration,
          GROUP_CONCAT(DISTINCT pa.uid) AS account_uids,
          GROUP_CONCAT(DISTINCT pa.phone) AS account_phones
          FROM members m
          LEFT JOIN task_registrations r ON r.member_id = m.id
          LEFT JOIN tasks t ON t.id = r.task_id AND (t.owner_admin_id = ? OR t.assignee_admin_id = ?)
          LEFT JOIN platform_accounts pa ON pa.member_id = m.id
          WHERE m.created_by_admin_id = ? OR t.id IS NOT NULL
          GROUP BY m.id ORDER BY m.id DESC`).bind(currentAdmin.id, currentAdmin.id, currentAdmin.id).all();
        await ensureExecutionOrders(env);
        await attachMemberSummaries(env, results, currentAdmin);
        await attachIdentity(env, results, currentAdmin, 'id');
        return json({ members: results });
      }

      if (request.method === 'POST' && path === '/api/admin/members') {
        await ensureMemberReferralSchema(env);
        await ensurePlatformAccountColumns(env);
        const input = await body(request);
        const contact = readMemberContact(input);
        const wechatId = contact.wechat_id;
        const nickname = optionalText(input.wechat_nickname ?? input.nickname);
        const activityArea = optionalText(input.activity_area);
        const accountsInput = Array.isArray(input.platform_accounts) ? input.platform_accounts.map(account => ({
          nickname: optionalText(account?.nickname), phone: text(account?.phone), uid: text(account?.uid), vip_level: optionalText(account?.vip_level),
          meituan_level: optionalText(account?.meituan_level), meituan_nickname: optionalText(account?.meituan_nickname), screenshot_url: optionalText(account?.screenshot_url)
        })) : [];
        const contactError = memberContactError(contact);
        if (contactError) return json({ error: contactError }, 400);
        if (contact.error || !accountsInput.length) return json({ error: 'wechat_id_and_platform_accounts_required' }, 400);
        if (nickname && nickname.length > 60) return json({ error: 'wechat_nickname_too_long' }, 400);
        if (activityAreaError(activityArea)) return json({ error: 'activity_area_too_long' }, 400);
        const existing = await env.DB.prepare('SELECT id, member_code FROM members WHERE wechat_id = ? OR contact_phone = ?').bind(wechatId, contact.contact_phone).first();
        if (existing) return json({ error: 'wechat_id_exists', member_code: existing.member_code }, 409);
        const seenPhones = new Set(), seenUids = new Set();
        for (const [index, account] of accountsInput.entries()) {
          const formatError = accountFormatError(account.phone, account.uid);
          if (formatError) return json({ error: formatError, account_index: index }, 400);
          if (accountNicknameError(account.nickname)) return json({ error: 'account_nickname_too_long', account_index: index }, 400);
          if (account.meituan_level && account.meituan_level.length > MAX_MEITUAN_LEVEL_CHARS) return json({ error: 'meituan_level_too_long', account_index: index }, 400);
          if (meituanNicknameError(account.meituan_nickname)) return json({ error: 'meituan_nickname_too_long', account_index: index }, 400);
          if (screenshotTooLarge(account.screenshot_url)) return json({ error: 'screenshot_too_large', account_index: index }, 400);
          if (duplicateFullPhone(seenPhones, account.phone)) return json({ error: 'phone_exists', account_index: index }, 409);
          if (seenUids.has(account.uid)) return json({ error: 'uid_exists', account_index: index }, 409);
          seenUids.add(account.uid);
          const conflict = await findAccountConflict(env, account);
          if (conflict) return json({ error: conflict, account_index: index }, 409);
        }
        const refCode = normalizeMemberCode(input.ref_member_code || input.ref);
        const inviter = refCode ? await env.DB.prepare("SELECT id, member_code FROM members WHERE member_code = ? AND status = 'active'").bind(refCode).first() : null;
        if ((input.ref_member_code || input.ref) && !inviter) return json({ error: 'invalid_referrer' }, 400);
        const recoveryCode = code(), temporaryCode = 'pending-' + crypto.randomUUID();
        const statements = [
          env.DB.prepare('INSERT INTO members (member_code, recovery_code, wechat_id, contact_phone, wechat_nickname, activity_area, invited_by_member_id, created_by_admin_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(temporaryCode, recoveryCode, wechatId, contact.contact_phone, nickname, activityArea, inviter?.id || null, currentAdmin.id),
          env.DB.prepare("UPDATE members SET member_code = printf('%03d', id) WHERE member_code = ?").bind(temporaryCode),
          ...accountsInput.map(account => env.DB.prepare("INSERT INTO platform_accounts (member_id, nickname, phone, phone_tail, uid, vip_level, meituan_level, meituan_nickname, screenshot_url, review_status) SELECT id, ?, ?, ?, ?, ?, ?, ?, ?, 'pending' FROM members WHERE wechat_id = ?").bind(account.nickname, account.phone, phoneTailOf(account.phone), account.uid, account.vip_level, account.meituan_level, account.meituan_nickname, account.screenshot_url, wechatId))
        ];
        let results;
        try { results = await env.DB.batch(statements); } catch (error) {
          const violation = accountUniqueViolation(error);
          if (violation) return json({ error: violation }, 409);
          throw error;
        }
        const memberId = results[0].meta.last_row_id;
        return json({ member_id: memberId, member_code: String(memberId).padStart(3, '0'), recovery_code: recoveryCode, referral_bound: Boolean(inviter), inviter_member_code: inviter?.member_code || null }, 201);
      }

      const memberMatch = path.match(/^\/api\/admin\/members\/(\d+)$/);
      if (request.method === 'GET' && memberMatch) {
        const memberId = Number(memberMatch[1]);
        await ensureMemberReferralSchema(env);
        const member = await env.DB.prepare(`SELECT m.id, m.member_code, m.recovery_code, m.wechat_id, m.contact_phone, m.wechat_nickname, m.activity_area, m.settlement_qr_url, m.status, m.created_at, m.created_by_admin_id,
          ca.username AS created_by_username, ca.display_name AS created_by_display_name
          FROM members m LEFT JOIN admins ca ON ca.id = m.created_by_admin_id WHERE m.id = ?`).bind(memberId).first();
        if (!member) return json({ error: 'member_not_found' }, 404);
        if (!currentAdmin.isSuper) {
          if (!await operatorCanSeeMember(env, member.id, currentAdmin.id)) return json({ error: 'member_not_found' }, 404);
        }
        await ensureExecutionOrders(env);
        // 超管额外拿到每个账号关联的报名数、执行单数，删除前用来提示影响范围
        const accounts = await attachAccountChecks(env, await loadMemberAccounts(env, member.id, { admin: true, withCounts: currentAdmin.isSuper }));
        if (currentAdmin.isSuper) {
          const history = await env.DB.prepare(`SELECT r.created_at, r.group_id, t.task_code, t.title,
            t.owner_admin_id, oa.username AS owner_username, oa.display_name AS owner_display_name
            FROM task_registrations r JOIN tasks t ON t.id = r.task_id
            LEFT JOIN admins oa ON oa.id = t.owner_admin_id
            WHERE r.member_id = ? ORDER BY r.created_at DESC`).bind(member.id).all();
          const executions = await env.DB.prepare(`${EXECUTION_SELECT} WHERE e.member_id = ? ORDER BY e.id DESC`).bind(member.id).all();
          const identity = await identityForMember(env, currentAdmin, member.id);
          return json({ member, accounts, history: history.results, executions: await attachSteps(env, executions.results), identity });
        }
        const history = await env.DB.prepare(`SELECT r.created_at, r.group_id, t.task_code, t.title
          FROM task_registrations r JOIN tasks t ON t.id = r.task_id
          WHERE r.member_id = ? AND (t.owner_admin_id = ? OR t.assignee_admin_id = ?) ORDER BY r.created_at DESC`).bind(member.id, currentAdmin.id, currentAdmin.id).all();
        const executions = await env.DB.prepare(`${EXECUTION_SELECT} WHERE e.member_id = ? AND (t.owner_admin_id = ? OR t.assignee_admin_id = ?) ORDER BY e.id DESC`).bind(member.id, currentAdmin.id, currentAdmin.id).all();
        const identity = await identityForMember(env, currentAdmin, member.id);
        return json({ member, accounts, history: history.results, executions: await attachSteps(env, executions.results), identity });
      }

      // 超管维护达人与账号：修改、审核、删除。执行单按 platform_account_id 关联账号，账号信息修改后执行单自动展示最新内容
      const adminMemberWrite = path.match(/^\/api\/admin\/members\/(\d+)(?:\/accounts(?:\/(\d+)(\/review)?)?)?$/);
      if (adminMemberWrite && ['PUT', 'POST', 'DELETE'].includes(request.method)) {
        if (!currentAdmin.isSuper) return json({ error: 'super_admin_required' }, 403);
        const memberId = Number(adminMemberWrite[1]);
        const accountId = adminMemberWrite[2] ? Number(adminMemberWrite[2]) : null;
        const isReview = Boolean(adminMemberWrite[3]);
        await ensureMemberReferralSchema(env);
        await ensurePlatformAccountColumns(env);
        await ensureExecutionOrders(env);
        const member = await env.DB.prepare('SELECT id, member_code, recovery_code, wechat_id, contact_phone, wechat_nickname, activity_area, status, created_at FROM members WHERE id = ?').bind(memberId).first();
        if (!member) return json({ error: 'member_not_found' }, 404);
        const input = await body(request);

        if (accountId === null && request.method === 'PUT') {
          if (input.settlement_qr_url !== undefined) {
            const qr = input.settlement_qr_url === null ? null : optionalText(input.settlement_qr_url);
            if (qr && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(qr)) return json({ error: 'invalid_settlement_qr' }, 400);
            if (qr && qr.length > 500000) return json({ error: 'settlement_qr_too_large' }, 400);
            await env.DB.prepare('UPDATE members SET settlement_qr_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(qr, memberId).run();
            return json({ member: { ...member, settlement_qr_url: qr } });
          }
          const suppliedWechatId = text(input.wechat_id);
          const suppliedPhone = optionalMemberPhone(input.contact_phone);
          const contact = suppliedWechatId ? normalizeMemberContact(suppliedWechatId) : (suppliedPhone ? { contact_phone: suppliedPhone, wechat_id: suppliedPhone } : normalizeMemberContact(member.wechat_id));
          const wechatId = text(suppliedWechatId || contact.wechat_id);
          const contactPhone = input.contact_phone === undefined ? (contact.contact_phone || member.contact_phone) : optionalMemberPhone(input.contact_phone);
          const nickname = input.wechat_nickname === undefined ? member.wechat_nickname : optionalText(input.wechat_nickname);
          const activityArea = input.activity_area === undefined ? member.activity_area : optionalText(input.activity_area);
          if (contact.error || !wechatId) return json({ error: 'wechat_id_required' }, 400);
          if (wechatId.length > 100) return json({ error: 'wechat_id_too_long' }, 400);
          if (nickname && nickname.length > 60) return json({ error: 'wechat_nickname_too_long' }, 400);
          if (activityAreaError(activityArea)) return json({ error: 'activity_area_too_long' }, 400);
          const duplicate = await env.DB.prepare('SELECT id FROM members WHERE (wechat_id = ? OR (? IS NOT NULL AND contact_phone = ?)) AND id <> ?').bind(wechatId, contactPhone, contactPhone, memberId).first();
          if (duplicate) return json({ error: 'wechat_id_exists' }, 409);
          try {
            await env.DB.prepare('UPDATE members SET wechat_id = ?, contact_phone = ?, wechat_nickname = ?, activity_area = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(wechatId, contactPhone, nickname, activityArea, memberId).run();
          } catch (error) {
            if (String(error).includes('wechat_id') || String(error).includes('contact_phone')) return json({ error: 'wechat_id_exists' }, 409);
            throw error;
          }
          return json({ member: { ...member, wechat_id: wechatId, contact_phone: contactPhone, wechat_nickname: nickname, activity_area: activityArea } });
        }

        if (accountId === null && request.method === 'POST') {
          const phone = text(input.phone), uid = text(input.uid);
          const formatError = accountFormatError(phone, uid);
          if (formatError) return json({ error: formatError }, 400);
          const vipLevel = optionalText(input.vip_level), meituanLevel = optionalText(input.meituan_level), meituanNickname = optionalText(input.meituan_nickname), screenshotUrl = optionalText(input.screenshot_url), nickname = optionalText(input.nickname);
          if (nickname && nickname.length > 60) return json({ error: 'account_nickname_too_long' }, 400);
          if (meituanNicknameError(meituanNickname)) return json({ error: 'meituan_nickname_too_long' }, 400);
          if (meituanLevel && meituanLevel.length > MAX_MEITUAN_LEVEL_CHARS) return json({ error: 'meituan_level_too_long' }, 400);
          if (screenshotTooLarge(screenshotUrl)) return json({ error: 'screenshot_too_large' }, 400);
          const conflict = await findAccountConflict(env, { phone, uid });
          if (conflict) return json({ error: conflict }, 409);
          try {
            const result = await env.DB.prepare("INSERT INTO platform_accounts (member_id, nickname, phone, phone_tail, uid, vip_level, meituan_level, meituan_nickname, screenshot_url, review_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved')").bind(memberId, nickname, phone, phoneTailOf(phone), uid, vipLevel, meituanLevel, meituanNickname, screenshotUrl).run();
            const account = await env.DB.prepare(`SELECT ${ADMIN_ACCOUNT_COLUMNS} FROM platform_accounts WHERE id = ?`).bind(result.meta.last_row_id).first();
            return json({ account: accountView(account, { admin: true }) }, 201);
          } catch (error) {
            const violation = accountUniqueViolation(error);
            if (violation) return json({ error: violation }, 409);
            throw error;
          }
        }

        if (accountId === null && request.method === 'DELETE') {
          // 二次确认：必须输入该达人的专属编号（2 与 002 等价），避免误删
          const confirmCode = normalizeMemberCode(input.confirm);
          if (!confirmCode || confirmCode !== normalizeMemberCode(member.member_code)) return json({ error: 'delete_confirmation_mismatch' }, 400);
          const impact = await env.DB.prepare(`SELECT
            (SELECT COUNT(*) FROM platform_accounts WHERE member_id = ?1) AS accounts,
            (SELECT COUNT(*) FROM task_registrations WHERE member_id = ?1) AS registrations,
            (SELECT COUNT(*) FROM execution_orders WHERE member_id = ?1) AS execution_orders`).bind(memberId).first();
          // 同一个 batch（事务）内按外键依赖顺序清理，任何一步失败都不会留下半删状态
          await env.DB.batch([
            ...await agentCleanupStatements(env, 'SELECT id FROM platform_accounts WHERE member_id = ?', memberId),
            ...(await identityRemovalStatements(env, memberId)),
            env.DB.prepare('DELETE FROM execution_steps WHERE order_id IN (SELECT id FROM execution_orders WHERE member_id = ?)').bind(memberId),
            env.DB.prepare('DELETE FROM execution_orders WHERE member_id = ?').bind(memberId),
            env.DB.prepare('DELETE FROM registration_accounts WHERE registration_id IN (SELECT id FROM task_registrations WHERE member_id = ?)').bind(memberId),
            env.DB.prepare('DELETE FROM task_registrations WHERE member_id = ?').bind(memberId),
            env.DB.prepare('DELETE FROM member_sessions WHERE member_id = ?').bind(memberId),
            env.DB.prepare('DELETE FROM platform_accounts WHERE member_id = ?').bind(memberId),
            env.DB.prepare('DELETE FROM members WHERE id = ?').bind(memberId)
          ]);
          return json({ deleted: { member_id: memberId, ...impact } });
        }

        if (accountId !== null && isReview && request.method === 'POST') {
          if (input.action !== 'approve') return json({ error: 'invalid_action' }, 400);
          const result = await env.DB.prepare(
            "UPDATE platform_accounts SET review_status = 'approved', review_snapshot = NULL, reviewed_at = CURRENT_TIMESTAMP WHERE id = ? AND member_id = ?"
          ).bind(accountId, memberId).run();
          if (!result.meta.changes) return json({ error: 'platform_account_not_found' }, 404);
          const updated = await env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM platform_accounts WHERE id = ?`).bind(accountId).first();
          return json({ account: accountView(updated, { admin: true }) });
        }

        if (accountId !== null && !isReview && request.method === 'PUT') {
          return updatePlatformAccount(env, memberId, accountId, input, true);
        }

        if (accountId !== null && !isReview && request.method === 'DELETE') {
          const account = await env.DB.prepare('SELECT id, uid FROM platform_accounts WHERE id = ? AND member_id = ?').bind(accountId, memberId).first();
          if (!account) return json({ error: 'platform_account_not_found' }, 404);
          // 二次确认：必须输入该账号的 UID
          if (text(input.confirm) !== account.uid) return json({ error: 'delete_confirmation_mismatch' }, 400);
          // 这个账号被删掉后，不再包含任何账号的报名也一并清理，避免留下没有账号的空报名
          const { results: orphaned } = await env.DB.prepare(`SELECT ra.registration_id FROM registration_accounts ra
            WHERE ra.platform_account_id = ?1 AND NOT EXISTS (
              SELECT 1 FROM registration_accounts o WHERE o.registration_id = ra.registration_id AND o.platform_account_id <> ?1)`).bind(accountId).all();
          const impact = await env.DB.prepare(`SELECT
            (SELECT COUNT(*) FROM registration_accounts WHERE platform_account_id = ?1) AS registrations,
            (SELECT COUNT(*) FROM execution_orders WHERE platform_account_id = ?1) AS execution_orders`).bind(accountId).first();
          const statements = [
            ...await agentCleanupStatements(env, 'SELECT ?', accountId),
            env.DB.prepare('DELETE FROM execution_steps WHERE order_id IN (SELECT id FROM execution_orders WHERE platform_account_id = ?)').bind(accountId),
            env.DB.prepare('DELETE FROM execution_orders WHERE platform_account_id = ?').bind(accountId),
            env.DB.prepare('DELETE FROM registration_accounts WHERE platform_account_id = ?').bind(accountId)
          ];
          for (const { registration_id: registrationId } of orphaned) {
            statements.push(env.DB.prepare('UPDATE execution_orders SET registration_id = NULL WHERE registration_id = ?').bind(registrationId));
            statements.push(env.DB.prepare('DELETE FROM task_registrations WHERE id = ?').bind(registrationId));
          }
          statements.push(env.DB.prepare('DELETE FROM platform_accounts WHERE id = ? AND member_id = ?').bind(accountId, memberId));
          await env.DB.batch(statements);
          return json({ deleted: { account_id: accountId, ...impact, empty_registrations: orphaned.length } });
        }
      }

      if (request.method === 'GET' && path === '/api/admin/groups') {
        if (currentAdmin.isSuper) {
          const { results } = await env.DB.prepare(`SELECT g.id, g.name, g.owner_wechat_id, g.status, g.created_at,
            g.owner_admin_id, a.username AS owner_username, a.display_name AS owner_display_name
            FROM groups g LEFT JOIN admins a ON a.id = g.owner_admin_id
            ORDER BY g.id DESC`).all();
          return json({ groups: results });
        }
        const { results } = await env.DB.prepare(
          'SELECT id, name, owner_wechat_id, status, created_at, owner_admin_id FROM groups WHERE owner_admin_id = ? ORDER BY id DESC'
        ).bind(currentAdmin.id).all();
        return json({ groups: results });
      }

      if (request.method === 'POST' && path === '/api/admin/groups') {
        const input = await body(request);
        if (!input.name) return json({ error: 'group_name_required' }, 400);
        const result = await env.DB.prepare(
          'INSERT INTO groups (name, owner_wechat_id, owner_admin_id) VALUES (?, ?, ?)'
        ).bind(input.name.trim(), input.owner_wechat_id?.trim() || null, currentAdmin.id).run();
        return json({ group_id: result.meta.last_row_id }, 201);
      }

      const taskMatch = path.match(/^\/api\/tasks\/([^/]+)$/);
      if (request.method === 'GET' && taskMatch) {
        await ensureTaskTemplates(env);
        const task = await env.DB.prepare(`SELECT t.task_code, t.title, t.content, t.status, t.created_at, t.updated_at,
          t.task_type, t.requirement_ids, t.extra_requirements, t.visit_address, t.visit_time, t.free_text, t.task_steps, t.brief_body, t.voucher_default,
          t.shop_id, t.package_id, s.name AS shop_name, s.address AS shop_address, p.name AS package_name, p.price AS package_price
          FROM tasks t LEFT JOIN shops s ON s.id = t.shop_id LEFT JOIN shop_packages p ON p.id = t.package_id
          WHERE t.task_code = ?`).bind(taskMatch[1]).first();
        if (!task) return json({ error: 'task_not_found' }, 404);
        const rendered = await renderTaskBrief(env, task);
        const steps = (rendered.steps || []).map(step => ({ phase: step.phase, phase_label: step.phase_label, title: step.title, body: step.body, images: step.images, image_url: step.image_url }));
        return json({ task: {
          task_code: task.task_code,
          title: task.title,
          content: renderTaskBody(task, await getTaskOptions(env)),
          guide: rendered.guide || [],
          steps,
          status: task.status,
          created_at: task.created_at,
          updated_at: task.updated_at
        } });
      }

      if (request.method === 'POST' && path === '/api/members/register') {
        await ensureMemberReferralSchema(env);
        await ensurePlatformAccountColumns(env);
        const input = await body(request);
        const contact = readMemberContact(input);
        const wechatId = contact.wechat_id;
        const nickname = optionalText(input.wechat_nickname ?? input.nickname);
        const activityArea = optionalText(input.activity_area);
        const contactError = memberContactError(contact);
        if (contactError) return json({ error: contactError }, 400);
        if (contact.error || !Array.isArray(input.platform_accounts) || !input.platform_accounts.length) {
          return json({ error: 'wechat_id_and_platform_accounts_required' }, 400);
        }
        if (nickname && nickname.length > 60) return json({ error: 'wechat_nickname_too_long' }, 400);
        if (activityAreaError(activityArea)) return json({ error: 'activity_area_too_long' }, 400);
        const accountsInput = input.platform_accounts.map(account => ({
          nickname: optionalText(account?.nickname),
          phone: text(account?.phone),
          uid: text(account?.uid),
          vip_level: optionalText(account?.vip_level),
          meituan_level: optionalText(account?.meituan_level),
          meituan_nickname: optionalText(account?.meituan_nickname),
          screenshot_url: optionalText(account?.screenshot_url)
        }));
        if (accountsInput.some(account => !account.phone || !account.uid)) return json({ error: 'platform_phone_and_uid_required' }, 400);
        const nicknameIndex = accountsInput.findIndex(account => accountNicknameError(account.nickname));
        if (nicknameIndex >= 0) return json({ error: 'account_nickname_too_long', account_index: nicknameIndex }, 400);
        const meituanNicknameIndex = accountsInput.findIndex(account => meituanNicknameError(account.meituan_nickname));
        if (meituanNicknameIndex >= 0) return json({ error: 'meituan_nickname_too_long', account_index: meituanNicknameIndex }, 400);
        if (accountsInput.some(account => account.meituan_level && account.meituan_level.length > MAX_MEITUAN_LEVEL_CHARS)) return json({ error: 'meituan_level_too_long' }, 400);
        if (accountsInput.some(account => screenshotTooLarge(account.screenshot_url))) return json({ error: 'screenshot_too_large' }, 400);
        for (const [index, account] of accountsInput.entries()) {
          const formatError = accountFormatError(account.phone, account.uid);
          if (formatError) return json({ error: formatError, account_index: index }, 400);
        }
        const existingMember = await env.DB.prepare('SELECT id, member_code FROM members WHERE wechat_id = ? OR contact_phone = ?').bind(wechatId, contact.contact_phone).first();
        if (existingMember) return json({ error: 'wechat_id_exists', member_code: existingMember.member_code }, 409);
        const refCode = normalizeMemberCode(input.ref_member_code || input.ref);
        let inviter = null;
        if (refCode) inviter = await env.DB.prepare("SELECT id, member_code FROM members WHERE member_code = ? AND status = 'active'").bind(refCode).first();
        if ((input.ref_member_code || input.ref) && !inviter) return json({ error: 'invalid_referrer' }, 400);
        // 同一次提交内、以及和已登记账号之间，完整手机号和 UID 都不能重复；后 4 位不查重
        const seenPhones = new Set(), seenUids = new Set();
        for (const [index, account] of accountsInput.entries()) {
          if (duplicateFullPhone(seenPhones, account.phone)) return json({ error: 'phone_exists', account_index: index }, 409);
          if (seenUids.has(account.uid)) return json({ error: 'uid_exists', account_index: index }, 409);
          seenUids.add(account.uid);
          const conflict = await findAccountConflict(env, account);
          if (conflict) return json({ error: conflict, account_index: index }, 409);
        }
        const recoveryCode = code();
        const temporaryCode = `pending-${crypto.randomUUID()}`;
        const memberToken = crypto.randomUUID();
        // 成员、账号、会话在同一个 batch（事务）里写入，任何一步失败都不会留下半成品身份
        const statements = [
          env.DB.prepare('INSERT INTO members (member_code, recovery_code, wechat_id, contact_phone, wechat_nickname, activity_area, invited_by_member_id) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(temporaryCode, recoveryCode, wechatId, contact.contact_phone, nickname, activityArea, inviter?.id || null),
          env.DB.prepare("UPDATE members SET member_code = printf('%03d', id) WHERE member_code = ?").bind(temporaryCode),
          ...accountsInput.map(account => env.DB.prepare(
            "INSERT INTO platform_accounts (member_id, nickname, phone, phone_tail, uid, vip_level, meituan_level, meituan_nickname, screenshot_url, review_status) SELECT id, ?, ?, ?, ?, ?, ?, ?, ?, 'pending' FROM members WHERE wechat_id = ?"
          ).bind(account.nickname, account.phone, phoneTailOf(account.phone), account.uid, account.vip_level, account.meituan_level, account.meituan_nickname, account.screenshot_url, wechatId)),
          env.DB.prepare("INSERT INTO member_sessions (token, member_id, expires_at) SELECT ?, id, datetime('now', '+90 days') FROM members WHERE wechat_id = ?").bind(memberToken, wechatId)
        ];
        let results;
        try {
          results = await env.DB.batch(statements);
        } catch (error) {
          if (String(error).includes('wechat_id')) return json({ error: 'wechat_id_exists' }, 409);
          const violation = accountUniqueViolation(error);
          if (violation) return json({ error: violation }, 409);
          throw error;
        }
        const memberId = results[0].meta.last_row_id;
        const platformAccounts = accountsInput.map((account, index) => ({ id: results[index + 2].meta.last_row_id, platform: 'dianping', ...account, phone_tail: phoneTailOf(account.phone), status: 'pending', review_status: 'pending' }));
        autoCheckAccounts(env, ctx, platformAccounts.map(account => account.id));
        return json({ member_id: memberId, member_code: String(memberId).padStart(3, '0'), recovery_code: recoveryCode, member_token: memberToken, platform_accounts: platformAccounts, referral_bound: Boolean(inviter), inviter_member_code: inviter?.member_code || null });
      }

      if (request.method === 'POST' && path === '/api/members/recover') {
        const input = await body(request);
        const memberCode = normalizeMemberCode(input.member_code);
        const member = memberCode ? await env.DB.prepare(
          'SELECT id, member_code, wechat_id, contact_phone, wechat_nickname FROM members WHERE member_code = ? AND recovery_code = ? AND status = ?'
        ).bind(memberCode, text(input.recovery_code).toUpperCase(), 'active').first() : null;
        if (!member) return json({ error: 'invalid_recovery_credentials' }, 401);
        const accounts = await loadMemberAccounts(env, member.id);
        return json({ member, member_token: await createMemberSession(env, member.id), accounts });
      }

      const memberAccountsMatch = path.match(/^\/api\/members\/(\d+)\/accounts$/);
      if (memberAccountsMatch && (request.method === 'POST' || request.method === 'GET')) {
        const memberId = Number(memberAccountsMatch[1]);
        const denied = await requireMember(request, env, memberId);
        if (denied) return denied;
        if (request.method === 'GET') {
          return json({ accounts: await loadMemberAccounts(env, memberId) });
        }
        const input = await body(request);
        await ensurePlatformAccountColumns(env);
        const phone = text(input.phone), uid = text(input.uid), vipLevel = optionalText(input.vip_level), meituanLevel = optionalText(input.meituan_level), meituanNickname = optionalText(input.meituan_nickname), screenshotUrl = optionalText(input.screenshot_url), nickname = optionalText(input.nickname);
        if (!phone || !uid) return json({ error: 'platform_phone_and_uid_required' }, 400);
        if (accountNicknameError(nickname)) return json({ error: 'account_nickname_too_long' }, 400);
        if (meituanNicknameError(meituanNickname)) return json({ error: 'meituan_nickname_too_long' }, 400);
        const formatError = accountFormatError(phone, uid);
        if (formatError) return json({ error: formatError }, 400);
        if (meituanLevel && meituanLevel.length > MAX_MEITUAN_LEVEL_CHARS) return json({ error: 'meituan_level_too_long' }, 400);
        if (screenshotTooLarge(screenshotUrl)) return json({ error: 'screenshot_too_large' }, 400);
        const conflict = await findAccountConflict(env, { phone, uid });
        if (conflict) return json({ error: conflict }, 409);
        let result;
        try {
          result = await env.DB.prepare("INSERT INTO platform_accounts (member_id, nickname, phone, phone_tail, uid, vip_level, meituan_level, meituan_nickname, screenshot_url, review_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')").bind(memberId, nickname, phone, phoneTailOf(phone), uid, vipLevel, meituanLevel, meituanNickname, screenshotUrl).run();
        } catch (error) {
          const violation = accountUniqueViolation(error);
          if (violation) return json({ error: violation }, 409);
          throw error;
        }
        autoCheckAccounts(env, ctx, [result.meta.last_row_id]);
        return json({ account: { id: result.meta.last_row_id, platform: 'dianping', nickname, phone, phone_tail: phoneTailOf(phone), uid, vip_level: vipLevel, meituan_level: meituanLevel, meituan_nickname: meituanNickname, screenshot_url: screenshotUrl, status: 'pending', review_status: 'pending' } }, 201);
      }
      const memberAccountMatch = path.match(/^\/api\/members\/(\d+)\/accounts\/(\d+)$/);
      if (request.method === 'PUT' && memberAccountMatch) {
        const memberId = Number(memberAccountMatch[1]);
        const accountId = Number(memberAccountMatch[2]);
        const denied = await requireMember(request, env, memberId);
        if (denied) return denied;
        await ensurePlatformAccountColumns(env);
        const before = await env.DB.prepare('SELECT uid FROM platform_accounts WHERE id = ? AND member_id = ?').bind(accountId, memberId).first();
        const response = await updatePlatformAccount(env, memberId, accountId, await body(request), false);
        if (response.ok && before) {
          const after = await env.DB.prepare('SELECT uid FROM platform_accounts WHERE id = ?').bind(accountId).first();
          if (after && after.uid !== before.uid) autoCheckAccounts(env, ctx, [accountId]);
        }
        return response;
      }

      const registrationMatch = path.match(/^\/api\/tasks\/([^/]+)\/registrations$/);
      const progressMatch = path.match(/^\/api\/tasks\/([^/]+)\/progress$/);
      if (request.method === 'GET' && progressMatch) {
        const member = await memberFromRequest(request, env);
        if (!member) return json({ error: 'member_auth_required' }, 401);
        await ensureTaskTemplates(env);
        const task = await env.DB.prepare(`SELECT t.id, t.title, t.task_type, t.voucher_default, t.visit_address, t.visit_time, t.task_steps, t.brief_body, t.shop_id, t.package_id,
          s.name AS shop_name, s.address AS shop_address, p.name AS package_name, p.price AS package_price
          FROM tasks t LEFT JOIN shops s ON s.id = t.shop_id LEFT JOIN shop_packages p ON p.id = t.package_id WHERE t.task_code = ?`).bind(progressMatch[1]).first();
        if (!task) return json({ error: 'task_not_found' }, 404);
        await ensureExecutionOrders(env);
        await ensureRegistrationDecisions(env);
        const { results: accounts } = await env.DB.prepare(`SELECT pa.id AS platform_account_id, pa.uid, ra.rejected_at
          FROM task_registrations r
          JOIN registration_accounts ra ON ra.registration_id = r.id
          JOIN platform_accounts pa ON pa.id = ra.platform_account_id
          WHERE r.task_id = ? AND r.member_id = ?`).bind(task.id, member.id).all();
        const { results: orders } = await env.DB.prepare(`SELECT e.platform_account_id, e.status AS execution_status, e.current_step, pa.uid
          FROM execution_orders e JOIN platform_accounts pa ON pa.id = e.platform_account_id
          WHERE e.task_id = ? AND e.member_id = ? AND e.status <> 'cancelled'`).bind(task.id, member.id).all();
        const byAccount = new Map(accounts.map(row => [row.platform_account_id, { ...row }]));
        for (const order of orders) {
          const row = byAccount.get(order.platform_account_id) || { platform_account_id: order.platform_account_id, uid: order.uid, rejected_at: null };
          row.uid = row.uid || order.uid;
          if (row.execution_status !== 'completed') {
            row.execution_status = order.execution_status;
            row.current_step = order.current_step;
          }
          byAccount.set(order.platform_account_id, row);
        }
        const rendered = await renderTaskBrief(env, task);
        const view = [...byAccount.values()].map(row => ({ platform_account_id: row.platform_account_id, uid: row.uid || null, ...progressAccount(row) }));
        const chosen = view.filter(row => row.status === 'selected' || row.status === 'completed');
        const codeText = displayMemberCode(member.member_code);
        const nick = member.wechat_nickname ? `${member.wechat_nickname} ${codeText}` : codeText;
        const copy_text = chosen.length ? [`已入选「${task.title}」`, `专属编号：${codeText}`, `请把群昵称改成：${nick}`, ...chosen.map(row => `UID ${row.uid || '-'} · ${row.step_label}`)].join('\n') : null;
        return json({ registered: view.length > 0, accounts: view, copy_text, guide: rendered.guide || [] });
      }
      const adminRegistrationMatch = path.match(/^\/api\/admin\/tasks\/([^/]+)\/registrations$/);
      if (request.method === 'POST' && adminRegistrationMatch) {
        const input = await body(request);
        const memberId = Number(input.member_id);
        const accountIds = Array.isArray(input.platform_account_ids) ? [...new Set(input.platform_account_ids.map(Number))] : [];
        if (!Number.isInteger(memberId)) return json({ error: 'member_id_required' }, 400);
        if (!accountIds.length || accountIds.some(id => !Number.isInteger(id))) return json({ error: 'platform_account_ids_required' }, 400);
        const task = await env.DB.prepare('SELECT id, status, owner_admin_id, assignee_admin_id FROM tasks WHERE task_code = ?').bind(adminRegistrationMatch[1]).first();
        if (!task) return json({ error: 'task_not_found' }, 404);
        if (!currentAdmin.isSuper && Number(task.owner_admin_id) !== Number(currentAdmin.id) && Number(task.assignee_admin_id) !== Number(currentAdmin.id)) return json({ error: 'admin_forbidden' }, 403);
        if (task.status !== 'active') return json({ error: 'task_closed' }, 409);
        if (!await canUseMemberOnTask(env, currentAdmin, task, memberId)) return json({ error: 'member_not_found' }, 404);
        const accounts = await env.DB.prepare(`SELECT id FROM platform_accounts WHERE member_id = ? AND id IN (${accountIds.map(() => '?').join(',')})`).bind(memberId, ...accountIds).all();
        if (accounts.results.length !== accountIds.length) return json({ error: 'invalid_platform_accounts' }, 400);
        const groupId = input.group_id || null;
        const existing = await env.DB.prepare(
          'SELECT id FROM task_registrations WHERE task_id = ? AND member_id = ? AND ((group_id IS NULL AND ? IS NULL) OR group_id = ?)'
        ).bind(task.id, memberId, groupId, groupId).first();
        if (existing) {
          const linked = await env.DB.prepare(
            `SELECT platform_account_id FROM registration_accounts WHERE registration_id = ? AND platform_account_id IN (${accountIds.map(() => '?').join(',')})`
          ).bind(existing.id, ...accountIds).all();
          const linkedIds = new Set((linked.results || []).map(row => Number(row.platform_account_id)));
          const missingIds = accountIds.filter(accountId => !linkedIds.has(accountId));
          if (missingIds.length) {
            await env.DB.batch(missingIds.map(accountId => env.DB.prepare(
              'INSERT INTO registration_accounts (registration_id, platform_account_id) VALUES (?, ?)'
            ).bind(existing.id, accountId)));
          }
          return json({ registration_id: existing.id, success: true, added_account_ids: missingIds, already_present_account_ids: accountIds.filter(accountId => linkedIds.has(accountId)), same_person: await samePersonOnTask(env, currentAdmin, task.id, memberId) });
        }
        try {
          const result = await env.DB.prepare('INSERT INTO task_registrations (task_id, group_id, member_id) VALUES (?, ?, ?)').bind(task.id, groupId, memberId).run();
          await env.DB.batch(accountIds.map(accountId => env.DB.prepare('INSERT INTO registration_accounts (registration_id, platform_account_id) VALUES (?, ?)').bind(result.meta.last_row_id, accountId)));
          return json({ registration_id: result.meta.last_row_id, success: true, same_person: await samePersonOnTask(env, currentAdmin, task.id, memberId) }, 201);
        } catch (error) {
          if (String(error).includes('UNIQUE')) return json({ error: 'already_registered' }, 409);
          throw error;
        }
      }
      const adminAssignmentMatch = path.match(/^\/api\/admin\/tasks\/([^/]+)\/assignments$/);
      if (request.method === 'POST' && adminAssignmentMatch) {
        const input = await body(request);
        const memberId = Number(input.member_id);
        const accountIds = Array.isArray(input.platform_account_ids) ? [...new Set(input.platform_account_ids.map(Number))] : [];
        if (!Number.isInteger(memberId)) return json({ error: 'member_id_required' }, 400);
        if (!accountIds.length || accountIds.some(id => !Number.isInteger(id))) return json({ error: 'platform_account_ids_required' }, 400);
        await ensureTaskHeadcount(env);
        const reviewDate = readPlanDate(input.review_date);
        const visitDate = readPlanDate(input.visit_date);
        if (reviewDate === null || visitDate === null) return json({ error: 'invalid_date' }, 400);
        const task = await env.DB.prepare(`SELECT t.id, t.status, t.owner_admin_id, t.assignee_admin_id, t.voucher_default, ${EXECUTION_TASK_TYPE_SQL} AS task_type FROM tasks t WHERE t.task_code = ?`).bind(adminAssignmentMatch[1]).first();
        if (!task) return json({ error: 'task_not_found' }, 404);
        if (task.task_type === 'offline' && !visitDate) return json({ error: 'visit_date_required' }, 400);
        if (!currentAdmin.isSuper && Number(task.owner_admin_id) !== Number(currentAdmin.id) && Number(task.assignee_admin_id) !== Number(currentAdmin.id)) return json({ error: 'admin_forbidden' }, 403);
        if (task.status !== 'active') return json({ error: 'task_closed' }, 409);
        if (!await canUseMemberOnTask(env, currentAdmin, task, memberId)) return json({ error: 'member_not_found' }, 404);
        const accounts = await env.DB.prepare(`SELECT id FROM platform_accounts WHERE member_id = ? AND id IN (${accountIds.map(() => '?').join(',')})`).bind(memberId, ...accountIds).all();
        if (accounts.results.length !== accountIds.length) return json({ error: 'invalid_platform_accounts' }, 400);
        await ensureExecutionOrders(env);
        const results = await env.DB.batch(accountIds.map(accountId => env.DB.prepare(
          `INSERT OR IGNORE INTO execution_orders (task_id, member_id, platform_account_id, registration_id, voucher_required, current_step)
           VALUES (?, ?, ?, NULL, ?, 'dispatch')`
        ).bind(task.id, memberId, accountId, task.voucher_default ? 1 : 0)));
        const created = results.reduce((sum, result) => sum + (result.meta?.changes || 0), 0);
        const freshAccounts = accountIds.filter((_, index) => (results[index].meta?.changes || 0) > 0);
        const placed = await scheduleCreatedOrders(env, currentAdmin.id, freshAccounts.map(accountId => ({
          task_id: task.id, accountId, review_date: task.task_type === 'offline' ? '' : reviewDate, visit_date: task.task_type === 'offline' ? visitDate : ''
        })));
        if (created) await placeMemberIntents(env, task.id, memberId);
        return json({ created, skipped: accountIds.length - created, placed_later: placed.placed_later, schedule: placed.schedule, same_person: await samePersonOnTask(env, currentAdmin, task.id, memberId) }, 201);
      }
      if (request.method === 'POST' && registrationMatch) {
        const input = await body(request);
        if (!input.member_id) return json({ error: 'member_id_required' }, 400);
        const denied = await requireMember(request, env, input.member_id);
        if (denied) return denied;
        const accountIds = Array.isArray(input.platform_account_ids) ? [...new Set(input.platform_account_ids.map(Number))] : [];
        if (!accountIds.length || accountIds.some(id => !Number.isInteger(id))) return json({ error: 'platform_account_ids_required' }, 400);
        const task = await env.DB.prepare('SELECT id, status FROM tasks WHERE task_code = ?').bind(registrationMatch[1]).first();
        if (!task) return json({ error: 'task_not_found' }, 404);
        if (task.status !== 'active') return json({ error: 'task_closed' }, 409);
        const placeholders = accountIds.map(() => '?').join(',');
        const accounts = await env.DB.prepare(`SELECT id FROM platform_accounts WHERE member_id = ? AND id IN (${placeholders})`).bind(input.member_id, ...accountIds).all();
        if (accounts.results.length !== accountIds.length) return json({ error: 'invalid_platform_accounts' }, 400);
        const groupId = input.group_id || null;
        const existing = await env.DB.prepare(
          'SELECT id FROM task_registrations WHERE task_id = ? AND member_id = ? AND ((group_id IS NULL AND ? IS NULL) OR group_id = ?)'
        ).bind(task.id, input.member_id, groupId, groupId).first();
        if (existing) {
          const linked = await env.DB.prepare(
            `SELECT platform_account_id FROM registration_accounts WHERE registration_id = ? AND platform_account_id IN (${accountIds.map(() => '?').join(',')})`
          ).bind(existing.id, ...accountIds).all();
          const linkedIds = new Set((linked.results || []).map(row => Number(row.platform_account_id)));
          const missingIds = accountIds.filter(accountId => !linkedIds.has(accountId));
          for (const accountId of missingIds) await env.DB.prepare(
            'INSERT INTO registration_accounts (registration_id, platform_account_id) VALUES (?, ?)'
          ).bind(existing.id, accountId).run();
          return json({ registration_id: existing.id, success: true, added_account_ids: missingIds, already_present_account_ids: accountIds.filter(accountId => linkedIds.has(accountId)) });
        }
        try {
          const result = await env.DB.prepare(
            'INSERT INTO task_registrations (task_id, group_id, member_id) VALUES (?, ?, ?)'
          ).bind(task.id, groupId, input.member_id).run();
          for (const accountId of accountIds) await env.DB.prepare('INSERT INTO registration_accounts (registration_id, platform_account_id) VALUES (?, ?)').bind(result.meta.last_row_id, accountId).run();
          return json({ registration_id: result.meta.last_row_id, success: true }, 201);
        } catch (error) {
          if (String(error).includes('UNIQUE')) return json({ error: 'already_registered' }, 409);
          throw error;
        }
      }

      if (currentAdmin) {
        const assignmentResponse = await handleAssignmentRoutes(request, env, url, path, currentAdmin);
        if (assignmentResponse) return assignmentResponse;
        const homeResponse = await handleHomeRoutes(request, env, url, path, currentAdmin);
        if (homeResponse) return homeResponse;
        const intentResponse = await handleIntentRoutes(request, env, url, path, currentAdmin);
        if (intentResponse) return intentResponse;
        const identityResponse = await handleIdentityRoutes(request, env, path, currentAdmin);
        if (identityResponse) return identityResponse;
        const quotaResponse = await handleQuotaRoutes(request, env, url, path, currentAdmin);
        if (quotaResponse) return quotaResponse;
        const recommendResponse = await handleRecommendationRoutes(request, env, path, currentAdmin);
        if (recommendResponse) return recommendResponse;
        const inviteRankResponse = await handleInviteRankRoutes(request, env, url, path, currentAdmin);
        if (inviteRankResponse) return inviteRankResponse;
      }
      if (path.startsWith('/api/admin/execution-orders')) await ensurePlatformAccountColumns(env);
      const executionResponse = await handleExecutionRoutes(request, env, url, path, currentAdmin);
      if (executionResponse) return executionResponse;
      const reminderResponse = await handleReminderRoutes(request, env, url, path, currentAdmin);
      if (reminderResponse) return reminderResponse;

      if (request.method === 'POST' && path === '/api/admin/execution-orders') {
        const input = await body(request);
        const items = Array.isArray(input.items) ? input.items : [];
        if (!items.length) return json({ error: 'items_required' }, 400);
        if (items.length > MAX_EXECUTION_BATCH) return json({ error: 'too_many_items' }, 400);
        await ensureExecutionOrders(env);
        await ensureRegistrationDecisions(env);
        // 先整体校验：每个账号必须属于这条报名，且普通运营只能操作自己名下任务的报名
        const checked = await resolveRegistrationItems(env, items, currentAdmin);
        if (checked.response) return checked.response;
        const resolved = checked.resolved;
        resolved.forEach((row, index) => {
          const source = items[index] || {};
          if (source.review_date !== undefined) row.review_date = source.review_date;
          if (source.visit_date !== undefined) row.visit_date = source.visit_date;
        });
        const dated = await attachPlanDates(env, resolved, input);
        if (dated.response) return dated.response;
        // 是否买券取任务默认值，单张执行单可再修改
        const inserts = resolved.map(x => env.DB.prepare(
          `INSERT OR IGNORE INTO execution_orders (task_id, member_id, platform_account_id, registration_id, voucher_required, current_step)
            SELECT id, ?, ?, ?, COALESCE(voucher_default, 0), 'dispatch' FROM tasks WHERE id = ?`
        ).bind(x.member_id, x.accountId, x.registrationId, x.task_id));
        // 批准（生成执行单）会清除之前的拒绝标记
        const clears = resolved.map(x => env.DB.prepare('UPDATE registration_accounts SET rejected_at = NULL WHERE registration_id = ? AND platform_account_id = ?').bind(x.registrationId, x.accountId));
        const results = await env.DB.batch([...inserts, ...clears]);
        const created = results.slice(0, inserts.length).reduce((sum, r) => sum + (r.meta?.changes || 0), 0);
        const fresh = resolved.filter((_, index) => (results[index].meta?.changes || 0) > 0);
        const placed = await scheduleCreatedOrders(env, currentAdmin.id, fresh.map(item => ({
          task_id: item.task_id, accountId: item.accountId, review_date: item.review_date, visit_date: item.visit_date
        })));
        for (const item of fresh) await placeMemberIntents(env, item.task_id, item.member_id);
        return json({ created, skipped: resolved.length - created, placed_later: placed.placed_later, schedule: placed.schedule }, 201);
      }

      // 拒绝/恢复报名账号：reject 写入拒绝标记；restore 撤销拒绝，回到待处理。已有未取消执行单的账号（已批准）不能拒绝
      if (request.method === 'POST' && path === '/api/admin/registration-decisions') {
        const input = await body(request);
        const action = text(input.action);
        if (action !== 'reject' && action !== 'restore') return json({ error: 'invalid_action' }, 400);
        const items = Array.isArray(input.items) ? input.items : [];
        if (!items.length) return json({ error: 'items_required' }, 400);
        if (items.length > MAX_EXECUTION_BATCH) return json({ error: 'too_many_items' }, 400);
        await ensureExecutionOrders(env);
        await ensureRegistrationDecisions(env);
        const checked = await resolveRegistrationItems(env, items, currentAdmin);
        if (checked.response) return checked.response;
        if (action === 'reject') {
          for (const x of checked.resolved) {
            const active = await env.DB.prepare("SELECT id FROM execution_orders WHERE task_id = ? AND platform_account_id = ? AND status <> 'cancelled' LIMIT 1").bind(x.task_id, x.accountId).first();
            if (active) return json({ error: 'execution_order_active' }, 409);
          }
        }
        const sql = action === 'reject'
          ? 'UPDATE registration_accounts SET rejected_at = COALESCE(rejected_at, CURRENT_TIMESTAMP) WHERE registration_id = ? AND platform_account_id = ?'
          : 'UPDATE registration_accounts SET rejected_at = NULL WHERE registration_id = ? AND platform_account_id = ?';
        const results = await env.DB.batch(checked.resolved.map(x => env.DB.prepare(sql).bind(x.registrationId, x.accountId)));
        return json({ updated: results.reduce((sum, r) => sum + (r.meta?.changes || 0), 0) });
      }

      if (request.method === 'GET' && path === '/api/admin/registrations') {
        const taskId = url.searchParams.get('task_id');
        const taskCode = url.searchParams.get('task_code');
        const ownerParam = url.searchParams.get('owner_admin_id');
        const taskStatus = url.searchParams.get('task_status');
        if (taskStatus && !['active', 'closed'].includes(taskStatus)) return json({ error: 'invalid_status' }, 400);
        await ensureExecutionOrders(env);
        await ensureRegistrationDecisions(env);
        await ensureTaskTemplates(env);
        await ensurePlatformAccountColumns(env);
        const where = [], params = [];
        let groupJoin = 'LEFT JOIN groups g ON g.id = r.group_id';
        if (!currentAdmin.isSuper) {
          groupJoin = 'LEFT JOIN groups g ON g.id = r.group_id AND g.owner_admin_id = ?';
          params.push(currentAdmin.id);
          where.push('(t.owner_admin_id = ? OR t.assignee_admin_id = ?)');
          params.push(currentAdmin.id, currentAdmin.id);
        } else if (ownerParam && /^\d+$/.test(ownerParam)) {
          where.push('t.owner_admin_id = ?');
          params.push(Number(ownerParam));
        }
        if (taskCode) { where.push('t.task_code = ?'); params.push(taskCode); }
        else if (taskId) { where.push('r.task_id = ?'); params.push(taskId); }
        else if (taskStatus) { where.push('t.status = ?'); params.push(taskStatus); }

        const query = `SELECT r.id, r.task_id, r.group_id, r.created_at,
          m.id AS member_id, m.member_code, m.wechat_id, m.wechat_nickname,
          t.task_code, t.title, t.content, t.status AS task_status, t.owner_admin_id, oa.username AS owner_username, oa.display_name AS owner_display_name,
          ${EXECUTION_TASK_TYPE_SQL} AS task_type, t.voucher_default,
          g.name AS group_name,
          pa.id AS platform_account_id, pa.phone AS platform_phone, pa.phone_tail AS platform_phone_tail, pa.uid AS platform_uid, pa.nickname AS platform_nickname, pa.meituan_nickname, pa.vip_level, pa.review_status,
          eo.id AS execution_order_id, eo.status AS execution_status, eo.current_step AS execution_step, ra.rejected_at,
          t.requirement_ids, t.shop_id, s.name AS shop_name, s.dianping_shop_id AS shop_dianping_id, s.industry_id AS shop_industry_id
          FROM task_registrations r
          JOIN members m ON m.id = r.member_id
          JOIN tasks t ON t.id = r.task_id
          LEFT JOIN shops s ON s.id = t.shop_id
          LEFT JOIN admins oa ON oa.id = t.owner_admin_id
          ${groupJoin}
          LEFT JOIN registration_accounts ra ON ra.registration_id = r.id
          LEFT JOIN platform_accounts pa ON pa.id = ra.platform_account_id
          LEFT JOIN execution_orders eo ON eo.task_id = r.task_id AND eo.platform_account_id = pa.id AND eo.status <> 'cancelled'
          ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
          ORDER BY r.created_at DESC, r.id DESC, pa.id`;
        const result = await env.DB.prepare(query).bind(...params).all();
        await attachMatches(env, result.results, currentAdmin);
        await attachIdentity(env, result.results, currentAdmin);
        return json({ registrations: result.results.map(({ requirement_ids, shop_dianping_id, shop_industry_id, content, ...row }) => ({
          ...row,
          task_type: row.task_type === 'offline' ? 'offline' : 'online',
          voucher_default: Boolean(row.voucher_default)
        })) });
      }

      if (env.ASSETS && request.method === 'GET') {
        if (path === '/plaza') return env.ASSETS.fetch(new Request(new URL('/plaza', request.url), request));
        if (path === '/' || /^\/task\/[^/]+$/.test(path)) return env.ASSETS.fetch(new Request(new URL('/', request.url), request));
        if (PUBLIC_ASSETS.has(path)) return env.ASSETS.fetch(request);
      }
      return json({ error: 'not_found' }, 404);
    } catch (error) {
      return json({ error: 'internal_error', message: String(error.message || error) }, 500);
    }
}

export default {
  // wrangler.toml [triggers]：每天 UTC 00:30（北京时间 08:30）推送飞书提醒
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runDailyReminders(env));
    ctx.waitUntil(sweepAgent(env));
    ctx.waitUntil(executeQueuedLabel(env));
  },
  fetch(request, env, ctx) {
    return handleRequest(request, env, ctx);
  }
};
