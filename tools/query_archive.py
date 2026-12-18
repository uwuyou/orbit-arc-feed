#!/usr/bin/env python3
"""查询 NOTAM 航警历史档案（由 rocket_notam_collector.py 每小时累积）。

用法：
  python3 tools/query_archive.py --launch 长征八号      # 按任务名称或 LL2 id 查
  python3 tools/query_archive.py --date 2026-12-21      # 查某天（UTC）有效的航警
  python3 tools/query_archive.py --notam B6683/26       # 按航警编号查
  加 --json 输出完整数据（含 rings 多边形顶点），便于前端或脚本直接调用
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NOTAM_ARCHIVE = ROOT / "data" / "notam_archive.json"
LAUNCH_ARCHIVE = ROOT / "data" / "launch_archive.json"


def load(path):
    try:
        return json.loads(path.read_text(encoding="utf-8")).get("items", [])
    except (OSError, ValueError):
        return []


def day_bounds(value):
    day = dt.datetime.strptime(value, "%Y-%m-%d").replace(tzinfo=dt.timezone.utc)
    return day, day + dt.timedelta(days=1)


def parse(value):
    if not value:
        return None
    try:
        stamp = dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return stamp if stamp.tzinfo else stamp.replace(tzinfo=dt.timezone.utc)


def notice_brief(row):
    return {
        "notice_id": row.get("notice_id"),
        "fir": row.get("fir"),
        "source": row.get("source"),
        "start": row.get("start"),
        "end": row.get("end"),
        "rings": len((row.get("rings") or [[]])[0]),
        "text": (row.get("raw") or "")[:160].replace("\n", " "),
    }


def main():
    parser = argparse.ArgumentParser(description="查询航警历史档案")
    parser.add_argument("--launch", help="任务名称或 LL2 id（支持模糊匹配，中文箭名可识别）")
    parser.add_argument("--date", help="日期 YYYY-MM-DD（UTC），列出当天有效的航警")
    parser.add_argument("--notam", help="航警编号，如 B6683/26")
    parser.add_argument("--json", action="store_true", help="输出完整 JSON（含多边形顶点）")
    args = parser.parse_args()

    notices = load(NOTAM_ARCHIVE)
    index = {row.get("notice_id"): row for row in notices}

    if args.launch:
        # 档案里的任务名来自 LL2（英文），这里把常用中文箭名映射过去
        aliases = {
            "长征": "long march", "快舟": "kuaizhou", "谷神星": "ceres", "双曲线": "hyperbola",
            "引力": "gravity", "朱雀": "zhuque", "天龙": "tianlong", "力箭": "lijian",
            "星舰": "starship", "猎鹰": "falcon", "阿丽亚娜": "ariane", "联盟": "soyuz",
            "电子号": "electron", "安加拉": "angara", "质子": "proton", "织女星": "vega",
            "米诺陶": "minotaur", "萤火虫": "firefly", "新格伦": "new glenn",
        }
        needle = args.launch.lower()
        terms = [needle] + [eng for cn, eng in aliases.items() if cn in needle]
        hits = [
            row for row in load(LAUNCH_ARCHIVE)
            if any(t in str(row.get("id", "")).lower() or t in str(row.get("name", "")).lower() for t in terms)
        ]
        result = [
            {
                "id": row.get("id"), "name": row.get("name"), "net": row.get("net"),
                "site": row.get("place"), "rocket": row.get("rocket"),
                "notices": [
                    notice_brief(index[nid]) if not args.json else index.get(nid)
                    for nid in row.get("notice_ids") or [] if nid in index
                ],
            }
            for row in hits
        ]
    elif args.date:
        start, end = day_bounds(args.date)
        result = [
            notice_brief(row) if not args.json else row
            for row in notices
            if (parse(row.get("start")) or start) < end and (parse(row.get("end")) or end) > start
        ]
    elif args.notam:
        needle = args.notam.upper()
        result = [
            notice_brief(row) if not args.json else row
            for row in notices if needle in str(row.get("notice_id", "")).upper()
        ]
    else:
        parser.error("至少给出 --launch / --date / --notam 之一")

    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
