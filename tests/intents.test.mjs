import assert from 'node:assert/strict';
import test from 'node:test';
import { intentPriorLabel, intentWhoKind, normalizeMemberCode } from '../src/intents.js';

test('编号 2 和 002 等价', () => {
  assert.equal(normalizeMemberCode('2'), '002');
  assert.equal(normalizeMemberCode('002'), '002');
  assert.equal(normalizeMemberCode('wx_abc'), null);
});

test('意向先认编号，其余当微信号或昵称', () => {
  assert.equal(intentWhoKind(''), 'empty');
  assert.equal(intentWhoKind(' 13 '), 'code');
  assert.equal(intentWhoKind('阿花'), 'text');
  assert.equal(intentWhoKind('wx_seed_e2e'), 'text');
});

test('已有执行单时标出做过或进行中', () => {
  assert.equal(intentPriorLabel('completed'), '做过');
  assert.equal(intentPriorLabel('pending'), '进行中');
  assert.equal(intentPriorLabel('cancelled'), '');
  assert.equal(intentPriorLabel(null), '');
});
