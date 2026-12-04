import os
from playwright.sync_api import sync_playwright
import time

BASE = os.environ.get("DZDP_BASE_URL", "http://localhost:8787")
ADMIN_USERNAME = os.environ.get("DZDP_ADMIN_USERNAME", "admin")
ADMIN_PASSWORD = os.environ.get("DZDP_ADMIN_PASSWORD")
if not ADMIN_PASSWORD:
    raise SystemExit("请设置 DZDP_ADMIN_PASSWORD 后再运行 E2E 测试")
SLOW = "localhost" not in BASE and "127.0.0.1" not in BASE

def pause(page, ms):
    page.wait_for_timeout(2000 if SLOW and ms < 2000 else ms)

def launch_browser(playwright):
    kwargs = {"headless": True}
    chrome = os.environ.get("DZDP_CHROME_PATH")
    mac_chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    if chrome:
        kwargs["executable_path"] = chrome
    elif os.path.exists(mac_chrome):
        kwargs["executable_path"] = mac_chrome
    return playwright.chromium.launch(**kwargs)

with sync_playwright() as p:
    browser = launch_browser(p)
    context = browser.new_context()
    context.set_default_timeout(45000 if SLOW else 30000)
    context.clear_cookies()
    admin = context.new_page()
    admin.goto(f"{BASE}/admin?e2e={int(time.time())}")
    admin.locator('input[name="username"]').wait_for()
    print("ADMIN BODY:", admin.locator("body").inner_text()[:300])
    assert "管理员登录" in admin.locator("body").inner_text()
    admin.locator('input[name="username"]').fill(ADMIN_USERNAME)
    admin.locator('input[name="password"]').fill(ADMIN_PASSWORD)
    admin.get_by_role("button", name="登录后台").click()
    pause(admin, 500)
    admin.goto(f"{BASE}/admin?fresh={int(time.time())}")
    pause(admin, 500)
    print("AFTER LOGIN:", admin.locator("body").inner_text()[:300])
    assert "任务清单" in admin.locator("body").inner_text()

    admin.get_by_role("button", name="创建任务").click()
    admin.locator('input[name="title"]').fill("E2E 测试任务")
    admin.locator('input[name="task_type"][value="online"]').check()
    admin.locator('textarea[name="free_text"]').fill("E2E 测试任务\n仅用于自动化验证")
    admin.locator('input[name="internal_quote"]').fill("测试报价")
    # 就地新建门店并关联到任务
    shop_name = f"E2E 门店 {int(time.time())}"
    admin.locator("[data-inline-shop-toggle]").click()
    admin.locator('[data-ns="name"]').fill(shop_name)
    admin.locator("[data-inline-shop-save]").click()
    admin.wait_for_function(f"document.querySelector('#createForm [name=shop_id] option:checked')?.textContent.includes('{shop_name}')")
    admin.locator('input[name="settle_amount"]').fill("30")
    admin.get_by_role("button", name="创建并生成任务码").click()
    admin.wait_for_url("**/admin/tasks/*", timeout=20000)
    task_code = admin.url.rstrip("/").split("/")[-1]
    print("CREATED", task_code)
    assert len(task_code) == 6
    # 报价只在后台展示，达人端正文不含报价
    admin.wait_for_selector("#detail .task-preview")
    assert "测试报价" in admin.locator("#detail").inner_text()
    assert "测试报价" not in admin.locator("#detail .task-preview").inner_text()
    assert shop_name in admin.locator(".task-shop-line").inner_text()

    member = context.new_page()
    print("OPEN MEMBER")
    member.goto(f"{BASE}/task/{task_code}")
    pause(member, 800)
    assert "E2E 测试任务" in member.locator("body").inner_text()
    assert "测试报价" not in member.locator("body").inner_text()
    wechat_id = f"wx_e2e_{int(time.time())}"
    member.locator('input[name="wechatId"]').fill(wechat_id)
    suffix = str(int(time.time()) % 10**8)
    member.locator('input[name="platformPhone"]').fill("138" + suffix)
    member.locator('input[name="platformUid"]').fill("200" + suffix)
    member.locator('input[name="vip"]').fill("8")
    assert member.locator('input[type="file"]').count() == 0
    member.get_by_role("button", name="提交报名资料").click()
    pause(member, 700)
    print("MEMBER AFTER REGISTER:", member.locator("body").inner_text()[:500])
    assert "专属编号" in member.locator("body").inner_text()
    member.get_by_role("button", name="我已记好，继续报名").click()
    member.wait_for_function("document.body.innerText.includes('正在筛选') && document.body.innerText.includes('待筛选')")
    print("MEMBER SIGNUP OK")

    admin.goto(f"{BASE}/admin/tasks")
    pause(admin, 800)
    print("ADMIN RELOADED")
    print("TASK ROW COUNT:", admin.locator(f'#taskRows tr[data-code="{task_code}"]').count())
    admin.locator(f'#taskRows tr[data-code="{task_code}"]').click()
    admin.wait_for_function(f"document.body.innerText.includes('{wechat_id}')", timeout=10000)

    # 报名匹配：新登记的账号待审核，匹配列有推荐分和标签
    admin.wait_for_selector("#taskRegs .match-tags")
    assert "账号待审核" in admin.locator("#taskRegs .match-tags").first.inner_text()

    # 选中报名账号生成执行单，并在报名总表、执行单页看到结果
    admin.wait_for_selector("#taskRegs .reg-pick")
    admin.locator("#taskRegs .reg-pick").first.check()
    admin.locator("[data-generate]").click()
    admin.wait_for_selector("#taskRegs .s-pending")
    assert admin.locator("#taskRegs .reg-pick").count() == 0
    admin.goto(f"{BASE}/admin/registrations")
    admin.wait_for_selector("#regTableWrap tbody tr")
    assert task_code in admin.locator("#regTableWrap").inner_html()
    admin.goto(f"{BASE}/admin/executions?task={task_code}")
    admin.locator('[data-exec-view="list"]').click()
    admin.wait_for_selector("#execRows tr[data-id]")
    assert admin.locator("#execRows tr[data-id]").count() == 1
    assert "待派单" in admin.locator("#execRows").inner_text()
    print("EXECUTION ORDER OK")

    # 一键完成当前步骤，toast 里可撤销
    admin.locator('#execRows [data-act="quick"]').first.click()
    admin.wait_for_selector("#toast.show .toast-action")
    admin.wait_for_function("document.querySelector('#execRows .progress-cell').innerText.includes('待前置')")
    admin.click("#toast .toast-action")
    admin.wait_for_function("document.querySelector('#execRows .progress-cell').innerText.includes('待派单')")
    # 推进弹层：一次推进到发评，跨过的步骤一并完成
    admin.locator('#execRows details.exec-more summary').first.click()
    admin.locator('#execRows [data-act="advance"]').first.click()
    admin.wait_for_selector("#sheet .step-chips")
    admin.click('#sheet .step-chips .chip:has-text("完成发评")')
    admin.click('#sheet [data-name="done_on"] .chip:has-text("昨天")')
    admin.click("#sheet [data-sheet-ok]")
    admin.wait_for_selector("#sheet", state="detached")
    admin.wait_for_function("document.querySelector('#execRows .progress-cell').innerText.includes('待验收')")
    # 看板视图按当前步骤分列
    admin.click('[data-exec-view="board"]')
    admin.wait_for_selector('#execBoard [data-col="accept"] .exec-card')
    admin.click('[data-exec-view="list"]')
    # 完成验收后结算（改金额 + 结算备注）
    admin.locator('#execRows [data-act="quick"]').first.click()
    admin.wait_for_selector('#execRows [data-act="settle"]')
    admin.locator('#execRows [data-act="settle"]').first.click()
    admin.fill("#sheet [data-amount]", "88")
    admin.fill("#sheet [data-note]", "E2E 结算备注")
    admin.click("#sheet [data-sheet-ok]")
    admin.wait_for_selector("#sheet", state="detached")
    admin.wait_for_function("document.querySelector('#execRows .progress-cell').innerText.includes('已结算')")
    assert "¥88" in admin.locator("#execRows .progress-cell").first.inner_text()
    print("EXECUTION STEPS OK")

    # 账号审核：新登记的账号待审核，超管在达人详情通过；超管修改账号后，执行单自动展示新手机号
    admin.on("dialog", lambda dialog: dialog.accept())
    admin.locator('#execRows a[data-member]').first.click()
    admin.wait_for_selector("#accountList .account")
    assert "待审核" in admin.locator("#accountList").inner_text()
    admin.locator("[data-review]").first.click()
    admin.wait_for_selector("#accountList .s-review-approved")
    admin.locator("[data-edit-account]").first.click()
    new_phone = "139" + suffix
    admin.locator('.acct-form [name="phone"]').fill(new_phone)
    admin.locator('.acct-form button[type="submit"]').click()
    admin.wait_for_function(f"document.querySelector('#accountList')?.innerText.includes('{new_phone}')")
    admin.goto(f"{BASE}/admin/executions?task={task_code}")
    admin.locator('[data-exec-view="list"]').click()
    admin.wait_for_selector("#execRows tr[data-id]")
    assert new_phone in admin.locator("#execRows").inner_text()
    print("ACCOUNT REVIEW AND EDIT OK")
    print(f"E2E PASS task_code={task_code}")
    browser.close()
