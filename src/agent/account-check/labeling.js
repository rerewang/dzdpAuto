// 交给 Codex 的判断任务（llm_jobs.kind = 'label_reviews'）：生成输入、规则和输出格式，并严格校验提交结果。
// 规则放在这里统一维护，换一台电脑或换一个人用 Codex，拿到的都是同一套规则。

export const LABEL_KIND = 'label_reviews';
export const PROMPT_VERSION = 'label_reviews.v1';
export const FREQUENCY_CLASSES = ['high_frequency_daily', 'low_frequency_decision', 'unknown'];
const MAX_TEXT = 300;

export const LABEL_RULES = [
  '逐条判断 items 里的大众点评评价，只依据门店名、地址和正文，不要上网搜索。',
  'industry：从 industries 中选一个最贴切的大类名称；都不合适时填「其他」，完全无法判断填「unknown」。',
  'frequency_class：餐饮、饮品、休闲娱乐、日常生活服务等高频日常消费填 high_frequency_daily；美妆医美、维修、家政、回收、装修、法律、教育、婚庆等中低频高决策消费填 low_frequency_decision；无法判断填 unknown。',
  'city：门店所在城市（如「上海」），能从门店名或地址看出才填，否则填「unknown」。',
  'template_or_ai_suspect：正文明显是套话模板、像 AI 生成（例如空泛堆砌形容词、结构千篇一律、与门店品类无关的通用夸赞）时为 true，否则为 false。只是写得好、写得长不算。',
  'reason：一句话说明判断依据，不超过 40 字；不要复述正文。',
  '每条评价都必须返回一项，review_id 原样返回，不得增删。'
].join('\n');

export const LABEL_OUTPUT_SCHEMA = {
  type: 'object',
  required: ['items'],
  additionalProperties: false,
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['review_id', 'industry', 'frequency_class', 'city', 'template_or_ai_suspect'],
        additionalProperties: false,
        properties: {
          review_id: { type: 'string' },
          industry: { type: 'string' },
          frequency_class: { type: 'string', enum: FREQUENCY_CLASSES },
          city: { type: 'string' },
          template_or_ai_suspect: { type: 'boolean' },
          reason: { type: 'string' }
        }
      }
    }
  }
};

export function industryChoices(config) {
  return [...new Set((config?.majors || []).filter(m => m.enabled !== false).map(m => m.label).filter(Boolean)), '其他'];
}

export function buildLabelInput(items, industries) {
  return {
    prompt_version: PROMPT_VERSION,
    industries,
    items: items.map(r => ({
      review_id: r.review_id,
      store_name: r.store_name || '',
      address: r.address || '',
      published_at: r.published_at,
      text: String(r.text || '').slice(0, MAX_TEXT)
    }))
  };
}

// 返回 { labels: [...] } 或 { error, detail }
export function validateLabelResult(input, result) {
  const items = Array.isArray(result?.items) ? result.items : null;
  if (!items) return { error: 'invalid_llm_result', detail: 'items 必须是数组' };
  const expected = new Set(input.items.map(r => r.review_id));
  const allowedIndustries = new Set([...input.industries, '其他', 'unknown']);
  const seen = new Set();
  const labels = [];
  for (const [index, raw] of items.entries()) {
    const id = String(raw?.review_id ?? '');
    if (!expected.has(id)) return { error: 'invalid_llm_result', detail: `第 ${index + 1} 项 review_id 不在任务里：${id}` };
    if (seen.has(id)) return { error: 'invalid_llm_result', detail: `review_id 重复：${id}` };
    seen.add(id);
    const industry = String(raw.industry ?? '').trim();
    if (!allowedIndustries.has(industry)) return { error: 'invalid_llm_result', detail: `review_id ${id} 的 industry 不在可选范围：${industry}` };
    if (!FREQUENCY_CLASSES.includes(raw.frequency_class)) return { error: 'invalid_llm_result', detail: `review_id ${id} 的 frequency_class 不正确` };
    if (typeof raw.template_or_ai_suspect !== 'boolean') return { error: 'invalid_llm_result', detail: `review_id ${id} 的 template_or_ai_suspect 必须是布尔值` };
    const city = String(raw.city ?? '').trim().slice(0, 20) || 'unknown';
    labels.push({ review_id: id, industry, frequency_class: raw.frequency_class, city, template_or_ai_suspect: raw.template_or_ai_suspect, reason: String(raw.reason ?? '').slice(0, 80) });
  }
  const missing = [...expected].filter(id => !seen.has(id));
  if (missing.length) return { error: 'invalid_llm_result', detail: `缺少 ${missing.length} 条评价的判断：${missing.slice(0, 5).join(', ')}` };
  return { labels };
}

export const labelsToMap = labels => new Map((labels || []).map(l => [l.review_id, l]));
