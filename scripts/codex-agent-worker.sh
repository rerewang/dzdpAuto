#!/usr/bin/env bash
# 让 Codex 定时处理 dzdpAuto 账号检查的判断任务（领取 → 判断 → 提交），不需要接模型 API。
# 前提：本机 Codex 已配置 dzdpAuto MCP（超级管理员的接口令牌），并安装了 dianping-account-safety 技能。
# 用法：直接运行，或用 scripts/com.dzdp.codex-agent.plist.example 每 30 分钟运行一次。
# 本脚本不保存任何令牌或密码。
set -euo pipefail

LOG_DIR="${DZDP_AGENT_LOG_DIR:-$HOME/Library/Logs/dzdp-agent}"
LOCK_DIR="${TMPDIR:-/tmp}/dzdp-codex-agent.lock"
mkdir -p "$LOG_DIR"

# 上一轮还没结束就跳过，避免重复领取
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  echo "$(date '+%F %T') 上一轮仍在运行，跳过" >> "$LOG_DIR/worker.log"
  exit 0
fi
trap 'rmdir "$LOCK_DIR"' EXIT

if ! command -v codex >/dev/null 2>&1; then
  echo "$(date '+%F %T') 找不到 codex 命令" >> "$LOG_DIR/worker.log"
  exit 1
fi

PROMPT='使用 dianping-account-safety 技能的「处理判断任务」流程：调用 dzdpAuto MCP 的 dzdp_claim_llm_job 领取判断任务，严格按任务里的 rules 和 output_schema 判断后用 dzdp_submit_llm_job 提交，直到没有任务、达到上限或本轮已处理 10 个。不要打开浏览器，不要修改账号审核状态。最后用一两句话汇报处理数量和结论。'

{
  echo "===== $(date '+%F %T') 开始"
  codex exec --skip-git-repo-check "$PROMPT"
  echo "===== $(date '+%F %T') 结束"
} >> "$LOG_DIR/worker.log" 2>&1
