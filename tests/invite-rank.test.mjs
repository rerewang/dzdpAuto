import assert from 'node:assert/strict';
import test from 'node:test';
import { compareInviteRows, parseMemberCodes, pickBestPerPerson } from '../src/invite-rank.js';

test('报名编号允许补零，并去掉重复', () => {
  assert.deepEqual(parseMemberCodes('2, 002, 052'), ['002', '052']);
  assert.deepEqual(parseMemberCodes('["020","56"]'), ['020', '056']);
});

test('先看 7 天单量，再看 14 天、30 天', () => {
  const rows = [
    { member_id: 18, platform_account_id: 1, orders_7d: 2, orders_14d: 2, orders_30d: 4, last_done_on: '2026-12-23', review_status: 'approved' },
    { member_id: 2, platform_account_id: 2, orders_7d: 0, orders_14d: 0, orders_30d: 0, last_done_on: '', review_status: 'approved' },
    { member_id: 13, platform_account_id: 3, orders_7d: 0, orders_14d: 1, orders_30d: 1, last_done_on: '2026-12-14', review_status: 'approved' },
    { member_id: 43, platform_account_id: 4, orders_7d: 0, orders_14d: 0, orders_30d: 1, last_done_on: '2026-12-01', review_status: 'approved' }
  ];
  const ranked = [...rows].sort(compareInviteRows).map(row => row.member_id);
  assert.deepEqual(ranked, [2, 43, 13, 18]);
});

test('同一人只留一个账号，已审核的优先', () => {
  const rows = [
    { member_id: 17, platform_account_id: 10, orders_7d: 0, orders_14d: 0, orders_30d: 3, last_done_on: '2026-12-10', review_status: 'pending' },
    { member_id: 28, platform_account_id: 11, orders_7d: 0, orders_14d: 0, orders_30d: 3, last_done_on: '2026-12-10', review_status: 'approved' }
  ];
  const picked = pickBestPerPerson(rows, new Map([[17, 9], [28, 9]]));
  assert.equal(picked.length, 1);
  assert.equal(picked[0].member_id, 28);
});
