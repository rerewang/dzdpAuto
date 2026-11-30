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

## 静态资源

Worker 只对外提供 `/`、`/task/{task_code}`（报名页）和 `/admin-ui-polish.css`；`/admin` 及子路径由 Worker 鉴权后返回后台页面。其余路径（源码、建库脚本、文档等）返回 `404 not_found`。`.assetsignore` 同时限制上传到 Assets 的文件。
