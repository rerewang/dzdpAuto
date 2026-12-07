// 门店库与行业配置（migrations/0015_shops.sql）
import { json, body, text, optionalText, getSetting, setSetting, idList, parseAmountCents } from './common.js';
import { ensureMerchants, resolveShopMerchant, handleMerchantRoutes, merchantView } from './merchants.js';
import { ensurePackages, handlePackageRoutes, listPackages, findOrCreatePackage, resolveTaskPackage } from './packages.js';
import { listAssets, handleAssetRoutes } from './assets.js';

let shopsReady = false;
// CI 只部署代码不跑迁移：这里幂等建表
export async function ensureShops(env) {
  if (shopsReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS shops (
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
    )`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS shops_owner_admin_id ON shops(owner_admin_id)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS shops_dianping_shop_id ON shops(dianping_shop_id)')
  ]);
  await ensureMerchants(env);
  await ensurePackages(env);
  shopsReady = true;
}

// 任务上的门店、默认是否买券、达人结算价（分）
const TASK_SHOP_COLUMNS = [['shop_id', 'INTEGER'], ['voucher_default', 'INTEGER NOT NULL DEFAULT 0'], ['settle_amount', 'INTEGER'], ['package_id', 'INTEGER']];
let taskShopColumnsReady = false;
export async function ensureTaskShopColumns(env) {
  if (taskShopColumnsReady) return;
  await ensureShops(env);
  const cols = await env.DB.prepare('PRAGMA table_info(tasks)').all();
  const names = new Set((cols.results || []).map(col => col.name));
  for (const [name, type] of TASK_SHOP_COLUMNS) {
    if (!names.has(name)) await env.DB.prepare(`ALTER TABLE tasks ADD COLUMN ${name} ${type}`).run();
  }
  taskShopColumnsReady = true;
}

// 行业是扁平标签，保存在 app_settings。设门店时手填，同名复用，新名称追加为标签。
// frequency：daily 高频（短期内还会换着去，如餐饮），rare 低频（短期内不会再找第二家，如装修、律所）。
// 报名匹配只对低频打「30天同行业」；审号归类用同一份名称，见 dianping-account-safety/SKILL.md。
export const INDUSTRY_OPTIONS_KEY = 'industry_options';
const INDUSTRY_LABEL_MAX = 30;
const INDUSTRY_MAX_MAJORS = 200;
const INDUSTRY_MAX_CHILDREN = 60;
const tag = (id, label, frequency) => ({ id, label, enabled: true, frequency, children: [] });
const DEFAULT_INDUSTRIES = [
  tag('dining', '餐饮', 'daily'),
  tag('leisure', '休闲娱乐', 'daily'),
  tag('hotel', '酒店', 'daily'),
  tag('law', '律所', 'rare'),
  tag('training', '培训', 'rare'),
  tag('luxury_recycle', '奢侈品回收', 'rare'),
  tag('makeup', '化妆', 'rare'),
  tag('aquarium', '鱼缸清洗', 'rare'),
  tag('renovation', '装修', 'rare'),
  tag('aesthetic', '医美', 'rare'),
  tag('dental', '口腔', 'rare'),
  tag('hair', '美发', 'rare'),
  tag('nail', '美甲美睫', 'rare'),
  tag('spa', '美容SPA', 'rare'),
  tag('wedding', '婚庆', 'rare'),
  tag('photo', '摄影', 'rare'),
  tag('housekeeping', '家政', 'rare'),
  tag('repair', '维修', 'rare'),
  tag('moving', '搬家', 'rare'),
  tag('pet', '宠物', 'rare'),
  tag('fitness', '健身', 'rare'),
  tag('parenting', '亲子', 'rare'),
  tag('auto', '汽车服务', 'rare')
];
const NEW_INDUSTRY_IDS = new Set(DEFAULT_INDUSTRIES.map(item => item.id));
const DEFAULT_LABELS = new Map(DEFAULT_INDUSTRIES.map(item => [item.label, item.id]));
// 手填过的旧叫法，迁移时并进现用标签
const LABEL_ALIAS = new Map([
  ['二奢', 'luxury_recycle'], ['奢侈品', 'luxury_recycle'], ['律师', 'law'], ['律师事务所', 'law'],
  ['鱼缸', 'aquarium'], ['美食', 'dining'], ['火锅', 'dining'], ['咖啡', 'dining'], ['饮品', 'dining'],
  ['丽人', 'hair'], ['学习培训', 'training'], ['语言培训', 'training'], ['早教', 'training'], ['装修公司', 'renovation'],
  ['纹绣', 'makeup']
]);
// 旧的大众点评频道树。值是现在的标签；和现用 id 相同的项只用来认出旧树，不改门店上的 id
const LEGACY_REMAP = {
  food: 'dining', food_hotpot: 'dining', food_bbq: 'dining', food_chinese: 'dining', food_japanese_korean: 'dining', food_western: 'dining', food_seafood: 'dining', food_buffet: 'dining', food_snack: 'dining', food_cafe: 'dining', food_dessert: 'dining', food_drink: 'dining', food_other: 'dining',
  leisure: 'leisure', leisure_ktv: 'leisure', leisure_bar: 'leisure', leisure_massage: 'leisure', leisure_bath: 'leisure', leisure_escape: 'leisure', leisure_game: 'leisure', leisure_other: 'leisure',
  beauty: 'hair', beauty_hair: 'hair', beauty_nail: 'nail', beauty_spa: 'spa', beauty_makeup: 'makeup',
  medical: 'aesthetic', medical_skin: 'aesthetic', medical_aesthetic: 'aesthetic', medical_dental: 'dental',
  sports: 'fitness', sports_gym: 'fitness', sports_yoga: 'fitness', sports_dance: 'fitness', sports_ball: 'fitness',
  family: 'parenting', family_park: 'parenting', family_edu: 'training', family_photo: 'photo',
  life: 'housekeeping', life_pet: 'pet', life_photo: 'photo', life_home: 'housekeeping', life_repair: 'repair',
  hotel: 'hotel', hotel_hotel: 'hotel', hotel_bnb: 'hotel',
  wedding: 'wedding', wedding_photo: 'wedding', wedding_banquet: 'wedding',
  education: 'training', education_language: 'training', education_art: 'training', education_skill: 'training'
};
const isRetiredIndustryId = id => Object.prototype.hasOwnProperty.call(LEGACY_REMAP, id) && !NEW_INDUSTRY_IDS.has(id);

export function industryFrequency(item) {
  if (item?.frequency === 'daily' || item?.frequency === 'rare') return item.frequency;
  return NEW_INDUSTRY_IDS.has(item?.id) && DEFAULT_INDUSTRIES.find(row => row.id === item.id)?.frequency === 'daily' ? 'daily' : 'rare';
}

// 旧频道树换成现在的标签。美食下面手填的中类并进餐饮；其他手填标签保留，并按名称归并。
export function planIndustryMigration(config) {
  const majors = config?.majors || [];
  const retired = majors.some(major => isRetiredIndustryId(major.id) || (major.children || []).some(child => isRetiredIndustryId(child.id)));
  if (!retired) return null;
  const remaps = [];
  const extras = [];
  const seen = new Set();
  const keep = (id, label, enabled) => {
    if (!id || seen.has(id) || NEW_INDUSTRY_IDS.has(id)) return;
    seen.add(id);
    extras.push({ id, label: label || id, enabled: enabled !== false, frequency: 'rare', children: [] });
  };
  const visit = (node, foldTo) => {
    const id = typeof node?.id === 'string' ? node.id : '';
    const label = typeof node?.label === 'string' ? node.label.trim() : '';
    if (!id) return;
    if (Object.prototype.hasOwnProperty.call(LEGACY_REMAP, id)) {
      if (LEGACY_REMAP[id] !== id) remaps.push([id, LEGACY_REMAP[id]]);
      return;
    }
    const alias = LABEL_ALIAS.get(label) || DEFAULT_LABELS.get(label);
    if (alias && alias !== id) {
      remaps.push([id, alias]);
      return;
    }
    if (foldTo) {
      remaps.push([id, foldTo]);
      return;
    }
    keep(id, label, node.enabled);
  };
  for (const major of majors) {
    const fold = LEGACY_REMAP[major.id] === 'dining' ? 'dining' : null;
    visit(major, null);
    for (const child of major.children || []) visit(child, fold);
  }
  return { config: { majors: [...structuredClone(DEFAULT_INDUSTRIES), ...extras] }, remaps };
}

const STATIC_LEGACY_REMAPS = Object.entries(LEGACY_REMAP).filter(([from, to]) => from !== to);
let legacyShopRemap = null;
let industryMigration = null;

async function remapShopIndustries(env, pairs) {
  if (!pairs.length) return;
  await ensureShops(env);
  await env.DB.batch(pairs.map(([from, to]) => env.DB.prepare('UPDATE shops SET industry_id = ? WHERE industry_id = ?').bind(to, from)));
}

// 门店可能在行业配置从未保存时就写过旧 id（例如直接选了「火锅」）。每次进程第一次读行业时，有旧 id 才更新。
function ensureLegacyShopIds(env) {
  if (!legacyShopRemap) {
    legacyShopRemap = (async () => {
      await ensureShops(env);
      const hit = await env.DB.prepare('SELECT 1 AS hit FROM shops WHERE industry_id IN (SELECT value FROM json_each(?)) LIMIT 1')
        .bind(JSON.stringify(STATIC_LEGACY_REMAPS.map(([from]) => from))).first();
      if (hit) await remapShopIndustries(env, STATIC_LEGACY_REMAPS);
    })().catch(error => {
      legacyShopRemap = null;
      throw error;
    });
  }
  return legacyShopRemap;
}

async function migrateIndustries(env, config) {
  const plan = planIndustryMigration(config);
  if (!plan) return config;
  if (!industryMigration) {
    industryMigration = (async () => {
      await remapShopIndustries(env, plan.remaps);
      await setSetting(env, INDUSTRY_OPTIONS_KEY, JSON.stringify(plan.config));
      return plan.config;
    })().catch(error => {
      industryMigration = null;
      throw error;
    });
  }
  return industryMigration;
}

export async function getIndustries(env) {
  await ensureLegacyShopIds(env);
  const raw = await getSetting(env, INDUSTRY_OPTIONS_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.majors)) return migrateIndustries(env, parsed);
    } catch {}
  }
  return structuredClone({ majors: DEFAULT_INDUSTRIES });
}

// id -> { label, enabled, major_id, frequency }。旧数据里的中类仍挂在所属标签下
export function industryIndex(config) {
  const index = new Map();
  for (const major of config.majors || []) {
    const frequency = industryFrequency(major);
    index.set(major.id, { label: major.label, enabled: major.enabled !== false, major_id: major.id, frequency });
    for (const child of major.children || []) {
      index.set(child.id, { label: `${major.label} / ${child.label}`, enabled: major.enabled !== false && child.enabled !== false, major_id: major.id, frequency });
    }
  }
  return index;
}

// 启用中的行业：先按展示名精确匹配，再按唯一的自身名称匹配（如只手填「火锅」且只有一个叫这个的标签）
function findEnabledIndustryId(config, label) {
  const enabled = [];
  for (const major of config.majors || []) {
    if (major.enabled === false) continue;
    enabled.push({ id: major.id, display: major.label, own: major.label });
    for (const child of major.children || []) {
      if (child.enabled === false) continue;
      enabled.push({ id: child.id, display: `${major.label} / ${child.label}`, own: child.label });
    }
  }
  const byDisplay = enabled.find(item => item.display === label);
  if (byDisplay) return byDisplay.id;
  const byOwn = enabled.filter(item => item.own === label);
  return byOwn.length === 1 ? byOwn[0].id : null;
}

// industry：手填名称。不传该字段时仍按 industry_id 校验（兼容已有调用）
export async function resolveShopIndustry(env, input, config, previous = null) {
  if (input.industry === undefined) {
    const industryId = optionalText(input.industry_id);
    if (industryId) {
      const hit = industryIndex(config).get(industryId);
      if (!hit || (!hit.enabled && industryId !== previous?.industry_id)) return { error: 'invalid_industry' };
    }
    return { industry_id: industryId, config };
  }
  const raw = typeof input.industry === 'string' ? input.industry.replace(/\u3000/g, ' ') : input.industry;
  const label = optionalText(raw);
  if (!label) return { industry_id: null, config };
  if (label.length > INDUSTRY_LABEL_MAX) return { error: 'invalid_industry_label' };
  if (previous?.industry_id) {
    const prev = industryIndex(config).get(previous.industry_id);
    if (prev && prev.label === label) return { industry_id: previous.industry_id, config };
  }
  const existing = findEnabledIndustryId(config, label);
  if (existing) return { industry_id: existing, config };
  if ((config.majors || []).length >= INDUSTRY_MAX_MAJORS) return { error: 'too_many_industries' };
  const seen = new Set(industryIndex(config).keys());
  let id = '';
  do { id = `ind_${crypto.randomUUID().slice(0, 8)}`; } while (seen.has(id));
  const next = { majors: [...(config.majors || []), { id, label, enabled: true, frequency: 'rare', children: [] }] };
  await setSetting(env, INDUSTRY_OPTIONS_KEY, JSON.stringify(next));
  return { industry_id: id, config: next };
}

function readIndustries(input, current) {
  if (!Array.isArray(input?.majors) || input.majors.length > INDUSTRY_MAX_MAJORS) return { error: 'invalid_industries' };
  const seen = new Set();
  const label = value => {
    const v = text(value);
    return v && v.length <= INDUSTRY_LABEL_MAX ? v : null;
  };
  const newId = () => `ind_${crypto.randomUUID().slice(0, 8)}`;
  const majors = [];
  for (const major of input.majors) {
    const majorLabel = label(major?.label);
    if (!majorLabel) return { error: 'invalid_industry_label' };
    const children = Array.isArray(major.children) ? major.children : [];
    if (children.length > INDUSTRY_MAX_CHILDREN) return { error: 'invalid_industries' };
    const id = text(major.id) || newId();
    if (seen.has(id)) return { error: 'invalid_industries' };
    seen.add(id);
    const outChildren = [];
    for (const child of children) {
      const childLabel = label(child?.label);
      if (!childLabel) return { error: 'invalid_industry_label' };
      const cid = text(child.id) || newId();
      if (seen.has(cid)) return { error: 'invalid_industries' };
      seen.add(cid);
      outChildren.push({ id: cid, label: childLabel, enabled: child.enabled !== false });
    }
    if (major.frequency !== undefined && major.frequency !== 'daily' && major.frequency !== 'rare') return { error: 'invalid_industries' };
    majors.push({ id, label: majorLabel, enabled: major.enabled !== false, frequency: industryFrequency(major), children: outChildren });
  }
  for (const id of industryIndex(current).keys()) if (!seen.has(id)) return { error: 'industry_cannot_be_removed' };
  return { config: { majors } };
}

const SHOP_LIMITS = { name: 100, dianping_shop_id: 64, address: 200 };
const SHOP_STATUSES = new Set(['active', 'disabled']);
const DIANPING_SHOP_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

function readShopForm(input, previous = null) {
  const name = text(input.name);
  if (!name) return { error: 'shop_name_required' };
  if (name.length > SHOP_LIMITS.name) return { error: 'shop_field_too_long', field: 'name' };
  const dianpingShopId = optionalText(input.dianping_shop_id);
  if (dianpingShopId && (dianpingShopId.length > SHOP_LIMITS.dianping_shop_id || !DIANPING_SHOP_ID_PATTERN.test(dianpingShopId))) return { error: 'invalid_dianping_shop_id' };
  const address = optionalText(input.address);
  if (address && address.length > SHOP_LIMITS.address) return { error: 'shop_field_too_long', field: 'address' };
  const status = input.status === undefined ? (previous?.status || 'active') : text(input.status);
  if (!SHOP_STATUSES.has(status)) return { error: 'invalid_status' };
  return { fields: { name, dianping_shop_id: dianpingShopId, address, status } };
}

export const shopVisibleTo = (shop, admin) => admin.isSuper || Number(shop.owner_admin_id) === Number(admin.id);

// 只去掉空白、括号和常见分隔符，用于「疑似同一家店」的名称比对
export const normalizeShopName = name => String(name || '').toLowerCase().replace(/[\s()（）·\-—_]/g, '');

const SHOP_SELECT = `SELECT s.id, s.name, s.dianping_shop_id, s.industry_id, s.address, s.status, s.created_at, s.updated_at,
  s.owner_admin_id, a.username AS owner_username, a.display_name AS owner_display_name,
  s.merchant_id, m.name AS merchant_name, m.exclusive_shops AS merchant_exclusive_shops, m.cooldown_days AS merchant_cooldown_days, s.merged_into_id,
  (SELECT COUNT(*) FROM tasks t WHERE t.shop_id = s.id) AS task_count,
  (SELECT COUNT(*) FROM shop_packages p WHERE p.shop_id = s.id AND p.status = 'active') AS package_count,
  (SELECT COUNT(*) FROM tasks t WHERE t.shop_id = s.id AND t.status = 'active') AS active_task_count
  FROM shops s LEFT JOIN admins a ON a.id = s.owner_admin_id LEFT JOIN merchants m ON m.id = s.merchant_id`;
const shopView = (shop, index) => ({
  ...shop,
  merchant_exclusive_shops: shop.merchant_id ? Boolean(shop.merchant_exclusive_shops) : null,
  industry_label: shop.industry_id ? (index.get(shop.industry_id)?.label || null) : null
});

// 同一归属运营下，未合并的启用门店里点评门店 ID 不重复
async function findDuplicateShop(env, dianpingShopId, ownerId, exceptId = 0) {
  if (!dianpingShopId) return null;
  return env.DB.prepare("SELECT id FROM shops WHERE dianping_shop_id = ? AND owner_admin_id = ? AND status = 'active' AND merged_into_id IS NULL AND id <> ? ORDER BY id LIMIT 1")
    .bind(dianpingShopId, ownerId, exceptId).first();
}
const shopExists = existing => json({ error: 'shop_exists', shop_id: existing.id }, 409);
const MAX_MERGE_SOURCES = 20;
const MERGE_MODES = new Set(['move', 'as_packages']);

// 疑似重复：同一归属运营下，点评门店 ID 相同或规范化后店名相同的启用门店，按连通关系分组
function duplicateGroups(shops) {
  const parent = new Map(shops.map(shop => [shop.id, shop.id]));
  const find = id => { while (parent.get(id) !== id) id = parent.get(id); return id; };
  const reasons = new Map();
  const link = (a, b, reason) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
    for (const id of [a, b]) {
      if (!reasons.has(id)) reasons.set(id, new Set());
      reasons.get(id).add(reason);
    }
  };
  for (const [key, reason] of [[shop => shop.dianping_shop_id, 'dianping_shop_id'], [shop => normalizeShopName(shop.name), 'name']]) {
    const first = new Map();
    for (const shop of shops) {
      const value = key(shop);
      if (!value) continue;
      const bucket = `${shop.owner_admin_id}:${value}`;
      if (first.has(bucket)) link(first.get(bucket), shop.id, reason);
      else first.set(bucket, shop.id);
    }
  }
  const groups = new Map();
  for (const shop of shops) {
    if (!reasons.has(shop.id)) continue;
    const root = find(shop.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(shop);
  }
  return [...groups.values()].filter(list => list.length > 1).map(list => {
    const sorted = [...list].sort((a, b) => b.task_count - a.task_count || a.id - b.id);
    const why = new Set(list.flatMap(shop => [...(reasons.get(shop.id) || [])]));
    return { reasons: [...why], suggested_target_id: sorted[0].id, shops: sorted };
  });
}

async function mergeShops(env, input, admin) {
  const targetId = Number(input.target_id);
  const sourceIds = Array.isArray(input.source_ids) ? JSON.parse(idList(input.source_ids)) : [];
  const mode = input.mode === undefined ? 'move' : text(input.mode);
  if (!Number.isInteger(targetId) || !sourceIds.length || sourceIds.length > MAX_MERGE_SOURCES || sourceIds.includes(targetId) || !MERGE_MODES.has(mode)) {
    return json({ error: 'invalid_shop_merge' }, 400);
  }
  const allIds = JSON.stringify([targetId, ...sourceIds]);
  const { results } = await env.DB.prepare('SELECT id, name, owner_admin_id, status, merged_into_id, merchant_id, dianping_shop_id, industry_id, address FROM shops WHERE id IN (SELECT value FROM json_each(?))').bind(allIds).all();
  const byId = new Map(results.map(shop => [shop.id, shop]));
  if (results.length !== sourceIds.length + 1 || results.some(shop => !shopVisibleTo(shop, admin))) return json({ error: 'shop_not_found' }, 404);
  const target = byId.get(targetId);
  const sources = sourceIds.map(id => byId.get(id));
  if (target.status !== 'active' || target.merged_into_id || sources.some(shop => shop.merged_into_id)) return json({ error: 'invalid_shop_merge' }, 400);
  const sourceJson = JSON.stringify(sourceIds);
  const pick = key => sources.find(shop => shop[key])?.[key] ?? null;
  const merchantSource = sources.find(shop => shop.merchant_id && Number(shop.owner_admin_id) === Number(target.owner_admin_id));
  const moved = await env.DB.prepare('SELECT COUNT(*) AS n FROM tasks WHERE shop_id IN (SELECT value FROM json_each(?))').bind(sourceJson).first();
  // 转为套餐：每家被合并的门店在目标门店下变成一个同名套餐，原来没选套餐的任务选上它
  const createdPackages = [], packageStatements = [];
  if (mode === 'as_packages') {
    for (const source of sources) {
      const packageId = await findOrCreatePackage(env, targetId, source.name);
      createdPackages.push(packageId);
      packageStatements.push(env.DB.prepare('UPDATE tasks SET package_id = ? WHERE shop_id = ? AND package_id IS NULL').bind(packageId, source.id));
    }
  }
  await env.DB.batch([
    ...packageStatements,
    env.DB.prepare('UPDATE tasks SET shop_id = ? WHERE shop_id IN (SELECT value FROM json_each(?))').bind(targetId, sourceJson),
    env.DB.prepare('UPDATE shop_packages SET shop_id = ?, updated_at = CURRENT_TIMESTAMP WHERE shop_id IN (SELECT value FROM json_each(?))').bind(targetId, sourceJson),
    env.DB.prepare("UPDATE assets SET owner_id = ?, updated_at = CURRENT_TIMESTAMP WHERE owner_type = 'shop' AND owner_id IN (SELECT value FROM json_each(?))").bind(targetId, sourceJson),
    env.DB.prepare('UPDATE shops SET merged_into_id = ? WHERE merged_into_id IN (SELECT value FROM json_each(?))').bind(targetId, sourceJson),
    env.DB.prepare("UPDATE shops SET merged_into_id = ?, status = 'disabled', updated_at = CURRENT_TIMESTAMP WHERE id IN (SELECT value FROM json_each(?))").bind(targetId, sourceJson),
    env.DB.prepare(`UPDATE shops SET dianping_shop_id = COALESCE(dianping_shop_id, ?), industry_id = COALESCE(industry_id, ?), address = COALESCE(address, ?),
      merchant_id = COALESCE(merchant_id, ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .bind(pick('dianping_shop_id'), pick('industry_id'), pick('address'), merchantSource?.merchant_id ?? null, targetId)
  ]);
  const shop = await env.DB.prepare(`${SHOP_SELECT} WHERE s.id = ?`).bind(targetId).first();
  return json({ target_id: targetId, merged_ids: sourceIds, moved_task_count: Number(moved?.n || 0), created_package_ids: [...new Set(createdPackages)], shop: shopView(shop, industryIndex(await getIndustries(env))) });
}

async function shopDetail(env, shop, admin, index) {
  const scope = admin.isSuper ? '' : ' AND t.owner_admin_id = ?';
  const { results: tasks } = await env.DB.prepare(`SELECT t.task_code, t.title, t.status, t.task_type, t.created_at, t.package_id, p.name AS package_name
    FROM tasks t LEFT JOIN shop_packages p ON p.id = t.package_id WHERE t.shop_id = ?${scope} ORDER BY t.id DESC LIMIT 100`)
    .bind(...(admin.isSuper ? [shop.id] : [shop.id, admin.id])).all();
  const merchant = shop.merchant_id ? await env.DB.prepare('SELECT id, name, contact, note, exclusive_shops, cooldown_days, status, owner_admin_id FROM merchants WHERE id = ?').bind(shop.merchant_id).first() : null;
  const assets = (await listAssets(env, 'shop', [shop.id])).get(shop.id) || [];
  return { shop: shopView(shop, index), merchant: merchant ? merchantView(merchant) : null, packages: await listPackages(env, shop.id), assets, tasks };
}

// 任务上的门店字段：只处理请求里出现的字段；existing 为修改前的任务（新建时为空）
export async function readTaskShopFields(env, input, admin, existing = null) {
  const fields = {};
  if (input.shop_id !== undefined) {
    const raw = input.shop_id;
    if (raw === null || raw === '' || Number(raw) === 0) fields.shop_id = null;
    else {
      const shopId = Number(raw);
      if (!Number.isInteger(shopId) || shopId < 0) return { error: 'invalid_shop' };
      if (shopId !== Number(existing?.shop_id)) {
        await ensureShops(env);
        const shop = await env.DB.prepare('SELECT id, owner_admin_id, status FROM shops WHERE id = ?').bind(shopId).first();
        if (!shop || shop.status !== 'active' || !shopVisibleTo(shop, admin)) return { error: 'invalid_shop' };
      }
      fields.shop_id = shopId;
    }
  }
  const effectiveShop = fields.shop_id !== undefined ? fields.shop_id : (existing?.shop_id ?? null);
  if (input.package !== undefined || input.package_id !== undefined || fields.shop_id !== undefined) {
    await ensureTaskShopColumns(env);
    const pkg = await resolveTaskPackage(env, input, effectiveShop, existing);
    if (pkg.error) return { error: pkg.error };
    if (pkg.package_id !== undefined) fields.package_id = pkg.package_id;
    if (pkg.voucher_required !== undefined && input.voucher_default === undefined) fields.voucher_default = pkg.voucher_required ? 1 : 0;
  }
  if (input.voucher_default !== undefined) fields.voucher_default = [true, 1, '1', 'true'].includes(input.voucher_default) ? 1 : 0;
  if (input.settle_amount !== undefined) {
    const raw = typeof input.settle_amount === 'string' ? input.settle_amount.trim() : input.settle_amount;
    if (raw === null || raw === '') fields.settle_amount = null;
    else {
      const cents = parseAmountCents(raw);
      if (cents === null) return { error: 'invalid_settle_amount' };
      fields.settle_amount = cents;
    }
  }
  return { fields };
}

export { parseAmountCents, centsToYuan } from './common.js';

export async function handleShopRoutes(request, env, url, path, admin) {
  if (path === '/api/admin/industries') {
    if (request.method === 'GET') return json({ majors: (await getIndustries(env)).majors });
    if (request.method === 'PUT') {
      if (!admin.isSuper) return json({ error: 'super_admin_required' }, 403);
      const result = readIndustries(await body(request), await getIndustries(env));
      if (result.error) return json({ error: result.error }, 400);
      await setSetting(env, INDUSTRY_OPTIONS_KEY, JSON.stringify(result.config));
      return json({ majors: result.config.majors });
    }
    return null;
  }

  if (path.startsWith('/api/admin/packages') || /^\/api\/admin\/shops\/\d+\/packages$/.test(path)) {
    await ensureTaskShopColumns(env);
    return handlePackageRoutes(request, env, url, path, admin);
  }
  if (path.startsWith('/api/admin/assets')) {
    await ensureTaskShopColumns(env);
    return handleAssetRoutes(request, env, url, path, admin);
  }
  if (path.startsWith('/api/admin/merchants')) {
    await ensureTaskShopColumns(env);
    return handleMerchantRoutes(request, env, url, path, admin);
  }

  if (path === '/api/admin/shops' && request.method === 'GET') {
    await ensureTaskShopColumns(env);
    const where = [], params = [];
    if (!admin.isSuper) { where.push('s.owner_admin_id = ?'); params.push(admin.id); }
    const status = url.searchParams.get('status');
    if (status) {
      if (!SHOP_STATUSES.has(status)) return json({ error: 'invalid_status' }, 400);
      where.push('s.status = ?'); params.push(status);
    }
    const merchantId = url.searchParams.get('merchant_id');
    if (merchantId) { where.push('s.merchant_id = ?'); params.push(Number(merchantId)); }
    const { results } = await env.DB.prepare(`${SHOP_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY s.status = 'active' DESC, s.id DESC`).bind(...params).all();
    const index = industryIndex(await getIndustries(env));
    return json({ shops: results.map(shop => shopView(shop, index)) });
  }

  if (path === '/api/admin/shops' && request.method === 'POST') {
    await ensureTaskShopColumns(env);
    const input = await body(request);
    const form = readShopForm(input);
    if (form.error) return json({ error: form.error, ...(form.field ? { field: form.field } : {}) }, 400);
    const f = form.fields;
    const duplicate = await findDuplicateShop(env, f.dianping_shop_id, admin.id);
    if (duplicate) return shopExists(duplicate);
    const industry = await resolveShopIndustry(env, input, await getIndustries(env));
    if (industry.error) return json({ error: industry.error }, 400);
    const merchant = await resolveShopMerchant(env, input, admin.id);
    if (merchant.error) return json({ error: merchant.error, ...(merchant.field ? { field: merchant.field } : {}) }, 400);
    const result = await env.DB.prepare('INSERT INTO shops (name, dianping_shop_id, industry_id, address, owner_admin_id, status, merchant_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(f.name, f.dianping_shop_id, industry.industry_id, f.address, admin.id, f.status, merchant.merchant_id).run();
    const shop = await env.DB.prepare(`${SHOP_SELECT} WHERE s.id = ?`).bind(result.meta.last_row_id).first();
    return json({ shop: shopView(shop, industryIndex(industry.config)) }, 201);
  }

  if (path === '/api/admin/shops/duplicates' && request.method === 'GET') {
    await ensureTaskShopColumns(env);
    const scope = admin.isSuper ? '' : ' AND s.owner_admin_id = ?';
    const { results } = await env.DB.prepare(`${SHOP_SELECT} WHERE s.status = 'active' AND s.merged_into_id IS NULL${scope} ORDER BY s.id`).bind(...(admin.isSuper ? [] : [admin.id])).all();
    const index = industryIndex(await getIndustries(env));
    return json({ groups: duplicateGroups(results.map(shop => shopView(shop, index))) });
  }

  if (path === '/api/admin/shops/merge' && request.method === 'POST') {
    await ensureTaskShopColumns(env);
    return mergeShops(env, await body(request), admin);
  }

  const shopMatch = path.match(/^\/api\/admin\/shops\/(\d+)$/);
  if (shopMatch && request.method === 'GET') {
    await ensureTaskShopColumns(env);
    const shop = await env.DB.prepare(`${SHOP_SELECT} WHERE s.id = ?`).bind(Number(shopMatch[1])).first();
    if (!shop || !shopVisibleTo(shop, admin)) return json({ error: 'shop_not_found' }, 404);
    return json(await shopDetail(env, shop, admin, industryIndex(await getIndustries(env))));
  }

  if (shopMatch && request.method === 'PUT') {
    await ensureTaskShopColumns(env);
    const current = await env.DB.prepare('SELECT s.id, s.owner_admin_id, s.industry_id, s.status, s.merchant_id, s.merged_into_id, m.name AS merchant_name FROM shops s LEFT JOIN merchants m ON m.id = s.merchant_id WHERE s.id = ?').bind(Number(shopMatch[1])).first();
    if (!current || !shopVisibleTo(current, admin)) return json({ error: 'shop_not_found' }, 404);
    const input = await body(request);
    const form = readShopForm(input, current);
    if (form.error) return json({ error: form.error, ...(form.field ? { field: form.field } : {}) }, 400);
    const f = form.fields;
    if (f.status === 'active' && current.merged_into_id) return json({ error: 'shop_merged', merged_into_id: current.merged_into_id }, 400);
    if (f.status === 'active') {
      const duplicate = await findDuplicateShop(env, f.dianping_shop_id, current.owner_admin_id, current.id);
      if (duplicate) return shopExists(duplicate);
    }
    const industry = await resolveShopIndustry(env, input, await getIndustries(env), current);
    if (industry.error) return json({ error: industry.error }, 400);
    const merchant = await resolveShopMerchant(env, input, current.owner_admin_id, current);
    if (merchant.error) return json({ error: merchant.error, ...(merchant.field ? { field: merchant.field } : {}) }, 400);
    await env.DB.prepare('UPDATE shops SET name = ?, dianping_shop_id = ?, industry_id = ?, address = ?, status = ?, merchant_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .bind(f.name, f.dianping_shop_id, industry.industry_id, f.address, f.status, merchant.merchant_id, current.id).run();
    const shop = await env.DB.prepare(`${SHOP_SELECT} WHERE s.id = ?`).bind(current.id).first();
    return json({ shop: shopView(shop, industryIndex(industry.config)) });
  }

  return null;
}
