import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProfile, parseReviews, parseReviewDate, detectBlocked, pageFacts, describePageFailure } from '../../src/agent/account-check/parse.js';
import { PROFILE_HTML, PROFILE_NO_VIP_HTML, LOGIN_HTML, reviewsHtml } from './fixtures.mjs';

// 2026-12-05 10:00 北京时间
const CAPTURED = Date.parse('2026-12-05T02:00:00Z');

test('解析主页基础资料', () => {
  const p = parseProfile(PROFILE_HTML, '12345678');
  assert.equal(p.ok, true);
  assert.equal(p.display_name, '测试达人');
  assert.equal(p.vip_visible, true);
  assert.equal(p.city, '上海');
  assert.equal(p.ip_location, '上海');
  assert.equal(p.registered_at, '2016-05-14');
  assert.equal(p.level, 40);
  assert.deepEqual(p.social, { following: 184, followers: 217, likes_received: 27 });
});

test('没有 VIP 图标时明确为 false', () => {
  assert.equal(parseProfile(PROFILE_NO_VIP_HTML, '12345678').vip_visible, false);
});

test('页面没有 IP 属地时按主页城市判断', () => {
  const p = parseProfile(PROFILE_HTML.replace(/<p><span class="col-exp">IP属地：<\/span>上海<\/p>/, ''), '12345678');
  assert.equal(p.ip_location, '上海');
  assert.equal(p.ip_location_source, 'profile_city');
  assert.equal(parseProfile(PROFILE_HTML, '12345678').ip_location_source, 'ip');
});

test('UID 不一致、登录页都不算解析成功', () => {
  assert.deepEqual(parseProfile(PROFILE_HTML, '1').error, 'uid_mismatch');
  assert.equal(parseProfile(LOGIN_HTML, '12345678').error, 'login_required');
  assert.equal(detectBlocked('<html></html>', 'https://account.dianping.com/pclogin?redir=x'), 'login_required');
  assert.equal(detectBlocked('<html><title>安全验证</title></html>'), 'verification_required');
});

test('相对时间换算成北京时间日期', () => {
  assert.deepEqual(parseReviewDate('2小时前', CAPTURED), { date: '2026-12-05', time: '08:00' });
  assert.deepEqual(parseReviewDate('昨天 21:30', CAPTURED), { date: '2026-12-04', time: '21:30' });
  assert.deepEqual(parseReviewDate('11-20', CAPTURED), { date: '2026-11-20', time: null });
  assert.deepEqual(parseReviewDate('12-20', CAPTURED), { date: '2025-12-20', time: null });
  assert.deepEqual(parseReviewDate('发表于25-11-03 12:01', CAPTURED), { date: '2025-11-03', time: '12:01' });
  assert.deepEqual(parseReviewDate('2026-11-28', CAPTURED), { date: '2026-11-28', time: null });
  assert.equal(parseReviewDate('很久以前', CAPTURED), null);
});

test('解析评价卡片和分页', () => {
  const html = reviewsHtml([
    { id: '3579016363', shop: '李老哈·东北菜 (叁宸里店)', shopId: 'H3dC6DRLDQfQ0jfR', text: '菜很地道，分量足...', date: '2小时前', likes: 3, photos: 2 },
    { id: '3578602967', shop: '某某造型', shopId: 'Ha1', text: '妆面自然', date: '11-27', star: 40 },
    { id: '3578602967', shop: '重复卡片', shopId: 'Ha1', text: '重复', date: '11-27' }
  ], { hasNext: true });
  const r = parseReviews(html, { uid: '12345678', page: 1, capturedAtMs: CAPTURED });
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 2);
  assert.equal(r.has_next, true);
  const [a, b] = r.items;
  assert.equal(a.review_id, '3579016363');
  assert.equal(a.store_name, '李老哈·东北菜 (叁宸里店)');
  assert.equal(a.rating, 5);
  assert.equal(a.truncated, true);
  assert.equal(a.text, '菜很地道，分量足…');
  assert.equal(a.published_at, '2026-12-05');
  assert.equal(a.likes, 3);
  assert.equal(a.image_count, 2);
  assert.equal(a.url, 'https://www.dianping.com/review/3579016363');
  assert.equal(b.rating, 4);
  assert.equal(b.published_at, '2026-11-27');
  assert.equal(b.image_count, null);
});

test('没有评价但页面认得出来时返回空列表', () => {
  const r = parseReviews(reviewsHtml([]), { uid: '12345678', capturedAtMs: CAPTURED });
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 0);
  assert.equal(r.has_next, false);
});

test('认不出的页面返回 reviews_not_recognized', () => {
  assert.equal(parseReviews('<html><body>随便什么</body></html>', { uid: '1' }).error, 'reviews_not_recognized');
});

test('UID 不一致时说明登记 UID、页面 UID 和最终地址', () => {
  const facts = pageFacts(PROFILE_HTML, 'https://www.dianping.com/member/12345678?token=secret');
  const detail = describePageFailure({
    error: 'uid_mismatch',
    expectedUid: '830952814',
    requestedUrl: 'https://www.dianping.com/member/830952814',
    facts
  });
  assert.match(detail, /登记 UID 830952814/);
  assert.match(detail, /页面上的用户是 12345678/);
  assert.match(detail, /标题「小明的主页」/);
  assert.match(detail, /请求打开 https:\/\/www\.dianping\.com\/member\/830952814，最终停在 https:\/\/www\.dianping\.com\/member\/12345678。/);
  assert.doesNotMatch(detail, /token=secret/);
  assert.doesNotMatch(detail, /<html/);
  assert.equal(parseProfile(PROFILE_HTML, '1').page_uid, '12345678');
});

test('认不出主页时列出缺少的标记，不保留后文', () => {
  const filler = '请在 App 中查看'.repeat(8);
  const html = `<html><head><title>打开大众点评 App</title></head><body><p>${filler}</p><div>SECRET_MARKER_DO_NOT_LEAK</div></body></html>`;
  const facts = pageFacts(html, 'https://evil.example/phish?x=1');
  const detail = describePageFailure({
    error: 'profile_not_recognized',
    expectedUid: '95000009004',
    requestedUrl: 'https://www.dianping.com/member/95000009004',
    facts
  });
  assert.match(detail, /主页里没有用户链接、关注区、注册时间、头像区/);
  assert.match(detail, /标题「打开大众点评 App」/);
  assert.match(detail, /页面文字开头：请在 App 中查看/);
  assert.match(detail, /离开了点评域名（evil\.example）/);
  assert.doesNotMatch(detail, /SECRET_MARKER_DO_NOT_LEAK/);
  assert.doesNotMatch(detail, /x=1/);
  assert.ok(detail.length <= 500);
});

test('认不出评价页时说明缺了哪些标记', () => {
  const facts = pageFacts('<html><head><title>空白</title></head><body></body></html>', 'about:blank');
  const detail = describePageFailure({
    error: 'reviews_not_recognized',
    expectedUid: '1',
    requestedUrl: 'https://www.dianping.com/member/1/reviews',
    facts
  });
  assert.match(detail, /评价页里没有用户链接、评价卡片、暂无评价提示/);
  assert.match(detail, /不是网页地址（about）/);
  assert.match(detail, /交回的页面是空的|交回的页面约/);
});
