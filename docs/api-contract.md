# API Contract v2

## 达人会话凭证

注册和找回成功后返回 `member_token`（有效期 90 天）。以下达人接口必须携带：

```text
Authorization: Bearer {member_token}
```

- 缺少、无效或过期的凭证：`401 {"error":"member_auth_required"}`；
- 凭证有效但不属于路径或请求中的 `member_id`：`403 {"error":"member_forbidden"}`。

## 达人注册

`POST /api/members/register`

请求包含 `wechat_id` 和至少一个 `platform_accounts`，每个账号包含 `phone`、`uid`、`vip_level`、`screenshot_url`，以及可选的 `nickname`（点评昵称，最长 60 字，不填为 `null`，超出返回 `400 account_nickname_too_long`）和 `meituan_level`（美团等级，没有美团可填「无」，最长 30 字，超出返回 `400 meituan_level_too_long`；不填则为 `null`）。`wechat_id` 是微信号。`contact_phone` 是联系手机号，不想填可以不填（不传或空字符串）；填写时必须是 11 位数字，否则 `400 invalid_contact_phone`。微信号超过 100 字返回 `400 wechat_id_too_long`。只传 `contact`、或不传 `contact_phone` 只传 `wechat_id` 时仍按原来的规则：11 位数字同时写入 `contact_phone` 和 `wechat_id`，其他内容只写入 `wechat_id`。另有可选的 `wechat_nickname`（微信昵称）和 `activity_area`（活动区域，可以不填，最长 60 字，超出返回 `400 activity_area_too_long`）。每个账号还可带 `meituan_nickname`（美团昵称，可以不填，最长 60 字，超出返回 `400 meituan_nickname_too_long`；只改美团昵称不重新进入审核）。可选传入 `ref_member_code`（或 `ref`）绑定直接邀请人；仅首次注册生效，编号支持补零等价，绑定后不可修改。返回 `member_id`、`member_code`、`recovery_code`、`member_token` 和平台账号 ID，并标记 `referral_bound`。

- 缺少微信号或账号：`400 wechat_id_and_platform_accounts_required`；
- 任一账号缺少 `phone` 或 `uid`：`400 platform_phone_and_uid_required`，不会创建任何身份；
- `phone` 必须是 11 位数字，或只登记后 4 位；`uid` 必须是 1–20 位纯数字。不合法返回 `400 invalid_phone` / `400 invalid_uid`，并带 `account_index`（出错账号在请求数组中的下标，从 0 开始）；
- 完整的 11 位 `phone` 和 `uid` 在大众点评平台内各自唯一：和已登记账号、或同一次请求内其他账号重复，返回 `409 phone_exists` / `409 uid_exists`，同样带 `account_index`，不会创建任何身份。后 4 位不查重，可以和别的账号重复；
- 微信号已存在：`409 wechat_id_exists`；
- 邀请编号无效：`400 invalid_referrer`；当前只记录直接邀请关系，不自动发放返佣，后续可在执行单结算完成处生成首单奖励待办；
- `screenshot_url` 为可选字段（前台已暂停上传主页截图），长度超过 1,000,000 个字符返回 `400 screenshot_too_large`（D1 单字段上限 2MB，不再返回 500）。新增、修改平台账号接口同样适用。

成员、平台账号和会话在同一事务中写入，失败时不会留下半成品身份。

## 找回达人

`POST /api/members/recover`

```json
{"member_code":"002","recovery_code":"K7P9Q2"}
```

返回达人信息、`member_token` 及全部平台账号，不返回找回码。编号 `2`、`002`、`0002` 视为同一编号，找回码不区分大小写。编号或找回码错误：`401 invalid_recovery_credentials`。

## 管理平台账号

需要达人会话凭证。

- `GET /api/members/{member_id}/accounts`：读取账号；
- `POST /api/members/{member_id}/accounts`：新增账号。可带 `nickname`（点评昵称，可空，最长 60 字，超出返回 `400 account_nickname_too_long`）；
- `PUT /api/members/{member_id}/accounts/{account_id}`：修改账号。可带 `nickname`，省略保留原值，空字符串或 `null` 清除；只改昵称不会重新进入审核。未传 `screenshot_url` 时保留原截图。成功返回 `{ "success": true, "review_status": "approved|pending", "account": {...} }`。

新增、修改账号同样适用上述格式（`400 invalid_phone` / `400 invalid_uid`）和唯一性（`409 phone_exists` / `409 uid_exists`）规则；修改时只校验本次改动过的 `phone` / `uid`，历史数据里不合规的旧值在不修改时不受影响，也不会和自己冲突。把后 4 位补成 11 位时，新号码不必以原来的 4 位结尾；对不上也按一次手机号修改保存，达人自己修改会重新进入审核。

账号返回 `phone`（11 位完整号码，或只登记时的 4 位尾号）和 `phone_tail`（始终是后 4 位）。唯一性由 `platform_accounts(platform, phone) WHERE length(phone) = 11`、`platform_accounts(platform, uid)` 两个唯一索引兜底（`migrations/0012_unique_account_phone_uid.sql`、`migrations/0027_account_phone_tail.sql`）。CI 不执行迁移，Worker 会在首次访问时补 `phone_tail` 并把手机号唯一索引换成只约束 11 位号码；若历史数据已有重复的完整号码，索引创建会被跳过，但接口层的查重仍然生效，需要人工清理重复数据后索引才会补上。

```json
{"nickname":"吃货小王","phone":"13800000000","uid":"20000000001","vip_level":"8","meituan_level":"无"}
```

## 站点配置（微信群二维码）

- `GET /api/public-config?task_code=ABC123`：公开接口，返回 `{ "group_qr_url": "data:image/jpeg;base64,..." | null }`。优先读取该任务归属运营配置的专属二维码（`group_qr:{owner_admin_id}`），未配置时回退到超级管理员的默认二维码（`group_qr`）。不带 `task_code` 时返回默认二维码。
- `GET /api/admin/settings`：管理员接口，返回 `{ "group_qr_url": ... | null, "has_fallback_qr": boolean, "group_qr_uploaded_on": "YYYY-MM-DD" | null, "group_qr_days_left": number | null }`。`group_qr_url` 是当前登录管理员自己的二维码；`group_qr_uploaded_on` 是该二维码最近一次保存的北京时间日期；`group_qr_days_left` 是距 7 天有效期还剩几天，负数表示已过期。未设置时后两项为 `null`。系统不自动移除过期二维码。
- `PUT /api/admin/settings/group-qr`：管理员接口，body `{ "image": "data:image/(png|jpeg|webp);base64,..." }` 保存当前管理员的二维码；`{ "image": null }` 移除。超级管理员保存/移除时同步更新默认回退二维码 `group_qr`。成功时返回与 `GET /api/admin/settings` 相同的字段。
  - 非 png/jpeg/webp 的 data URL 返回 `400 invalid_image`；超过 600,000 个字符返回 `400 image_too_large`（后台上传前已压缩到 800px 以内的 JPEG）。
- 数据保存在 `app_settings` 表（`migrations/0007_app_settings.sql`）。CI 只部署代码、不执行迁移，Worker 会在首次读写配置时用 `CREATE TABLE IF NOT EXISTS` 幂等建表。

## 多管理员与运营分权

管理员角色分为 `super_admin`（超级管理员）和 `operator`（普通运营），对应迁移 `migrations/0009_admin_roles_and_ownership.sql`（Worker 启动时自动幂等补列，升级前已存在的管理员自动提升为 `super_admin`，历史任务与群自动归属到第一位超级管理员）。

- `POST /api/admin/login`：返回 `{ "token", "username", "display_name", "role" }`。停用状态（`disabled`）的账号返回 `401 invalid_credentials`。这个 `token` 是登录会话，不是接口令牌。
- `GET /api/admin/me`：返回当前登录管理员 `{ "admin": { "id", "username", "display_name", "role" } }`。
- `GET /api/admin/operators`（仅 `super_admin`，普通运营返回 `403 super_admin_required`）：返回全部管理员与运营列表及各自 `task_count`、`group_count`。
- `POST /api/admin/operators`（仅 `super_admin`）：body `{ "username", "display_name", "password", "role" }`。校验：`invalid_username`（400）、`password_too_short`（400，少于 8 位）、`invalid_role`（400）、`username_exists`（409）。
- `PUT /api/admin/operators/{id}`（仅 `super_admin`）：支持修改 `display_name`、`role`、`status`（`active` / `disabled`）、`password`（重置密码）。不能停用或降级当前登录的自己（`400 cannot_disable_self` / `400 cannot_demote_self`）；停用或重置密码会立即清空该账号的 `admin_sessions`。停用时若她是某人的协助，协助关系取消，交给她的任务和便签回到原主。
- `GET /api/admin/assistants`：当前管理员的协助，`{ "assistants": [{ "id", "username", "display_name", "role", "status", "created_at" }] }`。
- `POST /api/admin/assistants`：body `{ "assistant_id": 3 }`。目标必须是启用中的管理员（普通运营或另一位超管），不能是自己，否则 `400 invalid_assignee`。她已经在协助别人返回 `409 assistant_taken`。已是自己的协助返回 `200`，新建返回 `201`。
- `DELETE /api/admin/assistants/{assistant_admin_id}`：路径里是管理员 ID。不是自己的协助返回 `404 assistant_not_found`。成功后清掉她在任务和便签上的执行人。
- `PUT /api/admin/tasks/{task_code}`：超级管理员可传 `{ "owner_admin_id": 2 }` 转交任务归属（普通运营传此字段返回 `403 super_admin_required`；目标账号不存在或已停用返回 `400 invalid_owner_admin`）。超级管理员在 `POST /api/admin/tasks` 时也可传 `owner_admin_id` 直接指派。
- **数据隔离规则**：普通运营调用 `GET /api/admin/tasks`、`GET /api/admin/registrations`、`GET /api/admin/execution-orders`、`GET /api/admin/groups`、`GET /api/admin/members`、`GET /api/admin/member-task-stats`、`GET /api/admin/members/{id}` 时，服务端仅返回自己归属范围内的数据；任务、报名和执行单还包括执行人是自己的。达人还包括自己代建的，以及出现在这些任务上的。操作无权处理的报名或执行单返回 `403 admin_forbidden`，访问不在范围内的达人详情返回 `404 member_not_found`。执行人不能改任务正文、归属、报价、门店和老板。仅执行人看到的任务 `delegated` 为 true，且 `internal_quote` 为 `null`。

### 接口令牌

接口令牌给 MCP 和脚本使用，不代替登录会话。表为 `admin_api_tokens`（`migrations/0017_admin_api_tokens.sql`；Worker 首次访问时幂等建表）。只保存 SHA-256，明文只在创建响应里出现一次。

令牌格式为 `dzdp_` 加随机串。调用管理接口时：

```text
Authorization: Bearer dzdp_...
```

令牌所属管理员被停用后，令牌立即不可用；重新启用后，尚未作废的令牌恢复可用。作废是单独操作，作废后不能恢复。

以下两个操作只接受登录会话（Cookie）。用接口令牌调用返回 `401 session_required`：

- `POST /api/admin/change-password`
- `GET/POST /api/admin/api-tokens`、`DELETE /api/admin/api-tokens/{id}`

令牌管理：

- `GET /api/admin/api-tokens`：当前管理员的令牌。超级管理员看到全部，并带 `owner_username`、`owner_display_name`。返回 `{ "tokens": [{ "id", "name", "token_prefix", "created_at", "last_used_at", "revoked_at", "admin_id" }], "mcp_url" }`。不含明文。
- `POST /api/admin/api-tokens`：body `{ "name": "Cursor" }`。名称为空返回 `400 token_name_required`，超过 40 字返回 `400 token_name_too_long`，未作废的令牌已有 10 个返回 `400 too_many_tokens`。成功 `201 { "token": { "id", "name", "token_prefix", "secret", "mcp_url" } }`。
- `DELETE /api/admin/api-tokens/{id}`：作废。不是自己的令牌且不是超级管理员时返回 `404 api_token_not_found`。重复作废仍返回 `{ "revoked": true }`。

### MCP

`POST /mcp`，无状态 JSON-RPC。握手协议接受 `2024-11-05`、`2025-03-26`、`2025-06-18`、`2025-11-25`；客户端要求更新的握手版本时，服务端回应 `2025-11-25`。也接受无握手的 `2026-07-28`：客户端在每次请求的 `_meta["io.modelcontextprotocol/protocolVersion"]` 里带上该版本，并可先调用 `server/discover`。必须带上面的接口令牌，否则 HTTP `401`，错误码 `-32001`。

- `initialize`、`server/discover`、`ping`、`tools/list`、`tools/call`。
- 工具名以 `dzdp_` 开头，参数和返回值与对应的管理接口一致。调用失败时 `result.isError` 为 true，`structuredContent.error` 是接口的错误码。
- 工具清单在 `src/mcp.js` 的 `ADMIN_TOOLS`。新增管理接口时在这里加一条；修改查询参数、请求字段或字段含义时，同一改动里更新对应工具的说明和参数；产品不再使用的接口从清单删除。工具转发到已有接口，不复制业务逻辑。
- 登录会话不能调用 `/mcp`。接口令牌也不能创建令牌或修改密码。

## 读取任务

`GET /api/tasks/{task_code}`

前端使用六位任务码，不暴露数据库内部任务 ID。返回 `{ "task": { "task_code", "title", "content", "status", "created_at", "updated_at" } }`，其中 `content` 为服务端按任务模板拼装后的正文（旧任务原样返回），**不包含报价**。`status` 为 `active` 或 `closed`；任务不存在返回 `404 task_not_found`。

## 任务模板与要求选项

任务创建和编辑共用同一套字段（`task_type` 为空的旧任务仍可只传 `content`）：

| 字段 | 说明 |
|---|---|
| `title` | 必填，最长 100 字 |
| `task_type` | 必填：`online`（线上单）或 `offline`（线下到店单） |
| `requirement_ids` | 勾选的要求项 ID 数组，必须存在于要求选项配置中且已启用（编辑已选中的旧任务时允许保留已停用项） |
| `extra_requirements` | 补充要求，每行一条，最长 1000 字 |
| `visit_address` / `visit_time` | 仅 `offline` 生效，各最长 200 / 100 字，可为空 |
| `free_text` | 自由填写，原样展示，最长 2000 字 |
| `internal_quote` | 报价，仅后台可见，最长 100 字 |
| `shop_id` | 关联门店 ID，可为 `null`。新选的门店必须启用中，且普通运营只能选自己的门店（否则 `400 invalid_shop`）；编辑时保持原门店不变不受此限制 |
| `voucher_default` | 是否默认需要买券（布尔），生成执行单时作为默认值；线上单需要买券时执行单多一个「核销」步骤 |
| `settle_amount` | 达人结算价，单位元，最多两位小数（如 `"35.5"`），传空字符串或 `null` 清空；不合法返回 `400 invalid_settle_amount`。数据库按分保存，仅后台可见 |
| `copies` | 发评文案。后台传字符串数组，每项一条。文案管理页 `/admin/tasks/{task_code}/copies` 保存时只提交文案相关字段；批量粘贴和 txt 导入先拆成数组再提交。传字符串时仍按空行拆分，供接口使用。`copy_outline_only` 为 true 时整段是一条要点。只替换还没用过的文案，已分给执行单的保持不变。单条最长 2000 字，最多 200 条，否则 `400 copy_too_long` 或 `400 too_many_copies` |
| `copy_outline_only` | 是否只给要点。为 true 时，复制给达人不会占用文案，每个达人收到同一段 |
| `copy_image_count` | 图片张数，0 到 30 的整数，写进发给达人的消息。空字符串或 `null` 清空。不合法返回 `400 invalid_copy_image_count` |
| `owner_admin_id` | 仅超管可传。转交归属时执行人清掉 |
| `assignee_admin_id` | 执行人。`null` 表示归属人自己做。必须是当前归属人的协助，否则 `400 invalid_assignee`。只有归属人能改 |

`shop_id` / `voucher_default` / `settle_amount` / `copies` / `copy_outline_only` / `copy_image_count` 只在请求中出现时才会修改。`GET /api/admin/tasks` 与 `PUT` 返回的任务额外带 `shop_id`、`shop_name`、`shop_industry_id`、`voucher_default`、`settle_amount`（元）、`plaza_visible`、`headcount`、`quota_cadence`（`daily` / `weekly` / `monthly`，未选为 `null`）、`registration_count`（报名账号数）、`pending_count`（尚未批准且未拒绝）、`selected_count`（未取消执行单，含直接指派）、`copy_outline_only`、`copy_image_count`、`copies_text`（还没用过的文案）、`unused_copies`（未用文案数组）、`used_copies`（已分给执行单的文案，含达人编号）和 `unused_copy_count`。`GET` 另带 `open_gap`（进行中且已设名额、已选周期时，已开放日期还缺的合计；否则为 `null`）。前台 `GET /api/tasks/{task_code}` 不返回这些字段。文案表是 `task_copies`（`migrations/0029_task_copies.sql`）。

- `POST /api/admin/tasks`：创建。成功返回 `201 { "task_id", "task_code", "owner_admin_id" }`。
- `PUT /api/admin/tasks/{task_code}`：编辑整张表单（前端总是提交全部字段）。只传 `owner_admin_id` 时仅做归属转交（仅超管），并清掉执行人。只传 `assignee_admin_id` 时只改执行人；`null` 收回。归属变化时忽略同时传来的执行人。只传 `status`（`active` / `closed`）时关闭或重新开启任务；关闭后前台不能再报名，已有执行单保留。`status` 不是这两个值返回 `400 invalid_status`。运营只能编辑自己名下的任务（越权返回 `403 admin_forbidden`）。把任务交给她时，归属人写在这张任务上、还没勾完的便签一起过去；收回时这些便签回来。成功返回更新后的 `task`。
- `POST /api/admin/shops/{id}/assign`：body `{ "assignee_admin_id": 3 }` 或 `null`。把这家店里归属当前管理员的全部任务写成同一个执行人，并带走挂在这家店或这些任务上、还没勾完的便签。不另存店的负责人。之后新建的任务不自动跟上。不是自己的协助返回 `400 invalid_assignee`。非超管且不是门店归属人返回 `404 shop_not_found`。返回 `{ "updated", "assignee_admin_id" }`。
- `GET /api/admin/tasks/{task_code}/member?member_code=002`：排人时按编号查找。`2` 与 `002` 等价。返回 `{ "member", "accounts", "executions" }`，不含找回码。无权或找不到返回 `404 member_not_found`。超管归属的任务按该超管的可见范围；普通运营归属只返回对方自己能看见的达人。
- 旧版兼容：只传 `content`（不传 `task_type`）时按自由正文保存，`task_type` 为空。
- 错误码（均为 400）：`title_required`、`task_type_required`、`invalid_task_type`、`invalid_requirement`、`task_field_too_long`（附 `field`）、`title_and_content_required`。
- `POST /api/admin/task-preview`：传入表单字段，返回 `{ "content", "guide", "warnings" }`。`content` 是报名要求；`guide` 是执行步骤按当前门店和套餐展开后的段落。

执行步骤是一篇正文 `brief_body`，模板上对应字段是 `body`。文字变量：`{{门店名}}` `{{门店地址}}` `{{套餐名}}` `{{套餐价}}` `{{到店地址}}` `{{到店时间}}`。图片变量：`{{门店主页}}` `{{门头}}` `{{套餐图}}`，按上传顺序换成这家店或这个套餐已经上传的图。不认识的变量返回 `400 invalid_placeholder`。正文最长 20000 字，超长返回 `400 task_field_too_long`（`field` 为 `brief_body`）。

选了模板又没传 `brief_body`，就把模板正文抄到这单上。之后改模板不会自动改这单。`POST /api/admin/tasks/{task_code}/brief/sync` 用模板正文覆盖这一单。没关联模板返回 `400 brief_template_required`。

`brief_template` 传模板名称，或 `brief_template_id` 传 ID。空字符串或 `null` 表示不使用模板。同名多条返回 `409 brief_template_ambiguous`。模板不存在返回 `404 brief_template_not_found`。

还没写成正文的旧任务，读的时候把原来的步骤编成正文：标题、正文，勾过的截图类型变成对应的图片变量。只传旧的 `task_steps`、不传 `brief_body` 时，同样编成正文再保存。

- `GET /api/admin/brief-templates?status=&task_type=`：当前管理员能用的模板（全部通用模板和自己的私有模板）。每条带 `body`。另带 `placeholders`（`kind` 为 `text` 或 `image`）。
- `POST /api/admin/brief-templates`：body `{ "name", "task_type", "scope", "body" }`。普通运营只能建 `private`，传 `global` 返回 `403 super_admin_required`。同范围已有同名启用模板返回 `409 brief_template_exists`。
- `PUT /api/admin/brief-templates/{id}`：只改传入的字段。`body` 有变化时 `version` 加 1，已经抄出去的任务不变。通用模板只有超管能改，否则 `403 admin_forbidden`。
- `POST /api/admin/brief-preview`：body `{ "body", "shop_id", "package_id", "visit_address", "visit_time" }`，返回 `{ "guide", "warnings" }`。`guide` 按正文顺序交替出现 `{ "type": "text", "text" }` 和 `{ "type": "images", "slot", "urls" }`。没有图的图片变量放进 `warnings`（`code` 为 `slot_empty`），不出现在 `guide` 里。
- `GET /api/admin/tasks` 每条任务带 `brief_body`、`brief_template_id`、`brief_template_name`、`brief_template_version`、`brief_template_latest_version`。两个版本号不同，表示模板有更新，要点覆盖才会换上。
- 前台 `GET /api/tasks/{task_code}` 的 `guide` 是替换变量之后的整篇步骤，报名前后都返回。`content` 只含报名要求。
- `GET /api/tasks/{task_code}/progress` 也返回同一份 `guide`。报名之后前台仍展示整篇步骤，不按当前执行阶段收起。

后台 MCP 的 `dzdp_create_task`、`dzdp_update_task`、`dzdp_list_brief_templates`、`dzdp_create_brief_template`、`dzdp_update_brief_template`、`dzdp_preview_brief`、`dzdp_sync_task_brief` 接受同样的字段。

## 知识库

正文、权限和每月检索次数在 D1（`migrations/0039_knowledge.sql`，Worker 首次访问时也会建表）。切段和语义检索由 Cloudflare AI Search 完成。对话框、发评文案页和执行说明编辑可以检索；账号检查不调用。

- `GET /api/admin/knowledge?kind=`：当前管理员能看的文档。普通运营看全局和自己的私有。`kind` 可为 `article`、`brief_template`、`task_brief`、`task_copies`。
- `POST /api/admin/knowledge`：手写文章 `{ title, body, scope }`。同一归属下标题已存在则覆盖。普通运营写 `global` 返回 `403 knowledge_forbidden`。标题或正文不合法返回 `400 invalid_knowledge`。
- `GET /api/admin/knowledge/{id}`、`PUT /api/admin/knowledge/{id}`：读取或修改手写文章。同步来的执行说明和发评文案不能在这里改，返回 `403 knowledge_forbidden`。看不见返回 `404 knowledge_not_found`。
- `POST /api/admin/knowledge/{id}/disable`：停用一篇手写文章。
- `POST /api/admin/knowledge/search`：`{ query, kind? }`，最多 8 条，每条有 `doc_id`、`title`、`kind`、`excerpt`、`task_code` 或 `template_id`。`semantic: false` 表示这次是标题和正文的包含匹配。本月语义检索用完返回 `429 knowledge_quota_exceeded`。
- `GET /api/admin/knowledge/usage`：`{ month, queries, limit, semantic }`。
- `PUT /api/admin/knowledge/limits`：仅超管，`{ monthly_queries }`，0 到 5000。不合法返回 `400 invalid_knowledge_limits`。默认 800。0 表示关闭语义检索。
- `POST /api/admin/knowledge/reindex`：仅超管，把已有模板、任务步骤和未用发评文案重新写入。

保存执行说明模板、任务步骤或任务上的未用发评文案后，会同步成知识库文档。上传失败不影响原来的保存。手机号和 `wxid_` 不会进索引。

MCP：`dzdp_list_knowledge`、`dzdp_get_knowledge`、`dzdp_upsert_knowledge`、`dzdp_update_knowledge`、`dzdp_disable_knowledge`、`dzdp_search_knowledge`、`dzdp_get_knowledge_usage`、`dzdp_update_knowledge_limits`、`dzdp_reindex_knowledge`。

- `GET /api/admin/tasks` 每条记录包含 `task_type`、`requirement_ids`、各模板字段、`internal_quote` 与拼装后的 `content`。
- `GET /api/plaza/tasks`：公开返回已启用接单广场展示的进行中任务，仅含 `task_code`、`title`、`task_type`、`visit_address`。后台通过 `PUT /api/admin/tasks/{task_code}` 传 `plaza_visible: true|false` 控制展示。名额为 0，或已开放的日期都已满，不返回该任务。

### 要求选项配置

- `GET /api/admin/task-options`：返回 `{ "groups": [{ "id": "basic" | "optional", "label", "options": [{ "id", "text", "enabled", "default" }] }] }`。所有管理员可读。
- `PUT /api/admin/task-options`：仅 `super_admin`，普通运营返回 `403 super_admin_required`。body 为完整的 `groups`，新增选项的 `id` 传空字符串由服务端分配（`opt_` 开头）。
  - 分组固定为 `basic`（基础要求，默认勾选）与 `optional`（可选要求）；单组最多 30 项。
  - 选项文字不能为空且最长 60 字（`400 invalid_option_text`）。
  - 已存在的选项不能删除，缺失时返回 `400 option_cannot_be_removed`；可以用 `enabled: false` 停用。停用后新建任务不再可选，已发布任务仍展示。
  - 修改文字会实时影响已发布任务的达人端正文（正文由服务端现拼）。
  - 其他错误码：`invalid_task_options`（400）、`too_many_options`（400）。

## 门店库与行业配置

门店保存在 `shops` 表（`migrations/0015_shops.sql`；CI 不跑迁移，Worker 首次访问时幂等建表并给 `tasks` 补列）。

### 行业配置

- `GET /api/admin/industries`：所有管理员可读，返回 `{ "majors": [{ "id", "label", "enabled", "frequency", "children": [] }] }`。`frequency` 为 `daily`（高频）或 `rare`（低频）。未保存过时返回默认标签：高频是餐饮、休闲娱乐、酒店；低频包括律所、培训、奢侈品回收、化妆、鱼缸清洗、装修等。`children` 只为兼容旧调用，新标签为空数组。
- `PUT /api/admin/industries`：仅 `super_admin`（否则 `403 super_admin_required`）。body 为完整的 `majors`；新增标签的 `id` 传空字符串，由服务端分配（`ind_` 开头）。
  - 名称不能为空且最长 30 字：`400 invalid_industry_label`；
  - 已有的行业不能删除：`400 industry_cannot_be_removed`，可以用 `enabled: false` 停用；
  - `frequency` 只能是 `daily` 或 `rare`，缺省时餐饮、休闲娱乐、酒店为 `daily`，其余为 `rare`。传入其他值：`400 invalid_industries`；
  - 结构不合法、超过 200 个标签或单个标签超过 60 个旧中类：`400 invalid_industries`。
- 配置保存在 `app_settings`（key `industry_options`）。若库里仍是旧的大众点评频道树，读取时会换成这套标签。门店上的旧行业 id 也会改成对应标签（例如火锅并入餐饮，化妆/纹绣并入化妆）；即使这份配置从未保存过、门店上直接写着旧 id，也会改。手填且对不上的名称会保留为低频标签。

### 门店

- `GET /api/admin/shops?status=active|disabled`：超管返回全部门店并带 `owner_username` / `owner_display_name`；普通运营只返回自己创建的门店。每项包含 `id`、`name`、`dianping_shop_id`、`industry_id`、`industry_label`（如「律所」「餐饮」）、`address`、`status`、`owner_admin_id`、`task_count`、`created_at`、`updated_at`。
- `POST /api/admin/shops`：新建门店，归属当前管理员。body `{ "name", "industry", "industry_id", "dianping_shop_id", "address" }`，成功返回 `201 { "shop" }`。
- `PUT /api/admin/shops/{id}`：修改门店（整体替换），可额外传 `status`（`active` / `disabled`）。只能修改自己的门店（超管可改全部），否则 `404 shop_not_found`。
- 行业可以手填。传 `industry`（名称，最长 30 字）时：与已启用行业的展示名或唯一自身名称相同则复用其 `industry_id`；否则追加为一个新的启用低频标签并写入 `industry_options`，之后会出现在可选项里。空字符串表示不填行业。不传 `industry` 时仍按 `industry_id` 处理。两者同时传时以 `industry` 为准。修改门店时，若名称与该门店当前行业展示名相同，则保留原 `industry_id`（包括已停用的行业）。想把新手填标签改成高频，在行业配置里改 `frequency`。
- 校验（均为 400）：`shop_name_required`；`shop_field_too_long`（附 `field`，名称最长 100 字、地址最长 200 字）；`invalid_dianping_shop_id`（只能是字母、数字、下划线、短横线，最长 64）；`invalid_industry`（按 `industry_id` 选择时，行业不存在，或新选了已停用的行业）；`invalid_industry_label`（手填名称超过 30 字）；`too_many_industries`（标签已达 200 个，无法再新增）；`invalid_status`。
- 门店不能删除，只能停用；停用后任务表单不再列出，已关联的任务不受影响。
- 门店表单接受老板：`merchant`（名称，最长 100 字）在门店归属运营下找同名启用老板，没有就新建；空字符串表示不挂老板；或者传 `merchant_id`（须启用中且与门店同一归属运营，否则 `400 invalid_merchant`）。两个都不传时保持不变。返回的门店带 `merchant_id`、`merchant_name`、`merchant_exclusive_shops`、`merchant_cooldown_days`、`merged_into_id`。
- 同一归属运营下，点评门店 ID 和已有的未合并启用门店重复时，新建和修改都返回 `409 shop_exists { "shop_id" }`，调用方直接使用那条门店。跨运营不拦截。
- 已合并的门店不能再启用：`400 shop_merged { "merged_into_id" }`。
- `GET /api/admin/shops?merchant_id=` 只看某个老板的门店。
- `GET /api/admin/shops/{id}`：门店详情，返回 `{ "shop", "merchant", "tasks" }`。`tasks` 每项含 `task_code`、`title`、`status`、`task_type`、`created_at`，普通运营只看到自己的任务。不可见返回 `404 shop_not_found`。
- `GET /api/admin/shops/duplicates`：疑似重复门店，`{ "groups": [{ "reasons": ["dianping_shop_id" | "name"], "suggested_target_id", "shops": [...] }] }`。只在同一归属运营内、未合并的启用门店里分组；点评门店 ID 相同或规范化后店名相同即视为一组。`suggested_target_id` 是任务最多（相同时 ID 最小）的门店。
- `POST /api/admin/shops/merge`：body `{ "target_id", "source_ids": [..] }`，`source_ids` 1–20 个。被合并门店的任务改挂到目标门店；被合并门店停用并记录 `merged_into_id`，之前合并到它们的门店也改指向目标门店；目标门店空着的点评门店 ID、行业、地址、老板用被合并门店的补上（老板须同一归属运营）。返回 `{ "target_id", "merged_ids", "moved_task_count", "shop" }`。门店不可见返回 `404 shop_not_found`；目标未启用、已合并，被合并门店已合并过，或参数不合法返回 `400 invalid_shop_merge`。不能撤销。

### 老板

老板保存在 `merchants` 表（`migrations/0030_merchants.sql`；CI 不跑迁移，Worker 首次访问时幂等建表并给 `shops` 补 `merchant_id`、`merged_into_id`）。老板按归属运营隔离：普通运营只看到、只能操作自己的老板，超管看全部；门店只能挂到同一归属运营的老板下。

- `GET /api/admin/merchants?status=active|disabled`：每项含 `id`、`name`、`contact`、`note`、`exclusive_shops`（布尔）、`cooldown_days`（`null` 表示永不重复）、`status`、`owner_admin_id`、`owner_username`、`owner_display_name`、`shop_count`（未合并的门店数）、`task_count`。
- `GET /api/admin/merchants/{id}`：返回 `{ "merchant", "shops" }`。
- `POST /api/admin/merchants`：body `{ "name", "contact", "note", "exclusive_shops", "cooldown_days", "shop_ids" }`，只有 `name` 必填；`shop_ids` 可选，同时把门店挂上来。归属当前管理员。成功返回 `201 { "merchant", "shops" }`。当前管理员已有同名启用老板时返回 `409 merchant_exists { "merchant_id" }`。
- `PUT /api/admin/merchants/{id}`：**只改传入的字段**，可传 `status`（`active` / `disabled`）。改名与同归属运营下其他启用老板重名时返回 `409 merchant_exists`。返回 `{ "merchant", "shops" }`。
- `POST /api/admin/merchants/{id}/shops`：body `{ "shop_ids": [3, 5], "detach": false }`，批量挂门店；`detach: true` 解除（只解除当前挂在这个老板下的门店）。门店须存在、未合并、当前管理员可见，且与老板同一归属运营，否则整批不写入，返回 `400 invalid_shops { "shop_ids": [不合格的门店] }`。返回 `{ "merchant", "shops", "updated" }`。
- 字段含义：`exclusive_shops` 为真时，评过旗下一家门店的账号再报其他门店会被标为冲突（`merchant_reviewed`）；`cooldown_days` 为 1–3650 的整数，同一账号隔这么多天可以再评同一家店（超过冷却期降为 `shop_reviewed_before` 提醒），开启互斥时同老板其他门店也按这个天数算。
- 错误码：`merchant_name_required`、`merchant_field_too_long`（附 `field`）、`invalid_cooldown_days`、`invalid_status`、`invalid_shops`（均为 400）；`merchant_not_found`（404，不存在或无权查看）；`merchant_exists`（409）。
- 老板只能停用，不能删除。

## 提交报名

`POST /api/tasks/{task_code}/registrations`

需要达人会话凭证，且凭证必须属于 `member_id`。

```json
{"member_id":1,"platform_account_ids":[14,16],"group_id":3}
```

`platform_account_ids` 至少选择一个，且所有账号必须属于当前达人。`group_id` 可以省略，表示任务来自未知群。

- 任务不存在：`404 task_not_found`；
- 任务不是 `active`：`409 task_closed`；
- 账号不属于当前达人：`400 invalid_platform_accounts`；
- 同一任务、达人和群再次报名时，会复用原报名并追加尚未关联的平台账号；已关联账号保持幂等。成功返回 `200 { "registration_id", "success": true, "added_account_ids": [], "already_present_account_ids": [] }`。首次报名仍返回 `201 { "registration_id", "success": true }`。

管理员也可以代达人报名：`POST /api/admin/tasks/{task_code}/registrations`，body 与公开报名相同（`member_id`、`platform_account_ids`，可选 `group_id`）。任务归属运营或超级管理员可调用；普通运营只能选择自己可见的达人。首次成功返回 `201 { "registration_id", "success": true }`；如果该任务、达人和群已有报名，则返回 `200` 并追加缺少的账号，后续仍按普通报名流程在报名名单中批准并生成执行单。

管理员也可以直接指派，无需报名：`POST /api/admin/tasks/{task_code}/assignments`，body `{ "member_id": 1, "platform_account_ids": [14, 16] }`。线上单可另传 `review_date`（`YYYY-MM-DD`），线下单必须传 `visit_date`。接口直接创建执行单，`registration_id` 为 `null`；已有同任务同账号未取消执行单的项目会跳过，返回 `{ "created", "skipped", "placed_later", "schedule" }`。步骤日期见下面「批量生成」。日期格式不对返回 `400 invalid_date`，线下单没传到店日返回 `400 visit_date_required`。权限和任务状态校验与管理员代报名一致。

## 名额

名额是固定任务填一次的周期数量：每天、每周或每月要几个账号。日期按北京时间。按天预先开放今天起 7 天；按周、按月开放当前这一期和下一期。一张执行单占哪一期，按发评完成日；还没发评则按发评计划日期；两个都没有时按执行单创建日。发评日不在已开放日期里的执行单不再占名额。临时改数量时再改这个数。

- `GET /api/admin/quotas`：进行中的任务。可带 `task_code` 只看一个。每项含当前这一期的 `period_start`、`period_end`、`period_label`、`completed`、`scheduled`、`occupied`、`gap`、`over`，紧接着一期的 `next_*`，以及 `later_gap`（当前这一期之后、已经开放的日期还缺的合计）。`periods` 列出全部已开放日期，每项含 `start`、`end`、`label`、`completed`、`scheduled`、`occupied`、`gap`、`over`。按天是 7 天，按周、按月是 2 期。`fillable` 是这次补齐会生成的执行单数。
- `PUT /api/admin/tasks/{task_code}/quota`：body `{ "headcount": 3, "cadence": "weekly" }` 设置。`cadence` 为 `daily`、`weekly` 或 `monthly`。`headcount` 为 0 到 500 的整数，0 表示已开放日期都不招人。`{ "headcount": null }` 清除数量和周期。数量不合法或设置时没给周期，返回 `400 invalid_quota`。
- `POST /api/admin/tasks/{task_code}/quota/fill`：从最早还有空位的已开放日期开始补。发评计划日期写成这一期的开始日（当前这一期是今天；后面写成该日，或该周、该月的第一天）。线上单的前置和核销写在发评前一天且不早于今天，验收和结算与发评同一天。线下单的到店写在发评前一天且不早于今天，前置写今天。派单都写今天。body 可带 `period_start`（`YYYY-MM-DD`），只补这一期；不传则补全部已开放日期。日期不是已开放的某一期开始日时返回 `400 invalid_quota_period`。红色冲突标签的账号跳过，返回里的 `skipped_conflict` 是被跳过的冲突条数。任务要求含「只收一人一号」时，同一个达人只补一个账号。未设名额或未选周期返回 `400 quota_required`。成功返回 `{ "created", "created_next", "skipped_conflict", "selected", "gap", "next_selected", "next_gap" }`，`created_next` 是排到当前这一期之后的数量。只补后面某一期时，`created` 是这一期新排上的数量，`created_next` 为 0。
- 部署前执行 `migrations/0028_task_headcount.sql` 和 `migrations/0034_task_quota_cadence.sql`。Worker 首次访问也会幂等补列。旧的排期目标表由 `migrations/0033_drop_task_schedule_goals.sql` 删除。

## 运营主页

`GET /api/admin/home` 回答今天的安排做完没有，并带上明天的安排。日期是北京时间。普通运营只看自己要做的：归属是自己且没交给别人，或执行人是自己。超级管理员默认也只看自己要做的，`?scope=all` 才看全部执行单，件数不因交出减少。返回里多 `delegated`：只看自己时，交出去的任务和便签在这里，不进安排和还剩；`scope=all` 时 `delegated` 为 `{ "tasks": [], "notes": [] }`。执行人看到交来的步骤和空位时，该项 `delegated` 为 true。

返回 `today`、`tomorrow`、`scope`、`summary`、`open`、`done`、`next_day`、`seats`、`notes`、`intents`、`targets`、`delegated`。`next_day` 的形状和今天一样，是 `summary`、`open`、`done`。`intents` 是还没排上、也没划掉的意向，不计入安排和还剩。

- `summary.planned` 是今天安排的件数：当前步骤计划在今天且还没做完的，加上计划在今天并且今天做完的（每张执行单一件），再加上今天待排人的空位数（`summary.unfilled`，含按天任务明天还缺的名额）。完成日早于今天的不进今天。逾期不计入安排。空位不写入执行单。
- `summary.done` 是其中已经做完的件数，`summary.remaining` 是还剩的。`summary.overdue` 是当前步骤早于今天的张数。`summary.unplanned` 是待执行、当前步骤没有计划日期的张数，只计数，不进 `open`。当前步骤是派单或结算、还没写计划日期的例外：放进 `open`（`step` 为 `dispatch` 或 `settle`，`planned_date` 为空，`overdue` 为 false），并计入还剩，不算进 `unplanned`。后台点击没写日期后打开执行单列表，并只显示这些单（`/admin/executions?unplanned=1`）。当前步骤计划在今天之后的不出现，包括计划在以后的派单和结算。
- `summary.settled_count` 是今天结算的笔数，`summary.settled_amount` 是这些金额的合计（元）；一笔都没填金额时为 `null`。
- `open` 是还没做完的当前步骤，`overdue` 为真表示早于今天。线下单的 `open` 和 `done` 带 `visit_date`（到店步骤的计划日期；没写计划时用完成日；线上单为 `null`）。`done` 里今天结算的 `kind` 为 `settle`，带 `settle_amount`（元）和 `included`（同一天完成的其他步骤名称，主页完成区不展开这些名称）。其余今天做完的步骤每张执行单只留最远的一步，`counts_as_plan` 表示它算进今天的安排。完成日早于今天的不进 `done`。
- `next_day.open` 是有步骤计划在明天、且这一步还没做完的执行单。展示的是计划在明天的那一步；上一步还没完成时带 `waiting_on`（上一步名称）和 `action_step`（现在实际该完成的步骤）。带上已有的执行单备注 `note`。计划在明天但完成日早于明天的，不放进 `next_day`，只留在今天的完成区。`next_day.done` 只保留完成日就是明天的，每张只留最后一步。`next_day.summary` 用同一套件数：安排、已做、还剩；逾期和没写日期在明天里都是 0。
- `seats.today` 是今天的待排人，一项一个任务的一个日期：按天是今天还缺的名额，再加上明天还缺的名额（明天发评今天排）；按周只在周六和周日还缺时出现；按月只在当月最后三天还缺时出现。每项含 `task_code`、`title`、`task_type`（`online` 或 `offline`）、`voucher_default`、`shop_id`、`shop_name`、`owner_name`、`cadence`、`headcount`、`occupied`、`gap`、`period_start`、`period_end`、`period_label`，以及这张任务还没排上的意向 `intents`、`intent_count`、`unmatched_intent_count`。`intents` 每条含 `id`、`who_text`、`note`、`member_id`、`member_code`、`wechat_nickname`、`unmatched`。只挂了店、还没挂任务的意向不进空位。意向不占名额，也不改 `gap`。`gap` 是还缺人数，一家店缺 2 个仍是一项。这些人数加进今天的 `planned`、`remaining` 和 `unfilled`。`seats.tomorrow` 只含按天任务明天的空位，并同样加进 `next_day.summary`。`seats.later` 是还没到截止的按周、按月空位，不占今天的件数，同样带意向。`seats.missed_yesterday` 是昨天按天空位没排满的店数（同一家店多张任务只记一家；今天才建的任务不记）。
- `notes` 是自己还在做的便签（作者是自己且没交给别人，或执行人是自己），加上今天勾完的。读取主页时，没勾完且 `due_on` 早于今天的便签会把 `due_on` 改成今天；作者或执行人谁先打开都顺延。`due_on` 晚于今天的属于以后；后台在「明天」里新记的便签 `due_on` 写成明天，到了那一天才回到今天。`targets.tasks` / `targets.shops` 给便签选择挂靠。
- `delegated.tasks` 按任务列出 `task_code`、`title`、`shop_name`、`assignee_name`、`remaining`（还没做完的步骤加上今天待排人的缺口）和跟着过去的 `notes`。空任务也保留，方便收回。`delegated.notes` 是没挂到这些任务上的单独便签。

`POST /api/admin/notes`，body `{ "body": "今天再约 2 个", "shop_id": 1, "task_id": 3, "due_on": "2026-12-05", "assignee_admin_id": 3 }`。`body` 必填，1 到 200 字。空内容 `400 note_required`，超长 `400 operator_note_too_long`，日期非法 `400 invalid_date`。任务或门店不存在、已停用或无权使用返回 `400 invalid_task` / `400 invalid_shop`。执行人不是自己的协助返回 `400 invalid_assignee`。只挂任务、没挂门店时，记下任务上的门店。成功 `201`，返回 `{ "note" }`。

`PUT /api/admin/notes/{id}` 只改传入的字段。作者可改正文、关联、日期、`assignee_admin_id` 和勾完。执行人只能传 `done`，改别的返回 `403 note_forbidden`。`done: true` 把 `done_on` 写成今天，`done: false` 重新打开。既不是作者也不是执行人返回 `404 note_not_found`。`DELETE` 只有作者可以，执行人返回 `403 note_forbidden`。成功返回 `{ "deleted": true }`。

表 `operator_notes` 见 `migrations/0036_operator_notes.sql`。Worker 首次访问也会建表。

## 意向

运营从微信记下「谁想做哪张任务」。不选账号、不写日期、不占名额。今天主页的待排人会带上这张任务还没排上的意向；从意向排人时，如果这张任务还有空位，日期跟最近一期空位走。记下之后又生成该达人在这张任务上的未取消执行单，对应意向变为 `placed`。记下之前就有的未取消执行单不拦截，意向继续留着，并带上之前那张单。

`GET /api/admin/intents` 默认返回 `status=open`。可传 `task_code`、`status`（`open` / `dismissed` / `placed` / `all`）、`scope=all`（仅超管）。每条含 `who_text`、`note`、`member_id`、`member_code`、`unmatched`、`task_code`、`shop_name`、`prior_order_id`、`prior_status`。`prior_status` 为 `completed` 表示做过，`pending` 表示进行中，没有未取消执行单时为 `null`。

`POST /api/admin/intents`，body `{ "who": "002", "note": "这周有空", "task_code": "AB12CD" }`。`who` 必填，1 到 60 字。`task_code`、`task_id`、`shop_id` 至少给一个。只给门店且这家店只有一张进行中、当前管理员能做的任务时，自动挂上那张任务。`who` 先按编号（`2` 与 `002` 等价），再按微信号，再按唯一微信昵称对达人；对不上则留下原文，`unmatched` 为 true。对上达人且这张任务已有未取消执行单时仍返回 `201`，意向挂在该达人上，并带 `prior_status`。同一人同一任务已有未划掉意向返回 `409 intent_exists`。空 who `400 intent_who_required`，没给任务也没给门店 `400 intent_target_required`。成功 `201`，返回 `{ "intent" }`。

`PUT /api/admin/intents/{id}` 可改 `status`（`open` / `dismissed`）、`member_id`、`note`、`who`、任务或门店。划掉后不进今天的意向列表。挂到达人时，如果记下之后已经有未取消执行单，变为 `placed`；记下之前就有的执行单不收掉这条意向。找不到返回 `404 intent_not_found`。

表 `task_intents` 见 `migrations/0043_task_intents.sql`。Worker 首次访问也会建表。

### 推荐达人

`GET /api/admin/tasks/{task_code}/recommendations`

从候选人里、且尚未报名或被指派到该任务的大众点评账号中，按报名匹配规则打分。有红色冲突标签的账号不返回。按 `match.score` 从高到低，最多 20 条。归属人查看时，候选人是自己能看见的达人。执行人查看时，候选人改用任务归属人的可见范围：归属是超级管理员则不限成员，归属是普通运营则只用对方能看见的。其他运营的任务仍只显示「其他运营」。任务不存在或无权查看返回 `404 task_not_found` 或 `403 admin_forbidden`。

```json
{
  "task_code": "AB12CD",
  "title": "任务标题",
  "status": "active",
  "scope": "all",
  "one_account": false,
  "considered": 40,
  "matched": 18,
  "conflicts": 6,
  "notes": ["限上海IP 无法根据现有资料判断"],
  "recommendations": [
    {
      "member_id": 2,
      "member_code": "2",
      "wechat_id": "wx_example",
      "wechat_nickname": null,
      "platform_account_id": 9,
      "phone": "13800138000",
      "uid": "8000335018",
      "vip_level": "V5",
      "meituan_level": null,
      "nickname": null,
      "review_status": "approved",
      "match": { "score": 74, "tags": [], "history": { "industries": [], "recent": null } }
    }
  ]
}
```

- `scope`：超级管理员为 `all`（全部达人）；普通运营为 `own`（自己代建，或报名过自己任务的达人）。
- `one_account`：任务要求包含「只收一人一号」时为 `true`。此时已有报名或未取消执行单的达人整人排除，其余每人只保留分数最高的一个账号。
- `considered`：排除已报名、已指派之后拿去打分的账号数。
- `matched`：没有红色冲突、且按一人一号去重之后的账号数。
- `conflicts`：因红色冲突被排除的账号数，发生在一人一号去重之前。
- `notes`：无法自动判断的要求。目前包括勾选了「限上海IP」，以及任务写了补充要求。
- `recommendations` 不返回找回码。`match` 的形状与报名名单相同。比对仍跨运营，其他运营的任务只显示「其他运营」。
- 这个接口只列出人选。把人选记入报名仍调用 `POST /api/admin/tasks/{task_code}/registrations`。

### 邀约排序

`GET /api/admin/tasks/{task_code}/invite-ranks`

一次返回两段名单，方便按顺序约人。`registered` 是这张任务已报名、尚未拒绝的人，加上查询参数 `member_codes` 点名的人。`unregistered` 是其余可见达人。两段都排除已有未取消执行单的人，以及红色冲突账号。同一人只留一个账号，已审核优先。排序依次看：7 天单量更少、14 天单量更少、30 天单量更少、最近一单更早、账号已审核。每行返回 `orders_7d`、`orders_14d`、`orders_30d`。`recent_7d` 与 `orders_7d` 相同。`limit` 默认 20，最多 50。`member_codes` 为逗号分隔编号，`2` 和 `002` 等价。点名但找不到、已排上或有红色冲突的人放在 `skipped`。不返回找回码。任务不存在或无权查看返回 `404 task_not_found` 或 `403 admin_forbidden`。

```json
{
  "task_code": "SSR7Q6",
  "title": "鱼池清洗",
  "status": "active",
  "scope": "all",
  "notes": [],
  "registered": [],
  "unregistered": [
    {
      "member_id": 2,
      "member_code": "002",
      "wechat_nickname": null,
      "platform_account_id": 9,
      "vip_level": "V5",
      "review_status": "approved",
      "registered": false,
      "completed_count": 0,
      "pending_count": 0,
      "orders_7d": 0,
      "orders_14d": 0,
      "orders_30d": 0,
      "recent_7d": 0,
      "last_done_on": null
    }
  ],
  "registered_total": 0,
  "unregistered_total": 1,
  "skipped": [{ "member_code": "068", "reason": "shop_reviewed", "text": "评过本店" }]
}
```

## 达人进度

`GET /api/tasks/{task_code}/progress`，需要达人登录凭证 `Authorization: Bearer {member_token}`。未登录返回 `401 member_auth_required`。

返回该达人在这个任务上的报名账号和直接指派的执行单：

```json
{"registered":true,"accounts":[{"platform_account_id":7,"uid":"8000335018","status":"selected","step":"review","step_label":"待发评"}],"copy_text":"已入选「任务标题」\n专属编号：004\n请把群昵称改成：004\nUID 8000335018 · 待发评"}
```

- `status`：`waiting` 待筛选、`selected` 已入选、`rejected` 未入选、`completed` 已完成。
- `step` 只在已入选时有当前步骤；`step_label` 用于展示。
- `copy_text` 仅在有已入选或已完成的账号时返回，给达人复制对接说明。没有入选时为 `null`。
- 不返回报价、结算价、其他达人或其他运营的任务内容。

## 管理员查看报名

`GET /api/admin/registrations?task_code=M3P8X1`

返回按平台账号展开的报名记录，包括达人编号、微信号、微信昵称（`wechat_nickname`，可空）、平台手机号、UID、VIP、群 ID 与群名称（`group_name`）和报名时间。同一报名的多个账号相邻排列。后台执行单也返回 `wechat_nickname`。

补充字段：`member_id`、`task_code`、`task_status`（任务 `active` / `closed`）、`platform_account_id`、`platform_nickname`、`execution_order_id`、`execution_status`、`execution_step`（该账号在该任务下未取消的执行单及其当前步骤；没有则为 `null`）、`rejected_at`（该报名账号被拒绝的时间；未被拒绝为 `null`）。也可以用 `task_id` 过滤；查询参数 `task_status=active|closed` 只返回该状态任务的报名（与 `task_code` 同时传时以任务码为准）。不传过滤条件时返回所有任务的报名。

另外带 `review_status`（账号审核状态）、`shop_id`、`shop_name`（任务关联的门店），以及匹配结果 `match`（报名行没有账号时为 `null`）：

```json
{"match":{"score":40,"tags":[{"level":"conflict","code":"industry_recent","text":"30天内评过同行业（律所 1 单）"}],"history":{"industries":[{"label":"律所","count":2}],"recent":{"label":"其他运营","date":"2026-12-01","status":"completed"}}}}
```

- `score`：推荐分 0–100，后台「按推荐排序」使用；只提示，不拦截批准。
- `tags[].level`：`conflict`（冲突）/ `warn`（提醒）/ `good`（加分）。`code` 稳定可用于程序判断，`text` 用于展示：

| code | level | 规则 |
|---|---|---|
| `shop_reviewed` | conflict | 该账号在其他任务有未取消的执行单，且门店相同（同一 `shop_id`、合并后是同一条门店，或点评门店 ID 相同）。已完成显示「评过本店」，进行中显示「本店进行中」。老板设了冷却期时，只算冷却期内的单 |
| `shop_reviewed_before` | warn | 老板设了冷却期，且同店的单都早于冷却期（按发评日期，没有则用完成日期），显示「N 天前评过本店」 |
| `shop_suspected` | warn | 门店名称去掉空白、括号和分隔符后相同，显示「疑似评过本店」 |
| `merchant_reviewed` | conflict | 门店的老板开启了「旗下门店互斥」，且该账号在同老板的其他门店有冷却期内或进行中的单，显示「评过同老板的其他门店」/「正在做同老板的其他门店」 |
| `vip_mismatch` / `vip_unknown` / `vip_fit` | conflict / warn / good | 任务勾选了「V2以上」或「V2-V6」时，按账号 VIP 等级里的数字判断 |
| `account_pending_review` | warn | 账号待审核 |
| `busy` | warn | 账号在其他任务有 3 张及以上待执行的执行单 |
| `completed` | good | 账号在其他任务完成过的执行单数 |
| `cancelled` | warn | 我们取消，或更早没写原因的已取消，满 2 单且不少于完成数。`cancel_reason=flaked` 的不计入 |
| `flaked` | warn | 达人鸽了至少 1 单（含同一任务上的），显示「鸽过 N 单」。每单扣 15 分，最多扣 30 分。关联成同一人的其他档案也算。只提示，不拦截 |
| `industry_recent` | conflict | 任务勾选了「限1个月内未评过同行业」，门店行业是低频（`frequency` 为 `rare`），且该账号在其他任务于北京时间近 30 天（含今天）评过同一标签。高频（`daily`，如餐饮、休闲娱乐、酒店）不打这个标签。日期优先取发评步骤的 `done_on`，没有发评日期的已完成执行单用完成日期；进行中且未发评不算 |

`match.history` 始终返回，供批准界面辅助判断，不拦截批准：

- `industries`：该账号已完成执行单按行业标签汇总，最多 3 项，形如 `{ "label": "餐饮", "count": 2 }`。未完成的执行单不计入。高频行业也会出现在这里，只是不因此打 `industry_recent`。
- `recent`：最近一张未取消执行单。`label` 在本运营或超管视角是门店名（没有门店时为「任务 {task_code}」），其他运营一律是「其他运营」；`date` 为发评或完成日期；`status` 为 `pending` 或 `completed`。没有历史时为 `null`。

比对是跨运营全局进行的；普通运营看到的标签和最近一单里，其他运营的任务一律显示为「其他运营」，不返回任务码、标题、报价或门店名。超管看到「任务 {task_code}」或门店名。同一任务自己的执行单不算冲突，也不进入 `history`；任务没有关联门店时不做门店判断；任务没有行业、行业是高频，或没有勾选「限1个月内未评过同行业」时，不打 `industry_recent`，行业经历仍在 `history.industries` 里展示。

## 执行单

执行单粒度是「任务 + 平台账号」，状态为 `pending`（待执行）、`completed`（已完成）、`cancelled`（已取消）。以下接口均需要管理员登录（401 `admin_auth_required`）。

### 执行步骤

待执行的执行单按步骤推进（`src/executions.js`），步骤由任务类型和是否买券决定：

| 任务类型 | 步骤 |
| --- | --- |
| 线上（`online`，`task_type` 为空的旧任务按线上） | `dispatch` 派单 → `prepare` 前置（浏览/咨询/买券）→ `redeem` 核销（仅需要买券时）→ `review` 发评 → `accept` 验收 → `settle` 结算 |
| 线下（`offline`） | `dispatch` 派单 → `prepare` 前置 → `visit` 到店（含核销）→ `review` 发评 → `accept` 验收 → `settle` 结算 |

没有 `task_type` 的历史任务，如果标题或正文以「到店单」或「线下到店单」开头（含方括号标签），执行单按线下步骤处理。

- 没有达人接单环节，派单只是运营已私下联系达人的标记，所有步骤都由运营推进；
- 当前步骤 = 第一个未完成的步骤；可以一次推进多步，跨过的步骤记为同一天完成，并标记 `merged_into`（并入哪个步骤）；
- 验收不回退：有问题在结算时改金额、写结算备注；
- 每个步骤可以有计划日期，当前步骤的计划日期早于北京时间今天即为逾期；
- 日期均为北京时间 `YYYY-MM-DD`，非法日期返回 `400 invalid_date`；
- 批量接口的 `ids` 为执行单 ID 数组，1–200 项（`400 items_required` / `too_many_items` / `invalid_item`）；任意一张不存在返回 `404 execution_order_not_found`，普通运营混入他人任务的执行单返回 `403 admin_forbidden`，整批都不写入。

**推进** `POST /api/admin/execution-orders/advance`

```json
{ "ids": [3, 4], "to_step": "review", "done_on": "2026-12-01", "next_planned_date": "2026-12-03", "note": "可选" }
```

- 把 `to_step` 及之前所有未完成的步骤记为 `done_on`（默认北京时间今天）完成；同一次请求写入的步骤属于同一批，撤销时整批撤回；
- `next_planned_date` 可选，写入 `to_step` 的下一个步骤的计划日期；`note` 可选，覆盖执行单备注（最多 500 字）；
- `to_step` 不是上表中的步骤返回 `400 invalid_step`；`settle` 需要登记金额，返回 `400 use_settle_api`；
- 不适用该步骤（例如线下单推进到核销）、已完成或已取消的执行单会被跳过；返回 `{ "updated": 1, "skipped": 1 }`。

**撤销** `POST /api/admin/execution-orders/undo`，body `{ "id": 3 }`

- 撤回最近一次推进（最后一个已完成步骤所在的那一批），返回 `{ "undone": ["prepare", "redeem", "review"] }`；
- 没有已完成步骤返回 `409 nothing_to_undo`，已取消的执行单返回 `409 execution_order_cancelled`；
- 撤回的批次包含结算时，执行单回到待执行，清空 `settled_on`（结算金额保留）。

**计划日期** `PUT /api/admin/execution-orders/plan`

```json
{ "ids": [3, 4], "planned_date": "2026-12-03", "step": "visit" }
```

- `planned_date` 必传，`null` 或空字符串表示清空；缺失返回 `400 invalid_date`；
- `step` 可选，不传时针对每张执行单的当前步骤。仅更新待执行单中适用且未完成的步骤。
- 单张执行单也可一次保存多个日期，例如 `{ "ids": [3], "plans": [{ "step": "visit", "planned_date": "2026-12-03" }, { "step": "review", "planned_date": null }] }`。步骤不得重复；多步骤模式传入多张执行单时返回 `400 invalid_plan_orders`。
- 返回 `{ "updated", "skipped" }`，按执行单与步骤的组合计数。

**结算** `POST /api/admin/execution-orders/settle`

```json
{ "ids": [3, 4], "amounts": { "3": "80", "4": "" }, "amount": "60", "note": "字数不足扣 10 元", "settled_on": "2026-12-01" }
```

- 未完成的步骤（含结算）一并记为 `settled_on`（默认今天）完成，执行单变为 `completed`，写入 `completed_at`；
- 金额单位元、最多两位小数，非法返回 `400 invalid_settle_amount`；每张执行单的金额依次取 `amounts[该执行单ID]`（空值视为未填）、`amount`、执行单已有金额、任务结算价；
- `note` 写入结算备注；只处理待执行的执行单，返回 `{ "updated", "skipped" }`。

### 批量生成

`POST /api/admin/execution-orders`

```json
{ "items": [{ "registration_id": 12, "platform_account_id": 15 }], "review_date": "2026-12-10", "visit_date": "2026-12-11" }
```

- 成功返回 `201 { "created": 1, "skipped": 0, "placed_later": 0, "schedule": { "varied": false, "prepare": "2026-12-09", "redeem": "2026-12-09", "visit": null, "review": "2026-12-10" } }`；同一任务同一账号已有未取消执行单的会被跳过并计入 `skipped`，重复提交是幂等的。`placed_later` 是发评日晚于今天的张数。一批里的步骤日期不完全相同时，`schedule` 为 `{ "varied": true }`。
- 新执行单从「派单」开始，是否买券（`voucher_required`）取任务的 `voucher_default`。派单日期是今天（北京时间）。
- 线上单：不传 `review_date` 时，前置和核销（任务默认买券时）是今天，发评、验收、结算是明天。传了 `review_date` 时，发评、验收、结算用这一天，前置和核销用前一天，但不早于今天。
- 线下单：必须传 `visit_date`。前置是今天，到店用这一天，发评、验收、结算是到店次日。没传返回 `400 visit_date_required`。`visit_date` 只作用于这批里的线下单，线上单忽略它。
- `400 items_required`：`items` 为空或缺失；`400 too_many_items`：超过 200 项；`400 invalid_item`：`registration_id` / `platform_account_id` 不是整数；`400 registration_account_not_found`：该账号不属于这条报名；`400 invalid_date`：日期不是 `YYYY-MM-DD`。任意一项校验失败，整批都不会写入。
- 生成执行单即「批准」：同时清除该报名账号之前被拒绝的标记。

### 拒绝与撤销拒绝

`POST /api/admin/registration-decisions`

```json
{ "action": "reject", "items": [{ "registration_id": 12, "platform_account_id": 15 }] }
```

- `action`：`reject`（拒绝）或 `restore`（撤销拒绝，回到待处理），其他值返回 `400 invalid_action`。
- 成功返回 `200 { "updated": 1 }`。拒绝标记保存在 `registration_accounts.rejected_at`（`migrations/0014_registration_rejection.sql`，Worker 首次访问时幂等补列）；重复拒绝是幂等的，不会改变首次拒绝时间。
- 已有未取消执行单（即已批准）的报名账号不能拒绝，返回 `409 execution_order_active`；批量中只要有一项不满足，整批都不会写入。执行单取消后可以再拒绝。
- 入参校验和权限与批量生成一致（`items_required`、`too_many_items`、`invalid_item`、`registration_account_not_found`）；普通运营只能操作自己名下任务的报名，否则 `403 admin_forbidden`。
- 达人前台暂不展示拒绝结果。

### 列表

`GET /api/admin/execution-orders?task_code=&member_id=&status=&step=&overdue=&from=&to=`

- `step`：按当前步骤过滤（`dispatch`…`settle`，或 `done`），非法返回 `400 invalid_step`；
- `overdue=1`：只返回逾期的执行单（待执行且当前步骤计划日期早于今天）；
- `from` / `to`：任一未完成步骤的计划日期落在区间内（含两端，可只传一端），非法返回 `400 invalid_date`。

返回 `{ "execution_orders": [...] }`，每项包含 `id`、`status`、`note`、`created_at`、`updated_at`、`completed_at`、`registration_id`、`task_code`、`title`、`task_type`、`task_status`（任务 `active` / `closed`）、`shop_id`、`shop_name`、`member_id`、`member_code`、`wechat_id`、`platform_account_id`、`platform_phone`（11 位完整号码，或只登记时的 4 位尾号）、`platform_phone_tail`（后 4 位）、`platform_uid`、`platform_nickname`（点评昵称，可空）、`vip_level`，以及步骤相关字段：

| 字段 | 说明 |
| --- | --- |
| `voucher_required` | 是否买券（布尔） |
| `steps` | 适用的步骤数组：`step`、`label`、`planned_date`、`done_on`、`merged_into` |
| `current_step` | 当前步骤；已完成（或全部步骤完成）为 `done` |
| `cancel_reason` | 取消原因。`flaked` 是达人鸽了，`operator` 是我们取消。待执行、已完成，以及更早没写原因的已取消，都是 `null` |
| `current_label` | 「待派单」等；已完成显示「已结算」（结算过）或「已完成」；已取消按原因显示「鸽了」「我们取消」或「已取消」 |
| `current_planned_date` | 当前步骤的计划日期 |
| `overdue` | 待执行且当前步骤计划日期早于今天 |
| `settle_amount` / `settle_note` / `settled_on` | 结算金额（元）、结算备注、结算日期 |
| `task_settle_amount` | 任务结算价（元） |
| `copy_text` | 这张执行单发出去的文案快照，还没分配时为空 |
| `copied_at` | 最近一次复制给达人的时间，还没复制时为空 |

`status` 不合法返回 `400 invalid_status`。

### 详情

`GET /api/admin/execution-orders/{id}` 返回 `{ "execution_order": { ... } }`，字段与列表中的一项相同（含步骤、计划日期、结算、文案和同一人关联）。不存在，或普通运营查看不属于自己任务的执行单，都返回 `404 execution_order_not_found`。

### 修改

`PUT /api/admin/execution-orders/{id}`，body 可包含 `status`、`cancel_reason`、`note`、`voucher_required`（布尔，改变后步骤随之增减）、`settle_amount`（元，`null` 清空）、`settle_note`、`settled_on`、`copy_text`，只传其中一部分也可以。结算金额非法返回 `400 invalid_settle_amount`。已完成的执行单可传 `settled_on`（`YYYY-MM-DD`）修改结算日期，同一次结算完成的步骤 `done_on` 一并改掉；日期不合法返回 `400 invalid_date`。

`cancel_reason` 只在结果状态为 `cancelled` 时保留：`flaked`（达人鸽了）或 `operator`（我们取消）。新取消且不传时记为 `operator`。已经取消且不传时保持原值。改回 `pending` 或其他状态时清空。非法值返回 `400 invalid_cancel_reason`。已完成的执行单标成 `flaked` 返回 `409 cannot_flake_completed`。步骤不删除，当前步骤仍是鸽掉或取消时停住的那一步。

- 改为 `completed` 时写入 `completed_at`（已完成的再次提交保留原时间）；改为其他状态时清空。
- `note` 最长 500 字，超过返回 `400 note_too_long`；传空字符串清除备注。
- `copy_text` 最长 2000 字，超过返回 `400 copy_too_long`。传空字符串且还没复制过时，文案退回任务；已经复制过的返回 `409 copy_already_sent`。
- `400 invalid_status`、`404 execution_order_not_found`；恢复已取消的执行单时，若同任务同账号已有未取消的执行单，返回 `409 execution_order_exists`。
- 成功返回 `{ "execution_order": {...} }`。改为 `cancelled` 且还没复制过文案时，来源文案退回任务。

### 复制给达人

`POST /api/admin/execution-orders/copy`，body `{ "ids": [1, 2] }`，最多 200 个。

- 还没有 `copy_text` 的执行单自动取这个任务里最早的一条未用文案，并记到这张执行单上。只给要点的任务不占用文案，每个达人收到同一段。
- 已经有文案的执行单重复复制同一条。
- 文案不够的执行单放在 `no_copy_ids`，已取消的放在 `skipped_ids`，都不会写入。
- 成功返回 `{ "groups": [{ "member_code", "wechat_nickname", "text" }], "copied_ids", "no_copy_ids", "skipped_ids" }`。`text` 是可以直接发微信的消息，多个达人分成多段。

### 提醒与日历订阅

每个管理员单独配置（保存在 `app_settings`：`feishu_webhook:{admin_id}`、`feishu_secret:{admin_id}`、`ical_token:{admin_id}` 与反查 `ical_owner:{token}`），内容范围与其可见的执行单一致（超管全部，运营只含自己的任务）。逻辑在 `src/reminders.js`。

- `GET /api/admin/reminders` → `{ "feishu_webhook": "https://open.feishu.cn/...|null", "has_feishu_secret": false, "ical_url": "https://.../ical/{token}.ics|null" }`。
- `PUT /api/admin/reminders/feishu`，body `{ "webhook": "...", "secret": "可选" }`：`webhook` 必须是 `https://open.feishu.cn/open-apis/bot/v2/hook/...`（或 `open.larksuite.com`），否则 `400 invalid_webhook`；`webhook` 为 `null`/空字符串时清除机器人和密钥。`secret` 为飞书「签名校验」密钥，不传保持不变，传空清除，超过 100 字 `400 invalid_secret`。保存时记下当前后台域名，用于定时消息里的跳转链接。
- `POST /api/admin/reminders/feishu/test`：立即推送一次（没有待办也发送）。未配置 `400 feishu_not_configured`；飞书返回错误 `502 feishu_send_failed`（`detail` 为飞书返回的说明）；成功 `{ "sent": true }`。
- `POST /api/admin/reminders/ical/reset`：生成或重置私密订阅地址，旧地址立即失效，返回 `{ "ical_url" }`；`DELETE /api/admin/reminders/ical` 停用，返回 `{ "ical_url": null }`。

**每日推送**：`wrangler.toml` 的 `[triggers] crons = ["30 0 * * *"]`（北京时间 08:30）触发 Worker `scheduled()`，给每个配置了飞书机器人的启用中管理员发送一张卡片。卡片包含今日待办（当前步骤计划日期为今天）和逾期（早于今天，没有则不出现）。执行单按门店和任务分组，同组按计划日期和达人编号排列，未关联门店的放在最后，当天的待办和逾期全部列出。另有名额还缺：只列进行中、已选周期、且已开放日期 `open_gap > 0` 的任务。每条只写 `gap > 0` 的日期，文案与名额页相同（按天为「今天还缺 N」「明天还缺 N」「12/8 还缺 N」，按周为「本周还缺 N」「下周还缺 N」，按月为「本月还缺 N」「下月还缺 N」），末尾是「报名里可补 M」。`M` 与名额页「可补」相同。名额为 0、未选周期或已开放日期都满的不列出，都不缺时整段不出现。卡片带「打开执行单」和「打开名额」。待办、逾期、名额还缺都为空时不发送。测试推送不受此限制，没有内容也会发，并写明已开放的日期没有还缺。

**iCal**：`GET /ical/{token}.ics`（公开地址，凭 token 访问，无效或停用返回 404）输出 `text/calendar`，每个未完成且有计划日期的步骤一个全天事件（近 60 天起），标题为「待到店 · 任务标题（门店）· 达人 001」，不含手机号、UID、微信号。

### 达人任务数

`GET /api/admin/member-task-stats` 不落库，每次按当前账号和未取消执行单聚合。不返回找回码。只返回 `status = 'active'` 的达人，已删除的不出现。可见范围与达人清单相同：超管看全部启用中的达人；普通运营只看自己代建或报过自己任务的达人，次数只统计自己任务上的执行单。

返回：

- `levels`：`[{ id, label }]`。一列一家门店。`id` 是门店 id 的字符串；任务没挂门店时 `id` 为 `none`、`label` 为「未挂门店」。`label` 是门店名称。只包含当前可见达人里至少有 1 张未取消执行单的门店，单多的在前，同数按名称排，「未挂门店」在最后。停用的门店只要还有未取消执行单，列仍会返回。
- `members`：一行一个启用中的达人，字段为 `id`、`member_code`、`wechat_id`、`wechat_nickname`、`vip_levels`（各账号 VIP 原文，空的不列入）、`meituan_levels`（非空美团等级，去重）、`account_count`、`level_counts`（门店 id 或 `none` 到次数）。

进行中的执行单已经计入。取消后不再计入。标成已完成不会再加一次。

### 达人详情

`GET /api/admin/members/{id}` 额外返回 `executions`，为该达人的全部执行单（同上字段，含步骤），以及 `identity`。执行单通过 `platform_account_id` 关联平台账号，列表里的手机号、UID、VIP 等级都是查询时实时取自账号表，所以账号被修改后，执行单、报名总表会自动展示新内容。达人身份字段还包括 `wechat_id`（历史兼容的唯一身份标识）、`contact_phone`（可空且唯一的 11 位手机号）和 `wechat_nickname`（可空，仅用于后台识别）。

`identity` 在达人详情、达人清单、报名行和执行单上出现。没有关联时为 `null`。有关联时为 `{ "note": "可选备注", "members": [ ... ] }`，`members` 不含当前达人。看得见的对方是 `{ "member_id", "member_code", "wechat_nickname" }`，超级管理员额外有 `wechat_id`。普通运营看不到的对方是 `{ "hidden": true }`，页面显示「同一人 · 其他运营」，不返回微信号。

- `POST /api/admin/member-links`：body `{ "member_code": "017", "other_member_code": "028", "note": "可选，最长 200 字" }`。编号允许补零差异。成功返回 `{ "linked": true, "already": false, "group_id", "note", "members" }`，`members` 含组内全部达人，可见性规则同上。已经在同一组里时 `already` 为 true。两个组都存在时合并成一组。自己关联自己返回 `400 same_member`；编号不是数字返回 `400 invalid_member_code`；达人不存在或当前运营看不到返回 `404 member_not_found`；备注超长返回 `400 identity_note_too_long`。
- `DELETE /api/admin/member-links`：body `{ "member_code": "017" }`，只把这个达人移出组。组里剩下不足两人时删除整组。成功 `{ "unlinked": true }`；本来没有关联返回 `404 not_linked`。
- 删除达人时一并移出身份组，组里不足两人则解散。不删除另一边的达人和执行单。
- `POST /api/admin/tasks/{task_code}/assignments` 和 `POST /api/admin/tasks/{task_code}/registrations` 在同一人的其他达人已有该任务未取消执行单时仍然成功，并额外返回 `same_person`（形状同 `identity.members` 里的一项）。这是提醒，不拦截。
- 报名 `match.tags` 里对应标签为 `{ "level": "warn", "code": "same_person_on_task", "text": "同一人已有这张任务" }`。关联达人在其他任务上的执行单计入门店、行业、进行中和完成统计。名额补齐在「只收一人一号」时把同一组当成一个人。

## 账号审核

`platform_accounts` 增加审核字段（`migrations/0013_account_review.sql`；CI 不跑迁移，Worker 首次访问时幂等补列，历史账号默认 `approved`）：

- `review_status`：`approved`（已审核）/ `pending`（待审核）；
- `review_snapshot`：待审核期间，修改前最近一次审核通过的 `phone`/`uid`/`vip_level`/`meituan_level`（JSON，内部字段）；新增账号为空；
- `reviewed_at`：最近一次审核通过时间。

规则：

- 达人在前台新登记、新增账号，账号为 `pending`（无修改前内容）；
- 达人修改已审核账号的 `phone`/`uid`/`vip_level`/`meituan_level` 中任意一项，账号变为 `pending`，并记录修改前的内容；没有实际改动则状态不变；
- 已在 `pending` 期间再次修改，对比基准仍是最初审核通过的内容；改回基准内容则自动变回 `approved`；
- **前台始终读取修改后的内容**，审核状态不影响报名；
- 超管通过审核：`POST /api/admin/members/{id}/accounts/{account_id}/review`，body `{ "action": "approve" }`，账号变为 `approved` 并清空修改前内容；`action` 不合法返回 `400 invalid_action`；
- 超管直接修改账号不改变审核状态（待审核的账号仍保留与审核基准的对比）。

对外字段：达人接口（登记、找回、`GET /api/members/{id}/accounts`）账号带 `review_status`；管理员的 `GET /api/admin/members/{id}` 账号额外带 `reviewed_at` 和 `review_previous`（修改前的内容对象，新增账号为 `null`）；`GET /api/admin/members` 每个达人带 `pending_review_count`（待审核账号数），以及清单辅助字段：`vip_label`（账号 VIP 数字区间，如 `V2–V6`，都未填时为空字符串）、`active_count` / `completed_count`（未取消执行单里进行中与已完成的张数）、`industries`（已完成执行单按行业标签汇总，最多 3 项）、`recent`（最近一张未取消执行单，形状与报名 `match.history.recent` 相同，没有时为 `null`）。普通运营的这几项只统计自己任务上的执行单。`GET /api/admin/members` 不返回 `recovery_code`，并额外带 `account_uids`、`account_phones`（逗号分隔，供清单搜索）和 `last_registration`。找回码只在达人详情和代建成功的响应当中返回。

## 超管维护达人与账号

后台达人详情的平台账号返回可空的 `check_report`（多行检查记录）和 `checked_at`（最后一次更新检查记录的 UTC 时间，格式 `YYYY-MM-DD HH:mm:ss`）。前台接口不返回这两个字段。超管编辑平台账号时可传 `check_report`，省略或提交相同内容保留原时间，更新自动写入时间，空字符串或 `null` 同时清空两项。超过 10000 字返回 `400 check_report_too_long`，传入其他类型返回 `400 invalid_check_report`。上线前先执行 `0023_platform_account_checks.sql`。

达人详情中的大众点评账号包含可空的 `nickname`（点评昵称）。达人在前台登记、新增和修改账号时都可以填写；超管修改平台账号时同样可传 `nickname`。省略保留原值，空字符串或 `null` 清除。只改昵称不改变审核状态。超过 60 字返回 `400 account_nickname_too_long`。报名列表每行带 `platform_nickname`。上线前先执行 `migrations/0021_platform_account_nickname.sql`；未执行时 Worker 会在首次访问账号时补上这一列。

以下维护接口仅 `super_admin` 可用，普通运营返回 `403 super_admin_required`；达人不存在返回 `404 member_not_found`。创建达人例外，所有已登录管理员都可代建。

- `GET /api/admin/members/{id}`：超管得到的每个账号额外带 `registration_count`（关联的报名数）、`execution_count`（关联的执行单数），用于删除前提示影响范围。
- `POST /api/admin/members`：所有已登录管理员都可代建达人。body 与注册接口相同（`wechat_id`、可选 `contact_phone`、可选 `activity_area`、`wechat_nickname`、至少一个 `platform_accounts`，可选 `ref_member_code`；只传 `contact` 时仍兼容），返回一次性的 `recovery_code`；不创建达人会话。创建人写入 `created_by_admin_id`，达人前台自助注册时该字段为 `0`，普通运营可继续查看自己代建的达人。
- `PUT /api/admin/members/{id}`：修改达人联系方式和昵称，body `{ "wechat_id": "...", "contact_phone": "13800138000", "wechat_nickname": "昵称", "activity_area": "上海" }`。微信号/手机号至少保留一个；手机号必须为 11 位数字。`activity_area` 可以不填，空字符串清除，超过 60 字返回 `400 activity_area_too_long`。重复返回 `409 wechat_id_exists`，昵称超过 60 字返回 `400 wechat_nickname_too_long`。专属编号和找回码不可修改。
- `PUT /api/admin/members/{id}` 也可传 `settlement_qr_url` 保存/清除达人结算二维码（data URL，支持 png/jpeg/webp）；二维码过大或格式不合法分别返回 `settlement_qr_too_large`/`invalid_settlement_qr`。
- `POST /api/admin/members/{id}/accounts`：新增大众点评账号，body `{ "nickname", "phone", "uid", "vip_level", "meituan_level", "meituan_nickname", "screenshot_url" }`，仅超级管理员；新增账号默认已审核。`meituan_nickname` 可以不填，最长 60 字。
- `PUT /api/admin/members/{id}/accounts/{account_id}`：修改账号，body 同达人端（`phone`、`uid`、`vip_level`、`meituan_level`、`meituan_nickname`），校验和错误码与达人端一致（`invalid_phone`/`invalid_uid`/`phone_exists`/`uid_exists` 等），账号不属于该达人返回 `404 platform_account_not_found`。省略 `meituan_nickname` 保留原值，空字符串清除；只改美团昵称不改变审核状态。
- `POST /api/admin/members/{id}/accounts/{account_id}/review`：审核通过，见上。
- `DELETE /api/admin/members/{id}/accounts/{account_id}`：删除账号（**危险操作**）。body 必须带 `{ "confirm": "<该账号的 UID>" }`，不一致返回 `400 delete_confirmation_mismatch`，不会删除。同一事务内删除该账号的全部执行单、报名中的该账号记录；若某条报名因此不再包含任何账号，该报名一并删除。返回 `{ "deleted": { "account_id", "registrations", "execution_orders", "empty_registrations" } }`。账号的手机号、UID 随之释放，可被重新登记。
- `DELETE /api/admin/members/{id}`：删除达人（**危险操作**）。body 必须带 `{ "confirm": "<该达人的专属编号>" }`（`2` 与 `002` 等价），不一致返回 `400 delete_confirmation_mismatch`。同一事务内删除该达人的全部执行单、报名、平台账号、登录会话和达人本身，达人原有的登录凭证立即失效（`401 member_auth_required`）。返回 `{ "deleted": { "member_id", "accounts", "registrations", "execution_orders" } }`。

### 数据表

数据保存在 `execution_orders` 表（`migrations/0008_execution_orders.sql`）和 `execution_steps` 表（`migrations/0016_execution_steps.sql`，每张执行单每个步骤一行，主键 `(order_id, step)`）。CI 只部署代码、不执行迁移，Worker 会在首次读写时用 `CREATE TABLE IF NOT EXISTS` 幂等建表、补齐 `voucher_required`/`current_step`/`settle_amount`/`settle_note`/`settled_on` 列，并保证「任务 + 账号」未取消的唯一索引存在。删除账号或达人时，先删除对应执行单的步骤。

## 账号检查 Agent

后台内置的账号检查：采集插件（`extension/`，Chrome MV3）在已登录点评的浏览器里抓主页和评价页，Worker 解析 HTML、做主页预筛并按 `dianping-account-safety/references/schema-and-scoring.md` 评分；需要语义判断的部分（每条评价的行业、高低频、门店城市、是否套话/AI）生成「判断任务」。后台已配置模型接口时，由该接口自动判断并提交；没有配置或自动判断失败时，仍可由 Codex 通过 MCP 领取。后台「Agent」页的对话框使用同一个模型接口，可以按当前管理员的权限办理任务、报名、执行单、达人和门店，账号检查只是其中一项。结论写入 `account_checks` 和账号的 `check_report`/`checked_at`/`nickname`（昵称只在为空时补），**不改变 `review_status`**。

数据表见 `migrations/0029_agent_runs.sql`（`agent_runs`、`browser_jobs`、`llm_jobs`、`account_checks`、`agent_runners`）；CI 不跑迁移，`src/agent/store.js` 的 `ensureAgentTables` 幂等建表。原始 HTML 不入库，只保存解析后的字段。删除账号或达人时，同一事务内删除其检查记录、运行记录和抓页/判断任务。

### 运行状态

`agent_runs.status`：`waiting_browser`（等插件抓页）→ `waiting_llm`（等模型判断）→ `done`；异常为 `blocked`（登录页/验证码，可重试）、`failed`（页面认不出或 UID 不一致）、`cancelled`、`paused_quota`（自动发起时已超每日检查上限）。`step` 为 `profile`、`reviews-N`、`label`、`done`。

推进规则：主页预筛三项（IP 属地上海——页面没有单独的 IP 属地时按主页城市判断并写入数据限制、注册满 1 个月、有 VIP 图标）任一明确不通过直接出结论「不建议派单」，有缺失则「人工复核」，都不再抓评价页；通过后抓评价页，最多 5 页，到达 30 天窗口起点或没有下一页即停止（满 5 页仍未到起点记为采集不完整，最高人工复核）。窗口内没有评价时直接出结论。

回收（惰性执行，插件领取、Codex 领取、查看列表时以及每日 cron 触发）：抓页任务领取超过 10 分钟未交回时，原任务标记 `expired`（`error` 为 `claim_timeout`，仍计入抓页用量），另排一个同样的页面；判断任务领取超过 30 分钟未提交，退回排队；判断任务排队超过 24 小时标记 `expired`，不带判断结果直接出结论（最高人工复核）。

### 用量上限

`app_settings` 的 `agent_limits`，默认 `{ "auto_mode": "manual", "daily_runs": 30, "daily_pages": 150, "hourly_pages": 40, "daily_llm_jobs": 30 }`，按北京时间自然日统计。达到 `daily_pages`/`hourly_pages` 时插件领不到任务，达到 `daily_llm_jobs` 时模型接口和 Codex 都领不到新的判断任务（Codex 返回 `job: null` 和原因）；达到 `daily_runs` 时手动发起返回 `429 agent_quota_exceeded`，自动发起建为 `paused_quota`。`auto_mode` 为 `auto` 时，达人登记、新增账号或修改 UID 后自动发起检查。

### 管理接口

可见该达人的管理员都能发起和查看检查；普通运营的运行列表只含自己发起的、自己代建的达人、或报过自己任务的达人。

- `POST /api/admin/members/{id}/accounts/{account_id}/checks`：发起检查。新建返回 `201 { run, existing: false }`；已有进行中（含 `paused_quota`）的检查返回 `200 { run, existing: true }`。账号不存在或无权查看返回 `404 platform_account_not_found`，超额返回 `429 agent_quota_exceeded`（附 `quota`）。
- `GET /api/admin/members/{id}/accounts/{account_id}/checks`：最近 20 次检查结论（`decision`、`risk_points`、`confidence`、`prescreen`、`ip_location`、`vip_visible`、`registered_at`、`social`、`review_count_30d`、`max_per_day`、`max_rolling_7d`、`cross_city`、`industries`、`signals`、`evidence`、`limitations`、`summary`）和进行中的 `agent_run`。
- `GET /api/admin/members/{id}`：每个账号额外带 `latest_check`（同上字段，另有 `check_count`）和 `agent_run`（最近一次运行，已完成时为 `null`）。
- `GET /api/admin/agent/runs?status=&platform_account_id=&page=`：每页 50 条，返回 `{ runs, has_more, page, counts }`。`status` 可选 `running`、`waiting_browser`、`waiting_llm`、`attention`（`blocked`、`paused_quota` 或结论为人工复核）、`failed`、`done`；`counts` 为可见范围内按状态的数量。每条含 `id`、`platform_account_id`、`uid`、`nickname`、`member_id`、`member_code`、`trigger`（`manual`/`auto`）、发起人、`status`、`step`、`decision`、`error`（稳定错误码）、`error_detail`（失败时的页面证据：登记 UID、页面上的 UID、最终地址、标题和文字开头；没有则为 `null`，不含原始 HTML）、`output`（`decision`、`risk_points`、`confidence`、`summary`）和时间。
- `GET /api/admin/agent/runs/{id}`：`{ run, browser_jobs, llm_jobs, check }`，不可见返回 `404 agent_run_not_found`。
- `POST /api/admin/agent/runs/{id}/retry`：`blocked` 时保留被拦截的那次抓取（计入用量），重新排一个同样的页面；其他已结束状态从主页重新检查（沿用同一条记录）。进行中返回 `409 agent_run_active`。
- `POST /api/admin/agent/runs/{id}/cancel`：取消进行中、暂停或受阻的检查，已结束返回 `409 agent_run_not_active`。
- `GET /api/admin/agent/usage`：`{ limits, today: { runs, pages, pages_last_hour, llm_jobs }, month, history（近 30 天每日）, runners（仅超管）, codex_last_claim_at, queue: { browser_queued, llm_queued } }`。
- `GET /api/admin/agent/limits`、`PUT /api/admin/agent/limits`（仅超管）：可只传要改的字段；范围 `daily_runs` 0–1000、`daily_pages` 0–5000、`hourly_pages` 0–500、`daily_llm_jobs` 0–1000，`auto_mode` 为 `manual`/`auto`，不合法返回 `400 invalid_agent_limits`（附 `field`）。
- `GET/POST /api/admin/agent/runners`、`DELETE /api/admin/agent/runners/{id}`（仅超管）：采集插件令牌。创建 body `{ name }`（必填，最长 40 字，错误码 `runner_name_required`/`runner_name_too_long`），返回 `201 { runner: { id, name, token_prefix, secret } }`，`secret` 以 `dzdpr_` 开头且只返回这一次；数据库只存哈希。作废不存在的返回 `404 runner_not_found`。
- `GET /api/admin/agent/model`：模型接口是否已配置。超管返回 `{ configured, base_url, model, key_hint }`，`key_hint` 只有密钥末 4 位；普通管理员只返回 `{ configured }`。
- `PUT /api/admin/agent/model`（仅超管）：body `{ base_url, model, api_key, clear_key }`。`base_url` 必须是 `https`，`api_key` 留空表示不改已保存的密钥，`clear_key: true` 清除密钥。不合法返回 `400 invalid_model_config`（附 `field`）。响应 `{ model }` 同样不包含密钥原文。配置保存在 `app_settings` 的 `agent_model`。
- `POST /api/admin/agent/model/test`（仅超管）：用本次提交的地址、模型和密钥试调用一次（密钥留空则用已保存的）。未配齐返回 `409 model_not_configured`，调用失败返回 `502 model_request_failed` 和 `detail`（不含密钥）。
- `GET /api/admin/agent/conversations?q=`：当前管理员自己的对话，最近 50 条，`{ conversations: [{ id, title, created_at, updated_at }] }`。`q` 只匹配标题。看不到其他管理员的对话，超级管理员也一样。
- `GET /api/admin/agent/conversations/{id}`：`{ conversation: { id, title, created_at, updated_at, messages: [{ role, content, steps?, created_at }] } }`。`steps` 只有工具名和是否成功。不存在或不属于自己返回 `404 conversation_not_found`。
- `PUT /api/admin/agent/conversations/{id}`：body `{ title }`，标题去掉首尾空白后最长 40 字，空标题返回 `400 invalid_conversation`。
- `DELETE /api/admin/agent/conversations/{id}`：删掉对话和消息，返回 `{ deleted: true }`。不存在返回 `404 conversation_not_found`。
- `POST /api/admin/agent/chat`：body `{ conversation_id?, content }`。`content` 必填，最长 4000 字；不传 `conversation_id` 就新建一条。服务端读取这条对话最近 20 条再交给模型，不采用浏览器传来的历史。未配置模型返回 `409 model_not_configured`；内容为空或 `conversation_id` 不是 12 位十六进制返回 `400 invalid_chat`；对话不存在或不属于自己返回 `404 conversation_not_found`；还没有查到步骤就失败时返回 `502 model_request_failed`，并且这一轮不落库。成功返回 `{ reply, steps: [{ name, ok, summary, error?, card? } | { kind: 'note', text }], conversation }`。`summary` 是给人看的一句结果，例如「2 个任务还缺」。`kind` 为 `note` 的项是调用工具前写的一两句说明，插在对应步骤前面。写结论的单次等待是 90 秒；已经查到步骤但结论超时或模型失败时，仍保存这些步骤，回复说明没有写成。还没有任何步骤时失败不落库。`card` 为 `quotas` 时页面画还缺名额表，为 `confirm` 时页面等用户确认后才调用补齐或拒绝接口。查名额、查任务发给模型的是短清单，不是裁断后的整份 JSON。对话按当前登录管理员的权限调用现有管理工具，不能领取判断任务，不能改模型密钥，也不能改自己的会话列表。发给模型的工具结果会去掉找回码、密码和密钥。同一轮最多进行 4 轮工具调用；查完或轮数用完后，会再让模型只根据已拿到的数据写回复，不把「先停在这里」交给用户。相同参数的重复查询不会再次打到后台。请求头 `Accept: text/event-stream` 时改为流式返回：每完成一步发 `event: step`，已有步骤后再问模型时发 `event: status`（正在写结论），结束发 `event: done`（数据与 JSON 成功体相同），失败发 `event: error`。客户端断开时这一轮记为「已停止」，已完成的步骤会留下。不带这个请求头时仍一次返回 JSON。补齐名额和拒绝报名在对话框里不会直接写入，要等页面上的确认。

### 判断任务（Codex）

判断任务里有达人评价原文，只开放给超级管理员（含其接口令牌），普通运营返回 `403 super_admin_required`。

- `POST /api/admin/agent/llm-jobs/claim`，body 可带 `{ executor }`：返回 `{ job: { id, run_id, kind: "label_reviews", prompt_version, rules, output_schema, input: { industries, industry_frequency, items: [{ review_id, store_name, address, published_at, text }] }, submit } }`；没有任务或已达上限返回 `{ job: null, reason: "empty" | "daily_llm_jobs" }`。领取后 30 分钟内未提交会退回队列。`industries` 与门店行业标签相同，末尾固定有「其他」。`industry_frequency` 把每个标签标成 `daily` 或 `rare`。
- `POST /api/admin/agent/llm-jobs/{id}/submit`，body `{ result: { items: [{ review_id, industry, frequency_class, city, template_or_ai_suspect, reason? }] } }`：每条评价必须恰好一项；`industry` 只能是 `input.industries` 中的值、`其他` 或 `unknown`；`frequency_class` 为 `high_frequency_daily`/`low_frequency_decision`/`unknown`。若 `industry_frequency` 里有这个标签，保存时改用标签频次（`daily` → `high_frequency_daily`，`rare` → `low_frequency_decision`），不采用模型另填的频次。`template_or_ai_suspect` 为布尔值。不合法返回 `400 invalid_llm_result` 和 `detail`；任务不存在 `404 llm_job_not_found`；不是已领取状态 `409 llm_job_not_claimed`。成功返回 `{ success: true, run_id, decision }`。

### 采集插件接口

`/api/agent/*` 只接受采集插件令牌（`Authorization: Bearer dzdpr_...`），管理员会话和接口令牌都返回 `401 runner_auth_required`。请求可带 `?v=插件版本`，每次调用都会刷新令牌的 `last_seen_at`。

- `GET /api/agent/ping`：`{ ok: true, runner: { id, name } }`，用于插件设置页测试连接。
- `POST /api/agent/browser-jobs/claim`：领取一个页面 `{ job: { id, url, purpose } | null, reason }`，`reason` 为 `empty`、`daily_pages` 或 `hourly_pages`。`url` 只会是 `https://www.dianping.com/member/{uid}` 或其 `/reviews?pg=N`，插件对其他地址一律拒绝。
- `POST /api/agent/browser-jobs/{id}/html?final_url=...`：body 为整页 HTML 文本（最多 300 万字符，超出 `413 html_too_large`）。识别到登录页或验证码时返回 `{ success: true, blocked }` 并把运行置为 `blocked`；否则返回 `{ success: true, run_status }`。解析失败或被拦截时，`error` 仍是稳定错误码，`error_detail` 记下登记 UID、页面 UID、最终地址、标题和文字开头，不保存原始 HTML。
- `POST /api/agent/browser-jobs/{id}/blocked`，body `{ reason }`：插件自己发现被拦截时上报。
- 任务不存在 `404 browser_job_not_found`；不是由当前插件领取的 `409 browser_job_not_claimed`。

MCP 工具：`dzdp_check_account`、`dzdp_list_account_checks`、`dzdp_list_agent_runs`、`dzdp_get_agent_run`、`dzdp_retry_agent_run`、`dzdp_cancel_agent_run`、`dzdp_get_agent_usage`、`dzdp_update_agent_limits`、`dzdp_claim_llm_job`、`dzdp_submit_llm_job`、`dzdp_list_agent_conversations`、`dzdp_get_agent_conversation`、`dzdp_update_agent_conversation`、`dzdp_delete_agent_conversation`、`dzdp_get_agent_model`、`dzdp_update_agent_model`。发送对话的接口不提供 MCP 工具，对话框里也不会把会话工具交给模型。插件令牌与接口令牌一样只能在已登录的后台页面创建和作废，不提供 MCP 工具。

## 静态资源

Worker 只对外提供 `/`、`/task/{task_code}`（报名页）和 `/admin-ui-polish.css`；`/admin` 及子路径由 Worker 鉴权后返回后台页面。其余路径（源码、建库脚本、文档等）返回 `404 not_found`。`.assetsignore` 同时限制上传到 Assets 的文件。
