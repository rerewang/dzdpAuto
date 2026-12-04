// worker.js 与各业务模块共用的基础工具
export const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" }
});

export async function body(request) {
  try { return await request.json(); } catch { return {}; }
}

export const text = value => typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
export const optionalText = value => text(value) || null;

let settingsReady = false;
export async function ensureSettings(env) {
  if (settingsReady) return;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)').run();
  settingsReady = true;
}
export async function getSetting(env, key) {
  await ensureSettings(env);
  const row = await env.DB.prepare('SELECT value FROM app_settings WHERE key = ?').bind(key).first();
  return row?.value ?? null;
}
export const upsertSettingSql = 'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP';
export async function setSetting(env, key, value) {
  await ensureSettings(env);
  await env.DB.prepare(upsertSettingSql).bind(key, value).run();
}

// D1 单条语句最多绑定 100 个参数：id 列表统一以一个 JSON 参数传入，配合 json_each 展开
export const idList = values => JSON.stringify([...new Set((values || []).map(Number).filter(Number.isInteger))]);

// 业务日期按北京时间计算（YYYY-MM-DD）
export const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const isValidDate = value => DATE_PATTERN.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
export const beijingToday = (offsetDays = 0) => new Date(Date.now() + 8 * 3600_000 + offsetDays * 86400_000).toISOString().slice(0, 10);

// 金额以「元」输入，最多两位小数，数据库按「分」保存
export function parseAmountCents(raw) {
  const value = String(raw).trim();
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(value)) return null;
  return Math.round(Number(value) * 100);
}
export const centsToYuan = cents => cents === null || cents === undefined ? null : Number(cents) / 100;
