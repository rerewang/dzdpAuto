-- 门店库：任务关联门店，用于报名匹配时提示「评过本店」；行业配置保存在 app_settings（key industry_options）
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

-- 任务：关联门店、默认是否买券、达人结算价（单位：分）
ALTER TABLE tasks ADD COLUMN shop_id INTEGER;
ALTER TABLE tasks ADD COLUMN voucher_default INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN settle_amount INTEGER;
