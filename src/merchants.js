// 老板（商家）：migrations/0030_merchants.sql
// 老板按归属运营隔离；门店只能挂到同一归属运营的老板下
import { json, body, text, optionalText, idList } from './common.js';

let merchantsReady = false;
// CI 只部署代码不跑迁移：这里幂等建表，并给 shops 补老板和合并去向两列（调用前 shops 表必须已存在）
export async function ensureMerchants(env) {
  if (merchantsReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS merchants (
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
    )`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS merchants_owner_admin_id ON merchants(owner_admin_id)')
  ]);
  const cols = await env.DB.prepare('PRAGMA table_info(shops)').all();
  const names = new Set((cols.results || []).map(col => col.name));
  if (!names.has('merchant_id')) await env.DB.prepare('ALTER TABLE shops ADD COLUMN merchant_id INTEGER').run();
  if (!names.has('merged_into_id')) await env.DB.prepare('ALTER TABLE shops ADD COLUMN merged_into_id INTEGER').run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS shops_merchant_id ON shops(merchant_id)').run();
  merchantsReady = true;
}

const MERCHANT_LIMITS = { name: 100, contact: 100, note: 500 };
const MERCHANT_STATUSES = new Set(['active', 'disabled']);
const MAX_COOLDOWN_DAYS = 3650;
const MAX_ATTACH_SHOPS = 200;
const truthy = value => [true, 1, '1', 'true'].includes(value);

export const merchantVisibleTo = (merchant, admin) => admin.isSuper || Number(merchant.owner_admin_id) === Number(admin.id);

// 新建时 previous 为空，未传的字段取默认值；修改时只改请求里出现的字段
function readMerchantForm(input, previous = null) {
  const has = key => input[key] !== undefined;
  const fields = previous ? {} : { contact: null, note: null, exclusive_shops: 0, cooldown_days: null, status: 'active' };
  if (!previous || has('name')) {
    const name = text(input.name);
    if (!name) return { error: 'merchant_name_required' };
    if (name.length > MERCHANT_LIMITS.name) return { error: 'merchant_field_too_long', field: 'name' };
    fields.name = name;
  }
  for (const key of ['contact', 'note']) {
    if (!has(key)) continue;
    const value = optionalText(input[key]);
    if (value && value.length > MERCHANT_LIMITS[key]) return { error: 'merchant_field_too_long', field: key };
    fields[key] = value;
  }
  if (has('exclusive_shops')) fields.exclusive_shops = truthy(input.exclusive_shops) ? 1 : 0;
  if (has('cooldown_days')) {
    const raw = typeof input.cooldown_days === 'string' ? input.cooldown_days.trim() : input.cooldown_days;
    if (raw === null || raw === '') fields.cooldown_days = null;
    else {
      const days = Number(raw);
      if (!Number.isInteger(days) || days < 1 || days > MAX_COOLDOWN_DAYS) return { error: 'invalid_cooldown_days' };
      fields.cooldown_days = days;
    }
  }
  if (has('status')) {
    const status = text(input.status);
    if (!MERCHANT_STATUSES.has(status)) return { error: 'invalid_status' };
    fields.status = status;
  }
  return { fields };
}

const MERCHANT_SELECT = `SELECT m.id, m.name, m.contact, m.note, m.exclusive_shops, m.cooldown_days, m.status, m.owner_admin_id, m.created_at, m.updated_at,
  a.username AS owner_username, a.display_name AS owner_display_name,
  (SELECT COUNT(*) FROM shops s WHERE s.merchant_id = m.id AND s.merged_into_id IS NULL) AS shop_count,
  (SELECT COUNT(*) FROM tasks t JOIN shops s ON s.id = t.shop_id WHERE s.merchant_id = m.id) AS task_count
  FROM merchants m LEFT JOIN admins a ON a.id = m.owner_admin_id`;
export const merchantView = merchant => ({ ...merchant, exclusive_shops: Boolean(merchant.exclusive_shops) });

async function findActiveByName(env, name, ownerId) {
  return env.DB.prepare("SELECT id FROM merchants WHERE owner_admin_id = ? AND name = ? AND status = 'active' ORDER BY id LIMIT 1").bind(ownerId, name).first();
}

// 门店表单里的老板：merchant 传名称（同一归属运营下同名启用老板复用，否则新建），merchant_id 传 ID，都不传则保持不变
export async function resolveShopMerchant(env, input, ownerId, previous = null) {
  const keep = { merchant_id: previous?.merchant_id ?? null };
  if (input.merchant !== undefined) {
    const name = optionalText(typeof input.merchant === 'string' ? input.merchant.replace(/\u3000/g, ' ') : input.merchant);
    if (!name) return { merchant_id: null };
    if (name.length > MERCHANT_LIMITS.name) return { error: 'merchant_field_too_long', field: 'merchant' };
    if (previous?.merchant_id && previous.merchant_name === name) return keep;
    const existing = await findActiveByName(env, name, ownerId);
    if (existing) return { merchant_id: existing.id };
    const created = await env.DB.prepare('INSERT INTO merchants (name, owner_admin_id) VALUES (?, ?)').bind(name, ownerId).run();
    return { merchant_id: created.meta.last_row_id, created: true };
  }
  if (input.merchant_id !== undefined) {
    const raw = input.merchant_id;
    if (raw === null || raw === '' || Number(raw) === 0) return { merchant_id: null };
    const id = Number(raw);
    if (!Number.isInteger(id) || id < 0) return { error: 'invalid_merchant' };
    if (id === Number(previous?.merchant_id)) return keep;
    const merchant = await env.DB.prepare('SELECT id, owner_admin_id, status FROM merchants WHERE id = ?').bind(id).first();
    if (!merchant || merchant.status !== 'active' || Number(merchant.owner_admin_id) !== Number(ownerId)) return { error: 'invalid_merchant' };
    return { merchant_id: id };
  }
  return keep;
}

// 门店必须存在、未被合并、与老板同一归属运营，且当前管理员能看到
async function attachShops(env, merchant, shopIds, admin, detach) {
  const ids = JSON.parse(idList(shopIds));
  if (!ids.length || ids.length > MAX_ATTACH_SHOPS) return { error: 'invalid_shops' };
  const { results } = await env.DB.prepare('SELECT id, owner_admin_id, merchant_id, merged_into_id FROM shops WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all();
  const found = new Map(results.map(shop => [shop.id, shop]));
  const invalid = ids.filter(id => {
    const shop = found.get(id);
    if (!shop || shop.merged_into_id) return true;
    if (!admin.isSuper && Number(shop.owner_admin_id) !== Number(admin.id)) return true;
    return Number(shop.owner_admin_id) !== Number(merchant.owner_admin_id);
  });
  if (invalid.length) return { error: 'invalid_shops', shop_ids: invalid };
  const sql = detach
    ? 'UPDATE shops SET merchant_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE merchant_id = ? AND id IN (SELECT value FROM json_each(?))'
    : 'UPDATE shops SET merchant_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id IN (SELECT value FROM json_each(?))';
  const result = await env.DB.prepare(sql).bind(merchant.id, JSON.stringify(ids)).run();
  return { updated: result.meta.changes ?? ids.length };
}

async function merchantShops(env, merchantId) {
  const { results } = await env.DB.prepare(`SELECT s.id, s.name, s.dianping_shop_id, s.address, s.status,
    (SELECT COUNT(*) FROM tasks t WHERE t.shop_id = s.id) AS task_count
    FROM shops s WHERE s.merchant_id = ? AND s.merged_into_id IS NULL ORDER BY s.status = 'active' DESC, s.id DESC`).bind(merchantId).all();
  return results;
}

const formError = form => json({ error: form.error, ...(form.field ? { field: form.field } : {}) }, 400);

// 调用前须已执行 ensureShops（会连带 ensureMerchants）
export async function handleMerchantRoutes(request, env, url, path, admin) {
  if (path === '/api/admin/merchants' && request.method === 'GET') {
    const where = [], params = [];
    if (!admin.isSuper) { where.push('m.owner_admin_id = ?'); params.push(admin.id); }
    const status = url.searchParams.get('status');
    if (status) {
      if (!MERCHANT_STATUSES.has(status)) return json({ error: 'invalid_status' }, 400);
      where.push('m.status = ?'); params.push(status);
    }
    const { results } = await env.DB.prepare(`${MERCHANT_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY m.status = 'active' DESC, m.id DESC`).bind(...params).all();
    return json({ merchants: results.map(merchantView) });
  }

  if (path === '/api/admin/merchants' && request.method === 'POST') {
    const input = await body(request);
    const form = readMerchantForm(input);
    if (form.error) return formError(form);
    const f = form.fields;
    const existing = await findActiveByName(env, f.name, admin.id);
    if (existing) return json({ error: 'merchant_exists', merchant_id: existing.id }, 409);
    const result = await env.DB.prepare('INSERT INTO merchants (name, contact, note, exclusive_shops, cooldown_days, owner_admin_id, status) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(f.name, f.contact, f.note, f.exclusive_shops, f.cooldown_days, admin.id, f.status).run();
    const merchant = await env.DB.prepare(`${MERCHANT_SELECT} WHERE m.id = ?`).bind(result.meta.last_row_id).first();
    if (Array.isArray(input.shop_ids) && input.shop_ids.length) {
      const attached = await attachShops(env, merchant, input.shop_ids, admin, false);
      if (attached.error) return json({ error: attached.error, merchant_id: merchant.id, ...(attached.shop_ids ? { shop_ids: attached.shop_ids } : {}) }, 400);
    }
    const fresh = await env.DB.prepare(`${MERCHANT_SELECT} WHERE m.id = ?`).bind(merchant.id).first();
    return json({ merchant: merchantView(fresh), shops: await merchantShops(env, merchant.id) }, 201);
  }

  const match = path.match(/^\/api\/admin\/merchants\/(\d+)(\/shops)?$/);
  if (!match) return null;
  const merchant = await env.DB.prepare(`${MERCHANT_SELECT} WHERE m.id = ?`).bind(Number(match[1])).first();
  if (!merchant || !merchantVisibleTo(merchant, admin)) return json({ error: 'merchant_not_found' }, 404);

  if (match[2]) {
    if (request.method !== 'POST') return null;
    const input = await body(request);
    if (!Array.isArray(input.shop_ids)) return json({ error: 'invalid_shops' }, 400);
    const result = await attachShops(env, merchant, input.shop_ids, admin, truthy(input.detach));
    if (result.error) return json({ error: result.error, ...(result.shop_ids ? { shop_ids: result.shop_ids } : {}) }, 400);
    const fresh = await env.DB.prepare(`${MERCHANT_SELECT} WHERE m.id = ?`).bind(merchant.id).first();
    return json({ merchant: merchantView(fresh), shops: await merchantShops(env, merchant.id), updated: result.updated });
  }

  if (request.method === 'GET') return json({ merchant: merchantView(merchant), shops: await merchantShops(env, merchant.id) });

  if (request.method === 'PUT') {
    const form = readMerchantForm(await body(request), merchant);
    if (form.error) return formError(form);
    const f = form.fields;
    if (f.name && f.name !== merchant.name && (f.status ?? merchant.status) === 'active') {
      const existing = await findActiveByName(env, f.name, merchant.owner_admin_id);
      if (existing && existing.id !== merchant.id) return json({ error: 'merchant_exists', merchant_id: existing.id }, 409);
    }
    const keys = Object.keys(f);
    if (keys.length) {
      await env.DB.prepare(`UPDATE merchants SET ${keys.map(key => `${key} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
        .bind(...keys.map(key => f[key]), merchant.id).run();
    }
    const fresh = await env.DB.prepare(`${MERCHANT_SELECT} WHERE m.id = ?`).bind(merchant.id).first();
    return json({ merchant: merchantView(fresh), shops: await merchantShops(env, merchant.id) });
  }
  return null;
}
