// 运营知识库。正文、权限和每月检索次数在 D1；切段、嵌入和混合检索交给 Cloudflare AI Search。
import { beijingToday, body, getSetting, json, setSetting, text } from './common.js';

export const LIMITS_KEY = 'knowledge_limits';
export const DEFAULT_MONTHLY_QUERIES = 800;
export const TITLE_MAX = 80;
export const BODY_MAX = 20000;
export const QUERY_MAX = 200;
const KINDS = new Set(['article', 'brief_template', 'task_brief', 'task_copies']);
const SCOPES = new Set(['global', 'private']);
const SYNC_KINDS = new Set(['brief_template', 'task_brief', 'task_copies']);

let ready = false;
export async function ensureKnowledge(env) {
  if (ready) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS knowledge_docs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL,
    owner_admin_id INTEGER,
    kind TEXT NOT NULL,
    source_type TEXT,
    source_id TEXT,
    source_ref TEXT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    content_hash TEXT,
    item_key TEXT,
    index_status TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await env.DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS knowledge_docs_source
    ON knowledge_docs(source_type, source_id) WHERE source_type IS NOT NULL`).run();
  await env.DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS knowledge_docs_global_title
    ON knowledge_docs(title) WHERE kind = 'article' AND scope = 'global' AND status = 'active'`).run();
  await env.DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS knowledge_docs_private_title
    ON knowledge_docs(owner_admin_id, title) WHERE kind = 'article' AND scope = 'private' AND status = 'active'`).run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS knowledge_docs_owner ON knowledge_docs(owner_admin_id, status)').run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS knowledge_usage (
    month TEXT PRIMARY KEY,
    queries INTEGER NOT NULL DEFAULT 0
  )`).run();
  ready = true;
}

export function redactKnowledgeText(value) {
  return String(value || '')
    .replace(/1[3-9]\d{9}/g, '***')
    .replace(/wxid_[A-Za-z0-9_-]+/g, '***');
}

export async function contentHash(title, bodyText) {
  const data = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${title}\n${bodyText}`));
  return [...new Uint8Array(data)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export function shouldSkipUpload(doc, hash) {
  return Boolean(doc) && doc.content_hash === hash && (doc.index_status === 'pending' || doc.index_status === 'completed');
}

export function itemKey(id) {
  return `d${id}.md`;
}

export function docVisible(doc, admin) {
  if (!doc || doc.status !== 'active') return false;
  if (admin?.isSuper) return true;
  return doc.scope === 'global' || Number(doc.owner_admin_id) === Number(admin?.id);
}

export function knowledgeSearchFilters(admin, kind) {
  const scopeFilter = admin?.isSuper ? null : {
    $or: [
      { scope: { $eq: 'global' } },
      { owner_id: { $eq: String(admin?.id || '') } }
    ]
  };
  if (kind && scopeFilter) return { $and: [{ kind: { $eq: kind } }, scopeFilter] };
  if (kind) return { kind: { $eq: kind } };
  return scopeFilter || undefined;
}

export function excerptAround(bodyText, query, radius = 80) {
  const value = String(bodyText || '').replace(/\s+/g, ' ').trim();
  const needle = String(query || '').trim();
  if (!needle) return value.slice(0, 160);
  const at = value.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return value.slice(0, 160);
  const start = Math.max(0, at - radius);
  const end = Math.min(value.length, at + needle.length + radius);
  return `${start ? '…' : ''}${value.slice(start, end)}${end < value.length ? '…' : ''}`;
}

export function citationOf(doc, excerpt) {
  return {
    doc_id: doc.id,
    title: doc.title,
    kind: doc.kind,
    excerpt: String(excerpt || '').slice(0, 400),
    task_code: doc.kind === 'task_brief' || doc.kind === 'task_copies' ? (doc.source_ref || '') : null,
    template_id: doc.kind === 'brief_template' ? Number(doc.source_id) : null
  };
}

export function readKnowledgeLimits(input, current = { monthly_queries: DEFAULT_MONTHLY_QUERIES }) {
  if (input.monthly_queries === undefined) return { limits: { monthly_queries: current.monthly_queries } };
  const monthly = Number(input.monthly_queries);
  if (!Number.isInteger(monthly) || monthly < 0 || monthly > 5000) return { error: 'invalid_knowledge_limits', field: 'monthly_queries' };
  return { limits: { monthly_queries: monthly } };
}

export async function getKnowledgeLimits(env) {
  let saved = {};
  try { saved = JSON.parse(await getSetting(env, LIMITS_KEY) || '{}'); } catch { saved = {}; }
  const parsed = readKnowledgeLimits({ monthly_queries: saved.monthly_queries ?? DEFAULT_MONTHLY_QUERIES });
  return parsed.limits || { monthly_queries: DEFAULT_MONTHLY_QUERIES };
}

export function usageMonth() {
  return beijingToday().slice(0, 7);
}

export function knowledgeClient(env) {
  const binding = env?.KNOWLEDGE;
  if (!binding || typeof binding.search !== 'function' || typeof binding.items?.upload !== 'function') return null;
  return binding;
}

function visibleSql(admin) {
  if (admin?.isSuper) return { clause: '1 = 1', params: [] };
  return { clause: "(scope = 'global' OR owner_admin_id = ?)", params: [admin.id] };
}

async function loadDoc(env, id) {
  return env.DB.prepare('SELECT * FROM knowledge_docs WHERE id = ?').bind(id).first();
}

function docView(row, withBody = false) {
  const view = citationOf(row, '');
  delete view.excerpt;
  return {
    id: row.id,
    ...view,
    scope: row.scope,
    status: row.status,
    index_status: row.index_status || '',
    owner_admin_id: row.owner_admin_id,
    ...(withBody ? { body: row.body } : {})
  };
}

export function readArticle(input, admin, previous) {
  const title = text(input.title ?? previous?.title);
  if (!title) return { error: 'invalid_knowledge', field: 'title' };
  if (title.length > TITLE_MAX) return { error: 'invalid_knowledge', field: 'title' };
  const rawBody = input.body === undefined ? previous?.body : input.body;
  const bodyText = redactKnowledgeText(typeof rawBody === 'string' ? rawBody.trim() : '');
  if (!bodyText) return { error: 'invalid_knowledge', field: 'body' };
  if (bodyText.length > BODY_MAX) return { error: 'invalid_knowledge', field: 'body' };
  let scope = text(input.scope || previous?.scope || (admin.isSuper ? 'global' : 'private'));
  if (!SCOPES.has(scope)) return { error: 'invalid_knowledge', field: 'scope' };
  if (scope === 'global' && !admin.isSuper) return { error: 'knowledge_forbidden', status: 403 };
  return { title, body: bodyText, scope };
}

async function titleTaken(env, title, scope, ownerId, exceptId = 0) {
  const sql = scope === 'global'
    ? `SELECT id FROM knowledge_docs WHERE kind = 'article' AND status = 'active' AND scope = 'global' AND title = ? AND id <> ? LIMIT 1`
    : `SELECT id FROM knowledge_docs WHERE kind = 'article' AND status = 'active' AND scope = 'private' AND owner_admin_id = ? AND title = ? AND id <> ? LIMIT 1`;
  const row = scope === 'global'
    ? await env.DB.prepare(sql).bind(title, exceptId).first()
    : await env.DB.prepare(sql).bind(ownerId, title, exceptId).first();
  return row || null;
}

function schedule(ctx, task) {
  const running = Promise.resolve().then(task).catch(() => {});
  if (ctx?.waitUntil) ctx.waitUntil(running);
  return running;
}

export async function indexDocument(env, docId) {
  await ensureKnowledge(env);
  const doc = await loadDoc(env, docId);
  if (!doc) return;
  const key = doc.item_key || itemKey(doc.id);
  const client = knowledgeClient(env);
  if (doc.status !== 'active') {
    if (client?.items?.delete) await client.items.delete(key).catch(() => {});
    await env.DB.prepare(`UPDATE knowledge_docs SET item_key = ?, index_status = '', updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(key, doc.id).run();
    return;
  }
  const hash = await contentHash(doc.title, doc.body);
  if (shouldSkipUpload(doc, hash)) return;
  if (!client) {
    await env.DB.prepare(`UPDATE knowledge_docs SET content_hash = ?, item_key = ?, index_status = '', updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .bind(hash, key, doc.id).run();
    return;
  }
  try {
    const uploaded = await client.items.upload(key, `# ${doc.title}\n\n${doc.body}`, {
      metadata: {
        scope: doc.scope,
        owner_id: String(doc.owner_admin_id || ''),
        kind: doc.kind,
        doc_id: String(doc.id),
        source_ref: String(doc.source_ref || '').slice(0, 64)
      }
    });
    const status = uploaded?.status === 'completed' ? 'completed' : 'pending';
    await env.DB.prepare(`UPDATE knowledge_docs SET content_hash = ?, item_key = ?, index_status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .bind(hash, key, status, doc.id).run();
  } catch {
    await env.DB.prepare(`UPDATE knowledge_docs SET item_key = ?, index_status = 'error', updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(key, doc.id).run();
  }
}

export async function upsertSyncedDoc(env, spec) {
  await ensureKnowledge(env);
  if (!SYNC_KINDS.has(spec.kind)) return null;
  const title = text(spec.title).slice(0, TITLE_MAX);
  const bodyText = redactKnowledgeText(String(spec.body || '').trim()).slice(0, BODY_MAX);
  const sourceId = String(spec.sourceId);
  const existing = await env.DB.prepare('SELECT * FROM knowledge_docs WHERE source_type = ? AND source_id = ?').bind(spec.kind, sourceId).first();
  const active = spec.active !== false && Boolean(bodyText) && Boolean(title);
  if (!active) {
    if (!existing) return null;
    await env.DB.prepare(`UPDATE knowledge_docs SET status = 'disabled', updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(existing.id).run();
    return existing.id;
  }
  const scope = spec.scope === 'global' ? 'global' : 'private';
  const ownerId = spec.ownerAdminId || null;
  const sourceRef = text(spec.sourceRef).slice(0, 64);
  if (!existing) {
    const result = await env.DB.prepare(`INSERT INTO knowledge_docs
      (scope, owner_admin_id, kind, source_type, source_id, source_ref, title, body, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active')`).bind(scope, ownerId, spec.kind, spec.kind, sourceId, sourceRef, title, bodyText).run();
    return result.meta.last_row_id;
  }
  await env.DB.prepare(`UPDATE knowledge_docs SET scope = ?, owner_admin_id = ?, title = ?, body = ?, source_ref = ?, status = 'active', updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .bind(scope, ownerId, title, bodyText, sourceRef, existing.id).run();
  return existing.id;
}

async function syncAndIndex(env, spec) {
  const id = await upsertSyncedDoc(env, spec);
  if (id) await indexDocument(env, id);
}

export function queueTemplateKnowledge(env, ctx, template) {
  if (!template) return;
  return schedule(ctx, () => syncAndIndex(env, {
    kind: 'brief_template',
    sourceId: template.id,
    title: template.name,
    body: template.body || '',
    scope: template.scope === 'global' ? 'global' : 'private',
    ownerAdminId: template.owner_admin_id,
    sourceRef: String(template.id),
    active: template.status !== 'disabled'
  }));
}

export function queueTaskKnowledge(env, ctx, taskId) {
  return schedule(ctx, async () => {
    await ensureKnowledge(env);
    const task = await env.DB.prepare('SELECT id, task_code, owner_admin_id, brief_body FROM tasks WHERE id = ?').bind(taskId).first();
    if (!task) return;
    await syncAndIndex(env, {
      kind: 'task_brief',
      sourceId: task.id,
      title: `${task.task_code} 执行说明`,
      body: task.brief_body || '',
      scope: 'private',
      ownerAdminId: task.owner_admin_id,
      sourceRef: task.task_code,
      active: Boolean(String(task.brief_body || '').trim())
    });
    const { results } = await env.DB.prepare('SELECT body FROM task_copies WHERE task_id = ? AND order_id IS NULL ORDER BY id').bind(task.id).all();
    const copies = (results || []).map(row => row.body).filter(Boolean);
    await syncAndIndex(env, {
      kind: 'task_copies',
      sourceId: task.id,
      title: `${task.task_code} 发评文案`,
      body: copies.join('\n\n'),
      scope: 'private',
      ownerAdminId: task.owner_admin_id,
      sourceRef: task.task_code,
      active: copies.length > 0
    });
  });
}

export async function reserveQuery(env, limit, month = usageMonth()) {
  if (limit <= 0) return { error: 'knowledge_quota_exceeded' };
  await env.DB.prepare('INSERT INTO knowledge_usage (month, queries) VALUES (?, 0) ON CONFLICT(month) DO NOTHING').bind(month).run();
  const updated = await env.DB.prepare('UPDATE knowledge_usage SET queries = queries + 1 WHERE month = ? AND queries < ? RETURNING queries')
    .bind(month, limit).first();
  if (!updated) return { error: 'knowledge_quota_exceeded' };
  return { queries: Number(updated.queries), month };
}

export async function refundQuery(env, month) {
  await env.DB.prepare('UPDATE knowledge_usage SET queries = MAX(queries - 1, 0) WHERE month = ?').bind(month).run();
}

async function usageCount(env, month) {
  const row = await env.DB.prepare('SELECT queries FROM knowledge_usage WHERE month = ?').bind(month).first();
  return Number(row?.queries || 0);
}

function chunkDocId(chunk) {
  const metaId = Number(chunk?.item?.metadata?.doc_id);
  if (Number.isInteger(metaId) && metaId > 0) return metaId;
  const key = String(chunk?.item?.key || '');
  const match = key.match(/(?:^|\/)d(\d+)\.md$/);
  return match ? Number(match[1]) : 0;
}

async function citationsFor(env, admin, pairs) {
  const ids = [...new Set(pairs.map(item => item.id).filter(Boolean))];
  if (!ids.length) return [];
  const marks = ids.map(() => '?').join(', ');
  const { results } = await env.DB.prepare(`SELECT * FROM knowledge_docs WHERE id IN (${marks})`).bind(...ids).all();
  const byId = new Map((results || []).map(row => [Number(row.id), row]));
  const seen = new Set();
  const out = [];
  for (const pair of pairs) {
    const doc = byId.get(pair.id);
    if (!doc || !docVisible(doc, admin) || seen.has(doc.id)) continue;
    if (admin && !admin.isSuper && doc.scope !== 'global' && Number(doc.owner_admin_id) !== Number(admin.id)) continue;
    seen.add(doc.id);
    out.push(citationOf(doc, pair.excerpt));
    if (out.length >= 8) break;
  }
  return out;
}

async function containsSearch(env, admin, query, kind) {
  const scope = visibleSql(admin);
  const params = [...scope.params];
  let kindSql = '';
  if (kind) { kindSql = ' AND kind = ?'; params.push(kind); }
  const { results } = await env.DB.prepare(`SELECT * FROM knowledge_docs WHERE status = 'active' AND ${scope.clause}${kindSql} ORDER BY id DESC LIMIT 200`)
    .bind(...params).all();
  const needle = query.toLowerCase();
  const hits = (results || []).filter(row => `${row.title}\n${row.body}`.toLowerCase().includes(needle)).slice(0, 8);
  return hits.map(row => citationOf(row, excerptAround(row.body || row.title, query)));
}

export async function searchKnowledge(env, admin, input) {
  await ensureKnowledge(env);
  const query = text(input.query);
  if (!query || query.length > QUERY_MAX) return { error: 'invalid_knowledge', field: 'query', status: 400 };
  const kind = text(input.kind);
  if (kind && !KINDS.has(kind)) return { error: 'invalid_knowledge', field: 'kind', status: 400 };
  const limits = await getKnowledgeLimits(env);
  const client = knowledgeClient(env);
  const month = usageMonth();
  if (!client || limits.monthly_queries <= 0) {
    const results = await containsSearch(env, admin, query, kind);
    return { results, semantic: false, usage: { month, queries: await usageCount(env, month), limit: limits.monthly_queries } };
  }
  const reserved = await reserveQuery(env, limits.monthly_queries, month);
  if (reserved.error) return { error: reserved.error, status: 429 };
  try {
    const filters = knowledgeSearchFilters(admin, kind);
    const found = await client.search({
      query,
      ai_search_options: {
        retrieval: {
          retrieval_type: 'hybrid',
          max_num_results: 8,
          ...(filters ? { filters } : {})
        }
      }
    });
    const pairs = (found?.chunks || found?.result?.chunks || []).map(chunk => ({
      id: chunkDocId(chunk),
      excerpt: chunk.text || ''
    }));
    const results = await citationsFor(env, admin, pairs);
    return { results, semantic: true, usage: { month, queries: reserved.queries, limit: limits.monthly_queries } };
  } catch {
    await refundQuery(env, month);
    const results = await containsSearch(env, admin, query, kind);
    return { results, semantic: false, usage: { month, queries: await usageCount(env, month), limit: limits.monthly_queries } };
  }
}

export async function reindexKnowledge(env) {
  await ensureKnowledge(env);
  const templates = await env.DB.prepare('SELECT id, name, body, scope, owner_admin_id, status FROM brief_templates').all();
  for (const template of templates.results || []) await syncAndIndex(env, {
    kind: 'brief_template',
    sourceId: template.id,
    title: template.name,
    body: template.body || '',
    scope: template.scope,
    ownerAdminId: template.owner_admin_id,
    sourceRef: String(template.id),
    active: template.status !== 'disabled'
  });
  const tasks = await env.DB.prepare('SELECT id, task_code, owner_admin_id, brief_body FROM tasks').all();
  const copies = await env.DB.prepare('SELECT task_id, body FROM task_copies WHERE order_id IS NULL ORDER BY id').all();
  const byTask = new Map();
  for (const row of copies.results || []) {
    if (!byTask.has(row.task_id)) byTask.set(row.task_id, []);
    if (row.body) byTask.get(row.task_id).push(row.body);
  }
  for (const task of tasks.results || []) {
    await syncAndIndex(env, {
      kind: 'task_brief',
      sourceId: task.id,
      title: `${task.task_code} 执行说明`,
      body: task.brief_body || '',
      scope: 'private',
      ownerAdminId: task.owner_admin_id,
      sourceRef: task.task_code,
      active: Boolean(String(task.brief_body || '').trim())
    });
    const bodies = byTask.get(task.id) || [];
    await syncAndIndex(env, {
      kind: 'task_copies',
      sourceId: task.id,
      title: `${task.task_code} 发评文案`,
      body: bodies.join('\n\n'),
      scope: 'private',
      ownerAdminId: task.owner_admin_id,
      sourceRef: task.task_code,
      active: bodies.length > 0
    });
  }
  return { templates: (templates.results || []).length, tasks: (tasks.results || []).length };
}

export async function handleKnowledgeRoutes(request, env, url, path, admin, ctx) {
  if (!path.startsWith('/api/admin/knowledge')) return null;
  await ensureKnowledge(env);

  if (request.method === 'GET' && path === '/api/admin/knowledge/usage') {
    const limits = await getKnowledgeLimits(env);
    const month = usageMonth();
    return json({
      month,
      queries: await usageCount(env, month),
      limit: limits.monthly_queries,
      semantic: Boolean(knowledgeClient(env)) && limits.monthly_queries > 0
    });
  }

  if (request.method === 'PUT' && path === '/api/admin/knowledge/limits') {
    if (!admin.isSuper) return json({ error: 'super_admin_required' }, 403);
    const parsed = readKnowledgeLimits(await body(request), await getKnowledgeLimits(env));
    if (parsed.error) return json({ error: parsed.error, field: parsed.field }, 400);
    await setSetting(env, LIMITS_KEY, JSON.stringify(parsed.limits));
    return json({ limits: parsed.limits });
  }

  if (request.method === 'POST' && path === '/api/admin/knowledge/search') {
    const result = await searchKnowledge(env, admin, await body(request));
    if (result.error) return json({ error: result.error, ...(result.field ? { field: result.field } : {}) }, result.status || 400);
    return json(result);
  }

  if (request.method === 'POST' && path === '/api/admin/knowledge/reindex') {
    if (!admin.isSuper) return json({ error: 'super_admin_required' }, 403);
    const running = reindexKnowledge(env);
    if (ctx?.waitUntil) ctx.waitUntil(running.catch(() => {}));
    else await running.catch(() => {});
    return json({ accepted: true });
  }

  if (request.method === 'GET' && path === '/api/admin/knowledge') {
    const scope = visibleSql(admin);
    const params = [...scope.params];
    let kindSql = '';
    const kind = url.searchParams.get('kind');
    if (kind) {
      if (!KINDS.has(kind)) return json({ error: 'invalid_knowledge', field: 'kind' }, 400);
      kindSql = ' AND kind = ?';
      params.push(kind);
    }
    const { results } = await env.DB.prepare(`SELECT * FROM knowledge_docs WHERE status = 'active' AND ${scope.clause}${kindSql} ORDER BY id DESC LIMIT 200`)
      .bind(...params).all();
    return json({ docs: (results || []).map(row => docView(row)) });
  }

  if (request.method === 'POST' && path === '/api/admin/knowledge') {
    const article = readArticle(await body(request), admin, null);
    if (article.error) return json({ error: article.error, ...(article.field ? { field: article.field } : {}) }, article.status || 400);
    const taken = await titleTaken(env, article.title, article.scope, admin.id);
    if (taken) {
      const existing = await loadDoc(env, taken.id);
      const owns = existing && (admin.isSuper || Number(existing.owner_admin_id) === Number(admin.id));
      if (!owns) return json({ error: 'knowledge_exists', doc_id: taken.id }, 409);
      await env.DB.prepare(`UPDATE knowledge_docs SET body = ?, scope = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
        .bind(article.body, article.scope, existing.id).run();
      schedule(ctx, () => indexDocument(env, existing.id));
      return json({ doc: docView(await loadDoc(env, existing.id), true) });
    }
    const result = await env.DB.prepare(`INSERT INTO knowledge_docs (scope, owner_admin_id, kind, title, body, status) VALUES (?, ?, 'article', ?, ?, 'active')`)
      .bind(article.scope, admin.id, article.title, article.body).run();
    const id = result.meta.last_row_id;
    schedule(ctx, () => indexDocument(env, id));
    return json({ doc: docView(await loadDoc(env, id), true) }, 201);
  }

  const disable = path.match(/^\/api\/admin\/knowledge\/(\d+)\/disable$/);
  if (disable && request.method === 'POST') {
    const doc = await loadDoc(env, Number(disable[1]));
    if (!doc || (!admin.isSuper && Number(doc.owner_admin_id) !== Number(admin.id) && doc.scope !== 'global')) {
      return json({ error: 'knowledge_not_found' }, 404);
    }
    if (doc.kind !== 'article' || (doc.scope === 'global' && !admin.isSuper) || (!admin.isSuper && Number(doc.owner_admin_id) !== Number(admin.id))) {
      return json({ error: 'knowledge_forbidden' }, 403);
    }
    await env.DB.prepare(`UPDATE knowledge_docs SET status = 'disabled', updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(doc.id).run();
    schedule(ctx, () => indexDocument(env, doc.id));
    return json({ doc: docView({ ...doc, status: 'disabled' }) });
  }

  const one = path.match(/^\/api\/admin\/knowledge\/(\d+)$/);
  if (one && request.method === 'GET') {
    const doc = await loadDoc(env, Number(one[1]));
    if (!doc || !docVisible(doc, admin)) return json({ error: 'knowledge_not_found' }, 404);
    return json({ doc: docView(doc, true) });
  }
  if (one && request.method === 'PUT') {
    const doc = await loadDoc(env, Number(one[1]));
    if (!doc || doc.status !== 'active') return json({ error: 'knowledge_not_found' }, 404);
    if (!docVisible(doc, admin)) return json({ error: 'knowledge_not_found' }, 404);
    if (doc.kind !== 'article') return json({ error: 'knowledge_forbidden' }, 403);
    if (!admin.isSuper && Number(doc.owner_admin_id) !== Number(admin.id)) return json({ error: 'knowledge_forbidden' }, 403);
    const article = readArticle(await body(request), admin, doc);
    if (article.error) return json({ error: article.error, ...(article.field ? { field: article.field } : {}) }, article.status || 400);
    const taken = await titleTaken(env, article.title, article.scope, doc.owner_admin_id, doc.id);
    if (taken) return json({ error: 'knowledge_exists', doc_id: taken.id }, 409);
    await env.DB.prepare(`UPDATE knowledge_docs SET title = ?, body = ?, scope = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .bind(article.title, article.body, article.scope, doc.id).run();
    schedule(ctx, () => indexDocument(env, doc.id));
    return json({ doc: docView(await loadDoc(env, doc.id), true) });
  }
  return null;
}
