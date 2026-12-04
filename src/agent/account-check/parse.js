// 大众点评个人主页和评价页的 HTML 解析（纯函数）。
// 输入是采集插件交回的 document.documentElement.outerHTML；页面结构可能调整，
// 所以字段都用宽松的正则提取，取不到就返回 null，由评分阶段当作「未知」处理，不当作 0 或 false。

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ', raquo: '»', laquo: '«', hellip: '…', middot: '·' };
export function decodeEntities(value) {
  return String(value || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z#0-9]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m);
}
export function stripTags(html) {
  return decodeEntities(String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}
const oneLine = value => stripTags(value).replace(/\s+/g, ' ').trim();
const toInt = value => {
  const n = Number(String(value ?? '').replace(/[^\d]/g, ''));
  return value == null || value === '' || Number.isNaN(n) ? null : n;
};

// 匹配 class 属性里包含某个类名的开始标签，返回开始标签结束位置
function classIndex(html, className, from = 0) {
  const re = new RegExp(`<[a-z0-9]+[^>]*\\bclass\\s*=\\s*"(?:[^"]*\\s)?${className.replace(/[-]/g, '\\-')}(?:\\s[^"]*)?\\s*"[^>]*>`, 'gi');
  re.lastIndex = from;
  const m = re.exec(html);
  return m ? { start: m.index, end: m.index + m[0].length } : null;
}
// 取某个类名元素之后一段内容（不做完整的标签配对，长度足够覆盖目标字段即可）
function afterClass(html, className, length = 600, from = 0) {
  const hit = classIndex(html, className, from);
  return hit ? html.slice(hit.end, hit.end + length) : null;
}
function firstTagContent(html, tag) {
  const m = new RegExp(`^[\\s\\S]*?<\\/${tag}>`, 'i').exec(html || '');
  return m ? m[0].replace(new RegExp(`<\\/${tag}>$`, 'i'), '') : html;
}

// 登录页、验证页：账号登录失效或触发风控，采集插件需要人工处理
export function detectBlocked(html, url = '') {
  const head = String(html || '').slice(0, 20000);
  if (/account\.dianping\.com|pclogin|passport\.meituan|login\.dianping/i.test(url)) return 'login_required';
  if (/verify\.meituan|yoda\.meituan|\/verify\//i.test(url)) return 'verification_required';
  if (/<title>[^<]*(验证|安全中心|访问异常)[^<]*<\/title>/.test(head)) return 'verification_required';
  if (/pclogin|account\.dianping\.com\/(?:login|pclogin)/i.test(head) && !/user_atten|J_rptlist|J_rpttitle/.test(html)) return 'login_required';
  return null;
}

// 页面属于哪个用户：导航里的 /member/{uid}/reviews 链接最可靠
export function pageUid(html) {
  const m = /\/member\/(\d+)\/(?:reviews|wishlists|checkin|photos|follows|fans)/.exec(html || '');
  return m ? m[1] : null;
}

export function parseProfile(html, uid) {
  const blocked = detectBlocked(html);
  if (blocked) return { ok: false, error: blocked };
  const owner = pageUid(html);
  if (owner && uid && owner !== String(uid)) return { ok: false, error: 'uid_mismatch', page_uid: owner };
  if (!owner && !/user_atten|user-time|head-user/.test(html || '')) return { ok: false, error: 'profile_not_recognized' };

  const nameMatch = /<h2[^>]*\bclass\s*=\s*"[^"]*\bname\b[^"]*"[^>]*>([\s\S]*?)<\/h2>/i.exec(html);
  const displayName = nameMatch ? oneLine(nameMatch[1]) || null : null;

  // VIP 标在头像区的标题里：<div class="vip"><i class="icon-vip">；找到标题区但没有 VIP 图标，视为明确没有
  let vipVisible = null;
  if (nameMatch) {
    const headerEnd = html.indexOf('user-info', nameMatch.index);
    const header = html.slice(nameMatch.index, headerEnd > 0 ? headerEnd : nameMatch.index + 2000);
    vipVisible = /icon-vip|\bvip-icon\b|VIP\s*Cl[uU]B/.test(header);
  }

  const groun = afterClass(html, 'user-groun', 300);
  const city = groun ? oneLine(firstTagContent(groun, 'span')) || null : null;
  const genderMatch = groun ? /<i[^>]*class\s*=\s*"\s*(woman|man)\s*"/i.exec(groun) : null;

  const text = stripTags(html);
  const ipMatch = /IP\s*属地\s*[：:]\s*([\u4e00-\u9fa5A-Za-z]{1,20})/.exec(text) || /"ip(?:Location|Loc|City|Region)"\s*:\s*"([^"]{1,20})"/i.exec(html);
  const regMatch = /注册时间\s*[：:]\s*(\d{4}-\d{2}-\d{2})/.exec(text);

  const atten = afterClass(html, 'user_atten', 1500);
  const attenText = atten ? oneLine(atten) : text;
  const num = label => {
    const m = new RegExp(`${label}\\s*\\(?\\s*(\\d+)`).exec(attenText);
    return m ? Number(m[1]) : null;
  };

  const rankMatch = /urr-rank(\d{1,2})\b/.exec(html);
  // PC 主页通常不单独显示 IP 属地，只在头像旁显示城市；没有明确的 IP 属地时按城市判断，并记下来源
  const explicitIp = ipMatch ? ipMatch[1].trim() : null;
  return {
    ok: true,
    uid: owner || String(uid || ''),
    display_name: displayName,
    vip_visible: vipVisible,
    city,
    gender: genderMatch ? genderMatch[1] : null,
    ip_location: explicitIp || city,
    ip_location_source: explicitIp ? 'ip' : city ? 'profile_city' : null,
    registered_at: regMatch ? regMatch[1] : null,
    level: rankMatch ? Number(rankMatch[1]) : null,
    social: { following: num('关注'), followers: num('粉丝'), likes_received: num('获赞') }
  };
}

// 点评的时间写法：刚刚 / N分钟前 / N小时前 / 昨天 12:30 / 前天 / 11-20 / 25-11-20 / 2025-11-20 12:30
const pad = n => String(n).padStart(2, '0');
export function parseReviewDate(raw, capturedAtMs = Date.now()) {
  const s = String(raw || '').replace(/^(发表于|更新于|编辑于)\s*/, '').trim();
  const now = new Date(capturedAtMs + 8 * 3600_000);
  const fmt = (d, withTime) => ({ date: d.toISOString().slice(0, 10), time: withTime ? d.toISOString().slice(11, 16) : null });
  let m;
  if (/^刚刚/.test(s)) return fmt(now, true);
  if ((m = /^(\d+)\s*分钟前/.exec(s))) return fmt(new Date(now.getTime() - Number(m[1]) * 60_000), true);
  if ((m = /^(\d+)\s*小时前/.exec(s))) return fmt(new Date(now.getTime() - Number(m[1]) * 3600_000), true);
  if ((m = /^(昨天|前天)\s*(?:(\d{1,2}):(\d{2}))?/.exec(s))) {
    const d = new Date(now.getTime() - (m[1] === '昨天' ? 1 : 2) * 86400_000);
    if (m[2]) d.setUTCHours(Number(m[2]), Number(m[3]), 0, 0);
    return fmt(d, Boolean(m[2]));
  }
  if ((m = /^(\d{2,4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/.exec(s))) {
    const year = m[1].length === 2 ? 2000 + Number(m[1]) : Number(m[1]);
    return { date: `${year}-${pad(m[2])}-${pad(m[3])}`, time: m[4] ? `${pad(m[4])}:${m[5]}` : null };
  }
  if ((m = /^(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/.exec(s))) {
    let year = now.getUTCFullYear();
    const candidate = `${year}-${pad(m[1])}-${pad(m[2])}`;
    if (candidate > now.toISOString().slice(0, 10)) year -= 1;
    return { date: `${year}-${pad(m[1])}-${pad(m[2])}`, time: m[3] ? `${pad(m[3])}:${m[4]}` : null };
  }
  return null;
}
const DATE_TOKEN = /(?:发表于|更新于|编辑于)?\s*(刚刚|\d+\s*分钟前|\d+\s*小时前|(?:昨天|前天)(?:\s*\d{1,2}:\d{2})?|\d{2,4}-\d{1,2}-\d{1,2}(?:\s+\d{1,2}:\d{2})?|\d{1,2}-\d{1,2}(?:\s+\d{1,2}:\d{2})?)/;

// 评价卡片按「评价标题 / 评价 ID」切分：先找 J_rptlist 卡片，没有再按 rev_ 或 /review/ 链接兜底
function splitCards(html) {
  const starts = [];
  const push = re => { let m; while ((m = re.exec(html))) starts.push(m.index); };
  push(/<[a-z0-9]+[^>]*\bclass\s*=\s*"[^"]*\bJ_rptlist\b[^"]*"/gi);
  if (!starts.length) push(/<[a-z0-9]+[^>]*\bid\s*=\s*"rev_\d+"/gi);
  if (!starts.length) push(/<a[^>]*\bclass\s*=\s*"[^"]*\bJ_rpttitle\b[^"]*"/gi);
  return starts.map((start, i) => html.slice(start, starts[i + 1] ?? Math.min(html.length, start + 8000)));
}

export function parseReviewCard(card, capturedAtMs) {
  const idMatch = /\/review\/(\d+)/.exec(card) || /\bdata-id\s*=\s*"(\d+)"/.exec(card) || /\bid\s*=\s*"rev_(\d+)"/.exec(card);
  const shopMatch = /<a[^>]*href\s*=\s*"([^"]*\/shop\/([A-Za-z0-9]+)[^"]*)"[^>]*>([\s\S]*?)<\/a>/i.exec(card);
  const ratingMatch = /\b(?:sml-str|irr-star|star)(\d{2})\b/.exec(card);
  const textBlock = afterClass(card, 'txt-c', 4000) ?? afterClass(card, 'comm-entry', 4000) ?? afterClass(card, 'review-words', 4000);
  let body = textBlock ? firstTagContent(textBlock, 'div') : '';
  const truncated = /\[全文\]|全文<\/a>|\.\.\.\s*<a/.test(body);
  body = body.replace(/<a[^>]*>\s*\[?全文\]?\s*<\/a>/g, '');
  const text = stripTags(body).replace(/\s*\.\.\.\s*$/, '…').trim();

  const infoBlock = afterClass(card, 'info', 400);
  const dateSource = infoBlock ? oneLine(infoBlock) : oneLine(card);
  const dateToken = DATE_TOKEN.exec(dateSource);
  const when = dateToken ? parseReviewDate(dateToken[0], capturedAtMs) : null;

  const addressBlock = afterClass(card, 'addres', 300);
  const photoBlock = afterClass(card, 'comm-photo', 3000) ?? afterClass(card, 'pic-list', 3000) ?? afterClass(card, 'review-pictures', 3000);
  const likeMatch = /J_flower[^>]*\bdata-count\s*=\s*"(\d+)"/.exec(card) || /\bdata-count\s*=\s*"(\d+)"[^>]*J_flower/.exec(card);
  return {
    review_id: idMatch ? idMatch[1] : null,
    store_name: shopMatch ? oneLine(shopMatch[3]) || null : null,
    shop_id: shopMatch ? shopMatch[2] : null,
    address: addressBlock ? oneLine(firstTagContent(addressBlock, 'div')) || null : null,
    rating: ratingMatch ? Number(ratingMatch[1]) / 10 : null,
    text,
    truncated,
    published_at: when?.date || null,
    published_time: when?.time || null,
    image_count: photoBlock ? (firstTagContent(photoBlock, 'div').match(/<img\b/gi) || []).length : null,
    likes: likeMatch ? Number(likeMatch[1]) : null,
    url: idMatch ? `https://www.dianping.com/review/${idMatch[1]}` : null
  };
}

export function parseReviews(html, { uid, page = 1, capturedAtMs = Date.now() } = {}) {
  const blocked = detectBlocked(html);
  if (blocked) return { ok: false, error: blocked };
  const owner = pageUid(html);
  if (owner && uid && owner !== String(uid)) return { ok: false, error: 'uid_mismatch', page_uid: owner };
  const seen = new Set();
  const items = [];
  for (const card of splitCards(html)) {
    const item = parseReviewCard(card, capturedAtMs);
    if (!item.review_id || seen.has(item.review_id)) continue;
    seen.add(item.review_id);
    items.push(item);
  }
  const pages = [...String(html).matchAll(/reviews\?(?:[^"'\s>]*&(?:amp;)?)?pg=(\d+)/g)].map(m => Number(m[1]));
  const hasNext = pages.some(n => n === page + 1) || /class\s*=\s*"[^"]*\bpage-next\b/.test(html);
  // 页面结构没认出来：既没有评价卡片，也没有「暂无评价」之类的空状态提示
  const looksEmpty = /暂无|还没有(?:写过)?(?:点评|评价)|没有发表/.test(stripTags(html).slice(0, 20000));
  if (!items.length && !looksEmpty && !owner) return { ok: false, error: 'reviews_not_recognized' };
  return { ok: true, page, items, has_next: hasNext };
}
