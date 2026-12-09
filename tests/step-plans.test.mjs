import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultStepPlans } from '../src/executions.js';

const today = '2026-12-09';

test('线上不指定日期：今天前置核销，明天发评验收结算', () => {
  const plan = defaultStepPlans({ taskType: 'online', voucherRequired: true, today });
  assert.equal(plan.plans.dispatch, today);
  assert.equal(plan.plans.prepare, today);
  assert.equal(plan.plans.redeem, today);
  assert.equal(plan.plans.review, '2026-12-10');
  assert.equal(plan.plans.accept, '2026-12-10');
  assert.equal(plan.plans.settle, '2026-12-10');
});

test('线上不买券没有核销', () => {
  const plan = defaultStepPlans({ taskType: 'online', voucherRequired: false, today });
  assert.equal(plan.plans.redeem, undefined);
  assert.equal(plan.plans.review, '2026-12-10');
});

test('线上指定发评日时，前置是前一天，派单仍是今天', () => {
  const plan = defaultStepPlans({ taskType: 'online', voucherRequired: true, today, reviewOn: '2026-12-12' });
  assert.equal(plan.plans.dispatch, today);
  assert.equal(plan.plans.prepare, '2026-12-11');
  assert.equal(plan.plans.redeem, '2026-12-11');
  assert.equal(plan.plans.review, '2026-12-12');
  assert.equal(plan.plans.settle, '2026-12-12');
});

test('发评日就是今天时，前置也落在今天', () => {
  const plan = defaultStepPlans({ taskType: 'online', voucherRequired: true, today, reviewOn: today });
  assert.equal(plan.plans.prepare, today);
  assert.equal(plan.plans.review, today);
});

test('线下没给到店日也没给发评日时要求到店日', () => {
  const plan = defaultStepPlans({ taskType: 'offline', today });
  assert.equal(plan.error, 'visit_date_required');
});

test('线下选定到店日后，发评验收结算是次日', () => {
  const plan = defaultStepPlans({ taskType: 'offline', today, visitOn: '2026-12-11' });
  assert.equal(plan.plans.prepare, today);
  assert.equal(plan.plans.dispatch, today);
  assert.equal(plan.plans.visit, '2026-12-11');
  assert.equal(plan.plans.review, '2026-12-12');
  assert.equal(plan.plans.accept, '2026-12-12');
  assert.equal(plan.plans.settle, '2026-12-12');
});

test('线下只对齐发评日时，到店是发评前一天', () => {
  const plan = defaultStepPlans({ taskType: 'offline', today, reviewOn: '2026-12-11' });
  assert.equal(plan.plans.prepare, today);
  assert.equal(plan.plans.visit, '2026-12-10');
  assert.equal(plan.plans.review, '2026-12-11');
});
