// 执行说明（brief）：模板步骤复制到任务，占位符和截图引用在展示时解析
import { json, body, text, optionalText, idList, centsToYuan } from './common.js';
import { queueTemplateKnowledge } from './knowledge.js';
import { listAssets, assetUrl, assetsUsable, ASSET_SLOTS } from './assets.js';
import { shopVisibleTo } from './shops.js';

export const BRIEF_PHASES = ['general', 'prepare', 'redeem', 'visit', 'review'];
export const PHASE_LABELS = { general: '说明', prepare: '前置', redeem: '核销', visit: '到店', review: '发评' };
export const PLACEHOLDERS = ['门店名', '门店地址', '套餐名', '套餐价', '到店地址', '到店时间'];
// 图片变量展开成门店或套餐里已经上传的图，按上传顺序
export const IMAGE_TOKENS = { '门店主页': 'shop_homepage', '门头': 'shop_location', '套餐图': 'package_detail' };
const SLOT_TOKEN = Object.fromEntries(Object.entries(IMAGE_TOKENS).map(([token, slot]) => [slot, token]));
const PHASE_SET = new Set(BRIEF_PHASES);
const TOKEN_SET = new Set([...PLACEHOLDERS, ...Object.keys(IMAGE_TOKENS)]);
const PLACEHOLDER_RE = /\{\{([^{}]+)\}\}/g;
const MAX_STEPS = 30;
const MAX_IMAGES = 9;
const NAME_MAX = 60;
const TITLE_MAX = 100;
const BODY_MAX = 2000;
const NOTE_MAX = 20000;
const URL_MAX = 500;
const SCOPES = new Set(['global', 'private']);
const TASK_TYPES = new Set(['online', 'offline']);
const STATUSES = new Set(['active', 'disabled']);

let briefsReady = false;
export async function ensureBriefs(env) {
  if (briefsReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS brief_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      task_type TEXT,
      steps TEXT NOT NULL DEFAULT '[]',
      scope TEXT NOT NULL DEFAULT 'private',
      version INTEGER NOT NULL DEFAULT 1,
      owner_admin_id INTEGER,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS brief_templates_owner ON brief_templates(owner_admin_id, status)')
  ]);
  const cols = await env.DB.prepare('PRAGMA table_info(tasks)').all();
  const names = new Set((cols.results || []).map(col => col.name));
  if (!names.has('brief_template_id')) await env.DB.prepare('ALTER TABLE tasks ADD COLUMN brief_template_id INTEGER').run();
  if (!names.has('brief_template_version')) await env.DB.prepare('ALTER TABLE tasks ADD COLUMN brief_template_version INTEGER').run();
  if (!names.has('brief_body')) await env.DB.prepare('ALTER TABLE tasks ADD COLUMN brief_body TEXT').run();
  const templateCols = await env.DB.prepare('PRAGMA table_info(brief_templates)').all();
  const templateNames = new Set((templateCols.results || []).map(col => col.name));
  if (!templateNames.has('body')) await env.DB.prepare('ALTER TABLE brief_templates ADD COLUMN body TEXT').run();
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM brief_templates').first();
  if (!Number(count?.n)) {
    for (const item of DEFAULT_TEMPLATES) {
      const steps = normalizeSteps(item.steps).steps || [];
      await env.DB.prepare('INSERT INTO brief_templates (name, task_type, steps, body, scope, version, status) VALUES (?, ?, ?, ?, ?, 1, ?)')
        .bind(item.name, item.task_type, JSON.stringify(steps), item.body, 'global', 'active').run();
    }
  }
  for (const item of DEFAULT_TEMPLATES) {
    const row = await env.DB.prepare("SELECT id, steps, body FROM brief_templates WHERE name = ? AND scope = 'global' AND owner_admin_id IS NULL AND status = 'active' ORDER BY id LIMIT 1").bind(item.name).first();
    if (!row || row.body != null) continue;
    const current = stepFingerprint(normalizeSteps(row.steps).steps);
    const seed = stepFingerprint(normalizeSteps(item.steps).steps);
    if (current === seed) await env.DB.prepare('UPDATE brief_templates SET body = ? WHERE id = ?').bind(item.body, row.id).run();
  }
  briefsReady = true;
}

const step = (phase, title, body, slots = []) => ({ phase, title, body, shared: true, images: slots.map(slot => ({ source: 'slot', slot })) });
const ONLINE_BODY = `1. 打开大众点评，搜索 {{门店名}}，收藏这家店
{{门店主页}}

2. 对照门头，确认是这家
{{门头}}

3. 打开 {{套餐名}}（{{套餐价}} 元），看半分钟
{{套餐图}}

4. 买券并核销，核销截图发我

5. 按发给你的文案发评，截图发我`;
const OFFLINE_BODY = `1. 打开大众点评，搜索 {{门店名}}，收藏这家店
{{门店主页}}

2. 对照门头，确认是这家
{{门头}}

3. 按 {{到店时间}} 到 {{到店地址}}

4. 打开 {{套餐名}}（{{套餐价}} 元）
{{套餐图}}

5. 按发给你的文案发评，截图发我`;
const DEFAULT_TEMPLATES = [
  {
    name: '线上通用', task_type: 'online', body: ONLINE_BODY,
    steps: [
      step('general', '开始前', '按下面的步骤做。做完一步，把截图发到群里。'),
      step('prepare', '浏览门店和套餐', '搜索「{{门店名}}」，点进门店收藏，再打开「{{套餐名}}」看 30 秒左右。', ['shop_homepage', 'package_detail']),
      step('redeem', '买券并核销', '购买「{{套餐名}}」（{{套餐价}} 元），按运营发给你的方式核销，核销成功后截图。', ['package_detail']),
      step('review', '发布评价', '按任务要求写评价并发布。发布后把评价截图发到群里。')
    ]
  },
  {
    name: '线下到店通用', task_type: 'offline', body: OFFLINE_BODY,
    steps: [
      step('general', '开始前', '按下面的步骤做。做完一步，把截图发到群里。'),
      step('prepare', '浏览门店和套餐', '搜索「{{门店名}}」，点进门店收藏，再打开「{{套餐名}}」看 30 秒左右。', ['shop_homepage', 'package_detail']),
      step('visit', '到店', '按「{{到店地址}}」在「{{到店时间}}」到店，到店后拍门头。', ['shop_location']),
      step('review', '发布评价', '按任务要求写评价并发布。发布后把评价截图发到群里。')
    ]
  }
];

function stepFingerprint(steps) {
  return JSON.stringify((steps || []).map(item => ({
    phase: item.phase, title: item.title, body: item.body, shared: item.shared === true,
    images: (item.images || []).map(image => image.source === 'slot' ? `slot:${image.slot}` : image.source === 'url' ? `url:${image.url}` : `asset:${image.asset_id}`)
  })));
}

const newKey = seen => {
  let key = '';
  do { key = `s_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`; } while (seen.has(key));
  return key;
};

function parseImage(image) {
  if (typeof image === 'string') {
    const url = text(image);
    if (!url) return { skip: true };
    if (!/^https?:\/\//.test(url) || url.length > URL_MAX) return { error: 'invalid_brief_step' };
    return { image: { source: 'url', url } };
  }
  if (!image || typeof image !== 'object') return { error: 'invalid_brief_step' };
  const source = text(image.source) || (image.slot ? 'slot' : image.asset_id ? 'asset' : image.url ? 'url' : '');
  if (source === 'slot') {
    const slot = text(image.slot);
    if (!ASSET_SLOTS[slot]) return { error: 'invalid_brief_step' };
    return { image: { source: 'slot', slot } };
  }
  if (source === 'asset') {
    const assetId = Number(image.asset_id);
    if (!Number.isInteger(assetId) || assetId <= 0) return { error: 'invalid_asset_ref' };
    return { image: { source: 'asset', asset_id: assetId } };
  }
  if (source === 'url') {
    const url = text(image.url);
    if (!/^https?:\/\//.test(url) || url.length > URL_MAX) return { error: 'invalid_brief_step' };
    return { image: { source: 'url', url } };
  }
  return { error: 'invalid_brief_step' };
}

function unknownPlaceholder(value) {
  for (const match of String(value || '').matchAll(PLACEHOLDER_RE)) {
    const name = match[1].trim();
    if (!TOKEN_SET.has(name)) return name;
  }
  return '';
}

// 旧步骤 {title, body, image_url} 读成「说明」阶段、非通用、一张外链图
export function normalizeSteps(value) {
  let list = value;
  if (value === undefined || value === null || value === '') list = [];
  else if (typeof value === 'string') {
    try { list = JSON.parse(value || '[]'); } catch { return { error: 'invalid_brief_step', index: 0 }; }
  }
  if (!Array.isArray(list)) return { error: 'invalid_brief_step', index: 0 };
  if (list.length > MAX_STEPS) return { error: 'invalid_brief_template' };
  const steps = [];
  const seen = new Set();
  for (let index = 0; index < list.length; index++) {
    const raw = list[index];
    if (!raw || typeof raw !== 'object') return { error: 'invalid_brief_step', index };
    const legacy = raw.phase === undefined && !Array.isArray(raw.images);
    const title = text(raw.title);
    const body = typeof raw.body === 'string' ? raw.body.trim() : text(raw.body);
    const phase = legacy ? 'general' : (text(raw.phase) || 'general');
    if (!PHASE_SET.has(phase)) return { error: 'invalid_brief_step', index };
    if (title.length > TITLE_MAX || body.length > BODY_MAX) return { error: 'invalid_brief_step', index };
    const placeholder = unknownPlaceholder(title) || unknownPlaceholder(body);
    if (placeholder) return { error: 'invalid_placeholder', placeholder, index };
    const images = [];
    if (Array.isArray(raw.images)) {
      if (raw.images.length > MAX_IMAGES) return { error: 'invalid_brief_step', index };
      for (const image of raw.images) {
        const parsed = parseImage(image);
        if (parsed.error) return { error: parsed.error === 'invalid_asset_ref' ? 'invalid_asset_ref' : 'invalid_brief_step', index };
        if (!parsed.skip) images.push(parsed.image);
      }
    } else if (text(raw.image_url)) {
      const parsed = parseImage(raw.image_url);
      if (parsed.error) return { error: 'invalid_brief_step', index };
      if (!parsed.skip) images.push(parsed.image);
    }
    if (!title && !body && !images.length) continue;
    let key = text(raw.key);
    if (!/^s_[a-z0-9]{4,16}$/.test(key) || seen.has(key)) key = newKey(seen);
    seen.add(key);
    steps.push({ key, phase, title, body, images, shared: raw.shared === true });
  }
  return { steps };
}

export function phaseVisible(phase, taskType, voucherRequired) {
  if (phase === 'visit' && taskType === 'online') return false;
  if (phase === 'redeem' && taskType === 'offline') return false;
  if (phase === 'redeem' && !voucherRequired) return false;
  return true;
}

export function fillText(value, values) {
  const missing = [];
  const filled = String(value || '').replace(PLACEHOLDER_RE, (_, name) => {
    const key = name.trim();
    if (IMAGE_TOKENS[key]) return `{{${key}}}`;
    const got = values?.[key];
    if (!got) missing.push(key);
    return got || '';
  });
  return { text: filled, missing };
}

// 旧的分步 JSON 编成一篇正文：标题、正文，勾过的截图变成图片变量
export function stepsToBody(steps) {
  const blocks = [];
  for (const item of steps || []) {
    const lines = [];
    if (item.title) lines.push(item.title);
    if (item.body) lines.push(item.body);
    const seen = new Set();
    for (const image of item.images || []) {
      if (image.source === 'slot' && SLOT_TOKEN[image.slot] && !seen.has(image.slot)) {
        seen.add(image.slot);
        lines.push(`{{${SLOT_TOKEN[image.slot]}}}`);
      } else if (image.source === 'url' && image.url) lines.push(image.url);
    }
    if (lines.length) blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n');
}

export function normalizeBody(value) {
  const body = String(value ?? '').replace(/\r\n/g, '\n');
  if (body.length > NOTE_MAX) return { error: 'task_field_too_long', field: 'brief_body' };
  const unknown = unknownPlaceholder(body);
  if (unknown) return { error: 'invalid_placeholder', placeholder: unknown };
  return { body };
}

export function templateBody(row) {
  if (!row) return '';
  if (row.body != null) return String(row.body);
  return stepsToBody(normalizeSteps(row.steps ?? row.task_steps).steps || []);
}

// 正文按变量拆成文字段和图片段。空的图片位给出警告，达人页不占位
export function renderGuide(body, task, slotUrls = {}) {
  const values = briefValues(task);
  const warnings = [];
  const parts = [];
  const source = String(body || '');
  const re = new RegExp(PLACEHOLDER_RE.source, 'g');
  let last = 0;
  let match;
  const pushText = raw => { if (raw) parts.push({ type: 'text', text: raw }); };
  while ((match = re.exec(source))) {
    pushText(source.slice(last, match.index));
    const name = match[1].trim();
    const slot = IMAGE_TOKENS[name];
    if (slot) {
      const urls = slotUrls[slot] || [];
      if (!urls.length) warnings.push({ code: 'slot_empty', slot, placeholder: name });
      else parts.push({ type: 'images', slot, urls });
    } else if (Object.prototype.hasOwnProperty.call(values, name)) {
      const got = values[name] || '';
      if (!got) warnings.push({ code: 'placeholder_empty', placeholder: name });
      pushText(got);
    } else pushText(match[0]);
    last = match.index + match[0].length;
  }
  pushText(source.slice(last));
  const guide = [];
  for (const part of parts) {
    const prev = guide[guide.length - 1];
    if (part.type === 'text' && prev?.type === 'text') prev.text += part.text;
    else guide.push(part.type === 'text' ? { type: 'text', text: part.text } : { type: 'images', slot: part.slot, urls: part.urls });
  }
  return { guide, warnings };
}

function guideFromRendered(steps) {
  const guide = [];
  for (const item of steps || []) {
    const lines = [item.title, item.body].filter(Boolean);
    if (lines.length) guide.push({ type: 'text', text: lines.join('\n') });
    if (item.images?.length) guide.push({ type: 'images', urls: item.images });
  }
  return guide;
}

// 同步只替换仍标记为通用的步骤；模板新增的通用步骤插到相邻模板步骤旁边；任务自己的步骤留在原地
export function syncSteps(taskSteps, templateSteps) {
  const task = normalizeSteps(taskSteps).steps || [];
  const template = normalizeSteps(templateSteps).steps || [];
  const byKey = new Map(template.map(item => [item.key, item]));
  const keys = new Set(template.map(item => item.key));
  const copy = item => ({ ...item, shared: true, images: item.images.map(image => ({ ...image })) });
  const result = task
    .filter(item => !item.shared || keys.has(item.key))
    .map(item => (item.shared && byKey.has(item.key) ? copy(byKey.get(item.key)) : item));
  for (let i = 0; i < template.length; i++) {
    if (result.some(item => item.key === template[i].key)) continue;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const idx = result.findIndex(item => item.key === template[j].key);
      if (idx >= 0) { at = idx + 1; break; }
    }
    result.splice(at, 0, copy(template[i]));
  }
  return result;
}

export function briefValues(task) {
  const price = task?.package_price == null || task.package_price === '' ? '' : String(centsToYuan(Number(task.package_price)));
  const shopAddress = task?.shop_address || '';
  return {
    '门店名': task?.shop_name || '',
    '门店地址': shopAddress,
    '套餐名': task?.package_name || '',
    '套餐价': price,
    '到店地址': text(task?.visit_address) || shopAddress,
    '到店时间': text(task?.visit_time) || ''
  };
}

export function renderBrief(steps, task, slotUrls = {}, assetUrls = new Map()) {
  const values = briefValues(task);
  const warnings = [];
  const visible = (normalizeSteps(steps).steps || []).filter(item => phaseVisible(item.phase, task?.task_type, task?.voucher_default ?? task?.voucher_required));
  const rendered = visible.map(item => {
    const title = fillText(item.title, values);
    const body = fillText(item.body, values);
    for (const name of [...title.missing, ...body.missing]) warnings.push({ code: 'placeholder_empty', placeholder: name, step: item.key });
    const images = [];
    for (const image of item.images) {
      if (image.source === 'slot') {
        const urls = slotUrls[image.slot] || [];
        if (!urls.length) warnings.push({ code: 'slot_empty', slot: image.slot, step: item.key });
        images.push(...urls);
      } else if (image.source === 'asset') {
        const url = assetUrls.get(image.asset_id);
        if (url) images.push(url);
        else warnings.push({ code: 'asset_missing', asset_id: image.asset_id, step: item.key });
      } else if (image.source === 'url') images.push(image.url);
    }
    return {
      key: item.key, phase: item.phase, phase_label: PHASE_LABELS[item.phase] || item.phase,
      title: title.text, body: body.text, images, image_url: images[0] || '', shared: item.shared === true
    };
  });
  return { steps: rendered, warnings };
}

// 执行单当前步骤对应要展示给达人的 brief 阶段
export function phasesForExecution(step) {
  if (step === 'redeem') return ['redeem'];
  if (step === 'visit') return ['visit'];
  if (step === 'review') return ['review'];
  if (step === 'dispatch' || step === 'prepare' || !step) return ['general', 'prepare'];
  return [];
}

async function slotUrlsFor(env, shopId, packageId) {
  const slots = { shop_homepage: [], shop_location: [], package_detail: [] };
  if (shopId) {
    for (const asset of (await listAssets(env, 'shop', [shopId])).get(Number(shopId)) || []) {
      if (slots[asset.slot]) slots[asset.slot].push(asset.url);
    }
  }
  if (packageId) {
    for (const asset of (await listAssets(env, 'package', [packageId])).get(Number(packageId)) || []) {
      if (asset.slot === 'package_detail') slots.package_detail.push(asset.url);
    }
  }
  return slots;
}

async function assetUrlMap(env, steps) {
  const ids = (normalizeSteps(steps).steps || []).flatMap(item => item.images.filter(image => image.source === 'asset').map(image => image.asset_id));
  const map = new Map();
  if (!ids.length) return map;
  const { results } = await env.DB.prepare("SELECT id, storage_key FROM assets WHERE status = 'active' AND id IN (SELECT value FROM json_each(?))").bind(idList(ids)).all();
  for (const asset of results) map.set(asset.id, assetUrl(asset.storage_key));
  return map;
}

export async function renderTaskBrief(env, task) {
  const slots = await slotUrlsFor(env, task?.shop_id, task?.package_id);
  if (task?.brief_body != null) return { ...renderGuide(String(task.brief_body), task, slots), steps: [] };
  const steps = normalizeSteps(task?.task_steps).steps || [];
  const assets = await assetUrlMap(env, steps);
  const legacy = renderBrief(steps, task, slots, assets);
  return { ...legacy, guide: guideFromRendered(legacy.steps) };
}

const TEMPLATE_SELECT = `SELECT b.id, b.name, b.task_type, b.steps, b.body, b.scope, b.version, b.status, b.owner_admin_id, b.created_at, b.updated_at,
  a.username AS owner_username, a.display_name AS owner_display_name
  FROM brief_templates b LEFT JOIN admins a ON a.id = b.owner_admin_id`;

const templateVisible = (row, admin) => row.scope === 'global' || admin.isSuper || Number(row.owner_admin_id) === Number(admin.id);
const canEditTemplate = (row, admin) => row.scope === 'global' ? admin.isSuper : (admin.isSuper || Number(row.owner_admin_id) === Number(admin.id));

function templateView(row) {
  return {
    id: row.id, name: row.name, task_type: row.task_type || null, scope: row.scope, version: row.version, status: row.status,
    owner_admin_id: row.owner_admin_id || null, owner_username: row.owner_username || null, owner_display_name: row.owner_display_name || null,
    body: templateBody(row), steps: normalizeSteps(row.steps).steps || [], created_at: row.created_at, updated_at: row.updated_at
  };
}

async function loadTemplate(env, id) {
  if (!Number.isInteger(id) || id <= 0) return null;
  return env.DB.prepare(`${TEMPLATE_SELECT} WHERE b.id = ?`).bind(id).first();
}

async function findTemplate(env, input, admin) {
  if (input.brief_template !== undefined && text(input.brief_template)) {
    const name = text(input.brief_template);
    const { results } = await env.DB.prepare(`${TEMPLATE_SELECT} WHERE b.status = 'active' AND b.name = ? AND (b.scope = 'global' OR b.owner_admin_id = ?) ORDER BY b.id`).bind(name, admin.id).all();
    const visible = results.filter(row => templateVisible(row, admin));
    if (!visible.length) return { error: 'brief_template_not_found' };
    const typed = input.task_type && visible.filter(row => row.task_type === input.task_type);
    const pool = typed?.length ? typed : visible;
    if (pool.length > 1) return { error: 'brief_template_ambiguous', template_ids: pool.map(row => row.id) };
    return { template: pool[0] };
  }
  const id = Number(input.brief_template_id);
  const row = await loadTemplate(env, id);
  if (!row || row.status !== 'active' || !templateVisible(row, admin)) return { error: 'brief_template_not_found' };
  return { template: row };
}

async function assertAssets(env, steps, admin) {
  const ids = steps.flatMap(item => item.images.filter(image => image.source === 'asset').map(image => image.asset_id));
  return assetsUsable(env, ids, admin);
}

const templateCleared = input => {
  if (text(input.brief_template)) return false;
  const id = input.brief_template_id;
  if (id !== undefined && id !== null && id !== '' && Number(id) !== 0) return false;
  return input.brief_template === '' || input.brief_template === null || id === null || id === '' || Number(id) === 0;
};

// 正文是执行步骤的来源。没传 brief_body 时：换模板就复制模板正文；只传了旧的 task_steps 就编成正文。
export async function applyTaskBrief(env, input, admin, existing = null) {
  await ensureBriefs(env);
  const touches = input.brief_template !== undefined || input.brief_template_id !== undefined;
  let template = null;
  const clear = touches && templateCleared(input);
  if (touches && !clear) {
    const found = await findTemplate(env, input, admin);
    if (found.error) return found;
    template = found.template;
  }
  const sameTemplate = Boolean(template && existing && Number(existing.brief_template_id) === Number(template.id));
  let briefBody;
  let taskSteps = existing?.task_steps || '[]';
  if (input.brief_body !== undefined) {
    const parsed = normalizeBody(input.brief_body);
    if (parsed.error) return parsed;
    briefBody = parsed.body;
  } else if (input.task_steps !== undefined) {
    const parsed = normalizeSteps(input.task_steps);
    if (parsed.error) return parsed;
    const usable = await assertAssets(env, parsed.steps, admin);
    if (usable.error) return usable;
    const empty = !parsed.steps.length;
    if (empty && template && !sameTemplate) {
      briefBody = templateBody(template);
      taskSteps = '[]';
    } else {
      const hasAsset = parsed.steps.some(item => item.images.some(image => image.source === 'asset'));
      taskSteps = JSON.stringify(parsed.steps);
      briefBody = hasAsset ? (existing?.brief_body ?? null) : stepsToBody(parsed.steps);
    }
  } else if (template && !sameTemplate) {
    briefBody = templateBody(template);
    taskSteps = '[]';
  } else if (existing) {
    briefBody = existing.brief_body ?? null;
  } else {
    briefBody = template ? templateBody(template) : '';
    taskSteps = '[]';
  }
  const fields = { task_steps: taskSteps, brief_body: briefBody };
  if (clear) {
    fields.brief_template_id = null;
    fields.brief_template_version = null;
  } else if (template) {
    fields.brief_template_id = template.id;
    fields.brief_template_version = sameTemplate ? (existing.brief_template_version ?? template.version) : template.version;
  } else if (existing) {
    fields.brief_template_id = existing.brief_template_id ?? null;
    fields.brief_template_version = existing.brief_template_version ?? null;
  } else {
    fields.brief_template_id = null;
    fields.brief_template_version = null;
  }
  return { fields };
}

function readTemplateForm(input, previous, admin) {
  const has = key => input[key] !== undefined;
  if (!previous && !has('name')) return { error: 'brief_template_name_required' };
  const fields = {};
  if (!previous || has('name')) {
    const name = text(input.name);
    if (!name) return { error: 'brief_template_name_required' };
    if (name.length > NAME_MAX) return { error: 'brief_template_field_too_long', field: 'name' };
    fields.name = name;
  }
  if (!previous || has('task_type')) {
    const taskType = optionalText(input.task_type);
    if (taskType && !TASK_TYPES.has(taskType)) return { error: 'invalid_brief_template' };
    fields.task_type = taskType;
  }
  if (!previous || has('scope')) {
    const scope = text(input.scope) || (previous ? previous.scope : (admin.isSuper ? 'global' : 'private'));
    if (!SCOPES.has(scope)) return { error: 'invalid_brief_template' };
    if (scope === 'global' && !admin.isSuper) return { error: 'super_admin_required', status: 403 };
    fields.scope = scope;
  }
  if (!previous || has('status')) {
    const status = text(input.status) || previous?.status || 'active';
    if (!STATUSES.has(status)) return { error: 'invalid_status' };
    fields.status = status;
  }
  if (has('body')) {
    const parsed = normalizeBody(input.body);
    if (parsed.error) return parsed;
    fields.body = parsed.body;
  } else if (has('steps')) {
    const parsed = normalizeSteps(input.steps);
    if (parsed.error) return parsed;
    fields.steps = JSON.stringify(parsed.steps);
    fields._steps = parsed.steps;
    fields.body = stepsToBody(parsed.steps);
  } else if (!previous) {
    fields.body = '';
    fields.steps = '[]';
  }
  return { fields };
}

async function nameTaken(env, name, scope, ownerId, exceptId = 0) {
  const row = await env.DB.prepare(`SELECT id FROM brief_templates WHERE status = 'active' AND name = ? AND scope = ? AND id <> ?
    AND (? = 'global' OR owner_admin_id = ?) LIMIT 1`).bind(name, scope, exceptId, scope, ownerId).first();
  return row || null;
}

export async function handleBriefRoutes(request, env, url, path, admin, ctx) {
  if (path === '/api/admin/brief-templates' && request.method === 'GET') {
    await ensureBriefs(env);
    const where = ["(b.scope = 'global' OR b.owner_admin_id = ?)"];
    const params = [admin.id];
    const status = url.searchParams.get('status');
    if (status) {
      if (!STATUSES.has(status)) return json({ error: 'invalid_status' }, 400);
      where.push('b.status = ?'); params.push(status);
    }
    const taskType = url.searchParams.get('task_type');
    if (taskType) {
      if (!TASK_TYPES.has(taskType)) return json({ error: 'invalid_brief_template' }, 400);
      where.push("(b.task_type IS NULL OR b.task_type = ?)"); params.push(taskType);
    }
    const { results } = await env.DB.prepare(`${TEMPLATE_SELECT} WHERE ${where.join(' AND ')} ORDER BY b.scope = 'global' DESC, b.id DESC`).bind(...params).all();
    return json({
      templates: results.map(templateView),
      placeholders: [...PLACEHOLDERS.map(name => ({ token: `{{${name}}}`, label: name, kind: 'text' })), ...Object.keys(IMAGE_TOKENS).map(name => ({ token: `{{${name}}}`, label: name, kind: 'image' }))],
      phases: BRIEF_PHASES.map(id => ({ id, label: PHASE_LABELS[id] })),
      slots: Object.entries(ASSET_SLOTS).map(([id, slot]) => ({ id, label: slot.label, owner: slot.owner }))
    });
  }

  if (path === '/api/admin/brief-templates' && request.method === 'POST') {
    await ensureBriefs(env);
    const input = await body(request);
    const form = readTemplateForm(input, null, admin);
    if (form.error) return json({ error: form.error, ...(form.field ? { field: form.field } : {}), ...(form.placeholder ? { placeholder: form.placeholder } : {}), ...(form.index !== undefined ? { index: form.index } : {}) }, form.status || 400);
    if (form.fields._steps) {
      const usable = await assertAssets(env, form.fields._steps, admin);
      if (usable.error) return json(usable, 400);
    }
    const scope = form.fields.scope;
    const taken = await nameTaken(env, form.fields.name, scope, admin.id);
    if (taken) return json({ error: 'brief_template_exists', template_id: taken.id }, 409);
    const result = await env.DB.prepare('INSERT INTO brief_templates (name, task_type, steps, body, scope, version, owner_admin_id, status) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
      .bind(form.fields.name, form.fields.task_type, form.fields.steps || '[]', form.fields.body ?? '', scope, admin.id, form.fields.status).run();
    const created = await loadTemplate(env, result.meta.last_row_id);
    queueTemplateKnowledge(env, ctx, created);
    return json({ template: templateView(created) }, 201);
  }

  if (path === '/api/admin/brief-preview' && request.method === 'POST') {
    await ensureBriefs(env);
    const input = await body(request);
    let bodyText = '';
    if (input.body !== undefined || input.brief_body !== undefined) {
      const parsed = normalizeBody(input.body ?? input.brief_body);
      if (parsed.error) return json({ error: parsed.error, ...(parsed.field ? { field: parsed.field } : {}), ...(parsed.placeholder ? { placeholder: parsed.placeholder } : {}) }, 400);
      bodyText = parsed.body;
    } else {
      const parsed = normalizeSteps(input.steps ?? input.task_steps);
      if (parsed.error) return json({ error: parsed.error, ...(parsed.placeholder ? { placeholder: parsed.placeholder } : {}), ...(parsed.index !== undefined ? { index: parsed.index } : {}) }, 400);
      bodyText = stepsToBody(parsed.steps);
    }
    const shopId = input.shop_id ? Number(input.shop_id) : null;
    const packageId = input.package_id ? Number(input.package_id) : null;
    let shop = null, pkg = null;
    if (shopId) {
      shop = await env.DB.prepare('SELECT id, name, address, owner_admin_id, status, merged_into_id FROM shops WHERE id = ?').bind(shopId).first();
      if (!shop || !shopVisibleTo(shop, admin)) return json({ error: 'invalid_shop' }, 400);
    }
    if (packageId) {
      pkg = await env.DB.prepare('SELECT id, shop_id, name, price, status FROM shop_packages WHERE id = ?').bind(packageId).first();
      if (!pkg || (shop && Number(pkg.shop_id) !== Number(shop.id))) return json({ error: 'invalid_package' }, 400);
    }
    const task = {
      task_type: optionalText(input.task_type), voucher_default: [true, 1, '1', 'true'].includes(input.voucher_required) || [true, 1, '1', 'true'].includes(input.voucher_default) ? 1 : 0,
      visit_address: input.visit_address, visit_time: input.visit_time, shop_id: shop?.id || null, package_id: pkg?.id || null,
      shop_name: shop?.name || '', shop_address: shop?.address || '', package_name: pkg?.name || '', package_price: pkg?.price ?? null
    };
    const slots = await slotUrlsFor(env, task.shop_id, task.package_id);
    return json(renderGuide(bodyText, task, slots));
  }

  const one = path.match(/^\/api\/admin\/brief-templates\/(\d+)$/);
  if (one && request.method === 'PUT') {
    await ensureBriefs(env);
    const current = await loadTemplate(env, Number(one[1]));
    if (!current || !templateVisible(current, admin)) return json({ error: 'brief_template_not_found' }, 404);
    if (!canEditTemplate(current, admin)) return json({ error: 'admin_forbidden' }, 403);
    const input = await body(request);
    const form = readTemplateForm(input, current, admin);
    if (form.error) return json({ error: form.error, ...(form.field ? { field: form.field } : {}), ...(form.placeholder ? { placeholder: form.placeholder } : {}), ...(form.index !== undefined ? { index: form.index } : {}) }, form.status || 400);
    if (form.fields._steps) {
      const usable = await assertAssets(env, form.fields._steps, admin);
      if (usable.error) return json(usable, 400);
    }
    const nextName = form.fields.name || current.name;
    const nextScope = form.fields.scope || current.scope;
    if ((form.fields.name || form.fields.scope) && (form.fields.status || current.status) === 'active') {
      const taken = await nameTaken(env, nextName, nextScope, current.owner_admin_id || admin.id, current.id);
      if (taken) return json({ error: 'brief_template_exists', template_id: taken.id }, 409);
    }
    const stepsChanged = form.fields.steps !== undefined && form.fields.steps !== current.steps;
    const bodyChanged = form.fields.body !== undefined && form.fields.body !== (current.body ?? '');
    const assignments = [];
    const values = [];
    for (const key of ['name', 'task_type', 'scope', 'status', 'steps', 'body']) {
      if (form.fields[key] !== undefined) { assignments.push(`${key} = ?`); values.push(form.fields[key]); }
    }
    if (stepsChanged || bodyChanged) { assignments.push('version = version + 1'); }
    if (assignments.length) {
      await env.DB.prepare(`UPDATE brief_templates SET ${assignments.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(...values, current.id).run();
    }
    const updated = await loadTemplate(env, current.id);
    queueTemplateKnowledge(env, ctx, updated);
    return json({ template: templateView(updated) });
  }
  return null;
}

export async function syncTaskBrief(env, task, admin) {
  await ensureBriefs(env);
  if (!task.brief_template_id) return { error: 'brief_template_required' };
  const template = await loadTemplate(env, Number(task.brief_template_id));
  if (!template || !templateVisible(template, admin)) return { error: 'brief_template_not_found' };
  await env.DB.prepare('UPDATE tasks SET brief_body = ?, brief_template_version = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .bind(templateBody(template), template.version, task.id).run();
  return { ok: true };
}
