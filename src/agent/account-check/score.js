// 账号检查的预筛、统计和风险评分（纯函数），规则见 dianping-account-safety/references/schema-and-scoring.md。
// 模型只提供每条评价的行业、所在城市和是否疑似套话；结论全部由这里的规则得出。

export const SCHEMA_VERSION = 'dianping-account-safety.v1';
export const DECISIONS = { pass: '可派单', review: '人工复核', reject: '不建议派单' };
export const WINDOW_DAYS = 30;

const dayMs = 86400_000;
const toDay = value => Date.parse(`${value}T00:00:00Z`);
export const addDays = (date, days) => new Date(toDay(date) + days * dayMs).toISOString().slice(0, 10);
export const windowStart = asOf => addDays(asOf, -WINDOW_DAYS);
function minusOneMonth(date) {
  const d = new Date(`${date}T00:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

// 主页三项硬门槛：IP 属地上海、注册满 1 个月、有 VIP 标。任一明确失败即不建议；任一未知即人工复核
export function prescreen(profile, asOf) {
  const checks = {
    ip_location: profile.ip_location == null ? 'unknown' : (/上海/.test(profile.ip_location) ? 'pass' : 'fail'),
    registered: profile.registered_at == null ? 'unknown' : (profile.registered_at < minusOneMonth(asOf) ? 'pass' : 'fail'),
    vip: profile.vip_visible == null ? 'unknown' : (profile.vip_visible ? 'pass' : 'fail')
  };
  const values = Object.values(checks);
  const result = values.includes('fail') ? 'fail' : values.includes('unknown') ? 'unknown' : 'pass';
  const ageDays = profile.registered_at ? Math.round((toDay(asOf) - toDay(profile.registered_at)) / dayMs) : null;
  return { result, checks, account_age_days: ageDays, account_age_years: ageDays == null ? null : Math.round(ageDays / 365.2425 * 10000) / 10000 };
}

const quantile = (sorted, q) => {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo));
};
const normalizeText = text => String(text || '').replace(/[\s\p{P}\p{S}]/gu, '').replace(/…$/, '').toLowerCase();
// 去掉分店后缀，作为品牌名：「李老哈·东北菜(叁宸里店)」→「李老哈·东北菜」
export const brandOf = name => String(name || '').replace(/[（(][^（()）]*[)）]\s*$/, '').trim() || null;

export function computeStatistics(reviews, asOf) {
  const start = windowStart(asOf);
  const items = reviews.filter(r => r.published_at && r.published_at >= start && r.published_at <= asOf);
  const perDay = new Map();
  for (const r of items) perDay.set(r.published_at, (perDay.get(r.published_at) || 0) + 1);
  let maxRolling7 = 0;
  for (let offset = 0; offset <= WINDOW_DAYS; offset++) {
    const from = addDays(start, offset), to = addDays(from, 6);
    maxRolling7 = Math.max(maxRolling7, items.filter(r => r.published_at >= from && r.published_at <= to).length);
  }
  // 只有带分钟的时间才能算相邻间隔
  const timed = items.filter(r => r.published_time).map(r => Date.parse(`${r.published_at}T${r.published_time}:00Z`)).sort((a, b) => a - b);
  const gaps = timed.slice(1).map((t, i) => Math.round((t - timed[i]) / 60_000)).sort((a, b) => a - b);

  const stores = new Map(), brands = new Map();
  for (const r of items) {
    const store = r.store_name || null;
    if (store) stores.set(store, (stores.get(store) || 0) + 1);
    const brand = brandOf(store);
    if (brand) brands.set(brand, (brands.get(brand) || 0) + 1);
  }
  const occurrences = map => [...map.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
  const duplicateStores = [...stores.values()].filter(n => n >= 2).length;

  const texts = items.map(r => normalizeText(r.text)).filter(t => t.length >= 6);
  const textCounts = new Map();
  for (const t of texts) textCounts.set(t, (textCounts.get(t) || 0) + 1);
  const duplicateTexts = [...textCounts.values()].filter(n => n >= 2).reduce((s, n) => s + n, 0);
  const lengths = items.map(r => String(r.text || '').length).filter(n => n > 0);
  const ratings = items.filter(r => r.rating != null);

  return {
    window: { start, end: asOf },
    items,
    review_count: items.length,
    max_per_day: Math.max(0, ...perDay.values()),
    max_rolling_7d: maxRolling7,
    adjacent_gap_minutes: { min: gaps[0] ?? null, p25: quantile(gaps, 0.25), median: quantile(gaps, 0.5), p75: quantile(gaps, 0.75), samples: gaps.length },
    store_occurrences: occurrences(stores),
    brand_occurrences: occurrences(brands),
    unique_store_count: stores.size,
    duplicate_store_count: duplicateStores,
    duplicate_text_rate: texts.length ? Math.round(duplicateTexts / texts.length * 1000) / 1000 : 0,
    text_length: lengths.length ? { mean: Math.round(lengths.reduce((s, n) => s + n, 0) / lengths.length), min: Math.min(...lengths), max: Math.max(...lengths) } : { mean: null, min: null, max: null },
    positive_rate: ratings.length ? Math.round(ratings.filter(r => r.rating >= 4).length / ratings.length * 1000) / 1000 : null
  };
}

// labels: Map(review_id → { industry, frequency_class, city, template_or_ai_suspect })
export function computeLabelStats(items, labels, ipLocation) {
  const byIndustry = new Map();
  let template = 0, labeled = 0, matched = 0, cross = 0, unknownCity = 0;
  const high = new Set(), low = new Set();
  for (const r of items) {
    const label = labels?.get(r.review_id);
    if (!label) continue;
    labeled++;
    const industry = label.industry || 'unknown';
    const entry = byIndustry.get(industry) || { industry, count: 0, frequency_class: label.frequency_class || 'unknown' };
    entry.count++;
    byIndustry.set(industry, entry);
    if (label.frequency_class === 'high_frequency_daily') high.add(r.review_id);
    if (label.frequency_class === 'low_frequency_decision') low.add(r.review_id);
    if (label.template_or_ai_suspect) template++;
    const city = label.city && label.city !== 'unknown' ? label.city : null;
    if (!city || !ipLocation) unknownCity++;
    else if (ipLocation.includes(city) || city.includes(ipLocation)) matched++;
    else cross++;
  }
  const industries = [...byIndustry.values()].map(x => ({ ...x, share: labeled ? Math.round(x.count / labeled * 1000) / 1000 : 0 })).sort((a, b) => b.count - a.count);
  return {
    labeled_count: labeled,
    industry_statistics: industries,
    high_frequency_daily_count: high.size,
    low_frequency_decision_count: low.size,
    template_ai_candidates: template,
    template_ai_rate: labeled ? Math.round(template / labeled * 1000) / 1000 : null,
    geo: { ip_location: ipLocation || null, matched_count: matched, cross_city_count: cross, unknown_count: unknownCity }
  };
}

function signal(rule_id, points, observed_value, threshold, evidence = [], caveat = '') {
  return { rule_id, points, observed_value, threshold, evidence_review_ids: evidence, confidence: 'medium', caveat };
}

export function riskSignals(stats, labelStats) {
  const signals = [];
  const ids = list => list.map(r => r.review_id).slice(0, 10);
  if (stats.review_count >= 30) signals.push(signal('volume_30d', 15, stats.review_count, 30, ids(stats.items)));
  if (stats.max_per_day >= 8) signals.push(signal('max_per_day', 10, stats.max_per_day, 8));
  if (stats.max_rolling_7d >= 20) signals.push(signal('max_rolling_7d', 10, stats.max_rolling_7d, 20));
  const top = stats.store_occurrences[0];
  if (top && top.count >= 2) {
    const evidence = ids(stats.items.filter(r => r.store_name === top.name));
    signals.push(signal('same_store_2', 8, top.count, 2, evidence, '重复评价是风险信号，但不能单独判定刷评'));
    if (top.count >= 3) signals.push(signal('same_store_3', 7, top.count, 3, evidence));
  }
  if (stats.unique_store_count && stats.duplicate_store_count / stats.unique_store_count >= 0.3) {
    signals.push(signal('duplicate_store_share', 10, Math.round(stats.duplicate_store_count / stats.unique_store_count * 1000) / 1000, 0.3));
  }
  const topBrand = stats.brand_occurrences[0];
  if (topBrand && topBrand.count >= 5) signals.push(signal('same_brand_5', 5, topBrand.count, 5));
  const gap = stats.adjacent_gap_minutes;
  if (gap.min != null && gap.min <= 3) signals.push(signal('min_gap_3m', 10, gap.min, 3));
  if (gap.p25 != null && gap.samples >= 9 && gap.p25 <= 10) signals.push(signal('p25_gap_10m', 8, gap.p25, 10));
  if (stats.duplicate_text_rate >= 0.3) signals.push(signal('duplicate_text', 10, stats.duplicate_text_rate, 0.3));
  if (labelStats?.template_ai_rate != null && labelStats.template_ai_rate >= 0.3) {
    signals.push(signal('template_ai', 8, labelStats.template_ai_rate, 0.3, [], '模型判断的疑似套话，只作提示'));
  }
  const geo = labelStats?.geo;
  const visibleGeo = geo ? geo.matched_count + geo.cross_city_count : 0;
  if (geo?.ip_location && visibleGeo && geo.cross_city_count / visibleGeo >= 0.5) {
    signals.push(signal('cross_city', 5, Math.round(geo.cross_city_count / visibleGeo * 1000) / 1000, 0.5));
  }
  return signals;
}

const fmtCount = list => list.map(x => `${x.industry === 'unknown' ? '未识别' : x.industry}${x.count}`).join('、') || '无';
const tick = value => value === 'pass' ? '✅' : value === 'fail' ? '❌' : '⚠️';

// 生成最终报告。gate 未通过时 reviews/labels 为空；labels 为 null 表示模型判断没有完成
export function buildReport({ uid, asOf, profile, gate, reviews = [], labels = null, limitations = [], pagesIncomplete = false, sources = {} }) {
  const lim = [...limitations];
  if (profile.ip_location_source === 'profile_city') lim.push('主页未显示 IP 属地，按主页所在城市判断');
  let stats = null, labelStats = null, signals = [], riskPoints = 0, decision, confidence, reasonCodes = [];
  if (gate.result === 'fail') {
    decision = DECISIONS.reject; confidence = 'high';
    reasonCodes = Object.entries(gate.checks).filter(([, v]) => v === 'fail').map(([k]) => `prescreen_${k}_fail`);
    lim.push('主页预筛不通过，未采集评价页');
  } else if (gate.result === 'unknown') {
    decision = DECISIONS.review; confidence = 'low';
    reasonCodes = Object.entries(gate.checks).filter(([, v]) => v === 'unknown').map(([k]) => `prescreen_${k}_unknown`);
    lim.push('主页预筛字段缺失，未采集评价页');
  } else {
    stats = computeStatistics(reviews, asOf);
    labelStats = labels ? computeLabelStats(stats.items, labels, profile.ip_location) : null;
    signals = riskSignals(stats, labelStats);
    riskPoints = Math.min(100, signals.reduce((sum, s) => sum + s.points, 0));
    decision = riskPoints >= 50 ? DECISIONS.reject : riskPoints >= 25 ? DECISIONS.review : DECISIONS.pass;
    confidence = 'medium';
    reasonCodes = signals.map(s => s.rule_id);
    const capped = [];
    if (stats.review_count < 5) capped.push('sample_insufficient');
    if (pagesIncomplete) { capped.push('reviews_incomplete'); lim.push('评价页未完整覆盖 30 天'); }
    if (!labels && stats.review_count) { capped.push('labels_missing'); lim.push('行业和套话判断未完成'); }
    if (capped.length) {
      confidence = 'low';
      reasonCodes.push(...capped);
      if (decision === DECISIONS.pass) decision = DECISIONS.review;
    }
    if (stats.items.some(r => r.truncated)) lim.push('评价列表只显示正文摘要，重复正文按摘要判断');
    lim.push('未做图片识别（网图、水印、图文不符）');
  }

  const report = {
    schema_version: SCHEMA_VERSION,
    request: { input_type: 'uid', input_value: String(uid), uid: String(uid), requested_at: asOf },
    source: {
      profile_url: `https://www.dianping.com/member/${uid}`,
      reviews_url: `https://www.dianping.com/member/${uid}/reviews`,
      access: gate.result === 'pass' && pagesIncomplete ? 'partial' : 'public',
      extraction_method: 'dom_snapshot',
      profile_preview_count: 0,
      reviews_page_observed_count: reviews.length,
      pages_fetched: sources.pages_fetched ?? null
    },
    account: {
      uid: String(uid),
      display_name: profile.display_name ?? null,
      account_level: {
        level: profile.level ?? null, level_text: null, vip_visible: profile.vip_visible ?? null,
        registered_at: profile.registered_at ?? null, account_age_days: gate.account_age_days, account_age_years: gate.account_age_years,
        is_new_or_blank: gate.account_age_days == null ? null : gate.account_age_days < 30
      },
      ip_location: profile.ip_location ?? null,
      ip_location_source: profile.ip_location_source ?? null,
      social: profile.social || { following: null, followers: null, likes_received: null },
      history: { review_count_total: null, checkin_count: null, dining_count: null, footprints_count: null }
    },
    prescreen: gate,
    reviews_30d: stats ? {
      window: stats.window,
      count: stats.review_count,
      items: stats.items.map(r => ({ ...r, normalized_text: normalizeText(r.text), label: labels?.get(r.review_id) || null })),
      statistics: {
        max_per_day: stats.max_per_day, max_rolling_7d: stats.max_rolling_7d, adjacent_gap_minutes: stats.adjacent_gap_minutes,
        unique_store_count: stats.unique_store_count, duplicate_store_count: stats.duplicate_store_count,
        store_occurrences: stats.store_occurrences.slice(0, 10), brand_occurrences: stats.brand_occurrences.slice(0, 10),
        duplicate_text_rate: stats.duplicate_text_rate, text_length: stats.text_length, positive_rate: stats.positive_rate
      }
    } : { window: { start: windowStart(asOf), end: asOf }, count: 0, items: [], statistics: null },
    industry_statistics: labelStats?.industry_statistics || [],
    geo_statistics: labelStats?.geo || { ip_location: profile.ip_location ?? null, matched_count: 0, cross_city_count: 0, cross_region_count: 0, unknown_count: 0 },
    risk_assessment: {
      risk_points: riskPoints, confidence, signals, decision, reason_codes: reasonCodes,
      task_eligibility: { vip_task: gate.checks.vip, no_level_limit_task: gate.result === 'pass' ? 'pass' : 'unknown', ip_match: gate.checks.ip_location }
    },
    limitations: lim
  };
  report.summary = summaryText(report, gate);
  return report;
}

// 写入 platform_accounts.check_report 的文本摘要，格式与人工检查记录保持一致
export function summaryText(report, gate) {
  const a = report.account, r = report.reviews_30d, risk = report.risk_assessment;
  const lines = [
    `审核日期：${report.request.requested_at}（Agent 自动检查）`,
    `UID：${a.uid}　账号：${a.display_name || '未知'}`,
    `IP属地：${a.ip_location || '未知'} ${tick(gate.checks.ip_location)}　VIP：${a.account_level.vip_visible == null ? '未知' : a.account_level.vip_visible ? '有' : '无'} ${tick(gate.checks.vip)}　注册时间：${a.account_level.registered_at || '未知'} ${tick(gate.checks.registered)}`,
    `账号数据：粉丝 ${a.social.followers ?? '未知'}｜关注 ${a.social.following ?? '未知'}｜获赞 ${a.social.likes_received ?? '未知'}`
  ];
  if (gate.result === 'pass') {
    lines.push(`30天评价：${r.count}条；行业：${fmtCount(report.industry_statistics)}`);
    lines.push(`单日最高：${r.statistics?.max_per_day ?? 0}条；7天最高：${r.statistics?.max_rolling_7d ?? 0}条；跨城：${report.geo_statistics.cross_city_count}条`);
  }
  lines.push(`派单建议：${risk.decision}（风险分 ${risk.risk_points}，置信度 ${({ high: '高', medium: '中', low: '低' })[risk.confidence] || risk.confidence}）`);
  if (risk.signals.length) lines.push(`风险信号：${risk.signals.map(s => `${s.rule_id}(+${s.points})`).join('、')}`);
  if (report.limitations.length) lines.push(`数据限制：${report.limitations.join('；')}`);
  return lines.join('\n');
}
