-- 运营知识库。正文和出处在 D1；切段与语义检索由 Cloudflare AI Search 承担。
CREATE TABLE IF NOT EXISTS knowledge_docs (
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
);

CREATE UNIQUE INDEX IF NOT EXISTS knowledge_docs_source
ON knowledge_docs(source_type, source_id) WHERE source_type IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS knowledge_docs_global_title
ON knowledge_docs(title) WHERE kind = 'article' AND scope = 'global' AND status = 'active';

CREATE UNIQUE INDEX IF NOT EXISTS knowledge_docs_private_title
ON knowledge_docs(owner_admin_id, title) WHERE kind = 'article' AND scope = 'private' AND status = 'active';

CREATE INDEX IF NOT EXISTS knowledge_docs_owner ON knowledge_docs(owner_admin_id, status);

CREATE TABLE IF NOT EXISTS knowledge_usage (
  month TEXT PRIMARY KEY,
  queries INTEGER NOT NULL DEFAULT 0
);
