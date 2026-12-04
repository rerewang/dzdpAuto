-- 门店套餐、后台上传的图片素材（文件在 R2，表里只存元数据），任务可选套餐
-- CI 只部署代码不跑迁移，src/packages.js 的 ensurePackages 会幂等建表补列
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

ALTER TABLE tasks ADD COLUMN package_id INTEGER REFERENCES shop_packages(id);
