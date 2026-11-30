-- 执行单：报名被选中后，按「任务 + 平台账号」生成，记录达人和账号做过哪些任务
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
