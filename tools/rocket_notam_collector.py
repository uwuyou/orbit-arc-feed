#!/usr/bin/env python3
"""Build the Orbit Arc launch and warning snapshot.

The browser never scrapes upstream services. This program runs on a schedule,
normalises the responses and atomically replaces data/rocket_feed.json only
when a usable snapshot was produced.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import hashlib
import html
import json
import math
import os
import re
import tempfile
import time
import unicodedata
from pathlib import Path
from urllib.parse import quote

import requests

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "data" / "rocket_feed.json"
UTC = dt.timezone.utc
HEADERS = {"User-Agent": "OrbitArcCollector/1.0 (+https://orbit-arc-watch.wuyou927.chatgpt.site)", "Accept": "application/json,text/plain,*/*"}
KEYWORDS = re.compile(r"\b(ROCKET|SPACECRAFT|SPACE\s+LAUNCH|LAUNCHING|REENTRY|RE-ENTRY|DEBRIS|FALLOUT|MISSILE|AEROSPACE\s+(?:FLIGHT|ACTIVITY)|SPLASHDOWN)\b", re.I)
DROP = re.compile(r"MODEL\s+ROCKET|RADIOSONDE|FIREWORK|LASER|BALLOON", re.I)
# 参考 joey0609/notams 与 rocket.rainywhisper.com 的关注清单：
# 命中这些 FIR 的 NOTAM 即使没有火箭关键词也保留（仍要求带几何信息）
FOCUSED_FIRS = {
    "ZBPE", "ZGZU", "ZHWH", "ZJSA", "ZLHW", "ZPKM", "ZSHA", "ZWUQ", "ZYSH",
    "ZMUB", "ZKKP", "RCAA", "RKRR", "VHHK", "VVGL", "VVHN", "VVHM", "VVTS",
    "VYYF", "VCCF", "VOMF", "VDPP", "VLVT", "VTBB", "WSJC", "WBFC", "WIIF",
    "WMFC", "WAAF", "WSSS", "YBBB", "YMMM", "NZZC", "NFFF", "AYPM", "AGGG",
    "RPHI", "RJJJ", "RJSK", "KZAK", "KZWY", "KZJX", "KZMA", "KZHU", "KZLA",
    "KZOA", "KZSE", "KZAB", "KZBW", "KZDC", "KZDV", "KZFW", "KZID", "KZKC",
    "KZME", "KZMP", "KZNY", "KZOB", "KZTL", "KZAU", "PHZH", "PAZA", "PAAQ",
    "KBRO", "KHUA", "KXMR", "TFFF",
}
DANGER_AREA = re.compile(r"DANGER\s+AREA|RESTRICTED\s+AREA|TEMPORARY\s+DANGER|DNG\s+ZONE", re.I)

# 官方一手数据源（joey0609 等站点的上游）
FAA_SEARCH = "https://notams.aim.faa.gov/notamSearch/search"
FAA_INDEX = "https://notams.aim.faa.gov/notamSearch/nsapp.html"
FAA_FREEFORM_TERMS = ["AEROSPACE", "AER0SPACE", "DNG ZONE"]
FAA_FIRS = sorted(f for f in FOCUSED_FIRS if f.startswith("K") or f in ("PHZH", "PAZA", "PAAQ"))
DAIP_QUERY = "https://www.daip.jcs.mil/daip/mobile/query"
DAIP_INDEX = "https://www.daip.jcs.mil/daip/mobile/index"
DAIP_FIRS = sorted(f for f in FOCUSED_FIRS if f not in FAA_FIRS)

LL2 = "https://ll.thespacedevs.com/2.3.0/launches/upcoming/"
COUNTRIES = "https://www.notammap.org/notamdata/countries.json"
COUNTRY = "https://www.notammap.org/notamdata/{}.json"
FAA_LIST = "https://tfr.faa.gov/tfrapi/getTfrList"
FAA_XML = "https://tfr.faa.gov/download/detail_{}.xml"
MSI_FEEDS = {
    "NAVAREA IV": "https://www.sealagom.com/feeds/navarea/4.json",
    "NAVAREA XII": "https://www.sealagom.com/feeds/navarea/12.json",
    "HYDROLANT": "https://www.sealagom.com/feeds/coastal/14.json",
    "HYDROPAC": "https://www.sealagom.com/feeds/coastal/21.json",
    "HYDROARC": "https://www.sealagom.com/feeds/coastal/22.json",
}


def now_iso() -> str:
    return dt.datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def request_json(url: str, *, params=None, timeout=30):
    response = requests.get(url, params=params, headers=HEADERS, timeout=timeout)
    response.raise_for_status()
    return response.json()


def parse_iso(value):
    if not value:
        return None
    try:
        return dt.datetime.fromisoformat(str(value).replace("Z", "+00:00")).astimezone(UTC)
    except (TypeError, ValueError):
        return None


def compact_coord(deg: str, minute: str, second: str, hemi: str) -> float:
    value = int(deg) + int(minute) / 60 + int(second) / 3600
    return -value if hemi in "SW" else value


def coordinate_rings(text: str):
    """Parse common DMS and DM coordinate pairs from NOTAM/MSI prose."""
    patterns = (
        # 28.85N 080.70W 之类：数字在前、半球字母在后
        re.compile(r"(\d{2})(\d{2})(\d{2})([NS])\s*[/, -]*\s*(\d{3})(\d{2})(\d{2})([EW])"),
        re.compile(r"(\d{2})(\d{2})([NS])\s*[/, -]*\s*(\d{3})(\d{2})([EW])"),
        # 中国常用写法：N380200E1072900（半球字母在前）
        re.compile(r"\b([NS])(\d{2})(\d{2})(\d{2})\s*([EW])(\d{3})(\d{2})(\d{2})\b"),
        re.compile(r"\b([NS])(\d{2})(\d{2})\s*([EW])(\d{3})(\d{2})\b"),
    )

    def scan(pattern, order, dm=False):
        pts = []
        for match in pattern.finditer(text or ""):
            a = match.groups()
            if order == "suffix":
                sec_lat = "0" if dm else a[2]
                sec_lon = "0" if dm else a[6]
                if dm:
                    lat = compact_coord(a[0], a[1], "0", a[2])
                    lon = compact_coord(a[3], a[4], "0", a[5])
                else:
                    lat = compact_coord(a[0], a[1], sec_lat, a[3])
                    lon = compact_coord(a[4], a[5], sec_lon, a[7])
            else:
                if dm:
                    lat = compact_coord(a[1], a[2], "0", a[0])
                    lon = compact_coord(a[4], a[5], "0", a[3])
                else:
                    lat = compact_coord(a[1], a[2], a[3], a[0])
                    lon = compact_coord(a[5], a[6], a[7], a[4])
            pts.append([lat, lon])
        return pts

    points = scan(patterns[0], "suffix")
    if len(points) < 3:
        points = scan(patterns[2], "prefix")
    if len(points) < 3:
        points = scan(patterns[1], "suffix", dm=True)
    if len(points) < 3:
        points = scan(patterns[3], "prefix", dm=True)
    cleaned = []
    for point in points:
        if not cleaned or point != cleaned[-1]:
            cleaned.append(point)
    return [cleaned] if len(cleaned) >= 3 else []


def normalise_polygon(value, raw=""):
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (ValueError, TypeError):
            value = None
    if isinstance(value, list) and value:
        if isinstance(value[0], list) and len(value[0]) == 2 and isinstance(value[0][0], (int, float)):
            return [value]
        if isinstance(value[0], list) and value[0] and isinstance(value[0][0], list):
            return value
    return coordinate_rings(raw)


def fetch_launches(limit: int = 200):
    payload = request_json(LL2, params={"format": "json", "limit": limit, "ordering": "net", "hide_recent_previous": "true"})
    rows = []
    for item in payload.get("results", []):
        pad = item.get("pad") or {}
        mission = item.get("mission") or {}
        rocket = (item.get("rocket") or {}).get("configuration") or {}
        rows.append({
            "id": item.get("id"), "name": item.get("name"), "net": item.get("net"),
            "window_start": item.get("window_start"), "window_end": item.get("window_end"),
            "status": (item.get("status") or {}).get("name"),
            "rocket": rocket.get("full_name") or rocket.get("name"),
            "orbit": (mission.get("orbit") or {}).get("abbrev") or "UNKNOWN",
            "pad": pad.get("name"), "place": (pad.get("location") or {}).get("name"),
            "lat": pad.get("latitude"), "lon": pad.get("longitude"), "source": "LL2",
        })
    if not rows:
        raise RuntimeError("LL2 returned no launches")
    return rows


def country_variants(name: str):
    base = name.strip().replace(" ", "_")
    ascii_name = unicodedata.normalize("NFKD", base).encode("ascii", "ignore").decode()
    values = [base, ascii_name]
    values += [v.replace("'", "") for v in values]
    return list(dict.fromkeys(v.strip("_") for v in values if v.strip("_")))


def fetch_country(name: str):
    for variant in country_variants(name):
        response = requests.get(COUNTRY.format(quote(variant)), headers=HEADERS, timeout=25)
        if response.status_code == 404:
            continue
        response.raise_for_status()
        return name, response.json().get("notams", [])
    return name, []


def normalise_notam(item, country):
    notice = item.get("notam") or {}
    raw = str(notice.get("raw") or notice.get("notamText") or "")
    fir = str(notice.get("fir") or "").upper()
    # 几何优先：结构化 polygon 字段，或从正文解析出的坐标序列
    rings = normalise_polygon(notice.get("polygon"), raw)
    has_geo = bool(rings) or (
        notice.get("latitude") is not None and notice.get("longitude") is not None and notice.get("radius")
    )
    # 参考站口径：只要带几何的通告就收（不再要求火箭关键词），
    # 世界各地的禁飞区/危险区/试飞区才能大量画出来。
    if not has_geo or DROP.search(raw):
        return None
    start, end = parse_iso(notice.get("from")), parse_iso(notice.get("to"))
    current = dt.datetime.now(UTC)
    if end and end < current - dt.timedelta(hours=12):
        return None
    if start and start > current + dt.timedelta(days=45):
        return None
    series, number, year = notice.get("series"), notice.get("number"), notice.get("year")
    display_id = notice.get("notam_id") or (f"{series}{number}/{str(year)[-2:]}" if series and number and year else str(item.get("id", "")))
    return {
        "id": f"notammap:{item.get('id', display_id)}", "notice_id": display_id,
        "kind": "NOTAM", "source": "notammap.org", "country": country,
        "fir": notice.get("fir"), "start": start.isoformat().replace("+00:00", "Z") if start else None,
        "end": end.isoformat().replace("+00:00", "Z") if end else None,
        "lat": notice.get("latitude"), "lon": notice.get("longitude"), "radius_nm": notice.get("radius"),
        "qcode": notice.get("notamCode"), "rings": rings, "raw": raw,
    }


def fetch_global_notams(workers: int = 10):
    countries = request_json(COUNTRIES)
    rows, failures = [], []
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(fetch_country, name): name for name in countries}
        for future in concurrent.futures.as_completed(futures):
            name = futures[future]
            try:
                country, items = future.result()
                rows.extend(x for x in (normalise_notam(item, country) for item in items) if x)
            except Exception as exc:
                failures.append(f"{name}: {exc}")
    if not rows and failures:
        raise RuntimeError("all country downloads failed")
    return rows, failures


def xml_value(xml: str, tag: str):
    match = re.search(fr"<{tag}>(.*?)</{tag}>", xml, re.S | re.I)
    return re.sub(r"<[^>]+>", " ", match.group(1)).strip() if match else ""


def fetch_faa_tfrs():
    summaries = [row for row in request_json(FAA_LIST) if str(row.get("type", "")).upper() == "SPACE OPERATIONS"]
    rows = []
    for summary in summaries[:30]:
        notice_id = str(summary.get("notam_id") or "")
        if not notice_id:
            continue
        url = FAA_XML.format(notice_id.replace("/", "_"))
        response = requests.get(url, headers=HEADERS, timeout=25)
        if not response.ok:
            continue
        xml = response.text
        pairs = re.findall(r"<geoLat>([\d.]+)([NS])</geoLat>\s*<geoLong>([\d.]+)([EW])</geoLong>", xml)
        ring = [[float(a) * (-1 if h == "S" else 1), float(b) * (-1 if k == "W" else 1)] for a, h, b, k in pairs]
        rows.append({
            "id": f"faa:{notice_id}", "notice_id": notice_id, "kind": "FAA_TFR", "source": "FAA TFR",
            "country": "USA", "fir": summary.get("facility"), "start": xml_value(xml, "dateEffective") or None,
            "end": xml_value(xml, "dateExpire") or None, "lat": None, "lon": None, "radius_nm": None,
            "qcode": "TFR91.143", "rings": [ring] if len(ring) >= 3 else [],
            "raw": xml_value(xml, "txtDescrUSNS"), "description": summary.get("description"),
        })
        time.sleep(0.12)
    return rows


def fetch_msi():
    rows = []
    for area, url in MSI_FEEDS.items():
        payload = request_json(url)
        for item in payload.get("items", []):
            raw = str(item.get("content_text") or item.get("content_html") or item.get("summary") or "")
            if not KEYWORDS.search(raw):
                continue
            rings = coordinate_rings(raw)
            rows.append({
                "id": "msi:" + hashlib.sha1((area + raw).encode()).hexdigest()[:16],
                "notice_id": item.get("title") or area, "kind": "MSI", "source": "NGA/SeaLagom",
                "country": area, "fir": None, "start": item.get("date_published"), "end": None,
                "lat": None, "lon": None, "radius_nm": None, "qcode": None, "rings": rings, "raw": raw,
            })
    return rows


NOTAC_SEARCH = "https://notac.aero/notams/"
NOTAC_DETAIL = "https://notac.aero/notams/{}/"
NOTAC_HEADERS = {
    "User-Agent": HEADERS["User-Agent"] + " Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131",
    "Accept": "text/html,application/xhtml+xml",
    "Accept-Language": "en-US,en;q=0.9",
}
# notac.aero 已经把全球各国 NOTAM 解析成 GeoJSON。本机直连 FAA notamSearch /
# ICAO DAIP 会被拦（WAF），这里是唯一能拿到中国发射航警（ZLHW/ZBPE 临时危险区）
# 多边形几何的公共源。注意：它的深翻页有 Cloudflare 挑战（第 2 页就 403），
# 所以按「发射场 + 落区所在 FIR」逐个检索，而不是全量翻页。
NOTAC_FIRS = [
    # 中国
    "ZBPE", "ZGZU", "ZHWH", "ZJSA", "ZLHW", "ZPKM", "ZSHA", "ZWUQ", "ZYSH", "ZXXX", "ZMUB",
    # 亚太 / 大洋洲
    "RCAA", "RJJJ", "RJSK", "RJTA", "RKRR", "VHHK", "VVGL", "VVHN", "VVHM", "VVTS", "VYYF",
    "VCCF", "VOMF", "VDPP", "VLVT", "VTBB", "WSJC", "WBFC", "WIIF", "WMFC", "WAAF", "WSSS",
    "YBBB", "YMMM", "NZZC", "NFFF", "AYPM", "AGGG", "RPHI",
    # 北美（含太平洋、阿拉斯加、加拿大）
    "KZAK", "KZWY", "KZLA", "KZOA", "KZSE", "KZJX", "KZMA", "KZHU", "KZFW", "KZAB", "KZLC",
    "KZDV", "KZMP", "KZAU", "KZOB", "KZBW", "KZNY", "KZDC", "KZTL", "KZID", "KZKC", "KZME",
    "PHZH", "PAZA", "PAAQ", "CZEG", "CZVR", "CZWG",
    # 南美（库鲁、阿尔坎塔拉）
    "SOOO", "SBBS", "SBRE", "SPIM", "SKED", "SUEO", "SGAS",
    # 欧洲（安多亚、设得兰、亚速尔）
    "EGTT", "EGPX", "LFFF", "EDGG", "EDWW", "EKDK", "ENOR", "ENOB", "ESNE", "EETT", "LPPO",
    # 俄罗斯 / 中亚 / 中东 / 非洲
    "UUWV", "ULAA", "UAAA", "UATT", "OIIX", "OOMM", "OEJD", "HECC", "FAJS", "FACT", "DNKK",
]
NOTAC_MAX_PAGES = 2
NOTAC_MAX_DETAILS = 420
NOTAC_PAUSE = 0.2
NOTAC_ROW = re.compile(r'<a class="ncard__id" href="/notams/([0-9a-f-]{36})/">([^<]+)</a>')
NOTAC_QCODE = re.compile(r"Q-code:\s*([A-Z]{5})")


def _notac_list(fir: str, date_from: str, date_to: str, page: int = 1):
    params = {"q": fir, "sua": "1", "status": "any", "from": date_from, "to": date_to}
    if page > 1:
        params["page"] = str(page)
    time.sleep(NOTAC_PAUSE)
    response = requests.get(NOTAC_SEARCH, params=params, headers=NOTAC_HEADERS, timeout=40)
    response.raise_for_status()
    return response.text


def _notac_rows(page_text: str):
    """列表页只留「特殊使用空域」里的危险区/禁区/警告类通告。"""
    rows = []
    for chunk in page_text.split('<article class="ncard')[1:]:
        match = NOTAC_ROW.search(chunk)
        if not match or "badge--sua" not in chunk:
            continue
        text = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", chunk)))
        qcode = NOTAC_QCODE.search(text)
        code = qcode.group(1) if qcode else ""
        if not code.startswith(("QR", "QW")):
            continue
        rows.append({"uuid": match.group(1), "notice_id": match.group(2).strip(), "qcode": code})
    return rows


def _notac_detail(row):
    time.sleep(NOTAC_PAUSE)
    response = requests.get(NOTAC_DETAIL.format(row["uuid"]), headers=NOTAC_HEADERS, timeout=30)
    response.raise_for_status()
    page = response.text
    payload = {}
    block = re.search(r'<script id="map-data" type="application/json">([\s\S]*?)</script>', page)
    if block:
        try:
            payload = json.loads(block.group(1))
        except ValueError:
            payload = {}
    rings, center = [], None
    for feature in payload.get("shapes") or []:
        geometry = (feature or {}).get("geometry") or {}
        polygons = geometry.get("coordinates") or []
        if geometry.get("type") == "Polygon":
            polygons = [polygons]
        for polygon in polygons:
            for ring in polygon or []:
                points = [[round(float(p[1]), 5), round(float(p[0]), 5)] for p in ring or [] if len(p) >= 2]
                if len(points) >= 3:
                    rings.append(points)
    for point in payload.get("points") or []:
        if point.get("radius_nm") and point.get("lat") is not None and point.get("lon") is not None:
            center = point
            break
    if not rings and not center:
        return None
    start = parse_iso((re.search(r'"datePublished": "([^"]+)"', page) or [None, None])[1])
    end = parse_iso((re.search(r'"expires": "([^"]+)"', page) or [None, None])[1])
    abstract = re.search(r'"abstract": "([^"]*)"', page)
    country = re.search(r"<dt>Country</dt>\s*<dd>([^<]+)</dd>", page)
    return {
        "id": f"notac:{row['uuid']}", "notice_id": row["notice_id"], "kind": "NOTAM",
        "source": "NOTAC", "country": (country.group(1).strip() if country else ""),
        "fir": row.get("fir"), "qcode": row["qcode"],
        "start": start.isoformat().replace("+00:00", "Z") if start else None,
        "end": end.isoformat().replace("+00:00", "Z") if end else None,
        "lat": None if rings else center["lat"],
        "lon": None if rings else center["lon"],
        "radius_nm": None if rings else center["radius_nm"],
        "rings": rings, "raw": html.unescape(abstract.group(1)) if abstract else "",
    }


def fetch_notac(workers: int = 4):
    """notac.aero：按「发射场 + 落区所在 FIR」抓特殊使用空域通告，再逐条取 GeoJSON。

    发射危险区只在起飞前十几小时发布，窗口取昨天 → 后天，抓完由前端按有效期过滤。"""
    now = dt.datetime.now(UTC)
    date_from = (now - dt.timedelta(days=1)).strftime("%Y-%m-%d")
    date_to = (now + dt.timedelta(days=3)).strftime("%Y-%m-%d")
    found = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        futures = {pool.submit(_notac_list, fir, date_from, date_to): fir for fir in NOTAC_FIRS}
        for future in concurrent.futures.as_completed(futures):
            fir = futures[future]
            try:
                page_text = future.result()
            except Exception:
                continue
            rows = _notac_rows(page_text)
            if len(rows) >= 25:
                try:
                    rows += _notac_rows(_notac_list(fir, date_from, date_to, page=2))
                except Exception:
                    pass
            for row in rows:
                row["fir"] = fir
                found.setdefault(row["uuid"], row)
    rows = list(found.values())[:NOTAC_MAX_DETAILS]
    notices = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(_notac_detail, row) for row in rows]
        for future in concurrent.futures.as_completed(futures):
            try:
                item = future.result()
            except Exception:
                continue
            if item:
                notices.append(item)
    if not notices:
        raise RuntimeError("notac.aero returned no usable notices")
    return notices


def parse_coord_token(token):
    m = re.match(r"^([NS])(\d{2,6})([EW])(\d{3,7})$", str(token or "").strip().upper())
    if not m:
        return None

    def to_dms(digits, deg_len):
        deg = float(digits[:deg_len])
        rest = digits[deg_len:]
        if len(rest) == 2:
            minute, second = float(rest), 0.0
        elif len(rest) == 3:
            minute, second = float(rest) / 10, 0.0
        elif len(rest) == 4:
            minute, second = float(rest[:2]), float(rest[2:])
        elif len(rest) == 5:
            minute, second = float(rest[:2]), float(rest[2:]) / 10
        else:
            minute, second = 0.0, 0.0
        return deg + minute / 60 + second / 3600

    lat = to_dms(m.group(2), 2) * (-1 if m.group(1) == "S" else 1)
    lon = to_dms(m.group(4), 3) * (-1 if m.group(3) == "W" else 1)
    return [lon, lat]


def parse_dt(value):
    """FAA/DAIP 的 ISO 时间字段 → UTC datetime；失败返回 None。"""
    if not value:
        return None
    s = str(value).strip().replace("Z", "+00:00")
    try:
        return dt.datetime.fromisoformat(s).astimezone(UTC)
    except ValueError:
        pass
    for fmt in ("%m/%d/%Y %H:%M", "%Y-%m-%d %H:%M"):
        try:
            return dt.datetime.strptime(s, fmt).replace(tzinfo=UTC)
        except ValueError:
            continue
    return None


def prose_circle(raw):
    """从 NOTAM 正文里解析「圆心坐标 + RADIUS x NM/KM」的圆域描述。"""
    text = re.sub(r"\s+", "", str(raw or "")).upper()
    m = re.search(r"(\d{2,6}[NS]\d{3,7}[EW])[^.;]{0,80}?RADIUS(?:OF|IS)?(\d+(?:\.\d+)?)(NM|KM)", text)
    if m:
        center, radius, unit = m.group(1), m.group(2), m.group(3)
    else:
        m = re.search(r"RADIUS(?:OF|IS)?(\d+(?:\.\d+)?)(NM|KM)[^.;]{0,80}?(\d{2,6}[NS]\d{3,7}[EW])", text)
        if not m:
            return None
        center, radius, unit = m.group(3), m.group(2), m.group(1)
    c = parse_coord_token(center)
    if not c:
        return None
    radius_nm = float(radius) / 1.852 if unit == "KM" else float(radius)
    return {"lat": c[1], "lon": c[0], "radius_nm": radius_nm}


def notice_geometry(raw):
    """正文几何：多边形坐标链（≥3 点）或圆域。"""
    rings = coordinate_rings(raw)
    if rings:
        return {"rings": rings}
    return prose_circle(raw) or {}


def daip_window(raw):
    """DAIP NOTAM 的 B)YYMMDDHHMM C)PERM/时间窗。"""
    text = str(raw or "").upper()
    m = re.search(r"B\)\s*(\d{10})\s+C\)\s*(PERM|EST|(\d{10}))", text)
    if not m:
        win = joey_windows_fallback(text)
        return win
    def stamp(s):
        return dt.datetime(2000 + int(s[:2]), int(s[2:4]), int(s[4:6]), int(s[6:8]), int(s[8:10]), tzinfo=UTC)
    start = stamp(m.group(1))
    if m.group(2) in ("PERM", "EST"):
        end = dt.datetime.now(UTC).replace(microsecond=0) + dt.timedelta(days=3650)
    else:
        end = stamp(m.group(3))
    return start, end


JOEY_TIME = re.compile(
    r"(\d{1,2})\s+([A-Z]{3})\s+(\d{2}):(\d{2})\s+(\d{4})\s+UNTIL\s+"
    r"(\d{1,2})\s+([A-Z]{3})\s+(\d{2}):(\d{2})\s+(\d{4})"
)
MONTHS = {"JAN": 1, "FEB": 2, "MAR": 3, "APR": 4, "MAY": 5, "JUN": 6,
          "JUL": 7, "AUG": 8, "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12}


def joey_windows_fallback(text):
    for m in JOEY_TIME.finditer(text):
        d1, mo1, hh1, mm1, y1, d2, mo2, hh2, mm2, y2 = m.groups()
        try:
            start = dt.datetime(int(y1), MONTHS[mo1], int(d1), int(hh1), int(mm1), tzinfo=UTC)
            end = dt.datetime(int(y2), MONTHS[mo2], int(d2), int(hh2), int(mm2), tzinfo=UTC)
        except (KeyError, ValueError):
            continue
        return start, end
    return None


def fetch_faa_api():
    """FAA 官方 notamSearch API（一手源）：
    先 GET nsapp.html 建立会话（403 可容忍），再 POST /search 分页拉取。
    freeform 关键词 + 美国/太平洋关注 FIR 定点查询。"""
    session = requests.Session()
    session.headers.update({
        "Accept": "application/json, text/plain, */*",
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "Origin": "https://notams.aim.faa.gov",
        "Referer": FAA_INDEX,
        "User-Agent": HEADERS["User-Agent"] + " Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141",
    })
    try:
        session.get(FAA_INDEX, timeout=20)
    except Exception:
        pass  # 引导页 403 不影响后续 JSON POST

    def paginated(payload):
        items, page = [], 0
        while page < 15:
            response = session.post(
                FAA_SEARCH,
                data={**payload, "offset": str(page * 30)},
                timeout=25,
            )
            response.raise_for_status()
            batch = response.json().get("notamList", []) or []
            items.extend(batch)
            if len(batch) < 30:
                break
            page += 1
        return items

    rows, seen = [], set()
    queries = [
        {"searchType": "4", "freeFormText": term, "notamsOnly": "false"}
        for term in FAA_FREEFORM_TERMS
    ] + [
        {"searchType": "0", "designatorsForLocation": " ".join(FAA_FIRS[i:i + 10]), "notamsOnly": "false"}
        for i in range(0, len(FAA_FIRS), 10)
    ]
    for payload in queries:
        try:
            for item in paginated(payload):
                row = normalise_faa_api(item, seen)
                if row:
                    rows.append(row)
        except Exception:
            continue
        time.sleep(0.2)
    return rows


def normalise_faa_api(item, seen):
    raw = html.unescape(str(item.get("icaoMessage") or item.get("notamText") or ""))
    fir = str(item.get("icaoId") or item.get("locationCode") or "").upper()
    if DROP.search(raw):
        return None
    start = parse_dt(item.get("startDate"))
    end = parse_dt(item.get("endDate"))
    if not start and not end:
        return None
    if start and not end:
        end = start + dt.timedelta(days=30)
    geo = notice_geometry(raw)
    if not geo:
        return None
    notice_id = str(item.get("notamNumber") or item.get("traditionalNumber") or "").strip() or f"FAA-{item.get('transactionID', 'X')}"
    key = (notice_id.upper(), json.dumps(geo.get("rings", []), sort_keys=True))
    if key in seen:
        return None
    seen.add(key)
    return {
        "id": f"faa_api:{item.get('transactionID') or notice_id}",
        "notice_id": notice_id, "kind": "NOTAM", "source": "FAA notamSearch",
        "country": "USA", "fir": fir or None,
        "start": start.isoformat().replace("+00:00", "Z") if start else None,
        "end": end.isoformat().replace("+00:00", "Z") if end else None,
        "lat": geo.get("lat"), "lon": geo.get("lon"), "radius_nm": geo.get("radius_nm"),
        "qcode": None, "rings": geo.get("rings", []), "raw": raw,
    }


def _daip_payload(locations):
    return {
        "locs": " ".join(locations), "poa": "", "pod": "", "alternates": "",
        "route": "", "radius": "10", "runwayLength": "", "runwayWidth": "",
        "airportType": "", "type": "LOCATION", "notamId": "", "acode": "",
        "artcc": "", "tfrsOnly": "", "orgLoc": "", "lat1": "", "lat2": "",
        "lng1": "", "lng2": "", "latdir": "", "longdir": "",
    }


def fetch_daip():
    """ICAO DAIP 官方接口（daip.jcs.mil，一手源）：
    GET mobile/index 建会话 → POST mobile/query（JSON，按 FIR 批量）。
    覆盖中国/亚太/欧洲等非美国关注 FIR。"""
    import urllib3
    urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)
    session = requests.Session()
    session.headers.update({
        "Accept": "application/json, text/javascript, */*; q=0.01",
        "Content-Type": "application/json",
        "Referer": DAIP_INDEX,
        "X-Requested-With": "XMLHttpRequest",
        "User-Agent": HEADERS["User-Agent"] + " Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141",
    })
    rows = []
    for i in range(0, len(DAIP_FIRS), 8):
        batch = DAIP_FIRS[i:i + 8]
        try:
            session.get(DAIP_INDEX, timeout=20, verify=False)
            response = session.post(
                DAIP_QUERY, json=_daip_payload(batch), timeout=30, verify=False,
            )
            response.raise_for_status()
            payload = response.json()
        except Exception:
            continue
        for group in payload.get("group") or []:
            group_name = str(group.get("name") or "")
            for notam_group in group.get("notams") or []:
                fir = str(notam_group.get("code") or group_name or "")
                for item in notam_group.get("list") or []:
                    row = normalise_daip_item(item, fir)
                    if row:
                        rows.append(row)
        time.sleep(0.4)
    return rows


def normalise_daip_item(item, fir):
    raw = html.unescape(str(item.get("rawtext") or item.get("text") or ""))
    if DROP.search(raw):
        return None
    win = daip_window(raw)
    if not win:
        return None
    start, end = win
    geo = notice_geometry(raw)
    if not geo:
        return None
    notice_id = str(item.get("idshow") or item.get("id") or item.get("key") or "DAIP").strip()
    return {
        "id": f"daip:{item.get('key') or item.get('xid') or notice_id}",
        "notice_id": notice_id, "kind": "NOTAM", "source": "ICAO DAIP",
        "country": "", "fir": fir or None,
        "start": start.isoformat().replace("+00:00", "Z"),
        "end": end.isoformat().replace("+00:00", "Z"),
        "lat": geo.get("lat"), "lon": geo.get("lon"), "radius_nm": geo.get("radius_nm"),
        "qcode": None, "rings": geo.get("rings", []), "raw": raw,
    }


def dedupe(rows):
    """同一条 NOTAM 可能被多个源收录（几何细节不同），按编号 + FIR 去重，
    官方源优先：ICAO DAIP > notac > FAA > notammap。"""
    priority = {"ICAO DAIP": 0, "NOTAC": 1, "FAA notamSearch": 2, "FAA TFR": 3}
    result, seen = [], set()
    for row in sorted(rows, key=lambda item: priority.get(item.get("source"), 9)):
        key = (
            row.get("kind"),
            str(row.get("notice_id", "")).upper(),
            str(row.get("fir") or "").upper(),
        )
        if key in seen:
            continue
        seen.add(key)
        result.append(row)
    return result


def haversine_km(a_lat, a_lon, b_lat, b_lon):
    try:
        a_lat, a_lon, b_lat, b_lon = map(float, (a_lat, a_lon, b_lat, b_lon))
    except (TypeError, ValueError):
        return None
    p1, p2 = math.radians(a_lat), math.radians(b_lat)
    dp, dl = p2 - p1, math.radians(b_lon - a_lon)
    value = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6371 * math.asin(min(1, math.sqrt(value)))


def notice_distance_km(notice, launch):
    points = [point for ring in notice.get("rings") or [] for point in ring if len(point) >= 2]
    if not points and notice.get("lat") is not None and notice.get("lon") is not None:
        points = [[notice["lat"], notice["lon"]]]
    distances = [haversine_km(launch.get("lat"), launch.get("lon"), p[0], p[1]) for p in points]
    distances = [value for value in distances if value is not None]
    return min(distances) if distances else None


def text_tokens(value):
    ignored = {"LAUNCH", "SPACE", "ROCKET", "BLOCK", "GROUP", "UNKNOWN", "PAYLOAD", "MISSION"}
    return {token for token in re.findall(r"[A-Z0-9-]{4,}", str(value or "").upper()) if token not in ignored}


def match_notices(launches, notices):
    """Associate warnings conservatively; unmatched warnings are never discarded."""
    by_launch = {str(launch.get("id")): [] for launch in launches if launch.get("id")}
    for notice in notices:
        start, end = parse_iso(notice.get("start")), parse_iso(notice.get("end"))
        notice_text = " ".join(str(notice.get(key) or "") for key in ("raw", "description", "notice_id", "country", "fir"))
        warning_tokens = text_tokens(notice_text)
        candidates = []
        for launch in launches:
            launch_id, net = str(launch.get("id") or ""), parse_iso(launch.get("net"))
            if not launch_id or not net:
                continue
            if start and end and not start - dt.timedelta(hours=12) <= net <= end + dt.timedelta(hours=12):
                continue
            if start and not end and abs((net - start).total_seconds()) > 8 * 86400:
                continue
            if not start and not end:
                continue
            score, reasons = 30, ["发射时间落入航警有效窗口"]
            distance = notice_distance_km(notice, launch)
            if distance is not None:
                if distance <= 180:
                    score += 50; reasons.append(f"边界距发射场 {distance:.0f} km")
                elif distance <= 600:
                    score += 35; reasons.append(f"边界距发射场 {distance:.0f} km")
                elif distance <= 1800:
                    score += 16; reasons.append(f"下游区域距发射场 {distance:.0f} km")
                else:
                    score -= 15
            launch_tokens = text_tokens(" ".join(str(launch.get(key) or "") for key in ("name", "rocket", "pad", "place")))
            overlap = sorted(launch_tokens & warning_tokens)
            if overlap:
                score += min(28, 12 + 4 * len(overlap)); reasons.append("文本关键词 " + "/".join(overlap[:4]))
            if notice.get("source") == "FAA TFR" and "USA" in str(launch.get("place") or "").upper():
                score += 8; reasons.append("FAA 美国航天活动区")
            candidates.append((score, launch_id, distance, reasons))
        candidates.sort(reverse=True, key=lambda item: item[0])
        best = candidates[0][0] if candidates else -1
        accepted = [item for item in candidates if item[0] >= 58 and item[0] >= best - 5]
        notice["matched_launch_ids"] = [item[1] for item in accepted]
        notice["match_confidence"] = "high" if accepted and best >= 78 else "medium" if accepted else "unmatched"
        notice["match_score"] = best if accepted else None
        notice["match_reasons"] = accepted[0][3] if accepted else []
        for score, launch_id, distance, reasons in accepted:
            by_launch[launch_id].append({"notice_id": notice.get("id"), "score": score,
                "confidence": "high" if score >= 78 else "medium",
                "distance_km": round(distance, 1) if distance is not None else None, "reasons": reasons})
    for launch in launches:
        launch["notice_matches"] = sorted(by_launch.get(str(launch.get("id")), []), key=lambda row: -row["score"])
    return launches, notices


def run(output: Path, workers: int):
    collected_at = now_iso()
    previous = {}
    if output.exists():
        try:
            previous = json.loads(output.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            previous = {}
    previous_status = previous.get("status") or {}
    previous_notices = previous.get("notices") or []
    source_names = {
        "notammap": {"notammap.org"},
        "faa_tfr": {"FAA TFR"},
        "msi": {"NGA/SeaLagom"},
        "notac": {"NOTAC"},
        "faa_api": {"FAA notamSearch"},
        "daip": {"ICAO DAIP"},
    }
    status, notices = {}, []
    successful_sources = 0
    try:
        launches = fetch_launches()
        successful_sources += 1
        status["ll2"] = {"ok": True, "count": len(launches), "updated_at": collected_at}
    except Exception as exc:
        launches = previous.get("launches") or []
        old = previous_status.get("ll2") or {}
        status["ll2"] = {
            "ok": False, "error": str(exc), "attempted_at": collected_at,
            "updated_at": old.get("updated_at") or previous.get("generated_at"),
            "retained_count": len(launches),
        }
    for name, fetcher in (("notammap", lambda: fetch_global_notams(workers)), ("faa_tfr", fetch_faa_tfrs), ("msi", fetch_msi), ("notac", fetch_notac), ("faa_api", fetch_faa_api), ("daip", fetch_daip)):
        try:
            value = fetcher()
            failures = []
            if name == "notammap":
                value, failures = value
            notices.extend(value)
            successful_sources += 1
            status[name] = {
                "ok": True, "count": len(value), "updated_at": collected_at,
                "partial_failures": failures[:20],
            }
        except Exception as exc:
            retained = [row for row in previous_notices if row.get("source") in source_names[name]]
            notices.extend(retained)
            old = previous_status.get(name) or {}
            status[name] = {
                "ok": False, "error": str(exc), "attempted_at": collected_at,
                "updated_at": old.get("updated_at") or previous.get("generated_at"),
                "retained_count": len(retained),
            }
    notices = dedupe(notices)
    launches, notices = match_notices(launches, notices)
    if successful_sources == 0:
        raise RuntimeError("all sources failed; previous snapshot retained")
    payload = {"schema": 1, "generated_at": collected_at, "status": status, "launches": launches, "notices": notices}
    output.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(prefix=".rocket_feed.", suffix=".json", dir=output.parent)
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as stream:
            json.dump(payload, stream, ensure_ascii=False, separators=(",", ":"))
        os.replace(temporary, output)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    print(json.dumps({"output": str(output), "launches": len(launches), "notices": len(notices), "status": status}, ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=OUTPUT)
    parser.add_argument("--workers", type=int, default=10)
    args = parser.parse_args()
    run(args.output, max(1, min(args.workers, 16)))

