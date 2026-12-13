import test from 'node:test';
import assert from 'node:assert/strict';
import { nextCancelReason } from '../src/executions.js';
import { reliabilityAdjustment } from '../src/matching.js';

const sameTask = item => item.task_id === 9;

test('新取消不写原因时记为我们取消，恢复时清掉', () => {
  assert.deepEqual(nextCancelReason('pending', null, 'cancelled', undefined), { cancelReason: 'operator' });
  assert.deepEqual(nextCancelReason('cancelled', 'flaked', 'pending', undefined), { cancelReason: null });
  assert.deepEqual(nextCancelReason('cancelled', 'flaked', 'cancelled', undefined), { cancelReason: 'flaked' });
  assert.deepEqual(nextCancelReason('cancelled', null, 'cancelled', undefined), { cancelReason: null });
});

test('鸽了只能标在还没完成的单上', () => {
  assert.deepEqual(nextCancelReason('pending', null, 'cancelled', 'flaked'), { cancelReason: 'flaked' });
  assert.deepEqual(nextCancelReason('completed', null, 'cancelled', 'flaked'), { error: 'cannot_flake_completed' });
  assert.deepEqual(nextCancelReason('pending', null, 'cancelled', 'later'), { error: 'invalid_cancel_reason' });
});

test('鸽了从第一单起单独扣分，我们取消仍走原来的取消较多', () => {
  const one = reliabilityAdjustment([{ status: 'cancelled', cancel_reason: 'flaked', task_id: 1 }], sameTask);
  assert.deepEqual(one.tags.map(tag => tag.code), ['flaked']);
  assert.equal(one.delta, -15);

  const capped = reliabilityAdjustment([
    { status: 'cancelled', cancel_reason: 'flaked', task_id: 1 },
    { status: 'cancelled', cancel_reason: 'flaked', task_id: 2 },
    { status: 'cancelled', cancel_reason: 'flaked', task_id: 3 }
  ], sameTask);
  assert.equal(capped.tags[0].text, '鸽过 3 单');
  assert.equal(capped.delta, -30);

  const ours = reliabilityAdjustment([
    { status: 'cancelled', cancel_reason: 'operator', task_id: 1 },
    { status: 'cancelled', cancel_reason: null, task_id: 2 }
  ], sameTask);
  assert.deepEqual(ours.tags.map(tag => tag.code), ['cancelled']);
  assert.equal(ours.delta, -10);

  const both = reliabilityAdjustment([
    { status: 'cancelled', cancel_reason: 'flaked', task_id: 9 },
    { status: 'completed', task_id: 3 }
  ], sameTask);
  assert.deepEqual(both.tags.map(tag => tag.code), ['completed', 'flaked']);
  assert.equal(both.delta, 4 - 15);
});
