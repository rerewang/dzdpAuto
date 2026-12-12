import assert from 'node:assert/strict';
import test from 'node:test';
import { CHAT_SYSTEM, presentToolResult } from '../src/agent/chat.js';
import {
  citationOf, contentHash, docVisible, excerptAround, indexDocument, knowledgeSearchFilters,
  readKnowledgeLimits, redactKnowledgeText, searchKnowledge, shouldSkipUpload, usageMonth
} from '../src/knowledge.js';

function memoryDb({ usage = {}, docs = [] } = {}) {
  const counts = new Map(Object.entries(usage).map(([month, queries]) => [month, queries]));
  return {
    counts,
    prepare(sql) {
      const statement = {
        async run() {},
        bind(...args) {
          return {
            async run() {
              if (sql.includes('INSERT INTO knowledge_usage')) {
                if (!counts.has(args[0])) counts.set(args[0], 0);
              }
              if (sql.includes('queries - 1')) counts.set(args[0], Math.max((counts.get(args[0]) || 0) - 1, 0));
              return { meta: {} };
            },
            async first() {
              if (sql.includes('SELECT value FROM app_settings')) return null;
              if (sql.includes('queries = queries + 1')) {
                const current = counts.get(args[0]) || 0;
                if (current >= args[1]) return null;
                counts.set(args[0], current + 1);
                return { queries: counts.get(args[0]) };
              }
              if (sql.includes('SELECT queries FROM knowledge_usage')) return { queries: counts.get(args[0]) || 0 };
              return null;
            },
            async all() {
              return { results: docs };
            }
          };
        }
      };
      return statement;
    }
  };
}

test('手写文章会抹掉手机号，标题和正文参与哈希', async () => {
  assert.equal(redactKnowledgeText('联系 13800138000 或 wxid_abc'), '联系 *** 或 ***');
  const hash = await contentHash('发评要点', '先写门店名');
  assert.equal(hash, await contentHash('发评要点', '先写门店名'));
  assert.notEqual(hash, await contentHash('发评要点', '先写套餐'));
  assert.equal(shouldSkipUpload({ content_hash: hash, index_status: 'pending' }, hash), true);
  assert.equal(shouldSkipUpload({ content_hash: hash, index_status: 'error' }, hash), false);
});

test('正文没变不再上传', async () => {
  const hash = await contentHash('发评要点', '先写门店名');
  let uploads = 0;
  const env = {
    DB: {
      prepare() {
        return {
          async run() {},
          bind() { return {
            async run() {},
            async first() {
              return { id: 4, title: '发评要点', body: '先写门店名', status: 'active', content_hash: hash, index_status: 'completed', scope: 'private', owner_admin_id: 2, kind: 'article', source_ref: '' };
            }
          }; }
        };
      }
    },
    KNOWLEDGE: { search() {}, items: { upload() { uploads += 1; } } }
  };
  await indexDocument(env, 4);
  assert.equal(uploads, 0);
});

test('检索过滤只包含全局和自己的文档', () => {
  const filters = knowledgeSearchFilters({ id: 7, isSuper: false });
  const encoded = JSON.stringify(filters);
  assert.match(encoded, /global/);
  assert.match(encoded, /"7"/);
  assert.equal(encoded.includes('"8"'), false);
  assert.equal(knowledgeSearchFilters({ id: 1, isSuper: true }), undefined);
  assert.equal(docVisible({ status: 'active', scope: 'private', owner_admin_id: 8 }, { id: 7, isSuper: false }), false);
  assert.equal(docVisible({ status: 'active', scope: 'global', owner_admin_id: 8 }, { id: 7, isSuper: false }), true);
});

test('同一任务的执行说明和发评文案是两篇，引用带出处', () => {
  const brief = citationOf({ id: 3, title: 'AB12CD 执行说明', kind: 'task_brief', source_id: '9', source_ref: 'AB12CD' }, '先核销');
  const copies = citationOf({ id: 5, title: 'AB12CD 发评文案', kind: 'task_copies', source_id: '9', source_ref: 'AB12CD' }, '锅底很香');
  assert.equal(brief.task_code, 'AB12CD');
  assert.equal(copies.task_code, 'AB12CD');
  assert.notEqual(brief.kind, copies.kind);
  assert.equal(brief.template_id, null);
  const template = citationOf({ id: 6, title: '到店步骤', kind: 'brief_template', source_id: '12', source_ref: '12' }, '到店');
  assert.equal(template.template_id, 12);
  assert.equal(template.task_code, null);
  assert.match(excerptAround('前面很多字。先写门店名，再写套餐。后面很多字', '门店名'), /门店名/);
});

test('达到每月上限后不再请求语义检索', async () => {
  let calls = 0;
  const month = usageMonth();
  const env = {
    DB: memoryDb({ usage: { [month]: 800 } }),
    KNOWLEDGE: { async search() { calls += 1; return { chunks: [] }; }, items: { upload() {} } }
  };
  const result = await searchKnowledge(env, { id: 2, isSuper: false }, { query: '发评怎么写' });
  assert.equal(result.error, 'knowledge_quota_exceeded');
  assert.equal(calls, 0);
  assert.equal(readKnowledgeLimits({ monthly_queries: 5001 }).error, 'invalid_knowledge_limits');
});

test('没有语义检索时按正文包含匹配，并且不计数', async () => {
  const month = usageMonth();
  const db = memoryDb({ docs: [{ id: 1, title: '发评要点', kind: 'article', scope: 'private', owner_admin_id: 2, status: 'active', body: '先写门店名', source_ref: '', source_id: null }] });
  const result = await searchKnowledge({ DB: db }, { id: 2, isSuper: false }, { query: '门店名' });
  assert.equal(result.semantic, false);
  assert.equal(result.results[0].title, '发评要点');
  assert.equal(result.results[0].doc_id, 1);
  assert.equal(db.counts.get(month) || 0, 0);
});

test('对话把知识库结果画成引用卡片', () => {
  assert.match(CHAT_SYSTEM, /dzdp_search_knowledge/);
  const view = presentToolResult('dzdp_search_knowledge', {
    semantic: true,
    results: [{ doc_id: 1, title: '发评要点', kind: 'article', excerpt: '先写门店名', task_code: null, template_id: null }]
  }, true);
  assert.equal(view.step.card.kind, 'knowledge');
  assert.equal(view.step.card.rows[0].title, '发评要点');
  assert.equal(view.step.summary, '1 条知识');
  const blocked = presentToolResult('dzdp_search_knowledge', { error: 'knowledge_quota_exceeded' }, false);
  assert.equal(blocked.step.summary, '本月检索已用完');
});
