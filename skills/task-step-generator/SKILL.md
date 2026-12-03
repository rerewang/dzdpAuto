---
name: task-step-generator
description: Generate structured Chinese task procedures from a brief or reference images, then save them to an existing dzdpAuto task through the admin MCP.
---

# Task Step Generator

Use this skill when the user wants a task's operational procedure written in the style of a mobile task brief and saved to dzdpAuto.

1. Convert the brief into an ordered array of steps. Each item must have `title`, `body`, and optional `image_url`; keep body text plain, line-broken, and actionable. Do not invent store names, prices, dates, QR codes, or URLs.
2. Preserve supplied wording and images. Use the image URL the user provides or leave `image_url` empty; never fabricate an upload URL.
3. Read the existing task first with `dzdp_list_tasks` when updating. Save with `dzdp_create_task` or `dzdp_update_task`, passing `task_steps` as the structured array. Keep existing fields when updating unless asked to change them.
4. After saving, report the task code and a compact preview. If MCP is unavailable or rejects the request, return the generated JSON without claiming it was saved.

Recommended shape:

```json
[{"title":"一、浏览","body":"搜索指定关键词\n浏览5家以上，每家约30秒","image_url":""}]
```
