// 评价判断的默认执行者是已配置的模型接口。失败时把任务退回队列，仍可由 Codex 领取。
import { LABEL_RULES, LABEL_OUTPUT_SCHEMA, validateLabelResult } from './account-check/labeling.js';
import { completeChat, getModelConfig, parseJsonObject } from './model.js';
import { ensureAgentTables, getLimits, usageToday } from './store.js';

export function scheduleLabelExecution(env, ctx) {
  const task = executeQueuedLabel(env).catch(() => {});
  if (ctx?.waitUntil) ctx.waitUntil(task);
  return task;
}

export async function executeQueuedLabel(env) {
  const config = await getModelConfig(env);
  if (!config.configured) return { skipped: 'model_not_configured' };
  await ensureAgentTables(env);
  const [limits, usage] = await Promise.all([getLimits(env), usageToday(env)]);
  if (usage.llm_jobs >= limits.daily_llm_jobs) return { skipped: 'daily_llm_jobs' };
  const job = await env.DB.prepare(`UPDATE llm_jobs SET status = 'claimed', executor = 'api', claimed_by = NULL, claimed_at = CURRENT_TIMESTAMP, attempts = attempts + 1
    WHERE id = (SELECT id FROM llm_jobs WHERE status = 'queued' AND attempts < 2 ORDER BY id LIMIT 1) AND status = 'queued'
    RETURNING id, run_id, kind, input_json`).first();
  if (!job) return { skipped: 'empty' };
  try {
    const input = JSON.parse(job.input_json);
    const message = await completeChat(config, { messages: [
      { role: 'system', content: '你是评价标注器。只输出一个 JSON 对象，不要 markdown，不要解释。' },
      { role: 'user', content: `${LABEL_RULES}\n\n输出格式：\n${JSON.stringify(LABEL_OUTPUT_SCHEMA)}\n\n输入：\n${JSON.stringify(input)}` }
    ] });
    const parsed = parseJsonObject(message.content);
    const checked = validateLabelResult(input, parsed);
    if (checked.error) throw new Error(checked.detail || checked.error);
    const { applyLabelResult } = await import('./runs.js');
    await applyLabelResult(env, job, checked.labels);
    return { done: job.id };
  } catch (error) {
    const detail = String(error.message || error).slice(0, 180);
    await env.DB.prepare("UPDATE llm_jobs SET status = 'queued', error = ?, claimed_at = NULL WHERE id = ? AND status = 'claimed'")
      .bind(detail, job.id).run();
    return { requeued: job.id, error: detail };
  }
}
