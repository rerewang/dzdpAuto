// 后台 MCP：工具只描述现有管理接口，调用时原样转发给 handleRequest。
// 新增、修改或停用后台接口时，同步改 ADMIN_TOOLS 的路径、说明和参数，不要重写业务逻辑。
// 鉴权用接口令牌（dzdp_ 开头），不使用登录会话。令牌的创建和作废只能在已登录的后台里做。
import { json, body, text } from './common.js';

const TOKEN_PREFIX = 'dzdp_';
const PROTOCOL_VERSION = '2025-11-25';
const MODERN_PROTOCOL = '2026-07-28';
const SUPPORTED_PROTOCOLS = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25', MODERN_PROTOCOL]);
const HANDSHAKE_PROTOCOLS = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);
const PROTOCOL_META = 'io.modelcontextprotocol/protocolVersion';
const SERVER_INFO = { name: 'dzdp-admin', version: '1.0.0' };
const MAX_ACTIVE_TOKENS = 10;

let apiTokensReady = false;
export async function ensureApiTokens(env) {
  if (apiTokensReady) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS admin_api_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    token_prefix TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at TEXT,
    revoked_at TEXT,
    FOREIGN KEY (admin_id) REFERENCES admins(id)
  )`).run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_admin_api_tokens_admin ON admin_api_tokens(admin_id)').run();
  apiTokensReady = true;
}

async function sha256(value) {
  const data = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(data)].map(x => x.toString(16).padStart(2, '0')).join('');
}

function newSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return TOKEN_PREFIX + btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export async function adminFromApiToken(env, raw) {
  if (!raw?.startsWith(TOKEN_PREFIX) || raw.length < 20) return null;
  await ensureApiTokens(env);
  const row = await env.DB.prepare(`SELECT t.id AS token_id, a.id, a.username, a.display_name, a.role, a.status
    FROM admin_api_tokens t JOIN admins a ON a.id = t.admin_id
    WHERE t.token_hash = ? AND t.revoked_at IS NULL`).bind(await sha256(raw)).first();
  if (!row || row.status !== 'active') return null;
  await env.DB.prepare('UPDATE admin_api_tokens SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?').bind(row.token_id).run();
  return { id: row.id, username: row.username, display_name: row.display_name, role: row.role, isSuper: row.role === 'super_admin' };
}

export async function handleApiTokenRoutes(request, env, admin, path) {
  await ensureApiTokens(env);
  const mcpUrl = new URL('/mcp', request.url).href;
  if (request.method === 'GET' && path === '/api/admin/api-tokens') {
    const sql = admin.isSuper
      ? `SELECT t.id, t.name, t.token_prefix, t.created_at, t.last_used_at, t.revoked_at, t.admin_id,
          a.username AS owner_username, a.display_name AS owner_display_name
          FROM admin_api_tokens t JOIN admins a ON a.id = t.admin_id ORDER BY t.id DESC`
      : `SELECT id, name, token_prefix, created_at, last_used_at, revoked_at, admin_id
          FROM admin_api_tokens WHERE admin_id = ? ORDER BY id DESC`;
    const { results } = admin.isSuper ? await env.DB.prepare(sql).all() : await env.DB.prepare(sql).bind(admin.id).all();
    return json({ tokens: results, mcp_url: mcpUrl });
  }
  if (request.method === 'POST' && path === '/api/admin/api-tokens') {
    const name = text((await body(request)).name);
    if (!name) return json({ error: 'token_name_required' }, 400);
    if (name.length > 40) return json({ error: 'token_name_too_long' }, 400);
    const active = await env.DB.prepare('SELECT COUNT(*) AS n FROM admin_api_tokens WHERE admin_id = ? AND revoked_at IS NULL').bind(admin.id).first();
    if (Number(active?.n) >= MAX_ACTIVE_TOKENS) return json({ error: 'too_many_tokens' }, 400);
    const secret = newSecret();
    const result = await env.DB.prepare('INSERT INTO admin_api_tokens (admin_id, name, token_hash, token_prefix) VALUES (?, ?, ?, ?)')
      .bind(admin.id, name, await sha256(secret), secret.slice(0, 12)).run();
    return json({ token: { id: result.meta.last_row_id, name, token_prefix: secret.slice(0, 12), secret, mcp_url: mcpUrl } }, 201);
  }
  const match = path.match(/^\/api\/admin\/api-tokens\/(\d+)$/);
  if (match && request.method === 'DELETE') {
    const row = await env.DB.prepare('SELECT id, admin_id, revoked_at FROM admin_api_tokens WHERE id = ?').bind(Number(match[1])).first();
    if (!row || (!admin.isSuper && Number(row.admin_id) !== Number(admin.id))) return json({ error: 'api_token_not_found' }, 404);
    if (!row.revoked_at) await env.DB.prepare('UPDATE admin_api_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE id = ?').bind(row.id).run();
    return json({ revoked: true });
  }
  return json({ error: 'not_found' }, 404);
}

const str = description => ({ type: 'string', description });
const int = description => ({ type: 'integer', description });
const nullableInt = description => ({ type: ['integer', 'null'], description });
const strOrNull = description => ({ type: ['string', 'null'], description });
const bool = description => ({ type: 'boolean', description });
const intArr = description => ({ type: 'array', description, items: { type: 'integer' } });
const objArr = description => ({ type: 'array', description, items: { type: 'object' } });
const registrationItems = {
  type: 'array',
  description: '每项包含 registration_id 和 platform_account_id，最多 200 项',
  items: {
    type: 'object',
    properties: { registration_id: int('报名 ID'), platform_account_id: int('平台账号 ID') },
    required: ['registration_id', 'platform_account_id']
  }
};
const dianpingAccount = {
  type: 'object',
  properties: {
    nickname: str('点评昵称，可空，最长 60 字'),
    phone: str('11 位手机号，或只填后 4 位。完整号码全库唯一，尾号不查重'),
    uid: str('纯数字 UID，1 到 20 位'),
    vip_level: str('VIP 等级，可空'),
    meituan_level: str('美团等级，可空，最长 30 字'),
    meituan_nickname: str('美团昵称，可以不填，最长 60 字'),
    screenshot_url: str('主页截图 data URL，可空')
  },
  required: ['phone', 'uid']
};
const taskFields = {
  title: str('任务标题，最长 100 字'),
  task_type: str('online 线上单，或 offline 线下到店单'),
  requirement_ids: { type: 'array', items: { type: 'string' }, description: '要求项 ID，来自 dzdp_get_task_options；不传则不改' },
  extra_requirements: str('补充要求，每行一条，最长 1000 字'),
  visit_address: str('到店地址，仅线下单，最长 200 字'),
  visit_time: str('到店时间，仅线下单，最长 100 字'),
  free_text: str('自由填写，原样展示，最长 2000 字'),
  brief_body: str('执行步骤正文。文字变量 {{门店名}} {{门店地址}} {{套餐名}} {{套餐价}} {{到店地址}} {{到店时间}}；图片变量 {{门店主页}} {{门头}} {{套餐图}}，按上传顺序换成这家店或这个套餐的图。不认识的变量返回 invalid_placeholder。不传则保留原文；新建且选了模板时不传就用模板正文'),
  task_steps: { type: 'array', description: '旧的分步格式，仅在没传 brief_body 时使用，会编成一篇正文。每项 {title, body, images}。images 用 {source:slot, slot:shop_homepage|shop_location|package_detail}', items: { type: 'object' } },
  brief_template: str('执行说明模板名称，来自 dzdp_list_brief_templates。同名有多条时返回 brief_template_ambiguous。空字符串表示不使用模板'),
  brief_template_id: nullableInt('执行说明模板 ID。不传 brief_template 时使用；null 表示不使用模板'),
  internal_quote: str('内部报价，仅后台可见，最长 100 字'),
  shop_id: int('关联门店 ID'),
  package: str('套餐名称，须同时有门店。门店下同名启用套餐复用，没有就新建；空字符串表示不选套餐'),
  package_id: nullableInt('套餐 ID，来自 dzdp_list_packages，须属于这家门店。不传 package 时使用；null 表示不选。都不传时沿用原套餐，换门店会清空'),
  voucher_default: bool('是否默认需要买券。线上单需要买券时，执行单多一个核销步骤。不传时，选了套餐就跟套餐的 voucher_required'),
  settle_amount: str('达人结算价，单位元，最多两位小数。空字符串表示清空'),
  copies: { description: '发评文案。字符串数组时每项一条；一段文字时用空行分隔。勾了只给要点时，整段发给每个达人。只替换还没用过的文案', oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
  copy_outline_only: bool('只给要点。为 true 时文案整段发给每个达人，由达人自己写'),
  copy_image_count: int('图片张数，0 到 30，写进发给达人的消息。null 或空字符串表示清空'),
  owner_admin_id: int('归属运营的管理员 ID，仅超级管理员可传。转交归属时执行人会被清掉'),
  assignee_admin_id: nullableInt('执行人管理员 ID。null 表示自己做。必须是自己的协助。只有任务归属人能改'),
  status: str('active 进行中，或 closed 关闭。关闭后不能再报名，已有执行单保留')
};

function tool({ name, description, method, path, params = [], properties = {}, required = [], readOnly = false, destructive = false, idempotent = false, openWorld = false }) {
  return {
    name, description, method, path, params,
    inputSchema: { type: 'object', properties, additionalProperties: false, ...(required.length ? { required } : {}) },
    annotations: { readOnlyHint: readOnly, destructiveHint: destructive, idempotentHint: idempotent || readOnly, openWorldHint: openWorld }
  };
}

export const ADMIN_TOOLS = [
  tool({ name: 'dzdp_whoami', description: '查看当前接口令牌对应的管理员。权限与该管理员在后台一致。', method: 'GET', path: '/api/admin/me', readOnly: true }),
  tool({ name: 'dzdp_list_tasks', description: '列出当前管理员可见的任务。返回任务码、标题、正文、报价、门店、买券默认值、结算价、名额 headcount、周期 quota_cadence、已开放日期还缺 open_gap、报名账号数、待处理数和已入选数。status 为 active 或 closed。', method: 'GET', path: '/api/admin/tasks',
    properties: { owner_admin_id: int('按归属运营过滤，仅超级管理员') }, readOnly: true }),
  tool({ name: 'dzdp_list_quotas', description: '查看进行中任务的周期名额。按天返回今天起 7 天每天还缺多少；按周、按月返回这一期和下一期。periods 列出已开放日期。可传 task_code 只看一个任务。', method: 'GET', path: '/api/admin/quotas',
    properties: { task_code: str('6 位任务码，可选') }, readOnly: true }),
  tool({ name: 'dzdp_get_home', description: '运营主页：今天的安排还剩几件、完成几件，逾期和没写日期的数量，以及今天做完的步骤。只看我的时候，已经交给协助的任务不进安排和还剩，收在 delegated。delegated.tasks 按任务列出店名、标题、还剩几件和跟着过去的便签；delegated.notes 是没挂这些任务的单独便签。执行人是自己、归属不是自己的行带 delegated=true。scope=all 仍看全部，件数不因交出减少，delegated 为空。昨天或更早做完的不进今天。当前步骤是待派单或待结算、还没写日期的也进今天的 open，不算没写日期；计划在以后的派单和结算不进今天。已经结算的单独列在 done 里，带金额。同一张执行单的完成记录只留最后一步。线下单的 open 和 done 带 visit_date。seats.today 是还没排人的空名额：按天的今天还缺，以及明天还缺（明天发评今天排），按周只在周六日还缺，按月只在最后三天还缺；人数加进 summary.unfilled、planned 和 remaining，不生成执行单。每项空位带这张任务还没排上的意向 intents、intent_count、unmatched_intent_count，意向不占名额。seats.tomorrow 是按天任务明天的空位。seats.later 是还没到截止的按周、按月空位，不占今天件数，同样带意向。seats.missed_yesterday 是昨天没排满的店数。next_day 是明天：还没做完且计划在明天的进 open，上一步没做完时带 waiting_on 和 action_step；今天已经做完的不进明天。完成日就是明天的才进 done，每张只留最后一步。便签 notes 是自己还在做的，或执行人是自己的。没勾完且日期已过的，谁先打开今天都把 due_on 改成今天；due_on 为明天的记在明天。intents 是还没排上的意向，不计入安排和还剩。', method: 'GET', path: '/api/admin/home',
    properties: { scope: str('mine 只看自己的任务，all 看全部。只有超级管理员的 all 生效，默认 mine') }, readOnly: true }),
  tool({ name: 'dzdp_list_intents', description: '列出运营从微信记下的意向。默认只看还没排上、也没划掉的。可传 task_code 只看一张任务。who 对上编号、微信号或唯一昵称时带达人；对不上则 unmatched 为 true。这张任务已有未取消执行单时，prior_status 为 completed（做过）或 pending（进行中）。意向不占名额，也不计入今天的还剩。', method: 'GET', path: '/api/admin/intents',
    properties: { task_code: str('6 位任务码，可选'), status: str('open、dismissed、placed 或 all，默认 open'), scope: str('mine 或 all。只有超级管理员的 all 生效') }, readOnly: true }),
  tool({ name: 'dzdp_create_intent', description: '记下一条意向。who 填编号、微信号或昵称。task_code、task_id、shop_id 至少给一个；只给门店且这家店只有一张进行中任务时，自动挂上那张任务。对上达人且这张任务已有未取消执行单时仍可记下，返回里带 prior_status。同一人同一任务已有未划掉意向时返回 intent_exists。', method: 'POST', path: '/api/admin/intents',
    properties: { who: str('编号、微信号或昵称，1 到 60 字'), note: str('备注，可不填，最多 200 字'), task_code: str('6 位任务码'), task_id: int('任务 ID，一般用 task_code'), shop_id: int('门店 ID') }, required: ['who'] }),
  tool({ name: 'dzdp_update_intent', description: '改一条意向。status 传 dismissed 表示划掉，open 表示重新打开。member_id 把未建档的意向挂到达人。也可改 note、who、任务或门店。记下意向之后又生成了未取消执行单的，会变成 placed。记下之前就有的执行单不收掉这条意向。', method: 'PUT', path: '/api/admin/intents/{id}',
    params: ['id'], properties: { id: int('意向 ID'), status: str('open 或 dismissed'), member_id: int('挂上的达人 ID'), note: str('备注'), who: str('编号、微信号或昵称'), task_code: str('改挂到这张任务'), task_id: int('改挂到这张任务'), shop_id: int('改挂到这家店') }, required: ['id'], idempotent: true }),
  tool({ name: 'dzdp_create_note', description: '给自己记一条便签，例如今天要约几个人。可选挂到任务或门店。due_on 默认今天。assignee_admin_id 交给自己的协助，不传就是自己记。', method: 'POST', path: '/api/admin/notes',
    properties: { body: str('便签内容，1 到 200 字'), task_id: int('可选，关联任务 ID'), shop_id: int('可选，关联门店 ID'), due_on: str('记在哪一天，YYYY-MM-DD，默认今天'), assignee_admin_id: nullableInt('执行人。null 或不传表示自己。必须是自己的协助') }, required: ['body'] }),
  tool({ name: 'dzdp_update_note', description: '修改便签。作者可改正文、关联、日期、勾完和交给谁。执行人只能改 done。done 为 true 表示今天勾完，false 表示重新打开。', method: 'PUT', path: '/api/admin/notes/{id}',
    params: ['id'], properties: { id: int('便签 ID'), body: str('新内容，1 到 200 字'), task_id: int('关联任务，空表示取消关联'), shop_id: int('关联门店，空表示取消关联'), due_on: str('YYYY-MM-DD'), done: bool('是否勾完'), assignee_admin_id: nullableInt('执行人。null 表示收回。必须是自己的协助。只有作者能改') }, required: ['id'], idempotent: true }),
  tool({ name: 'dzdp_delete_note', description: '删除自己写的一条便签。执行人不能删。', method: 'DELETE', path: '/api/admin/notes/{id}',
    params: ['id'], properties: { id: int('便签 ID') }, required: ['id'], destructive: true, idempotent: true }),
  tool({ name: 'dzdp_set_quota', description: '设置或清除任务名额。headcount 为 0 到 500，cadence 为 daily、weekly 或 monthly。0 表示已开放日期都不招人。headcount 为 null 表示清除。', method: 'PUT', path: '/api/admin/tasks/{task_code}/quota',
    params: ['task_code'], properties: { task_code: str('6 位任务码'), headcount: nullableInt('每一期要几个账号，0 到 500。null 表示清除，清除时不必传 cadence'), cadence: str('设置名额时必填：daily 每天 / weekly 每周 / monthly 每月') }, required: ['task_code', 'headcount'], idempotent: true }),
  tool({ name: 'dzdp_fill_quota', description: '按推荐分从最早还有空位的已开放日期开始补名额。按天可排到今天起 7 天内；按周、按月排到这一期和下一期。今天的发评计划日期是今天，后面的日期放到对应那天或下一期第一天。period_start 只补这一期（须是已开放日期的开始日，按天就是那一天，按周是周一，按月是 1 日）；不传则补全部已开放日期。红色冲突的账号跳过。只收一人一号时，同一个人只补一个账号；已关联的达人算同一个人。未设名额或未选周期返回 quota_required。日期不在已开放范围内返回 invalid_quota_period。发评日就是这一期的开始日。线上前置和核销在发评前一天且不早于今天，验收和结算与发评同一天。线下到店在发评前一天且不早于今天，前置是今天，验收和结算与发评同一天。派单都写今天。', method: 'POST', path: '/api/admin/tasks/{task_code}/quota/fill',
    params: ['task_code'], properties: { task_code: str('6 位任务码'), period_start: str('可选，YYYY-MM-DD，只补这一期') }, required: ['task_code'] }),
  tool({ name: 'dzdp_recommend_talents', description: '按任务要求推荐还没报名、也没被指派的达人账号。规则与报名匹配相同，红色冲突不返回，最多 20 条。只收一人一号时每人只留一个账号。限上海IP和补充要求无法自动判断，会写在 notes 里。执行人查看时，候选人范围跟任务归属人，不扩成自己的达人总表。', method: 'GET', path: '/api/admin/tasks/{task_code}/recommendations',
    params: ['task_code'], properties: { task_code: str('6 位任务码') }, required: ['task_code'], readOnly: true }),
  tool({ name: 'dzdp_rank_invite_talents', description: '按邀约顺序列出达人。registered 是已报名或 member_codes 里点名的人，unregistered 是还没报名的人。两段都按 7 天、14 天、30 天单量从少到多排。同一人只留一个账号。红色冲突不进入名单；点名或已报名但被跳过的人在 skipped。member_codes 可传截图里的编号，逗号分隔。limit 默认 20，最多 50。不返回找回码。', method: 'GET', path: '/api/admin/tasks/{task_code}/invite-ranks',
    params: ['task_code'], properties: { task_code: str('6 位任务码'), member_codes: str('可选，报名编号，逗号分隔，2 和 002 等价'), limit: int('每段最多几人，1 到 50，默认 20') }, required: ['task_code'], readOnly: true }),
  tool({ name: 'dzdp_find_task_member', description: '在一张任务里按专属编号查找达人，用来排人。不返回找回码。超管归属的任务能查到该超管能看见的达人；普通运营归属只返回对方能看见的。找不到返回 member_not_found。', method: 'GET', path: '/api/admin/tasks/{task_code}/member',
    params: ['task_code'], properties: { task_code: str('6 位任务码'), member_code: str('专属编号，2 和 002 等价') }, required: ['task_code', 'member_code'], readOnly: true }),
  tool({
    name: 'dzdp_create_task', description: '创建任务。成功后返回 6 位 task_code，后续用任务码而不是内部 ID。', method: 'POST', path: '/api/admin/tasks',
    properties: taskFields, required: ['title', 'task_type']
  }),
  tool({
    name: 'dzdp_update_task', description: '修改任务。只转交归属时只传 task_code 和 owner_admin_id，执行人会被清掉。只改执行人时只传 assignee_admin_id，null 表示自己做，必须是自己的协助，不是则返回 invalid_assignee。只关闭或重开时只传 status（active 或 closed）。只改接单广场时只传 plaza_visible。编辑正文时带上要保留的字段，未传的模板字段可能被清空。执行人不能改任务正文、归属和报价。', method: 'PUT', path: '/api/admin/tasks/{task_code}',
    params: ['task_code'], properties: { task_code: str('6 位任务码'), ...taskFields, plaza_visible: bool('是否展示在接单广场。创建后默认不展示') }, required: ['task_code'], idempotent: true
  }),
  tool({
    name: 'dzdp_preview_task', description: '按任务表单预览达人端正文，不保存。', method: 'POST', path: '/api/admin/task-preview',
    properties: taskFields, readOnly: true
  }),
  tool({ name: 'dzdp_get_task_options', description: '读取任务要求选项。所有管理员可读。', method: 'GET', path: '/api/admin/task-options', readOnly: true }),
  tool({
    name: 'dzdp_update_task_options', description: '保存全部任务要求选项，仅超级管理员。必须提交完整 groups。已有选项不能删，只能 enabled=false；新增项 id 传空字符串。', method: 'PUT', path: '/api/admin/task-options',
    properties: { groups: objArr('完整分组，结构与 dzdp_get_task_options 的 groups 相同') }, required: ['groups'], idempotent: true
  }),
  tool({
    name: 'dzdp_list_registrations', description: '报名名单，按平台账号展开。不传 task_code 返回可见范围内的报名，包含已拒绝（rejected_at 非空且没有执行单）。可传 task_status=active 只看进行中任务。match 只提示不拦截。同一人在这张任务上已有未取消执行单时是黄色提醒，不是红色冲突。identity 带同一人的其他达人。', method: 'GET', path: '/api/admin/registrations',
    properties: { task_code: str('6 位任务码'), task_id: int('内部任务 ID，一般用 task_code'), task_status: str('active 或 closed。与 task_code 同时传时以 task_code 为准') }, readOnly: true
  }),
  tool({
    name: 'dzdp_assign_member_to_task', description: '直接指派达人到任务，无需报名，直接为所选大众点评账号创建执行单；已有未取消执行单的账号会跳过。同一人的另一个达人已有这张任务的未取消执行单时不拦截，只在 same_person 里提醒。安排任务时：线上单没说日期就今天派单和前置，买券则今天核销，明天发评、验收、结算；可传 review_date 指定发评日，前置和核销改为发评前一天且不早于今天。线下单必须传 visit_date，否则 visit_date_required；前置是今天，发评、验收、结算是到店次日。', method: 'POST', path: '/api/admin/tasks/{task_code}/assignments',
    params: ['task_code'], properties: { task_code: str('6 位任务码'), member_id: int('达人 ID'), platform_account_ids: intArr('该达人的大众点评账号 ID'), visit_date: str('线下单的到店日 YYYY-MM-DD，必填'), review_date: str('线上单的发评日 YYYY-MM-DD。不传则明天发评') }, required: ['task_code', 'member_id', 'platform_account_ids']
  }),
  tool({
    name: 'dzdp_register_member_for_task', description: '管理员代达人报名。选择已有达人及其一个或多个大众点评账号；重复提交同一任务、达人和群时，会把尚未关联的新账号追加到原报名；报名后仍需用 dzdp_create_execution_orders 批准并生成执行单。同一人已有这张任务的未取消执行单时不拦截，只在 same_person 里提醒。', method: 'POST', path: '/api/admin/tasks/{task_code}/registrations',
    params: ['task_code'], properties: { task_code: str('6 位任务码'), member_id: int('达人 ID'), platform_account_ids: intArr('该达人的大众点评账号 ID'), group_id: int('可选群 ID') }, required: ['task_code', 'member_id', 'platform_account_ids']
  }),
  tool({
    name: 'dzdp_decide_registrations', description: '拒绝或撤销拒绝报名账号。action 为 reject 或 restore。已有未取消执行单的账号不能拒绝。', method: 'POST', path: '/api/admin/registration-decisions',
    properties: { action: str('reject 或 restore'), items: registrationItems }, required: ['action', 'items'], idempotent: true
  }),
  tool({
    name: 'dzdp_create_execution_orders', description: '批准报名：为选中的任务账号生成执行单，并清除拒绝标记。已有未取消执行单的会被跳过。安排任务时如果用户没说时间：线上单今天派单和前置，买券则今天核销，明天发评、验收、结算。可传 review_date 改发评日，前置和核销改为发评前一天且不早于今天。线下单必须传 visit_date，没传返回 visit_date_required；前置是今天，发评、验收、结算是到店次日。一批里线上和线下可以混着，visit_date 只用于线下单。', method: 'POST', path: '/api/admin/execution-orders',
    properties: { items: registrationItems, visit_date: str('线下单的到店日 YYYY-MM-DD。批次里有线下单时必填'), review_date: str('线上单的发评日 YYYY-MM-DD。不传则明天发评') }, required: ['items'], idempotent: true
  }),
  tool({
    name: 'dzdp_list_execution_orders', description: '列出执行单，含平台账号昵称和等级、步骤、计划日期、是否逾期、结算信息、任务状态 task_status（active 进行中，closed 已关闭）、取消原因 cancel_reason（flaked 鸽了，operator 我们取消，旧单为空）、发评文案 copy_text、最近复制时间 copied_at，以及同一人关联 identity。', method: 'GET', path: '/api/admin/execution-orders',
    properties: {
      task_code: str('只看某个任务'), member_id: int('只看某个达人'), status: str('pending、completed 或 cancelled'),
      step: str('当前步骤：dispatch、prepare、redeem、visit、review、accept、settle，或 done'),
      overdue: str('传 1 只看逾期'), from: str('计划日期起，YYYY-MM-DD'), to: str('计划日期止，YYYY-MM-DD'),
      owner_admin_id: int('按归属运营过滤，仅超级管理员')
    }, readOnly: true
  }),
  tool({
    name: 'dzdp_get_execution_order', description: '读取一张执行单。返回步骤、计划日期、是否逾期、结算、发评文案 copy_text、最近复制时间 copied_at，以及同一人关联 identity。不存在或无权查看时为 execution_order_not_found。', method: 'GET', path: '/api/admin/execution-orders/{id}',
    params: ['id'], properties: { id: int('执行单 ID') }, required: ['id'], readOnly: true
  }),
  tool({
    name: 'dzdp_update_execution_order', description: '修改单张执行单的状态、备注、是否买券或结算信息。我们取消用 status=cancelled（不传 cancel_reason 也记为 operator）。达人鸽了用 status=cancelled 且 cancel_reason=flaked，名额空出，步骤保留。已完成的单不能标鸽了。恢复用 pending，并清掉取消原因。', method: 'PUT', path: '/api/admin/execution-orders/{id}',
    params: ['id'], properties: {
      id: int('执行单 ID'), status: str('pending、completed 或 cancelled'), cancel_reason: str('取消原因：flaked 达人鸽了，operator 我们取消。只在 status=cancelled 时有效'), note: str('备注，最多 500 字，空字符串清除'),
      voucher_required: bool('是否买券，改变后步骤会增减'), settle_amount: str('结算金额，单位元；空字符串清空'), settle_note: str('结算备注'), settled_on: str('已完成执行单的结算日期 YYYY-MM-DD。修改后，同一次结算完成的步骤日期一并改掉'),
      copy_text: str('改写这一单的发评文案，最多 2000 字。空字符串且还没复制给达人时，把文案退回任务')
    }, required: ['id'], idempotent: true
  }),
  tool({
    name: 'dzdp_copy_for_members', description: '给执行单取用发评文案，并生成可以直接发给达人的微信消息。还没有文案的执行单会自动取下一条未用文案；已经有的重复复制同一条。文案不够的在 no_copy_ids。多个达人时按人分成 groups，请分别发送。',
    method: 'POST', path: '/api/admin/execution-orders/copy',
    properties: { ids: { type: 'array', items: { type: 'integer' }, description: '执行单 ID，1 到 200 个' } }, required: ['ids']
  }),
  tool({
    name: 'dzdp_advance_executions', description: '推进执行单到某一步。该步之前未完成的步骤一并记为完成。结算不要用这个工具，用 dzdp_settle_executions。', method: 'POST', path: '/api/admin/execution-orders/advance',
    properties: {
      ids: { type: 'array', items: { type: 'integer' }, description: '执行单 ID，1 到 200 个' },
      to_step: str('推进到的步骤：dispatch、prepare、redeem、visit、review、accept'),
      done_on: str('完成日期，YYYY-MM-DD，默认今天（北京时间）'),
      next_planned_date: str('下一步计划日期，不传则不设'), note: str('覆盖备注，最多 500 字')
    }, required: ['ids', 'to_step']
  }),
  tool({
    name: 'dzdp_undo_execution', description: '撤销一张执行单最近一次推进。同一次推进完成的步骤会一起撤回。', method: 'POST', path: '/api/admin/execution-orders/undo',
    properties: { id: int('执行单 ID') }, required: ['id']
  }),
  tool({
    name: 'dzdp_plan_executions', description: '设置执行单计划日期。多张执行单同一天：传 ids、planned_date，step 不传则针对每张的当前步骤。一张执行单的多个步骤：ids 只能有一个，改传 plans，planned_date 为 null 或空字符串表示清空。', method: 'PUT', path: '/api/admin/execution-orders/plan',
    properties: {
      ids: intArr('执行单 ID，1 到 200 个'),
      planned_date: strOrNull('单步骤模式的计划日期 YYYY-MM-DD。null 或空字符串清空'),
      step: str('步骤名：dispatch、prepare、redeem、visit、review、accept、settle。不传则针对每张执行单的当前步骤'),
      plans: { type: 'array', description: '单张执行单的多步骤日期。与 planned_date 二选一', items: { type: 'object', properties: { step: str('步骤名'), planned_date: strOrNull('YYYY-MM-DD，null 或空字符串清空') }, required: ['step', 'planned_date'] } }
    }, required: ['ids'], idempotent: true
  }),
  tool({
    name: 'dzdp_settle_executions', description: '结算执行单，状态变为已完成。金额单位元，不填则用任务结算价。', method: 'POST', path: '/api/admin/execution-orders/settle',
    properties: {
      ids: { type: 'array', items: { type: 'integer' }, description: '执行单 ID，1 到 200 个' },
      amount: str('统一金额，单位元'), amounts: { type: 'object', description: '按执行单 ID 分别指定金额，键是 ID 字符串，空值表示这张不单独指定' },
      note: str('结算备注'), settled_on: str('结算日期 YYYY-MM-DD，默认今天')
    }, required: ['ids']
  }),
  tool({ name: 'dzdp_list_members', description: '达人清单。普通运营可看到自己代建或报过自己任务的达人。含待审核账号数、VIP 区间、进行中/已完成单数、做过的行业和最近一单。已关联时 identity 带同一人的其他达人；进行中和已完成计入这些关联达人在可见范围内的执行单。找回码仍在返回里，清单页不展示。', method: 'GET', path: '/api/admin/members', readOnly: true }),
  tool({ name: 'dzdp_member_task_stats', description: '达人任务数。一行一个启用中的达人：账号个数、各账号 VIP 与美团等级，以及每家门店做过几次。按门店分列，不按行业。已删除的达人不返回。只统计未取消的执行单，不返回找回码。', method: 'GET', path: '/api/admin/member-task-stats', readOnly: true }),
  tool({
    name: 'dzdp_create_member', description: '代建达人，所有管理员可用。微信号必填，手机号不想填可以不填。不传 contact_phone、只传 11 位数字的 wechat_id 时，仍会同时存成联系手机号。新大众点评账号为待审核，需超管用 dzdp_review_account 通过。记录当前管理员为创建人。',
    method: 'POST', path: '/api/admin/members',
    properties: {
      wechat_id: str('微信号'),
      contact_phone: str('11 位手机号，不想填可以不填'),
      activity_area: str('活动区域，可以不填，最长 60 字'),
      wechat_nickname: str('微信昵称，可空，最长 60 字'),
      platform_accounts: { type: 'array', description: '至少一个大众点评账号', items: dianpingAccount },
      ref_member_code: str('邀请人专属编号，可空。仅首次绑定')
    },
    required: ['wechat_id', 'platform_accounts']
  }),
  tool({ name: 'dzdp_get_member', description: '达人详情：账号、报名历史、执行单和同一人关联 identity。找回码会返回，不要写进对达人可见的内容。', method: 'GET', path: '/api/admin/members/{id}', params: ['id'], properties: { id: int('达人 ID') }, required: ['id'], readOnly: true }),
  tool({
    name: 'dzdp_update_member', description: '修改达人联系方式，仅超级管理员。微信号和手机号至少保留一个。保存结算二维码时只传 settlement_qr_url，不要和其他字段一起传。专属编号和找回码不能改。', method: 'PUT', path: '/api/admin/members/{id}',
    params: ['id'], properties: {
      id: int('达人 ID'),
      wechat_id: str('微信号。不传则保留原值；11 位数字会同时写入手机号'),
      contact_phone: str('11 位手机号。空字符串清除'),
      wechat_nickname: str('微信昵称，最长 60 字。空字符串清除'),
      activity_area: str('活动区域，可以不填，最长 60 字。空字符串清除'),
      settlement_qr_url: strOrNull('结算二维码 data URL（png、jpeg 或 webp）。null 或空字符串清除。单独传，不与联系方式一起改')
    }, required: ['id'], idempotent: true
  }),
  tool({
    name: 'dzdp_link_members', description: '把两个达人标记为同一个人。不合并账号，不删除执行单。已经在同一组里时幂等。两组都已有关联时合并成一组。普通运营只能关联自己能看到的达人。',
    method: 'POST', path: '/api/admin/member-links',
    properties: { member_code: str('达人专属编号，2 和 002 等价'), other_member_code: str('另一个达人的专属编号'), note: str('备注，可不填，最长 200 字') },
    required: ['member_code', 'other_member_code'], idempotent: true
  }),
  tool({
    name: 'dzdp_unlink_members', description: '把这个达人从同一人关联里拿出来。组里剩下不足两人时，整组解散。不删除达人或执行单。',
    method: 'DELETE', path: '/api/admin/member-links',
    properties: { member_code: str('要解除关联的达人专属编号') },
    required: ['member_code'], destructive: true
  }),
  tool({
    name: 'dzdp_update_member_account', description: '修改达人的大众点评账号，仅超级管理员。手机号和 UID 的格式与后台修改账号接口相同。超管修改不改变审核状态。', method: 'PUT', path: '/api/admin/members/{id}/accounts/{account_id}',
    params: ['id', 'account_id'], properties: {
      id: int('达人 ID'), account_id: int('平台账号 ID'), phone: str('11 位手机号，或只填后 4 位。完整号码全库唯一，尾号不查重'), uid: str('纯数字 UID，1 到 20 位'),
      nickname: str('点评昵称，最长 60 字，省略保留，空字符串清除'), vip_level: str('VIP 等级，可空'), meituan_level: str('美团等级，可空，最长 30 字'),
      meituan_nickname: str('美团昵称，可以不填，最长 60 字。省略保留，空字符串清除。只改这个不重新进入审核'),
      check_report: str('后台账号检查记录，可多行，最长 10000 字。内容变更时自动记检查时间，省略保留，空字符串清除')
    }, required: ['id', 'account_id', 'phone', 'uid'], idempotent: true
  }),
  tool({
    name: 'dzdp_add_member_account', description: '为已有达人新增大众点评账号，仅超级管理员。手机号和 UID 按全库唯一规则校验；新增账号默认已审核。', method: 'POST', path: '/api/admin/members/{id}/accounts',
    params: ['id'], properties: {
      id: int('达人 ID'), phone: str('11 位手机号，或只填后 4 位。完整号码全库唯一，尾号不查重'), uid: str('纯数字 UID，1 到 20 位'),
      nickname: str('点评昵称，可空，最长 60 字'), vip_level: str('VIP 等级，可空'), meituan_level: str('美团等级，可空，最长 30 字'),
      meituan_nickname: str('美团昵称，可以不填，最长 60 字'), screenshot_url: str('主页截图 data URL，可空')
    }, required: ['id', 'phone', 'uid']
  }),
  tool({
    name: 'dzdp_review_account', description: '通过账号审核，仅超级管理员。action 固定为 approve。', method: 'POST', path: '/api/admin/members/{id}/accounts/{account_id}/review',
    params: ['id', 'account_id'], properties: { id: int('达人 ID'), account_id: int('平台账号 ID'), action: str('固定传 approve') }, required: ['id', 'account_id', 'action'], idempotent: true
  }),
  tool({
    name: 'dzdp_delete_member', description: '删除达人及其账号、报名和执行单，仅超级管理员。危险操作：confirm 必须是该达人的专属编号。', method: 'DELETE', path: '/api/admin/members/{id}',
    params: ['id'], properties: { id: int('达人 ID'), confirm: str('该达人的专属编号，2 与 002 等价') }, required: ['id', 'confirm'], destructive: true
  }),
  tool({
    name: 'dzdp_delete_member_account', description: '删除一个大众点评账号及其执行单和报名记录，仅超级管理员。危险操作：confirm 必须是该账号的 UID。', method: 'DELETE', path: '/api/admin/members/{id}/accounts/{account_id}',
    params: ['id', 'account_id'], properties: { id: int('达人 ID'), account_id: int('平台账号 ID'), confirm: str('该账号的 UID') }, required: ['id', 'account_id', 'confirm'], destructive: true
  }),
  tool({
    name: 'dzdp_check_account', description: '发起一次 Agent 账号检查：采集插件抓取点评主页和评价页，项目解析评分，需要语义判断时排一个判断任务（用 dzdp_claim_llm_job 领取）。同一账号已有进行中的检查时返回该检查。可见该达人的管理员都能发起；超过每日检查上限返回 agent_quota_exceeded。',
    method: 'POST', path: '/api/admin/members/{id}/accounts/{account_id}/checks',
    params: ['id', 'account_id'], properties: { id: int('达人 ID'), account_id: int('平台账号 ID') }, required: ['id', 'account_id']
  }),
  tool({
    name: 'dzdp_list_account_checks', description: '查看某个点评账号的检查历史（最近 20 次）：结论、风险分、置信度、预筛三项、30 天指标、风险信号和证据，以及进行中的检查。',
    method: 'GET', path: '/api/admin/members/{id}/accounts/{account_id}/checks',
    params: ['id', 'account_id'], properties: { id: int('达人 ID'), account_id: int('平台账号 ID') }, required: ['id', 'account_id'], readOnly: true
  }),
  tool({
    name: 'dzdp_list_agent_runs', description: 'Agent 运行记录，每页 50 条，附各状态数量。status 可选 running（进行中）、waiting_browser（等采集插件）、waiting_llm（等模型判断）、attention（受阻、额度暂停或结论为人工复核）、failed、done。失败时 error 是稳定错误码，error_detail 是页面证据（不含原始 HTML）。',
    method: 'GET', path: '/api/admin/agent/runs',
    properties: { status: str('状态筛选，可空'), platform_account_id: int('只看某个账号'), page: int('页码，从 1 开始') }, readOnly: true
  }),
  tool({
    name: 'dzdp_get_agent_run', description: '查看一次 Agent 运行的详情：抓页任务、判断任务、失败原因和最终检查结论。失败时 error 是稳定错误码，error_detail 说明登记 UID、页面 UID、最终地址、标题和文字开头，不含原始 HTML。',
    method: 'GET', path: '/api/admin/agent/runs/{id}', params: ['id'], properties: { id: int('运行 ID') }, required: ['id'], readOnly: true
  }),
  tool({
    name: 'dzdp_retry_agent_run', description: '重试一次受阻、失败、已取消或因额度暂停的运行。被验证码拦住的从原步骤继续，其余从主页重新抓取。',
    method: 'POST', path: '/api/admin/agent/runs/{id}/retry', params: ['id'], properties: { id: int('运行 ID') }, required: ['id']
  }),
  tool({
    name: 'dzdp_cancel_agent_run', description: '取消一次进行中、受阻或额度暂停的运行。',
    method: 'POST', path: '/api/admin/agent/runs/{id}/cancel', params: ['id'], properties: { id: int('运行 ID') }, required: ['id'], idempotent: true
  }),
  tool({
    name: 'dzdp_get_agent_usage', description: 'Agent 用量：今日和本月的检查数、抓页数、判断任务数，对应上限，近 30 天每日数据，采集插件在线情况，Codex 最近一次领取时间，以及排队数量。',
    method: 'GET', path: '/api/admin/agent/usage', readOnly: true
  }),
  tool({
    name: 'dzdp_update_agent_limits', description: '修改 Agent 用量上限（仅超级管理员），只传要改的字段。auto_mode 为 manual（只手动发起）或 auto（达人登记、新增账号或改 UID 后自动检查）；daily_runs 0–1000、daily_pages 0–5000、hourly_pages 0–500、daily_llm_jobs 0–1000。不合法返回 invalid_agent_limits。',
    method: 'PUT', path: '/api/admin/agent/limits', idempotent: true,
    properties: { auto_mode: str('manual 或 auto'), daily_runs: int('每天最多检查账号数'), daily_pages: int('每天最多抓取页面数'), hourly_pages: int('每小时最多抓取页面数'), daily_llm_jobs: int('每天最多判断任务数') }
  }),
  tool({
    name: 'dzdp_claim_llm_job', description: '领取一个待判断的任务（仅超级管理员）。返回 input（评价摘要和行业候选）、rules（判断规则）和 output_schema。按 rules 逐条判断后，用 dzdp_submit_llm_job 提交；30 分钟内未提交会退回队列。job 为 null 表示队列为空或已达每日上限（看 reason）。',
    method: 'POST', path: '/api/admin/agent/llm-jobs/claim', properties: { executor: str('执行者名称，默认 codex') }
  }),
  tool({
    name: 'dzdp_submit_llm_job', description: '提交判断结果（仅超级管理员）。result 必须符合领取时返回的 output_schema：每条评价一项，review_id 原样返回。校验不通过返回 invalid_llm_result 和 detail，修正后可以重新提交。成功后项目自动评分并写回账号检查结论。',
    method: 'POST', path: '/api/admin/agent/llm-jobs/{id}/submit',
    params: ['id'], properties: { id: int('判断任务 ID'), result: { type: 'object', description: '符合 output_schema 的判断结果，形如 {"items":[...]}' } }, required: ['id', 'result']
  }),
  tool({ name: 'dzdp_list_brief_templates', description: '执行步骤模板。返回全部通用模板和自己的私有模板，每条有 body 正文，以及文字变量和图片变量。建任务时传 brief_template 名称即可把正文抄到任务上。', method: 'GET', path: '/api/admin/brief-templates',
    properties: { status: str('active 或 disabled，不传则全部'), task_type: str('online 或 offline，只看不限类型和该类型的模板') }, readOnly: true }),
  tool({
    name: 'dzdp_create_brief_template', description: '新建执行步骤模板。普通运营只能建 private；超级管理员不传 scope 时为 global。body 是一整篇正文，变量同 brief_body。改模板不会自动改已经抄出去的任务。', method: 'POST', path: '/api/admin/brief-templates',
    properties: {
      name: str('模板名称，最长 60 字'), task_type: str('online、offline，或空表示不限'), scope: str('global 或 private'),
      body: str('模板正文，最长 20000 字'),
      steps: objArr('旧的分步格式。没传 body 时编成正文')
    }, required: ['name']
  }),
  tool({
    name: 'dzdp_update_brief_template', description: '修改执行步骤模板，只改传入的字段。body 有变化时 version 加 1，已经抄到任务上的正文不会自动变，用 dzdp_sync_task_brief 覆盖。通用模板只有超级管理员能改。', method: 'PUT', path: '/api/admin/brief-templates/{id}',
    params: ['id'], properties: {
      id: int('模板 ID'), name: str('模板名称'), task_type: str('online、offline，空字符串表示不限'), scope: str('global 或 private'),
      body: str('整篇正文'), steps: objArr('旧的分步格式，没传 body 时编成正文'), status: str('active 或 disabled')
    }, required: ['id'], idempotent: true
  }),
  tool({
    name: 'dzdp_preview_brief', description: '预览执行步骤：按顺序替换文字变量，图片变量换成门店或套餐里的图。没有图的变量出现在 warnings，预览里不占位。不保存。', method: 'POST', path: '/api/admin/brief-preview',
    properties: {
      body: str('执行步骤正文'),
      shop_id: int('门店 ID，用来替换店名和引用截图'), package_id: int('套餐 ID'), visit_address: str('到店地址'), visit_time: str('到店时间')
    }, readOnly: true
  }),
  tool({
    name: 'dzdp_sync_task_brief', description: '用模板正文覆盖这一单的执行步骤，并记下当前模板版本。任务没有关联模板时返回 brief_template_required。', method: 'POST', path: '/api/admin/tasks/{task_code}/brief/sync',
    params: ['task_code'], properties: { task_code: str('6 位任务码') }, required: ['task_code']
  }),
  tool({
    name: 'dzdp_list_agent_conversations', description: '列出当前管理员自己的 Agent 对话，最近 50 条。q 按标题搜索。看不到其他管理员的对话。',
    method: 'GET', path: '/api/admin/agent/conversations', properties: { q: str('标题关键词，可空') }, readOnly: true
  }),
  tool({
    name: 'dzdp_get_agent_conversation', description: '读取当前管理员的一条 Agent 对话和其中的消息。不存在或不属于自己返回 conversation_not_found。',
    method: 'GET', path: '/api/admin/agent/conversations/{id}',
    params: ['id'], properties: { id: str('对话 ID') }, required: ['id'], readOnly: true
  }),
  tool({
    name: 'dzdp_update_agent_conversation', description: '重命名当前管理员的一条 Agent 对话。标题最长 40 字。不存在返回 conversation_not_found。',
    method: 'PUT', path: '/api/admin/agent/conversations/{id}', idempotent: true,
    params: ['id'], properties: { id: str('对话 ID'), title: str('新标题') }, required: ['id', 'title']
  }),
  tool({
    name: 'dzdp_delete_agent_conversation', description: '删除当前管理员的一条 Agent 对话及其消息。不存在返回 conversation_not_found。',
    method: 'DELETE', path: '/api/admin/agent/conversations/{id}', destructive: true, idempotent: true,
    params: ['id'], properties: { id: str('对话 ID') }, required: ['id']
  }),
  tool({
    name: 'dzdp_get_agent_model', description: '查看后台对话框和评价判断用的模型接口是否已配置。不返回密钥。普通管理员只能看到 configured。',
    method: 'GET', path: '/api/admin/agent/model', readOnly: true
  }),
  tool({
    name: 'dzdp_update_agent_model', description: '保存模型接口（仅超级管理员）。base_url 必须是 https，并兼容 OpenAI 的 /v1/chat/completions。api_key 留空表示不改已保存的密钥；clear_key 为 true 时清除密钥。不合法返回 invalid_model_config。',
    method: 'PUT', path: '/api/admin/agent/model', idempotent: true,
    properties: { base_url: str('接口根地址，例如 https://api.openai.com/v1'), model: str('模型名'), api_key: str('密钥，留空不修改'), clear_key: bool('清除已保存的密钥') }
  }),
  tool({ name: 'dzdp_list_groups', description: '微信群列表。普通运营只看自己的群。', method: 'GET', path: '/api/admin/groups', readOnly: true }),
  tool({
    name: 'dzdp_create_group', description: '添加微信群，归属当前管理员。', method: 'POST', path: '/api/admin/groups',
    properties: { name: str('群名称'), owner_wechat_id: str('群主微信号，可空') }, required: ['name']
  }),
  tool({
    name: 'dzdp_list_shops', description: '门店库。普通运营只看自己的门店。每项带老板 merchant_id / merchant_name、老板的互斥和冷却期设置，以及被合并到哪条门店 merged_into_id。', method: 'GET', path: '/api/admin/shops',
    properties: { status: str('active 或 disabled，不传则全部'), merchant_id: int('只看某个老板的门店') }, readOnly: true
  }),
  tool({
    name: 'dzdp_create_shop', description: '新建门店，归属当前管理员。门店不能删除，只能停用。行业可手填，与已有标签同名时复用，新名称会保存为低频标签。', method: 'POST', path: '/api/admin/shops',
    properties: { name: str('门店名称，最长 100 字'), industry: str('行业名称，可手填，最长 30 字。与已有标签同名时复用，新名称会保存为低频标签。空字符串表示不填'), industry_id: str('行业 ID，来自 dzdp_get_industries。不传 industry 时使用'), dianping_shop_id: str('点评门店 ID，可空。同一运营下已有相同 ID 的启用门店时返回 409 shop_exists 和已有的 shop_id，直接用那条门店即可'), address: str('地址，可空，最长 200 字'), merchant: str('老板名称，可空。同名老板复用，没有就新建'), merchant_id: int('老板 ID。不传 merchant 时使用') }, required: ['name']
  }),
  tool({
    name: 'dzdp_update_shop', description: '修改门店。停用时 status 传 disabled。只能改自己的门店，超级管理员可改全部。传 industry 时按名称保存，新名称会成为低频标签。', method: 'PUT', path: '/api/admin/shops/{id}',
    params: ['id'], properties: {
      id: int('门店 ID'), name: str('门店名称'), industry: str('行业名称，可手填。与 industry_id 同时传时以本字段为准'), industry_id: str('行业 ID。不传 industry 时使用；也不传则会清空行业'), dianping_shop_id: str('点评门店 ID'), address: str('地址'), status: str('active 或 disabled'),
      merchant: str('老板名称。同名老板复用，没有就新建；空字符串表示解除老板。不传则不改'), merchant_id: nullableInt('老板 ID，null 表示解除。不传 merchant 时使用')
    }, required: ['id', 'name'], idempotent: true
  }),
  tool({ name: 'dzdp_get_shop', description: '门店详情：门店、老板设置、套餐（含套餐截图）、门店截图，以及挂在这家店上的任务（普通运营只看到自己的任务）。', method: 'GET', path: '/api/admin/shops/{id}',
    params: ['id'], properties: { id: int('门店 ID') }, required: ['id'], readOnly: true }),
  tool({ name: 'dzdp_find_duplicate_shops', description: '列出疑似重复的门店：同一运营下点评门店 ID 相同或店名相同的启用门店。每组带建议保留的 suggested_target_id（任务最多的那条），可直接交给 dzdp_merge_shops。', method: 'GET', path: '/api/admin/shops/duplicates', readOnly: true }),
  tool({
    name: 'dzdp_merge_shops', description: '把重复门店合并到一条门店。被合并门店的任务改挂到目标门店，被合并门店停用并记录合并去向；目标门店空着的点评门店 ID、行业、地址、老板用被合并门店的补上。不能撤销，执行前向用户确认。普通运营只能合并自己的门店。', method: 'POST', path: '/api/admin/shops/merge',
    properties: { target_id: int('保留的门店 ID，须启用中'), source_ids: { type: 'array', items: { type: 'integer' }, description: '要并入的门店 ID，1 到 20 个' },
      mode: str('move（默认）只改挂任务；as_packages 把每家被合并门店变成目标门店下的同名套餐，原来没选套餐的任务选上它。被合并门店的套餐和截图两种模式都会搬过去') }, required: ['target_id', 'source_ids'], destructive: true
  }),
  tool({ name: 'dzdp_list_packages', description: '某家门店的套餐，含价格（元）、是否买券、团购 ID、任务数和套餐截图。', method: 'GET', path: '/api/admin/shops/{shop_id}/packages',
    params: ['shop_id'], properties: { shop_id: int('门店 ID'), status: str('active 或 disabled，不传则全部') }, required: ['shop_id'], readOnly: true }),
  tool({
    name: 'dzdp_create_package', description: '在门店下新建套餐。同一门店已有同名启用套餐时返回 409 package_exists 和 package_id。建任务时也可以直接传 package 名称，不用先建。', method: 'POST', path: '/api/admin/shops/{shop_id}/packages',
    params: ['shop_id'], properties: {
      shop_id: int('门店 ID，须启用中且未合并'), name: str('套餐名称，最长 100 字'), price: str('价格，单位元，最多两位小数，可空'),
      voucher_required: bool('是否需要买券。选这个套餐的任务默认跟它'), dianping_deal_id: str('点评团购 ID，可空'), note: str('备注，最长 500 字')
    }, required: ['shop_id', 'name']
  }),
  tool({
    name: 'dzdp_update_package', description: '修改套餐，只改传入的字段。套餐不能删除，停用时 status 传 disabled，已关联的任务不受影响。', method: 'PUT', path: '/api/admin/packages/{id}',
    params: ['id'], properties: {
      id: int('套餐 ID'), name: str('套餐名称'), price: str('价格，单位元；空字符串表示清空'), voucher_required: bool('是否需要买券'),
      dianping_deal_id: str('点评团购 ID'), note: str('备注'), status: str('active 或 disabled')
    }, required: ['id'], idempotent: true
  }),
  tool({ name: 'dzdp_list_assets', description: '列出门店或套餐的截图。每项带 url（/media/ 开头，可直接打开）、slot 类型和排序。', method: 'GET', path: '/api/admin/assets',
    properties: { owner_type: str('shop 或 package'), owner_id: int('门店或套餐 ID'), status: str('传 all 时包含已移除的截图') }, required: ['owner_type', 'owner_id'], readOnly: true }),
  tool({
    name: 'dzdp_upload_asset', description: '上传门店或套餐截图（JPG、PNG、WebP，最大 5MB）。同一对象下重复的图片直接返回已有截图和 existing=true。未配置图片存储时返回 503 media_not_configured。图片较大时优先让管理员在门店详情页拖入或粘贴。', method: 'POST', path: '/api/admin/assets',
    properties: {
      owner_type: str('shop 或 package'), owner_id: int('门店或套餐 ID'),
      slot: str('截图类型：shop_homepage 门店主页、shop_location 门头/位置（门店用，默认 shop_homepage）；package_detail 套餐截图（套餐用，默认）'),
      label: str('说明文字，可空'), data_base64: str('图片内容的 base64，不带 data: 前缀')
    }, required: ['owner_type', 'owner_id', 'data_base64']
  }),
  tool({
    name: 'dzdp_update_asset', description: '修改截图的说明、类型、排序，或用 status=disabled 移除。移除后 /media 地址不再可访问。', method: 'PUT', path: '/api/admin/assets/{id}',
    params: ['id'], properties: { id: int('截图 ID'), label: str('说明文字'), slot: str('截图类型'), sort: int('排序，越小越靠前'), status: str('active 或 disabled') }, required: ['id'], idempotent: true
  }),
  tool({ name: 'dzdp_list_merchants', description: '老板列表。普通运营只看自己的老板。每项带互斥 exclusive_shops、冷却期 cooldown_days、门店数和任务数。', method: 'GET', path: '/api/admin/merchants',
    properties: { status: str('active 或 disabled，不传则全部') }, readOnly: true }),
  tool({ name: 'dzdp_get_merchant', description: '老板详情和旗下门店。', method: 'GET', path: '/api/admin/merchants/{id}', params: ['id'], properties: { id: int('老板 ID') }, required: ['id'], readOnly: true }),
  tool({
    name: 'dzdp_create_merchant', description: '新建老板，归属当前管理员，可同时把门店挂上去。同名启用老板已存在时返回 409 merchant_exists 和 merchant_id。也可以直接在建门店时传 merchant 名称，不用先建老板。', method: 'POST', path: '/api/admin/merchants',
    properties: {
      name: str('老板名称，最长 100 字'), contact: str('联系方式，仅后台可见'), note: str('备注'),
      exclusive_shops: bool('旗下门店是否互斥：评过其中一家，再报同老板其他门店时标红冲突'),
      cooldown_days: nullableInt('冷却期天数 1 到 3650：隔多少天可以再评同一家店。不传或 null 表示永不重复'),
      shop_ids: { type: 'array', items: { type: 'integer' }, description: '同时挂到这个老板的门店 ID，须与老板同一归属运营' }
    }, required: ['name']
  }),
  tool({
    name: 'dzdp_update_merchant', description: '修改老板。只改传入的字段。停用时 status 传 disabled。', method: 'PUT', path: '/api/admin/merchants/{id}',
    params: ['id'], properties: {
      id: int('老板 ID'), name: str('老板名称'), contact: str('联系方式'), note: str('备注'), exclusive_shops: bool('旗下门店是否互斥'),
      cooldown_days: nullableInt('冷却期天数 1 到 3650，null 表示永不重复'), status: str('active 或 disabled')
    }, required: ['id'], idempotent: true
  }),
  tool({
    name: 'dzdp_attach_shops_to_merchant', description: '把门店批量挂到老板，或用 detach=true 解除。门店须与老板同一归属运营，否则返回 invalid_shops 和不合格的 shop_ids。', method: 'POST', path: '/api/admin/merchants/{id}/shops',
    params: ['id'], properties: { id: int('老板 ID'), shop_ids: { type: 'array', items: { type: 'integer' }, description: '门店 ID，1 到 200 个' }, detach: bool('true 表示解除关联') }, required: ['id', 'shop_ids'], idempotent: true
  }),
  tool({ name: 'dzdp_get_industries', description: '读取行业标签。每项有 frequency：daily 高频（餐饮、休闲娱乐、酒店，30天内再评一家不标红），rare 低频（律所、装修等，短期内不会再找第二家）。children 仅兼容旧数据，新标签为空。', method: 'GET', path: '/api/admin/industries', readOnly: true }),
  tool({
    name: 'dzdp_update_industries', description: '保存全部行业标签，仅超级管理员。已有行业不能删，只能停用；新增项 id 传空字符串。frequency 传 daily 或 rare，不传时餐饮/休闲娱乐/酒店按高频，其余按低频。', method: 'PUT', path: '/api/admin/industries',
    properties: { majors: objArr('完整行业列表。每项含 id、label、enabled、frequency（daily 或 rare）、children（新标签传空数组）') }, required: ['majors'], idempotent: true
  }),
  tool({ name: 'dzdp_list_operators', description: '运营账号列表，仅超级管理员。', method: 'GET', path: '/api/admin/operators', readOnly: true }),
  tool({ name: 'dzdp_list_assistants', description: '我的协助。一位运营只协助一个人。', method: 'GET', path: '/api/admin/assistants', readOnly: true }),
  tool({ name: 'dzdp_add_assistant', description: '把一位启用中的管理员设为我的协助，可以是普通运营或另一位超管。对方已经在协助别人时返回 assistant_taken。', method: 'POST', path: '/api/admin/assistants',
    properties: { assistant_id: int('协助的管理员 ID，必须是启用中的普通运营或另一位超管') }, required: ['assistant_id'] }),
  tool({ name: 'dzdp_remove_assistant', description: '取消协助。交给她的任务和便签回到原主今天。路径里的 id 是管理员 ID。', method: 'DELETE', path: '/api/admin/assistants/{assistant_admin_id}',
    params: ['assistant_admin_id'], properties: { assistant_admin_id: int('协助的管理员 ID') }, required: ['assistant_admin_id'], destructive: true, idempotent: true }),
  tool({ name: 'dzdp_assign_shop', description: '把这家店里归属自己的全部任务交给同一位协助，或 assignee_admin_id 传 null 全部收回。只改自己名下的任务，不另存店的负责人。之后新建的任务不自动跟上。挂在这家店或这些任务上、还没勾完的便签一起过去。', method: 'POST', path: '/api/admin/shops/{id}/assign',
    params: ['id'], properties: { id: int('门店 ID'), assignee_admin_id: nullableInt('执行人。null 表示全部收回。必须是自己的协助') }, required: ['id', 'assignee_admin_id'] }),
  tool({
    name: 'dzdp_create_operator', description: '创建运营或超级管理员账号，仅超级管理员。', method: 'POST', path: '/api/admin/operators',
    properties: { username: str('登录账号，2 到 40 个非空白字符'), display_name: str('显示名称，可空'), password: str('初始密码，至少 8 位'), role: str('operator 或 super_admin，默认 operator') }, required: ['username', 'password']
  }),
  tool({
    name: 'dzdp_update_operator', description: '修改运营账号的名称、角色、状态或重置密码，仅超级管理员。不能停用或降级自己。停用或重置密码会让对方退出登录。', method: 'PUT', path: '/api/admin/operators/{id}',
    params: ['id'], properties: { id: int('管理员 ID'), display_name: str('显示名称，空字符串清除'), role: str('operator 或 super_admin'), status: str('active 或 disabled'), password: str('新密码，至少 8 位；不传则不改') }, required: ['id'], idempotent: true
  }),
  tool({ name: 'dzdp_get_reminders', description: '查看当前管理员的飞书机器人和日历订阅。不返回签名密钥，只返回是否已设置。', method: 'GET', path: '/api/admin/reminders', readOnly: true }),
  tool({
    name: 'dzdp_set_feishu', description: '保存或清除当前管理员的飞书群机器人。webhook 为空则清除。secret 不传保持不变。', method: 'PUT', path: '/api/admin/reminders/feishu',
    properties: { webhook: str('飞书自定义机器人地址，空字符串清除'), secret: str('签名校验密钥，空字符串清除') }, idempotent: true
  }),
  tool({ name: 'dzdp_test_feishu', description: '向已保存的飞书机器人发一条测试消息。', method: 'POST', path: '/api/admin/reminders/feishu/test', openWorld: true }),
  tool({ name: 'dzdp_reset_ical', description: '生成或重置日历订阅地址。旧地址立即失效。', method: 'POST', path: '/api/admin/reminders/ical/reset' }),
  tool({ name: 'dzdp_disable_ical', description: '停用日历订阅，地址立即失效。', method: 'DELETE', path: '/api/admin/reminders/ical', destructive: true, idempotent: true }),
  tool({ name: 'dzdp_get_settings', description: '查看当前管理员的微信群二维码、上传日期和距 7 天有效期还剩几天。days_left 为负表示已过期，系统不会自动移除。', method: 'GET', path: '/api/admin/settings', readOnly: true }),
  tool({
    name: 'dzdp_set_group_qr', description: '设置或移除微信群二维码。image 为 data:image/png、jpeg 或 webp 的 base64，空字符串表示移除。图片很大，优先让管理员在后台页面上传。', method: 'PUT', path: '/api/admin/settings/group-qr',
    properties: { image: str('图片 data URL，或空字符串移除') }, required: ['image'], idempotent: true
  }),
  tool({ name: 'dzdp_list_knowledge', description: '知识库清单。返回当前管理员能看的文章、执行说明和发评文案，每条有标题、类型、范围和索引状态。kind 可筛选 article、brief_template、task_brief、task_copies。', method: 'GET', path: '/api/admin/knowledge',
    properties: { kind: str('可选：article、brief_template、task_brief、task_copies') }, readOnly: true }),
  tool({ name: 'dzdp_get_knowledge', description: '读取一篇知识库文档的正文。只能读自己能看的。', method: 'GET', path: '/api/admin/knowledge/{id}',
    params: ['id'], properties: { id: int('文档 ID') }, required: ['id'], readOnly: true }),
  tool({ name: 'dzdp_upsert_knowledge', description: '按标题创建或覆盖一篇手写文章。同一归属下标题不重复。普通运营只能写 private；超级管理员可以把 scope 设为 global。正文里的手机号和微信号会被抹掉。', method: 'POST', path: '/api/admin/knowledge',
    properties: { title: str('标题，1 到 80 字'), body: str('正文，最长 20000 字'), scope: str('private 或 global，默认普通运营为 private、超级管理员为 global') }, required: ['title', 'body'] }),
  tool({ name: 'dzdp_update_knowledge', description: '修改一篇手写文章，只改传入的字段。同步来的执行说明和发评文案不能在这里改。', method: 'PUT', path: '/api/admin/knowledge/{id}',
    params: ['id'], properties: { id: int('文档 ID'), title: str('标题'), body: str('正文'), scope: str('private 或 global') }, required: ['id'], idempotent: true }),
  tool({ name: 'dzdp_disable_knowledge', description: '停用一篇手写文章。同步来的执行说明和发评文案会跟着来源走，不能在这里停用。', method: 'POST', path: '/api/admin/knowledge/{id}/disable',
    params: ['id'], properties: { id: int('文档 ID') }, required: ['id'], destructive: true, idempotent: true }),
  tool({ name: 'dzdp_search_knowledge', description: '检索知识库，返回最多 8 条，带篇名、摘录、任务码或模板 ID。做法、规则和文案写法先查这里。本月次数用完返回 knowledge_quota_exceeded。', method: 'POST', path: '/api/admin/knowledge/search',
    properties: { query: str('要查的做法、规则或文案，1 到 200 字'), kind: str('可选：article、brief_template、task_brief、task_copies') }, required: ['query'], readOnly: true }),
  tool({ name: 'dzdp_get_knowledge_usage', description: '知识库本月已用检索次数和上限。semantic 为 false 表示当前走标题正文包含匹配，不计入次数。', method: 'GET', path: '/api/admin/knowledge/usage', readOnly: true }),
  tool({ name: 'dzdp_update_knowledge_limits', description: '修改知识库每月检索上限，仅超级管理员。monthly_queries 为 0 到 5000，0 表示关闭语义检索。超过 1000 次会开始按 Cloudflare 语义检索计费。', method: 'PUT', path: '/api/admin/knowledge/limits',
    properties: { monthly_queries: int('每月最多检索次数，0 到 5000') }, required: ['monthly_queries'], idempotent: true }),
  tool({ name: 'dzdp_reindex_knowledge', description: '把已有执行说明模板、任务步骤和未用发评文案重新写入知识库，仅超级管理员。', method: 'POST', path: '/api/admin/knowledge/reindex' })
];

const INSTRUCTIONS = '这是群任务报名台的后台。令牌代表创建它的管理员，普通运营只能操作自己的任务、报名、执行单、门店、老板和群。任务可以交给自己的协助：执行人做这张任务的今天、报名、排人和结算，不能改任务正文、归属、报价、门店和老板。按店交接用 dzdp_assign_shop。能传名称的地方（行业、老板、套餐、执行说明模板）直接传名称，不存在的行业、老板、套餐会自动新建。任务对外使用 6 位 task_code。执行步骤是一篇正文，用 dzdp_list_brief_templates 选模板，建任务时传 brief_template 或 brief_body。批准报名用 dzdp_create_execution_orders，拒绝用 dzdp_decide_registrations。从微信记下谁想做、还没定账号时用 dzdp_create_intent，不要先建成报名。安排任务时，线上单没说日期就用默认（今天前置，明天发评）；线下单必须传 visit_date。删除达人或账号前必须向用户确认，并传入 confirm。账号检查用 dzdp_check_account 发起。评价判断在后台已配置模型接口时会自动完成；没有配置时用 dzdp_claim_llm_job 领取、dzdp_submit_llm_job 提交。模型接口用 dzdp_get_agent_model / dzdp_update_agent_model，不要在回复里复述密钥。Agent 对话只属于当前管理员，用 dzdp_list_agent_conversations 查看，看不到别人的对话。接口返回的 error 是稳定错误码。做法和文案写法用 dzdp_search_knowledge 查知识库，回答要带篇名。';

function rpc(id, result, status = 200) {
  return json({ jsonrpc: '2.0', id, result }, status);
}
function rpcError(id, code, message, status = 200, data) {
  return json({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } }, status);
}
function protocolOf(params) {
  const value = params?._meta?.[PROTOCOL_META];
  return typeof value === 'string' ? value : '';
}
function withServerInfo(result, modern) {
  if (!modern) return result;
  return { resultType: 'complete', ...result, _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO, ...(result._meta || {}) } };
}

function toolResult(payload, isError) {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload, isError };
}

export async function callAdminTool(toolDef, args, request, env, dispatch) {
  const input = args && typeof args === 'object' && !Array.isArray(args) ? { ...args } : {};
  let path = toolDef.path;
  const missing = [];
  for (const name of toolDef.params) {
    const value = input[name];
    if (value === undefined || value === null || value === '') missing.push(name);
    else path = path.replaceAll(`{${name}}`, encodeURIComponent(String(value)));
    delete input[name];
  }
  if (missing.length) return toolResult({ error: 'missing_argument', fields: missing }, true);
  const url = new URL(path, request.url);
  const headers = { 'content-type': 'application/json' };
  const authorization = request.headers.get('authorization');
  const cookie = request.headers.get('cookie');
  if (authorization) headers.authorization = authorization;
  if (cookie) headers.cookie = cookie;
  const init = { method: toolDef.method, headers };
  if (toolDef.method === 'GET') {
    for (const [key, value] of Object.entries(input)) {
      if (value === undefined || value === null || value === '') continue;
      url.searchParams.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    }
  } else init.body = JSON.stringify(input);
  const response = await dispatch(new Request(url, init), env);
  const payload = await response.json().catch(() => ({ error: 'invalid_response' }));
  return toolResult(payload, !response.ok);
}

export async function handleMcp(request, env, dispatch) {
  if (request.method !== 'POST') return new Response(JSON.stringify({ error: 'method_not_allowed' }), { status: 405, headers: { 'content-type': 'application/json; charset=utf-8', allow: 'POST' } });
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return json({ error: 'origin_not_allowed' }, 403);
  let message;
  try { message = await request.json(); } catch { return rpcError(null, -32700, '请求不是合法的 JSON', 400); }
  if (!message || typeof message !== 'object' || Array.isArray(message)) return rpcError(null, -32600, '只接受单条 JSON-RPC 请求', 400);
  const bearer = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const admin = await adminFromApiToken(env, bearer);
  if (!admin) return rpcError(message.id, -32001, '需要有效的接口令牌。请在请求头携带 Authorization: Bearer dzdp_...', 401);
  const { id, method, params } = message;
  const askedProtocol = protocolOf(params);
  if (askedProtocol && !SUPPORTED_PROTOCOLS.has(askedProtocol)) {
    return rpcError(id, -32602, `不支持的协议版本：${askedProtocol}`, 400, { requested: askedProtocol, supported: [...SUPPORTED_PROTOCOLS] });
  }
  const modern = askedProtocol === MODERN_PROTOCOL;
  if (id === undefined) return new Response(null, { status: 202 });
  if (method === 'initialize') {
    const asked = params?.protocolVersion;
    return rpc(id, {
      protocolVersion: HANDSHAKE_PROTOCOLS.has(asked) ? asked : PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false } },
      serverInfo: SERVER_INFO,
      instructions: INSTRUCTIONS
    });
  }
  if (method === 'server/discover') {
    return rpc(id, withServerInfo({
      supportedVersions: [...SUPPORTED_PROTOCOLS],
      capabilities: { tools: { listChanged: false } },
      instructions: INSTRUCTIONS,
      ttlMs: 3600000,
      cacheScope: 'private'
    }, true));
  }
  if (method === 'ping') return rpc(id, withServerInfo({}, modern));
  const tools = ADMIN_TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations }));
  if (method === 'tools/list') return rpc(id, withServerInfo({ tools }, modern));
  if (method === 'tools/call') {
    const name = params?.name;
    const toolDef = ADMIN_TOOLS.find(item => item.name === name);
    if (!toolDef) return rpcError(id, -32602, `没有这个工具：${name || ''}`);
    let args = params?.arguments;
    if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
    return rpc(id, withServerInfo(await callAdminTool(toolDef, args, request, env, dispatch), modern));
  }
  return rpcError(id, -32601, `不支持的方法：${method || ''}`);
}
