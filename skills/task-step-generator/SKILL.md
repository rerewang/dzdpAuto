---
name: task-step-generator
description: Write a dzdpAuto task's execution note as one body with {{variables}}, then save it through the admin MCP.
---

# Task Step Generator

Use this skill when the user wants a task's operational procedure written as the note a talent follows, and saved to dzdpAuto.

1. Write one plain-text body. Keep the user's wording. Use variables instead of hard-coded store facts: `{{门店名}}` `{{门店地址}}` `{{套餐名}}` `{{套餐价}}` `{{到店地址}}` `{{到店时间}}`. Put image variables on their own line where the picture belongs: `{{门店主页}}` `{{门头}}` `{{套餐图}}`. Do not invent store names, prices, dates, or image URLs.
2. This note is not the review copy. Leave 发评文案 alone.
3. Read the existing task first with `dzdp_list_tasks` when updating. Save with `dzdp_create_task` or `dzdp_update_task`, passing `brief_body`. Keep existing fields when updating unless asked to change them. To copy a template onto the task, pass `brief_template` and omit `brief_body`, or call `dzdp_sync_task_brief` when the task already uses that template.
4. After saving, report the task code and the body. If MCP is unavailable or rejects the request, return the body without claiming it was saved.
