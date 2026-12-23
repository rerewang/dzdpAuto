import assert from 'node:assert/strict';
import test from 'node:test';
import { attachSeatIntents } from '../src/home.js';

const seat = (taskCode, extra = {}) => ({
  task_code: taskCode,
  title: '火锅任务',
  shop_id: 1,
  shop_name: '火锅店',
  gap: 2,
  period_start: '2026-12-08',
  period_label: '今天',
  ...extra
});

const intent = (id, extra = {}) => ({
  id,
  who_text: '082',
  note: '',
  member_id: 8,
  member_code: '82',
  wechat_id: 'wx_082',
  wechat_nickname: '节节高',
  unmatched: false,
  task_code: 'HKQS01',
  task_type: 'offline',
  ...extra
});

test('待排人带上同一张任务还没排上的意向', () => {
  const board = attachSeatIntents({
    today: [seat('HKQS01'), seat('OTHER1', { shop_id: 2 })],
    tomorrow: [seat('HKQS01', { period_label: '明天', period_start: '2026-12-09' })],
    later: [seat('WEEK01', { cadence: 'weekly' })],
    missed_yesterday: 0
  }, [
    intent(1),
    intent(2, { id: 2, who_text: '小小胖头鱼', member_id: 9, member_code: '83', wechat_nickname: '小小胖头鱼' }),
    intent(3, { id: 3, task_code: 'WEEK01', member_code: '90' }),
    intent(4, { id: 4, task_code: null, shop_id: 1, unmatched: true, member_id: null, member_code: null })
  ]);
  assert.equal(board.today[0].intent_count, 2);
  assert.deepEqual(board.today[0].intents.map(item => item.member_code), ['82', '83']);
  assert.equal(board.today[1].intent_count, 0);
  assert.equal(board.tomorrow[0].intent_count, 2);
  assert.equal(board.later[0].intents[0].member_code, '90');
  assert.equal(board.missed_yesterday, 0);
});

test('未建档意向计入空位，但不占缺口人数', () => {
  const board = attachSeatIntents({
    today: [seat('HKQS01', { gap: 1 })],
    tomorrow: [],
    later: []
  }, [
    intent(1, { unmatched: true, member_id: null, member_code: null, who_text: '新来的' })
  ]);
  assert.equal(board.today[0].gap, 1);
  assert.equal(board.today[0].intent_count, 1);
  assert.equal(board.today[0].unmatched_intent_count, 1);
  assert.equal(board.today[0].intents[0].who_text, '新来的');
});
