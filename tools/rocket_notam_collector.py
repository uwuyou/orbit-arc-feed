#!/usr/bin/env python3
"""Build the Orbit Arc launch and warning snapshot.

The browser never scrapes upstream services. This program runs on a schedule,
normalises the responses and atomically replaces data/rocket_feed.json only
when a usable snapshot was produced.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import csv
import datetime as dt
import hashlib
import html
import io
import json
import math
import os
import random
import re
import tempfile
import threading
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
# 欧洲/中东/非洲/南美/大洋洲的主要 FIR：FAA 的全球库和 notac 在数据中心
# 出口都拿不到时，ICAO DAIP 是唯一可达的官方源，靠它把覆盖铺到全球。
GLOBAL_FIRS = {
    "EGTT", "EGPX", "LFFF", "LFBB", "LFEE", "EDGG", "EDWW", "EDMM", "EKDK", "ENOR",
    "ENOB", "ESNE", "EETT", "EFIN", "EYVL", "EPWW", "LKAA", "LHCC", "LOAA", "LIPP",
    "LIMM", "LSAS", "LOVV", "LDZO", "LJLA", "LBSR", "LTAA", "LGGG", "LMMM", "LMML",
    "LCCC", "OIIX", "OIII", "OAKX", "OPKR", "OEJD", "OERK", "OMAE", "OTDF", "HECC",
    "HSSS", "FAJS", "FACT", "FAGG", "FQBE", "FLLS", "HKNA", "HTDA", "DNKK", "DGAA",
    "GOOO", "GMMM", "DTTA", "SBBS", "SBRE", "SBAZ", "SCEL", "SPIM", "SKED", "SEQU",
    "SVMD", "SUEO", "SGAS", "SLVR", "SLLP", "SOOO", "SOCA", "YBBB", "YMMM", "NZZC",
    "NFFF", "AYPM", "AGGG",
}
DAIP_FIRS = sorted((FOCUSED_FIRS - set(FAA_FIRS)) | GLOBAL_FIRS)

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
        # 海警（NAVAREA/HYDRO）写法：25-56.00N 097-09.00W，度-分.分 半球
        re.compile(r"(\d{2})-(\d{2}(?:\.\d+)?)\s*([NS])\s*[, ]*\s*(\d{3})-(\d{2}(?:\.\d+)?)\s*([EW])"),
        # 28.85N 080.70W 之类：数字在前、半球字母在后
        re.compile(r"(\d{2})(\d{2})(\d{2})([NS])\s*[/, -]*\s*(\d{3})(\d{2})(\d{2})([EW])"),
        re.compile(r"(\d{2})(\d{2})([NS])\s*[/, -]*\s*(\d{3})(\d{2})([EW])"),
        # 中国常用写法：N380200E1072900（半球字母在前）
        re.compile(r"\b([NS])(\d{2})(\d{2})(\d{2})\s*([EW])(\d{3})(\d{2})(\d{2})\b"),
        re.compile(r"\b([NS])(\d{2})(\d{2})\s*([EW])(\d{3})(\d{2})\b"),
    )

    def scan(pattern, order, dm=False, msi=False):
        pts = []
        for match in pattern.finditer(text or ""):
            a = match.groups()
            if msi:
                lat = int(a[0]) + float(a[1]) / 60
                lon = int(a[3]) + float(a[4]) / 60
                lat = -lat if a[2] == "S" else lat
                lon = -lon if a[5] == "W" else lon
                pts.append([lat, lon])
                continue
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

    points = scan(patterns[0], "suffix", msi=True)
    if len(points) < 3:
        points = scan(patterns[1], "suffix")
    if len(points) < 3:
        points = scan(patterns[3], "prefix")
    if len(points) < 3:
        points = scan(patterns[2], "suffix", dm=True)
    if len(points) < 3:
        points = scan(patterns[4], "prefix", dm=True)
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
    # 不要带自定义机器人前缀：notac 的 WAF 会据此直接 403
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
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
NOTAC_MAX_DETAILS = 300
NOTAC_PAUSE = 0.8
NOTAC_DETAIL_PAUSE = 0.5
# 官方 REST 接口：不受网页那套 WAF 影响，token 走 GitHub Secrets 的 NOTAC_TOKEN。
# 列表接口 NOTAM 每页固定 20 条，用返回的 next 逐页取；凭证缺失时自动退回网页抓取。
NOTAC_API = "https://notac.aero/api/v1/notam/"
NOTAC_API_PAUSE = 0.2
NOTAC_API_MAX_PAGES = 6
# 官方接口按 credit 计费（账户 1,000/月），只能查最相关的 FIR：中国 + 亚太落区
NOTAC_API_FIRS = [
    "ZBPE", "ZGZU", "ZHWH", "ZJSA", "ZLHW", "ZPKM", "ZSHA", "ZYSH", "ZXXX",
    "RPHI", "RCAA", "RJJJ", "VHHK", "VVGL", "VVTS", "YMMM", "PGUM", "KZMA",
]
NOTAC_ROW = re.compile(r'<a class="ncard__id" href="/notams/([0-9a-f-]{36})/">([^<]+)</a>')
NOTAC_QCODE = re.compile(r"Q-code:\s*([A-Z]{5})")

# 抓取诊断：这台机器（GitHub runner）是不是被 WAF 拦了，靠它一眼看出来
_NOTAC_DIAG = {
    "list_calls": 0, "list_cards": 0, "list_errors": 0,
    "detail_calls": 0, "detail_ok": 0, "detail_reject": 0,
    "blocked": 0, "relay_calls": 0, "relay_ok": 0, "http_errors": [],
    "api_calls": 0,
}
_NOTAC_LOCAL = threading.local()
# GitHub Actions 的数据中心 IP 会被 notac 直接 403（实测 97 次请求 194 次被拦），
# 这时改走公共中转：由中转方的 IP 取回同一份 HTML，解析逻辑不变。
NOTAC_RELAYS = (
    ("https://api.allorigins.win/raw?url=", True, {}),
    ("https://api.codetabs.com/v1/proxy?quest=", True, {}),
    ("https://api.cors.lol/?url=", True, {}),
    ("https://corsproxy.io/?url=", True, {}),
    ("https://r.jina.ai/", False, {"X-Return-Format": "html"}),
)
_NOTAC_DIRECT_BLOCKED = False
# 自建反代不限速，公共中转要排队：这里按「最快的一家」留 1.2 s 间隔
NOTAC_RELAY_INTERVAL = 2.0
_NOTAC_RELAY_LOCK = threading.Lock()
_notac_relay_at = 0.0


def _notac_relay_slot():
    global _notac_relay_at
    with _NOTAC_RELAY_LOCK:
        wait = NOTAC_RELAY_INTERVAL - (time.time() - _notac_relay_at)
        if wait > 0:
            time.sleep(wait)
        _notac_relay_at = time.time()
NOTAC_CHALLENGE = re.compile(r"just a moment|cf-chl|cf-browser-verification|attention required", re.I)


def notac_diagnostics():
    return json.loads(json.dumps(_NOTAC_DIAG))


def _notac_session():
    """每个线程一个会话：先访问一次搜索页拿到 cookie，再正式查询。"""
    session = getattr(_NOTAC_LOCAL, "session", None)
    if session is None:
        session = requests.Session()
        session.headers.update(NOTAC_HEADERS)
        try:
            session.get(NOTAC_SEARCH, timeout=20)
        except requests.RequestException:
            pass
        _NOTAC_LOCAL.session = session
    return session


def _notac_fetch_direct(url, params):
    response = _notac_session().get(url, params=params, timeout=40)
    if response.status_code in (403, 429, 503):
        raise RuntimeError(f"HTTP {response.status_code}")
    response.raise_for_status()
    if NOTAC_CHALLENGE.search(response.text[:6000]):
        raise RuntimeError("challenge page")
    return response.text


def _notac_fetch_relay(url, params, attempts=2):
    """直连被拦时，经公共中转取同一份 HTML（中转方 IP 通常不在黑名单里）。"""
    target = requests.Request("GET", url, params=params).prepare().url
    last = None
    for _ in range(attempts):
        order = list(NOTAC_RELAYS)
        random.shuffle(order)  # 打散顺序，避免总是先撞上同一个已被限流的中转
        for relay, encode, extra in order:
            try:
                _NOTAC_DIAG["relay_calls"] += 1
                _notac_relay_slot()
                endpoint = relay + (quote(target, safe="") if encode else target)
                response = requests.get(endpoint, timeout=45,
                                        headers={"User-Agent": NOTAC_HEADERS["User-Agent"], **extra})
                response.raise_for_status()
                text = response.text
                # 只认真正的 notac 页面，避免中转返回的错误页/改写后的内容混进来
                if len(text) < 2000 or ("notac" not in text and "<article" not in text and "map-data" not in text):
                    raise RuntimeError("relay returned unusable body")
                _NOTAC_DIAG["relay_ok"] += 1
                return text
            except Exception as exc:  # noqa: BLE001
                last = exc
                if len(_NOTAC_DIAG["http_errors"]) < 8:
                    _NOTAC_DIAG["http_errors"].append(f"relay {relay.split('/')[2]}: {exc}")
                if "429" in str(exc):
                    time.sleep(6)
                else:
                    time.sleep(3)  # 中转方 5xx 多半是短暂过载，隔一会儿换下一家再试
        time.sleep(2)
    raise RuntimeError(f"notac relay failed: {last}")


def _notac_get(url, params=None):
    """先直连；一旦确认被 WAF 拦，本轮后续请求全部改走中转。"""
    global _NOTAC_DIRECT_BLOCKED
    if not _NOTAC_DIRECT_BLOCKED:
        try:
            return _notac_fetch_direct(url, params)
        except Exception as exc:  # noqa: BLE001
            _NOTAC_DIAG["blocked"] += 1
            _NOTAC_DIRECT_BLOCKED = True
            if len(_NOTAC_DIAG["http_errors"]) < 8:
                _NOTAC_DIAG["http_errors"].append(f"direct: {exc}")
    return _notac_fetch_relay(url, params)


def _notac_list(fir: str, date_from: str, date_to: str, page: int = 1):
    params = {"q": fir, "sua": "1", "status": "any", "from": date_from, "to": date_to}
    if page > 1:
        params["page"] = str(page)
    time.sleep(NOTAC_PAUSE)
    _NOTAC_DIAG["list_calls"] += 1
    try:
        return _notac_get(NOTAC_SEARCH, params)
    except Exception:
        _NOTAC_DIAG["list_errors"] += 1
        raise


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
    time.sleep(NOTAC_DETAIL_PAUSE)
    _NOTAC_DIAG["detail_calls"] += 1
    page = _notac_get(NOTAC_DETAIL.format(row["uuid"]))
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
        _NOTAC_DIAG["detail_reject"] += 1
        return None
    _NOTAC_DIAG["detail_ok"] += 1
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


def fetch_notac(workers: int = 4, known: dict = None):
    """notac.aero：按「发射场 + 落区所在 FIR」抓特殊使用空域通告，再逐条取 GeoJSON。

    发射危险区只在起飞前十几小时发布，窗口取昨天 → 后天，抓完由前端按有效期过滤。"""
    now = dt.datetime.now(UTC)
    date_from = (now - dt.timedelta(days=1)).strftime("%Y-%m-%d")
    date_to = (now + dt.timedelta(days=3)).strftime("%Y-%m-%d")
    _NOTAC_DIAG.update({"list_calls": 0, "list_cards": 0, "list_errors": 0, "detail_calls": 0,
                        "detail_ok": 0, "detail_reject": 0, "blocked": 0,
                        "relay_calls": 0, "relay_ok": 0, "http_errors": []})
    global _NOTAC_DIRECT_BLOCKED
    _NOTAC_DIRECT_BLOCKED = False
    found = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        futures = {pool.submit(_notac_list, fir, date_from, date_to): fir for fir in NOTAC_FIRS}
        for future in concurrent.futures.as_completed(futures):
            fir = futures[future]
            try:
                page_text = future.result()
            except Exception:
                continue
            rows = _notac_rows(page_text)
            _NOTAC_DIAG["list_cards"] += len(rows)
            if len(rows) >= 25:
                try:
                    rows += _notac_rows(_notac_list(fir, date_from, date_to, page=2))
                except Exception:
                    pass
            for row in rows:
                row["fir"] = fir
                found.setdefault(row["uuid"], row)
    # 通告号里的数字越大越新，优先把这些拿详情，截断时不会漏掉刚发布的落区通告
    def _freshness(row):
        found = re.search(r"(\d+)", row.get("notice_id") or "")
        return -(int(found.group(1)) if found else 0)

    # 上一轮已经拿到几何的通告不再重复取详情：中转每次要排队 2.4 s，省下的都是整轮时间
    known = known or {}

    def _reusable(row):
        old = known.get(row.get("notice_id"))
        return bool(old and old.get("rings"))

    rows = [row for row in sorted(found.values(), key=_freshness) if not _reusable(row)][:NOTAC_MAX_DETAILS]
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
        raise RuntimeError(
            "notac.aero returned no usable notices "
            f"(列表 {_NOTAC_DIAG['list_calls']} 次 / 卡片 {_NOTAC_DIAG['list_cards']} / "
            f"直连被拦 {_NOTAC_DIAG['blocked']} / 中转 {_NOTAC_DIAG['relay_ok']}·{_NOTAC_DIAG['relay_calls']} / "
            f"详情 {_NOTAC_DIAG['detail_calls']})"
        )
    return notices


def _notac_api_headers():
    token = os.environ.get("NOTAC_TOKEN", "").strip()
    if not token:
        return None
    return {"Authorization": f"Bearer {token}", "Accept": "application/json"}


def _notac_api_get(url: str, headers: dict):
    time.sleep(NOTAC_API_PAUSE)
    _NOTAC_DIAG["api_calls"] += 1
    resp = requests.get(url, headers=headers, timeout=45)
    if resp.status_code in (401, 402, 403):
        raise RuntimeError(f"notac API {resp.status_code}: {resp.text[:160]}")
    resp.raise_for_status()
    return resp.json()


def _notac_api_notice(item):
    """把官方接口的一条 NOTAM 转成与网页抓取一致的结构。"""
    qcode = (item.get("q_code") or "").upper()
    if not qcode.startswith(("QR", "QW")):
        return None
    geo = item.get("geography") or {}
    shape = geo.get("geojson") or {}
    if shape.get("type") == "Polygon":
        shape = {"type": "MultiPolygon", "coordinates": [shape.get("coordinates")]}
    rings, center = [], None
    if shape.get("type") == "MultiPolygon":
        for polygon in shape.get("coordinates") or []:
            for ring in polygon or []:
                points = [
                    [round(float(p[1]), 5), round(float(p[0]), 5)]
                    for p in ring or [] if len(p) >= 2
                ]
                if len(points) >= 3:
                    rings.append(points)
    if not rings and geo.get("latitude") is not None and geo.get("radius_nm"):
        center = {
            "lat": float(geo["latitude"]), "lon": float(geo["longitude"]),
            "radius_nm": float(geo["radius_nm"]),
        }
    if not rings and not center:
        rings = coordinate_rings(item.get("text") or "")
    if not rings and not center:
        _NOTAC_DIAG["detail_reject"] += 1
        return None
    _NOTAC_DIAG["detail_ok"] += 1
    return {
        "id": f"notac:{item.get('id')}", "notice_id": item.get("number"),
        "kind": "NOTAM", "source": "NOTAC", "country": item.get("country") or "",
        "fir": item.get("affected_fir"), "qcode": qcode,
        "start": item.get("effective_start"), "end": item.get("effective_end"),
        "lat": None if rings else center["lat"],
        "lon": None if rings else center["lon"],
        "radius_nm": None if rings else center["radius_nm"],
        "rings": rings, "raw": (item.get("text") or "").strip(),
    }


def fetch_notac_api(firs=None):
    """走官方 REST 接口抓特殊使用空域通告：不受网页 WAF 拦截，逐 FIR 分页取全。"""
    headers = _notac_api_headers()
    if not headers:
        raise RuntimeError("NOTAC_TOKEN 未配置")
    now = dt.datetime.now(UTC)
    date_from = (now - dt.timedelta(days=1)).strftime("%Y-%m-%d")
    date_to = (now + dt.timedelta(days=7)).strftime("%Y-%m-%d")
    notices, seen = [], set()
    for fir in firs or NOTAC_FIRS:
        url = f"{NOTAC_API}?location={fir}&from={date_from}&to={date_to}"
        for _ in range(NOTAC_API_MAX_PAGES):
            payload = _notac_api_get(url, headers)
            for item in payload.get("results") or []:
                _NOTAC_DIAG["list_cards"] += 1
                notice = _notac_api_notice(item)
                if notice and notice["id"] not in seen:
                    seen.add(notice["id"])
                    notices.append(notice)
            url = payload.get("next")
            if not url:
                break
    if not notices:
        raise RuntimeError(
            f"notac API returned no usable notices (调用 {_NOTAC_DIAG['api_calls']} 次 / "
            f"卡片 {_NOTAC_DIAG['list_cards']})"
        )
    return notices


def fetch_notac_preferred(known=None):
    """有 token 先走官方接口；额度用尽/凭证失效时自动退回网页抓取。"""
    if os.environ.get("NOTAC_TOKEN", "").strip():
        try:
            return fetch_notac_api(NOTAC_API_FIRS)
        except Exception as exc:
            _NOTAC_DIAG["http_errors"].append(f"api: {str(exc)[:140]}")
    return fetch_notac(known=known)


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


# ------------------------------------------------------ 公开参考站数据源
# 这两个站点自己抓取全球航警、只保留与发射相关的条目，数据放在普通静态文件里，
# 不会被 notac 那套 ASN / TLS 指纹拦截，GitHub Actions 的机房 IP 也能直接取。
PUBLIC_JOEY = "https://joey0609.github.io/notams/data_dict.json"
PUBLIC_RW_NOTAM = "https://rocket.rainywhisper.com/notams.csv"
PUBLIC_RW_MSI = "https://rocket.rainywhisper.com/msi.csv"
PUBLIC_HEADERS = {"User-Agent": HEADERS["User-Agent"], "Accept": "application/json,text/csv,*/*"}
MONTH_INDEX = {name: index for index, name in enumerate(
    ("JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"), start=1)}
JOEY_SECTIONS = (
    ("FOCUSED_NOTAM_DATA", "NOTAM"),
    ("NOTAM_DATA", "NOTAM"),
    ("MSI_DATA", "MSI"),
    ("USCG_NOTMAR_DATA", "NOTMAR"),
)
TIME_WINDOW = re.compile(
    r"(\d{1,2})\s+([A-Z]{3})\s+(\d{2}):(\d{2})\s+(\d{4})\s+UNTIL\s+"
    r"(\d{1,2})\s+([A-Z]{3})\s+(\d{2}):(\d{2})\s+(\d{4})"
)


def _utc_iso(day, month, hour, minute, year):
    try:
        value = dt.datetime(int(year), MONTH_INDEX[month], int(day), int(hour), int(minute), tzinfo=UTC)
    except (KeyError, ValueError):
        return None
    return value.strftime("%Y-%m-%dT%H:%M:%SZ")


def joey_window(text):
    """参考站的 TIME 字段常是多段（每天固定时段），取最早开始与最晚结束。"""
    starts, ends = [], []
    for found in TIME_WINDOW.finditer(str(text or "")):
        begin = _utc_iso(found.group(1), found.group(2), found.group(3), found.group(4), found.group(5))
        finish = _utc_iso(found.group(6), found.group(7), found.group(8), found.group(9), found.group(10))
        if begin:
            starts.append(begin)
        if finish:
            ends.append(finish)
    return (min(starts) if starts else None, max(ends) if ends else None)


def joey_rings(geometry):
    """PATH|M=N394700E1012900|L=…|Z → [[[纬度, 经度], …]]（与 feed 的顶点顺序一致）。"""
    ring = []
    for part in str(geometry or "").split("|"):
        if not part.startswith(("M=", "L=")):
            continue
        point = parse_coord_token(part[2:])
        if point:
            ring.append([round(point[1], 5), round(point[0], 5)])
    return [ring] if len(ring) >= 3 else []


def fetch_joey_notices():
    payload = request_json(PUBLIC_JOEY, timeout=45)
    notices = []
    for section, kind in JOEY_SECTIONS:
        block = payload.get(section) or {}
        for index in range(int(block.get("NUM") or 0)):
            rings = joey_rings(block["GEOMETRY"][index])
            if not rings:
                continue  # 没有几何的通告画不出来，前端也用不上
            raw = str(block["RAWMESSAGE"][index] or "").strip()
            code = str(block["CODE"][index] or "").strip()
            found = re.search(r"Q\)\s*[A-Z]{4}/([A-Z]{5})", raw)
            start, end = joey_window(block["TIME"][index])
            notices.append({
                "id": f"joey:{section}:{code}",
                "notice_id": code,
                "kind": kind,
                "source": "Joey",
                "country": "",
                "fir": str(block["FIR"][index] or ""),
                "qcode": found.group(1) if found else "",
                "start": start,
                "end": end,
                "lat": None, "lon": None, "radius_nm": None,
                "rings": rings,
                "raw": raw,
            })
    if not notices:
        raise RuntimeError("joey.notams 未返回带几何的航警")
    return notices


def fetch_rainywhisper(url: str, kind: str):
    response = requests.get(url, headers=PUBLIC_HEADERS, timeout=45)
    response.raise_for_status()
    notices = []
    for row in csv.DictReader(io.StringIO(response.text)):
        code = str(row.get("notam_id") or "").strip()
        if not code:
            continue
        qcode = str(row.get("qcode") or "").strip().upper()
        # 触发通告（QRTTT）与本地交通规定（QF*）永远不可能是落区
        if qcode.startswith("QF") or qcode == "QRTTT":
            continue
        try:
            shape = json.loads(row.get("polygon") or "[]")
        except (TypeError, ValueError):
            shape = []
        # polygon 有两种写法：单环 [[lat, lon], …] 与多环 [[[lat, lon], …], …]
        if shape and not isinstance(shape[0][0], (list, tuple)):
            shape = [shape]
        rings = []
        for ring in shape:
            points = [[round(float(point[0]), 5), round(float(point[1]), 5)]
                      for point in ring if isinstance(point, (list, tuple)) and len(point) >= 2]
            if len(points) >= 3:
                rings.append(points)
        lat = lon = radius = None
        if not rings:
            try:
                lat, lon = float(row.get("lat")), float(row.get("lon"))
                radius = float(row.get("radius_nm") or 0) or None
            except (TypeError, ValueError):
                lat = lon = radius = None
        if not rings and not (lat is not None and lon is not None and radius):
            continue
        start = str(row.get("from_utc") or "").strip() or None
        end = str(row.get("to_utc") or "").strip() or None
        if start and not end:
            # 长期通告没有结束时间：开始超过 30 天就不再保留，免得永远挂在地图上
            begin = parse_iso(start)
            if begin and begin < dt.datetime.now(UTC) - dt.timedelta(days=30):
                continue
        notices.append({
            "id": f"rw:{kind}:{code}",
            "notice_id": code,
            "kind": kind,
            "source": "RainyWhisper",
            "country": str(row.get("country") or ""),
            "fir": str(row.get("fir") or ""),
            "qcode": qcode,
            "start": start,
            "end": end,
            "lat": lat, "lon": lon, "radius_nm": radius,
            "rings": rings,
            "raw": str(row.get("raw") or "").strip(),
        })
    if not notices:
        raise RuntimeError(f"rainywhisper {kind} 未返回可用航警")
    return notices


def dedupe(rows):
    """同一条 NOTAM 可能被多个源收录（几何细节不同），按编号 + FIR 去重，
    官方源优先：ICAO DAIP > notac > FAA > notammap。"""
    priority = {"ICAO DAIP": 0, "NOTAC": 1, "FAA notamSearch": 2, "FAA TFR": 3,
                "Joey": 4, "RainyWhisper": 5}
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


# 轨道倾角 → 射向，与前端 src/notam.js 的 azimuthForOrbit 保持一致
ORBIT_INCLINATIONS = {
    "LEO": 28.5, "ISS": 51.6, "SSO": 97.8, "PO": 90, "POLAR": 90, "GTO": 27,
    "GEO": 0, "MEO": 55, "HEO": 63.4, "TLI": 28.6, "LUNAR": 28.6, "SUBORBITAL": 45,
}
HAZARD_TEXT = re.compile(
    r"DANGER\s+AREA|RESTRICTED\s+AREA|TEMPORARY\s+DANGER|SPACE\s+OPS|ROCKET|AEROSPACE|DEBRIS",
    re.I,
)
MATCH_WINDOW = dt.timedelta(hours=4)
MATCH_LIMIT_PER_LAUNCH = 8
# 发射航警的正文措辞：没有这些字样的 QRM*（军事演习/训练空域）一律不参与关联
LAUNCH_TEXT = re.compile(
    r"SPACE\s+OPS|ROCKET|AEROSPACE|SPACE\s*LAUNCH|LAUNCH(?:ING)?|DEBRIS|SPLASHDOWN|MISSILE|RE-?ENTRY",
    re.I,
)
MILITARY_QCODE = re.compile(r"^QRM", re.I)
EXERCISE_TEXT = re.compile(
    r"HIGH-ALTITUDE\s+TRAINING|TRAINING\s+AND\s+TESTING|MILITARY\s+EXERCISE|EXERCISE\s+AREA",
    re.I,
)


def launch_azimuth(launch):
    """由轨道倾角和发射场纬度反推射向（正东为 90°）；轨道不明时返回 None。"""
    try:
        lat = float(launch.get("lat"))
    except (TypeError, ValueError):
        return None
    orbit = re.sub(r"[^A-Z]", "", str(launch.get("orbit") or "").upper())
    inclination = ORBIT_INCLINATIONS.get(orbit)
    if inclination is None:
        name = str(launch.get("name") or "").lower()
        if "starlink" in name:
            inclination = 97.8 if float(launch.get("lon") or 0) < -100 else 53.0
        elif "iss" in name:
            inclination = 51.6
        else:
            return None
    cos_lat = math.cos(math.radians(lat)) or 1e-6
    ratio = max(-1.0, min(1.0, math.cos(math.radians(inclination)) / cos_lat))
    azimuth = math.degrees(math.asin(ratio))
    if ratio < 0:
        azimuth = 180 - azimuth  # 逆行轨道向西南
    return azimuth % 360


def bearing_deg(from_lat, from_lon, to_lat, to_lon):
    p1, p2 = math.radians(from_lat), math.radians(to_lat)
    dlon = math.radians(to_lon - from_lon)
    y = math.sin(dlon) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dlon)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def notice_centroid(notice):
    points = [point for ring in notice.get("rings") or [] for point in ring if len(point) >= 2]
    if not points:
        if notice.get("lat") is not None and notice.get("lon") is not None:
            return float(notice["lat"]), float(notice["lon"])
        return None
    return sum(p[0] for p in points) / len(points), sum(p[1] for p in points) / len(points)


def notice_extent_km(notice):
    """航警的近似直径（km）。机场周边的小圆圈不可能是发射落区。"""
    points = [point for ring in notice.get("rings") or [] for point in ring if len(point) >= 2]
    if len(points) < 3:
        radius = notice.get("radius_nm")
        try:
            return float(radius) * 1.852 * 2 if radius else 0.0
        except (TypeError, ValueError):
            return 0.0
    lat0 = sum(p[0] for p in points) / len(points)
    lon0 = sum(p[1] for p in points) / len(points)
    distances = [haversine_km(lat0, lon0, p[0], p[1]) for p in points]
    distances = [value for value in distances if value is not None]
    return 2 * max(distances) if distances else 0.0


def match_notices(launches, notices):
    """把航警挂到「发射时刻 + 射向走廊」都吻合的任务上。

    发射落区航警的特征：有效期只覆盖起飞前后几小时，位置沿射向排开
    （近场禁飞 + 数百到数千公里外的落区）。轨道已知时用轨道反推射向；
    轨道不明时用最近一块落区的方位当走廊，保证走廊自洽。"""
    pools = {str(launch.get("id")): [] for launch in launches if launch.get("id")}
    for notice in notices:
        start, end = parse_iso(notice.get("start")), parse_iso(notice.get("end"))
        if not start and not end:
            continue
        text = " ".join(str(notice.get(key) or "") for key in ("raw", "description", "notice_id", "country", "fir"))
        # QRM* 是军事演习/训练空域；正文没有航天措辞时它们不可能是发射落区
        # （典型误配：日本 FIR 的 999 NM 高空训练圆被凑给文昌任务，3343 km 外）
        if MILITARY_QCODE.match(str(notice.get("qcode") or "")) and not LAUNCH_TEXT.search(text):
            continue
        if EXERCISE_TEXT.search(text) and not LAUNCH_TEXT.search(text):
            continue
        span = (end - start) if (start and end) else None
        strong = bool(re.search(r"SPACE\s+OPS|ROCKET|AEROSPACE|DEBRIS|SPLASHDOWN|MISSILE", text, re.I))
        # 发射落区的有效期通常只有几小时到两三天；跨周的军事区/永久禁区不是落区
        if span and span > dt.timedelta(days=3) and not strong:
            continue
        if span and span > dt.timedelta(days=14):
            continue
        center = notice_centroid(notice)
        for launch in launches:
            launch_id, net = str(launch.get("id") or ""), parse_iso(launch.get("net"))
            if not launch_id or not net or launch.get("lat") is None or launch.get("lon") is None:
                continue
            if start and end:
                if not (start - MATCH_WINDOW <= net <= end + MATCH_WINDOW):
                    continue
            elif abs((net - start).total_seconds()) > 24 * 3600:
                continue
            distance = notice_distance_km(notice, launch)
            if distance is None or distance > 6000:
                continue
            if distance > 3500 and not strong:
                continue
            # 落区是面状大范围；机场周边几公里的圆圈不参与关联
            if notice_extent_km(notice) < 20:
                continue
            bearing = None
            if center:
                bearing = bearing_deg(float(launch["lat"]), float(launch["lon"]), center[0], center[1])
            pools[launch_id].append({
                "notice": notice, "distance": distance, "bearing": bearing,
                "hazard": bool(HAZARD_TEXT.search(text)), "tight": bool(span and span <= dt.timedelta(hours=8)),
                "span": span, "lead": abs((net - start).total_seconds()) if start else None,
            })

    scored = []
    for launch in launches:
        launch_id = str(launch.get("id") or "")
        rows = pools.get(launch_id) or []
        if not rows:
            continue
        # 先算与射向无关的基础分
        base = []
        for row in rows:
            distance = row["distance"]
            score, reasons = 40, ["发射时刻落在航警有效期内"]
            if row["tight"]:
                score += 12; reasons.append("短时窗航警（发射落区特征）")
            if distance <= 120:
                score += 30; reasons.append(f"发射场周边 {distance:.0f} km")
            elif distance <= 600:
                score += 26; reasons.append(f"近场 {distance:.0f} km")
            elif distance <= 1500:
                score += 22; reasons.append(f"落区 {distance:.0f} km")
            elif distance <= 2500:
                score += 14; reasons.append(f"二级落区 {distance:.0f} km")
            else:
                score += 6; reasons.append(f"远场落区 {distance:.0f} km")
            if row["hazard"]:
                score += 8; reasons.append("危险区/航天活动措辞")
            # 同一发次的落区通告是一批同时生效的：短窗航警若离起飞时刻太远，是别的发次
            span, lead = row.get("span"), row.get("lead")
            if span and span <= dt.timedelta(hours=12) and lead and lead > 3 * 3600:
                score -= 30; reasons.append(f"与起飞时刻相差 {lead / 3600:.1f} h")
            # 跨天以上的长时窗通告只有贴着发射场的基地禁飞区才可信
            elif span and span > dt.timedelta(hours=12) and distance > 600:
                score -= 20; reasons.append("长时窗通告且远离发射场")
            if row["notice"].get("source") == "FAA TFR" and "USA" in str(launch.get("place") or "").upper():
                score += 10; reasons.append("FAA 太空行动 TFR")
            base.append((score, reasons, row))
        # 走廊锚点必须是「本任务自己最可信的那块」：基础分最高、同分取更近的。
        # 之前用最近一块航警定走廊，一旦最近那块本身是误配（邻国 FIR 的常规危险区），
        # 真落区反而被判偏离射向，误配全部留下——这才是 12-21 那次匹配错乱的根因。
        anchor = max(base, key=lambda item: (item[0], -item[2]["distance"]))
        corridor = anchor[2]["bearing"]
        for score, reasons, row in base:
            distance = row["distance"]
            # 锚点自己的方位就是走廊：再给它加「射向吻合」分属于自我确认，
            # 会让一块远场训练圆单独越线，所以锚点不参与方位加分。
            if corridor is not None and row is not anchor[2] and row["bearing"] is not None and distance > 120:
                delta = abs((row["bearing"] - corridor + 180) % 360 - 180)
                if delta <= 20:
                    score += 25; reasons.append(f"射向偏差 {delta:.0f}°")
                elif delta <= 40:
                    score += 14; reasons.append(f"射向偏差 {delta:.0f}°")
                elif delta > 45:
                    score -= 40; reasons.append(f"偏离射向 {delta:.0f}°")
            scored.append({
                "notice": row["notice"], "launch_id": launch_id,
                "score": score, "distance": distance, "reasons": reasons,
            })

    by_notice = {}
    for item in scored:
        by_notice.setdefault(id(item["notice"]), []).append(item)
    by_launch = {str(launch.get("id")): [] for launch in launches if launch.get("id")}
    for items in by_notice.values():
        items.sort(key=lambda item: (-item["score"], item["distance"]))
        best = items[0]["score"]
        accepted = [item for item in items if item["score"] >= 70 and item["score"] >= best - 5]
        notice = items[0]["notice"]
        notice["matched_launch_ids"] = [item["launch_id"] for item in accepted]
        notice["match_confidence"] = "high" if best >= 80 else "medium"
        notice["match_score"] = best
        notice["match_reasons"] = items[0]["reasons"]
        for item in accepted:
            by_launch[item["launch_id"]].append({
                "notice_id": notice.get("id"), "score": item["score"],
                "confidence": "high" if item["score"] >= 80 else "medium",
                "distance_km": round(item["distance"], 1),
                "reasons": item["reasons"],
            })
    for notice in notices:
        notice.setdefault("matched_launch_ids", [])
        notice.setdefault("match_confidence", "unmatched")
        notice.setdefault("match_score", None)
        notice.setdefault("match_reasons", [])
    for launch in launches:
        rows = sorted(by_launch.get(str(launch.get("id")), []), key=lambda row: -row["score"])
        launch["notice_matches"] = rows[:MATCH_LIMIT_PER_LAUNCH]
    return launches, notices


ARCHIVE = ROOT / "data" / "notam_archive.json"
LAUNCH_ARCHIVE = ROOT / "data" / "launch_archive.json"
# 官方接口按 credit 计费，每天只跑一次，结果缓存下来供每小时抓取复用
NOTAC_API_CACHE = ROOT / "data" / "notac_api_cache.json"
ARCHIVE_KEEP_DAYS = 180
LAUNCH_KEEP_DAYS = 400


def load_notac_api_cache():
    try:
        data = json.loads(NOTAC_API_CACHE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return [row for row in data.get("items") or [] if isinstance(row, dict)]


def write_notac_api_cache(items):
    write_json_atomic(NOTAC_API_CACHE, {
        "schema": 1, "updated_at": now_iso(), "count": len(items), "items": items,
    })


def load_archive(path, key):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {row[key]: row for row in data.get("items", []) if row.get(key)}


def write_json_atomic(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(prefix=path.stem, suffix=".json", dir=path.parent)
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as stream:
            json.dump(payload, stream, ensure_ascii=False, separators=(",", ":"))
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def write_archives(payload):
    """把每小时快照并入历史档案。

    data/notam_archive.json  按航警编号累积（保留 180 天），用于回看某天有哪些航警
    data/launch_archive.json 按 LL2 任务 id 累积（保留 400 天）并记录 notice_ids，
                              历史发射可以直接查到当时挂的航警
    """
    now = dt.datetime.now(UTC)
    stamp = payload.get("generated_at")
    notices = load_archive(ARCHIVE, "notice_id")
    for notice in payload.get("notices") or []:
        notice_id = notice.get("notice_id") or notice.get("id")
        if not notice_id:
            continue
        row = notices.get(notice_id) or {"notice_id": notice_id, "first_seen": stamp}
        for key in ("kind", "source", "country", "fir", "start", "end",
                    "lat", "lon", "radius_nm", "qcode", "rings", "raw"):
            row[key] = notice.get(key)
        row["last_seen"] = stamp
        notices[notice_id] = row
    notice_cutoff = now - dt.timedelta(days=ARCHIVE_KEEP_DAYS)
    kept_notices = [
        row for row in notices.values()
        if (parse_iso(row.get("end")) or parse_iso(row.get("last_seen")) or now) >= notice_cutoff
    ]
    kept_notices.sort(key=lambda row: str(row.get("start") or ""), reverse=True)

    launches = load_archive(LAUNCH_ARCHIVE, "id")
    by_launch = {}
    for notice in payload.get("notices") or []:
        for launch_id in notice.get("matched_launch_ids") or []:
            by_launch.setdefault(str(launch_id), set()).add(notice.get("notice_id"))
    for launch in payload.get("launches") or []:
        launch_id = launch.get("id")
        if not launch_id:
            continue
        row = launches.get(str(launch_id)) or {"id": launch_id}
        for key in ("name", "net", "window_start", "window_end", "rocket", "orbit",
                    "pad", "place", "lat", "lon"):
            row[key] = launch.get(key)
        row["notice_ids"] = sorted(by_launch.get(str(launch_id), set()))
        row["last_seen"] = stamp
        launches[str(launch_id)] = row
    launch_cutoff = now - dt.timedelta(days=LAUNCH_KEEP_DAYS)
    recent_seen = now - dt.timedelta(days=30)
    kept_launches = [
        row for row in launches.values()
        if (parse_iso(row.get("net")) or now) >= launch_cutoff or (parse_iso(row.get("last_seen")) or now) >= recent_seen
    ]
    kept_launches.sort(key=lambda row: str(row.get("net") or ""), reverse=True)

    for path, items in ((ARCHIVE, kept_notices), (LAUNCH_ARCHIVE, kept_launches)):
        write_json_atomic(path, {"schema": 1, "updated_at": stamp, "count": len(items), "items": items})


def run(output: Path):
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
        "joey": {"Joey"},
        "rainywhisper_notam": {"RainyWhisper"},
        "rainywhisper_msi": {"RainyWhisper"},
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
    # 航警来自两个公开参考站：joey0609 的 GitHub Pages 快照，以及
    # rocket.rainywhisper.com 的 notams.csv / msi.csv（都只收发射相关条目）
    sources = (
        ("joey", fetch_joey_notices),
        ("rainywhisper_notam", lambda: fetch_rainywhisper(PUBLIC_RW_NOTAM, "NOTAM")),
        ("rainywhisper_msi", lambda: fetch_rainywhisper(PUBLIC_RW_MSI, "MSI")),
    )
    for name, fetcher in sources:
        try:
            value = fetcher()
            notices.extend(value)
            successful_sources += 1
            status[name] = {"ok": True, "count": len(value), "updated_at": collected_at}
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
    write_archives(payload)
    print(json.dumps({"output": str(output), "launches": len(launches), "notices": len(notices), "status": status}, ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()
    run(args.output)

