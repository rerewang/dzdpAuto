// 点评页面片段：按真实页面结构手写，昵称、门店和正文都是虚构的
export const PROFILE_HTML = `<!doctype html><html><head><title>小明的主页</title>
<script type="text/javascript">
    window._DP_HeaderData = { "pageType":"channel", "cityId":"1", "userId":"999", "userName":"访客" }
</script></head><body>
<div class="header-box"><div class="home-header"><div class="header-nav"><div class="pic-txt head-user">
<div class="pic"><a href="/member/12345678" title=""><img src="https://p1.meituan.net/a.jpg" alt=""></a></div>
<div class="txt"><div class="tit"><h2 class="name">测试达人</h2>
<div class="vip"><a href="/vdper/index" title="VIP ClUB 会员"><i class="icon-vip"></i></a></div>
</div>
<div class="user-info col-exp"><span title="" class="user-rank-rst urr-rank40"></span>
<span class="user-groun"><i class="woman"></i>上海</span><span id="J_usertag"></span></div>
<div class="nav"><ul>
<li class="cur"><a href="/member/12345678" class="col-link">首页</a></li>
<li><a href="/member/12345678/reviews" class="col-link">评价</a></li>
<li><a href="/member/12345678/wishlists" class="col-link">收藏</a></li>
</ul></div></div></div></div></div></div>
<div class="container-box home-container"><div class="container"><div class="aside">
<div class="modebox person-info"><div class="con"><div class="user_atten"><ul>
<li><a href="/member/12345678/follows"><span class="col-link">关注</span><strong>184</strong></a></li>
<li><a href="/member/12345678/fans"><span class="col-link">粉丝</span><strong>217</strong></a></li>
<li><span class="col-link">获赞</span><strong>27</strong></li>
</ul></div>
<div class="user-time"><p><span class="col-exp">注册时间：</span>2016-05-14</p><p><span class="col-exp">IP属地：</span>上海</p></div>
<div class="user-about"><em class="col-exp">简介：</em>你好</div>
</div></div></div></div></div></body></html>`;

export const PROFILE_NO_VIP_HTML = PROFILE_HTML.replace(/<div class="vip">[\s\S]*?<\/div>/, '');

const card = ({ id, shop, shopId, text, date, star = 50, likes = 0, photos = 0 }) => `<li>
<div class="txt J_rptlist">
<div class="tit"><h6><a href="/shop/${shopId}" class="J_rpttitle" title="">${shop}</a></h6>
<span title="非常好" class="J-star sml-rank-stars sml-str${star}"></span><em class="col-exp"></em></div>
<div class="txt-c">${text} <a href="http://www.dianping.com/review/${id}" title="全文">[全文]</a></div>
${photos ? `<div class="comm-photo"><ul>${'<li><img src="https://qcloud.dpfile.com/x.jpg"></li>'.repeat(photos)}</ul></div>` : ''}
<div class="info"><span class="col-exp">${date}</span>
<span class="col-right"><a href="javascript:;" class="J_flower aheart" data-count="${likes}" data-id="${id}" data-flower="good"><span class="heart-name">赞</span></a>
<em class="line">|</em><a href="http://www.dianping.com/review/${id}#fn">回应</a></span></div>
</div></li>`;

export function reviewsHtml(cards, { hasNext = false, page = 1 } = {}) {
  return `<!doctype html><html><head><title>评价</title></head><body>
<div class="nav"><ul><li><a href="/member/12345678/reviews">评价</a></li></ul></div>
<div class="modebox mode-hd dot-comm"><div class="hd"><h3>评价</h3></div><div class="con"><div class="pic-txt"><ul>
${cards.map(card).join('\n')}
</ul></div>
${hasNext ? `<div class="pages"><a href="/member/12345678/reviews?pg=${page + 1}" class="page-next">下一页</a></div>` : ''}
</div></div></body></html>`;
}

export const LOGIN_HTML = `<!DOCTYPE html><html><head><title>大众点评网</title><link rel="stylesheet" href="//s3plus.sankuai.com/static-prod01/com.sankuai.dpaccountweb.maccount-files/9f378bb/css/pclogin/index.css"></head><body><div id="login"></div><script>location.href='https://account.dianping.com/pclogin'</script></body></html>`;
