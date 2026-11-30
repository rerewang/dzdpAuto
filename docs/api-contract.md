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

请求包含 `wechat_id` 和至少一个 `platform_accounts`，每个账号包含 `phone`、`uid`、`vip_level`、`screenshot_url`。返回 `member_id`、`member_code`、`recovery_code`、`member_token` 和平台账号 ID。

- 缺少微信号或账号：`400 wechat_id_and_platform_accounts_required`；
- 任一账号缺少 `phone` 或 `uid`：`400 platform_phone_and_uid_required`，不会创建任何身份；
- 微信号已存在：`409 wechat_id_exists`；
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
- `POST /api/members/{member_id}/accounts`：新增账号；
- `PUT /api/members/{member_id}/accounts/{account_id}`：修改账号。未传 `screenshot_url` 时保留原截图。

```json
{"phone":"13800000000","uid":"dp_001","vip_level":"8"}
```

## 站点配置（微信群二维码）

- `GET /api/public-config?task_code=ABC123`：公开接口，返回 `{ "group_qr_url": "data:image/jpeg;base64,..." | null }`。优先读取该任务归属运营配置的专属二维码（`group_qr:{owner_admin_id}`），未配置时回退到超级管理员的默认二维码（`group_qr`）。不带 `task_code` 时返回默认二维码。
- `GET /api/admin/settings`：管理员接口，返回 `{ "group_qr_url": ... | null, "has_fallback_qr": boolean }`（当前登录管理员自己的二维码，以及是否存在默认回退二维码）。
- `PUT /api/admin/settings/group-qr`：管理员接口，body `{ "image": "data:image/(png|jpeg|webp);base64,..." }` 保存当前管理员的二维码；`{ "image": null }` 移除。超级管理员保存/移除时同步更新默认回退二维码 `group_qr`。
  - 非 png/jpeg/webp 的 data URL 返回 `400 invalid_image`；超过 600,000 个字符返回 `400 image_too_large`（后台上传前已压缩到 800px 以内的 JPEG）。
- 数据保存在 `app_settings` 表（`migrations/0007_app_settings.sql`）。CI 只部署代码、不执行迁移，Worker 会在首次读写配置时用 `CREATE TABLE IF NOT EXISTS` 幂等建表。

## 多管理员与运营分权

管理员角色分为 `super_admin`（超级管理员）和 `operator`（普通运营），对应迁移 `migrations/0009_admin_roles_and_ownership.sql`（Worker 启动时自动幂等补列，升级前已存在的管理员自动提升为 `super_admin`，历史任务与群自动归属到第一位超级管理员）。

- `POST /api/admin/login`：返回 `{ "token", "username", "display_name", "role" }`。停用状态（`disabled`）的账号返回 `401 invalid_credentials`。
- `GET /api/admin/me`：返回当前登录管理员 `{ "admin": { "id", "username", "display_name", "role" } }`。
- `GET /api/admin/operators`（仅 `super_admin`，普通运营返回 `403 super_admin_required`）：返回全部管理员与运营列表及各自 `task_count`、`group_count`。
- `POST /api/admin/operators`（仅 `super_admin`）：body `{ "username", "display_name", "password", "role" }`。校验：`invalid_username`（400）、`password_too_short`（400，少于 8 位）、`invalid_role`（400）、`username_exists`（409）。
- `PUT /api/admin/operators/{id}`（仅 `super_admin`）：支持修改 `display_name`、`role`、`status`（`active` / `disabled`）、`password`（重置密码）。不能停用或降级当前登录的自己（`400 cannot_disable_self` / `400 cannot_demote_self`）；停用或重置密码会立即清空该账号的 `admin_sessions`。
- `PUT /api/admin/tasks/{task_code}`：超级管理员可传 `{ "owner_admin_id": 2 }` 转交任务归属（普通运营传此字段返回 `403 super_admin_required`；目标账号不存在或已停用返回 `400 invalid_owner_admin`）。超级管理员在 `POST /api/admin/tasks` 时也可传 `owner_admin_id` 直接指派。
- **数据隔离规则**：普通运营调用 `GET /api/admin/tasks`、`GET /api/admin/registrations`、`GET /api/admin/execution-orders`、`GET /api/admin/groups`、`GET /api/admin/members`、`GET /api/admin/members/{id}` 时，服务端仅返回 `tasks.owner_admin_id = 当前运营`（或 `groups.owner_admin_id = 当前运营`）范围内的数据；操作其他运营的报名或执行单返回 `403 admin_forbidden`，访问未报名过自己任务的达人详情返回 `404 member_not_found`。

## 读取任务

`GET /api/tasks/{task_code}`

前端使用六位任务码，不暴露数据库内部任务 ID。返回 `status`（`active` 或 `closed`），任务不存在返回 `404 task_not_found`。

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
- 重复报名：`409 already_registered`。

## 管理员查看报名

`GET /api/admin/registrations?task_code=M3P8X1`

返回按平台账号展开的报名记录，包括达人编号、微信号、平台手机号、UID、VIP、群 ID 与群名称（`group_name`）和报名时间。同一报名的多个账号相邻排列。

补充字段：`member_id`、`task_code`、`platform_account_id`、`execution_order_id`、`execution_status`（该账号在该任务下未取消的执行单；没有则为 `null`）。也可以用 `task_id` 过滤；不传过滤条件时返回所有任务的报名（报名总表使用）。

## 执行单

执行单粒度是「任务 + 平台账号」，状态为 `pending`（待执行）、`completed`（已完成）、`cancelled`（已取消）。以下接口均需要管理员登录（401 `admin_auth_required`）。

### 批量生成

`POST /api/admin/execution-orders`

```json
{ "items": [{ "registration_id": 12, "platform_account_id": 15 }] }
```

- 成功返回 `201 { "created": 1, "skipped": 0 }`；同一任务同一账号已有未取消执行单的会被跳过并计入 `skipped`，重复提交是幂等的。
- `400 items_required`：`items` 为空或缺失；`400 too_many_items`：超过 200 项；`400 invalid_item`：`registration_id` / `platform_account_id` 不是整数；`400 registration_account_not_found`：该账号不属于这条报名。任意一项校验失败，整批都不会写入。

### 列表

`GET /api/admin/execution-orders?task_code=&member_id=&status=`

返回 `{ "execution_orders": [...] }`，每项包含 `id`、`status`、`note`、`created_at`、`updated_at`、`completed_at`、`registration_id`、`task_code`、`title`、`member_id`、`member_code`、`wechat_id`、`platform_account_id`、`platform_phone`、`platform_uid`、`vip_level`。`status` 不合法返回 `400 invalid_status`。

### 修改

`PUT /api/admin/execution-orders/{id}`，body 可包含 `status` 与 `note`（只传其一也可以）。

- 改为 `completed` 时写入 `completed_at`（已完成的再次提交保留原时间）；改为其他状态时清空。
- `note` 最长 500 字，超过返回 `400 note_too_long`；传空字符串清除备注。
- `400 invalid_status`、`404 execution_order_not_found`；恢复已取消的执行单时，若同任务同账号已有未取消的执行单，返回 `409 execution_order_exists`。
- 成功返回 `{ "execution_order": {...} }`。

### 达人详情

`GET /api/admin/members/{id}` 额外返回 `executions`，为该达人的全部执行单（同上字段）。

### 数据表

数据保存在 `execution_orders` 表（`migrations/0008_execution_orders.sql`）。CI 只部署代码、不执行迁移，Worker 会在首次读写时用 `CREATE TABLE IF NOT EXISTS` 幂等建表，并保证「任务 + 账号」未取消的唯一索引存在。

## 静态资源

Worker 只对外提供 `/`、`/task/{task_code}`（报名页）和 `/admin-ui-polish.css`；`/admin` 及子路径由 Worker 鉴权后返回后台页面。其余路径（源码、建库脚本、文档等）返回 `404 not_found`。`.assetsignore` 同时限制上传到 Assets 的文件。
