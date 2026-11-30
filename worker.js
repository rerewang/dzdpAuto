const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" }
});

const code = (length = 6) => Array.from(crypto.getRandomValues(new Uint8Array(length)), n => (n % 36).toString(36)).join('').toUpperCase();
const ADMIN_LOGIN_PAGE = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>管理员登录</title><style>body{font:14px sans-serif;background:#f5f5ef;display:grid;place-items:center;min-height:100vh}form{background:#fffdf8;padding:28px;border-radius:16px;width:300px}input,button{width:100%;box-sizing:border-box;padding:12px;margin:7px 0}button{background:#1e4a3e;color:#fff;border:0;border-radius:7px}</style><form id="f"><h2>管理员登录</h2><input name="username" placeholder="账号" required><input name="password" type="password" placeholder="密码" required><button type="submit">登录后台</button><p id="e"></p></form><script>const loginForm=document.getElementById('f');const loginError=document.getElementById('e');loginForm.addEventListener('submit',async event=>{event.preventDefault();const response=await fetch('/api/admin/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(loginForm)))});const data=await response.json();if(!response.ok){loginError.textContent='账号或密码错误';return}document.cookie='admin_token='+data.token+'; Path=/; SameSite=Lax';location.href='/admin'})</script>`;
async function hashPassword(value) { const data = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)); return [...new Uint8Array(data)].map(x => x.toString(16).padStart(2, '0')).join(''); }

async function body(request) {
  try { return await request.json(); } catch { return {}; }
}

// D1 单个字段上限 2MB，截图以字符串保存，超限直接拒绝，避免返回 500
const MAX_SCREENSHOT_CHARS = 1_000_000;
const screenshotTooLarge = value => typeof value === 'string' && value.length > MAX_SCREENSHOT_CHARS;
const text = value => typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
const optionalText = value => text(value) || null;
const bearerToken = request => (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
// 成员编号按数字等价：2、002、0002 都对应数据库中的 printf('%03d', id)
const normalizeMemberCode = value => {
  const raw = text(value);
  return /^\d+$/.test(raw) ? raw.replace(/^0+(?=\d)/, '').padStart(3, '0') : null;
};

// 站点级配置（目前只有微信群二维码），key-value 存储；二维码以 data URL 保存，前端先压缩再上传
const MAX_GROUP_QR_CHARS = 600_000;
const GROUP_QR_PATTERN = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
let settingsReady = false;
async function ensureSettings(env) {
  if (settingsReady) return;
  // 与 migrations/0007_app_settings.sql 保持一致；CI 只部署代码不跑迁移，这里幂等建表避免上线后 500
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
  settingsReady = true;
}
async function getGroupQr(env) {
  await ensureSettings(env);
  const row = await env.DB.prepare("SELECT value FROM app_settings WHERE key = 'group_qr'").first();
  return row?.value || null;
}

// 执行单：报名被选中后，按「任务 + 平台账号」生成，用来沉淀达人和账号做过哪些任务
const EXECUTION_STATUSES = new Set(['pending', 'completed', 'cancelled']);
const MAX_EXECUTION_BATCH = 200;
const MAX_EXECUTION_NOTE = 500;
let executionReady = false;
async function ensureExecutionOrders(env) {
  if (executionReady) return;
  // 与 migrations/0008_execution_orders.sql 保持一致；CI 只部署代码不跑迁移，这里幂等建表
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS execution_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      member_id INTEGER NOT NULL,
      platform_account_id INTEGER NOT NULL,
      registration_id INTEGER,
      status TEXT NOT NULL DEFAULT 'pending',
      note TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      completed_at TEXT,
      FOREIGN KEY (task_id) REFERENCES tasks(id),
      FOREIGN KEY (member_id) REFERENCES members(id),
      FOREIGN KEY (platform_account_id) REFERENCES platform_accounts(id),
      FOREIGN KEY (registration_id) REFERENCES task_registrations(id)
    )`),
    env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS execution_orders_active_unique ON execution_orders(task_id, platform_account_id) WHERE status <> 'cancelled'"),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS execution_orders_member_id ON execution_orders(member_id)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS execution_orders_task_id ON execution_orders(task_id)')
  ]);
  executionReady = true;
}
const EXECUTION_SELECT = `SELECT e.id, e.status, e.note, e.created_at, e.updated_at, e.completed_at, e.registration_id,
  t.task_code, t.title, m.id AS member_id, m.member_code, m.wechat_id,
  pa.id AS platform_account_id, pa.phone AS platform_phone, pa.uid AS platform_uid, pa.vip_level
  FROM execution_orders e
  JOIN tasks t ON t.id = e.task_id
  JOIN members m ON m.id = e.member_id
  JOIN platform_accounts pa ON pa.id = e.platform_account_id`;

// 白名单之外的仓库文件（源码、建库脚本、文档）一律不对外提供
const PUBLIC_ASSETS = new Set(['/admin-ui-polish.css']);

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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
        'access-control-allow-headers': 'content-type, authorization'
      }});
    }

    try {
      if (request.method === 'POST' && path === '/api/admin/login') {
        const input = await body(request);
        const admin = await env.DB.prepare('SELECT id, username, password_hash FROM admins WHERE username = ? AND status = ?').bind(input.username, 'active').first();
        if (!admin || admin.password_hash !== await hashPassword(input.password || '')) return json({ error: 'invalid_credentials' }, 401);
        const token = crypto.randomUUID();
        await env.DB.prepare("INSERT INTO admin_sessions (token, admin_id, expires_at) VALUES (?, ?, datetime('now', '+7 days'))").bind(token, admin.id).run();
        return json({ token, username: admin.username });
      }
      if (path.startsWith('/api/admin/')) {
        const cookieToken = (request.headers.get('cookie') || '').split(';').map(x => x.trim()).find(x => x.startsWith('admin_token='))?.split('=')[1] || '';
        const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') || cookieToken;
        const session = await env.DB.prepare("SELECT admin_id FROM admin_sessions WHERE token = ? AND expires_at > datetime('now')").bind(token).first();
        if (!session) return json({ error: 'admin_auth_required' }, 401);
      }
      if (request.method === 'POST' && path === '/api/admin/change-password') {
        const input = await body(request);
        const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') || (request.headers.get('cookie') || '').split(';').map(x => x.trim()).find(x => x.startsWith('admin_token='))?.split('=')[1] || '';
        const session = await env.DB.prepare('SELECT admin_id FROM admin_sessions WHERE token = ?').bind(token).first();
        if (!session || !input.new_password) return json({ error: 'invalid_password_request' }, 400);
        const admin = await env.DB.prepare('SELECT password_hash FROM admins WHERE id = ?').bind(session.admin_id).first();
        if (!admin || admin.password_hash !== await hashPassword(input.current_password || '')) return json({ error: 'current_password_incorrect' }, 401);
        await env.DB.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').bind(await hashPassword(input.new_password), session.admin_id).run();
        await env.DB.prepare('DELETE FROM admin_sessions WHERE admin_id = ?').bind(session.admin_id).run();
        return json({ success: true });
      }
      if (request.method === 'GET' && path === '/api/public-config') {
        return json({ group_qr_url: await getGroupQr(env) });
      }

      if (request.method === 'GET' && path === '/api/admin/settings') {
        return json({ group_qr_url: await getGroupQr(env) });
      }

      if (request.method === 'PUT' && path === '/api/admin/settings/group-qr') {
        const input = await body(request);
        await ensureSettings(env);
        if (input.image === null || input.image === '') {
          await env.DB.prepare("DELETE FROM app_settings WHERE key = 'group_qr'").run();
          return json({ group_qr_url: null });
        }
        const image = text(input.image);
        if (!GROUP_QR_PATTERN.test(image)) return json({ error: 'invalid_image' }, 400);
        if (image.length > MAX_GROUP_QR_CHARS) return json({ error: 'image_too_large' }, 400);
        await env.DB.prepare("INSERT INTO app_settings (key, value, updated_at) VALUES ('group_qr', ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP").bind(image).run();
        return json({ group_qr_url: image });
      }

      if (request.method === 'GET' && path === '/api/tasks') {
        const { results } = await env.DB.prepare(
          'SELECT id, title, content, status, created_at FROM tasks WHERE status = ? ORDER BY id DESC'
        ).bind('active').all();
        return json({ tasks: results });
      }

      if (request.method === 'GET' && (path === '/admin' || path.startsWith('/admin/'))) {
        const cookieToken = (request.headers.get('cookie') || '').split(';').map(x => x.trim()).find(x => x.startsWith('admin_token='))?.split('=')[1] || '';
        const session = cookieToken ? await env.DB.prepare("SELECT admin_id FROM admin_sessions WHERE token = ? AND expires_at > datetime('now')").bind(cookieToken).first() : null;
        if (!session) return new Response(ADMIN_LOGIN_PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } });
        if (env.ASSETS) {
          const adminResponse = await env.ASSETS.fetch(new Request(new URL('/admin-v2?v=4', request.url), request));
          if (adminResponse.ok) {
            const adminHtml = await adminResponse.text();
            return new Response(adminHtml.replace('</style>', '</style><link rel="stylesheet" href="/admin-ui-polish.css?v=2">'), {headers:{'content-type':'text/html; charset=utf-8'}});
          }
          return adminResponse;
        }
      }

      if (request.method === 'GET' && path === '/api/admin/tasks') {
        const { results } = await env.DB.prepare(
          'SELECT id, task_code, title, content, internal_quote, status, created_at FROM tasks ORDER BY id DESC'
        ).all();
        return json({ tasks: results });
      }

      if (request.method === 'GET' && path === '/api/admin/members') {
        const { results } = await env.DB.prepare(`SELECT m.id, m.member_code, m.recovery_code, m.wechat_id, m.status, m.created_at,
          COUNT(DISTINCT pa.id) AS account_count, COUNT(DISTINCT r.task_id) AS task_count,
          MAX(r.created_at) AS last_registration
          FROM members m LEFT JOIN platform_accounts pa ON pa.member_id=m.id
          LEFT JOIN task_registrations r ON r.member_id=m.id
          GROUP BY m.id ORDER BY m.id DESC`).all();
        return json({ members: results });
      }

      const memberMatch = path.match(/^\/api\/admin\/members\/(\d+)$/);
      if (request.method === 'GET' && memberMatch) {
        const member = await env.DB.prepare('SELECT id, member_code, recovery_code, wechat_id, status, created_at FROM members WHERE id = ?').bind(memberMatch[1]).first();
        if (!member) return json({ error: 'member_not_found' }, 404);
        const accounts = await env.DB.prepare('SELECT id, platform, phone, uid, vip_level, screenshot_url, status FROM platform_accounts WHERE member_id = ? ORDER BY id').bind(member.id).all();
        const history = await env.DB.prepare(`SELECT r.created_at, r.group_id, t.task_code, t.title FROM task_registrations r JOIN tasks t ON t.id=r.task_id WHERE r.member_id=? ORDER BY r.created_at DESC`).bind(member.id).all();
        await ensureExecutionOrders(env);
        const executions = await env.DB.prepare(`${EXECUTION_SELECT} WHERE e.member_id = ? ORDER BY e.id DESC`).bind(member.id).all();
        return json({ member, accounts: accounts.results, history: history.results, executions: executions.results });
      }

      if (request.method === 'GET' && path === '/api/admin/groups') {
        const { results } = await env.DB.prepare('SELECT id, name, owner_wechat_id, status, created_at FROM groups ORDER BY id DESC').all();
        return json({ groups: results });
      }

      if (request.method === 'POST' && path === '/api/admin/groups') {
        const input = await body(request);
        if (!input.name) return json({ error: 'group_name_required' }, 400);
        const result = await env.DB.prepare('INSERT INTO groups (name, owner_wechat_id) VALUES (?, ?)').bind(input.name.trim(), input.owner_wechat_id?.trim() || null).run();
        return json({ group_id: result.meta.last_row_id }, 201);
      }

      if (request.method === 'POST' && path === '/api/admin/tasks') {
        const input = await body(request);
        if (!input.title || !input.content) return json({ error: 'title_and_content_required' }, 400);
        let taskCode;
        for (let attempt = 0; attempt < 10; attempt++) {
          const candidate = code(6);
          const exists = await env.DB.prepare('SELECT id FROM tasks WHERE task_code = ?').bind(candidate).first();
          if (!exists) { taskCode = candidate; break; }
        }
        if (!taskCode) return json({ error: 'task_code_generation_failed' }, 500);
        const result = await env.DB.prepare(
          'INSERT INTO tasks (task_code, title, content, internal_quote) VALUES (?, ?, ?, ?)'
        ).bind(taskCode, input.title.trim(), input.content.trim(), input.internal_quote?.trim() || null).run();
        return json({ task_id: result.meta.last_row_id, task_code: taskCode }, 201);
      }

      const taskMatch = path.match(/^\/api\/tasks\/([^/]+)$/);
      if (request.method === 'GET' && taskMatch) {
        const task = await env.DB.prepare('SELECT task_code, title, content, status, created_at, updated_at FROM tasks WHERE task_code = ?').bind(taskMatch[1]).first();
        return task ? json({ task }) : json({ error: 'task_not_found' }, 404);
      }

      if (request.method === 'POST' && path === '/api/members/register') {
        const input = await body(request);
        const wechatId = text(input.wechat_id);
        if (!wechatId || !Array.isArray(input.platform_accounts) || !input.platform_accounts.length) {
          return json({ error: 'wechat_id_and_platform_accounts_required' }, 400);
        }
        const accountsInput = input.platform_accounts.map(account => ({
          phone: text(account?.phone),
          uid: text(account?.uid),
          vip_level: optionalText(account?.vip_level),
          screenshot_url: optionalText(account?.screenshot_url)
        }));
        if (accountsInput.some(account => !account.phone || !account.uid)) return json({ error: 'platform_phone_and_uid_required' }, 400);
        if (accountsInput.some(account => screenshotTooLarge(account.screenshot_url))) return json({ error: 'screenshot_too_large' }, 400);
        const existingMember = await env.DB.prepare('SELECT id, member_code FROM members WHERE wechat_id = ?').bind(wechatId).first();
        if (existingMember) return json({ error: 'wechat_id_exists', member_code: existingMember.member_code }, 409);
        const recoveryCode = code();
        const temporaryCode = `pending-${crypto.randomUUID()}`;
        const memberToken = crypto.randomUUID();
        // 成员、账号、会话在同一个 batch（事务）里写入，任何一步失败都不会留下半成品身份
        const statements = [
          env.DB.prepare('INSERT INTO members (member_code, recovery_code, wechat_id) VALUES (?, ?, ?)').bind(temporaryCode, recoveryCode, wechatId),
          env.DB.prepare("UPDATE members SET member_code = printf('%03d', id) WHERE member_code = ?").bind(temporaryCode),
          ...accountsInput.map(account => env.DB.prepare(
            'INSERT INTO platform_accounts (member_id, phone, uid, vip_level, screenshot_url) SELECT id, ?, ?, ?, ? FROM members WHERE wechat_id = ?'
          ).bind(account.phone, account.uid, account.vip_level, account.screenshot_url, wechatId)),
          env.DB.prepare("INSERT INTO member_sessions (token, member_id, expires_at) SELECT ?, id, datetime('now', '+90 days') FROM members WHERE wechat_id = ?").bind(memberToken, wechatId)
        ];
        let results;
        try {
          results = await env.DB.batch(statements);
        } catch (error) {
          if (String(error).includes('wechat_id')) return json({ error: 'wechat_id_exists' }, 409);
          throw error;
        }
        const memberId = results[0].meta.last_row_id;
        const platformAccounts = accountsInput.map((account, index) => ({ id: results[index + 2].meta.last_row_id, platform: 'dianping', ...account, status: 'pending' }));
        return json({ member_id: memberId, member_code: String(memberId).padStart(3, '0'), recovery_code: recoveryCode, member_token: memberToken, platform_accounts: platformAccounts });
      }

      if (request.method === 'POST' && path === '/api/members/recover') {
        const input = await body(request);
        const memberCode = normalizeMemberCode(input.member_code);
        const member = memberCode ? await env.DB.prepare(
          'SELECT id, member_code, wechat_id FROM members WHERE member_code = ? AND recovery_code = ? AND status = ?'
        ).bind(memberCode, text(input.recovery_code).toUpperCase(), 'active').first() : null;
        if (!member) return json({ error: 'invalid_recovery_credentials' }, 401);
        const accounts = await env.DB.prepare('SELECT id, platform, phone, uid, vip_level, screenshot_url, status FROM platform_accounts WHERE member_id = ? ORDER BY id').bind(member.id).all();
        return json({ member, member_token: await createMemberSession(env, member.id), accounts: accounts.results });
      }

      const memberAccountsMatch = path.match(/^\/api\/members\/(\d+)\/accounts$/);
      if (memberAccountsMatch && (request.method === 'POST' || request.method === 'GET')) {
        const memberId = Number(memberAccountsMatch[1]);
        const denied = await requireMember(request, env, memberId);
        if (denied) return denied;
        if (request.method === 'GET') {
          const accounts = await env.DB.prepare('SELECT id, platform, phone, uid, vip_level, screenshot_url, status FROM platform_accounts WHERE member_id = ? ORDER BY id').bind(memberId).all();
          return json({ accounts: accounts.results });
        }
        const input = await body(request);
        const phone = text(input.phone), uid = text(input.uid), vipLevel = optionalText(input.vip_level), screenshotUrl = optionalText(input.screenshot_url);
        if (!phone || !uid) return json({ error: 'platform_phone_and_uid_required' }, 400);
        if (screenshotTooLarge(screenshotUrl)) return json({ error: 'screenshot_too_large' }, 400);
        const result = await env.DB.prepare('INSERT INTO platform_accounts (member_id, phone, uid, vip_level, screenshot_url) VALUES (?, ?, ?, ?, ?)').bind(memberId, phone, uid, vipLevel, screenshotUrl).run();
        return json({ account: { id: result.meta.last_row_id, platform: 'dianping', phone, uid, vip_level: vipLevel, screenshot_url: screenshotUrl, status: 'pending' } }, 201);
      }
      const memberAccountMatch = path.match(/^\/api\/members\/(\d+)\/accounts\/(\d+)$/);
      if (request.method === 'PUT' && memberAccountMatch) {
        const memberId = Number(memberAccountMatch[1]);
        const accountId = Number(memberAccountMatch[2]);
        const denied = await requireMember(request, env, memberId);
        if (denied) return denied;
        const input = await body(request);
        const phone = text(input.phone), uid = text(input.uid);
        if (!phone || !uid) return json({ error: 'platform_phone_and_uid_required' }, 400);
        if (screenshotTooLarge(optionalText(input.screenshot_url))) return json({ error: 'screenshot_too_large' }, 400);
        const account = await env.DB.prepare('SELECT id FROM platform_accounts WHERE id = ? AND member_id = ?').bind(accountId, memberId).first();
        if (!account) return json({ error: 'platform_account_not_found' }, 404);
        await env.DB.prepare('UPDATE platform_accounts SET phone = ?, uid = ?, vip_level = ?, screenshot_url = COALESCE(?, screenshot_url) WHERE id = ? AND member_id = ?').bind(phone, uid, optionalText(input.vip_level), optionalText(input.screenshot_url), accountId, memberId).run();
        return json({ success: true });
      }

      const registrationMatch = path.match(/^\/api\/tasks\/([^/]+)\/registrations$/);
      if (request.method === 'POST' && registrationMatch) {
        const input = await body(request);
        if (!input.member_id) return json({ error: 'member_id_required' }, 400);
        const denied = await requireMember(request, env, input.member_id);
        if (denied) return denied;
        if (!Array.isArray(input.platform_account_ids) || !input.platform_account_ids.length) return json({ error: 'platform_account_ids_required' }, 400);
        const task = await env.DB.prepare('SELECT id, status FROM tasks WHERE task_code = ?').bind(registrationMatch[1]).first();
        if (!task) return json({ error: 'task_not_found' }, 404);
        if (task.status !== 'active') return json({ error: 'task_closed' }, 409);
        const placeholders = input.platform_account_ids.map(() => '?').join(',');
        const accounts = await env.DB.prepare(`SELECT id FROM platform_accounts WHERE member_id = ? AND id IN (${placeholders})`).bind(input.member_id, ...input.platform_account_ids).all();
        if (accounts.results.length !== input.platform_account_ids.length) return json({ error: 'invalid_platform_accounts' }, 400);
        try {
          const result = await env.DB.prepare(
            'INSERT INTO task_registrations (task_id, group_id, member_id) VALUES (?, ?, ?)'
          ).bind(task.id, input.group_id || null, input.member_id).run();
          for (const accountId of input.platform_account_ids) await env.DB.prepare('INSERT INTO registration_accounts (registration_id, platform_account_id) VALUES (?, ?)').bind(result.meta.last_row_id, accountId).run();
          return json({ registration_id: result.meta.last_row_id, success: true }, 201);
        } catch (error) {
          if (String(error).includes('UNIQUE')) return json({ error: 'already_registered' }, 409);
          throw error;
        }
      }

      if (request.method === 'GET' && path === '/api/admin/execution-orders') {
        await ensureExecutionOrders(env);
        const where = [], params = [];
        const taskCode = url.searchParams.get('task_code'), memberId = url.searchParams.get('member_id'), status = url.searchParams.get('status');
        if (taskCode) { where.push('t.task_code = ?'); params.push(taskCode); }
        if (memberId && /^\d+$/.test(memberId)) { where.push('e.member_id = ?'); params.push(Number(memberId)); }
        if (status) {
          if (!EXECUTION_STATUSES.has(status)) return json({ error: 'invalid_status' }, 400);
          where.push('e.status = ?'); params.push(status);
        }
        const { results } = await env.DB.prepare(`${EXECUTION_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY e.id DESC`).bind(...params).all();
        return json({ execution_orders: results });
      }

      if (request.method === 'POST' && path === '/api/admin/execution-orders') {
        const input = await body(request);
        const items = Array.isArray(input.items) ? input.items : [];
        if (!items.length) return json({ error: 'items_required' }, 400);
        if (items.length > MAX_EXECUTION_BATCH) return json({ error: 'too_many_items' }, 400);
        await ensureExecutionOrders(env);
        // 先整体校验：每个账号必须确实属于这条报名，避免伪造 task / member 组合
        const resolved = [];
        for (const item of items) {
          const registrationId = Number(item?.registration_id), accountId = Number(item?.platform_account_id);
          if (!Number.isInteger(registrationId) || !Number.isInteger(accountId)) return json({ error: 'invalid_item' }, 400);
          const row = await env.DB.prepare(`SELECT r.task_id, r.member_id FROM task_registrations r
            JOIN registration_accounts ra ON ra.registration_id = r.id WHERE r.id = ? AND ra.platform_account_id = ?`).bind(registrationId, accountId).first();
          if (!row) return json({ error: 'registration_account_not_found' }, 400);
          resolved.push({ ...row, registrationId, accountId });
        }
        const statements = resolved.map(x => env.DB.prepare(
          'INSERT OR IGNORE INTO execution_orders (task_id, member_id, platform_account_id, registration_id) VALUES (?, ?, ?, ?)'
        ).bind(x.task_id, x.member_id, x.accountId, x.registrationId));
        const results = await env.DB.batch(statements);
        const created = results.reduce((sum, r) => sum + (r.meta?.changes || 0), 0);
        return json({ created, skipped: resolved.length - created }, 201);
      }

      const executionMatch = path.match(/^\/api\/admin\/execution-orders\/(\d+)$/);
      if (request.method === 'PUT' && executionMatch) {
        const input = await body(request);
        await ensureExecutionOrders(env);
        const current = await env.DB.prepare('SELECT id, status, note FROM execution_orders WHERE id = ?').bind(executionMatch[1]).first();
        if (!current) return json({ error: 'execution_order_not_found' }, 404);
        const status = input.status === undefined ? current.status : text(input.status);
        if (!EXECUTION_STATUSES.has(status)) return json({ error: 'invalid_status' }, 400);
        const note = input.note === undefined ? current.note : optionalText(input.note);
        if (note && note.length > MAX_EXECUTION_NOTE) return json({ error: 'note_too_long' }, 400);
        try {
          await env.DB.prepare(`UPDATE execution_orders SET status = ?, note = ?, updated_at = CURRENT_TIMESTAMP,
            completed_at = CASE WHEN ? = 'completed' THEN COALESCE(completed_at, CURRENT_TIMESTAMP) ELSE NULL END WHERE id = ?`)
            .bind(status, note, status, current.id).run();
        } catch (error) {
          // 已取消的执行单恢复时，同任务同账号已有进行中的执行单
          if (/UNIQUE/i.test(String(error.message))) return json({ error: 'execution_order_exists' }, 409);
          throw error;
        }
        const updated = await env.DB.prepare(`${EXECUTION_SELECT} WHERE e.id = ?`).bind(current.id).first();
        return json({ execution_order: updated });
      }

      if (request.method === 'GET' && path === '/api/admin/registrations') {
        const taskId = url.searchParams.get('task_id');
        const taskCode = url.searchParams.get('task_code');
        await ensureExecutionOrders(env);
        const query = `SELECT r.id, r.task_id, r.group_id, r.created_at,
          m.id AS member_id, m.member_code, m.wechat_id, t.task_code, t.title, g.name AS group_name,
          pa.id AS platform_account_id, pa.phone AS platform_phone, pa.uid AS platform_uid, pa.vip_level,
          eo.id AS execution_order_id, eo.status AS execution_status
          FROM task_registrations r
          JOIN members m ON m.id = r.member_id
          JOIN tasks t ON t.id = r.task_id
          LEFT JOIN groups g ON g.id = r.group_id
          LEFT JOIN registration_accounts ra ON ra.registration_id = r.id
          LEFT JOIN platform_accounts pa ON pa.id = ra.platform_account_id
          LEFT JOIN execution_orders eo ON eo.task_id = r.task_id AND eo.platform_account_id = pa.id AND eo.status <> 'cancelled'
          ${taskCode ? 'WHERE t.task_code = ?' : taskId ? 'WHERE r.task_id = ?' : ''}
          ORDER BY r.created_at DESC, r.id DESC, pa.id`;
        const result = taskCode ? await env.DB.prepare(query).bind(taskCode).all() : taskId ? await env.DB.prepare(query).bind(taskId).all() : await env.DB.prepare(query).all();
        return json({ registrations: result.results });
      }

      if (env.ASSETS && request.method === 'GET') {
        if (path === '/' || /^\/task\/[^/]+$/.test(path)) return env.ASSETS.fetch(new Request(new URL('/', request.url), request));
        if (PUBLIC_ASSETS.has(path)) return env.ASSETS.fetch(request);
      }
      return json({ error: 'not_found' }, 404);
    } catch (error) {
      return json({ error: 'internal_error', message: String(error.message || error) }, 500);
    }
  }
};
