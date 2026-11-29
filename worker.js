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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,POST,OPTIONS',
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
          const adminResponse = await env.ASSETS.fetch(new Request(new URL('/admin-v2?v=3', request.url), request));
          if (adminResponse.ok) {
            const adminHtml = await adminResponse.text();
            return new Response(adminHtml.replace('</style>', '</style><link rel="stylesheet" href="/admin-ui-polish.css?v=1">'), {headers:{'content-type':'text/html; charset=utf-8'}});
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
        return json({ member, accounts: accounts.results, history: history.results });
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
        if (!input.wechat_id || !Array.isArray(input.platform_accounts) || !input.platform_accounts.length) {
          return json({ error: 'wechat_id_and_platform_accounts_required' }, 400);
        }
        const existingMember = await env.DB.prepare('SELECT id, member_code FROM members WHERE wechat_id = ?').bind(input.wechat_id.trim()).first();
        if (existingMember) return json({ error: 'wechat_id_exists', member_code: existingMember.member_code }, 409);
        const recoveryCode = code();
        const temporaryCode = `pending-${Date.now()}-${Math.floor(Math.random() * 1000000)}`;
        const result = await env.DB.prepare(
          'INSERT INTO members (member_code, recovery_code, wechat_id) VALUES (?, ?, ?)'
        ).bind(temporaryCode, recoveryCode, input.wechat_id.trim()).run();
        const memberId = result.meta.last_row_id;
        await env.DB.prepare('UPDATE members SET member_code = ? WHERE id = ?').bind(String(memberId).padStart(3, '0'), memberId).run();
        const platformAccounts = [];
        for (const account of input.platform_accounts) {
          const accountResult = await env.DB.prepare(
            'INSERT INTO platform_accounts (member_id, phone, uid, vip_level, screenshot_url) VALUES (?, ?, ?, ?, ?)'
          ).bind(memberId, account.phone, account.uid, account.vip_level || null, account.screenshot_url || null).run();
          platformAccounts.push({ id: accountResult.meta.last_row_id, platform: 'dianping', phone: account.phone, uid: account.uid, vip_level: account.vip_level || null, screenshot_url: account.screenshot_url || null, status: 'active' });
        }
        return json({ member_id: memberId, member_code: String(memberId).padStart(3, '0'), recovery_code: recoveryCode, platform_accounts: platformAccounts });
      }

      if (request.method === 'POST' && path === '/api/members/recover') {
        const input = await body(request);
        const memberCode = String(input.member_code || '').trim();
        const numericMemberCode = /^\d+$/.test(memberCode) ? String(Number(memberCode)) : memberCode;
        const member = await env.DB.prepare(
          'SELECT id, member_code, wechat_id FROM members WHERE (member_code = ? OR member_code = ?) AND recovery_code = ? AND status = ?'
        ).bind(memberCode, numericMemberCode, String(input.recovery_code || '').toUpperCase(), 'active').first();
        if (!member) return json({ error: 'invalid_recovery_credentials' }, 401);
        const accounts = await env.DB.prepare('SELECT id, platform, phone, uid, vip_level, screenshot_url, status FROM platform_accounts WHERE member_id = ? ORDER BY id').bind(member.id).all();
        return json({ member, accounts: accounts.results });
      }

      const memberAccountsMatch = path.match(/^\/api\/members\/(\d+)\/accounts$/);
      if (memberAccountsMatch && (request.method === 'POST' || request.method === 'GET')) {
        const memberId = Number(memberAccountsMatch[1]);
        if (request.method === 'GET') {
          const accounts = await env.DB.prepare('SELECT id, platform, phone, uid, vip_level, screenshot_url, status FROM platform_accounts WHERE member_id = ? ORDER BY id').bind(memberId).all();
          return json({ accounts: accounts.results });
        }
        const input = await body(request);
        if (!input.phone || !input.uid) return json({ error: 'platform_phone_and_uid_required' }, 400);
        const result = await env.DB.prepare('INSERT INTO platform_accounts (member_id, phone, uid, vip_level, screenshot_url) VALUES (?, ?, ?, ?, ?)').bind(memberId, input.phone.trim(), input.uid.trim(), input.vip_level || null, input.screenshot_url || null).run();
        return json({ account: { id: result.meta.last_row_id, platform: 'dianping', phone: input.phone.trim(), uid: input.uid.trim(), vip_level: input.vip_level || null, screenshot_url: input.screenshot_url || null, status: 'active' } }, 201);
      }
      const memberAccountMatch = path.match(/^\/api\/members\/(\d+)\/accounts\/(\d+)$/);
      if (request.method === 'PUT' && memberAccountMatch) {
        const memberId = Number(memberAccountMatch[1]);
        const accountId = Number(memberAccountMatch[2]);
        const input = await body(request);
        if (!input.phone || !input.uid) return json({ error: 'platform_phone_and_uid_required' }, 400);
        const account = await env.DB.prepare('SELECT id FROM platform_accounts WHERE id = ? AND member_id = ?').bind(accountId, memberId).first();
        if (!account) return json({ error: 'platform_account_not_found' }, 404);
        await env.DB.prepare('UPDATE platform_accounts SET phone = ?, uid = ?, vip_level = ?, screenshot_url = ? WHERE id = ? AND member_id = ?').bind(input.phone.trim(), input.uid.trim(), input.vip_level || null, input.screenshot_url || null, accountId, memberId).run();
        return json({ success: true });
      }

      const registrationMatch = path.match(/^\/api\/tasks\/([^/]+)\/registrations$/);
      if (request.method === 'POST' && registrationMatch) {
        const input = await body(request);
        if (!input.member_id) return json({ error: 'member_id_required' }, 400);
        if (!Array.isArray(input.platform_account_ids) || !input.platform_account_ids.length) return json({ error: 'platform_account_ids_required' }, 400);
        const task = await env.DB.prepare('SELECT id FROM tasks WHERE task_code = ?').bind(registrationMatch[1]).first();
        if (!task) return json({ error: 'task_not_found' }, 404);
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

      if (request.method === 'GET' && path === '/api/admin/registrations') {
        const taskId = url.searchParams.get('task_id');
        const taskCode = url.searchParams.get('task_code');
        const query = `SELECT r.id, r.task_id, r.group_id, r.created_at,
          m.member_code, m.wechat_id, t.title,
          pa.id AS platform_account_id, pa.phone AS platform_phone, pa.uid AS platform_uid, pa.vip_level
          FROM task_registrations r
          JOIN members m ON m.id = r.member_id
          JOIN tasks t ON t.id = r.task_id
          LEFT JOIN registration_accounts ra ON ra.registration_id = r.id
          LEFT JOIN platform_accounts pa ON pa.id = ra.platform_account_id
          ${taskCode ? 'WHERE t.task_code = ?' : taskId ? 'WHERE r.task_id = ?' : ''}
          ORDER BY r.created_at DESC`;
        const result = taskCode ? await env.DB.prepare(query).bind(taskCode).all() : taskId ? await env.DB.prepare(query).bind(taskId).all() : await env.DB.prepare(query).all();
        return json({ registrations: result.results });
      }

      if (env.ASSETS) return env.ASSETS.fetch(path === '/admin' ? new Request(new URL('/admin.html', request.url), request) : request);
      return json({ error: 'not_found' }, 404);
    } catch (error) {
      return json({ error: 'internal_error', message: String(error.message || error) }, 500);
    }
  }
};
