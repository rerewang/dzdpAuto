// 报名匹配：基于系统内数据给每个报名账号打冲突/提醒/加分标签，并给出推荐分（只提示，不拦截）
import { beijingToday, idList } from './common.js';
import { getIndustries, industryIndex, ensureShops, normalizeShopName } from './shops.js';
import { ensureAgentTables } from './agent/store.js';

const ACTIVE_LOAD_THRESHOLD = 3;
const vipNumber = value => {
  const hit = String(value || '').match(/\d+/);
  return hit ? Number(hit[0]) : null;
};
// 任务要求里的 VIP 区间：V2以上 / V2-V6
function vipRange(requirementIds) {
  if (requirementIds.includes('vip_v2_v6')) return { min: 2, max: 6 };
  if (requirementIds.includes('vip_v2_up')) return { min: 2, max: Infinity };
  return null;
}
const parseIds = value => {
  try {
    const list = JSON.parse(value || '[]');
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
};

const infoOf = (index, id) => (id == null || id === '' ? null : index.get(id) || index.get(String(id)));
const majorIdOf = (index, id) => infoOf(index, id)?.major_id ?? null;
const majorLabelOf = (index, id) => {
  const majorId = majorIdOf(index, id);
  return majorId == null ? null : (index.get(majorId)?.label || infoOf(index, id)?.label || null);
};
// 发评日期优先；没有发评日期时，已完成的执行单用完成日期。进行中且未发评不算「评过」
const reviewedOn = order => order.reviewed_on || (order.status === 'completed' ? String(order.completed_at || '').slice(0, 10) : '');

function historyContext(orders, admin, index) {
  const done = orders.filter(order => order.status === 'completed');
  const counts = new Map();
  for (const order of done) {
    const label = majorLabelOf(index, order.industry_id);
    if (!label) continue;
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const industries = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
    .slice(0, 3)
    .map(([label, count]) => ({ label, count }));
  const live = orders.filter(order => order.status !== 'cancelled');
  const dated = live.filter(reviewedOn);
  const pool = dated.length ? dated : live.filter(order => order.status === 'pending');
  pool.sort((a, b) => reviewedOn(b).localeCompare(reviewedOn(a)));
  const latest = pool[0];
  if (!latest) return { industries, recent: null };
  const own = admin.isSuper || Number(latest.owner_admin_id) === Number(admin.id);
  return {
    industries,
    recent: {
      label: own ? (latest.shop_name || `任务 ${latest.task_code}`) : '其他运营',
      date: reviewedOn(latest) || null,
      status: latest.status === 'pending' ? 'pending' : 'completed'
    }
  };
}

// rows 需要带 task_id、platform_account_id、vip_level、review_status、requirement_ids、shop_id、shop_industry_id、shop_dianping_id、shop_name
export async function attachMatches(env, rows, admin) {
  const accountIds = rows.filter(row => row.platform_account_id).map(row => row.platform_account_id);
  if (!accountIds.length) return rows;
  const index = industryIndex(await getIndustries(env));
  // 跨运营全局比对：其他运营的任务只用于打标签，不向当前运营返回任务内容
  const { results: history } = await env.DB.prepare(`SELECT e.platform_account_id, e.task_id, e.status, e.completed_at,
    t.task_code, t.owner_admin_id, t.shop_id, s.dianping_shop_id, s.name AS shop_name, s.industry_id,
    (SELECT done_on FROM execution_steps st WHERE st.order_id = e.id AND st.step = 'review' AND st.done_on IS NOT NULL LIMIT 1) AS reviewed_on
    FROM execution_orders e JOIN tasks t ON t.id = e.task_id LEFT JOIN shops s ON s.id = t.shop_id
    WHERE e.platform_account_id IN (SELECT value FROM json_each(?))`).bind(idList(accountIds)).all();
  const byAccount = new Map();
  for (const item of history) {
    if (!byAccount.has(item.platform_account_id)) byAccount.set(item.platform_account_id, []);
    byAccount.get(item.platform_account_id).push(item);
  }
  await ensureAgentTables(env);
  const { results: checks } = await env.DB.prepare(`SELECT platform_account_id, decision, created_at FROM account_checks
    WHERE id IN (SELECT MAX(id) FROM account_checks WHERE platform_account_id IN (SELECT value FROM json_each(?)) GROUP BY platform_account_id)`).bind(idList(accountIds)).all();
  const checkByAccount = new Map(checks.map(c => [c.platform_account_id, c]));
  const shops = await loadShopContext(env);
  for (const row of rows) {
    row.match = row.platform_account_id ? scoreRow(row, byAccount.get(row.platform_account_id) || [], admin, index, checkByAccount.get(row.platform_account_id), shops) : null;
  }
  return rows;
}

// 门店表很小，整表读入：合并过的门店沿 merged_into_id 找到最终门店，老板取最终门店上的设置
async function loadShopContext(env) {
  await ensureShops(env);
  const [{ results: shops }, { results: merchants }] = await Promise.all([
    env.DB.prepare('SELECT id, merged_into_id, merchant_id FROM shops').all(),
    env.DB.prepare('SELECT id, exclusive_shops, cooldown_days FROM merchants').all()
  ]);
  const byId = new Map(shops.map(shop => [shop.id, shop]));
  const merchantById = new Map(merchants.map(merchant => [merchant.id, merchant]));
  const canonical = id => {
    let shop = byId.get(Number(id));
    if (!shop) return Number(id) || null;
    for (let hops = 0; shop.merged_into_id && byId.has(shop.merged_into_id) && hops < 10; hops++) shop = byId.get(shop.merged_into_id);
    return shop.id;
  };
  const merchantOf = id => {
    const shop = byId.get(canonical(id));
    return shop?.merchant_id ? merchantById.get(shop.merchant_id) || null : null;
  };
  return { canonical, merchantOf };
}
const daysSince = day => Math.max(0, Math.round((Date.parse(`${beijingToday()}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86400_000));

// Agent 账号检查结论：超过 45 天视为过期，只提醒不计分
const CHECK_STALE_DAYS = 45;
function checkTag(check) {
  if (!check) return null;
  const age = (Date.now() - Date.parse(String(check.created_at).replace(' ', 'T') + 'Z')) / 86400_000;
  if (age > CHECK_STALE_DAYS) return { tag: { level: 'warn', code: 'check_stale', text: `检查已过期 ${Math.floor(age)} 天` }, delta: 0 };
  if (check.decision === '可派单') return { tag: { level: 'good', code: 'check_pass', text: '检查：可派单' }, delta: 5 };
  if (check.decision === '不建议派单') return { tag: { level: 'conflict', code: 'check_reject', text: '检查：不建议派单' }, delta: -30 };
  return { tag: { level: 'warn', code: 'check_review', text: '检查：人工复核' }, delta: -5 };
}

function scoreRow(row, history, admin, index, check, shops) {
  const tags = [];
  let score = 60;
  const checked = checkTag(check);
  if (checked) { tags.push(checked.tag); score += checked.delta; }
  const others = history.filter(item => item.task_id !== row.task_id);
  const who = item => admin.isSuper || Number(item.owner_admin_id) === Number(admin.id) ? `任务 ${item.task_code}` : '其他运营';

  if (row.shop_id) {
    const live = others.filter(item => item.status !== 'cancelled');
    const shopId = shops.canonical(row.shop_id);
    const merchant = shops.merchantOf(row.shop_id);
    // 老板设了冷却期：发评（或完成）日期早于冷却期的已完成单不再算冲突；进行中的单始终算
    const cutoff = merchant?.cooldown_days ? beijingToday(-merchant.cooldown_days) : null;
    const expired = item => Boolean(cutoff && item.status !== 'pending' && reviewedOn(item) && reviewedOn(item) < cutoff);
    const sameShop = item => (item.shop_id && shops.canonical(item.shop_id) === shopId) || Boolean(row.shop_dianping_id && item.dianping_shop_id && item.dianping_shop_id === row.shop_dianping_id);
    const hits = live.filter(sameShop);
    const definite = hits.find(item => !expired(item));
    const before = definite ? null : hits.find(expired);
    const name = normalizeShopName(row.shop_name);
    const suspected = !hits.length && name ? live.find(item => item.shop_name && normalizeShopName(item.shop_name) === name) : null;
    if (definite) {
      tags.push({ level: 'conflict', code: 'shop_reviewed', text: `${definite.status === 'completed' ? '评过本店' : '本店进行中'}（${who(definite)}）` });
      score -= 50;
    } else if (before) {
      tags.push({ level: 'warn', code: 'shop_reviewed_before', text: `${daysSince(reviewedOn(before))} 天前评过本店（${who(before)}）` });
      score -= 10;
    } else if (suspected) {
      tags.push({ level: 'warn', code: 'shop_suspected', text: `疑似评过本店（${who(suspected)}）` });
      score -= 20;
    }
    if (merchant?.exclusive_shops) {
      const sibling = live.find(item => item.shop_id && !sameShop(item) && shops.merchantOf(item.shop_id)?.id === merchant.id && !expired(item));
      if (sibling) {
        tags.push({ level: 'conflict', code: 'merchant_reviewed', text: `${sibling.status === 'completed' ? '评过' : '正在做'}同老板的其他门店（${who(sibling)}）` });
        score -= 40;
      }
    }
  }

  const range = vipRange(parseIds(row.requirement_ids));
  if (range) {
    const vip = vipNumber(row.vip_level);
    if (vip === null) { tags.push({ level: 'warn', code: 'vip_unknown', text: 'VIP 未填' }); score -= 5; }
    else if (vip < range.min || vip > range.max) { tags.push({ level: 'conflict', code: 'vip_mismatch', text: `VIP${vip} 不符要求` }); score -= 30; }
    else { tags.push({ level: 'good', code: 'vip_fit', text: 'VIP 符合' }); score += 10; }
  }

  if (row.review_status === 'pending') { tags.push({ level: 'warn', code: 'account_pending_review', text: '账号待审核' }); score -= 10; }

  const active = others.filter(item => item.status === 'pending').length;
  if (active >= ACTIVE_LOAD_THRESHOLD) {
    tags.push({ level: 'warn', code: 'busy', text: `进行中 ${active} 单` });
    score -= Math.min(20, 5 * (active - ACTIVE_LOAD_THRESHOLD + 1));
  }
  const completed = others.filter(item => item.status === 'completed').length;
  const cancelled = others.filter(item => item.status === 'cancelled').length;
  if (completed) { tags.push({ level: 'good', code: 'completed', text: `完成 ${completed} 单` }); score += Math.min(20, completed * 4); }
  if (cancelled >= 2 && cancelled * 2 >= completed + cancelled) { tags.push({ level: 'warn', code: 'cancelled', text: `取消 ${cancelled} 单` }); score -= 10; }

  const taskInfo = infoOf(index, row.shop_industry_id);
  const taskMajor = taskInfo?.major_id ?? null;
  // 高频（餐饮等）短期内本来就会再去一家，不标红；低频（装修、律所等）评过同行业才算冲突
  if (taskMajor && taskInfo.frequency !== 'daily' && parseIds(row.requirement_ids).includes('no_industry_30d')) {
    const since = beijingToday(-30);
    const today = beijingToday();
    const same = others.filter(order => {
      const day = reviewedOn(order);
      return day && day >= since && day <= today && majorIdOf(index, order.industry_id) === taskMajor;
    });
    if (same.length) {
      const label = majorLabelOf(index, row.shop_industry_id);
      tags.push({ level: 'conflict', code: 'industry_recent', text: `30天内评过同行业${label ? `（${label} ${same.length} 单）` : `（${same.length} 单）`}` });
      score -= 30;
    }
  }

  return { score: Math.max(0, Math.min(100, score)), tags, history: historyContext(others, admin, index) };
}

// 达人清单的辅助列：近况、做过的行业、最近一单。普通运营只统计自己任务上的执行单
export async function attachMemberSummaries(env, members, admin) {
  if (!members.length) return members;
  const index = industryIndex(await getIndustries(env));
  const ids = idList(members.map(member => member.id));
  const { results: accounts } = await env.DB.prepare(
    'SELECT member_id, vip_level FROM platform_accounts WHERE member_id IN (SELECT value FROM json_each(?))'
  ).bind(ids).all();
  const scope = admin.isSuper ? '' : ' AND t.owner_admin_id = ?';
  const params = admin.isSuper ? [ids] : [ids, admin.id];
  const { results: orders } = await env.DB.prepare(`SELECT e.member_id, e.status, e.completed_at, t.owner_admin_id, s.name AS shop_name, s.industry_id, t.task_code,
      (SELECT done_on FROM execution_steps st WHERE st.order_id = e.id AND st.step = 'review' AND st.done_on IS NOT NULL LIMIT 1) AS reviewed_on
    FROM execution_orders e JOIN tasks t ON t.id = e.task_id LEFT JOIN shops s ON s.id = t.shop_id
    WHERE e.status <> 'cancelled' AND e.member_id IN (SELECT value FROM json_each(?))${scope}`).bind(...params).all();
  const byMember = new Map();
  for (const order of orders) {
    if (!byMember.has(order.member_id)) byMember.set(order.member_id, []);
    byMember.get(order.member_id).push(order);
  }
  const vipByMember = new Map();
  for (const account of accounts) {
    const vip = vipNumber(account.vip_level);
    if (vip === null) continue;
    if (!vipByMember.has(account.member_id)) vipByMember.set(account.member_id, []);
    vipByMember.get(account.member_id).push(vip);
  }
  for (const member of members) {
    const levels = vipByMember.get(member.id) || [];
    member.vip_label = levels.length ? (Math.min(...levels) === Math.max(...levels) ? `V${levels[0]}` : `V${Math.min(...levels)}–V${Math.max(...levels)}`) : '';
    const list = byMember.get(member.id) || [];
    member.active_count = list.filter(order => order.status === 'pending').length;
    member.completed_count = list.filter(order => order.status === 'completed').length;
    const summary = historyContext(list, admin, index);
    member.industries = summary.industries;
    member.recent = summary.recent;
  }
  return members;
}
