// 前端部署到 Cloudflare Pages 后，默认调用同域 Worker API。
// 本地 file:// 打开时保持 localStorage 演示模式。
export const API_BASE = window.location.protocol === 'file:' ? '' : (window.API_BASE || '');

export async function apiRequest(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `request_failed_${response.status}`);
  return data;
}
