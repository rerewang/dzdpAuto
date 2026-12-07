// Agent 账号检查的状态机与接口。
// 每次外部回调（采集插件交回页面、Codex 提交判断）进来时同步推进到下一步，不需要常驻流程。
// 状态：waiting_browser（等插件抓页）→ waiting_llm（等 Codex 判断）→ done；异常为 blocked / failed / cancelled / paused_quota。
import { json, body, text, beijingToday } from '../common.js';
import { getIndustries } from '../shops.js';
import {
  ensureAgentTables, getLimits, readLimits, saveLimits, usageToday, usageMonth, usageHistory,
  createRunner, runnerFromRequest, touchRunner
} from './store.js';
import { parseProfile, parseReviews, detectBlocked, pageFacts, describePageFailure } from './account-check/parse.js';
import { prescreen, buildReport, windowStart } from './account-check/score.js';
import { LABEL_KIND, LABEL_RULES, LABEL_OUTPUT_SCHEMA, PROMPT_VERSION, buildLabelInput, industryChoices, validateLabelResult, labelsToMap } from './account-check/labeling.js';
import { scheduleLabelExecution } from './label-exec.js';
import { getModelConfig, modelView, readModelConfig, saveModelConfig, completeChat } from './model.js';
import { runChat, chatSseFrame } from './chat.js';
import { completeChatTurn, listConversations, getConversation, renameConversation, deleteConversation, readConversationTitle } from './conversations.js';

export const AGENT_ACCOUNT_CHECK = 'account_check';
const ACTIVE = ['waiting_browser', 'waiting_llm', 'paused_quota'];
const MAX_REVIEW_PAGES = 5;
const MAX_HTML_CHARS = 3_000_000;
const RUN_LIST_LIMIT = 50;

const parseJson = value => { try { return value ? JSON.parse(value) : null; } catch { return null; } };
const profileUrl = uid => `https://www.dianping.com/member/${uid}`;
const reviewsUrl = (uid, page) => `https://www.dianping.com/member/${uid}/reviews${page > 1 ? `?pg=${page}` : ''}`;

async function saveRun(env, id, fields) {
  const keys = Object.keys(fields);
  await env.DB.prepare(`UPDATE agent_runs SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .bind(...keys.map(k => fields[k] && typeof fields[k] === 'object' ? JSON.stringify(fields[k]) : fields[k]), id).run();
}
async function queuePage(env, runId, purpose, url) {
  await env.DB.prepare('INSERT INTO browser_jobs (run_id, purpose, url) VALUES (?, ?, ?)').bind(runId, purpose, url).run();
}
const loadRun = (env, id) => env.DB.prepare('SELECT * FROM agent_runs WHERE id = ?').bind(id).first();

// 发起一次账号检查。同一账号已有进行中的检查时直接返回它，不重复排队
export async function startAccountCheck(env, { accountId, trigger, adminId = null }) {
  await ensureAgentTables(env);
  const account = await env.DB.prepare('SELECT id, uid FROM platform_accounts WHERE id = ?').bind(accountId).first();
  if (!account) return { error: 'platform_account_not_found', status: 404 };
  const active = await env.DB.prepare(`SELECT * FROM agent_runs WHERE agent = ? AND subject_type = 'platform_account' AND subject_id = ?
    AND status IN (${ACTIVE.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 1`).bind(AGENT_ACCOUNT_CHECK, accountId, ...ACTIVE).first();
  if (active) return { run: active, existing: true };
  const [limits, usage] = await Promise.all([getLimits(env), usageToday(env)]);
  const overQuota = usage.runs >= limits.daily_runs;
  if (overQuota && trigger === 'manual') return { error: 'agent_quota_exceeded', status: 429, quota: 'daily_runs' };
  const context = { uid: account.uid, as_of: beijingToday(), reviews: [], pages_fetched: 0, limitations: [] };
  const result = await env.DB.prepare(`INSERT INTO agent_runs (agent, subject_type, subject_id, trigger, triggered_by, status, step, context_json, error)
    VALUES (?, 'platform_account', ?, ?, ?, ?, ?, ?, ?)`)
    .bind(AGENT_ACCOUNT_CHECK, accountId, trigger, adminId, overQuota ? 'paused_quota' : 'waiting_browser', 'profile', JSON.stringify(context), overQuota ? 'daily_runs' : null).run();
  const runId = result.meta.last_row_id;
  if (!overQuota) await queuePage(env, runId, 'profile', profileUrl(account.uid));
  return { run: await loadRun(env, runId), existing: false };
}

// 删除账号或达人时一并清掉检查数据（报告里有评价原文）。accountFilter 是返回账号 id 的子查询，放在同一个 batch 里、删账号之前执行
export async function agentCleanupStatements(env, accountFilter, ...params) {
  await ensureAgentTables(env);
  const runs = `SELECT id FROM agent_runs WHERE subject_type = 'platform_account' AND subject_id IN (${accountFilter})`;
  return [
    env.DB.prepare(`DELETE FROM browser_jobs WHERE run_id IN (${runs})`).bind(...params),
    env.DB.prepare(`DELETE FROM llm_jobs WHERE run_id IN (${runs})`).bind(...params),
    env.DB.prepare(`DELETE FROM account_checks WHERE platform_account_id IN (${accountFilter})`).bind(...params),
    env.DB.prepare(`DELETE FROM agent_runs WHERE subject_type = 'platform_account' AND subject_id IN (${accountFilter})`).bind(...params)
  ];
}

// 惰性回收：领取超时的任务退回排队；判断任务排队超过 24 小时，不带标签直接出结论（最高人工复核）
export async function sweepAgent(env) {
  await ensureAgentTables(env);
  // 超时的抓页任务保留原记录（已算进抓页用量），另排一个新任务
  const { results: stale } = await env.DB.prepare("SELECT id FROM browser_jobs WHERE status = 'claimed' AND claimed_at < datetime('now', '-10 minutes') LIMIT 50").all();
  if (stale.length) {
    await env.DB.batch(stale.flatMap(({ id }) => [
      env.DB.prepare("INSERT INTO browser_jobs (run_id, purpose, url) SELECT run_id, purpose, url FROM browser_jobs WHERE id = ? AND status = 'claimed'").bind(id),
      env.DB.prepare("UPDATE browser_jobs SET status = 'expired', error = 'claim_timeout', finished_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'claimed'").bind(id)
    ]));
  }
  await env.DB.prepare("UPDATE llm_jobs SET status = 'queued', claimed_by = NULL WHERE status = 'claimed' AND claimed_at < datetime('now', '-30 minutes')").run();
  const { results: expired } = await env.DB.prepare("SELECT id, run_id FROM llm_jobs WHERE status = 'queued' AND created_at < datetime('now', '-24 hours') LIMIT 20").all();
  for (const job of expired) {
    await env.DB.prepare("UPDATE llm_jobs SET status = 'expired', finished_at = CURRENT_TIMESTAMP, error = 'no_executor_24h' WHERE id = ? AND status = 'queued'").bind(job.id).run();
    const run = await loadRun(env, job.run_id);
    if (run?.status === 'waiting_llm') await finishRun(env, run, parseJson(run.context_json), null, ['24 小时内没有 Codex 领取判断任务']);
  }
}

async function failRun(env, run, error, status = 'failed', errorDetail = null) {
  await saveRun(env, run.id, {
    status,
    error,
    error_detail: errorDetail ? String(errorDetail).slice(0, 500) : null,
    ...(status === 'failed' ? { finished_at: new Date().toISOString().replace('T', ' ').slice(0, 19) } : {})
  });
}

// 解析失败时记下页面事实。原始 HTML 不入库
function pageFailureDetail(run, job, html, finalUrl, error, hasHtml = true) {
  const context = parseJson(run.context_json) || {};
  const facts = hasHtml ? pageFacts(html, finalUrl) : { title: '', excerpt: '', page_uid: null, bytes: 0, final_url: '', markers: {}, omitted: true };
  return describePageFailure({ error, expectedUid: context.uid, requestedUrl: job?.url || '', facts });
}

async function failParsedPage(env, run, job, html, finalUrl, scope, error) {
  const detail = pageFailureDetail(run, job, html, finalUrl, error);
  await env.DB.prepare('UPDATE browser_jobs SET error = ? WHERE id = ?').bind(detail, job.id).run();
  return failRun(env, run, `${scope}_${error}`, 'failed', detail);
}

export async function applyLabelResult(env, job, labels) {
  await env.DB.prepare("UPDATE llm_jobs SET status = 'done', result_json = ?, finished_at = CURRENT_TIMESTAMP, error = NULL WHERE id = ?").bind(JSON.stringify(labels), job.id).run();
  const run = await loadRun(env, job.run_id);
  if (run?.status === 'waiting_llm') return finishRun(env, run, parseJson(run.context_json), labels);
  return null;
}

async function finishRun(env, run, context, labels, extraLimitations = []) {
  const report = buildReport({
    uid: context.uid, asOf: context.as_of, profile: context.profile || {}, gate: context.gate,
    reviews: context.reviews || [], labels: labels ? labelsToMap(labels) : null,
    limitations: [...(context.limitations || []), ...extraLimitations],
    pagesIncomplete: Boolean(context.pages_incomplete), sources: { pages_fetched: context.pages_fetched }
  });
  const risk = report.risk_assessment;
  const nickname = context.profile?.display_name ? String(context.profile.display_name).slice(0, 60) : null;
  await env.DB.batch([
    env.DB.prepare('INSERT INTO account_checks (platform_account_id, run_id, decision, risk_points, confidence, report_json) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(run.subject_id, run.id, risk.decision, risk.risk_points, risk.confidence, JSON.stringify(report)),
    env.DB.prepare('UPDATE platform_accounts SET check_report = ?, checked_at = CURRENT_TIMESTAMP, nickname = COALESCE(?, nickname) WHERE id = ?')
      .bind(report.summary.slice(0, 10000), nickname, run.subject_id),
    env.DB.prepare("UPDATE agent_runs SET status = 'done', step = 'done', decision = ?, output_json = ?, error = NULL, error_detail = NULL, finished_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .bind(risk.decision, JSON.stringify({ decision: risk.decision, risk_points: risk.risk_points, confidence: risk.confidence, summary: report.summary }), run.id)
  ]);
  return report;
}

// 评价页抓完：需要模型判断就排一个 label 任务，否则直接出结论
async function afterReviews(env, run, context, ctx) {
  const start = windowStart(context.as_of);
  const inWindow = context.reviews.filter(r => r.published_at && r.published_at >= start && r.published_at <= context.as_of);
  if (!inWindow.length) return finishRun(env, run, context, []);
  const input = buildLabelInput(inWindow, industryChoices(await getIndustries(env)));
  await env.DB.prepare('INSERT INTO llm_jobs (run_id, kind, input_json) VALUES (?, ?, ?)').bind(run.id, LABEL_KIND, JSON.stringify(input)).run();
  await saveRun(env, run.id, { status: 'waiting_llm', step: 'label', context_json: context });
  scheduleLabelExecution(env, ctx);
}

async function onPage(env, run, job, html, capturedAtMs, ctx, finalUrl = '') {
  const context = parseJson(run.context_json) || {};
  context.pages_fetched = (context.pages_fetched || 0) + 1;
  if (job.purpose === 'profile') {
    const profile = parseProfile(html, context.uid);
    if (!profile.ok) return failParsedPage(env, run, job, html, finalUrl, 'profile', profile.error);
    context.profile = profile;
    context.gate = prescreen(profile, context.as_of);
    if (context.gate.result !== 'pass') return finishRun(env, run, context, null);
    await queuePage(env, run.id, 'reviews-1', reviewsUrl(context.uid, 1));
    return saveRun(env, run.id, { step: 'reviews-1', context_json: context });
  }
  const page = Number(job.purpose.split('-')[1]) || 1;
  const parsed = parseReviews(html, { uid: context.uid, page, capturedAtMs });
  if (!parsed.ok) return failParsedPage(env, run, job, html, finalUrl, 'reviews', parsed.error);
  const known = new Set(context.reviews.map(r => r.review_id));
  for (const item of parsed.items) if (!known.has(item.review_id)) context.reviews.push(item);
  const dated = parsed.items.filter(r => r.published_at).map(r => r.published_at).sort();
  const reachedStart = dated.length > 0 && dated[0] < windowStart(context.as_of);
  if (parsed.has_next && !reachedStart && parsed.items.length) {
    if (page >= MAX_REVIEW_PAGES) context.pages_incomplete = true;
    else {
      await queuePage(env, run.id, `reviews-${page + 1}`, reviewsUrl(context.uid, page + 1));
      return saveRun(env, run.id, { step: `reviews-${page + 1}`, context_json: context });
    }
  }
  return afterReviews(env, run, context, ctx);
}

// ---------- 采集插件接口：/api/agent/*，用 dzdpr_ 令牌 ----------
export async function handleRunnerRoutes(request, env, path, ctx) {
  if (!path.startsWith('/api/agent/')) return null;
  const runner = await runnerFromRequest(request, env);
  if (!runner) return json({ error: 'runner_auth_required' }, 401);
  const url = new URL(request.url);
  await touchRunner(env, runner.id, url.searchParams.get('v'));

  if (request.method === 'GET' && path === '/api/agent/ping') return json({ ok: true, runner: { id: runner.id, name: runner.name } });

  if (request.method === 'POST' && path === '/api/agent/browser-jobs/claim') {
    await sweepAgent(env);
    const [limits, usage] = await Promise.all([getLimits(env), usageToday(env)]);
    if (usage.pages >= limits.daily_pages) return json({ job: null, reason: 'daily_pages' });
    if (usage.pages_last_hour >= limits.hourly_pages) return json({ job: null, reason: 'hourly_pages' });
    const job = await env.DB.prepare(`UPDATE browser_jobs SET status = 'claimed', runner_id = ?, claimed_at = CURRENT_TIMESTAMP
      WHERE id = (SELECT id FROM browser_jobs WHERE status = 'queued' ORDER BY id LIMIT 1) AND status = 'queued'
      RETURNING id, url, purpose`).bind(runner.id).first();
    return json({ job: job || null, reason: job ? null : 'empty' });
  }

  const jobMatch = path.match(/^\/api\/agent\/browser-jobs\/(\d+)\/(html|blocked)$/);
  if (jobMatch && request.method === 'POST') {
    const job = await env.DB.prepare('SELECT * FROM browser_jobs WHERE id = ?').bind(Number(jobMatch[1])).first();
    if (!job) return json({ error: 'browser_job_not_found' }, 404);
    if (job.status !== 'claimed' || Number(job.runner_id) !== Number(runner.id)) return json({ error: 'browser_job_not_claimed' }, 409);
    const run = await loadRun(env, job.run_id);
    if (jobMatch[2] === 'blocked') {
      const input = await body(request);
      const reason = text(input.reason).slice(0, 60) || 'verification_required';
      await env.DB.prepare("UPDATE browser_jobs SET status = 'blocked', error = ?, finished_at = CURRENT_TIMESTAMP WHERE id = ?").bind(reason, job.id).run();
      if (run && run.status === 'waiting_browser') await failRun(env, run, `browser_${reason}`, 'blocked', pageFailureDetail(run, job, '', '', reason, false));
      return json({ success: true });
    }
    const html = await request.text();
    if (html.length > MAX_HTML_CHARS) return json({ error: 'html_too_large' }, 413);
    const pageUrl = url.searchParams.get('final_url') || '';
    const blocked = detectBlocked(html, pageUrl);
    if (blocked) {
      await env.DB.prepare("UPDATE browser_jobs SET status = 'blocked', error = ?, finished_at = CURRENT_TIMESTAMP WHERE id = ?").bind(blocked, job.id).run();
      if (run && run.status === 'waiting_browser') await failRun(env, run, `browser_${blocked}`, 'blocked', pageFailureDetail(run, job, html, pageUrl, blocked));
      return json({ success: true, blocked });
    }
    await env.DB.prepare("UPDATE browser_jobs SET status = 'done', finished_at = CURRENT_TIMESTAMP WHERE id = ?").bind(job.id).run();
    if (run && run.status === 'waiting_browser') await onPage(env, run, job, html, Date.now(), ctx, pageUrl);
    const after = run ? await loadRun(env, run.id) : null;
    return json({ success: true, run_status: after?.status || null });
  }
  return json({ error: 'not_found' }, 404);
}

// ---------- 后台接口 ----------
const RUN_SELECT = `SELECT r.id, r.agent, r.subject_id AS platform_account_id, r.trigger, r.triggered_by, r.status, r.step, r.decision, r.error, r.error_detail,
  r.output_json, r.created_at, r.updated_at, r.finished_at, pa.uid, pa.nickname, pa.member_id, m.member_code,
  ta.display_name AS triggered_by_display_name, ta.username AS triggered_by_username
  FROM agent_runs r
  LEFT JOIN platform_accounts pa ON pa.id = r.subject_id
  LEFT JOIN members m ON m.id = pa.member_id
  LEFT JOIN admins ta ON ta.id = r.triggered_by`;
// 普通运营只看自己发起的，或自己能看到的达人的检查
const OPERATOR_SCOPE = `(r.triggered_by = ? OR m.created_by_admin_id = ? OR EXISTS (
  SELECT 1 FROM task_registrations tr JOIN tasks t ON t.id = tr.task_id WHERE tr.member_id = m.id AND t.owner_admin_id = ?))`;
const runView = ({ output_json, ...row }) => ({ ...row, output: parseJson(output_json) });
const STATUS_FILTERS = {
  running: "r.status IN ('waiting_browser', 'waiting_llm')",
  waiting_browser: "r.status = 'waiting_browser'",
  waiting_llm: "r.status = 'waiting_llm'",
  attention: "(r.status IN ('blocked', 'paused_quota') OR (r.status = 'done' AND r.decision = '人工复核'))",
  failed: "r.status = 'failed'",
  done: "r.status = 'done'"
};

async function visibleRun(env, admin, id) {
  const scope = admin.isSuper ? '' : ` AND ${OPERATOR_SCOPE}`;
  return env.DB.prepare(`${RUN_SELECT} WHERE r.id = ?${scope}`).bind(id, ...(admin.isSuper ? [] : [admin.id, admin.id, admin.id])).first();
}

// 达人详情里每个账号带上最近一次检查结论和进行中的检查
export async function attachAccountChecks(env, accounts) {
  if (!accounts.length) return accounts;
  await ensureAgentTables(env);
  const ids = JSON.stringify(accounts.map(a => a.id));
  const [checks, runs] = await Promise.all([
    env.DB.prepare(`SELECT c.id, c.platform_account_id, c.run_id, c.decision, c.risk_points, c.confidence, c.created_at, c.report_json,
      (SELECT COUNT(*) FROM account_checks x WHERE x.platform_account_id = c.platform_account_id) AS check_count
      FROM account_checks c WHERE c.id IN (SELECT MAX(id) FROM account_checks WHERE platform_account_id IN (SELECT value FROM json_each(?)) GROUP BY platform_account_id)`).bind(ids).all(),
    env.DB.prepare(`SELECT id, subject_id, status, step, error, created_at FROM agent_runs WHERE agent = ? AND subject_type = 'platform_account'
      AND subject_id IN (SELECT value FROM json_each(?)) AND id IN (SELECT MAX(id) FROM agent_runs WHERE subject_type = 'platform_account' GROUP BY subject_id)`).bind(AGENT_ACCOUNT_CHECK, ids).all()
  ]);
  const checkBy = new Map(checks.results.map(c => [c.platform_account_id, c]));
  const runBy = new Map(runs.results.map(r => [r.subject_id, r]));
  for (const account of accounts) {
    const c = checkBy.get(account.id);
    account.latest_check = c ? { ...checkCard(parseJson(c.report_json)), id: c.id, run_id: c.run_id, decision: c.decision, risk_points: c.risk_points, confidence: c.confidence, created_at: c.created_at, check_count: c.check_count } : null;
    const r = runBy.get(account.id);
    account.agent_run = r && r.status !== 'done' ? { id: r.id, status: r.status, step: r.step, error: r.error, created_at: r.created_at } : null;
  }
  return accounts;
}

// 账号卡片需要的精简结论：预筛三项、30 天关键指标、风险信号和证据
function checkCard(report) {
  if (!report) return {};
  const stats = report.reviews_30d?.statistics;
  const items = report.reviews_30d?.items || [];
  const evidence = new Set((report.risk_assessment?.signals || []).flatMap(s => s.evidence_review_ids || []));
  return {
    as_of: report.request?.requested_at,
    prescreen: report.prescreen?.checks || null,
    ip_location: report.account?.ip_location ?? null,
    vip_visible: report.account?.account_level?.vip_visible ?? null,
    registered_at: report.account?.account_level?.registered_at ?? null,
    social: report.account?.social || null,
    review_count_30d: report.reviews_30d?.count ?? 0,
    max_per_day: stats?.max_per_day ?? null,
    max_rolling_7d: stats?.max_rolling_7d ?? null,
    cross_city: report.geo_statistics?.cross_city_count ?? null,
    industries: (report.industry_statistics || []).map(x => ({ industry: x.industry, count: x.count })),
    signals: (report.risk_assessment?.signals || []).map(s => ({ rule_id: s.rule_id, points: s.points, observed_value: s.observed_value, threshold: s.threshold })),
    evidence: items.filter(r => evidence.has(r.review_id)).slice(0, 10).map(r => ({ review_id: r.review_id, store_name: r.store_name, published_at: r.published_at, url: r.url })),
    limitations: report.limitations || [],
    summary: report.summary || ''
  };
}

async function retryRun(env, run) {
  if (run.status === 'blocked') {
    // 被拦截的那次抓取保留（已算进用量），重新排一个同样的页面
    const requeued = await env.DB.prepare(`INSERT INTO browser_jobs (run_id, purpose, url) SELECT run_id, purpose, url FROM browser_jobs
      WHERE id = (SELECT MAX(id) FROM browser_jobs WHERE run_id = ? AND status = 'blocked')`).bind(run.id).run();
    if (requeued.meta.changes) { await saveRun(env, run.id, { status: 'waiting_browser', error: null, error_detail: null }); return null; }
  }
  if (run.status === 'paused_quota') {
    const [limits, usage] = await Promise.all([getLimits(env), usageToday(env)]);
    if (usage.runs > limits.daily_runs) return { error: 'agent_quota_exceeded', status: 429, quota: 'daily_runs' };
  }
  // 其余情况从头重新检查（重新抓主页），沿用同一条运行记录
  const account = await env.DB.prepare('SELECT uid FROM platform_accounts WHERE id = ?').bind(run.subject_id).first();
  if (!account) return { error: 'platform_account_not_found', status: 404 };
  await env.DB.batch([
    env.DB.prepare("UPDATE browser_jobs SET status = 'cancelled' WHERE run_id = ? AND status IN ('queued', 'claimed', 'blocked')").bind(run.id),
    env.DB.prepare("UPDATE llm_jobs SET status = 'cancelled' WHERE run_id = ? AND status IN ('queued', 'claimed')").bind(run.id)
  ]);
  const context = { uid: account.uid, as_of: beijingToday(), reviews: [], pages_fetched: 0, limitations: [] };
  await saveRun(env, run.id, { status: 'waiting_browser', step: 'profile', context_json: context, error: null, error_detail: null, decision: null, output_json: null, finished_at: null });
  await queuePage(env, run.id, 'profile', profileUrl(account.uid));
  return null;
}

export async function handleAgentAdminRoutes(request, env, url, path, admin, { canSeeMember, dispatch }) {
  const checkMatch = path.match(/^\/api\/admin\/members\/(\d+)\/accounts\/(\d+)\/checks$/);
  if (!checkMatch && !path.startsWith('/api/admin/agent/')) return null;
  await ensureAgentTables(env);

  if (checkMatch) {
    const memberId = Number(checkMatch[1]), accountId = Number(checkMatch[2]);
    const account = await env.DB.prepare('SELECT id FROM platform_accounts WHERE id = ? AND member_id = ?').bind(accountId, memberId).first();
    if (!account || (!admin.isSuper && !await canSeeMember(memberId))) return json({ error: 'platform_account_not_found' }, 404);
    if (request.method === 'POST') {
      const result = await startAccountCheck(env, { accountId, trigger: 'manual', adminId: admin.id });
      if (result.error) return json({ error: result.error, quota: result.quota }, result.status);
      return json({ run: runView(await visibleRun(env, { isSuper: true }, result.run.id)), existing: result.existing }, result.existing ? 200 : 201);
    }
    if (request.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT id, run_id, decision, risk_points, confidence, created_at, report_json FROM account_checks WHERE platform_account_id = ? ORDER BY id DESC LIMIT 20').bind(accountId).all();
      const [withRun] = await attachAccountChecks(env, [{ id: accountId }]);
      return json({ checks: results.map(({ report_json, ...c }) => ({ ...c, ...checkCard(parseJson(report_json)) })), agent_run: withRun.agent_run });
    }
    return json({ error: 'not_found' }, 404);
  }

  if (request.method === 'GET' && path === '/api/admin/agent/runs') {
    await sweepAgent(env);
    const where = [], params = [];
    const filter = STATUS_FILTERS[url.searchParams.get('status')];
    if (filter) where.push(filter);
    if (!admin.isSuper) { where.push(OPERATOR_SCOPE); params.push(admin.id, admin.id, admin.id); }
    const accountId = Number(url.searchParams.get('platform_account_id'));
    if (accountId) { where.push('r.subject_id = ?'); params.push(accountId); }
    const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
    const { results } = await env.DB.prepare(`${RUN_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.id DESC LIMIT ? OFFSET ?`)
      .bind(...params, RUN_LIST_LIMIT + 1, (page - 1) * RUN_LIST_LIMIT).all();
    const scope = admin.isSuper ? '' : ` WHERE ${OPERATOR_SCOPE}`;
    const countRows = await env.DB.prepare(`SELECT r.status, COUNT(*) AS n FROM agent_runs r LEFT JOIN platform_accounts pa ON pa.id = r.subject_id LEFT JOIN members m ON m.id = pa.member_id${scope} GROUP BY r.status`)
      .bind(...(admin.isSuper ? [] : [admin.id, admin.id, admin.id])).all();
    const counts = Object.fromEntries(countRows.results.map(r => [r.status, Number(r.n)]));
    return json({ runs: results.slice(0, RUN_LIST_LIMIT).map(runView), has_more: results.length > RUN_LIST_LIMIT, page, counts });
  }

  const runMatch = path.match(/^\/api\/admin\/agent\/runs\/(\d+)(?:\/(retry|cancel))?$/);
  if (runMatch) {
    const run = await visibleRun(env, admin, Number(runMatch[1]));
    if (!run) return json({ error: 'agent_run_not_found' }, 404);
    if (request.method === 'GET' && !runMatch[2]) {
      const [pages, llm, check] = await Promise.all([
        env.DB.prepare('SELECT id, purpose, url, status, runner_id, claimed_at, finished_at, error, created_at FROM browser_jobs WHERE run_id = ? ORDER BY id').bind(run.id).all(),
        env.DB.prepare('SELECT id, kind, status, executor, claimed_at, finished_at, error, attempts, created_at FROM llm_jobs WHERE run_id = ? ORDER BY id').bind(run.id).all(),
        env.DB.prepare('SELECT id, decision, risk_points, confidence, created_at, report_json FROM account_checks WHERE run_id = ? ORDER BY id DESC LIMIT 1').bind(run.id).first()
      ]);
      const card = check ? { id: check.id, decision: check.decision, risk_points: check.risk_points, confidence: check.confidence, created_at: check.created_at, ...checkCard(parseJson(check.report_json)) } : null;
      return json({ run: runView(run), browser_jobs: pages.results, llm_jobs: llm.results, check: card });
    }
    if (request.method === 'POST' && runMatch[2] === 'cancel') {
      if (!ACTIVE.includes(run.status) && run.status !== 'blocked') return json({ error: 'agent_run_not_active' }, 409);
      await env.DB.batch([
        env.DB.prepare("UPDATE browser_jobs SET status = 'cancelled' WHERE run_id = ? AND status IN ('queued', 'claimed', 'blocked')").bind(run.id),
        env.DB.prepare("UPDATE llm_jobs SET status = 'cancelled' WHERE run_id = ? AND status IN ('queued', 'claimed')").bind(run.id),
        env.DB.prepare("UPDATE agent_runs SET status = 'cancelled', finished_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(run.id)
      ]);
      return json({ run: runView(await visibleRun(env, admin, run.id)) });
    }
    if (request.method === 'POST' && runMatch[2] === 'retry') {
      if (['waiting_browser', 'waiting_llm'].includes(run.status)) return json({ error: 'agent_run_active' }, 409);
      const raw = await loadRun(env, run.id);
      const failure = await retryRun(env, raw);
      if (failure) return json({ error: failure.error, quota: failure.quota }, failure.status);
      return json({ run: runView(await visibleRun(env, admin, run.id)) });
    }
    return json({ error: 'not_found' }, 404);
  }

  if (request.method === 'GET' && path === '/api/admin/agent/usage') {
    const [limits, today, month, history, runners, lastLlm, queue] = await Promise.all([
      getLimits(env), usageToday(env), usageMonth(env), usageHistory(env, 30),
      env.DB.prepare('SELECT id, name, token_prefix, last_seen_at, version, created_at, revoked_at FROM agent_runners WHERE revoked_at IS NULL ORDER BY id DESC').all(),
      env.DB.prepare("SELECT MAX(claimed_at) AS at FROM llm_jobs").first(),
      env.DB.prepare(`SELECT (SELECT COUNT(*) FROM browser_jobs WHERE status = 'queued') AS browser_queued,
        (SELECT COUNT(*) FROM llm_jobs WHERE status = 'queued') AS llm_queued`).first()
    ]);
    return json({ limits, today, month, history, runners: admin.isSuper ? runners.results : [], codex_last_claim_at: lastLlm?.at || null, queue });
  }

  if (path === '/api/admin/agent/limits') {
    if (request.method === 'GET') return json({ limits: await getLimits(env) });
    if (request.method === 'PUT') {
      if (!admin.isSuper) return json({ error: 'super_admin_required' }, 403);
      const parsed = readLimits(await body(request), await getLimits(env));
      if (parsed.error) return json(parsed, 400);
      await saveLimits(env, parsed.limits);
      return json({ limits: parsed.limits });
    }
  }

  if (path === '/api/admin/agent/runners' || path.startsWith('/api/admin/agent/runners/')) {
    if (!admin.isSuper) return json({ error: 'super_admin_required' }, 403);
    if (request.method === 'GET' && path === '/api/admin/agent/runners') {
      const { results } = await env.DB.prepare('SELECT id, name, token_prefix, created_at, last_seen_at, version, revoked_at FROM agent_runners ORDER BY id DESC').all();
      return json({ runners: results });
    }
    if (request.method === 'POST' && path === '/api/admin/agent/runners') {
      const name = text((await body(request)).name);
      if (!name) return json({ error: 'runner_name_required' }, 400);
      if (name.length > 40) return json({ error: 'runner_name_too_long' }, 400);
      return json({ runner: await createRunner(env, name, admin.id) }, 201);
    }
    const match = path.match(/^\/api\/admin\/agent\/runners\/(\d+)$/);
    if (match && request.method === 'DELETE') {
      const result = await env.DB.prepare('UPDATE agent_runners SET revoked_at = COALESCE(revoked_at, CURRENT_TIMESTAMP) WHERE id = ?').bind(Number(match[1])).run();
      if (!result.meta.changes) return json({ error: 'runner_not_found' }, 404);
      return json({ revoked: true });
    }
    return json({ error: 'not_found' }, 404);
  }

  // 给 Codex 的判断任务：领取 → 按规则判断 → 提交。任务里有达人评价原文，只开放给超级管理员
  if (request.method === 'POST' && path === '/api/admin/agent/llm-jobs/claim') {
    if (!admin.isSuper) return json({ error: 'super_admin_required' }, 403);
    await sweepAgent(env);
    const [limits, usage] = await Promise.all([getLimits(env), usageToday(env)]);
    if (usage.llm_jobs >= limits.daily_llm_jobs) return json({ job: null, reason: 'daily_llm_jobs' });
    const executor = text((await body(request)).executor).slice(0, 20) || 'codex';
    const job = await env.DB.prepare(`UPDATE llm_jobs SET status = 'claimed', claimed_by = ?, claimed_at = CURRENT_TIMESTAMP, executor = ?, attempts = attempts + 1
      WHERE id = (SELECT id FROM llm_jobs WHERE status = 'queued' ORDER BY id LIMIT 1) AND status = 'queued'
      RETURNING id, run_id, kind, input_json`).bind(admin.id, executor).first();
    if (!job) return json({ job: null, reason: 'empty' });
    return json({ job: {
      id: job.id, run_id: job.run_id, kind: job.kind, prompt_version: PROMPT_VERSION,
      rules: LABEL_RULES, output_schema: LABEL_OUTPUT_SCHEMA, input: parseJson(job.input_json),
      submit: `判断完成后调用 dzdp_submit_llm_job，id=${job.id}，result 为符合 output_schema 的对象。30 分钟内未提交会退回队列。`
    } });
  }

  const submitMatch = path.match(/^\/api\/admin\/agent\/llm-jobs\/(\d+)\/submit$/);
  if (request.method === 'POST' && submitMatch) {
    if (!admin.isSuper) return json({ error: 'super_admin_required' }, 403);
    const job = await env.DB.prepare('SELECT * FROM llm_jobs WHERE id = ?').bind(Number(submitMatch[1])).first();
    if (!job) return json({ error: 'llm_job_not_found' }, 404);
    if (job.status !== 'claimed') return json({ error: 'llm_job_not_claimed', status: job.status }, 409);
    const input = parseJson(job.input_json);
    const payload = await body(request);
    const result = typeof payload.result === 'string' ? parseJson(payload.result) : payload.result;
    const checked = validateLabelResult(input, result);
    if (checked.error) return json(checked, 400);
    const report = await applyLabelResult(env, job, checked.labels);
    return json({ success: true, run_id: job.run_id, decision: report?.risk_assessment?.decision || null });
  }

  if (path === '/api/admin/agent/model' || path === '/api/admin/agent/model/test') {
    const current = await getModelConfig(env);
    if (request.method === 'GET' && path === '/api/admin/agent/model') return json(modelView(current, { reveal: admin.isSuper }));
    if (!admin.isSuper) return json({ error: 'super_admin_required' }, 403);
    const input = await body(request);
    const parsed = readModelConfig(input, current);
    if (parsed.error) return json(parsed, 400);
    if (request.method === 'PUT' && path === '/api/admin/agent/model') {
      await saveModelConfig(env, parsed.config);
      return json({ model: modelView({ ...parsed.config, configured: Boolean(parsed.config.base_url && parsed.config.model && parsed.config.api_key) }, { reveal: true }) });
    }
    if (request.method === 'POST' && path === '/api/admin/agent/model/test') {
      const config = { ...parsed.config, configured: Boolean(parsed.config.base_url && parsed.config.model && parsed.config.api_key) };
      if (!config.configured) return json({ error: 'model_not_configured' }, 409);
      try {
        const message = await completeChat(config, { messages: [
          { role: 'system', content: '只回复 ok' },
          { role: 'user', content: 'ping' }
        ] });
        return json({ ok: true, reply: String(message.content || '').trim().slice(0, 80) || 'ok' });
      } catch (error) {
        return json({ error: 'model_request_failed', detail: String(error.message || error).slice(0, 180) }, 502);
      }
    }
  }

  if (request.method === 'GET' && path === '/api/admin/agent/conversations') {
    return json({ conversations: await listConversations(env, admin, url.searchParams.get('q')) });
  }
  const conversationMatch = path.match(/^\/api\/admin\/agent\/conversations\/([0-9a-f]{12})$/);
  if (conversationMatch) {
    const conversationId = conversationMatch[1];
    if (request.method === 'GET') {
      const conversation = await getConversation(env, admin, conversationId);
      if (!conversation) return json({ error: 'conversation_not_found' }, 404);
      return json({ conversation });
    }
    if (request.method === 'PUT') {
      const parsed = readConversationTitle(await body(request));
      if (parsed.error) return json(parsed, 400);
      const conversation = await renameConversation(env, admin, conversationId, parsed.title);
      if (!conversation) return json({ error: 'conversation_not_found' }, 404);
      return json({ conversation });
    }
    if (request.method === 'DELETE') {
      if (!await deleteConversation(env, admin, conversationId)) return json({ error: 'conversation_not_found' }, 404);
      return json({ deleted: true });
    }
    return json({ error: 'not_found' }, 404);
  }

  if (request.method === 'POST' && path === '/api/admin/agent/chat') {
    const input = await body(request);
    const run = hooks => messages => runChat(env, request, dispatch, messages, hooks);
    if (!(request.headers.get('accept') || '').includes('text/event-stream')) {
      const result = await completeChatTurn(env, admin, input, run());
      if (result.error) return json({ error: result.error, detail: result.detail }, result.status || 400);
      return json({ reply: result.reply, steps: result.steps, conversation: result.conversation });
    }
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const send = (event, data) => controller.enqueue(encoder.encode(chatSseFrame(event, data)));
        try {
          const result = await completeChatTurn(env, admin, input, run({
            onStep: step => send('step', { step }),
            onStatus: note => send('status', { note })
          }));
          if (result.error) send('error', { error: result.error, detail: result.detail });
          else send('done', { reply: result.reply, steps: result.steps, conversation: result.conversation });
        } catch (error) {
          send('error', { error: 'model_request_failed', detail: String(error.message || error).slice(0, 180) });
        } finally {
          controller.close();
        }
      }
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform' } });
  }

  return null;
}
