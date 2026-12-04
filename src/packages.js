// 门店套餐（migrations/0031_packages_assets.sql）：套餐挂在门店下，可见范围跟随门店
import { json, body, text, optionalText, parseAmountCents, centsToYuan } from './common.js';
import { listAssets } from './assets.js';

let packagesReady = false;
// CI 只部署代码不跑迁移：这里幂等建套餐和素材两张表（tasks.package_id 由 ensureTaskShopColumns 补）
export async function ensurePackages(env) {
  if (packagesReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS shop_packages (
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
    )`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS shop_packages_shop_id ON shop_packages(shop_id)'),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS assets (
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
    )`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS assets_owner ON assets(owner_type, owner_id)')
  ]);
  packagesReady = true;
}

const PACKAGE_LIMITS = { name: 100, note: 500, dianping_deal_id: 64 };
const PACKAGE_STATUSES = new Set(['active', 'disabled']);
const DEAL_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const truthy = value => [true, 1, '1', 'true'].includes(value);

const PACKAGE_SELECT = `SELECT p.id, p.shop_id, p.name, p.price, p.voucher_required, p.dianping_deal_id, p.note, p.status, p.created_at, p.updated_at,
  (SELECT COUNT(*) FROM tasks t WHERE t.package_id = p.id) AS task_count
  FROM shop_packages p`;
const packageView = (row, assets = []) => ({ ...row, price: centsToYuan(row.price), voucher_required: Boolean(row.voucher_required), assets });

// 新建时 previous 为空；修改时只改传入的字段
function readPackageForm(input, previous = null) {
  const has = key => input[key] !== undefined;
  const fields = previous ? {} : { price: null, voucher_required: 0, dianping_deal_id: null, note: null, status: 'active' };
  if (!previous || has('name')) {
    const name = text(input.name);
    if (!name) return { error: 'package_name_required' };
    if (name.length > PACKAGE_LIMITS.name) return { error: 'package_field_too_long', field: 'name' };
    fields.name = name;
  }
  if (has('price')) {
    const raw = typeof input.price === 'string' ? input.price.trim() : input.price;
    if (raw === null || raw === '') fields.price = null;
    else {
      const cents = parseAmountCents(raw);
      if (cents === null) return { error: 'invalid_price' };
      fields.price = cents;
    }
  }
  if (has('voucher_required')) fields.voucher_required = truthy(input.voucher_required) ? 1 : 0;
  if (has('dianping_deal_id')) {
    const deal = optionalText(input.dianping_deal_id);
    if (deal && (deal.length > PACKAGE_LIMITS.dianping_deal_id || !DEAL_ID_PATTERN.test(deal))) return { error: 'invalid_dianping_deal_id' };
    fields.dianping_deal_id = deal;
  }
  if (has('note')) {
    const note = optionalText(input.note);
    if (note && note.length > PACKAGE_LIMITS.note) return { error: 'package_field_too_long', field: 'note' };
    fields.note = note;
  }
  if (has('status')) {
    if (!PACKAGE_STATUSES.has(text(input.status))) return { error: 'invalid_status' };
    fields.status = text(input.status);
  }
  return { fields };
}

const findActiveByName = (env, shopId, name) =>
  env.DB.prepare("SELECT id, voucher_required FROM shop_packages WHERE shop_id = ? AND name = ? AND status = 'active' ORDER BY id LIMIT 1").bind(shopId, name).first();

export async function listPackages(env, shopId, status = null) {
  const where = ['p.shop_id = ?'], params = [shopId];
  if (status) { where.push('p.status = ?'); params.push(status); }
  const { results } = await env.DB.prepare(`${PACKAGE_SELECT} WHERE ${where.join(' AND ')} ORDER BY p.status = 'active' DESC, p.id`).bind(...params).all();
  const assets = await listAssets(env, 'package', results.map(row => row.id));
  return results.map(row => packageView(row, assets.get(row.id) || []));
}

async function insertPackage(env, shopId, f) {
  const result = await env.DB.prepare('INSERT INTO shop_packages (shop_id, name, price, voucher_required, dianping_deal_id, note, status) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(shopId, f.name, f.price, f.voucher_required, f.dianping_deal_id, f.note, f.status).run();
  return result.meta.last_row_id;
}

// 合并门店「转为套餐」时用：门店下同名启用套餐复用，否则新建
export async function findOrCreatePackage(env, shopId, name, voucherRequired = 0) {
  const existing = await findActiveByName(env, shopId, name);
  if (existing) return existing.id;
  return insertPackage(env, shopId, { name, price: null, voucher_required: voucherRequired ? 1 : 0, dianping_deal_id: null, note: null, status: 'active' });
}

// 任务表单里的套餐：package 传名称（门店下同名复用，没有就新建），package_id 传 ID，都不传时沿用原套餐（换了门店则清空）
// 返回 { package_id, voucher_required }；voucher_required 只在套餐有变化时给出，供任务默认买券使用
export async function resolveTaskPackage(env, input, shopId, existing = null) {
  const previous = existing?.package_id ?? null;
  const shopChanged = existing && Number(shopId || 0) !== Number(existing.shop_id || 0);
  if (input.package !== undefined) {
    const name = optionalText(input.package);
    if (!name) return { package_id: null };
    if (!shopId) return { error: 'package_requires_shop' };
    if (name.length > PACKAGE_LIMITS.name) return { error: 'package_field_too_long', field: 'package' };
    const hit = await findActiveByName(env, shopId, name);
    if (hit) return { package_id: hit.id, voucher_required: hit.id === previous ? undefined : hit.voucher_required };
    const voucher = input.voucher_default === undefined ? 0 : (truthy(input.voucher_default) ? 1 : 0);
    const id = await insertPackage(env, shopId, { name, price: null, voucher_required: voucher, dianping_deal_id: null, note: null, status: 'active' });
    return { package_id: id, voucher_required: voucher, created: true };
  }
  if (input.package_id !== undefined) {
    const raw = input.package_id;
    if (raw === null || raw === '' || Number(raw) === 0) return { package_id: null };
    const id = Number(raw);
    if (!Number.isInteger(id) || id < 0) return { error: 'invalid_package' };
    const row = await env.DB.prepare('SELECT id, shop_id, status, voucher_required FROM shop_packages WHERE id = ?').bind(id).first();
    if (!row || Number(row.shop_id) !== Number(shopId) || (row.status !== 'active' && id !== Number(previous))) return { error: 'invalid_package' };
    return { package_id: id, voucher_required: id === Number(previous) ? undefined : row.voucher_required };
  }
  if (shopChanged && previous) return { package_id: null };
  return {};
}

async function visibleShop(env, shopId, admin) {
  const shop = await env.DB.prepare('SELECT id, owner_admin_id, status, merged_into_id FROM shops WHERE id = ?').bind(shopId).first();
  if (!shop || !(admin.isSuper || Number(shop.owner_admin_id) === Number(admin.id))) return null;
  return shop;
}
const formError = form => json({ error: form.error, ...(form.field ? { field: form.field } : {}) }, 400);

// 调用前须已执行 ensureShops（会连带 ensurePackages）
export async function handlePackageRoutes(request, env, url, path, admin) {
  const shopMatch = path.match(/^\/api\/admin\/shops\/(\d+)\/packages$/);
  if (shopMatch) {
    const shop = await visibleShop(env, Number(shopMatch[1]), admin);
    if (!shop) return json({ error: 'shop_not_found' }, 404);
    if (request.method === 'GET') {
      const status = url.searchParams.get('status');
      if (status && !PACKAGE_STATUSES.has(status)) return json({ error: 'invalid_status' }, 400);
      return json({ packages: await listPackages(env, shop.id, status) });
    }
    if (request.method === 'POST') {
      if (shop.status !== 'active' || shop.merged_into_id) return json({ error: 'invalid_shop' }, 400);
      const form = readPackageForm(await body(request));
      if (form.error) return formError(form);
      const existing = await findActiveByName(env, shop.id, form.fields.name);
      if (existing) return json({ error: 'package_exists', package_id: existing.id }, 409);
      const id = await insertPackage(env, shop.id, form.fields);
      const row = await env.DB.prepare(`${PACKAGE_SELECT} WHERE p.id = ?`).bind(id).first();
      return json({ package: packageView(row) }, 201);
    }
    return null;
  }

  const match = path.match(/^\/api\/admin\/packages\/(\d+)$/);
  if (!match) return null;
  const row = await env.DB.prepare(`${PACKAGE_SELECT} WHERE p.id = ?`).bind(Number(match[1])).first();
  if (!row || !await visibleShop(env, row.shop_id, admin)) return json({ error: 'package_not_found' }, 404);
  const assetsOf = async id => (await listAssets(env, 'package', [id])).get(id) || [];
  if (request.method === 'GET') return json({ package: packageView(row, await assetsOf(row.id)) });
  if (request.method === 'PUT') {
    const form = readPackageForm(await body(request), row);
    if (form.error) return formError(form);
    const f = form.fields;
    if (f.name && f.name !== row.name && (f.status ?? row.status) === 'active') {
      const existing = await findActiveByName(env, row.shop_id, f.name);
      if (existing && existing.id !== row.id) return json({ error: 'package_exists', package_id: existing.id }, 409);
    }
    const keys = Object.keys(f);
    if (keys.length) {
      await env.DB.prepare(`UPDATE shop_packages SET ${keys.map(key => `${key} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(...keys.map(key => f[key]), row.id).run();
    }
    const fresh = await env.DB.prepare(`${PACKAGE_SELECT} WHERE p.id = ?`).bind(row.id).first();
    return json({ package: packageView(fresh, await assetsOf(row.id)) });
  }
  return null;
}
