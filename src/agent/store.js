// Agent 的建表、上限配置、用量计数与采集插件令牌（migrations/0029_agent_runs.sql）
import { getSetting, setSetting } from '../common.js';

let agentTablesReady = false;
// CI 只部署代码不跑迁移：这里幂等建表
export async function ensureAgentTables(env) {
  if (agentTablesReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS agent_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, subject_type TEXT NOT NULL, subject_id INTEGER NOT NULL,
      trigger TEXT NOT NULL, triggered_by INTEGER, status TEXT NOT NULL, step TEXT, context_json TEXT, output_json TEXT,
      decision TEXT, error TEXT, error_detail TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, finished_at TEXT)`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS agent_runs_subject ON agent_runs(subject_type, subject_id)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS agent_runs_status ON agent_runs(status)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS agent_runs_created ON agent_runs(created_at)'),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS browser_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL, purpose TEXT NOT NULL, url TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued', runner_id INTEGER, claimed_at TEXT, finished_at TEXT, error TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (run_id) REFERENCES agent_runs(id))`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS browser_jobs_status ON browser_jobs(status)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS browser_jobs_run ON browser_jobs(run_id)'),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS llm_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL, kind TEXT NOT NULL, input_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued', executor TEXT, claimed_by INTEGER, claimed_at TEXT, finished_at TEXT,
      result_json TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (run_id) REFERENCES agent_runs(id))`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS llm_jobs_status ON llm_jobs(status)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS llm_jobs_run ON llm_jobs(run_id)'),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS account_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, platform_account_id INTEGER NOT NULL, run_id INTEGER, decision TEXT NOT NULL,
      risk_points INTEGER, confidence TEXT, report_json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS account_checks_account ON account_checks(platform_account_id, id)'),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS agent_runners (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, token_prefix TEXT NOT NULL,
      created_by INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, last_seen_at TEXT, version TEXT, revoked_at TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS agent_conversations (
      id TEXT PRIMARY KEY, admin_id INTEGER NOT NULL, title TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS agent_conversations_admin ON agent_conversations(admin_id, updated_at DESC)'),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS agent_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
      steps_json TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS agent_messages_conversation ON agent_messages(conversation_id, id)')
  ]);
  const runCols = new Set((await env.DB.prepare('PRAGMA table_info(agent_runs)').all()).results.map(col => col.name));
  if (!runCols.has('error_detail')) await env.DB.prepare('ALTER TABLE agent_runs ADD COLUMN error_detail TEXT').run();
  agentTablesReady = true;
}

// 上限：自动触发默认关闭（只手动），其余为每天/每小时的硬上限，超出即停
export const LIMITS_KEY = 'agent_limits';
export const DEFAULT_LIMITS = Object.freeze({
  auto_mode: 'manual',
  daily_runs: 30,
  daily_pages: 150,
  hourly_pages: 40,
  daily_llm_jobs: 30
});
const LIMIT_RANGES = { daily_runs: [0, 1000], daily_pages: [0, 5000], hourly_pages: [0, 500], daily_llm_jobs: [0, 1000] };

export async function getLimits(env) {
  const raw = await getSetting(env, LIMITS_KEY);
  let saved = {};
  try { saved = raw ? JSON.parse(raw) : {}; } catch {}
  return { ...DEFAULT_LIMITS, ...saved };
}

export function readLimits(input, current) {
  const next = { ...current };
  if (input.auto_mode !== undefined) {
    if (!['manual', 'auto'].includes(input.auto_mode)) return { error: 'invalid_agent_limits' };
    next.auto_mode = input.auto_mode;
  }
  for (const [key, [min, max]] of Object.entries(LIMIT_RANGES)) {
    if (input[key] === undefined) continue;
    const value = Number(input[key]);
    if (!Number.isInteger(value) || value < min || value > max) return { error: 'invalid_agent_limits', field: key };
    next[key] = value;
  }
  return { limits: next };
}

export async function saveLimits(env, limits) {
  await setSetting(env, LIMITS_KEY, JSON.stringify(limits));
}

// 计数按北京时间自然日；D1 的 CURRENT_TIMESTAMP 是 UTC，统一加 8 小时再取日期
const BJ_DAY = "date(datetime(?, '+8 hours'))";
export const bjDayOf = column => BJ_DAY.replace('?', column);
const todayBj = "date(datetime('now', '+8 hours'))";

export async function usageToday(env) {
  const row = await env.DB.prepare(`SELECT
    (SELECT COUNT(*) FROM agent_runs WHERE ${bjDayOf('created_at')} = ${todayBj}) AS runs,
    (SELECT COUNT(*) FROM browser_jobs WHERE claimed_at IS NOT NULL AND ${bjDayOf('claimed_at')} = ${todayBj}) AS pages,
    (SELECT COUNT(*) FROM browser_jobs WHERE claimed_at >= datetime('now', '-1 hour')) AS pages_last_hour,
    (SELECT COUNT(*) FROM llm_jobs WHERE claimed_at IS NOT NULL AND ${bjDayOf('claimed_at')} = ${todayBj}) AS llm_jobs`).first();
  return { runs: Number(row?.runs || 0), pages: Number(row?.pages || 0), pages_last_hour: Number(row?.pages_last_hour || 0), llm_jobs: Number(row?.llm_jobs || 0) };
}

export async function usageHistory(env, days = 30) {
  const since = `date(datetime('now', '+8 hours'), '-${Number(days) - 1} days')`;
  const [runs, pages, llm] = await Promise.all([
    env.DB.prepare(`SELECT ${bjDayOf('created_at')} AS day, COUNT(*) AS n FROM agent_runs WHERE ${bjDayOf('created_at')} >= ${since} GROUP BY day`).all(),
    env.DB.prepare(`SELECT ${bjDayOf('claimed_at')} AS day, COUNT(*) AS n FROM browser_jobs WHERE claimed_at IS NOT NULL AND ${bjDayOf('claimed_at')} >= ${since} GROUP BY day`).all(),
    env.DB.prepare(`SELECT ${bjDayOf('claimed_at')} AS day, COUNT(*) AS n FROM llm_jobs WHERE claimed_at IS NOT NULL AND ${bjDayOf('claimed_at')} >= ${since} GROUP BY day`).all()
  ]);
  const map = new Map();
  const add = (rows, key) => { for (const row of rows.results || []) { const entry = map.get(row.day) || { day: row.day, runs: 0, pages: 0, llm_jobs: 0 }; entry[key] = Number(row.n); map.set(row.day, entry); } };
  add(runs, 'runs'); add(pages, 'pages'); add(llm, 'llm_jobs');
  return [...map.values()].sort((a, b) => a.day.localeCompare(b.day));
}

export async function usageMonth(env) {
  const month = "strftime('%Y-%m', datetime('now', '+8 hours'))";
  const row = await env.DB.prepare(`SELECT
    (SELECT COUNT(*) FROM agent_runs WHERE strftime('%Y-%m', datetime(created_at, '+8 hours')) = ${month}) AS runs,
    (SELECT COUNT(*) FROM browser_jobs WHERE claimed_at IS NOT NULL AND strftime('%Y-%m', datetime(claimed_at, '+8 hours')) = ${month}) AS pages,
    (SELECT COUNT(*) FROM llm_jobs WHERE claimed_at IS NOT NULL AND strftime('%Y-%m', datetime(claimed_at, '+8 hours')) = ${month}) AS llm_jobs`).first();
  return { runs: Number(row?.runs || 0), pages: Number(row?.pages || 0), llm_jobs: Number(row?.llm_jobs || 0) };
}

// 采集插件令牌：dzdpr_ 开头，与管理员接口令牌（dzdp_）分开，只能调用 /api/agent/*
export const RUNNER_PREFIX = 'dzdpr_';
async function sha256(value) {
  const data = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(data)].map(x => x.toString(16).padStart(2, '0')).join('');
}
function newRunnerSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return RUNNER_PREFIX + btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export async function createRunner(env, name, adminId) {
  const secret = newRunnerSecret();
  const result = await env.DB.prepare('INSERT INTO agent_runners (name, token_hash, token_prefix, created_by) VALUES (?, ?, ?, ?)')
    .bind(name, await sha256(secret), secret.slice(0, 12), adminId).run();
  return { id: result.meta.last_row_id, name, token_prefix: secret.slice(0, 12), secret };
}

export async function runnerFromRequest(request, env) {
  const raw = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!raw.startsWith(RUNNER_PREFIX) || raw.length < 20) return null;
  await ensureAgentTables(env);
  return env.DB.prepare('SELECT id, name FROM agent_runners WHERE token_hash = ? AND revoked_at IS NULL').bind(await sha256(raw)).first();
}

export async function touchRunner(env, runnerId, version) {
  await env.DB.prepare('UPDATE agent_runners SET last_seen_at = CURRENT_TIMESTAMP, version = COALESCE(?, version) WHERE id = ?')
    .bind(version ? String(version).slice(0, 40) : null, runnerId).run();
}
