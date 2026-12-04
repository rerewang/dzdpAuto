// 图片素材：文件存 R2（绑定 MEDIA），D1 只存元数据（migrations/0031_packages_assets.sql）
// 对外地址 /media/{storage_key}，键随机不可猜测；只放给达人看的图片
import { json, body, text, optionalText, idList } from './common.js';

export const MAX_ASSET_BYTES = 5 * 1024 * 1024;
const ASSET_STATUSES = new Set(['active', 'disabled']);
const LABEL_MAX = 60;

// 门店和套餐的固定素材位；模板引用素材位时，展示任务门店或套餐在该位上的图片
export const ASSET_SLOTS = {
  shop_homepage: { owner: 'shop', label: '门店主页截图' },
  shop_location: { owner: 'shop', label: '门头/位置截图' },
  package_detail: { owner: 'package', label: '套餐截图' }
};
const DEFAULT_SLOT = { shop: 'shop_homepage', package: 'package_detail' };

// 所属对象是否存在且对当前管理员可见；返回 null 表示不可用
const OWNER_LOOKUP = {
  shop: (env, id) => env.DB.prepare('SELECT owner_admin_id, status, merged_into_id FROM shops WHERE id = ?').bind(id).first(),
  package: (env, id) => env.DB.prepare('SELECT s.owner_admin_id, s.status, s.merged_into_id FROM shop_packages p JOIN shops s ON s.id = p.shop_id WHERE p.id = ?').bind(id).first(),
  template: (env, id) => env.DB.prepare("SELECT owner_admin_id, 'active' AS status, NULL AS merged_into_id, scope FROM brief_templates WHERE id = ?").bind(id).first()
};
async function ownerVisible(env, ownerType, ownerId, admin, mode = 'edit') {
  const lookup = OWNER_LOOKUP[ownerType];
  if (!lookup || !Number.isInteger(ownerId) || ownerId <= 0) return false;
  const row = await lookup(env, ownerId).catch(() => null);
  if (!row || row.merged_into_id) return false;
  if (ownerType === 'template' && row.scope === 'global') return mode === 'use' || admin.isSuper;
  return admin.isSuper || Number(row.owner_admin_id) === Number(admin.id);
}

// 步骤里引用的具体图片：必须启用，且属于当前管理员能用的门店、套餐或模板
export async function assetsUsable(env, ids, admin) {
  const unique = [...new Set(ids.map(Number).filter(id => Number.isInteger(id) && id > 0))];
  if (!unique.length) return { ok: true };
  const { results } = await env.DB.prepare('SELECT id, owner_type, owner_id, status FROM assets WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(unique)).all();
  const byId = new Map(results.map(row => [row.id, row]));
  for (const id of unique) {
    const row = byId.get(id);
    if (!row || row.status !== 'active' || !await ownerVisible(env, row.owner_type, row.owner_id, admin, 'use')) return { error: 'invalid_asset_ref', asset_id: id };
  }
  return { ok: true };
}

export const assetUrl = key => `/media/${key}`;
export const assetView = asset => ({
  id: asset.id, url: assetUrl(asset.storage_key), owner_type: asset.owner_type, owner_id: asset.owner_id,
  slot: asset.slot || null, label: asset.label || '', sort: asset.sort, status: asset.status,
  content_type: asset.content_type, size: asset.size, created_at: asset.created_at
});

// 按所属对象批量取启用中的素材：返回 Map(owner_id -> [assetView])
export async function listAssets(env, ownerType, ownerIds) {
  const ids = JSON.parse(idList(ownerIds));
  const map = new Map(ids.map(id => [id, []]));
  if (!ids.length) return map;
  const { results } = await env.DB.prepare(`SELECT * FROM assets WHERE owner_type = ? AND status = 'active' AND owner_id IN (SELECT value FROM json_each(?))
    ORDER BY sort, id`).bind(ownerType, JSON.stringify(ids)).all();
  for (const asset of results) map.get(asset.owner_id)?.push(assetView(asset));
  return map;
}

// 只认文件头：JPEG / PNG / WebP，不信任客户端声明的类型
function sniffImage(bytes) {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length > 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)) return 'image/png';
  if (bytes.length > 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}
const hex = buffer => [...new Uint8Array(buffer)].map(x => x.toString(16).padStart(2, '0')).join('');
function decodeBase64(value) {
  const raw = String(value || '').replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  if (!raw || raw.length > Math.ceil(MAX_ASSET_BYTES / 3) * 4 + 4) return null;
  try {
    const binary = atob(raw);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

async function readUpload(request) {
  const type = request.headers.get('content-type') || '';
  if (type.startsWith('multipart/form-data')) {
    let form;
    try { form = await request.formData(); } catch { return { error: 'invalid_asset_type' }; }
    const file = form.get('file');
    if (!file || typeof file === 'string') return { error: 'invalid_asset_type' };
    if (file.size > MAX_ASSET_BYTES) return { error: 'asset_too_large' };
    const fields = Object.fromEntries([...form.entries()].filter(([, value]) => typeof value === 'string'));
    return { bytes: new Uint8Array(await file.arrayBuffer()), fields };
  }
  const input = await body(request);
  if (typeof input.data_base64 === 'string' && input.data_base64.length > Math.ceil(MAX_ASSET_BYTES / 3) * 4 + 64) return { error: 'asset_too_large' };
  const bytes = decodeBase64(input.data_base64);
  if (!bytes) return { error: 'invalid_asset_type' };
  return { bytes, fields: input };
}

// 新上传或改素材位时校验：素材位必须属于所属类型
function readSlot(ownerType, raw) {
  if (ownerType === 'template') return { slot: null };
  const slot = optionalText(raw) || DEFAULT_SLOT[ownerType];
  if (ASSET_SLOTS[slot]?.owner !== ownerType) return { error: 'invalid_asset_slot' };
  return { slot };
}

export async function handleMedia(request, env, path) {
  const key = path.slice('/media/'.length);
  if (!/^[a-f0-9]{32}$/.test(key) || !env.MEDIA || !['GET', 'HEAD'].includes(request.method)) return new Response('Not found', { status: 404 });
  const asset = await env.DB.prepare("SELECT content_type FROM assets WHERE storage_key = ? AND status = 'active'").bind(key).first().catch(() => null);
  if (!asset) return new Response('Not found', { status: 404 });
  const object = await env.MEDIA.get(key);
  if (!object) return new Response('Not found', { status: 404 });
  return new Response(request.method === 'HEAD' ? null : object.body, { headers: {
    'content-type': asset.content_type,
    'cache-control': 'public, max-age=86400',
    'x-content-type-options': 'nosniff'
  } });
}

// 调用前须已执行 ensureShops（会连带建 assets 表）
export async function handleAssetRoutes(request, env, url, path, admin) {
  if (path === '/api/admin/assets' && request.method === 'GET') {
    const ownerType = text(url.searchParams.get('owner_type'));
    const ownerId = Number(url.searchParams.get('owner_id'));
    if (!await ownerVisible(env, ownerType, ownerId, admin)) return json({ error: 'invalid_asset_owner' }, 400);
    const all = url.searchParams.get('status') === 'all';
    const { results } = await env.DB.prepare(`SELECT * FROM assets WHERE owner_type = ? AND owner_id = ?${all ? '' : " AND status = 'active'"} ORDER BY sort, id`).bind(ownerType, ownerId).all();
    return json({ assets: results.map(assetView) });
  }

  if (path === '/api/admin/assets' && request.method === 'POST') {
    const upload = await readUpload(request);
    if (upload.error) return json({ error: upload.error }, 400);
    const { bytes, fields } = upload;
    if (bytes.length > MAX_ASSET_BYTES) return json({ error: 'asset_too_large' }, 400);
    const contentType = sniffImage(bytes);
    if (!contentType) return json({ error: 'invalid_asset_type' }, 400);
    const ownerType = text(fields.owner_type);
    const ownerId = Number(fields.owner_id);
    if (!await ownerVisible(env, ownerType, ownerId, admin)) return json({ error: 'invalid_asset_owner' }, 400);
    const slot = readSlot(ownerType, fields.slot);
    if (slot.error) return json({ error: slot.error }, 400);
    const label = optionalText(fields.label);
    if (label && label.length > LABEL_MAX) return json({ error: 'asset_field_too_long', field: 'label' }, 400);
    const sha256 = hex(await crypto.subtle.digest('SHA-256', bytes));
    const same = await env.DB.prepare("SELECT * FROM assets WHERE owner_type = ? AND owner_id = ? AND sha256 = ? AND status = 'active' LIMIT 1").bind(ownerType, ownerId, sha256).first();
    if (same) return json({ asset: assetView(same), existing: true });
    if (!env.MEDIA) return json({ error: 'media_not_configured' }, 503);
    const key = hex(crypto.getRandomValues(new Uint8Array(16)));
    await env.MEDIA.put(key, bytes, { httpMetadata: { contentType } });
    const last = await env.DB.prepare('SELECT COALESCE(MAX(sort), 0) AS n FROM assets WHERE owner_type = ? AND owner_id = ?').bind(ownerType, ownerId).first();
    const result = await env.DB.prepare('INSERT INTO assets (storage_key, content_type, size, sha256, owner_type, owner_id, slot, label, sort, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(key, contentType, bytes.length, sha256, ownerType, ownerId, slot.slot, label, Number(last?.n || 0) + 1, admin.id).run();
    const asset = await env.DB.prepare('SELECT * FROM assets WHERE id = ?').bind(result.meta.last_row_id).first();
    return json({ asset: assetView(asset) }, 201);
  }

  const match = path.match(/^\/api\/admin\/assets\/(\d+)$/);
  if (match && request.method === 'PUT') {
    const asset = await env.DB.prepare('SELECT * FROM assets WHERE id = ?').bind(Number(match[1])).first();
    if (!asset || !await ownerVisible(env, asset.owner_type, asset.owner_id, admin)) return json({ error: 'asset_not_found' }, 404);
    const input = await body(request);
    const next = {};
    if (input.label !== undefined) {
      const label = optionalText(input.label);
      if (label && label.length > LABEL_MAX) return json({ error: 'asset_field_too_long', field: 'label' }, 400);
      next.label = label;
    }
    if (input.slot !== undefined) {
      const slot = readSlot(asset.owner_type, input.slot);
      if (slot.error) return json({ error: slot.error }, 400);
      next.slot = slot.slot;
    }
    if (input.sort !== undefined) {
      const sort = Number(input.sort);
      if (!Number.isInteger(sort) || sort < 0 || sort > 10000) return json({ error: 'invalid_asset_sort' }, 400);
      next.sort = sort;
    }
    if (input.status !== undefined) {
      if (!ASSET_STATUSES.has(text(input.status))) return json({ error: 'invalid_status' }, 400);
      next.status = text(input.status);
    }
    const keys = Object.keys(next);
    if (keys.length) {
      await env.DB.prepare(`UPDATE assets SET ${keys.map(key => `${key} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(...keys.map(key => next[key]), asset.id).run();
    }
    return json({ asset: assetView(await env.DB.prepare('SELECT * FROM assets WHERE id = ?').bind(asset.id).first()) });
  }
  return null;
}
