import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const password = process.env.DZDP_ADMIN_PASSWORD;
if (!password) {
  console.error('请设置 DZDP_ADMIN_PASSWORD');
  process.exit(1);
}

const hash = createHash('sha256').update(password).digest('hex');
const remote = process.argv.includes('--remote');
const sql = `
INSERT INTO admins (username, display_name, password_hash, role, status)
VALUES ('e2e', '测试管理员', '${hash}', 'super_admin', 'active')
ON CONFLICT(username) DO UPDATE SET
  display_name = excluded.display_name,
  password_hash = excluded.password_hash,
  role = excluded.role,
  status = 'active';

INSERT INTO shops (name, dianping_shop_id, address, owner_admin_id, status)
SELECT '测试门店', 'seed-shop', '测试路 1 号', id, 'active' FROM admins WHERE username = 'e2e'
AND NOT EXISTS (SELECT 1 FROM shops WHERE dianping_shop_id = 'seed-shop');

INSERT INTO members (member_code, recovery_code, wechat_id, wechat_nickname, contact_phone, status)
SELECT '900', 'seed-e2e-recovery', 'wx_seed_e2e', '种子达人', '13800001000', 'active'
WHERE NOT EXISTS (SELECT 1 FROM members WHERE wechat_id = 'wx_seed_e2e');

INSERT INTO platform_accounts (member_id, platform, nickname, phone, phone_tail, uid, vip_level, review_status)
SELECT id, 'dianping', '种子昵称', '13800001001', '1001', '9000001001', 'V5', 'approved'
FROM members WHERE wechat_id = 'wx_seed_e2e'
AND NOT EXISTS (SELECT 1 FROM platform_accounts WHERE uid = '9000001001');

INSERT INTO tasks (task_code, title, content, task_type, free_text, shop_id, owner_admin_id, status)
SELECT 'SEED01', '测试环境示例任务', '测试环境示例任务', 'online', '测试环境示例任务', s.id, a.id, 'active'
FROM admins a, shops s
WHERE a.username = 'e2e' AND s.dianping_shop_id = 'seed-shop'
AND NOT EXISTS (SELECT 1 FROM tasks WHERE task_code = 'SEED01');

INSERT INTO task_registrations (task_id, member_id)
SELECT t.id, m.id FROM tasks t, members m
WHERE t.task_code = 'SEED01' AND m.wechat_id = 'wx_seed_e2e'
AND NOT EXISTS (
  SELECT 1 FROM task_registrations r WHERE r.task_id = t.id AND r.member_id = m.id
);

INSERT INTO registration_accounts (registration_id, platform_account_id)
SELECT r.id, p.id
FROM task_registrations r
JOIN tasks t ON t.id = r.task_id
JOIN members m ON m.id = r.member_id
JOIN platform_accounts p ON p.member_id = m.id AND p.uid = '9000001001'
WHERE t.task_code = 'SEED01'
AND NOT EXISTS (
  SELECT 1 FROM registration_accounts ra WHERE ra.registration_id = r.id AND ra.platform_account_id = p.id
);
`;

const file = join(mkdtempSync(join(tmpdir(), 'dzdp-seed-')), 'seed.sql');
writeFileSync(file, sql);
const args = ['--yes', 'wrangler@4.58.0', 'd1', 'execute', 'dzdp-auto-test', remote ? '--remote' : '--local', '--env', 'test', '--file', file];
if (!remote && process.env.D1_PERSIST_TO) args.push('--persist-to', process.env.D1_PERSIST_TO);
const result = spawnSync('npx', args, { encoding: 'utf8', cwd: process.cwd() });
if (result.status !== 0) {
  process.stderr.write(result.stderr || '');
  process.stderr.write(result.stdout || '');
  process.exit(result.status || 1);
}
console.log('seed-ok');
