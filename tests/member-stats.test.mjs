import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAssignmentCounts, shopMatchKey, shopPicker } from '../src/member-stats.js';

const shops = [
  { id: 1, name: '千奢虹口', dianping_shop_id: 'dp-qian', status: 'active', owner_admin_id: 7, address: '虹口' },
  { id: 2, name: '千奢虹口', dianping_shop_id: 'dp-qian', status: 'active', owner_admin_id: 8, address: '另一条' },
  { id: 9, name: '已合并', dianping_shop_id: 'dp-qian', status: 'disabled', owner_admin_id: 7, merged_into_id: 1 },
  { id: 3, name: '鱼缸', dianping_shop_id: '', status: 'active', owner_admin_id: 7, industry_id: 'aquarium' },
  { id: 4, name: '别人的店', dianping_shop_id: 'dp-other', status: 'active', owner_admin_id: 8 }
];

test('同一点评门店 ID 算同一家，空 ID 只认这一条', () => {
  assert.equal(shopMatchKey(shops[0]), 'dp:dp-qian');
  assert.equal(shopMatchKey(shops[0]), shopMatchKey(shops[1]));
  assert.equal(shopMatchKey(shops[3]), 'id:3');
});

test('门店下拉只给当前管理员的启用店，同名带上区分', () => {
  const mine = shopPicker(shops, { id: 7, isSuper: false });
  assert.deepEqual(mine.map(shop => shop.id), [1, 3]);
  assert.equal(mine.find(shop => shop.id === 1).name, '千奢虹口');
  const labeled = shopPicker(shops, { id: 7, isSuper: false }, new Map([['aquarium', '鱼缸清洗']]));
  assert.equal(labeled.find(shop => shop.id === 3).industry_id, 'aquarium');
  assert.equal(labeled.find(shop => shop.id === 3).industry_label, '鱼缸清洗');
  const superShops = shopPicker(shops, { id: 7, isSuper: true });
  assert.deepEqual(superShops.map(shop => shop.id), [4, 1, 2, 3]);
  assert.equal(superShops.find(shop => shop.id === 1).name, '千奢虹口（虹口）');
  assert.equal(superShops.find(shop => shop.id === 2).name, '千奢虹口（另一条）');
});

test('没做过这家店的人我的单数是 0，做过的次数按人和店合并', () => {
  const members = [
    { id: 10, member_code: '010' },
    { id: 11, member_code: '011' },
    { id: 33, member_code: '033' }
  ];
  const picker = shopPicker(shops, { id: 7, isSuper: true }).filter(shop => [1, 3].includes(shop.id));
  const rows = applyAssignmentCounts(members, {
    adminId: 7,
    shops,
    pickerShops: picker,
    links: [{ member_id: 33, group_id: 2 }, { member_id: 37, group_id: 2 }],
    orders: [
      { member_id: 10, shop_id: 1, owner_admin_id: 7, n: 1 },
      { member_id: 10, shop_id: null, owner_admin_id: 7, n: 2 },
      { member_id: 11, shop_id: 2, owner_admin_id: 8, n: 4 },
      { member_id: 37, shop_id: 9, owner_admin_id: 7, n: 1 },
      { member_id: 33, shop_id: 3, owner_admin_id: 8, n: 3 }
    ]
  });
  const byId = Object.fromEntries(rows.map(row => [row.id, row]));
  assert.equal(byId[10].my_order_count, 3);
  assert.equal(byId[10].shop_counts['1'], 1);
  assert.equal(byId[10].shop_counts['3'], undefined);
  assert.equal(byId[11].my_order_count, 0);
  assert.equal(byId[11].shop_counts['1'], 4);
  assert.equal(byId[33].my_order_count, 1);
  assert.equal(byId[33].shop_counts['1'], 1);
  assert.equal(byId[33].shop_counts['3'], 3);
});

test('上次完成取同一家店里最近的结算日，进行中的单单独标出', () => {
  const rows = applyAssignmentCounts([{ id: 10 }, { id: 11 }], {
    adminId: 7,
    shops,
    pickerShops: [{ id: 1, name: '千奢虹口' }],
    orders: [
      { member_id: 10, shop_id: 1, owner_admin_id: 7, n: 1, pending_n: 0, last_completed: '2026-11-20' },
      { member_id: 10, shop_id: 2, owner_admin_id: 7, n: 1, pending_n: 0, last_completed: '2026-12-01' },
      { member_id: 11, shop_id: 1, owner_admin_id: 7, n: 1, pending_n: 1, last_completed: '' }
    ]
  });
  const byId = Object.fromEntries(rows.map(row => [row.id, row]));
  assert.equal(byId[10].shop_counts['1'], 2);
  assert.equal(byId[10].shop_last_completed['1'], '2026-12-01');
  assert.equal(byId[10].shop_open['1'], undefined);
  assert.equal(byId[11].shop_last_completed['1'], undefined);
  assert.equal(byId[11].shop_open['1'], true);
});
