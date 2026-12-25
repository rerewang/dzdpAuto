# 群任务报名台：DDD 与数据设计

## 1. 设计目标

系统的核心不是“微信群昵称”，而是：

> 一个达人拥有多个平台账号，并选择其中一个或多个平台账号参加某个任务。

因此，报名的业务主体分为两层：

- 达人（Member）：代表一个可恢复的系统身份；
- 平台账号（PlatformAccount）：代表达人在具体平台上的可执行账号。

任务报名既要能按平台账号查看，也要能按达人聚合查看。

## 2. 限界上下文

### 2.1 达人身份上下文

负责：

- 微信号唯一性；
- 专属编号；
- 找回码；
- localStorage 身份凭证；
- 找回和恢复达人身份。

核心实体：`Member`。

### 2.2 平台账号上下文

负责：

- 达人拥有的平台账号；
- 当前支持大众点评；
- 手机号、UID、VIP 等级、美团等级（可空）、主页截图；
- 添加和修改平台账号。

核心实体：`PlatformAccount`。

### 2.3 任务上下文

负责：

- 任务标题和正文（正文由任务模板拼装：线上/线下类型、勾选的要求项、补充要求、线下地址与时间、自由填写；报价仅后台可见）；
- 内部报价；
- 任务状态；
- 对外任务码；
- 任务链接；
- 关联门店、默认是否买券、达人结算价（仅后台）。

核心实体：`Task`。关联实体：`Shop`（门店库）。行业是可配置的扁平标签（`app_settings.industry_options`），每项带消费频次，不单独建表。门店可以手填行业名，新名称会追加进这套标签。

### 2.4 报名上下文

负责：

- 达人对任务的报名关系；
- 本次报名选择的平台账号；
- 报名所属群（可选）；
- 后台按达人和平台账号查询报名。

核心实体：`TaskRegistration`。
关联实体：`RegistrationAccount`。

运营从微信记下的意向是另一条记录 `TaskIntent`（表 `task_intents`）：谁想做哪张任务，可以还没建档、没选账号、没定日期。它不代替报名，也不生成执行单，也不占名额。今天主页的待排人带上这张任务还没排上的意向，排人时先看到已经举手的人。同一任务同一达人只留一条未划掉的意向。这张任务已有未取消执行单时仍可记下，并标出做过或进行中；记下之后再生成未取消执行单，意向才标为已排上。

### 2.4.1 执行上下文

负责：

- 管理员从报名中选中平台账号去执行；
- 记录执行状态（待执行、已完成、已取消）、完成时间和备注；
- 沉淀达人和账号做过哪些任务。

核心实体：`ExecutionOrder`。

### 2.5 群管理上下文

负责：

- 群名称；
- 群主微信号；
- 群状态。

群不是报名成立的前置条件，因为任务可能发布在陌生群中。

### 2.6 账号检查上下文（Agent）

负责在派单前评估大众点评账号的刷评风险，只给建议，不改变平台账号的审核状态。

- `AgentRun`：一次检查，主体为 `PlatformAccount`，状态机 `waiting_browser → waiting_llm → done`，异常为 `blocked`/`failed`/`cancelled`/`paused_quota`。推进由外部回调驱动（采集插件交回页面、模型接口或 Codex 提交判断），没有常驻进程；
- `BrowserJob`：交给采集插件的抓页任务（主页、评价第 N 页）。插件在用户已登录点评的 Chrome 里打开页面，项目不保存点评登录态；
- `LlmJob`：评价判断任务（行业、高低频、门店城市、疑似套话/AI）。规则、输出格式和校验在项目里维护。已配置模型接口时由该接口执行（`executor=api`）；否则由 Codex 领取。后台对话框是另一条入口，用同一个模型接口调用现有管理工具，不单独建运行记录。每条对话（`AgentConversation`）只属于创建它的管理员，消息只保留用户原文、回复和步骤摘要；
- `AccountCheck`：检查结论快照（决定、风险分、置信度、完整报告 JSON），按账号保留历史；
- `AgentRunner`：采集插件身份，独立令牌，只能领取和交回抓页任务。

确定性部分（HTML 解析、主页预筛、窗口统计、风险分）全部在代码里完成，同一份页面得到同一个结论；模型判断结果只作为评分输入之一，缺失时结论最高为「人工复核」。用量上限（每天检查数、每天/每小时抓页数、每天判断数）在服务端强制执行。报名匹配读取最近一次检查结论作为加减分标签。

## 3. 聚合与实体关系

```text
Member 聚合根
  └── PlatformAccount 1..N

Task 聚合根
  └── shop_id -> Shop（可为空）

Merchant 聚合根（老板）

Shop 聚合根（门店库）
  ├── industry_id -> 行业字典（app_settings）
  ├── merchant_id -> Merchant（可为空）
  └── merged_into_id -> Shop（合并去向，可为空）

Group 聚合根（可选）

ExecutionOrder 聚合根
  ├── task_id -> Task
  ├── member_id -> Member
  ├── platform_account_id -> PlatformAccount
  └── registration_id -> TaskRegistration（来源，可为空）

TaskRegistration 聚合根
  ├── member_id -> Member
  ├── task_id -> Task
  ├── group_id -> Group（可为空）
  └── RegistrationAccount 1..N
        └── platform_account_id -> PlatformAccount
```

### 3.1 Member

业务含义：一个可被系统恢复的达人身份。

关键字段：

- `id`：内部数据库 ID；
- `member_code`：对外专属编号，业务上唯一；
- `recovery_code`：找回码；
- `wechat_id`：微信号，唯一；
- `contact_phone`：联系手机号，可选，11 位数字，唯一。空着不参与查重；
- `activity_area`：活动区域，可以不填，最长 60 字；
- `status`：当前状态。

约束：

- 微信号不能重复注册；
- 找回必须同时校验专属编号和找回码；
- 展示编号小于三位时前面补零，但 `2` 和 `002` 视为同一编号。

同一人：多个 Member 可以标进一个身份组。组不替代达人档案，账号、编号和找回码都保留。一个达人只能属于一个组；关联两个组时合并；组里少于两人时删除组。邀请人 `invited_by_member_id` 只表示推荐关系，不能当作同一人。匹配看关联达人的其他任务；同一任务上的未取消执行单只提醒。名额里的「只收一人一号」把整组当成一个人。

### 3.2 PlatformAccount

业务含义：达人在某个平台上的一个账号。

当前字段：

- `platform`：当前固定为 `dianping`；
- `phone`：账号对应手机号，必填。默认是 11 位完整号码，同一平台内唯一；达人也可以只登记后 4 位，此时 `phone` 保存这 4 位，不参与唯一约束；
- `phone_tail`：后 4 位，完整号码和只登记尾号时都会写入，便于检索；
- `uid`：大众点评 UID，必填、纯数字（1–20 位，位数不固定），同一平台内唯一；
- `vip_level`：VIP 等级；
- `meituan_level`：美团等级（可空，没有美团可填「无」）；
- `meituan_nickname`：美团昵称，可以不填，最长 60 字。修改它不重新进入审核；
- `screenshot_url`：主页截图；
- `status`：账号状态；
- `review_status`：审核状态，`pending`（待审核）/ `approved`（已审核）；达人新增、修改账号后变为待审核，超管通过后变为已审核；
- `review_snapshot`：待审核期间，修改前最近一次审核通过的关键字段（手机号、UID、VIP、美团等级），后台据此展示前后变化。

一个 Member 可以拥有多个 PlatformAccount。

### 3.3 Task

业务含义：管理员发布给达人的一次任务。

关键字段：

- `task_code`：六位数字和字母组合，对外使用；
- `title`：对外标题；
- `content`：对外正文；
- `internal_quote`：后台报价；
- `shop_id`：关联门店（可空）；
- `voucher_default`：是否默认需要买券，生成执行单时作为默认值；
- `settle_amount`：达人结算价（单位分，仅后台）；
- `status`：`active` 进行中 / `closed` 已关闭。管理员可关闭或重新开启；关闭后不能再报名，已有执行单保留。

数据库自增 `id` 只作为内部关联，不出现在达人端 URL 中。

### 3.3.1 Shop

业务含义：任务对应的商家门店，用于报名匹配时识别「评过本店」。

关键字段：`name`、`dianping_shop_id`（点评门店 ID，可空，跨运营识别同一家店）、`industry_id`（行业标签；手填的新名称会先写入标签再引用，默认低频）、`address`、`owner_admin_id`（创建人，普通运营只看自己的门店）、`status`（`active` / `disabled`，只能停用不能删除）。

门店还有 `merchant_id`（所属老板，可空）和 `merged_into_id`（被合并到哪条门店）。同一归属运营下，未合并的启用门店点评门店 ID 不重复（接口层查重，返回已有门店）。合并门店时，被合并门店的任务改挂到目标门店，被合并门店停用并记录合并去向；判重时沿合并去向找到最终门店。

### 3.3.2 Merchant

业务含义：委托我们做点评的老板或品牌，旗下可能有多家门店。

关键字段：`name`、`contact`、`note`、`exclusive_shops`（旗下门店是否互斥）、`cooldown_days`（同一账号隔多少天可再评同一家店，空表示永不重复）、`owner_admin_id`、`status`（只能停用不能删除）。

约束：老板按归属运营隔离，各运营只看自己的老板；门店只能挂到同一归属运营的老板下。门店表单可以直接手填老板名称，同名启用老板复用，否则新建。

### 3.4 TaskRegistration

业务含义：某个达人对某个任务的一次报名。

关键字段：

- `task_id`；
- `member_id`；
- `group_id`，可为空；
- `created_at`。

当前唯一性规则：同一任务、同一达人、同一群只能建立一条报名关系。

### 3.5 RegistrationAccount

业务含义：一次报名中，达人实际选择的平台账号。

它解决了“达人有多个账号，但本次任务只想使用其中部分账号”的问题。

主键：

```text
(registration_id, platform_account_id)
```

一条 TaskRegistration 至少关联一个 RegistrationAccount。

### 3.6 ExecutionOrder

业务含义：管理员选中某条报名中的某个平台账号去执行某个任务，所生成的一张执行单。粒度是「任务 + 平台账号」，因为实际执行的是账号。

关键字段：

- `task_id`、`member_id`、`platform_account_id`；
- `registration_id`：来源报名；
- `status`：`pending` / `completed` / `cancelled`；
- `cancel_reason`：仅 `cancelled` 时有值，`flaked`（达人鸽了）或 `operator`（我们取消）。旧的已取消为空。恢复为待执行时清空。鸽了释放名额，匹配里从第 1 单起黄标「鸽过 N 单」，不拦截再次选中；
- `note`：备注，最多 500 字；
- `completed_at`：标记完成时写入，改回待执行或取消时清空；
- `voucher_required`：是否买券，生成时取任务 `voucher_default`，单张可改；
- `current_step`：当前步骤快照（全部完成为 `done`），以 `execution_steps` 为准重新计算；
- `settle_amount`（分）、`settle_note`、`settled_on`：结算信息。

执行步骤 `ExecutionStep`（表 `execution_steps`，主键 `(order_id, step)`）属于 ExecutionOrder 聚合：`planned_date` 计划日期、`done_on` 完成日期、`merged_into` 一次推进跨过时并入的步骤、`done_batch` 同一次推进的批次号（撤销按批次撤回）。步骤序列由任务类型和是否买券决定：线上为派单 → 前置 → 核销（买券时）→ 发评 → 验收 → 结算；线下为派单 → 前置 → 到店 → 发评 → 验收 → 结算。

唯一性规则：同一任务、同一账号只允许一张未取消的执行单（`status <> 'cancelled'` 的部分唯一索引）；取消后可以重新生成。

执行单只保存 `platform_account_id`，不冗余账号的手机号、UID、VIP 等信息，展示时实时关联账号表，所以账号被修改后执行单自动跟随。删除账号或达人时，对应的执行单、报名一并级联删除（超管危险操作，需二次确认）。

报名账号的批准状态不单独存储，由是否存在未取消的执行单推导（生成执行单即批准）。拒绝是例外：`registration_accounts.rejected_at` 记录拒绝时间；已有未取消执行单的账号不能拒绝，批准（生成执行单）会清除拒绝标记，管理员也可以撤销拒绝，回到待处理。

## 4. 关键业务规则

### 4.1 注册规则

1. 微信号必须唯一。
2. 首次注册至少要有一个大众点评账号。
3. 每个平台账号必须有手机号和 UID。
4. 注册成功后返回专属编号、找回码和账号 ID。

### 4.2 报名规则

1. 未识别身份时不能直接报名，必须先登记或找回。
2. 报名时必须选择至少一个平台账号。
3. 所选平台账号必须属于当前达人。
4. 平台账号级记录写入 `registration_accounts`。
5. 后台按平台账号展示，按达人去重统计人数。
6. 报名匹配是只读的派生信息（不落库）：查询时根据执行单历史、门店、老板设置、任务的 VIP 要求和账号审核状态，给每个报名账号算出推荐分和标签。同一家店（含合并后的门店）在冷却期内或进行中算冲突，超过冷却期降为提醒；老板开启互斥时，同老板其他门店也算冲突。任务勾选「限1个月内未评过同行业」时，近 30 天评过同一低频行业会多一条冲突标签；高频行业（餐饮等）不因此标红。每行同时带做过的行业和最近一单，供批准时对照，不拦截。跨运营比对，但其他运营的任务只以「其他运营」出现。
7. 推荐达人复用同一套匹配，对象是当前管理员可见、且尚未报名或被指派到该任务的平台账号。红色冲突不进入推荐列表。任务要求为「只收一人一号」时，已参与该任务的达人整人排除，其余每人只保留分数最高的账号。「限上海IP」和补充要求不参与打分。结果不落库。
8. 邀约排序把已报名和未报名分成两段。红色冲突和已有未取消执行单的人不进入名单。同一人只留一个账号。排序先看 7 天单量，再看 14 天、30 天单量，少的在前。结果不落库。

### 4.2.1 执行单规则

1. 只能对已有的报名账号生成执行单，账号必须属于该报名，否则整批拒绝。
2. 批量生成是幂等的：已存在未取消执行单的账号会被跳过。
3. 状态可在待执行、已完成、已取消之间切换；恢复已取消的执行单时，若同任务同账号已有进行中的执行单则返回冲突。
4. 步骤只由运营推进，没有达人接单；可一次推进多步，跨过的步骤记为同一天完成。当前步骤 = 第一个未完成的步骤。
5. 验收不回退；结算单独一步。任务已有结算价时直接使用，不再询问；没有结算价才登记金额。结算后可以改金额、日期和备注。完成后执行单变为已完成。
6. 撤销只撤回最近一次推进的整批步骤；撤回结算时执行单回到待执行。
7. 当前步骤的计划日期早于北京时间今天即逾期；系统不做自动排期。
8. 提醒是只读的派生通知：每日 cron 给配置了飞书机器人的管理员推送今日待办、逾期，以及已开放日期里还缺的名额；iCal 订阅凭私密 token 输出其可见范围内的计划日期。两者都不改变执行单状态。
9. 运营主页「今天」也是只读派生：当前步骤计划在今天或更早的算还没做完，今天完成的步骤和今天结算各算一条成果，昨天或更早做完的不进今天，同一张执行单在完成区只留最后一步。线下单带上到店日期。完成区的结算金额可以点开修改，只写入这一张执行单的结算金额。「明天」只列出计划在明天、还没做完的步骤，上一步没做完也算待办。计划在明天但今天已经做完的不进明天。不新造待办状态。待办每个分组可以全选后一次完成当前步骤；选中的单不在同一步时各自推进，结算要单独选中。也可以把选中这几张，或点某一行完成按钮旁边的「改计划」。一张单可以改还没完成的每一步；多张一起改时，每一步单独选日期。每一行还有「···」，可以推进到指定步骤，或复制文案、改备注、撤销和取消。任务可以交给协助：唯一事实是 `tasks.assignee_admin_id`，空表示归属人自己做。只看我的时候，交出去的不进安排和还剩，收在「已交给她」。执行人的今天包含交来的，并标「你交来的」。`scope=all` 仍看全部。飞书跟着同一范围：普通运营看自己要做的，超级管理员仍看其他人的任务，但自己交出去的不再推。便签 `operator_notes` 的作者仍是写下的人，不进入执行单；可以单独交给协助，也可以跟着任务或按店一起过去。执行人只能勾完或勾回。执行单上的预先备注仍是执行单自己的 `note`，主页明天默认收起，点开后再填。飞书不含便签。

### 4.3 身份恢复规则

1. localStorage 是快捷识别方式，不是唯一数据来源。
2. 清除本地存储后，可用专属编号和找回码恢复。
3. 编号输入允许 `2` 和 `002` 两种写法。
4. 找回码错误时必须拒绝登录。

## 5. 数据库设计

当前核心表：

| 表 | 作用 |
|---|---|
| `members` | 达人身份和恢复信息 |
| `platform_accounts` | 达人平台账号 |
| `tasks` | 任务 |
| `shops` | 门店库 |
| `merchants` | 老板 |
| `groups` | 微信群 |
| `task_registrations` | 达人对任务的报名关系 |
| `registration_accounts` | 报名所选平台账号 |
| `execution_orders` | 执行单：选中的任务 + 平台账号，及其执行状态、是否买券、当前步骤、结算信息 |
| `execution_steps` | 执行单每个步骤的计划日期、完成日期 |
| `operator_notes` | 运营自己的便签。作者是写下的人；`assignee_admin_id` 表示交给哪位协助 |
| `task_intents` | 运营从微信记下的意向。可未建档、未选账号；排上执行单后标为已排上 |
| `admin_assistants` | 协助关系。一位管理员只协助一位归属人，可以是普通运营或另一位超管 |
| `admins` | 管理员账号 |
| `admin_sessions` | 管理员登录会话 |
| `admin_api_tokens` | 接口令牌。给 MCP 使用，只存哈希，权限继承所属管理员 |
| `member_sessions` | 达人会话凭证，账号管理和报名接口据此校验身份 |

当前没有单独的 `group_members` 和 `task_groups`，因为当前阶段只需要在报名记录中保存可选的 `group_id`。

## 6. API 用例

### 达人身份

- `POST /api/members/register`：创建达人和初始平台账号；
- `POST /api/members/recover`：通过编号和找回码恢复达人及账号列表；
- `POST /api/members/{member_id}/accounts`：新增平台账号；
- `PUT /api/members/{member_id}/accounts/{account_id}`：修改平台账号。

### 任务报名

- `GET /api/tasks/{task_code}`：读取对外任务；
- `POST /api/tasks/{task_code}/registrations`：选择平台账号并报名。

报名请求核心字段：

```json
{
  "member_id": 14,
  "platform_account_ids": [14, 16],
  "group_id": null
}
```

### 管理后台

- `GET /api/admin/me`：读取当前登录人角色与信息；
- `GET/POST /api/admin/operators`、`PUT /api/admin/operators/{id}`：超级管理员管理运营账号（创建、改名、重置密码、启用/停用）；
- `GET /api/admin/tasks`、`PUT /api/admin/tasks/{task_code}`：任务清单（普通运营仅看自己归属的任务，超管可按运营筛选并转交任务归属）；
- `GET /api/admin/members`：达人清单（普通运营可看自己代建或报过自己任务的达人）；
- `GET /api/admin/member-task-stats`：达人任务数，按门店统计未取消执行单，已删除的达人不列入，不另存统计表；
- `GET /api/admin/members/{id}`：达人详情（普通运营可看自己代建的达人，并只看自己任务的报名与执行历史）；
- `GET /api/admin/registrations?task_code=M3P8X1`：任务报名明细，不传 `task_code` 返回可见范围内的所有任务；每行带执行单状态；
- `POST /api/admin/execution-orders`：从报名账号批量生成执行单；
- `GET /api/admin/execution-orders`：执行单清单，可按 `task_code`、`member_id`、`status`、`owner_admin_id` 过滤；
- `PUT /api/admin/execution-orders/{id}`：修改状态、备注、是否买券、结算金额与结算备注；
- `POST /api/admin/execution-orders/advance`、`/undo`、`/settle`，`PUT /api/admin/execution-orders/plan`：批量推进、撤销、结算、设计划日期；
- `GET /api/admin/reminders`、`PUT /api/admin/reminders/feishu`、`POST /api/admin/reminders/feishu/test`、`POST /api/admin/reminders/ical/reset`、`DELETE /api/admin/reminders/ical`：飞书提醒与 iCal 订阅设置；`GET /ical/{token}.ics`：日历订阅（公开，凭 token）；
- `GET /api/admin/groups`：群清单（普通运营仅看自己的群）；
- `GET/POST /api/admin/shops`、`GET/PUT /api/admin/shops/{id}`：门店库（普通运营仅看自己的门店）；`GET /api/admin/shops/duplicates`、`POST /api/admin/shops/merge`：疑似重复与合并；
- `GET/POST /api/admin/merchants`、`GET/PUT /api/admin/merchants/{id}`、`POST /api/admin/merchants/{id}/shops`：老板与批量挂门店；
- `GET/PUT /api/admin/industries`：行业配置（修改仅超管）。

## 7. 当前实现与未来演进

当前实现优先保证基础报名链路简单可用：门店、执行步骤和结算已落地，但暂不引入复杂审核状态机、商家实体、任务批次和自动排期。

账号检查已作为独立上下文接入（见 2.6），结论保存在 `account_checks`，不改变 Member、Task 的基本关系。以后其他平台或其他检查类型可以复用 `AgentRun` 的状态机，按 `agent` 字段区分。

老板、门店套餐、截图和执行步骤已实现。执行阶段仍是固定的派单、前置、核销或到店、发评、验收、结算。给达人看的做法是一篇正文，用变量引用门店名称和已经上传的图；模板正文抄到任务上，不会自动跟着模板改。设计过程见 `docs/design-merchant-package-brief.md`。

后续如果任务需要绑定多个群，再增加 TaskGroup 关系；如果需要维护群内成员，再增加 GroupMember 实体。当前不提前引入，避免模型过度设计。

### 7.1 发评文案

目标：运营只做两步，在任务里粘贴文案，在执行单上一键复制成可以直接发微信的消息。产品说明见 `产品手册.md` 第 5.4.4 节。

**范围取舍**

- 文案只放在任务里，不建跨任务的文案库，也不区分商家、运营、AI 等来源；
- 图片不存储，不接入 R2，只在任务上记录图片张数；
- 不单独做预排和派发两套操作，「复制给达人」时自动取用文案；
- 发评后不锁定文案，也不做公开的素材页。

**数据**

任务新增两个字段：

| 字段 | 说明 |
|---|---|
| `tasks.copy_outline_only` | 取 0 或 1。为 1 时，`task_copies` 里只有一条，作为要点发给每个达人 |
| `tasks.copy_image_count` | 图片张数，可以为空 |

表 `task_copies` 存任务的文案，一条文案一行：

| 字段 | 说明 |
|---|---|
| `id` | |
| `task_id` | |
| `body` | 最多 2000 字，保留换行 |
| `order_id` | 被哪张执行单取用，为空表示没用过 |
| `created_at` | |

执行单新增三个字段：

| 字段 | 说明 |
|---|---|
| `execution_orders.copy_id` | 来源文案，可以为空 |
| `execution_orders.copy_text` | 发出去的那段原文快照，运营可以针对这一单改写 |
| `execution_orders.copied_at` | 最近一次复制的时间 |

保存快照是因为：发给达人的内容一旦发出，就不应该随着任务里文案的修改而变化。

**规则**

1. 文案在任务详情的文案管理页维护，地址 `/admin/tasks/{task_code}/copies`，不放在创建和编辑表单里。保存时只提交 `copies`、`copy_outline_only`、`copy_image_count`。数组时每项是一条；字符串时按空行拆分，供接口使用。页面上的批量粘贴和 txt 导入在加入前先拆开预览：一行一条，或用单独一行的 `---` 分隔长文案。以后 AI 生成的多条也追加到同一列表，保存时仍提交字符串数组。只替换还没用过的文案（`order_id IS NULL`）；已用过的保持不变。
2. 复制时，如果执行单还没有 `copy_text`，就取这个任务里 `id` 最小的未用文案，用 `UPDATE task_copies SET order_id = ? WHERE id = ? AND order_id IS NULL` 抢占，抢占失败就取下一条，防止并发时一条文案被分给两单。只给要点的任务不抢占，直接把要点写进 `copy_text`。
3. 已有 `copy_text` 的执行单不重新取用，重复复制的结果不变。
4. 执行单取消时，如果 `copied_at` 为空，就把来源文案的 `order_id` 清空，退回任务；已复制过的不退回。
5. 消息由后端拼装，前端和 MCP 拿到的文本一致。
6. 可见范围跟随任务归属，普通运营只能操作自己的任务。

**消息格式（示例）**

```text
【XX火锅（朝阳店）】发评文案
发评日期：12月8日（周二）
图片：3 张，我单独发你

（文案全文；只给要点时改为「要点，请用自己的话写」加要点内容）
```

**接口**（实现在 `src/copies.js`）

- `POST/PUT /api/admin/tasks`：增加 `copies`（文本）、`copy_outline_only`、`copy_image_count`。读取任务时返回未用文案的文本，以及已用文案的列表（包括给了哪个达人）。
- `POST /api/admin/execution-orders/copy`：传入 `ids`，最多 200 个。没有文案的执行单自动取用，同时记录 `copied_at`，返回按达人分组的消息文本；没分到文案的执行单在 `no_copy_ids` 里返回。
- `PUT /api/admin/execution-orders/{id}`：增加 `copy_text`，用于改写这一单的文案。

AI 生成的文案通过修改任务的接口写入 `copies`。`PUT /api/admin/execution-orders/{id}` 传 `copy_text` 可以只改这一单；空字符串且 `copied_at` 为空时退回文案，已经复制过的返回 `409 copy_already_sent`。

## 8. 与当前代码的对应关系

- 数据库初始结构：`schema.sql`；
- 增量迁移：`migrations/`；
- Worker API 和鉴权：`worker.js`；新业务模块放在 `src/`（`common.js` 基础工具、`shops.js` 门店与行业、`matching.js` 报名匹配、`executions.js` 执行单与步骤、`copies.js` 发评文案、`reminders.js` 飞书提醒与 iCal、`intents.js` 微信意向、`agent/` 账号检查 Agent），由 `worker.js` 引入，Wrangler 打包；
- 采集插件：`extension/`（Chrome MV3，本地安装，不部署）；Codex 判断任务定时脚本：`scripts/codex-agent-worker.sh`；
- 达人端页面：`index.html`；
- 管理员后台页面：`admin-v2.html`；
- API 草案：`docs/api-contract.md`；
- 产品使用说明：`产品手册.md`。
