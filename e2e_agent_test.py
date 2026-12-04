"""Agent 账号检查的接口级 E2E：模拟采集插件交回页面、Codex 领取并提交判断，验证结论写回账号。

需要先启动 Worker（本地 D1 已执行迁移），凭据从环境变量读取：
DZDP_ADMIN_USERNAME=admin DZDP_ADMIN_PASSWORD='本地管理员密码' python3 e2e_agent_test.py
页面内容都是虚构的，不访问大众点评。
"""
import json
import os
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

BASE = os.environ.get("DZDP_BASE_URL", "http://localhost:8787")
ADMIN_USERNAME = os.environ.get("DZDP_ADMIN_USERNAME", "admin")
ADMIN_PASSWORD = os.environ.get("DZDP_ADMIN_PASSWORD")
if not ADMIN_PASSWORD:
    raise SystemExit("请设置 DZDP_ADMIN_PASSWORD 后再运行 E2E 测试")


def call(method, path, token=None, payload=None, raw=None, expect=None, cookie=None):
    data = raw.encode() if raw is not None else (json.dumps(payload).encode() if payload is not None else None)
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header("Content-Type", "text/html; charset=utf-8" if raw is not None else "application/json")
    # Cloudflare 会拦截 urllib 默认的 User-Agent
    req.add_header("User-Agent", "dzdp-e2e-agent/1.0")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    if cookie:
        req.add_header("Cookie", f"admin_token={cookie}")
    try:
        with urllib.request.urlopen(req) as res:
            status, body = res.status, res.read()
    except urllib.error.HTTPError as err:
        status, body = err.code, err.read()
    try:
        parsed = json.loads(body or b"null")
    except json.JSONDecodeError:
        raise AssertionError(f"{method} {path} 返回的不是 JSON（{status}）：{body[:200]!r}")
    if expect is not None:
        assert status == expect, f"{method} {path} 期望 {expect}，实际 {status}：{parsed}"
    return parsed


BJ = timezone(timedelta(hours=8))
today = datetime.now(BJ).date()


def profile_html(uid, vip=True):
    vip_html = '<div class="vip"><a href="/vdper/index"><i class="icon-vip"></i></a></div>' if vip else ""
    return f"""<html><head><title>主页</title></head><body>
<div class="pic"><a href="/member/{uid}"><img src="a.jpg"></a></div>
<div class="tit"><h2 class="name">测试达人</h2>{vip_html}</div>
<div class="user-info col-exp"><span class="user-rank-rst urr-rank40"></span><span class="user-groun"><i class="woman"></i>上海</span></div>
<div class="nav"><ul><li><a href="/member/{uid}">首页</a></li><li><a href="/member/{uid}/reviews">评价</a></li></ul></div>
<div class="user_atten"><ul><li><span>关注</span><strong>10</strong></li><li><span>粉丝</span><strong>20</strong></li><li><span>获赞</span><strong>30</strong></li></ul></div>
<div class="user-time"><p><span class="col-exp">注册时间：</span>2018-03-01</p></div>
</body></html>"""


SHOPS = ["阿姨面馆", "街角咖啡", "老李理发", "小王烘焙", "洗衣房", "火锅店", "茶饮铺"]


def reviews_html(uid, days):
    cards = []
    for i, d in enumerate(days):
        date = (today - timedelta(days=d)).strftime("%y-%m-%d")
        rid = f"9{uid[-4:]}{i:03d}"
        cards.append(f"""<li><div class="txt J_rptlist">
<div class="tit"><h6><a href="/shop/{1000 + i}" class="J_rpttitle">{SHOPS[i % len(SHOPS)]}</a></h6><span class="sml-rank-stars sml-str50"></span></div>
<div class="txt-c">第 {i} 次来，味道和服务都不错，下次还来。 <a href="http://www.dianping.com/review/{rid}">[全文]</a></div>
<div class="info"><span class="col-exp">{date}</span><a class="J_flower" data-count="1" data-id="{rid}"></a></div></div></li>""")
    return f"""<html><body><div class="nav"><ul><li><a href="/member/{uid}/reviews">评价</a></li></ul></div>
<div class="modebox"><div class="con"><div class="pic-txt"><ul>{''.join(cards)}</ul></div></div></div></body></html>"""


login = call("POST", "/api/admin/login", payload={"username": ADMIN_USERNAME, "password": ADMIN_PASSWORD}, expect=200)
admin = login["token"]
assert login["role"] == "super_admin", "agent E2E 需要超级管理员账号"

# 上限放宽，自动检查保持手动，避免受本地已有数据影响
call("PUT", "/api/admin/agent/limits", admin, {"auto_mode": "manual", "daily_runs": 500, "daily_pages": 2000, "hourly_pages": 500, "daily_llm_jobs": 500}, expect=200)
runner = call("POST", "/api/admin/agent/runners", admin, {"name": f"E2E 插件 {int(time.time())}"}, expect=201)["runner"]
runner_token = runner["secret"]
assert runner_token.startswith("dzdpr_")
call("POST", "/api/agent/browser-jobs/claim", None, {}, expect=401)
call("POST", "/api/agent/browser-jobs/claim", admin, {}, expect=401)

# 把队列里残留的页面任务先清空（标成 blocked 再取消对应运行），保证下面领到的是本次的任务
for _ in range(50):
    leftover = call("POST", "/api/agent/browser-jobs/claim?v=e2e", runner_token, {}, expect=200)["job"]
    if not leftover:
        break
    call("POST", f"/api/agent/browser-jobs/{leftover['id']}/blocked", runner_token, {"reason": "e2e_cleanup"}, expect=200)

baseline = call("GET", "/api/admin/agent/usage", admin, expect=200)["today"]
suffix = str(int(time.time()) % 10**8)
uid = "77" + suffix
reg = call("POST", "/api/members/register", payload={
    "contact": f"wx_agent_{suffix}",
    "platform_accounts": [{"phone": "137" + suffix, "uid": uid, "vip_level": "6"}]
}, expect=200)
member_id, account_id = reg["member_id"], reg["platform_accounts"][0]["id"]
check_path = f"/api/admin/members/{member_id}/accounts/{account_id}/checks"

# 1. 发起检查；重复发起返回同一条运行
run = call("POST", check_path, admin, {}, expect=201)["run"]
assert run["status"] == "waiting_browser" and run["step"] == "profile"
again = call("POST", check_path, admin, {}, expect=200)
assert again["existing"] and again["run"]["id"] == run["id"]

# 2. 插件抓主页
job = call("POST", "/api/agent/browser-jobs/claim?v=e2e", runner_token, {}, expect=200)["job"]
assert job and job["purpose"] == "profile" and job["url"].endswith(f"/member/{uid}")
res = call("POST", f"/api/agent/browser-jobs/{job['id']}/html?v=e2e&final_url={job['url']}", runner_token, raw=profile_html(uid), expect=200)
assert res["run_status"] == "waiting_browser", res
call("POST", f"/api/agent/browser-jobs/{job['id']}/html", runner_token, raw="x", expect=409)

# 3. 插件抓评价页（6 条近 30 天评价 + 1 条更早的，不翻页）
job = call("POST", "/api/agent/browser-jobs/claim", runner_token, {}, expect=200)["job"]
assert job["purpose"] == "reviews-1", job
res = call("POST", f"/api/agent/browser-jobs/{job['id']}/html", runner_token, raw=reviews_html(uid, [1, 3, 6, 9, 14, 20, 45]), expect=200)
assert res["run_status"] == "waiting_llm", res

# 4. Codex（这里用接口令牌走 MCP）领取并提交判断
api_token = call("POST", "/api/admin/api-tokens", None, {"name": f"E2E MCP {suffix}"}, expect=201, cookie=admin)["token"]
api_secret = api_token["secret"]
assert api_secret.startswith("dzdp_")


def mcp(name, args):
    out = call("POST", "/mcp", api_secret, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}}, expect=200)
    assert "result" in out, out
    content = out["result"]["content"][0]["text"]
    return out["result"].get("isError"), json.loads(content)


tools = call("POST", "/mcp", api_secret, {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, expect=200)["result"]["tools"]
names = {t["name"] for t in tools}
for name in ["dzdp_check_account", "dzdp_list_agent_runs", "dzdp_get_agent_run", "dzdp_get_agent_usage", "dzdp_claim_llm_job", "dzdp_submit_llm_job", "dzdp_list_agent_conversations", "dzdp_get_agent_conversation", "dzdp_update_agent_conversation", "dzdp_delete_agent_conversation", "dzdp_get_agent_model", "dzdp_update_agent_model"]:
    assert name in names, name

claimed = None
for _ in range(50):
    _, out = mcp("dzdp_claim_llm_job", {})
    if not out["job"]:
        break
    if out["job"]["run_id"] == run["id"]:
        claimed = out["job"]
        break
    # 本地库里别的检查留下的判断任务：按规则交一份 unknown，避免挡住本次任务
    mcp("dzdp_submit_llm_job", {"id": out["job"]["id"], "result": {"items": [
        {"review_id": i["review_id"], "industry": "unknown", "frequency_class": "unknown", "city": "unknown", "template_or_ai_suspect": False}
        for i in out["job"]["input"]["items"]]}})
assert claimed, "没有领到本次检查的判断任务"
items = claimed["input"]["items"]
assert len(items) == 6, len(items)
assert "rules" in claimed and "output_schema" in claimed

is_error, bad = mcp("dzdp_submit_llm_job", {"id": claimed["id"], "result": {"items": items[:2]}})
assert is_error and bad.get("error") == "invalid_llm_result", bad
industry = claimed["input"]["industries"][0]
is_error, done = mcp("dzdp_submit_llm_job", {"id": claimed["id"], "result": {"items": [
    {"review_id": i["review_id"], "industry": industry, "frequency_class": "high_frequency_daily", "city": "上海", "template_or_ai_suspect": False, "reason": "日常消费"}
    for i in items]}})
assert not is_error and done["decision"] == "可派单", done

# 5. 结论写回账号、运行记录完整
detail = call("GET", f"/api/admin/agent/runs/{run['id']}", admin, expect=200)
assert detail["run"]["status"] == "done" and len(detail["browser_jobs"]) == 2 and detail["check"]["decision"] == "可派单"
member = call("GET", f"/api/admin/members/{member_id}", admin, expect=200)
acct = next(a for a in member["accounts"] if a["id"] == account_id)
assert acct["latest_check"]["decision"] == "可派单" and acct["latest_check"]["review_count_30d"] == 6
assert acct["agent_run"] is None and acct["checked_at"] and "可派单" in acct["check_report"]
assert acct["review_status"] == "pending", "Agent 只给建议，不改审核状态"
print("AGENT CHECK FLOW OK", run["id"])

# 6. 主页预筛不通过（没有 VIP）直接出结论，不排判断任务
run2 = call("POST", check_path, admin, {}, expect=201)["run"]
job = call("POST", "/api/agent/browser-jobs/claim", runner_token, {}, expect=200)["job"]
res = call("POST", f"/api/agent/browser-jobs/{job['id']}/html", runner_token, raw=profile_html(uid, vip=False), expect=200)
assert res["run_status"] == "done", res
assert call("GET", f"/api/admin/agent/runs/{run2['id']}", admin)["run"]["decision"] == "不建议派单"
print("PRESCREEN REJECT OK")

# 7. 登录页 / 验证码：运行变成需处理，重试后重新排队，可取消
run3 = call("POST", check_path, admin, {}, expect=201)["run"]
job = call("POST", "/api/agent/browser-jobs/claim", runner_token, {}, expect=200)["job"]
res = call("POST", f"/api/agent/browser-jobs/{job['id']}/html?final_url=https://account.dianping.com/pclogin", runner_token, raw="<html><title>登录</title></html>", expect=200)
assert res["blocked"] == "login_required", res
assert call("GET", f"/api/admin/agent/runs/{run3['id']}", admin)["run"]["status"] == "blocked"
attention = call("GET", "/api/admin/agent/runs?status=attention", admin, expect=200)
assert any(r["id"] == run3["id"] for r in attention["runs"])
assert call("POST", f"/api/admin/agent/runs/{run3['id']}/retry", admin, {}, expect=200)["run"]["status"] == "waiting_browser"
assert call("POST", f"/api/admin/agent/runs/{run3['id']}/cancel", admin, {}, expect=200)["run"]["status"] == "cancelled"
print("BLOCKED RETRY CANCEL OK")

# 8. 超出每日检查上限：手动发起返回 429
usage = call("GET", "/api/admin/agent/usage", admin, expect=200)
# 3 次检查；抓页 4 次（主页、评价页、主页、被拦截的主页）。被拦截后重试排的新任务被取消，没有领取，不计数
assert usage["today"]["runs"] - baseline["runs"] == 3, (baseline, usage["today"])
assert usage["today"]["pages"] - baseline["pages"] == 4, (baseline, usage["today"])
assert usage["today"]["llm_jobs"] - baseline["llm_jobs"] >= 1, (baseline, usage["today"])
call("PUT", "/api/admin/agent/limits", admin, {"daily_runs": 1}, expect=200)
over = call("POST", check_path, admin, {}, expect=429)
assert over["error"] == "agent_quota_exceeded"
call("PUT", "/api/admin/agent/limits", admin, {"daily_runs": 30}, expect=200)
call("PUT", "/api/admin/agent/limits", admin, {"daily_runs": -1}, expect=400)
print("QUOTA OK")

call("DELETE", f"/api/admin/agent/runners/{runner['id']}", admin, expect=200)
call("DELETE", f"/api/admin/api-tokens/{api_token['id']}", None, expect=200, cookie=admin)
call("POST", "/api/agent/browser-jobs/claim", runner_token, {}, expect=401)

# 9. 删除账号时检查记录和运行记录一并删除（报告里有评价原文）
call("DELETE", f"/api/admin/members/{member_id}/accounts/{account_id}", admin, {"confirm": uid}, expect=200)
call("GET", f"/api/admin/agent/runs/{run['id']}", admin, expect=404)
assert not [r for r in call("GET", "/api/admin/agent/runs", admin)["runs"] if r["platform_account_id"] == account_id]
print("DELETE CLEANUP OK")

# 10. 模型接口：未配置时对话框拒绝；非法地址拒绝；保存后不回显密钥；不可达地址返回失败，随后清空
bare = call("POST", "/api/admin/agent/chat", admin, {"content": "你好"}, expect=409)
assert bare["error"] == "model_not_configured"
assert call("GET", "/api/admin/agent/conversations", admin)["conversations"] == []
bad = call("PUT", "/api/admin/agent/model", admin, {"base_url": "http://example.com/v1", "model": "demo"}, expect=400)
assert bad["error"] == "invalid_model_config"
saved = call("PUT", "/api/admin/agent/model", admin, {"base_url": "https://example.invalid/v1", "model": "demo", "api_key": "sk-test-key"}, expect=200)
assert saved["model"]["configured"] is True
assert "sk-test-key" not in json.dumps(saved)
assert saved["model"]["key_hint"].endswith("t-key") or saved["model"]["key_hint"].endswith("-key")
failed = call("POST", "/api/admin/agent/chat", admin, {"content": "你好"}, expect=502)
assert failed["error"] == "model_request_failed"
assert call("GET", "/api/admin/agent/conversations", admin)["conversations"] == []
assert call("POST", "/api/admin/agent/chat", admin, {"content": ""}, expect=400)["error"] == "invalid_chat"
cleared = call("PUT", "/api/admin/agent/model", admin, {"base_url": "", "model": "", "clear_key": True}, expect=200)
assert cleared["model"]["configured"] is False
print("MODEL CHAT OK")
print("AGENT E2E PASS")
