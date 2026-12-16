// 达人任务数：打开页面时用 SQL 聚合，不另存统计表。
// 页面按每家门店分列，列上标这家店的行业。行业合计仍在 level_counts 里。
import { idList } from './common.js';
import { ensureShops, getIndustries } from './shops.js';
import { ensureExecutionOrders } from './executions.js';
import { ensureMemberIdentity } from './identity.js';

export function industryOwnLabels(config) {
  const labels = new Map();
  const order = [];
  for (const major of config?.majors || []) {
    if (!major?.id) continue;
    const majorId = String(major.id);
    order.push(majorId);
    labels.set(majorId, String(major.label || majorId));
    for (const child of major.children || []) {
      if (!child?.id) continue;
      const childId = String(child.id);
      order.push(childId);
      labels.set(childId, String(child.label || childId));
    }
  }
  return { order, labels };
}

export function assembleMemberTaskStats(members, accounts, counts, config) {
  const { order, labels } = industryOwnLabels(config);
  const byMember = new Map();
  for (const member of members) {
    byMember.set(Number(member.id), {
      id: Number(member.id),
      member_code: member.member_code,
      wechat_id: member.wechat_id || '',
      wechat_nickname: member.wechat_nickname || '',
      vip_levels: [],
      meituan_levels: [],
      account_count: 0,
      level_counts: {}
    });
  }
  const seenMeituan = new Map();
  for (const account of accounts) {
    const row = byMember.get(Number(account.member_id));
    if (!row) continue;
    row.account_count += 1;
    const vip = String(account.vip_level || '').trim();
    if (vip) row.vip_levels.push(vip);
    const meituan = String(account.meituan_level || '').trim();
    if (!meituan) continue;
    if (!seenMeituan.has(row.id)) seenMeituan.set(row.id, new Set());
    const seen = seenMeituan.get(row.id);
    if (seen.has(meituan)) continue;
    seen.add(meituan);
    row.meituan_levels.push(meituan);
  }
  const totals = new Map();
  for (const count of counts) {
    if (count.industry_id == null || count.industry_id === '') continue;
    const row = byMember.get(Number(count.member_id));
    if (!row) continue;
    const id = String(count.industry_id);
    const n = Number(count.n) || 0;
    if (!n) continue;
    row.level_counts[id] = (row.level_counts[id] || 0) + n;
    totals.set(id, (totals.get(id) || 0) + n);
  }
  const known = new Set(order);
  const levels = order.filter(id => totals.has(id)).map(id => ({ id, label: labels.get(id) || id }));
  for (const id of totals.keys()) {
    if (!known.has(id)) levels.push({ id, label: labels.get(id) || id });
  }
  return { levels, members: [...byMember.values()] };
}

// 同一点评门店 ID 算同一家店；没填点评门店 ID 时只认这一条门店记录。
export function shopMatchKey(shop) {
  const dianpingId = String(shop?.dianping_shop_id || '').trim();
  return dianpingId ? `dp:${dianpingId}` : `id:${Number(shop?.id)}`;
}

export function shopPicker(shops, admin, industryLabels = new Map()) {
  const active = (shops || []).filter(shop => shop.status === 'active' && !shop.merged_into_id && (admin?.isSuper || Number(shop.owner_admin_id) === Number(admin?.id)));
  const nameCount = new Map();
  for (const shop of active) nameCount.set(shop.name, (nameCount.get(shop.name) || 0) + 1);
  return active
    .map(shop => {
      const industryId = shop.industry_id ? String(shop.industry_id) : '';
      return {
        id: Number(shop.id),
        name: (nameCount.get(shop.name) || 0) > 1
          ? `${shop.name}（${String(shop.address || shop.dianping_shop_id || shop.id)}）`
          : String(shop.name || ''),
        industry_id: industryId,
        industry_label: industryId ? String(industryLabels.get(industryId) || industryId) : ''
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'zh') || a.id - b.id);
}

// 我的单数只算当前管理员名下的未取消执行单。这家店的次数跨运营，同一点评门店 ID 合并，同一人的其他达人也算进去。
export function applyAssignmentCounts(members, { orders = [], shops = [], links = [], adminId, pickerShops = [] } = {}) {
  const groupOf = new Map((links || []).map(link => [Number(link.member_id), Number(link.group_id)]));
  const personOf = id => {
    const group = groupOf.get(Number(id));
    return group ? `g:${group}` : `m:${Number(id)}`;
  };
  const shopById = new Map((shops || []).map(shop => [Number(shop.id), shop]));
  const mine = new Map();
  const shopBags = new Map();
  for (const row of orders) {
    const person = personOf(row.member_id);
    const n = Number(row.n) || 0;
    if (!n) continue;
    if (Number(row.owner_admin_id) === Number(adminId)) mine.set(person, (mine.get(person) || 0) + n);
    if (row.shop_id == null || row.shop_id === '') continue;
    const shop = shopById.get(Number(row.shop_id));
    const key = shop ? shopMatchKey(shop) : `id:${Number(row.shop_id)}`;
    if (!shopBags.has(person)) shopBags.set(person, new Map());
    const bag = shopBags.get(person);
    const current = bag.get(key) || { n: 0, pending: 0, last: '' };
    current.n += n;
    current.pending += Number(row.pending_n) || 0;
    const last = String(row.last_completed || '');
    if (last && (!current.last || last > current.last)) current.last = last;
    bag.set(key, current);
  }
  const pickerKeys = pickerShops.map(shop => {
    const source = shopById.get(Number(shop.id));
    return { id: String(shop.id), key: shopMatchKey(source || { id: shop.id }) };
  });
  return members.map(member => {
    const bag = shopBags.get(personOf(member.id)) || new Map();
    const shop_counts = {};
    const shop_last_completed = {};
    const shop_open = {};
    for (const shop of pickerKeys) {
      const current = bag.get(shop.key);
      if (!current?.n) continue;
      shop_counts[shop.id] = current.n;
      if (current.last) shop_last_completed[shop.id] = current.last;
      if (current.pending) shop_open[shop.id] = true;
    }
    return {
      ...member,
      my_order_count: mine.get(personOf(member.id)) || 0,
      shop_counts,
      shop_last_completed,
      shop_open
    };
  });
}

export async function memberTaskStats(env, admin) {
  await ensureShops(env);
  await ensureExecutionOrders(env);
  const memberSql = admin.isSuper
    ? `SELECT id, member_code, wechat_id, wechat_nickname FROM members ORDER BY id ASC`
    : `SELECT m.id, m.member_code, m.wechat_id, m.wechat_nickname FROM members m
        WHERE m.created_by_admin_id = ? OR EXISTS (
          SELECT 1 FROM task_registrations r JOIN tasks t ON t.id = r.task_id
          WHERE r.member_id = m.id AND t.owner_admin_id = ?
        ) ORDER BY m.id ASC`;
  const { results: members } = admin.isSuper
    ? await env.DB.prepare(memberSql).all()
    : await env.DB.prepare(memberSql).bind(admin.id, admin.id).all();
  await ensureMemberIdentity(env);
  const industries = await getIndustries(env);
  const { labels } = industryOwnLabels(industries);
  const { results: allShops } = await env.DB.prepare(
    'SELECT id, name, address, dianping_shop_id, industry_id, status, owner_admin_id, merged_into_id FROM shops'
  ).all();
  const pickerShops = shopPicker(allShops, admin, labels);
  if (!members.length) return { levels: [], members: [], shops: pickerShops };
  const ids = idList(members.map(member => member.id));
  const { results: accounts } = await env.DB.prepare(
    `SELECT member_id, vip_level, meituan_level FROM platform_accounts
      WHERE member_id IN (SELECT value FROM json_each(?)) ORDER BY id ASC`
  ).bind(ids).all();
  const orderSql = `SELECT e.member_id, s.industry_id AS industry_id, COUNT(*) AS n
    FROM execution_orders e
    JOIN tasks t ON t.id = e.task_id
    LEFT JOIN shops s ON s.id = t.shop_id
    WHERE e.status <> 'cancelled' AND e.member_id IN (SELECT value FROM json_each(?))${admin.isSuper ? '' : ' AND t.owner_admin_id = ?'}
    GROUP BY e.member_id, s.industry_id`;
  const { results: counts } = admin.isSuper
    ? await env.DB.prepare(orderSql).bind(ids).all()
    : await env.DB.prepare(orderSql).bind(ids, admin.id).all();
  const { results: links } = await env.DB.prepare(
    `SELECT member_id, group_id FROM member_identity_members
      WHERE group_id IN (
        SELECT group_id FROM member_identity_members WHERE member_id IN (SELECT value FROM json_each(?))
      )`
  ).bind(ids).all();
  const countIds = idList([...members.map(member => member.id), ...links.map(link => link.member_id)]);
  const { results: orders } = await env.DB.prepare(
    `SELECT e.member_id, t.shop_id AS shop_id, t.owner_admin_id AS owner_admin_id, COUNT(*) AS n,
        SUM(CASE WHEN e.status = 'pending' THEN 1 ELSE 0 END) AS pending_n,
        MAX(CASE WHEN e.status = 'completed' THEN COALESCE(NULLIF(e.settled_on, ''), substr(e.completed_at, 1, 10)) END) AS last_completed
      FROM execution_orders e JOIN tasks t ON t.id = e.task_id
      WHERE e.status <> 'cancelled' AND e.member_id IN (SELECT value FROM json_each(?))
      GROUP BY e.member_id, t.shop_id, t.owner_admin_id`
  ).bind(countIds).all();
  const stats = assembleMemberTaskStats(members, accounts, counts, industries);
  stats.shops = pickerShops;
  stats.members = applyAssignmentCounts(stats.members, {
    orders, shops: allShops, links, adminId: admin.id, pickerShops
  });
  return stats;
}
