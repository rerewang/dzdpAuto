import test from 'node:test';
import assert from 'node:assert/strict';
import { prescreen, computeStatistics, buildReport, brandOf, DECISIONS } from '../../src/agent/account-check/score.js';
import { buildLabelInput, validateLabelResult, labelsToMap } from '../../src/agent/account-check/labeling.js';

const AS_OF = '2026-12-05';
const goodProfile = { display_name: '测试达人', ip_location: '上海', registered_at: '2016-05-14', vip_visible: true, social: { following: 1, followers: 2, likes_received: 3 } };
const review = (id, date, store = `门店${id}`, extra = {}) => ({ review_id: String(id), published_at: date, published_time: null, store_name: store, text: `正文内容第${id}条，写得很具体`, ...extra });

test('主页预筛：三项通过 / 明确失败 / 缺失', () => {
  assert.equal(prescreen(goodProfile, AS_OF).result, 'pass');
  assert.equal(prescreen({ ...goodProfile, ip_location: '北京' }, AS_OF).result, 'fail');
  assert.equal(prescreen({ ...goodProfile, registered_at: '2026-11-10' }, AS_OF).result, 'fail');
  assert.equal(prescreen({ ...goodProfile, registered_at: '2026-11-04' }, AS_OF).result, 'pass');
  assert.equal(prescreen({ ...goodProfile, vip_visible: null }, AS_OF).result, 'unknown');
  const gate = prescreen(goodProfile, AS_OF);
  assert.equal(gate.account_age_days, 3857);
});

test('30 天窗口、单日最高、滚动 7 日', () => {
  const items = [review(1, '2026-12-05'), review(2, '2026-12-05'), review(3, '2026-12-01'), review(4, '2026-11-05'), review(5, '2026-11-04')];
  const s = computeStatistics(items, AS_OF);
  assert.deepEqual(s.window, { start: '2026-11-05', end: AS_OF });
  assert.equal(s.review_count, 4);
  assert.equal(s.max_per_day, 2);
  assert.equal(s.max_rolling_7d, 3);
});

test('品牌名去掉分店后缀', () => {
  assert.equal(brandOf('李老哈·东北菜(叁宸里店)'), '李老哈·东北菜');
  assert.equal(brandOf('海底捞（人民广场店）'), '海底捞');
});

test('主页预筛失败直接不建议派单', () => {
  const report = buildReport({ uid: '1', asOf: AS_OF, profile: { ...goodProfile, vip_visible: false }, gate: prescreen({ ...goodProfile, vip_visible: false }, AS_OF) });
  assert.equal(report.risk_assessment.decision, DECISIONS.reject);
  assert.ok(report.summary.includes('VIP：无 ❌'));
  assert.ok(report.limitations.includes('主页预筛不通过，未采集评价页'));
});

test('评价正常且有判断结果时可派单', () => {
  const reviews = [1, 2, 3, 4, 5, 6].map(i => review(i, `2026-12-0${i % 5 + 1}`));
  const labels = labelsToMap(reviews.map(r => ({ review_id: r.review_id, industry: '美食', frequency_class: 'high_frequency_daily', city: '上海', template_or_ai_suspect: false })));
  const report = buildReport({ uid: '1', asOf: AS_OF, profile: goodProfile, gate: prescreen(goodProfile, AS_OF), reviews, labels });
  assert.equal(report.risk_assessment.decision, DECISIONS.pass);
  assert.equal(report.risk_assessment.risk_points, 0);
  assert.equal(report.industry_statistics[0].count, 6);
  assert.ok(report.summary.includes('行业：美食6'));
});

test('样本少于 5 条或缺少判断时最高人工复核', () => {
  const few = [review(1, '2026-12-01')];
  const r1 = buildReport({ uid: '1', asOf: AS_OF, profile: goodProfile, gate: prescreen(goodProfile, AS_OF), reviews: few, labels: labelsToMap([{ review_id: '1', industry: '美食', frequency_class: 'unknown', city: 'unknown', template_or_ai_suspect: false }]) });
  assert.equal(r1.risk_assessment.decision, DECISIONS.review);
  assert.ok(r1.risk_assessment.reason_codes.includes('sample_insufficient'));
  const many = [1, 2, 3, 4, 5, 6].map(i => review(i, '2026-12-01'));
  const r2 = buildReport({ uid: '1', asOf: AS_OF, profile: goodProfile, gate: prescreen(goodProfile, AS_OF), reviews: many, labels: null });
  assert.equal(r2.risk_assessment.decision, DECISIONS.review);
  assert.ok(r2.risk_assessment.reason_codes.includes('labels_missing'));
});

test('同店重复、高频、套话叠加到不建议派单', () => {
  const reviews = Array.from({ length: 32 }, (_, i) => review(i + 1, `2026-12-0${(i % 3) + 1}`, i < 4 ? '同一家店' : `门店${i}`, { text: '环境很好服务很好下次还来' }));
  const labels = labelsToMap(reviews.map(r => ({ review_id: r.review_id, industry: '美食', frequency_class: 'high_frequency_daily', city: '杭州', template_or_ai_suspect: true })));
  const report = buildReport({ uid: '1', asOf: AS_OF, profile: goodProfile, gate: prescreen(goodProfile, AS_OF), reviews, labels });
  const rules = report.risk_assessment.signals.map(s => s.rule_id);
  for (const rule of ['volume_30d', 'max_per_day', 'max_rolling_7d', 'same_store_2', 'same_store_3', 'duplicate_text', 'template_ai', 'cross_city']) assert.ok(rules.includes(rule), rule);
  assert.equal(report.risk_assessment.decision, DECISIONS.reject);
});

test('判断结果校验', () => {
  const input = buildLabelInput([review(1, '2026-12-01'), review(2, '2026-12-02')], ['美食', '丽人', '其他']);
  const ok = validateLabelResult(input, { items: [
    { review_id: '1', industry: '美食', frequency_class: 'high_frequency_daily', city: '上海', template_or_ai_suspect: false },
    { review_id: '2', industry: '丽人', frequency_class: 'low_frequency_decision', city: 'unknown', template_or_ai_suspect: true, reason: '套话' }
  ] });
  assert.equal(ok.labels.length, 2);
  assert.equal(validateLabelResult(input, { items: [] }).error, 'invalid_llm_result');
  assert.match(validateLabelResult(input, { items: [{ review_id: '9', industry: '美食', frequency_class: 'unknown', city: '', template_or_ai_suspect: false }] }).detail, /不在任务里/);
  assert.match(validateLabelResult(input, { items: [
    { review_id: '1', industry: '火星', frequency_class: 'unknown', city: '', template_or_ai_suspect: false },
    { review_id: '2', industry: '美食', frequency_class: 'unknown', city: '', template_or_ai_suspect: false }
  ] }).detail, /industry/);
});
