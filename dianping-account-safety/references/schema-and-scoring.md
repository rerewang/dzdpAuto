# JSON 结构与评分

## API 返回协议 v1

所有结果必须严格符合以下固定结构。字段顺序可保持一致；字段不得改名、删除或改类型。

```json
{
  "schema_version": "dianping-account-safety.v1",
  "request": {"input_type": "uid|url", "input_value": "", "uid": "", "requested_at": ""},
  "source": {"profile_url": "", "reviews_url": "", "access": "public|login_required|blocked|partial", "extraction_method": "dom_snapshot|dom_evaluate|view_source|accessibility_tree", "profile_preview_count": 0, "reviews_page_observed_count": 0},
  "account": {"uid": "", "display_name": null, "account_level": {"level": null, "level_text": null, "vip_visible": null, "registered_at": null, "account_age_days": null, "account_age_years": null, "is_new_or_blank": null}, "ip_location": null, "social": {"following": null, "followers": null, "likes_received": null}, "history": {"review_count_total": null, "checkin_count": null, "dining_count": null, "footprints_count": null}},
  "reviews_30d": {"window": {"start": "", "end": ""}, "count": 0, "items": [], "statistics": {"max_per_day": 0, "max_rolling_7d": 0, "adjacent_gap_minutes": {"min": null, "p25": null, "median": null, "p75": null}, "unique_store_count": 0, "duplicate_store_count": 0}},
  "industry_statistics": [{"industry": "", "count": 0, "share": 0.0, "frequency_class": "high_frequency_daily|low_frequency_decision|unknown"}],
  "geo_statistics": {"ip_location": null, "matched_count": 0, "cross_city_count": 0, "cross_region_count": 0, "unknown_count": 0},
  "risk_assessment": {"risk_points": 0, "confidence": "low|medium|high", "signals": [{"rule_id": "", "points": 0, "observed_value": null, "threshold": null, "evidence_review_ids": [], "confidence": "low|medium|high", "caveat": ""}], "decision": "可派单|人工复核|不建议派单", "reason_codes": [], "task_eligibility": {"vip_task": "pass|fail|unknown", "no_level_limit_task": "pass|fail|unknown", "ip_match": "pass|fail|unknown"}},
  "limitations": []
}
```

固定规则：日期使用 `YYYY-MM-DD` 或 `YYYY-MM-DD HH:mm`；计数使用整数；占比使用 0–1 的数字并保留 3 位小数；没有样本时计数为 0、占比为 0.0，无法观察的字段为 `null`；`industry_statistics` 无法识别行业时使用一条 `unknown`；`reason_codes` 使用稳定的机器可读字符串，不放自然语言段落。`reviews_30d.items` 每项固定包含 `review_id/published_at/store_name/brand_name/category/city/district/rating/text/normalized_text/image_count/likes/comments/url/source_page`。

`profile` 至少记录 `uid/display_name/level/checkins/dining_count/footprints/followers/following/likes/ip_location`；不可见则 `null` 并在 `limitations` 说明。额外记录 `source.profile_preview_count`（主页最多 3 条）、`source.reviews_page_observed_count`（reviews 页实际采集数）、`source.extraction_method`（`dom_snapshot|dom_evaluate|accessibility_tree`）和 `source.page_validation`。每条 `reviews` 至少记录 `review_id/published_at/store_name/brand_name/category/city/district/rating/text/normalized_text/images/likes/comments/url/visibility/source_page`。统计窗口只能使用 reviews 页数据，不能用主页 3 条预览冒充完整样本。

HTML 解析失败与字段缺失要区分：`not_extracted` 表示页面有该区块但提取器没有读到，`not_visible` 表示页面明确隐藏，`not_observed` 表示页面没有出现该字段；三者都不能转成 0 或 `false`。

最终 JSON 的 `assessment` 必须包含以下字段：

```json
{
  "account_level": {
    "level": null,
    "level_text": null,
    "vip_visible": false,
    "registered_at": null,
    "is_new_or_blank": null,
    "evidence_source": "profile"
  },
  "industry_statistics": [
    {"industry": "餐饮", "count": 0, "share": 0.0, "frequency_class": "high_frequency_daily"}
  ]
}
```

`industry_statistics` 只统计 reviews 页覆盖窗口内的评价；`count` 为该行业评价条数，`share` 为 `count / observed_review_count`。`industry` 使用报名台同一套标签名（餐饮、律所、培训、奢侈品回收、化妆、鱼缸清洗、装修等，完整名单见 SKILL.md「行业标签」），不要用点评频道名。高频标签的 `frequency_class` 为 `high_frequency_daily`，低频为 `low_frequency_decision`。无法识别行业时使用一条 `unknown`，并保留 `unknown_count`。`account_level.level` 和 `level_text` 不可见时必须为 `null`，不能根据获赞、注册时间或评价数量推测等级。

## statistics 必备字段

```json
{
  "account_basics": {"level": null, "history": {}, "social": {}},
  "industry_30d": {"by_category": [], "recognized_industry_count": 0, "high_frequency_daily_count": 0, "low_frequency_decision_count": 0},
  "store_brand_30d": {"store_occurrences": [], "brand_occurrences": [], "duplicate_store_count": 0},
  "time_frequency_30d": {"review_count": 0, "max_per_day": 0, "max_rolling_7d": 0, "adjacent_gap_minutes": {"min": null, "p25": null, "median": null, "p75": null}},
  "content_visual_30d": {"rating_distribution": {}, "positive_rate": null, "text_length": {"mean": null, "min": null, "max": null, "bins": {}}, "template_ai_candidates": 0, "image_candidates": {"stock_or_web": 0, "watermark": 0, "multi_image_conflict": 0, "text_image_mismatch": 0}},
  "geo_30d": {"ip_observed": false, "matched_count": 0, "cross_city_count": 0, "cross_region_count": 0, "unknown_count": 0}
}
```

## 默认风险分（0–100）

- 近 30 天 ≥30 条 +15；单日 ≥8 条 +10；任意 7 日 ≥20 条 +10。近30天评价少不扣分，只降低置信度或限制可接任务范围。
- 同一门店 ≥2 条 +8；同一门店 ≥3 条再加 +7；重复门店占已识别门店 ≥30% +10；同品牌 ≥5 条 +5。重复评价是风险信号，但不能单独判定刷评。
- 最短间隔 ≤3 分钟 +10；P25 间隔 ≤10 分钟且样本 ≥10 +8（时间精度至少到分钟）。
- 正文规范化重复率 ≥30% +10；模板/AI 套话候选 ≥30% +8。
- 疑似网图/水印/明显图文不符 ≥20% +5；IP 与门店均可见且跨城/跨区 ≥50% +5。

同一现象最多计一次，所有信号都写 `rule_id/points/observed_value/threshold/evidence_review_ids/confidence/caveat`。评分不是事实概率。

0–24：`可派单`；25–49：`人工复核`；≥50：`不建议派单`。若可观测评价少于 5 条、时间覆盖不足 30 天或关键字段大面积隐藏，最高只能 `人工复核`，置信度为 `low`。

## 安全性与任务适配分离

另设 `eligibility`，不要把任务门槛算进风险分：

```json
{"account_age_years": null, "is_new_or_blank": false, "vip_visible": false, "ip_location": null, "review_count_total": null, "task_fit": [{"requirement": "", "status": "pass|fail|unknown", "evidence": ""}]}
```

- 注册时间较早、存在历史评价、非白号：通常是正向背景信息，但不等于本次任务一定合格。
- VIP 标是任务适配字段；有 VIP 只能说明满足可能的 VIP 门槛，没有 VIP 不等于账号不安全。
- IP 属地可见时应记录并用于地域匹配；例如账号 IP 为上海、评价门店也在上海，可记为地域匹配；IP 缺失才是未知。
- 评价总量足够且任务不限制等级时，可标记为“可做无等级限制任务”；若任务要求 VIP/等级/指定品类，则逐项判断。

## 当前派单硬门槛

默认派单任务采用两阶段门槛。第一阶段只读主页：`ip_location` 必须为“上海”；`registered_at` 距任务日期必须大于 1 个月；`vip_visible` 必须为 `true`。三项全部满足才允许打开 reviews 页；任一明确失败立即为 `不建议派单`，任一未知立即为 `人工复核`，不再访问评价页。第二阶段在主页通过后读取 reviews 页：评价风险分 0–24 为 `可派单`，25–49 或评价页不完整为 `人工复核`，50 分以上为 `不建议派单`。这些是任务适配硬门槛，不改变风险分本身。
