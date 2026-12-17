import assert from 'node:assert/strict';
import test from 'node:test';
import { digestWorkSql, myWorkSql, summarizeDelegated, visibleWorkSql } from '../src/assignment.js';

test('交出去的任务按还没做完的步骤和今天缺口合计，便签挂到任务上', () => {
  const view = summarizeDelegated(
    [{ task_code: 'AB12CD', title: '火锅', shop_name: '火锅店', assignee_admin_id: 4, assignee_name: '小周' }],
    [
      { task_code: 'AB12CD', body: '先约这张' },
      { task_code: null, body: '单独记的' }
    ],
    [{ task_code: 'AB12CD' }, { task_code: 'AB12CD' }, { task_code: 'OTHER' }],
    [{ task_code: 'AB12CD', gap: 3 }]
  );
  assert.equal(view.tasks.length, 1);
  assert.equal(view.tasks[0].remaining, 5);
  assert.equal(view.tasks[0].notes.length, 1);
  assert.equal(view.tasks[0].notes[0].body, '先约这张');
  assert.deepEqual(view.notes.map(note => note.body), ['单独记的']);
});

test('还没有待办的任务也留在已交给她，方便收回', () => {
  const view = summarizeDelegated(
    [{ task_code: 'EMPTY1', title: '空任务', shop_name: null, assignee_admin_id: 4, assignee_name: '小周' }],
    [],
    [],
    []
  );
  assert.equal(view.tasks[0].remaining, 0);
  assert.deepEqual(view.notes, []);
});

test('今天、可见范围和飞书用不同的执行人条件', () => {
  const mine = myWorkSql(7);
  const visible = visibleWorkSql(7);
  const digest = digestWorkSql({ id: 7, isSuper: true });
  const operator = digestWorkSql({ id: 7, isSuper: false });
  assert.equal(mine.params.length, 3);
  assert.match(mine.sql, /assignee_admin_id IS NULL/);
  assert.match(visible.sql, /owner_admin_id = \? OR/);
  assert.match(digest.sql, /^NOT \(/);
  assert.equal(operator.sql, mine.sql);
});
