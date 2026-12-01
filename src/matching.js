// 报名匹配：基于系统内数据给每个报名账号打冲突/提醒/加分标签，并给出推荐分（只提示，不拦截）
import { idList } from './common.js';

const ACTIVE_LOAD_THRESHOLD = 3;
// 只去掉空白、括号和常见分隔符，用于「疑似同一家店」的名称比对
const normalizeShopName = name => String(name || '').toLowerCase().replace(/[\s()（）·\-—_]/g, '');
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

// rows 需要带 task_id、platform_account_id、vip_level、review_status、requirement_ids、shop_id、shop_dianping_id、shop_name
export async function attachMatches(env, rows, admin) {
  const accountIds = rows.filter(row => row.platform_account_id).map(row => row.platform_account_id);
  if (!accountIds.length) return rows;
  // 跨运营全局比对：其他运营的任务只用于打标签，不向当前运营返回任务内容
  const { results: history } = await env.DB.prepare(`SELECT e.platform_account_id, e.task_id, e.status,
    t.task_code, t.owner_admin_id, t.shop_id, s.dianping_shop_id, s.name AS shop_name
    FROM execution_orders e JOIN tasks t ON t.id = e.task_id LEFT JOIN shops s ON s.id = t.shop_id
    WHERE e.platform_account_id IN (SELECT value FROM json_each(?))`).bind(idList(accountIds)).all();
  const byAccount = new Map();
  for (const h of history) {
    if (!byAccount.has(h.platform_account_id)) byAccount.set(h.platform_account_id, []);
    byAccount.get(h.platform_account_id).push(h);
  }
  for (const row of rows) {
    row.match = row.platform_account_id ? scoreRow(row, byAccount.get(row.platform_account_id) || [], admin) : null;
  }
  return rows;
}

function scoreRow(row, history, admin) {
  const tags = [];
  let score = 60;
  const others = history.filter(h => h.task_id !== row.task_id);
  const who = h => admin.isSuper || Number(h.owner_admin_id) === Number(admin.id) ? `任务 ${h.task_code}` : '其他运营';

  if (row.shop_id) {
    const live = others.filter(h => h.status !== 'cancelled');
    const sameShop = h => Number(h.shop_id) === Number(row.shop_id) || (row.shop_dianping_id && h.dianping_shop_id && h.dianping_shop_id === row.shop_dianping_id);
    const definite = live.find(sameShop);
    const name = normalizeShopName(row.shop_name);
    const suspected = !definite && name ? live.find(h => h.shop_name && normalizeShopName(h.shop_name) === name) : null;
    if (definite) {
      tags.push({ level: 'conflict', code: 'shop_reviewed', text: `${definite.status === 'completed' ? '评过本店' : '本店进行中'}（${who(definite)}）` });
      score -= 50;
    } else if (suspected) {
      tags.push({ level: 'warn', code: 'shop_suspected', text: `疑似评过本店（${who(suspected)}）` });
      score -= 20;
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

  const active = others.filter(h => h.status === 'pending').length;
  if (active >= ACTIVE_LOAD_THRESHOLD) {
    tags.push({ level: 'warn', code: 'busy', text: `进行中 ${active} 单` });
    score -= Math.min(20, 5 * (active - ACTIVE_LOAD_THRESHOLD + 1));
  }
  const completed = others.filter(h => h.status === 'completed').length;
  const cancelled = others.filter(h => h.status === 'cancelled').length;
  if (completed) { tags.push({ level: 'good', code: 'completed', text: `完成 ${completed} 单` }); score += Math.min(20, completed * 4); }
  if (cancelled >= 2 && cancelled * 2 >= completed + cancelled) { tags.push({ level: 'warn', code: 'cancelled', text: `取消 ${cancelled} 单` }); score -= 10; }

  return { score: Math.max(0, Math.min(100, score)), tags };
}
