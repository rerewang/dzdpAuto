PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_code TEXT NOT NULL UNIQUE,
  recovery_code TEXT NOT NULL UNIQUE,
  wechat_id TEXT NOT NULL,
  contact_phone TEXT,
  wechat_nickname TEXT,
  activity_area TEXT,
  settlement_qr_url TEXT,
  invited_by_member_id INTEGER,
  created_by_admin_id INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (invited_by_member_id) REFERENCES members(id)
);

CREATE UNIQUE INDEX IF NOT EXISTS members_wechat_id_unique ON members(wechat_id);
CREATE UNIQUE INDEX IF NOT EXISTS members_contact_phone_unique ON members(contact_phone) WHERE contact_phone IS NOT NULL AND contact_phone <> '';
CREATE INDEX IF NOT EXISTS members_invited_by_member_id ON members(invited_by_member_id);
CREATE INDEX IF NOT EXISTS members_created_by_admin_id ON members(created_by_admin_id);

CREATE TABLE IF NOT EXISTS platform_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL,
  platform TEXT NOT NULL DEFAULT 'dianping',
  nickname TEXT,
  check_report TEXT,
  checked_at TEXT,
  phone TEXT NOT NULL,
  phone_tail TEXT,
  uid TEXT NOT NULL,
  vip_level TEXT,
  meituan_level TEXT,
  meituan_nickname TEXT,
  screenshot_url TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  review_status TEXT NOT NULL DEFAULT 'approved',
  review_snapshot TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (member_id) REFERENCES members(id)
);

-- 完整 11 位手机号在同一平台内唯一；只登记后 4 位时 phone 存这 4 位，不参与唯一约束
CREATE UNIQUE INDEX IF NOT EXISTS platform_accounts_phone_unique ON platform_accounts(platform, phone) WHERE length(phone) = 11;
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
  task_steps TEXT NOT NULL DEFAULT '[]',
  brief_body TEXT,
  plaza_visible INTEGER NOT NULL DEFAULT 0,
  shop_id INTEGER,
  voucher_default INTEGER NOT NULL DEFAULT 0,
  settle_amount INTEGER,
  headcount INTEGER,
  quota_cadence TEXT,
  package_id INTEGER REFERENCES shop_packages(id),
  brief_template_id INTEGER,
  brief_template_version INTEGER,
  copy_outline_only INTEGER NOT NULL DEFAULT 0,
  copy_image_count INTEGER,
  owner_admin_id INTEGER,
  assignee_admin_id INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (owner_admin_id) REFERENCES admins(id),
  FOREIGN KEY (assignee_admin_id) REFERENCES admins(id),
  FOREIGN KEY (shop_id) REFERENCES shops(id)
);

CREATE INDEX IF NOT EXISTS tasks_owner_admin_id ON tasks(owner_admin_id);
CREATE INDEX IF NOT EXISTS tasks_assignee_admin_id ON tasks(assignee_admin_id);

-- 门店库：行业配置保存在 app_settings（key industry_options）
CREATE TABLE IF NOT EXISTS shops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  dianping_shop_id TEXT,
  industry_id TEXT,
  address TEXT,
  owner_admin_id INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  merchant_id INTEGER REFERENCES merchants(id),
  merged_into_id INTEGER REFERENCES shops(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (owner_admin_id) REFERENCES admins(id)
);

CREATE INDEX IF NOT EXISTS shops_owner_admin_id ON shops(owner_admin_id);
CREATE INDEX IF NOT EXISTS shops_dianping_shop_id ON shops(dianping_shop_id);
CREATE INDEX IF NOT EXISTS shops_merchant_id ON shops(merchant_id);

-- 老板（商家）：互斥表示同一账号不能评同老板的多家门店；冷却期为空表示同一家店永不重复
CREATE TABLE IF NOT EXISTS merchants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  contact TEXT,
  note TEXT,
  exclusive_shops INTEGER NOT NULL DEFAULT 0,
  cooldown_days INTEGER,
  owner_admin_id INTEGER REFERENCES admins(id),
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS merchants_owner_admin_id ON merchants(owner_admin_id);

-- 门店套餐：价格按分保存；是否买券决定任务的默认买券设置
CREATE TABLE IF NOT EXISTS shop_packages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  name TEXT NOT NULL,
  price INTEGER,
  voucher_required INTEGER NOT NULL DEFAULT 0,
  dianping_deal_id TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS shop_packages_shop_id ON shop_packages(shop_id);

-- 图片素材：文件在 R2（键不可猜测），这里只存元数据；owner_type 为 shop / package / template
CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  storage_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  owner_type TEXT NOT NULL,
  owner_id INTEGER NOT NULL,
  slot TEXT,
  label TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  uploaded_by INTEGER REFERENCES admins(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS assets_owner ON assets(owner_type, owner_id);

-- 执行说明模板：steps 为 JSON。global 所有运营可用，private 仅创建者可用
CREATE TABLE IF NOT EXISTS brief_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  task_type TEXT,
  steps TEXT NOT NULL DEFAULT '[]',
  body TEXT,
  scope TEXT NOT NULL DEFAULT 'private',
  version INTEGER NOT NULL DEFAULT 1,
  owner_admin_id INTEGER REFERENCES admins(id),
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS brief_templates_owner ON brief_templates(owner_admin_id, status);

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
CREATE INDEX IF NOT EXISTS task_registrations_member_id ON task_registrations(member_id);
CREATE INDEX IF NOT EXISTS registration_accounts_platform_account_id ON registration_accounts(platform_account_id);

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

CREATE TABLE IF NOT EXISTS admin_api_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_used_at TEXT,
  revoked_at TEXT,
  FOREIGN KEY (admin_id) REFERENCES admins(id)
);

CREATE INDEX IF NOT EXISTS idx_admin_api_tokens_admin ON admin_api_tokens(admin_id);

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
  -- 取消原因：flaked 达人鸽了，operator 我们取消。待执行和已完成为空；旧的已取消也是空
  cancel_reason TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT,
  -- 是否买券（线上任务决定是否有「核销」步骤），默认取任务的 voucher_default
  voucher_required INTEGER NOT NULL DEFAULT 0,
  -- 当前步骤快照：dispatch/prepare/redeem/visit/review/accept/settle，全部完成为 done
  current_step TEXT,
  -- 结算金额（分）、结算备注、结算日期（北京时间 YYYY-MM-DD）
  settle_amount INTEGER,
  settle_note TEXT,
  settled_on TEXT,
  -- 发评文案快照。copy_id 指向 task_copies；copied_at 有值表示已经复制给达人
  copy_id INTEGER,
  copy_text TEXT,
  copied_at TEXT,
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
CREATE INDEX IF NOT EXISTS execution_orders_platform_account_id ON execution_orders(platform_account_id);

-- 任务上的发评文案。order_id 为空表示还没分给执行单
CREATE TABLE IF NOT EXISTS task_copies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  body TEXT NOT NULL,
  order_id INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (task_id) REFERENCES tasks(id),
  FOREIGN KEY (order_id) REFERENCES execution_orders(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS task_copies_task_id ON task_copies(task_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS task_copies_order ON task_copies(order_id) WHERE order_id IS NOT NULL;

-- 执行步骤：每张执行单每个步骤一行。done_on 为完成日期，merged_into 表示被一次推进跨过（并入某步骤），
-- done_batch 标记同一次推进写入的步骤，撤销时整批清除
CREATE TABLE IF NOT EXISTS execution_steps (
  order_id INTEGER NOT NULL,
  step TEXT NOT NULL,
  planned_date TEXT,
  done_on TEXT,
  merged_into TEXT,
  done_batch TEXT,
  updated_by INTEGER,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (order_id, step),
  FOREIGN KEY (order_id) REFERENCES execution_orders(id)
);
CREATE INDEX IF NOT EXISTS execution_steps_planned_date ON execution_steps(planned_date);

-- Agent 账号检查：运行记录、交给采集插件的抓页任务、交给 Codex 的判断任务、检查历史、采集插件令牌

CREATE TABLE IF NOT EXISTS agent_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent TEXT NOT NULL,
  subject_type TEXT NOT NULL,
  subject_id INTEGER NOT NULL,
  trigger TEXT NOT NULL,
  triggered_by INTEGER,
  status TEXT NOT NULL,
  step TEXT,
  context_json TEXT,
  output_json TEXT,
  decision TEXT,
  error TEXT,
  error_detail TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS agent_runs_subject ON agent_runs(subject_type, subject_id);
CREATE INDEX IF NOT EXISTS agent_runs_status ON agent_runs(status);
CREATE INDEX IF NOT EXISTS agent_runs_created ON agent_runs(created_at);

CREATE TABLE IF NOT EXISTS browser_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  purpose TEXT NOT NULL,
  url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  runner_id INTEGER,
  claimed_at TEXT,
  finished_at TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (run_id) REFERENCES agent_runs(id)
);
CREATE INDEX IF NOT EXISTS browser_jobs_status ON browser_jobs(status);
CREATE INDEX IF NOT EXISTS browser_jobs_run ON browser_jobs(run_id);

CREATE TABLE IF NOT EXISTS llm_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  input_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  executor TEXT,
  claimed_by INTEGER,
  claimed_at TEXT,
  finished_at TEXT,
  result_json TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (run_id) REFERENCES agent_runs(id)
);
CREATE INDEX IF NOT EXISTS llm_jobs_status ON llm_jobs(status);
CREATE INDEX IF NOT EXISTS llm_jobs_run ON llm_jobs(run_id);

CREATE TABLE IF NOT EXISTS account_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform_account_id INTEGER NOT NULL,
  run_id INTEGER,
  decision TEXT NOT NULL,
  risk_points INTEGER,
  confidence TEXT,
  report_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS account_checks_account ON account_checks(platform_account_id, id);

CREATE TABLE IF NOT EXISTS agent_runners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at TEXT,
  version TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS agent_conversations (
  id TEXT PRIMARY KEY,
  admin_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS agent_conversations_admin ON agent_conversations(admin_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS agent_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  steps_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS agent_messages_conversation ON agent_messages(conversation_id, id);

CREATE TABLE IF NOT EXISTS admin_assistants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  principal_admin_id INTEGER NOT NULL REFERENCES admins(id),
  assistant_admin_id INTEGER NOT NULL UNIQUE REFERENCES admins(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS admin_assistants_principal ON admin_assistants(principal_admin_id);

CREATE TABLE IF NOT EXISTS operator_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id INTEGER NOT NULL,
  body TEXT NOT NULL,
  shop_id INTEGER,
  task_id INTEGER,
  due_on TEXT NOT NULL,
  done_on TEXT,
  assignee_admin_id INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (admin_id) REFERENCES admins(id),
  FOREIGN KEY (assignee_admin_id) REFERENCES admins(id)
);
CREATE INDEX IF NOT EXISTS operator_notes_admin_due ON operator_notes(admin_id, due_on);
CREATE INDEX IF NOT EXISTS operator_notes_assignee_due ON operator_notes(assignee_admin_id, due_on);

CREATE TABLE IF NOT EXISTS task_intents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id INTEGER NOT NULL,
  task_id INTEGER,
  shop_id INTEGER,
  member_id INTEGER,
  who_text TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (admin_id) REFERENCES admins(id)
);
CREATE INDEX IF NOT EXISTS task_intents_task_status ON task_intents(task_id, status);
CREATE INDEX IF NOT EXISTS task_intents_shop_status ON task_intents(shop_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS task_intents_open_member
  ON task_intents(task_id, member_id) WHERE status = 'open' AND member_id IS NOT NULL AND task_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS task_intents_open_who
  ON task_intents(task_id, who_text) WHERE status = 'open' AND member_id IS NULL AND task_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS member_identity_groups (
  id INTEGER PRIMARY KEY,
  note TEXT,
  created_by_admin_id INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS member_identity_members (
  group_id INTEGER NOT NULL,
  member_id INTEGER NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_identity_members_group ON member_identity_members(group_id);

-- 运营知识库。正文在 D1；语义检索由 Cloudflare AI Search 承担（migrations/0039_knowledge.sql）
CREATE TABLE IF NOT EXISTS knowledge_docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL,
  owner_admin_id INTEGER,
  kind TEXT NOT NULL,
  source_type TEXT,
  source_id TEXT,
  source_ref TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  content_hash TEXT,
  item_key TEXT,
  index_status TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS knowledge_docs_source
ON knowledge_docs(source_type, source_id) WHERE source_type IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS knowledge_docs_global_title
ON knowledge_docs(title) WHERE kind = 'article' AND scope = 'global' AND status = 'active';

CREATE UNIQUE INDEX IF NOT EXISTS knowledge_docs_private_title
ON knowledge_docs(owner_admin_id, title) WHERE kind = 'article' AND scope = 'private' AND status = 'active';

CREATE INDEX IF NOT EXISTS knowledge_docs_owner ON knowledge_docs(owner_admin_id, status);

CREATE TABLE IF NOT EXISTS knowledge_usage (
  month TEXT PRIMARY KEY,
  queries INTEGER NOT NULL DEFAULT 0
);
