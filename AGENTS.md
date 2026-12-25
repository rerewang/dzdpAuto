# Agent Guide

本文件是 `dzdpAuto` 项目的 AI 编程代理指南。后续修改应以当前代码、数据库结构和本文档为准；不要仅根据旧的 `README.md` 或历史对话推断行为。

## 1. 项目定位

这是一个面向微信群的任务报名台：管理员创建探店任务并发布链接，达人在微信内置浏览器中填写一次身份和大众点评账号，之后可以使用专属编号与找回码恢复身份，并选择一个或多个平台账号报名。

核心约束：

- 前台不依赖微信 OAuth，也不依赖公众号认证接口。
- `wechat_id` 是成员唯一业务标识。
- 成员使用数据库生成的数字自增编号；展示时统一补齐到至少 3 位，例如 `2` 展示为 `002`，校验时 `2` 与 `002` 等价。
- 任务对外使用 6 位字母数字 `task_code`，前端 URL 不暴露内部任务自增 ID。
- 报名记录关联任务、成员、可选群和本次选中的平台账号。
- 当前平台只支持大众点评，但数据模型保留 `platform` 字段以便扩展。

### 开发原则

新功能和改动都按下面的原则取舍。前两条互相冲突时优先保证它们；第三条始终要做：

1. **后台操作尽可能简单**。能就地完成的不另开页面，能自动带出的不让人填，能一步完成的不拆成多步。例如建任务时就地新建门店和套餐；选了门店自动带出套餐和模板；手填的名称（行业、老板、套餐）不存在就自动创建，存在就复用；常见的整理操作（合并重复门店）给出建议，点一下完成。
2. **AI 能通过 MCP 完成全部后台操作**。每个后台能力都有对应的管理接口和 `src/mcp.js` 里的工具，没有「只能在页面上点」的功能。接口接受人能看懂的输入（名称、任务码、点评门店 ID），不强迫调用方先查内部 ID；一次调用完成一件完整的事；读接口一次返回做决定需要的上下文；错误码稳定，必要时在返回里带上下一步需要的信息（例如 `409 shop_exists` 带上已有门店的 `shop_id`）。

3. **站外配置写进本文档，迁移时按清单重建。** 仓库里放不下的依赖（Cloudflare 资源、GitHub 仓库变量和密钥、域名、令牌权限）只要运行或发布用得到，就在第 10 节记下名称、用途和放在哪里。可以写资源名和变量名，不写密钥、密码、数据库 ID 等真实值。新增这类依赖时同时改本文档和对应的部署脚本；相关变量还没配时，这项功能降级，不要让整次部署失败。

## 2. 技术栈与目录

- Cloudflare Worker：`worker.js`（入口）+ `src/` 业务模块（`common.js` 基础工具、`shops.js` 门店、行业、疑似重复与合并、`merchants.js` 老板、`packages.js` 套餐、`assets.js` 截图、`briefs.js` 执行说明模板、`knowledge.js` 知识库、`matching.js` 报名匹配、`invite-rank.js` 邀约排序、`executions.js` 执行单与执行步骤、`copies.js` 发评文案、`reminders.js` 飞书提醒与 iCal、`intents.js` 微信意向、`agent/` 账号检查与对话框（`store.js` 表与用量、`model.js` 模型接口、`chat.js` 对话框、`conversations.js` 会话记录、`label-exec.js` 自动判断、`runs.js` 状态机与接口、`account-check/` 页面解析、评分和判断任务），由 Wrangler 打包；`wrangler.toml` 的 cron 每天北京时间 08:30 触发 `scheduled()`，不作为静态资源上传）
- Cloudflare D1：`schema.sql` 与 `migrations/`
- 静态资源：根目录 HTML 文件，由 Wrangler Assets 托管
- 前台报名页：`index.html`
- 管理员登录页：`admin-login.html`
- 管理后台：`admin-v2.html`
- 后台视觉覆盖：`admin-ui-polish.css`
- 本地 E2E：`e2e_test.py`
- 测试环境脚本：`scripts/d1-apply.mjs`、`scripts/seed-test.mjs`；PR 检查：`.github/workflows/test.yml`
- 账号检查单测：`tests/agent/*.test.mjs`；知识库单测：`tests/knowledge.test.mjs`（`node --test`）
- 采集插件：`extension/`（Chrome MV3，不部署到 Cloudflare）；Codex 定时处理判断任务：`scripts/codex-agent-worker.sh` 与 launchd 示例
- 产品和领域文档：`产品手册.md`、`docs/ddd-design.md`、`docs/api-contract.md`
- Cloudflare 配置：`wrangler.toml`

不要把 `dianping-account-safety/output-*.json` 原始数据加入 Git 或上传到公开仓库；这些文件可能包含个人账号、昵称、位置和评价信息。

## 3. 本地开发

安装依赖后启动本地 Worker：

```bash
npx wrangler dev --local --port 8787
```

主要地址：

- `http://localhost:8787/task/{task_code}`：达人报名页
- `http://localhost:8787/admin`：管理员入口；未登录必须显示登录页，登录后进入今天
- `/admin/home`：今天（今天的安排做完没有、今天结算了哪些、结算金额可点开修改、从微信记下的意向、自己的便签；待排人行上写出这张任务还没排上的意向；还没做完的可按阶段、店或达人看；可切到明天看排期，预先备注默认收起）
- `/admin/tasks`、`/admin/tasks/{task_code}`：任务清单和任务详情
- `/admin/registrations`：报名总表（所有任务的报名账号，可批量生成执行单）
- `/admin/executions`：执行单（`?task={task_code}` 过滤某个任务；列表/看板/日历视图，下方是飞书提醒与 iCal 订阅设置）；`/admin/executions/{id}` 是单张执行单详情
- `/admin/schedule`：名额（按天开放今天起 7 天，按周、按月开放这一期和下一期，按发评日占用，可补齐）
- `/ical/{token}.ics`：管理员私密日历订阅（公开地址，凭 token，无效返回 404）
- `/admin/members`、`/admin/members/{id}`：达人清单和达人详情
- `/admin/member-stats`：达人任务数（每一列是一家门店，列上标行业。选这次派的店后，按这家店上次完成从早到晚，没做过的在前，然后单数少；`?shop=` 记住门店。不另存表）
- `/admin/create`：创建任务
- `/admin/groups`：群管理
- `/admin/shops`：门店库（普通运营只看自己的门店）
- `/admin/knowledge`：知识库（手写文章、用量与上限；执行说明和发评文案在保存后可被检索）
- `/admin/operators`：运营管理（仅超级管理员可见）
- `/admin/task-options`：任务要求配置与行业配置（仅超级管理员可见）
- `/admin/agent`：Agent（默认对话框，左侧是当前管理员自己的历史对话；`?tab=runs` 检查任务，`?tab=usage` 用量与上限，`?tab=model` 模型接口，`?tab=runners` 采集插件令牌。修改模型和插件令牌仅超管）
- `/admin/tasks/{任务码}/edit`：编辑任务（与创建共用表单）
- `/admin/tasks/{任务码}/copies`：文案管理（发评文案、要点、图片张数；和编辑任务分开）

本地 D1 迁移示例：

```bash
npx wrangler d1 execute dzdp-auto --local --file=schema.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0002_task_code.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0003_task_quote.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0004_registration_accounts.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0005_normalize_member_codes.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0006_member_sessions.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0007_app_settings.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0008_execution_orders.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0009_admin_roles_and_ownership.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0010_task_templates.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0011_meituan_level.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0012_unique_account_phone_uid.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0013_account_review.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0014_registration_rejection.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0015_shops.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0016_execution_steps.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0017_admin_api_tokens.sql
# …0018–0028 同理按序执行
npx wrangler d1 execute dzdp-auto --local --file=migrations/0029_agent_runs.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0029_list_indexes.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0030_merchants.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0031_agent_conversations.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0031_packages_assets.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0032_brief_templates.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0033_drop_task_schedule_goals.sql
npx wrangler d1 execute dzdp-auto --local --file=migrations/0034_task_quota_cadence.sql
```

## 4. 领域模型

### Member

达人身份。关键字段：`id`、`member_code`、`recovery_code`、`wechat_id`、可选的 `contact_phone`（11 位联系手机号，不想填可以不填）、可选的 `activity_area`（活动区域，可以不填，最长 60 字）。`wechat_id` 有唯一索引；不要在前端用 localStorage 身份作为服务端唯一依据。

同一人关联（`member_identity_groups` / `member_identity_members`，`migrations/0037_member_identity.sql`，逻辑在 `src/identity.js`）把多个达人档案标成同一个人。一个达人最多在一个组里；关联两个已有组时合并；组里不足两人时解散。不合并账号，不改微信号和手机号唯一约束，也不复用 `invited_by_member_id`。匹配和达人清单的进行中/已完成会计入关联达人的其他任务执行单；同一任务上已有未取消执行单只给黄色提醒，不拦截手动指派。名额「只收一人一号」按组算一个人。普通运营只能关联自己能看到的达人，看不见的对方显示为「同一人 · 其他运营」，不返回微信号。

### PlatformAccount

达人可管理的外部平台账号。当前为大众点评账号，字段包括绑定手机号、UID、VIP 等级、选填的账号昵称（最长 60 字，错误码 `account_nickname_too_long`）、选填的美团昵称（最长 60 字，错误码 `meituan_nickname_too_long`，只改它不重新进入审核）、主页截图地址和状态。只改昵称不会重新进入审核。手机号和 UID 必填。手机号默认是 11 位数字；前台也可以只登记后 4 位（入口默认收起）。UID 是 1–20 位纯数字（位数不固定）。完整手机号和 UID 在同一平台内唯一（完整号码的唯一索引是 `platform_accounts(platform, phone) WHERE length(phone) = 11`，另有 UID 唯一索引，加上接口层查重，错误码 `invalid_phone`/`invalid_uid`/`phone_exists`/`uid_exists`）。后 4 位不查重，并写入 `phone_tail`。一个 Member 可以有多个 PlatformAccount。账号有审核状态 `review_status`（`pending`/`approved`）：达人在前台新增、修改后变为待审核（前台始终展示修改后的内容，`review_snapshot` 保存修改前内容供后台对比），超管通过后为已审核。

### Task

管理员发布的任务。对外显示 `title`、拼装后的正文（`renderTaskBody`，由 `task_type`、`requirement_ids`、`extra_requirements`、`visit_address`、`visit_time`、`free_text` 组装）和报名链接；`internal_quote` 只在后台显示（复制文案与后台页面可见，前台不返回）；`owner_admin_id` 标识归属运营。`assignee_admin_id` 是执行人，空表示归属人自己做；必须是归属人的协助，协助可以是启用中的普通运营或另一位超管。按店交接只是把这家店里归属人的任务一次性写成同一个执行人，之后新建的任务不自动跟上。执行人做这张任务的今天、报名、排人、推进和结算，不能改正文、归属、报价、门店和老板。内部报价对仅执行人省略。转交归属或停用协助时执行人清掉。`status` 为 `active` 或 `closed`，后台可关闭或重新开启；关闭后不能再报名，已有执行单保留。`task_type` 为空的旧任务按 `content` 原样展示。要求选项配置保存在 `app_settings`（key `task_requirement_options`），选项只能停用不能删除。内部数据库 ID 不得拼入前台 URL。任务还可关联门店 `shop_id`、套餐 `package_id`、默认是否买券 `voucher_default`、达人结算价 `settle_amount`（分，仅后台）。执行步骤是一篇正文 `brief_body`：可以从模板抄过来，之后模板再改不会自动覆盖，要点「用模板覆盖」才换上。正文用 `{{门店名}}`、`{{套餐名}}` 等文字变量，图片用 `{{门店主页}}`、`{{门头}}`、`{{套餐图}}`，展示时换成这家店已经上传的图。达人报名后整篇步骤仍留在任务页。发评文案是另一条消息。

### Shop

门店库（`shops`）：名称、点评门店 ID、行业、地址、`owner_admin_id`、状态。普通运营只看自己的门店；只能停用不能删除。行业是扁平标签，保存在 `app_settings`（key `industry_options`），每项有消费频次 `daily`（高频）或 `rare`（低频）。超管可改名、改频次、新增、停用，不能删除。门店表单可手填行业：与已有名称相同则复用，新名称保存为低频标签。报名匹配在任务勾选「限1个月内未评过同行业」时，只对低频标签提示近 30 天是否评过（餐饮等高频不标红），只提示不拦截。审号归类用同一套标签。门店可挂老板 `merchant_id`；同一归属运营下未合并的启用门店点评门店 ID 不重复（`409 shop_exists` 带已有 `shop_id`）；疑似重复的门店可合并，被合并门店停用并记录 `merged_into_id`，任务改挂到目标门店。

### Merchant

老板（`merchants`）：名称、联系方式、备注、`exclusive_shops`（旗下门店互斥）、`cooldown_days`（同一账号隔多少天可再评同一家店，空表示永不重复）、`owner_admin_id`、状态。按归属运营隔离，门店只能挂到同一归属运营的老板下；门店表单直接接受老板名称（同名复用，没有就新建）。只能停用不能删除。报名匹配据此判断：冷却期内评过本店为冲突，超过冷却期为提醒；开启互斥时评过同老板其他门店也为冲突。

### Group

可选的微信群记录，保存群名称、群主微信号、`owner_admin_id` 和状态。陌生群发任务时，`group_id` 可以为空。

### Admin（超级管理员与普通运营）

`admins.role` 区分 `super_admin`（超级管理员）与 `operator`（普通运营）：
- `super_admin` 可查看全部任务、报名、执行单、达人和群，可管理运营账号并指派/转交任务归属；
- `operator` 只能看到和操作 `owner_admin_id` 属于自己的任务、相关报名与执行单、报过自己任务的达人及自己的微信群。

### TaskRegistration

一次任务报名，关联 `task_id`、`member_id`、可选 `group_id`。同一任务、同一成员、同一群只能有一条报名记录。

### ExecutionOrder

执行单：管理员从报名里选中「任务 + 平台账号」生成，状态 `pending` / `completed` / `cancelled`，记录备注和完成时间。取消原因 `cancel_reason` 为 `flaked`（达人鸽了）或 `operator`（我们取消）；不传时新取消记为 `operator`，恢复待执行时清空。鸽了和我们取消一样放开名额、保留步骤，匹配里鸽了从第 1 单起黄标。同一任务同一账号只允许一张未取消的执行单；报名是否被批准（选中）由是否存在未取消的执行单推导；拒绝是例外，单独保存在 `registration_accounts.rejected_at`（已有未取消执行单的账号不能拒绝，批准会清除拒绝标记）。执行单只存 `platform_account_id`，不冗余账号信息，账号被修改后执行单自动展示最新内容；删除账号/达人会级联删除执行步骤、执行单与报名。

执行单按步骤推进（`execution_steps`，逻辑在 `src/executions.js`）：线上为派单 → 前置 → 核销（仅买券）→ 发评 → 验收 → 结算，线下把核销换成到店。全部由运营推进，没有达人接单；可一次跨多步（跨过的步骤 `merged_into` 目标步骤），撤销按同一次推进的批次撤回；验收不回退，结算单独一步：任务已有结算价时直接使用、不再询问，之后仍可改金额、结算日期和结算备注；是否买券取任务 `voucher_default`，单张可改。日期一律北京时间 `YYYY-MM-DD`，不做自动排期。

### AgentRun / AccountCheck

账号检查 Agent（`src/agent/`）：一次检查是一条 `agent_runs`，按 `waiting_browser`（采集插件抓页，`browser_jobs`）→ `waiting_llm`（Codex 判断，`llm_jobs`）→ `done` 推进，异常为 `blocked`/`failed`/`cancelled`/`paused_quota`。每次外部回调进来时同步推进一步，没有常驻流程；超时回收是惰性的（领取时、列表时和每日 cron）。结论写入 `account_checks` 和账号的 `check_report`/`checked_at`，**只是建议，不改 `review_status`**。页面解析和评分是确定性代码。评价语义判断默认由超管配置的模型接口执行（`app_settings` 的 `agent_model`，兼容 OpenAI Chat Completions，只存密钥不回显）；没配或调用失败时仍可由 Codex 通过 MCP 领取。后台对话框使用同一个接口，按当前管理员权限调用现有管理工具，不限于账号检查。对话按管理员分开存在 `agent_conversations` / `agent_messages`，只保留原文、回复和步骤摘要，刷新后还在。原始 HTML 不入库。用量上限保存在 `app_settings`（key `agent_limits`）。采集插件用独立的 `dzdpr_` 令牌（`agent_runners`，只存哈希），只能调用 `/api/agent/*`。报名匹配会读取最近一次检查结论加减分。

### RegistrationAccount

报名和平台账号之间的多对多关联，表示达人本次报名实际选择了哪些平台账号。后台报名名单应以平台账号维度展示，并允许按达人聚合。`GET /api/admin/registrations` 每行带匹配结果 `match`（推荐分 + 冲突/提醒/加分标签 + 做过的行业和最近一单，逻辑在 `src/matching.js`），只提示不拦截；门店和行业比对跨运营进行，但普通运营看到的其他运营任务只能显示为「其他运营」，不得返回任务码、标题、报价或对方门店名。

## 5. 关键 API

公开接口：

- `POST /api/members/register`：创建成员和多个大众点评账号（单事务）；微信号重复时返回 `wechat_id_exists`；返回 `member_token`。
- `GET /api/public-config?task_code=...`：按任务归属运营读取微信群二维码（未单独配置时回退到超级管理员默认二维码），未配置时 `group_qr_url` 为 `null`。
- `POST /api/members/recover`：用专属编号和找回码恢复成员；数字编号允许补零差异；返回 `member_token`。
- `GET /api/tasks/{task_code}`：按外显任务码读取任务。

以下接口需要 `Authorization: Bearer {member_token}`，且凭证必须属于对应 `member_id`（401 `member_auth_required` / 403 `member_forbidden`）：

- `POST /api/tasks/{task_code}/registrations`：选择一个或多个平台账号报名，可带 `group_id`；任务非 `active` 返回 409 `task_closed`。
- `POST /api/members/{member_id}/accounts`：添加平台账号。
- `GET /api/members/{member_id}/accounts`：读取平台账号。
- `PUT /api/members/{member_id}/accounts/{account_id}`：修改平台账号。

管理员接口接受登录会话（`admin_token` Cookie 或会话 Bearer Token），也接受接口令牌（`Authorization: Bearer dzdp_...`）。令牌的权限等于创建它的管理员。普通运营仅能访问自己归属范围内的数据，越权返回 403/404。改密码和令牌管理只接受登录会话，接口令牌调用返回 `401 session_required`。

`POST /mcp` 是后台的远程 MCP（无状态 JSON-RPC，握手版本到 `2025-11-25`，并接受 `2026-07-28` 的 `server/discover`）。工具清单在 `src/mcp.js` 的 `ADMIN_TOOLS`，每条工具转发到下面的某个管理接口，不重复实现业务。新增、修改或停用管理接口时，要在同一次改动里更新工具清单，并更新本文件和 `docs/api-contract.md`。

- `GET/POST /api/admin/api-tokens`、`DELETE /api/admin/api-tokens/{id}`（仅登录会话；创建时一次返回明文，之后只有前缀；每个管理员最多 10 个未作废令牌）

- `POST /api/admin/login`、`GET /api/admin/me`
- `POST /api/admin/change-password`
- `GET/POST /api/admin/operators`、`PUT /api/admin/operators/{id}`（仅 `super_admin`，非超管返回 403 `super_admin_required`）
- `GET /api/admin/task-options`（所有管理员可读）、`PUT /api/admin/task-options`（仅 `super_admin`）；`POST /api/admin/task-preview` 用于表单实时预览
- `GET/POST /api/admin/tasks`、`PUT /api/admin/tasks/{task_code}`（超管可指派/转交 `owner_admin_id`；传 `status` 为 `active` / `closed` 可关闭或重新开启）
- `GET /api/admin/registrations?task_code=...`
- `GET /api/admin/members`（清单不返回 `recovery_code`，详情接口仍返回）
- `GET /api/admin/member-task-stats`（达人任务数：号数、VIP、美团、`shops`（含行业）、`my_order_count`、`shop_counts`，以及行业合计 `level_counts`。页面按门店分列。我的单数只算当前管理员名下任务；这家店次数跨运营并按点评门店 ID 和同一人合并，只返回次数。不返回找回码）
- `GET /api/admin/members/{id}`
- `PUT /api/admin/members/{id}`（改微信号）、`PUT /api/admin/members/{id}/accounts/{account_id}`、`POST /api/admin/members/{id}/accounts/{account_id}/review`、`DELETE /api/admin/members/{id}`、`DELETE /api/admin/members/{id}/accounts/{account_id}`（均仅 `super_admin`；两个 DELETE 是危险操作，必须在 body 带 `confirm`：达人为专属编号、账号为 UID，不一致返回 `400 delete_confirmation_mismatch`）
- `GET/POST /api/admin/groups`
- `GET/POST /api/admin/shops`、`GET/PUT /api/admin/shops/{id}`（门店库）、`GET /api/admin/shops/duplicates`、`POST /api/admin/shops/merge`（疑似重复与合并）；`GET/POST /api/admin/merchants`、`GET/PUT /api/admin/merchants/{id}`、`POST /api/admin/merchants/{id}/shops`（老板，PUT 只改传入字段）；`GET/POST /api/admin/shops/{id}/packages`、`PUT /api/admin/packages/{id}`（套餐）；`POST/GET /api/admin/assets`、`PUT /api/admin/assets/{id}`、`GET /media/{key}`（截图）；`GET/POST /api/admin/brief-templates`、`PUT /api/admin/brief-templates/{id}`、`POST /api/admin/brief-preview`、`POST /api/admin/tasks/{task_code}/brief/sync`（执行说明模板）；`GET /api/admin/industries`、`PUT /api/admin/industries`（行业配置，修改仅 `super_admin`）
- `POST/GET /api/admin/execution-orders`、`GET/PUT /api/admin/execution-orders/{id}`、`POST /api/admin/execution-orders/advance|undo|settle|copy`、`PUT /api/admin/execution-orders/plan`（推进/撤销/结算/计划日期，批量 ids ≤200。生成时线上默认今天前置、买券则今天核销，明天发评、验收、结算，可传 `review_date`；线下必须传 `visit_date`，发评、验收、结算为到店次日。派单写今天）、`POST /api/admin/registration-decisions`（拒绝/撤销拒绝报名账号）（执行单；`GET /api/admin/registrations` 不带 `task_code` 返回可见范围内的所有报名；单张详情对不可见的执行单返回 404 `execution_order_not_found`）
- `GET /api/admin/reminders`、`PUT /api/admin/reminders/feishu`、`POST /api/admin/reminders/feishu/test`、`POST /api/admin/reminders/ical/reset`、`DELETE /api/admin/reminders/ical`（每个管理员独立的飞书机器人与 iCal 订阅；webhook 只允许飞书域名，iCal 不输出手机号/UID/微信号）
- `GET /api/admin/settings`、`PUT /api/admin/settings/group-qr`（按管理员独立保存群二维码，超管二维码同时作为全局默认回退）
- `GET/POST /api/admin/knowledge`、`GET/PUT /api/admin/knowledge/{id}`、`POST /api/admin/knowledge/{id}/disable`、`POST /api/admin/knowledge/search`、`GET /api/admin/knowledge/usage`、`PUT /api/admin/knowledge/limits`（仅超管）、`POST /api/admin/knowledge/reindex`（仅超管）。知识库给对话框、发评文案和执行说明引用；账号检查不调用。正文在 D1，语义检索走 Cloudflare AI Search。每月次数默认 800，存在 `app_settings` 的 `knowledge_limits`。没配 AI Search 时按标题和正文包含匹配，不计入次数。达到上限返回 `429 knowledge_quota_exceeded`
- `GET /api/admin/quotas`、`PUT /api/admin/tasks/{task_code}/quota`、`POST /api/admin/tasks/{task_code}/quota/fill`（名额：按天开放今天起 7 天，按周、按月开放这一期和下一期，按发评日占用，按推荐分补齐，红色冲突跳过；只收一人一号时已关联达人算同一人；`period_start` 只补某一期）
- `POST /api/admin/member-links`、`DELETE /api/admin/member-links`（同一人关联 / 解除；手动指派和代报名不拦截，只返回 `same_person`）
- `GET /api/admin/home`（今天：安排、今天完成的、逾期、没写日期、待派单和待结算（当前步骤是这两步且还没写日期的也列出）、待排人（按天今天还缺的，以及明天还缺的，因为明天发评今天排；按周周六日、按月最后三天还缺的才进今天，其余在 `seats.later`；每项空位带这张任务还没排上的意向，意向不占名额）、今天结算，昨天或更早做完的不进今天；计划在以后的派单和结算不进今天；`next_day` 只含计划在明天且还没做完的步骤，加上明天的按天空位；上一步未完成也会出现，今天已经做完的不进明天；只看我的时交出去的任务和便签在 `delegated`，不进安排和还剩；`scope=all` 仅超管，件数不因交出减少；`intents` 是还没排上的意向，不计入还剩；线下单带 `visit_date`）、`POST /api/admin/notes`、`PUT/DELETE /api/admin/notes/{id}`（便签作者仍是写下的人；可交给自己的协助，执行人只能勾完或勾回；没勾完且日期已过的，谁先打开今天都把日期改成今天）
- `GET/POST /api/admin/intents`、`PUT /api/admin/intents/{id}`（运营从微信记下的意向：who 认编号、微信号或唯一昵称，对不上留原文；不选账号、不写日期、不占名额。同一人同一任务只留一条未划掉的。这张任务已有未取消执行单时仍可记下，并带 `prior_status`：`completed` 做过，`pending` 进行中。记下之后再排上执行单才变为 placed。划掉传 `status: dismissed`。今天主页待排人带上这张任务的意向）
- `GET/POST /api/admin/assistants`、`DELETE /api/admin/assistants/{assistant_admin_id}`（我的协助。启用中的普通运营或另一位超管都可以；一位管理员只协助一个人；已协助别人返回 `409 assistant_taken`。取消或停用时，交给她的任务和便签回到原主）、`POST /api/admin/shops/{id}/assign`（把这家店里归属自己的全部任务交给同一位协助，或 `assignee_admin_id: null` 全部收回；不另存店的负责人）、`GET /api/admin/tasks/{task_code}/member?member_code=`（排人按编号查找，不含找回码）
- `GET /api/admin/tasks/{task_code}/recommendations`（推荐达人：还没报名也没被指派的可见账号，按报名匹配打分，红色冲突不返回，最多 20 条）
- `GET /api/admin/tasks/{task_code}/invite-ranks`（邀约排序：`registered` 是已报名或 `member_codes` 点名的人，`unregistered` 是还没报名的人。两段都按 7 天、14 天、30 天单量从少到多排，同一人只留一个账号。红色冲突不进入名单。`limit` 默认 20，最多 50）
- 账号检查 Agent：`POST/GET /api/admin/members/{id}/accounts/{account_id}/checks`、`GET /api/admin/agent/runs[/{id}]`、`POST /api/admin/agent/runs/{id}/retry|cancel`、`GET /api/admin/agent/usage`、`GET/PUT /api/admin/agent/limits`（PUT 仅超管）、`GET/POST/DELETE /api/admin/agent/runners[/{id}]`（仅超管）、`GET/PUT /api/admin/agent/model`、`POST /api/admin/agent/model/test`（改和测试仅超管）、`GET/PUT/DELETE /api/admin/agent/conversations[/{id}]`、`POST /api/admin/agent/chat`、`POST /api/admin/agent/llm-jobs/claim`、`POST /api/admin/agent/llm-jobs/{id}/submit`（仅超管，含评价原文）
- 采集插件接口 `/api/agent/ping`、`/api/agent/browser-jobs/claim`、`/api/agent/browser-jobs/{id}/html|blocked`：只接受 `dzdpr_` 插件令牌

新增或修改接口时，同时更新 `docs/api-contract.md`，并保持错误码稳定。任何新增或修改后台管理 API（含查询参数、请求字段、必填关系和字段含义），都必须在同一次改动里更新 `src/mcp.js` 的 `ADMIN_TOOLS`：新接口加一条工具，字段变化改对应工具的说明和 `inputSchema`，产品不再使用的接口从工具清单删除。MCP 工具直接转发到对应管理接口，不重复实现业务逻辑。登录、改密码和接口令牌不进入 MCP。API、MCP 工具描述和 API Contract 必须保持一致。

## 6. 前端约定

- 前台主要服务微信移动端：避免横向滚动、超长单行文本和依赖 hover 的交互。
- 任务正文必须保留换行，使用 `white-space: pre-wrap` 或等价方案。
- 复制成功、报名成功、登录失败等状态必须有明确反馈。
- 成员编号通过统一的 `displayMemberCode` 逻辑展示，不要把补零后的字符串作为数据库身份键。
- 后台路由必须随当前实体变化，不能所有页面都停留在 `/admin`。
- 后台移动端列表不要做成需要左右滑动的宽表。一行放得下就用紧凑行，放不下再折成两行。
- 电脑端和手机端都要简洁，少用大色块和大留白。在不增加视觉噪音的前提下，把能看的内容排进一屏：列表信息尽量同一行放下，不要为了卡片感把几行字撑成一块空白。需要滚动时，是因为内容多，不是因为每一行都很高。
- 视觉修改优先放入 `admin-ui-polish.css` 或对应页面的 CSS 区域，不要破坏现有 API 和路由脚本。

## 7. 安全与数据处理

- 不要把管理员密码、D1 ID、API Token、Cookie、真实个人资料写入代码或测试脚本。
- E2E 测试通过环境变量读取凭据：`DZDP_ADMIN_USERNAME`、`DZDP_ADMIN_PASSWORD`。
- `wrangler.toml` 中的 `database_id` 目前是占位符，部署前必须替换为实际 D1 ID。测试库 ID 放在仓库变量 `D1_DATABASE_ID_TEST`，测试管理员密码放在密钥 `DZDP_TEST_ADMIN_PASSWORD`。
- `[assets] directory = "."` 仍以仓库根目录为静态资源目录，但 `.assetsignore` 只允许上传 `index.html`、`admin-v2.html`、`admin-ui-polish.css`，Worker 中的 `PUBLIC_ASSETS` 白名单也只对外提供报名页和后台样式。新增前端静态文件时必须同时更新这两处。
- 后台页面 `admin-v2.html` 不要再用 `MutationObserver` 追加补丁式逻辑；在对应的渲染函数里直接修改，避免 DOM 写入触发循环。
- 找回码属于敏感身份恢复凭据，后台可以展示，但不得出现在日志、错误信息或公开接口中。
- 修改数据库结构必须新增迁移文件，不要直接修改已经执行过的迁移。

## 8. 测试与验收

语法检查：

```bash
node --check worker.js
python3 -m py_compile e2e_test.py e2e_agent_test.py
node --test tests/knowledge.test.mjs tests/agent/*.test.mjs
```

E2E 测试需要先启动 Worker，并提供管理员凭据。本机有 Chrome 时用本机 Chrome，否则用 Playwright 自带的 Chromium：

```bash
DZDP_ADMIN_USERNAME=admin \
DZDP_ADMIN_PASSWORD='本地管理员密码' \
python3 e2e_test.py
# 账号检查 Agent 链路（同样的凭据，需超级管理员）
python3 e2e_agent_test.py
```

至少验证以下流程：

1. 未登录访问 `/admin` 跳转或展示管理员登录页。
2. 管理员登录后可以进入任务清单、创建任务和任务详情。
3. 任务码是 6 位外显码，前台不暴露内部任务 ID。
4. 首次报名可以创建成员和多个平台账号。
5. 重复微信号被拒绝，并提示使用编号和找回码登录。
6. 找回后可以管理平台账号。
7. 报名时可多选平台账号，后台按平台账号展示报名记录。
8. 移动端不出现不必要的横向滚动。
9. 复制任务文案包含标题、正文和报名链接，并保留合理换行。

## 9. 提交代码前检查

- 先阅读受影响模块和相关文档，不要直接大范围重写。
- 检查 `git diff --check`。
- 检查 `git status --short`，确认没有数据库、截图、环境变量和原始个人数据。
- 前端修改后至少运行语法检查；涉及路由或报名流程时运行 E2E 或手工完成完整链路。
- 修改完成后同步更新 `产品手册.md`、DDD 文档或 API Contract（如果行为发生变化）。
- 后台管理接口的路径、字段或使用方式有变化时，同一次改动更新 `src/mcp.js` 的 `ADMIN_TOOLS`。
- 提交信息使用清晰的 Conventional Commit 风格，例如 `feat: add account selection`、`fix: protect admin routes`。

## 10. GitHub PR 与 Cloudflare CI/CD

- 本项目通过 GitHub Actions 发布 Cloudflare，不在本地或 Codex 中直接执行生产 `wrangler deploy`、远程 D1 迁移或 DNS 操作。
- 发布流程固定为：本地检查 → Conventional Commit → 推送功能分支 → 创建 PR。`.github/workflows/test.yml` 把该 PR 部署到测试 Worker `dzdp-auto-test` 和独立测试库，补迁移、写入种子数据并跑 E2E。通过后用密钥 `GH_PAT` squash 合并到 `main`，再由 `.github/workflows/deploy.yml` 部署生产。
- 测试环境地址是 `workers.dev`，不绑定正式域名，也不发送飞书定时提醒。种子数据是测试管理员 `e2e`、门店「测试门店」、达人 `wx_seed_e2e` 和任务 `SEED01`。
- 功能 PR 由测试 workflow 自动合并。代理推送 PR 后查看该 workflow 和生产部署结果，不要再手动合并，除非自动合并失败。
- 用户明确要求“提交合并”时，应完成当前相关提交的暂存、提交、推送并创建 PR。合并交给测试 workflow；只有它失败时才手动合并。不要停在本地 commit，也不要只说“可以推送”。
- 当开发已完成且受影响测试通过时，默认直接执行提交、推送和创建 PR，不再向用户重复询问是否允许推送；仅在测试失败、出现无法安全解决的冲突、缺少必要凭据或发现高风险范围不明确时暂停并报告。
- 合并后必须刷新远程引用并检查 PR 状态、测试 workflow 和生产部署结果；只有生产部署成功，才可报告线上已发布。
- 不要因为 `wrangler.toml` 中的 `database_id` 是占位符而阻塞正常 PR 流程。生产 D1 ID 和自定义域名由 Actions 使用仓库变量 `D1_DATABASE_ID`、`PUBLIC_HOST` 注入，测试库使用 `D1_DATABASE_ID_TEST`。本地只检查占位配置，不猜测或写入真实值。

### 站外配置清单

迁移或换账号时按这张表重建。表里只有名称，没有密钥和真实 ID。

GitHub Actions 变量（Settings → Secrets and variables → Actions → Variables）：

| 变量 | 用途 |
|---|---|
| `D1_DATABASE_ID` | 生产 D1 `dzdp-auto` 的 ID，部署时替换 `wrangler.toml` 里的占位符 |
| `D1_DATABASE_ID_TEST` | 测试 D1 `dzdp-auto-test` 的 ID |
| `PUBLIC_HOST` | 生产自定义域名，部署时追加为 Worker 路由 |
| `R2_MEDIA_BUCKET` | 生产截图桶名，约定 `dzdp-auto-media` |
| `R2_MEDIA_BUCKET_TEST` | 测试截图桶名，约定 `dzdp-auto-media-test` |
| `AI_SEARCH_INSTANCE` | 生产 Cloudflare AI Search 实例名，约定 `dzdp-knowledge`。空则不绑定，知识库退回包含匹配 |
| `AI_SEARCH_INSTANCE_TEST` | 测试 AI Search 实例名，约定 `dzdp-knowledge-test` |

GitHub Actions 密钥（同页 Secrets）：

| 密钥 | 用途 |
|---|---|
| `CLOUDFLARE_API_TOKEN` | 部署用。权限要有 Workers Scripts、D1，以及 Workers R2 Storage 的 Edit |
| `CLOUDFLARE_ACCOUNT_ID` | 上述 Token 所属账号 |
| `DZDP_TEST_ADMIN_PASSWORD` | 测试环境管理员 `e2e` 的密码，只给 E2E 用 |
| `GH_PAT` | 测试通过后由 workflow squash 合并 PR |

Cloudflare 上要单独建的资源：

- Worker：`dzdp-auto`（生产）、`dzdp-auto-test`（测试，`workers.dev`，不绑正式域名，不发飞书定时提醒）。
- D1：`dzdp-auto`、`dzdp-auto-test`。生产不在 CI 里跑迁移，Worker 首次访问时幂等建表。
- R2：上面两个桶。存储类型用 Standard（有每月 10 GB、100 万次写入、1000 万次读取的免费额度；Infrequent Access 从第一 GB 起收费）。不要打开桶的公开访问。绑定名是 `MEDIA`，不写进仓库里的 `wrangler.toml`。`deploy.yml` 在 `R2_MEDIA_BUCKET` 有值时为生产追加绑定，`test.yml` 在 `R2_MEDIA_BUCKET_TEST` 有值时为测试环境追加；变量为空就跳过，上传接口返回 `503 media_not_configured`，其余功能照常。图片只通过站内 `/media/{storage_key}` 读取。单张不超过 5 MB。
- 自定义域名：`PUBLIC_HOST` 指向生产 Worker。Cron 在 `wrangler.toml`，每天北京时间 08:30。
- AI Search：default namespace 里预先建实例，创建时选定支持中文的嵌入模型（创建后不能改），打开关键词和混合搜索。自定义元数据五个字段：`scope`、`owner_id`、`kind`、`doc_id`、`source_ref`。绑定名是 `KNOWLEDGE`，不写进仓库里的 `wrangler.toml`。`deploy.yml` 在 `AI_SEARCH_INSTANCE` 有值时追加，`test.yml` 在 `AI_SEARCH_INSTANCE_TEST` 有值时为测试环境追加；变量为空就跳过。每个账号每月含 1000 次语义检索，超出后按 Cloudflare 标价计费。后台默认把每月检索限制在 800 次。
- 只有用户明确要求绕过 CI/CD 做手动 Cloudflare 发布时，才讨论直接 Wrangler 发布，并先确认目标环境和授权。
- 无关未提交文件必须保留且不得带入 PR；必要时暂存并在发布完成后恢复。
