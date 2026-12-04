-- 老板（商家）：一个老板可以有多家门店；门店合并后记录合并去向
-- CI 只部署代码不跑迁移，src/merchants.js 的 ensureMerchants 会幂等建表补列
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
ALTER TABLE shops ADD COLUMN merchant_id INTEGER REFERENCES merchants(id);
ALTER TABLE shops ADD COLUMN merged_into_id INTEGER REFERENCES shops(id);
CREATE INDEX IF NOT EXISTS shops_merchant_id ON shops(merchant_id);
