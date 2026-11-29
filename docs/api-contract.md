# API Contract v2

## 达人注册

`POST /api/members/register`

请求包含 `wechat_id` 和至少一个 `platform_accounts`，每个账号包含 `phone`、`uid`、`vip_level`、`screenshot_url`。返回达人编号、找回码和平台账号 ID。

## 找回达人

`POST /api/members/recover`

```json
{"member_code":"002","recovery_code":"K7P9Q2"}
```

返回达人信息及全部平台账号。编号 `2` 和 `002` 视为同一编号。

## 管理平台账号

- `POST /api/members/{member_id}/accounts`：新增账号；
- `PUT /api/members/{member_id}/accounts/{account_id}`：修改账号。

```json
{"phone":"13800000000","uid":"dp_001","vip_level":"8"}
```

## 读取任务

`GET /api/tasks/{task_code}`

前端使用六位任务码，不暴露数据库内部任务 ID。

## 提交报名

`POST /api/tasks/{task_code}/registrations`

```json
{"member_id":1,"platform_account_ids":[14,16],"group_id":3}
```

`platform_account_ids` 至少选择一个，且所有账号必须属于当前达人。`group_id` 可以省略，表示任务来自未知群。

## 管理员查看报名

`GET /api/admin/registrations?task_code=M3P8X1`

返回按平台账号展开的报名记录，包括达人编号、微信号、平台手机号、UID、VIP、群信息和报名时间。
