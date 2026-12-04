import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSteps, syncSteps, phaseVisible, fillText, renderBrief, phasesForExecution } from '../src/briefs.js';

test('旧步骤读成说明阶段和外链图', () => {
  const { steps } = normalizeSteps([{ title: '浏览', body: '看 30 秒', image_url: 'https://example.com/a.jpg' }]);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].phase, 'general');
  assert.equal(steps[0].shared, false);
  assert.deepEqual(steps[0].images, [{ source: 'url', url: 'https://example.com/a.jpg' }]);
  assert.match(steps[0].key, /^s_[a-z0-9]+$/);
});

test('未知占位符在保存时拒绝', () => {
  const result = normalizeSteps([{ phase: 'prepare', title: '{{不存在}}', body: '' }]);
  assert.equal(result.error, 'invalid_placeholder');
  assert.equal(result.placeholder, '不存在');
});

test('展示时替换占位符，线上不买券不显示到店和核销', () => {
  const steps = [
    { key: 's_aaa1', phase: 'prepare', title: '看{{门店名}}', body: '套餐 {{套餐名}}', images: [{ source: 'slot', slot: 'shop_homepage' }], shared: true },
    { key: 's_aaa2', phase: 'visit', title: '到店', body: '', images: [], shared: true },
    { key: 's_aaa3', phase: 'redeem', title: '核销', body: '', images: [], shared: true }
  ];
  const rendered = renderBrief(steps, { task_type: 'online', voucher_default: 0, shop_name: '测试店', package_name: '' }, { shop_homepage: ['/media/abc'] });
  assert.deepEqual(rendered.steps.map(step => step.phase), ['prepare']);
  assert.equal(rendered.steps[0].title, '看测试店');
  assert.deepEqual(rendered.steps[0].images, ['/media/abc']);
  assert.ok(rendered.warnings.some(item => item.placeholder === '套餐名'));
});

test('同步只覆盖仍是通用的步骤，并插入模板新增的步骤', () => {
  const template = [
    { key: 's_aaa1', phase: 'prepare', title: '新浏览', body: '', images: [], shared: true },
    { key: 's_aaa9', phase: 'review', title: '新发评', body: '', images: [], shared: true }
  ];
  const task = [
    { key: 's_aaa1', phase: 'prepare', title: '我改过', body: '', images: [], shared: false },
    { key: 's_own1', phase: 'general', title: '本任务补充', body: '', images: [], shared: false }
  ];
  const synced = syncSteps(task, template);
  assert.deepEqual(synced.map(step => step.key), ['s_aaa1', 's_aaa9', 's_own1']);
  assert.equal(synced[0].title, '我改过');
  assert.equal(synced[1].title, '新发评');
  assert.equal(synced[1].shared, true);
});

test('执行阶段对应要给达人看的说明', () => {
  assert.deepEqual(phasesForExecution('prepare'), ['general', 'prepare']);
  assert.deepEqual(phasesForExecution('review'), ['review']);
  assert.deepEqual(phasesForExecution('settle'), []);
  assert.equal(phaseVisible('redeem', 'offline', 1), false);
  assert.equal(fillText('{{到店时间}}', { '到店时间': '下午' }).text, '下午');
});
