---
name: dianping-account-safety
description: 评估大众点评用户账号是否适合派单。默认通过 dzdpAuto 后台的账号检查 Agent（MCP 工具 dzdp_check_account / dzdp_claim_llm_job / dzdp_submit_llm_job）完成：采集插件抓页、后台解析评分，Codex 只负责评价判断任务；后台不可用时才降级为自己打开浏览器。输入大众点评用户主页 URL（包括 w.dianping.com/cube/evoke/dianping.html?url=...）或 UID，基于浏览器中公开可见的主页与近 30 天评价，采集基础资料、保留原始 JSON、计算账号/行业/同店同品牌/时间频次/内容图文/地域一致性指标，并给出可派单、人工复核或不建议派单结论。适用于大众点评刷评风险初筛、达人或评价员派单前审核；不得绕过登录、验证码、风控或访问控制。
---

# 大众点评账户安全性评估

## 默认流程：交给 dzdpAuto 账号检查 Agent

dzdpAuto 后台已经内置账号检查：采集插件在登录了点评的 Chrome 里抓主页和评价页，后台解析 HTML、做主页预筛、按 [schema-and-scoring.md](references/schema-and-scoring.md) 计算风险分并写回账号。需要模型判断的部分（每条评价的行业、高低频、门店城市、是否套话/AI）会变成一个「判断任务」，由 Codex 领取、判断、提交。Codex 不需要自己打开浏览器，也不需要接模型 API。

可用的 MCP 工具（dzdpAuto MCP，需要超级管理员的接口令牌才能领取判断任务）：

- `dzdp_check_account`：对某个达人的某个账号发起检查（member_id + account_id）。已有进行中的检查时返回同一条。
- `dzdp_list_agent_runs` / `dzdp_get_agent_run`：查看检查列表和单次检查的步骤、结论。
- `dzdp_claim_llm_job`：领取一个判断任务；没有任务时返回 `job: null` 和原因（`empty` 或已达每日上限）。
- `dzdp_submit_llm_job`：提交判断结果；格式不对会返回 `invalid_llm_result` 和具体原因，改正后重新提交。
- `dzdp_retry_agent_run` / `dzdp_cancel_agent_run` / `dzdp_get_agent_usage`：重试、取消、查看今天的用量和上限。

### 用户给了 UID 或主页链接，要求检查账号

1. 按下方「输入与边界」提取 UID，在 `dzdp_list_members` 的结果里按 UID 找到达人，再用 `dzdp_get_member` 拿到该账号的 account_id（工具参数 `id` 是达人 ID）；找不到时告诉用户该 UID 还没有登记，不要自己建达人。
2. 调用 `dzdp_check_account`。返回 `agent_quota_exceeded` 时如实告知今天的检查次数已用完，不要绕过。
3. 检查进入「等插件抓页」后由采集插件处理，Codex 不用等待；进入「等 Codex 判断」后，按下一节处理判断任务。
4. 用 `dzdp_get_agent_run` 读取结论，按下方「用户展示模板」展示。结论只是建议，不要改账号的审核状态。

### 处理判断任务（定时运行或用户说「处理检查队列」）

1. 调用 `dzdp_claim_llm_job`。`job` 为 null 时结束，告诉用户原因。
2. 严格按任务里的 `rules` 逐条判断 `input.items`：只依据门店名、地址和正文，不上网搜索，不打开点评页面。`industry` 只能从 `input.industries` 里选，或填「其他」「unknown」。
3. 按 `output_schema` 组装 `result`，每条评价都要有一项，`review_id` 原样返回。
4. 调用 `dzdp_submit_llm_job`（id = 任务 id，result = 上一步的对象）。返回 `invalid_llm_result` 时按 `detail` 修正后重新提交；返回 `llm_job_not_claimed` 说明任务已超时退回或被取消，放弃这一条。
5. 回到第 1 步，直到没有任务或达到上限。每轮最多处理 10 个任务，避免一次占用太多额度。
6. 结束时简短汇报：处理了几个任务、各自的结论（提交返回的 `decision`）。

不要把评价正文、达人昵称等写进汇报以外的地方；判断任务里的数据只用于本次判断。

## 降级：后台不可用时自己打开浏览器

只有 dzdpAuto MCP 不可用、或用户明确要求不用后台时，才按下面的原流程用浏览器检查，并在结果里注明「未通过后台 Agent」。

### 输入与边界

接受一个参数：用户主页 URL、reviews URL、分享跳转 URL 或 UID，例如 `831462735`。先从输入提取 UID：优先匹配 `userid[=:]%3F?([0-9]+)`、`/member/([0-9]+)` 或纯数字；对 `w.dianping.com/cube/evoke/dianping.html?...url=dianping%3A%2F%2Fuser%3Fuserid%3D...` 先 URL 解码再提取。提取成功后统一组装：主页 `https://www.dianping.com/member/{uid}`，评价页 `https://www.dianping.com/member/{uid}/reviews`。格式不符且提取不到 UID 时停止并要求用户提供合法 URL/UID；不要猜测 UID。

实际浏览器访问固定为两个源码地址，且按顺序访问：`view-source:https://www.dianping.com/member/{uid}` → 主页预筛通过后 → `view-source:https://www.dianping.com/member/{uid}/reviews`。`view-source:` 只是浏览器源码查看方式，页面内容仍须来自当前登录会话可见的 HTML；不要把源码地址里的 `view-source:` 当作 UID 输入的一部分。

不要猜测隐藏接口、破解签名、绕过登录/验证码/频控，也不要抓取非公开数据。若页面不可访问，返回“数据不足，无法判定”，说明缺口，不用推断填补。

只分析公开可见、与派单风控直接相关的信息。IP 属地、历史记录、粉丝/关注/获赞等可能缺失或被隐藏时，记录 `null`、`hidden` 或 `not_observed`，不要把缺失当作异常。

### 工作流

1. 用浏览器只打开规范化主页，等待加载；记录访问时间、最终 URL、页面是否需要登录以及可见字段。主页解析账号基础信息：IP 属地、VIP、注册时间、昵称、粉丝/关注/获赞、等级和历史概览。主页的最近 3 条评价只标记为 `profile_preview`，不能当作完整 30 天样本。
2. 主页预筛：检查 `IP属地 == 上海`、注册时间距任务日期超过 1 个月、VIP 标为有。三项全部明确通过，才继续打开评价源码页；任一明确失败，立即停止，不打开评价页，输出 `不建议派单 ❌`；任一字段缺失，停止并输出 `人工复核 ⚠️`，说明缺失字段。
3. 通过主页预筛后，打开评价源码页 `view-source:https://www.dianping.com/member/{uid}/reviews`，解析源码中的评价卡片并分页（如 `?pg=N`），直到覆盖 30 天或明确记录“reviews 页面截断/只加载到 N 条”。每条评价保留发布时间、门店名、品牌名、品类、城市/区域、评分、正文、图片 URL/缩略图描述、互动数、页面 URL，以及重复/相似内容证据。
4. 先保存 `raw_capture` 原始 JSON，再统计。推断字段放在 `derived`，附 `evidence` 与 `confidence`。
5. 按 [schema-and-scoring.md](references/schema-and-scoring.md) 计算指标和风险分。无法可靠识别的品类、品牌、地域或图片特征标为 `unknown`，从分母排除，并报告覆盖率。评价数量少不是负面信号：它影响置信度和可接任务范围，不直接增加风险分。
6. 综合评价风险后决定：主页三项通过且评价风险分 0–24 为 `可派单 ✅`；25–49 或评价页不完整为 `人工复核 ⚠️`；50 分以上为 `不建议派单 ❌`。评价风险可以否决派单，但不能把主页硬门槛失败账号改为通过。

### HTML 提取规范

优先读取页面 DOM/HTML，不依赖截图 OCR 或视觉猜测。若浏览器提供 DOM snapshot、页面 evaluate 或 locator，按以下顺序执行：

1. 第一个且唯一的主页访问地址固定为 `view-source:https://www.dianping.com/member/{uid}`。读取源码表格/HTML 行，确认目标 UID，并解析账号基础区和最近 3 条评价摘要；评价列表标记为 `profile_preview`，不得作为完整统计样本。
2. 从主页源码提取 `window._DP_HeaderData`、VIP 节点、`.user-groun`、`.user_atten`、`.user-time`、等级节点和历史概览节点。源码页打不开、跳登录页或目标 UID 不一致时，停止并返回数据不足。
3. 主页预筛通过后，第二个且唯一的评价访问地址固定为 `view-source:https://www.dianping.com/member/{uid}/reviews`。不要先打开渲染版评价页，也不要用前进/回退切换页面；这样避免可访问性树只返回 diff 节点而丢失评价卡片。
4. 在评价源码中解析评价卡片的门店链接、正文、发布日期、图片数量/链接、互动数和评价链接；使用源码中的下一页链接或 `?pg=N` 分页，直到发布日期早于窗口起点；优先用评价链接中的 `review_id` 去重，不猜测隐藏接口。
5. 正文保留原文，清洗后的文本另存 `normalized_text`；只取源码中可见评价卡片，排除广告、重复移动端节点和隐藏节点。
6. 源码提取成功时在 `source.extraction_method` 写 `view_source`。只有源码页面不可解析时，才可降级使用 DOM/可访问性树，并在限制中明确说明；视觉截图只能确认页面状态，不能猜字段。

### 确定性计算

日期年龄、评价窗口、单日数量、滚动 7 日数量、相邻间隔和占比必须通过 `scripts/calculate_metrics.py` 或等价脚本计算，禁止心算。年龄同时输出天数和年数；例如 `2025-11-24` 到 `2026-11-27` 是 368 天，约 1.0076 年。脚本输入使用任务日期，不使用机器本地日期。

### 必须覆盖的统计

- 行业：各品类条数/占比，区分餐饮等高频日常类与美妆、维修、家政、回收等中低频/高决策类，不同行业数。
- 同店/同品牌：门店重复次数、品牌重复次数、重复门店数；保留原名到归一名映射。
- 时间频次：总条数、单日最高、任意连续 7 日最高、相邻间隔最短值与 P25/P50/P75。
- 内容图文：满分/好评占比、字数均值和区间、模板/AI 套话候选、疑似网图/水印/多图冲突/图文不符候选数。只写“疑似”。
- 地域：账号 IP 属地与门店城市/区域匹配、跨城/跨区条数。缺失不算不匹配。
- 派单适配：注册年限、是否白号、VIP 标、评价总量、公开 IP、账号等级与具体任务要求分开判断；“安全性”和“是否满足某任务门槛”不得混成一个分数。

### 安全与隐私

不要输出身份证、手机号、精确住址、设备指纹、登录凭证或不可公开信息。不得因地域、语言、消费能力等敏感或代理变量直接给出歧视性结论；分数只反映评价行为与派单履约风险。

### 输出

保存和 API 交互使用 [schema-and-scoring.md](references/schema-and-scoring.md) 定义的固定 JSON 协议。给用户展示时使用下方固定文本模板，不直接展示完整 JSON；除非用户明确要求查看 JSON。

### 用户展示模板

严格按以下 Markdown 格式和顺序输出，字段缺失写“未知”：

UID：{uid}
账号：{昵称}
IP属地：{地域}  {✅/❌/⚠️}
VIP：{有/无/未知} {✅/❌/⚠️}
注册时间：{日期/未知} {✅/❌/⚠️}
账号数据：粉丝 {数量}｜关注 {数量}｜获赞 {数量}

30天评价数：{总数}
30天行业统计：
\t- {行业1}: {count}
单日最高评价数：{数量}
跨城: {数量}

派单建议：{可派单/人工复核/不建议派单} {✅/⚠️/❌}

评价页未完整采集时，末尾追加：`数据限制：{具体缺口}`。行业统计只使用 reviews 页数据，不用主页最近 3 条预览冒充完整 30 天数据。
