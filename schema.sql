PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_code TEXT NOT NULL UNIQUE,
  recovery_code TEXT NOT NULL UNIQUE,
  wechat_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS members_wechat_id_unique ON members(wechat_id);

CREATE TABLE IF NOT EXISTS platform_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL,
  platform TEXT NOT NULL DEFAULT 'dianping',
  phone TEXT NOT NULL,
  uid TEXT NOT NULL,
  vip_level TEXT,
  meituan_level TEXT,
  screenshot_url TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  review_status TEXT NOT NULL DEFAULT 'approved',
  review_snapshot TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (member_id) REFERENCES members(id)
);

-- 同一平台内，手机号和 UID 都必须唯一（格式为 11 位数字，由接口校验）
CREATE UNIQUE INDEX IF NOT EXISTS platform_accounts_phone_unique ON platform_accounts(platform, phone);
CREATE UNIQUE INDEX IF NOT EXISTS platform_accounts_uid_unique ON platform_accounts(platform, uid);

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  internal_quote TEXT,
  task_type TEXT,
  requirement_ids TEXT,
  extra_requirements TEXT,
  visit_address TEXT,
  visit_time TEXT,
  free_text TEXT,
  shop_id INTEGER,
  voucher_default INTEGER NOT NULL DEFAULT 0,
  settle_amount INTEGER,
  owner_admin_id INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (owner_admin_id) REFERENCES admins(id),
  FOREIGN KEY (shop_id) REFERENCES shops(id)
);

CREATE INDEX IF NOT EXISTS tasks_owner_admin_id ON tasks(owner_admin_id);

-- 门店库：行业配置保存在 app_settings（key industry_options）
CREATE TABLE IF NOT EXISTS shops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  dianping_shop_id TEXT,
  industry_id TEXT,
  address TEXT,
  owner_admin_id INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (owner_admin_id) REFERENCES admins(id)
);

CREATE INDEX IF NOT EXISTS shops_owner_admin_id ON shops(owner_admin_id);
CREATE INDEX IF NOT EXISTS shops_dianping_shop_id ON shops(dianping_shop_id);

CREATE TABLE IF NOT EXISTS groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  owner_wechat_id TEXT,
  owner_admin_id INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (owner_admin_id) REFERENCES admins(id)
);

CREATE INDEX IF NOT EXISTS groups_owner_admin_id ON groups(owner_admin_id);

CREATE TABLE IF NOT EXISTS task_registrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  group_id INTEGER,
  member_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (task_id) REFERENCES tasks(id),
  FOREIGN KEY (group_id) REFERENCES groups(id),
  FOREIGN KEY (member_id) REFERENCES members(id)
);

CREATE TABLE IF NOT EXISTS registration_accounts (
  registration_id INTEGER NOT NULL,
  platform_account_id INTEGER NOT NULL,
  rejected_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (registration_id, platform_account_id),
  FOREIGN KEY (registration_id) REFERENCES task_registrations(id),
  FOREIGN KEY (platform_account_id) REFERENCES platform_accounts(id)
);

CREATE UNIQUE INDEX IF NOT EXISTS task_registration_unique
ON task_registrations (task_id, member_id, COALESCE(group_id, 0));

CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'operator',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS member_sessions (
  token TEXT PRIMARY KEY,
  member_id INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (member_id) REFERENCES members(id)
);

CREATE INDEX IF NOT EXISTS member_sessions_member_id ON member_sessions(member_id);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token TEXT PRIMARY KEY,
  admin_id INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  FOREIGN KEY (admin_id) REFERENCES admins(id)
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS execution_orders (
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
);

-- 同一任务、同一账号只允许存在一张未取消的执行单；取消后可以重新选中
CREATE UNIQUE INDEX IF NOT EXISTS execution_orders_active_unique
ON execution_orders(task_id, platform_account_id) WHERE status <> 'cancelled';
CREATE INDEX IF NOT EXISTS execution_orders_member_id ON execution_orders(member_id);
CREATE INDEX IF NOT EXISTS execution_orders_task_id ON execution_orders(task_id);
