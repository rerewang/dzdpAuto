// 报名匹配：基于系统内数据给每个报名账号打冲突/提醒/加分标签，并给出推荐分（只提示，不拦截）
import { beijingToday, idList, json } from './common.js';
import { ensureExecutionOrders } from './executions.js';
import { getIndustries, industryIndex, ensureShops, normalizeShopName } from './shops.js';
import { ensureAgentTables } from './agent/store.js';
import { linkedOrderHistory } from './identity.js';
import { canRunTask } from './assignment.js';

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
  const { results: history } = await env.DB.prepare(`SELECT e.platform_account_id, e.task_id, e.status, e.cancel_reason, e.completed_at,
    t.task_code, t.owner_admin_id, t.shop_id, s.dianping_shop_id, s.name AS shop_name, s.industry_id,
    (SELECT done_on FROM execution_steps st WHERE st.order_id = e.id AND st.step = 'review' AND st.done_on IS NOT NULL LIMIT 1) AS reviewed_on
    FROM execution_orders e JOIN tasks t ON t.id = e.task_id LEFT JOIN shops s ON s.id = t.shop_id
    WHERE e.platform_account_id IN (SELECT value FROM json_each(?))`).bind(idList(accountIds)).all();
  const byAccount = new Map();
  for (const item of history) {
    if (!byAccount.has(item.platform_account_id)) byAccount.set(item.platform_account_id, []);
    byAccount.get(item.platform_account_id).push(item);
  }
  const linked = await linkedOrderHistory(env, rows.map(row => row.member_id));
  await ensureAgentTables(env);
  const { results: checks } = await env.DB.prepare(`SELECT platform_account_id, decision, created_at FROM account_checks
    WHERE id IN (SELECT MAX(id) FROM account_checks WHERE platform_account_id IN (SELECT value FROM json_each(?)) GROUP BY platform_account_id)`).bind(idList(accountIds)).all();
  const checkByAccount = new Map(checks.map(c => [c.platform_account_id, c]));
  const shops = await loadShopContext(env);
  for (const row of rows) {
    const historyForRow = (byAccount.get(row.platform_account_id) || []).concat(linked.get(Number(row.member_id)) || []);
    row.match = row.platform_account_id ? scoreRow(row, historyForRow, admin, index, checkByAccount.get(row.platform_account_id), shops) : null;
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

// 鸽了单独计：同一任务上的鸽了也算。我们取消和没写原因的旧取消仍走原来的「取消较多」。
export function reliabilityAdjustment(history, sameTask) {
  const others = history.filter(item => !sameTask(item));
  const completed = others.filter(item => item.status === 'completed').length;
  const flaked = history.filter(item => item.status === 'cancelled' && item.cancel_reason === 'flaked').length;
  const cancelled = others.filter(item => item.status === 'cancelled' && item.cancel_reason !== 'flaked').length;
  const tags = [];
  let delta = 0;
  if (completed) { tags.push({ level: 'good', code: 'completed', text: `完成 ${completed} 单` }); delta += Math.min(20, completed * 4); }
  if (flaked) { tags.push({ level: 'warn', code: 'flaked', text: `鸽过 ${flaked} 单` }); delta -= Math.min(30, flaked * 15); }
  if (cancelled >= 2 && cancelled * 2 >= completed + cancelled) { tags.push({ level: 'warn', code: 'cancelled', text: `取消 ${cancelled} 单` }); delta -= 10; }
  return { tags, delta };
}

function scoreRow(row, history, admin, index, check, shops) {
  const tags = [];
  let score = 60;
  const checked = checkTag(check);
  if (checked) { tags.push(checked.tag); score += checked.delta; }
  const sameTask = item => Number(item.task_id) === Number(row.task_id);
  const samePerson = history.filter(item => item.linked && sameTask(item) && item.status !== 'cancelled');
  if (samePerson.length) {
    tags.push({ level: 'warn', code: 'same_person_on_task', text: '同一人已有这张任务' });
    score -= 15;
  }
  const others = history.filter(item => !sameTask(item));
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
  const reliability = reliabilityAdjustment(history, sameTask);
  tags.push(...reliability.tags);
  score += reliability.delta;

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
  const linked = await linkedOrderHistory(env, members.map(member => member.id));
  for (const member of members) {
    const extra = (linked.get(Number(member.id)) || []).filter(order => order.status !== 'cancelled' && (admin.isSuper || Number(order.owner_admin_id) === Number(admin.id)));
    if (!extra.length) continue;
    if (!byMember.has(member.id)) byMember.set(member.id, []);
    byMember.get(member.id).push(...extra);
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

const RECOMMEND_LIMIT = 20;
const hasConflict = row => (row.match?.tags || []).some(tag => tag.level === 'conflict');

let recommendAccountReady = false;
async function ensureRecommendAccountFields(env) {
  if (recommendAccountReady) return;
  const cols = await env.DB.prepare('PRAGMA table_info(platform_accounts)').all();
  const names = new Set((cols.results || []).map(col => col.name));
  if (!names.has('meituan_level')) await env.DB.prepare('ALTER TABLE platform_accounts ADD COLUMN meituan_level TEXT').run();
  if (!names.has('review_status')) await env.DB.prepare("ALTER TABLE platform_accounts ADD COLUMN review_status TEXT NOT NULL DEFAULT 'approved'").run();
  recommendAccountReady = true;
}

function recommendView(row) {
  return {
    member_id: row.member_id,
    member_code: row.member_code,
    wechat_id: row.wechat_id,
    wechat_nickname: row.wechat_nickname || null,
    platform_account_id: row.platform_account_id,
    phone: row.phone,
    uid: row.uid,
    vip_level: row.vip_level || null,
    meituan_level: row.meituan_level || null,
    nickname: row.nickname || null,
    review_status: row.review_status,
    match: row.match
  };
}

// 还没参与这个任务的可见账号，按报名匹配打分。红色冲突不推荐。
export async function recommendTalents(env, task, admin) {
  await ensureExecutionOrders(env);
  await ensureRecommendAccountFields(env);
  let scopeAdmin = admin;
  if (!admin.isSuper && Number(task.assignee_admin_id) === Number(admin.id) && Number(task.owner_admin_id) !== Number(admin.id)) {
    const owner = await env.DB.prepare('SELECT role FROM admins WHERE id = ?').bind(task.owner_admin_id).first();
    scopeAdmin = { id: task.owner_admin_id, isSuper: owner?.role === 'super_admin' };
  }
  const requirementIds = parseIds(task.requirement_ids);
  const oneAccount = requirementIds.includes('one_person_one_account');
  const binds = [task.id, task.id];
  let memberExclusion = '';
  if (oneAccount) {
    memberExclusion = ` AND NOT EXISTS (
        SELECT 1 FROM task_registrations r WHERE r.task_id = ? AND r.member_id = m.id)
      AND NOT EXISTS (
        SELECT 1 FROM execution_orders e WHERE e.task_id = ? AND e.member_id = m.id AND e.status <> 'cancelled')`;
    binds.push(task.id, task.id);
  }
  let scope = '';
  if (!scopeAdmin.isSuper) {
    scope = ` AND (m.created_by_admin_id = ? OR EXISTS (
        SELECT 1 FROM task_registrations r JOIN tasks ot ON ot.id = r.task_id
        WHERE r.member_id = m.id AND (ot.owner_admin_id = ? OR ot.assignee_admin_id = ?)))`;
    binds.push(scopeAdmin.id, scopeAdmin.id, scopeAdmin.id);
  }
  const { results } = await env.DB.prepare(`SELECT m.id AS member_id, m.member_code, m.wechat_id, m.wechat_nickname,
      pa.id AS platform_account_id, pa.phone, pa.uid, pa.vip_level, pa.meituan_level, pa.nickname, pa.review_status
    FROM members m
    JOIN platform_accounts pa ON pa.member_id = m.id AND pa.platform = 'dianping'
    WHERE m.status = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM registration_accounts ra
        JOIN task_registrations r ON r.id = ra.registration_id
        WHERE r.task_id = ? AND ra.platform_account_id = pa.id)
      AND NOT EXISTS (
        SELECT 1 FROM execution_orders e
        WHERE e.task_id = ? AND e.platform_account_id = pa.id AND e.status <> 'cancelled')
      ${memberExclusion}${scope}`).bind(...binds).all();
  const rows = results.map(row => ({
    ...row,
    task_id: task.id,
    requirement_ids: task.requirement_ids,
    shop_id: task.shop_id,
    shop_name: task.shop_name,
    shop_dianping_id: task.shop_dianping_id,
    shop_industry_id: task.shop_industry_id
  }));
  await attachMatches(env, rows, admin);
  const clean = rows.filter(row => !hasConflict(row));
  clean.sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0) || Number(a.member_id) - Number(b.member_id) || Number(a.platform_account_id) - Number(b.platform_account_id));
  const picked = [];
  if (oneAccount) {
    const seen = new Set();
    for (const row of clean) {
      if (seen.has(row.member_id)) continue;
      seen.add(row.member_id);
      picked.push(row);
    }
  } else {
    picked.push(...clean);
  }
  const notes = [];
  if (requirementIds.includes('shanghai_ip')) notes.push('限上海IP 无法根据现有资料判断');
  if (String(task.extra_requirements || '').trim()) notes.push('补充要求需要人工对照');
  return {
    task_code: task.task_code,
    title: task.title,
    status: task.status,
    scope: admin.isSuper ? 'all' : 'own',
    one_account: oneAccount,
    considered: rows.length,
    matched: picked.length,
    conflicts: rows.length - clean.length,
    notes,
    recommendations: picked.slice(0, RECOMMEND_LIMIT).map(recommendView)
  };
}

export async function handleRecommendationRoutes(request, env, path, admin) {
  if (!admin || request.method !== 'GET') return null;
  const match = path.match(/^\/api\/admin\/tasks\/([A-Za-z0-9]{6})\/recommendations$/);
  if (!match) return null;
  const task = await env.DB.prepare(`SELECT t.id, t.task_code, t.title, t.status, t.owner_admin_id, t.assignee_admin_id, t.requirement_ids, t.extra_requirements,
      t.shop_id, s.name AS shop_name, s.dianping_shop_id AS shop_dianping_id, s.industry_id AS shop_industry_id
    FROM tasks t LEFT JOIN shops s ON s.id = t.shop_id WHERE t.task_code = ?`).bind(match[1]).first();
  if (!task) return json({ error: 'task_not_found' }, 404);
  if (!canRunTask(admin, task)) return json({ error: 'admin_forbidden' }, 403);
  return json(await recommendTalents(env, task, admin));
}
