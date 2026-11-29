#!/usr/bin/env python3
"""Deterministic date and review-window calculations."""
import argparse, json
from datetime import date, datetime, timedelta

def d(value):
    return datetime.strptime(value[:10], "%Y-%m-%d").date()

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--registered", required=True)
    p.add_argument("--as-of", required=True)
    p.add_argument("--review-dates", nargs="*", default=[])
    a = p.parse_args()
    registered, as_of = d(a.registered), d(a.as_of)
    start = as_of - timedelta(days=30)
    dates = sorted(d(x) for x in a.review_dates)
    in_window = [x for x in dates if start <= x <= as_of]
    per_day = {x.isoformat(): sum(y == x for y in in_window) for x in set(in_window)}
    max_7 = max((sum(start + timedelta(days=o) <= x <= start + timedelta(days=o+6) for x in in_window) for o in range(31)), default=0)
    print(json.dumps({"account_age_days": (as_of-registered).days, "account_age_years": round((as_of-registered).days/365.2425, 4), "window_start": start.isoformat(), "window_end": as_of.isoformat(), "review_count_30d": len(in_window), "max_per_day": max(per_day.values(), default=0), "max_rolling_7d": max_7}, ensure_ascii=False, indent=2))

if __name__ == "__main__":
    main()
