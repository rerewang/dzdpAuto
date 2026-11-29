# 群任务报名台

## 本地演示

直接打开 `index.html` 即可，页面使用 `localStorage` 模拟成员、账号和报名数据。

## Cloudflare 部署

1. 创建 D1 数据库，并将 `wrangler.toml` 中的 `database_id` 替换为真实 ID。
2. 初始化数据库：

   ```bash
   npx wrangler d1 execute dzdp-auto --remote --file=schema.sql
   ```

3. 部署 Worker：

   ```bash
   npx wrangler deploy
   ```

4. 将 Pages 的站点与 Worker 配置为同域 API，前端会自动请求 `/api`。

## API 说明

- `POST /api/members/register`：创建成员和大众点评账号
- `POST /api/members/recover`：用专属编号和找回码恢复成员
- `GET /api/tasks/:id`：读取任务
- `POST /api/tasks/:id/registrations`：提交报名，可带 `group_id`
- `GET /api/admin/registrations?task_id=102`：读取报名清单
