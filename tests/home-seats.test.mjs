import assert from 'node:assert/strict';
import test from 'node:test';
import { applySeatCounts } from '../src/home.js';
import { homeQuotaBoard, quotaPeriod, quotaPeriodsForFill } from '../src/quotas.js';

const today = '2026-12-08';
const task = (id, extra = {}) => ({
  id,
  task_code: `T${String(id).padStart(5, '0')}`,
  title: `任务${id}`,
  shop_id: id,
  shop_name: `店${id}`,
  headcount: 1,
  quota_cadence: 'daily',
  created_at: '2026-12-01 00:00:00',
  ...extra
});
const reviews = rows => {
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row.task_id)) map.set(row.task_id, []);
    map.get(row.task_id).push(row);
  }
  return map;
};

test('五家店每天各缺 1 个，今天的待排人含今天和明天', () => {
  const view = homeQuotaBoard([1, 2, 3, 4, 5].map(id => task(id)), new Map(), today);
  const todayRows = view.today.filter(seat => seat.period_label === '今天');
  const tomorrowRows = view.today.filter(seat => seat.period_label === '明天');
  assert.equal(todayRows.length, 5);
  assert.equal(tomorrowRows.length, 5);
  assert.equal(view.today.reduce((sum, seat) => sum + seat.gap, 0), 10);
  assert.equal(view.tomorrow.length, 5);
  assert.equal(view.later.length, 0);
  assert.equal(view.missed_yesterday, 5);
  assert.equal(view.today[0].period_label, '今天');
  assert.equal(view.today[5].period_label, '明天');
  assert.equal(view.today[0].occupied, 0);
});

test('今天的名额已经排满，明天的空位仍要今天排', () => {
  const view = homeQuotaBoard([task(1)], reviews([{ task_id: 1, planned_date: today, done_on: null, created_at: '2026-12-01 00:00:00' }]), today);
  assert.equal(view.today.length, 1);
  assert.equal(view.today[0].period_label, '明天');
  assert.equal(view.today[0].period_start, '2026-12-09');
  assert.equal(view.tomorrow.length, 1);
});

test('一家店要 2 个、已经排了 1 个，一行还缺 1', () => {
  const view = homeQuotaBoard([task(1, { headcount: 2 })], reviews([{ task_id: 1, planned_date: today, done_on: null }]), today);
  assert.equal(view.today.length, 2);
  assert.equal(view.today[0].period_label, '今天');
  assert.equal(view.today[0].gap, 1);
  assert.equal(view.today[0].occupied, 1);
  assert.equal(view.today[1].period_label, '明天');
  assert.equal(view.today[1].gap, 2);
});

test('今天新建的按天任务，不把昨天算成没排上', () => {
  const view = homeQuotaBoard([task(1, { created_at: '2026-12-08 01:00:00' })], new Map(), today);
  assert.equal(view.missed_yesterday, 0);
  assert.equal(view.today.filter(seat => seat.period_label === '今天').length, 1);
  assert.equal(view.today.filter(seat => seat.period_label === '明天').length, 1);
});

test('同一家店的两张任务，昨天没排上只记 1 家', () => {
  const view = homeQuotaBoard([
    task(1, { shop_id: 9, shop_name: '同一家' }),
    task(2, { shop_id: 9, shop_name: '同一家' })
  ], new Map(), today);
  assert.equal(view.missed_yesterday, 1);
});

test('按周在周中只进旁边，周六才进今天', () => {
  const weekly = task(1, { quota_cadence: 'weekly', headcount: 3 });
  const midweek = homeQuotaBoard([weekly], new Map(), today);
  assert.equal(midweek.today.length, 0);
  assert.equal(midweek.later.length, 1);
  assert.equal(midweek.later[0].gap, 3);
  assert.equal(midweek.later[0].period_label, '本周');
  const saturday = homeQuotaBoard([weekly], new Map(), '2026-12-12');
  assert.equal(saturday.today.length, 1);
  assert.equal(saturday.later.length, 0);
  assert.equal(saturday.today[0].period_label, '本周');
});

test('按月平时在旁边，最后三天才进今天', () => {
  const monthly = task(1, { quota_cadence: 'monthly' });
  const early = homeQuotaBoard([monthly], new Map(), today);
  assert.equal(early.today.length, 0);
  assert.equal(early.later[0].period_label, '本月');
  const ending = homeQuotaBoard([monthly], new Map(), '2026-12-29');
  assert.equal(ending.today.length, 1);
  assert.equal(ending.later.length, 0);
});

test('空名额按人数加进安排和还剩', () => {
  const summary = { planned: 1, remaining: 1 };
  applySeatCounts(summary, [{ gap: 2 }, { gap: 3 }]);
  assert.equal(summary.planned, 6);
  assert.equal(summary.remaining, 6);
  assert.equal(summary.unfilled, 5);
});

test('排人可以只补已开放日期里的某一期', () => {
  const all = quotaPeriodsForFill('daily', '', today);
  assert.equal(all.periods.length, 7);
  const one = quotaPeriodsForFill('daily', today, today);
  assert.equal(one.periods.length, 1);
  assert.equal(one.periods[0].start, today);
  assert.equal(quotaPeriodsForFill('daily', '2026-12-20', today).error, 'invalid_quota_period');
  assert.equal(quotaPeriodsForFill('weekly', quotaPeriod('weekly', today).start, today).periods.length, 1);
  assert.equal(quotaPeriodsForFill('none', '', today).error, 'quota_required');
});
