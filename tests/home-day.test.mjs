import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyDay, classifyTomorrow, rollNoteDue } from '../src/home.js';

const today = '2026-12-05';
const step = (key, label, extra = {}) => ({ step: key, label, planned_date: null, done_on: null, ...extra });
const order = (id, extra = {}) => ({
  id, status: 'pending', task_code: 'ABC123', title: '火锅任务', shop_id: 1, shop_name: '火锅店',
  member_id: 2, member_code: '2', wechat_nickname: '小王', settle_amount: null, task_settle_amount: 80,
  settle_note: '', settled_on: null, current_step: 'dispatch', steps: [], ...extra
});

test('今天计划还没做的算进安排', () => {
  const view = classifyDay([order(1, { current_step: 'review', steps: [step('review', '发评', { planned_date: today })] })], today);
  assert.equal(view.summary.planned, 1);
  assert.equal(view.summary.remaining, 1);
  assert.equal(view.summary.done, 0);
  assert.equal(view.open[0].step, 'review');
  assert.equal(view.open[0].overdue, false);
});

test('做完今天的步骤后，安排件数不变，还剩变成 0', () => {
  const view = classifyDay([order(1, {
    current_step: 'prepare',
    steps: [
      step('dispatch', '派单', { planned_date: today, done_on: today }),
      step('prepare', '前置', { planned_date: '2026-12-06' })
    ]
  })], today);
  assert.equal(view.summary.planned, 1);
  assert.equal(view.summary.done, 1);
  assert.equal(view.summary.remaining, 0);
  assert.equal(view.open.length, 0);
  assert.equal(view.done[0].step, 'dispatch');
});

test('下一步也排在今天时，做完的和还没做的各算一件', () => {
  const view = classifyDay([order(1, {
    current_step: 'review',
    steps: [
      step('dispatch', '派单', { planned_date: today, done_on: today }),
      step('review', '发评', { planned_date: today })
    ]
  })], today);
  assert.equal(view.summary.planned, 2);
  assert.equal(view.summary.done, 1);
  assert.equal(view.summary.remaining, 1);
});

test('逾期单独计数，不占用今天的安排', () => {
  const view = classifyDay([order(1, { current_step: 'visit', steps: [step('visit', '到店', { planned_date: '2026-12-03' })] })], today);
  assert.equal(view.summary.overdue, 1);
  assert.equal(view.summary.planned, 0);
  assert.equal(view.open[0].overdue, true);
});

test('线下单带上到店日期，当前步骤不是到店时也保留', () => {
  const view = classifyDay([order(1, {
    current_step: 'prepare',
    steps: [
      step('prepare', '前置', { planned_date: today }),
      step('visit', '到店', { planned_date: '2026-12-06' }),
      step('review', '发评', { planned_date: '2026-12-07' })
    ]
  })], today);
  assert.equal(view.open[0].step, 'prepare');
  assert.equal(view.open[0].visit_date, '2026-12-06');
  const online = classifyDay([order(2, { current_step: 'review', steps: [step('review', '发评', { planned_date: today })] })], today);
  assert.equal(online.open[0].visit_date, null);
});

test('今天结算的单子只出现在结算里，并带上金额', () => {
  const view = classifyDay([order(1, {
    status: 'completed', current_step: 'done', settled_on: today, settle_amount: 70, settle_note: '字数不足',
    steps: [
      step('dispatch', '派单', { planned_date: '2026-12-04', done_on: today }),
      step('review', '发评', { planned_date: today, done_on: today }),
      step('settle', '结算', { done_on: today })
    ]
  })], today);
  assert.equal(view.done.length, 1);
  assert.equal(view.done[0].kind, 'settle');
  assert.equal(view.done[0].settle_amount, 70);
  assert.deepEqual(view.done[0].included, ['派单', '发评']);
  assert.equal(view.summary.settled_count, 1);
  assert.equal(view.summary.settled_amount, 70);
  assert.equal(view.summary.planned, 1);
  assert.equal(view.summary.done, 1);
});

test('提前做掉明天的步骤，只进成果，不加进安排', () => {
  const view = classifyDay([order(1, {
    current_step: 'accept',
    steps: [
      step('review', '发评', { planned_date: '2026-12-06', done_on: today }),
      step('accept', '验收', { planned_date: '2026-12-07' })
    ]
  })], today);
  assert.equal(view.summary.planned, 0);
  assert.equal(view.done[0].counts_as_plan, false);
  assert.equal(view.done[0].step, 'review');
});

test('昨天做完的，即使计划在今天，也不出现在今天', () => {
  const view = classifyDay([order(1, {
    current_step: 'accept',
    steps: [
      step('review', '发评', { planned_date: today, done_on: '2026-12-04' }),
      step('accept', '验收', { planned_date: '2026-12-07' })
    ]
  })], today);
  assert.equal(view.open.length, 0);
  assert.equal(view.done.length, 0);
  assert.equal(view.summary.planned, 0);
  assert.equal(view.summary.done, 0);
});

test('昨天做完的步骤不进今天的完成区', () => {
  const view = classifyDay([order(1, {
    current_step: 'review',
    steps: [
      step('prepare', '前置', { planned_date: today, done_on: '2026-12-04' }),
      step('review', '发评', { planned_date: today })
    ]
  })], today);
  assert.equal(view.done.length, 0);
  assert.equal(view.open.length, 1);
  assert.equal(view.open[0].step, 'review');
  assert.equal(view.summary.planned, 1);
  assert.equal(view.summary.done, 0);
});

test('没写日期的待执行单只计数，不进今天的清单', () => {
  const view = classifyDay([order(1, { current_step: 'review', steps: [step('review', '发评')] })], today);
  assert.equal(view.summary.unplanned, 1);
  assert.equal(view.open.length, 0);
});

test('没勾完且日期已过的便签顺延到今天', () => {
  assert.equal(rollNoteDue('2026-12-04', null, today), today);
  assert.equal(rollNoteDue(today, null, today), today);
  assert.equal(rollNoteDue('2026-12-06', null, today), '2026-12-06');
  assert.equal(rollNoteDue('2026-12-04', '2026-12-04', today), '2026-12-04');
});

test('待派单还没写日期的，列进今天的待办', () => {
  const view = classifyDay([order(1, { current_step: 'dispatch', steps: [step('dispatch', '派单')] })], today);
  assert.equal(view.summary.unplanned, 0);
  assert.equal(view.open.length, 1);
  assert.equal(view.open[0].step, 'dispatch');
  assert.equal(view.open[0].planned_date, null);
  assert.equal(view.open[0].overdue, false);
  assert.equal(view.summary.remaining, 1);
});

test('派单计划在今天之后的，不进今天', () => {
  const view = classifyDay([order(1, {
    current_step: 'dispatch',
    steps: [step('dispatch', '派单', { planned_date: '2026-12-08' })]
  })], today);
  assert.equal(view.open.length, 0);
  assert.equal(view.summary.unplanned, 0);
});

test('待结算还没写日期的，列进今天的待办', () => {
  const view = classifyDay([order(1, {
    current_step: 'settle',
    settle_amount: null,
    task_settle_amount: 80,
    steps: [
      step('accept', '验收', { planned_date: '2026-12-04', done_on: '2026-12-04' }),
      step('settle', '结算')
    ]
  })], today);
  assert.equal(view.summary.unplanned, 0);
  assert.equal(view.open.length, 1);
  assert.equal(view.open[0].step, 'settle');
  assert.equal(view.open[0].planned_date, null);
  assert.equal(view.open[0].overdue, false);
  assert.equal(view.summary.remaining, 1);
});

test('结算计划在今天之后的，不进今天', () => {
  const view = classifyDay([order(1, {
    current_step: 'settle',
    steps: [step('settle', '结算', { planned_date: '2026-12-08' })]
  })], today);
  assert.equal(view.open.length, 0);
  assert.equal(view.summary.unplanned, 0);
});

test('明天只看当前步骤排在明天的，今天和逾期不进来', () => {
  const tomorrow = '2026-12-06';
  const view = classifyTomorrow([
    order(1, { current_step: 'review', note: '先联系店长', steps: [step('review', '发评', { planned_date: tomorrow })] }),
    order(2, { current_step: 'visit', steps: [step('visit', '到店', { planned_date: today })] }),
    order(3, { current_step: 'prepare', steps: [step('prepare', '前置', { planned_date: '2026-12-03' })] })
  ], tomorrow);
  assert.equal(view.open.length, 1);
  assert.equal(view.open[0].id, 1);
  assert.equal(view.open[0].note, '先联系店长');
  assert.equal(view.summary.planned, 1);
  assert.equal(view.summary.remaining, 1);
  assert.equal(view.summary.overdue, 0);
});

test('同一张单今天做完多步，完成区只留最后一步', () => {
  const view = classifyDay([order(1, {
    current_step: 'review',
    steps: [
      step('dispatch', '派单', { planned_date: today, done_on: today }),
      step('prepare', '前置', { planned_date: today, done_on: today }),
      step('review', '发评', { planned_date: today })
    ]
  })], today);
  assert.equal(view.done.filter(item => item.id === 1).length, 1);
  assert.equal(view.done[0].step, 'prepare');
});

test('明天有计划的步骤，上一步没做完也出现', () => {
  const tomorrow = '2026-12-06';
  const view = classifyTomorrow([order(1, {
    current_step: 'redeem',
    steps: [
      step('redeem', '核销', { planned_date: today }),
      step('review', '发评', { planned_date: tomorrow })
    ]
  })], tomorrow);
  assert.equal(view.open.length, 1);
  assert.equal(view.open[0].step, 'review');
  assert.equal(view.open[0].waiting_on, '核销');
  assert.equal(view.open[0].action_step, 'redeem');
  assert.equal(view.done.length, 0);
  assert.equal(view.summary.remaining, 1);
});

test('明天还没做完时，完成区不重复这张单', () => {
  const tomorrow = '2026-12-06';
  const view = classifyTomorrow([order(1, {
    current_step: 'review',
    steps: [
      step('prepare', '前置', { planned_date: tomorrow, done_on: today }),
      step('review', '发评', { planned_date: tomorrow })
    ]
  })], tomorrow);
  assert.equal(view.open.length, 1);
  assert.equal(view.open[0].step, 'review');
  assert.equal(view.done.length, 0);
});

test('计划在明天但今天已经做完的，不出现在明天', () => {
  const tomorrow = '2026-12-06';
  const finished = order(1, {
    current_step: 'accept',
    steps: [
      step('review', '发评', { planned_date: tomorrow, done_on: today }),
      step('accept', '验收', { planned_date: '2026-12-07' })
    ]
  });
  const view = classifyTomorrow([finished], tomorrow);
  assert.equal(view.open.length, 0);
  assert.equal(view.done.length, 0);
  assert.equal(view.summary.planned, 0);
  const todayView = classifyDay([finished], today);
  assert.equal(todayView.done.length, 1);
  assert.equal(todayView.done[0].step, 'review');
});
