// 达人任务数：打开页面时用 SQL 聚合，不另存统计表。
// 次数按门店行业自己的名称分列（中类用中类名），不并进大类。
import { idList } from './common.js';
import { ensureShops, getIndustries } from './shops.js';
import { ensureExecutionOrders } from './executions.js';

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
  if (!members.length) return { levels: [], members: [] };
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
  return assembleMemberTaskStats(members, accounts, counts, await getIndustries(env));
}
