# 设计草案：老板、套餐与执行 Brief

> 状态：老板、门店去重、套餐、截图、执行说明模板和达人端展示**已实现**。正式说明见 `docs/api-contract.md`、`docs/ddd-design.md` 和 `产品手册.md`。下文保留设计过程，若与正式文档不一致，以正式文档为准。
> 每一期实现后，把对应内容并入 `docs/ddd-design.md`、`docs/api-contract.md`、`产品手册.md` 和 `AGENTS.md`，并在本文标注「已实现」。

## 1. 要解决的问题

1. **重复**：同一家店换一个套餐，或者从线上改成线下，运营就会再建一个门店或从头写一个任务。原因是门店和任务之间缺少「卖的是什么」这一层，套餐信息只能写进任务正文。
2. **判断做没做过不准**：现在只能识别「评过本店」，依据是 `shop_id`、点评门店 ID 或店名模糊比对。识别不了「评过同一个老板的其他门店」，同一家店被拆成多条门店记录后也会漏判。
3. **执行说明（brief）重复写**：每个任务各写一份 `task_steps`。其中一部分步骤各任务通用，一部分只属于某个任务，也没法引用门店截图、套餐截图。

## 2. 已确认的取舍

| 问题 | 结论 |
|---|---|
| 同一老板的不同门店是否互斥 | 每个老板单独设置 |
| 套餐挂在哪一层 | 门店下面，和点评团购一致 |
| 截图存储 | 接入 Cloudflare R2，后台直接上传 |
| 执行阶段是否可配置 | 不可配置。保持现有的派单、前置、核销或到店、发评、验收、结算；brief 步骤挂在阶段下面 |
| 点评门店 ID 是否全系统唯一 | 不做。只在同一个运营内查重 |
| 老板能否多个运营共用 | 不能。老板按归属运营隔离，各看各的 |
| 达人端何时看到步骤 | 维持现状：报名页展示全部步骤，进度页突出当前阶段 |

按 `AGENTS.md` 的开发原则，凡是能用名称表达的地方，接口都直接接受名称：门店接口接受 `merchant`（老板名称），不存在就新建；任务接口接受 `package`（套餐名称），不存在就在任务门店下新建。门店详情一次返回老板、套餐、截图和任务。

## 3. 模型

```text
Merchant 老板（新）
  └── Shop 门店 1..N（shops.merchant_id，可为空）
        ├── ShopPackage 套餐 0..N（新）
        └── Asset 素材（slot：门店主页截图、门头/位置截图）

ShopPackage
  └── Asset 素材（slot：套餐截图）

BriefTemplate 执行模板（新）
  └── steps[]：阶段 + 标题 + 正文（可用占位符）+ 图片引用 + 是否通用

Task 任务
  ├── shop_id    -> Shop
  ├── package_id -> ShopPackage（可空，必须属于 shop_id）（新）
  ├── brief_template_id + brief_template_version（新，可空）
  └── task_steps：从模板复制来的步骤 + 任务自己的步骤
```

### 3.1 Merchant 老板

业务含义：委托我们做点评的客户，通常是一个老板或一个品牌，旗下可能有多家门店。

| 字段 | 说明 |
|---|---|
| `name` | 必填，最长 100 字 |
| `contact` | 联系方式备注，可空，最长 100 字。只在后台展示 |
| `note` | 备注，可空，最长 500 字 |
| `exclusive_shops` | 0/1，同一老板的不同门店是否互斥。默认 0 |
| `cooldown_days` | 同一账号隔多少天可以再评同一家店，`NULL` 表示永不重复（等同现在的规则）。开启互斥时，同老板其他门店也按这个天数算 |
| `owner_admin_id` | 归属运营。普通运营只看自己的老板 |
| `status` | `active` / `disabled`，只能停用不能删除 |

### 3.2 Shop 门店（改动）

- 新增 `merchant_id`（可空）。不挂老板的门店按「单店老板」处理：没有互斥，冷却期为永不重复。
- 新增 `merged_into_id`：被合并的门店记录合并到了哪条门店，合并后状态变为 `disabled`。
- **点评门店 ID 查重**：同一运营新建或修改门店时，如果已有同一个 `dianping_shop_id` 的启用门店，返回 `409 shop_exists` 并带上那条门店的 `shop_id`。跨运营不拦截（不能泄露其他运营的门店），匹配时照旧按点评门店 ID 跨运营识别同一家店。暂不加数据库唯一索引，因为现有数据可能已经有重复，要先用合并工具清理。

### 3.3 ShopPackage 套餐

业务含义：门店在点评上卖的一个团购套餐或体验内容。

| 字段 | 说明 |
|---|---|
| `shop_id` | 必填 |
| `name` | 必填，最长 100 字 |
| `price` | 团购价，单位分，可空 |
| `voucher_required` | 0/1，做这个套餐是否需要买券。任务选了套餐后，`voucher_default` 默认取这个值 |
| `dianping_deal_id` | 点评团购 ID，可空，规则同点评门店 ID |
| `note` | 备注，最长 500 字 |
| `status` | `active` / `disabled`，只能停用不能删除 |

可见范围跟随所属门店。

### 3.4 Asset 素材

业务含义：后台上传到 R2 的图片，挂在门店、套餐、模板或任务上。

| 字段 | 说明 |
|---|---|
| `storage_key` | R2 对象键，随机 32 位十六进制，不可猜测 |
| `content_type` / `size` / `sha256` | 只接受 `image/jpeg`、`image/png`、`image/webp`，最大 5 MB。同一个所属对象下 `sha256` 相同的图片直接复用 |
| `owner_type` / `owner_id` | `shop`、`package`、`template`、`task` |
| `slot` | 只有门店和套餐需要，见下表 |
| `label` / `sort` | 图片说明和排序 |
| `status` | `active` / `disabled`。停用后不再出现在新渲染的 brief 里，R2 对象不删除，方便追溯历史 |

固定的素材位（slot）：

| slot | 所属 | 含义 |
|---|---|---|
| `shop_homepage` | 门店 | 门店主页截图 |
| `shop_location` | 门店 | 门头、位置或导航截图 |
| `package_detail` | 套餐 | 套餐截图 |

图片通过 Worker 路由 `GET /media/{storage_key}` 对外提供，带长缓存头，不经过静态资源目录，所以不需要改 `.assetsignore` 和 `PUBLIC_ASSETS`。地址公开但不可猜测，只能放给达人看的图片；不要上传身份证、合同、聊天记录这类敏感图片。

### 3.5 BriefTemplate 执行模板

业务含义：一类任务通用的执行说明。建任务时选模板，自动带出步骤。

| 字段 | 说明 |
|---|---|
| `name` | 必填，最长 60 字 |
| `task_type` | `online` / `offline` / `NULL`（不限） |
| `steps` | JSON 数组，最多 30 步，见下文 |
| `scope` | `global`（超管维护，所有运营可用）或 `private`（只有创建者可用） |
| `version` | 每次修改 `steps` 加 1 |
| `owner_admin_id` / `status` | 同其他实体，只能停用不能删除 |

步骤结构（模板和任务共用）：

```json
{
  "key": "s_8f3a",
  "phase": "prepare",
  "title": "收藏门店并浏览套餐",
  "body": "搜索「{{门店名}}」，收藏后浏览「{{套餐名}}」至少 30 秒",
  "images": [
    { "source": "slot", "slot": "shop_homepage" },
    { "source": "slot", "slot": "package_detail" },
    { "source": "asset", "asset_id": 12 }
  ],
  "shared": true
}
```

- `key`：步骤稳定 ID，服务端生成，用于同步模板。
- `phase`：`general`（通用说明，不属于某个阶段）、`prepare`、`redeem`、`visit`、`review`。没有买券时不展示 `redeem` 步骤；线上任务不展示 `visit`，线下任务不展示 `redeem`。
- `images`：图片引用。`slot` 在展示时取任务门店或套餐在该素材位上的全部启用图片；`asset` 引用一张具体图片。最多 9 个引用。
- `shared`：是否通用。通用步骤由模板统一维护；非通用步骤是给运营在任务里改写或补充的起点。

占位符在展示时替换，门店改名、套餐改价后正文自动跟着变：

| 占位符 | 取值 |
|---|---|
| `{{门店名}}` | 门店名称 |
| `{{门店地址}}` | 门店地址 |
| `{{套餐名}}` | 套餐名称 |
| `{{套餐价}}` | 套餐团购价，按元展示 |
| `{{到店地址}}` | 任务的 `visit_address`，为空时用门店地址 |
| `{{到店时间}}` | 任务的 `visit_time` |

未知占位符在保存时报错；占位符取不到值时替换为空，预览接口会返回提醒。

### 3.6 Task 任务（改动）

- 新增 `package_id`（可空），必须属于任务的 `shop_id`。
- 新增 `brief_template_id`、`brief_template_version`（可空）。
- `task_steps` 沿用现有字段，步骤结构扩展为 3.5 的格式。旧格式 `{ title, body, image_url }` 继续有效：读取时视为 `phase: general`、`shared: false`，`image_url` 视为一张外链图片。

**模板和任务的关系**：

1. 选模板时，把模板步骤复制进任务，记下模板 ID 和版本号。
2. 运营可以改任意步骤、增删非通用步骤。改过的通用步骤自动变为非通用（`shared: false`），以后同步时不会被覆盖。
3. 模板升级后，任务详情提示「模板有更新」。运营点「同步」时，只替换任务里仍为通用的步骤（按 `key` 对应），新增的通用步骤按模板位置插入，任务自己的步骤保留。
4. 已经在跑的任务不会因为模板修改而自动变化。

文字是复制的，图片是引用的：门店或套餐换了截图，所有引用素材位的任务自动显示新图。

## 4. 判重规则

报名匹配（`src/matching.js`）仍然只提示不拦截，跨运营比对，其他运营的任务只显示为「其他运营」，不返回其任务码、标题、门店名、老板名或套餐名。

同一家店的识别：`shop_id` 相同、点评门店 ID 相同，或者一方是另一方的合并目标（`merged_into_id`）。

| 情况 | 标签 | 级别 | 分数 |
|---|---|---|---|
| 评过本店或本店进行中，冷却期内（或没有冷却期） | `shop_reviewed` | 冲突 | −50（现有） |
| 评过本店，已超过冷却期 | `shop_reviewed_before`：「N 天前评过本店」 | 提醒 | −10 |
| 店名相似（现有规则） | `shop_suspected` | 提醒 | −20（现有） |
| 老板开启互斥，账号评过或正在做同老板的其他门店，冷却期内 | `merchant_reviewed`：「评过同老板的其他门店」 | 冲突 | −40 |
| 老板未开启互斥 | 不打标签，只出现在历史里 | — | — |

- 同店标签的文字里带上当时的套餐名，例如「评过本店（双人套餐，任务 A3K9P2）」。对方是其他运营时只显示「评过本店（其他运营）」。
- 冷却期按发评日期计算。没有发评日期的已完成执行单用完成日期；进行中的执行单一律按冲突处理。和现有 `reviewedOn` 的口径一致。
- 名额补齐（`POST /api/admin/tasks/{task_code}/quota/fill`）照旧跳过冲突级别的账号，所以新的 `merchant_reviewed` 也会被跳过。

## 5. 存量数据迁移

1. 迁移只加表加列，不改动已有数据。
2. 后台提供「疑似重复门店」列表：同一运营下点评门店 ID 相同，或规范化后店名相同的启用门店。
3. 运营选一条作为目标，合并其他门店，有两种合并方式：
   - **直接合并**：被合并门店的任务、套餐、素材全部改挂到目标门店；
   - **转为套餐**：每条被合并的门店在目标门店下生成一个同名套餐，原来挂在它上面的任务改挂到目标门店并选上这个套餐。适合之前「一个套餐建一个门店」的情况。
4. 被合并的门店停用并记录 `merged_into_id`，历史执行单通过任务关联到目标门店，判重不受影响。
5. 老板需要手动创建，再把门店挂上去。门店列表支持多选后批量挂到某个老板。

## 6. API 草案

所有新接口都是管理接口，鉴权和权限范围与现有管理接口一致：普通运营只能看到、操作自己归属的数据，越权返回 `404 *_not_found` 或 `403 admin_forbidden`，和现有门店接口一样。每个接口在 `src/mcp.js` 的 `ADMIN_TOOLS` 里加一条同名工具。

### 6.1 老板

- `GET /api/admin/merchants?status=active|disabled`：每项含 `id`、`name`、`contact`、`note`、`exclusive_shops`、`cooldown_days`、`status`、`owner_admin_id`、`shop_count`、`task_count`。超管额外带 `owner_username` / `owner_display_name`。
- `POST /api/admin/merchants`：新建，归属当前管理员，返回 `201 { "merchant" }`。
- `PUT /api/admin/merchants/{id}`：整体替换，可传 `status`。超管可以传 `owner_admin_id` 转交。
- `POST /api/admin/merchants/{id}/shops`：body `{ "shop_ids": [3, 5] }`，批量把门店挂到这个老板。传 `{ "shop_ids": [3], "detach": true }` 解除关联。门店必须对当前管理员可见。
- 错误码：`merchant_name_required`、`merchant_field_too_long`（附 `field`）、`invalid_cooldown_days`（必须是 1–3650 的整数或 `null`）、`invalid_status`（均为 400）；`merchant_not_found`（404）。

### 6.2 门店（改动和新增）

- `POST/PUT /api/admin/shops`：新增可选字段 `merchant_id`，不可见或已停用的老板返回 `400 invalid_merchant`。同一运营下点评门店 ID 重复返回 `409 shop_exists { "shop_id" }`。
- `GET /api/admin/shops`：每项新增 `merchant_id`、`merchant_name`、`package_count`、`merged_into_id`。
- `GET /api/admin/shops/{id}`：门店详情，返回 `{ "shop", "packages", "assets", "tasks" }`。`tasks` 只含当前管理员可见的任务。
- `GET /api/admin/shops/duplicates`：疑似重复门店分组，`{ "groups": [{ "reason": "dianping_shop_id" | "name", "shops": [...] }] }`。只在当前管理员可见范围内分组，超管看全部。
- `POST /api/admin/shops/merge`：body `{ "target_id": 3, "source_ids": [5, 8], "mode": "move" | "as_packages" }`。所有门店都必须对当前管理员可见；普通运营只能合并自己的门店，跨运营合并只有超管能做。单次最多 20 条。返回 `{ "target_id", "moved_task_count", "created_package_ids" }`。错误码：`invalid_shop_merge`（400，目标在来源里、门店已停用、数量超限等）、`shop_not_found`（404）。

### 6.3 套餐

- `GET /api/admin/shops/{id}/packages?status=`：门店下的套餐，每项带 `assets`（`package_detail` 素材位的图片）。
- `POST /api/admin/shops/{id}/packages`：body `{ "name", "price", "voucher_required", "dianping_deal_id", "note" }`，`price` 单位元，最多两位小数，返回 `201 { "package" }`。
- `PUT /api/admin/packages/{id}`：整体替换，可传 `status`。
- 错误码：`package_name_required`、`package_field_too_long`、`invalid_price`、`invalid_dianping_deal_id`、`invalid_status`（均为 400）；`package_not_found`（404）。

### 6.4 素材

- `POST /api/admin/assets`：两种上传方式，结果一样：
  - `multipart/form-data`：字段 `file`、`owner_type`、`owner_id`、`slot`、`label`，后台页面使用；
  - JSON `{ "data_base64", "content_type", "owner_type", "owner_id", "slot", "label" }`，给 MCP 使用。
  - 返回 `201 { "asset": { "id", "url", "owner_type", "owner_id", "slot", "label", "sort", "status" } }`。所属对象下已有相同图片时返回 `200` 和已有记录。
- `GET /api/admin/assets?owner_type=&owner_id=`：列出某个对象的素材。
- `PUT /api/admin/assets/{id}`：可改 `label`、`slot`、`sort`、`status`。
- `GET /media/{storage_key}`：公开读取图片，不存在或已停用返回 404。
- 错误码：`invalid_asset_type`、`asset_too_large`、`invalid_asset_owner`（所属对象不存在或不可见）、`invalid_asset_slot`（素材位和所属类型不匹配）（均为 400）；`asset_not_found`（404）；`media_not_configured`（503，没有绑定 R2）。

### 6.5 执行模板

- `GET /api/admin/brief-templates?status=&task_type=`：当前管理员可用的模板（全部 `global` 加上自己的 `private`）。返回 `{ "templates": [...], "placeholders": [...], "slots": [...] }`，后两项给表单做提示。
- `POST /api/admin/brief-templates`：body `{ "name", "task_type", "scope", "steps" }`。普通运营只能建 `private`，传 `global` 返回 `403 super_admin_required`。
- `PUT /api/admin/brief-templates/{id}`：整体替换，可传 `status`。`steps` 有变化时 `version` 加 1。只有创建者和超管能改，`global` 模板只有超管能改。
- `POST /api/admin/brief-preview`：body `{ "steps", "task_type", "voucher_required", "shop_id", "package_id", "visit_address", "visit_time" }`，返回渲染后的步骤 `{ "steps": [{ "phase", "title", "body", "images": [url] }], "warnings": [...] }`。`warnings` 里列出取不到值的占位符和没有图片的素材位。
- 错误码：`brief_template_name_required`、`invalid_brief_template`、`invalid_brief_step`（附 `index`）、`invalid_placeholder`（附 `placeholder`）、`invalid_asset_ref`（均为 400）；`brief_template_not_found`（404）。

### 6.6 任务（改动）

- `POST/PUT /api/admin/tasks`：新增 `package_id`（必须属于 `shop_id`，否则 `400 invalid_package`）和 `brief_template_id`。`task_steps` 接受 3.5 的步骤格式。选了套餐但没传 `voucher_default` 时，默认取套餐的 `voucher_required`。
- `GET /api/admin/tasks`：每项新增 `package_id`、`package_name`、`merchant_id`、`merchant_name`、`brief_template_id`、`brief_template_version`、`brief_template_latest_version`（后两个版本号不同即提示「模板有更新」）。
- `POST /api/admin/tasks/{task_code}/brief/sync`：按 3.6 的规则同步通用步骤，返回更新后的 `task`。任务没有关联模板返回 `400 brief_template_required`。
- `POST /api/admin/task-preview`：同时返回渲染后的 `steps`。

### 6.7 达人端（改动）

- `GET /api/tasks/{task_code}`：`steps` 改为渲染后的步骤，每步带 `phase`、`title`、`body`、`images`（图片地址数组），保留 `image_url`（第一张图）兼容旧页面。不返回套餐价以外的内部字段，不返回老板信息。
- `GET /api/tasks/{task_code}/progress`：已入选的账号新增 `brief`，即当前阶段要做的步骤，让达人进入进度页就知道下一步做什么。

## 7. 数据库迁移草案

一期 `migrations/0030_merchants.sql`：

```sql
CREATE TABLE IF NOT EXISTS merchants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  contact TEXT,
  note TEXT,
  exclusive_shops INTEGER NOT NULL DEFAULT 0,
  cooldown_days INTEGER,
  owner_admin_id INTEGER REFERENCES admins(id),
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS merchants_owner_admin_id ON merchants(owner_admin_id);
ALTER TABLE shops ADD COLUMN merchant_id INTEGER REFERENCES merchants(id);
ALTER TABLE shops ADD COLUMN merged_into_id INTEGER REFERENCES shops(id);
CREATE INDEX IF NOT EXISTS shops_merchant_id ON shops(merchant_id);
```

二期 `migrations/0031_packages_assets.sql`：`shop_packages`、`assets` 两张表，`tasks` 加 `package_id`。R2 绑定 `MEDIA` 不写进 `wrangler.toml`，由部署 workflow 在仓库变量 `R2_MEDIA_BUCKET`（测试环境 `R2_MEDIA_BUCKET_TEST`）存在时追加，避免桶还没建时部署失败。

三期 `migrations/0032_brief_templates.sql`：`brief_templates` 表，`tasks` 加 `brief_template_id`、`brief_template_version`。

和现有做法一致：测试环境由 `scripts/d1-apply.mjs` 补迁移；生产 CI 不跑迁移，Worker 首次访问时幂等建表补列。

## 8. 分期

| 期 | 内容 | 主要改动 |
|---|---|---|
| 一 | 老板、门店挂老板、点评门店 ID 查重、合并门店、判重升级 | `src/shops.js`、新 `src/merchants.js`、`src/matching.js`、门店库页面 |
| 二 | 套餐、R2 素材、任务选套餐 | 新 `src/packages.js`、`src/assets.js`、`wrangler.toml`、门店详情页、任务表单 |
| 三 | 执行模板、占位符、图片引用、同步 | 新 `src/briefs.js`、`worker.js` 的 `parseTaskSteps` / `renderTaskBody`、模板管理页、任务表单 |
| 四 | 达人端按阶段展示 brief | `index.html`、进度接口 |

每期都要同步 `src/mcp.js`、正式 API Contract、DDD 文档、产品手册和 E2E。

## 9. 上线前提

- 二期上线前，需要在 Cloudflare 上手动创建 R2 桶（正式和测试各一个，例如 `dzdp-auto-media`、`dzdp-auto-media-test`），确认部署用的 API Token 有 R2 权限，再把桶名写进仓库变量 `R2_MEDIA_BUCKET`、`R2_MEDIA_BUCKET_TEST`。变量没设置时不绑定 R2，上传接口返回 `503 media_not_configured`，其余功能照常可用。
- R2 桶不开公开访问，图片只通过 `/media/{storage_key}` 读取。
