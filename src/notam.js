/* Derived launch-range geometry.
 * Launch Library 2 has no NOTAM payload, so the flight corridor is reconstructed
 * from orbital inclination, pad coordinates and the selected vehicle's performance.
 * An explicit azimuth can be supplied with the `az` URL parameter. */
import { MISSION } from "./config.js";

const INCLINATIONS = {
  LEO: 28.5,
  ISS: 51.6,
  SSO: 97.8,
  PO: 90,
  POLAR: 90,
  GTO: 27,
  GEO: 0,
  MEO: 55,
  HEO: 63.4,
  TLI: 28.6,
  LUNAR: 28.6,
  SUBORBITAL: 45,
};

export function orbitInclination(mission) {
  const key = String(mission?.orbit || "").toUpperCase().replace(/[^A-Z]/g, "");
  if (INCLINATIONS[key] !== undefined) return INCLINATIONS[key];
  const name = String(mission?.name || "").toLowerCase();
  if (name.includes("starlink")) return Number(mission?.lon) < -100 ? 97.8 : 53;
  if (name.includes("iss")) return 51.6;
  if (name.includes("polar")) return 90;
  return Math.max(28.5, Math.abs(Number(mission?.lat) || 0));
}

export function azimuthForOrbit(incDeg, latDeg) {
  const cosI = Math.cos((incDeg * Math.PI) / 180);
  const cosLat = Math.cos((latDeg * Math.PI) / 180) || 1e-6;
  const ratio = Math.max(-1, Math.min(1, cosI / cosLat));
  let az = (Math.asin(ratio) * 180) / Math.PI;
  if (ratio < 0) az = 180 - az; // retrograde corridors head south
  if (!Number.isFinite(az)) az = 90;
  return Math.round(az * 10) / 10;
}

export function azimuthForMission(mission) {
  if (!mission) return null;
  if (Number.isFinite(Number(mission.az))) return Number(mission.az);
  return azimuthForOrbit(orbitInclination(mission), Number(mission.lat));
}

function fmtClock(ms, tz) {
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: tz || "UTC",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(ms));
  } catch {
    return "--:--";
  }
}

function fmtDateTime(ms, tz) {
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: tz || "UTC",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(ms));
  } catch {
    return "--";
  }
}

/** Human-readable range picture for the panel. */
export function deriveRangeInfo(mission, trajectory, family, match) {
  const az = match?.azimuth ?? azimuthForMission(mission) ?? 90;
  const inc = orbitInclination(mission);
  const sep = trajectory?.sampleAt(MISSION.stageSep);
  const stage1Range = sep ? sep.range / 1000 : 0;
  const netMs = Date.parse(mission?.net || "");
  const tz = mission?.tz || "UTC";
  const fallbackWindow = Number.isFinite(netMs)
    ? `${fmtClock(netMs - 30 * 60000, tz)}–${fmtClock(netMs + (MISSION.stageSep + 240) * 1000, tz)}`
    : "—";

  return {
    azimuth: az,
    inclination: inc,
    stage1Range,
    azLabel: `${String(Math.round(az)).padStart(3, "0")}°`,
    incLabel: `${inc.toFixed(1)}°`,
    rangeLabel: stage1Range > 0 ? `${Math.round(stage1Range)} km` : "—",
    corridorLabel: match ? `${match.corridorKm} km` : "—",
    windowLabel: match ? match.windowLabel : fallbackWindow,
    codeLabel: match ? match.code : "未匹配",
    note: match
      ? match.far
        ? `射向由 NOTAM ${match.code} 落区方位推算（距发射场 ${match.nearKm} km）`
        : match.azimuthSource === "notam"
          ? `射向由 NOTAM ${match.code} 航区几何推算`
          : `已匹配 ${match.code} 航区；航区走向与轨道不一致，射向按轨道倾角推算`
      : "未匹配到航区 NOTAM，按轨道倾角与发射场坐标推算；URL 参数 az 可覆盖射向。",
  };
}

/* ------------------------------------------------------- NOTAM dataset
 * Real launch hazard areas published by github.com/Joey0609/notams
 * (data_dict.json on GitHub Pages, refreshed hourly). */
const NOTAM_URL = "https://joey0609.github.io/notams/data_dict.json";
const NOTAM_CACHE_KEY = "notams.dataset.v1";
const NOTAM_CACHE_TTL = 15 * 60 * 1000;

const MONTHS = {
  JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
  JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11,
};

function toDms(digits, degLen) {
  const deg = Number(digits.slice(0, degLen));
  const rest = digits.slice(degLen);
  let min = 0;
  let sec = 0;
  if (rest.length === 2) min = Number(rest);
  else if (rest.length === 3) min = Number(rest) / 10;
  else if (rest.length === 4) {
    min = Number(rest.slice(0, 2));
    sec = Number(rest.slice(2));
  } else if (rest.length === 5) {
    min = Number(rest.slice(0, 2));
    sec = Number(rest.slice(2)) / 10;
  }
  return deg + min / 60 + sec / 3600;
}

function parseCoord(token) {
  const m = /^([NS])(\d{2,6})([EW])(\d{3,7})$/.exec(String(token || "").trim());
  if (!m) return null;
  const lat = toDms(m[2], 2) * (m[1] === "S" ? -1 : 1);
  const lon = toDms(m[4], 3) * (m[3] === "W" ? -1 : 1);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return [lon, lat];
}

function haversineKm(a, b) {
  const R = 6371;
  const p1 = (a[1] * Math.PI) / 180;
  const p2 = (b[1] * Math.PI) / 180;
  const dp = p2 - p1;
  const dl = ((b[0] - a[0]) * Math.PI) / 180;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function bearingDeg(a, b) {
  const p1 = (a[1] * Math.PI) / 180;
  const p2 = (b[1] * Math.PI) / 180;
  const dl = ((b[0] - a[0]) * Math.PI) / 180;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) * 180) / Math.PI;
}

function centroidOf(points) {
  if (!points.length) return null;
  const s = points.reduce((acc, p) => [acc[0] + p[0], acc[1] + p[1]], [0, 0]);
  return [s[0] / points.length, s[1] / points.length];
}

function parseGeometry(geom) {
  const g = String(geom || "");
  if (g.startsWith("PATH")) {
    const ring = [];
    for (const part of g.split("|")) {
      if (part.startsWith("M=") || part.startsWith("L=")) {
        const p = parseCoord(part.slice(2));
        if (p) ring.push(p);
      }
    }
    if (ring.length < 3) return null;
    return { ring, center: centroidOf(ring) };
  }
  if (g.startsWith("CIRCLE")) {
    const m = /C=([^|]+)\|R=([\d.]+)(KM|NM)/.exec(g);
    if (!m) return null;
    const center = parseCoord(m[1]);
    if (!center) return null;
    const radiusKm = Number(m[2]) * (m[3] === "NM" ? 1.852 : 1);
    return { ring: [], center, radiusKm };
  }
  return null;
}

function parseWindows(timeStr) {
  const out = [];
  for (const part of String(timeStr || "").split(";")) {
    const m = /(\d{1,2})\s+([A-Z]{3})\s+(\d{2}):(\d{2})\s+(\d{4})\s+UNTIL\s+(\d{1,2})\s+([A-Z]{3})\s+(\d{2}):(\d{2})\s+(\d{4})/.exec(part.trim());
    if (!m) continue;
    const start = Date.UTC(Number(m[5]), MONTHS[m[2]] ?? 0, Number(m[1]), Number(m[3]), Number(m[4]));
    const end = Date.UTC(Number(m[10]), MONTHS[m[7]] ?? 0, Number(m[6]), Number(m[8]), Number(m[9]));
    if (Number.isFinite(start) && Number.isFinite(end)) out.push([start, end]);
  }
  return out;
}

function closestWindow(windows, netMs) {
  if (!Number.isFinite(netMs) || !windows.length) return null;
  let best = null;
  for (const w of windows) {
    const gap = netMs < w[0] ? w[0] - netMs : netMs > w[1] ? netMs - w[1] : 0;
    if (!best || gap < best.gap) best = { w, gap };
  }
  return best;
}

function polygonSpanKm(entry) {
  if (!entry.ring.length) return (entry.radiusKm || 0) * 2;
  let max = 0;
  for (let i = 0; i < entry.ring.length; i++) {
    for (let j = i + 1; j < entry.ring.length; j++) {
      max = Math.max(max, haversineKm(entry.ring[i], entry.ring[j]));
    }
  }
  return max;
}

export async function loadNotamDataset(timeoutMs = 25000) {
  try {
    const cached = sessionStorage.getItem(NOTAM_CACHE_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Date.now() - parsed.at < NOTAM_CACHE_TTL && parsed.entries?.length) return parsed.entries;
    }
  } catch {}

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(NOTAM_URL, { signal: controller.signal, cache: "no-cache" });
    if (!res.ok) throw new Error(`NOTAM HTTP ${res.status}`);
    const raw = await res.json();
    const entries = [];
    for (const key of ["FOCUSED_NOTAM_DATA", "NOTAM_DATA", "MSI_DATA", "USCG_NOTMAR_DATA"]) {
      const sec = raw?.[key];
      if (!sec) continue;
      for (let i = 0; i < (sec.NUM || 0); i++) {
        const geom = parseGeometry(sec.GEOMETRY?.[i]);
        if (!geom) continue;
        entries.push({
          code: sec.CODE?.[i] || "",
          source: sec.SOURCE?.[i] || key,
          fir: sec.FIR?.[i] || "",
          focused: key === "FOCUSED_NOTAM_DATA",
          raw: String(sec.RAWMESSAGE?.[i] || ""),
          windows: parseWindows(sec.TIME?.[i]),
          ring: geom.ring,
          center: geom.center,
          radiusKm: geom.radiusKm || 0,
        });
      }
    }
    try {
      sessionStorage.setItem(NOTAM_CACHE_KEY, JSON.stringify({ at: Date.now(), entries }));
    } catch {}
    return entries;
  } finally {
    clearTimeout(timer);
  }
}

function corridorAzimuth(entry, pad) {
  const ring = entry.ring;
  if (ring.length >= 4) {
    const lat0 = ring.reduce((s, p) => s + p[1], 0) / ring.length;
    const k = Math.cos((lat0 * Math.PI) / 180) || 1;
    const pts = ring.map((p) => [p[0] * k, p[1]]);
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    let sxx = 0, syy = 0, sxy = 0;
    for (const [x, y] of pts) {
      const dx = x - cx, dy = y - cy;
      sxx += dx * dx;
      syy += dy * dy;
      sxy += dx * dy;
    }
    const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    let ex = Math.cos(theta);
    let ny = Math.sin(theta);
    const toEast = entry.center[0] * k - pad[0] * k;
    const toNorth = entry.center[1] - pad[1];
    if (ex * toEast + ny * toNorth < 0) {
      ex = -ex;
      ny = -ny;
    }
    let az = (Math.atan2(ex, ny) * 180) / Math.PI;
    if (az < 0) az += 360;
    return az;
  }
  const far = ring.reduce((acc, p) => (haversineKm(pad, p) > haversineKm(pad, acc) ? p : acc), entry.center);
  let az = bearingDeg(pad, far);
  if (az < 0) az += 360;
  return az;
}

/** Pick the hazard area that belongs to this launch, if one exists. */
export function matchLaunchNotam(mission, entries) {
  if (!mission || !entries?.length) return null;
  const pad = [Number(mission.lon), Number(mission.lat)];
  if (!Number.isFinite(pad[0]) || !Number.isFinite(pad[1])) return null;
  const netMs = Date.parse(mission.net || "");
  const provider = String(mission.provider || "").replace(/\s+/g, "").toUpperCase();
  const rocketHint = /ROCKET|LAUNCH|AEROSPACE|SPACE DEBRIS|UNBURNED|DEBRIS|SPLASHDOWN/i;
  // 中国等地的航区通告常只写“临时危险区”，没有火箭/发射字样
  const priority = /ROCKET|LAUNCH|AEROSPACE|SPACE DEBRIS|UNBURNED|DEBRIS|SPLASHDOWN|TEMPORARY DANGER AREA|\/QRDCA\//i;
  const orbitAz = azimuthForMission(mission);
  const orbitKey = String(mission?.orbit || "").toUpperCase().replace(/[^A-Z]/g, "");
  const knownOrbit = INCLINATIONS[orbitKey] !== undefined;
  const chinaMission = /CASC|CALT|CHINA|WENCHANG|JIUQUAN|TAIYUAN|XICHANG|文昌|酒泉|太原|西昌/i
    .test(`${mission.provider || ""} ${mission.site || ""} ${mission.name || ""}`);

  let best = null;
  for (const e of entries) {
    if (!priority.test(e.raw)) continue;
    if (polygonSpanKm(e) < 20) continue;
    const near = e.ring.length
      ? Math.min(...e.ring.map((p) => haversineKm(pad, p)))
      : Math.max(0, haversineKm(pad, e.center) - (e.radiusKm || 0));
    if (near > 6000) continue;
    // 没有火箭字样的普通危险区只可能是发射场附近的航区，远距离落区不采信
    if (!rocketHint.test(e.raw) && near > 800) continue;
    // 轨道未知时射向没有可靠参照，远端（多为北极/远洋）通告不能当成本次航区
    if (!knownOrbit && near > 800) continue;
    const win = closestWindow(e.windows, netMs);
    if (!win) continue;
    const gap = win.gap / 3600000;
    // near-pad corridors may be published days ahead; downrange debris areas
    // are only meaningful when the launch is inside their daily window
    if (gap > (near <= 150 ? 96 : 6)) continue;

    let bearingDiff = 0;
    if (Number.isFinite(orbitAz)) {
      let b = bearingDeg(pad, e.center);
      if (b < 0) b += 360;
      bearingDiff = Math.abs(((b - orbitAz + 540) % 360) - 180);
    }
    // 轨道类型未知时方向参照无意义，不做方位过滤（距离已限 800km）
    if (near > 150 && knownOrbit && Number.isFinite(orbitAz) && bearingDiff > (chinaMission ? 95 : 75)) continue;

    let score = gap * 20 + near / 500 + (near > 150 ? bearingDiff * 0.4 : 0);
    if (e.source === "NOTAM") score -= 3;
    if (e.focused) score -= 8;
    if (!rocketHint.test(e.raw)) score += 8; // 泛用危险区让位给明确的发射通告
    if (chinaMission && /CHINA|PRC/i.test(e.raw)) score -= 35;
    if (provider) {
      const flatRaw = e.raw.replace(/\s+/g, "").toUpperCase();
      if (flatRaw.includes(provider)) score -= 5;
    }
    if (!best || score < best.score) {
      best = { entry: e, score, near, gap, win };
    }
  }
  if (!best) return null;

  const e = best.entry;
  const genericHazard = !rocketHint.test(e.raw);
  let azimuth;
  let azimuthSource = "notam";
  if (genericHazard && best.near > 150 && knownOrbit) {
    // 普通危险区看不出射向，轨道已知时按轨道倾角推算
    const o = azimuthForMission(mission);
    azimuth = Number.isFinite(o) ? o : bearingDeg(pad, e.center);
    azimuthSource = Number.isFinite(o) ? "orbit" : "notam";
  } else if (best.near > 150) {
    // far downrange debris area: its bearing is the best corridor evidence
    azimuth = bearingDeg(pad, e.center);
    if (azimuth < 0) azimuth += 360;
  } else {
    const geoAz = corridorAzimuth(e, pad);
    azimuth = geoAz;
    if (Number.isFinite(orbitAz)) {
      const diff = Math.abs(((geoAz - orbitAz + 540) % 360) - 180);
      if (diff > 30) {
        azimuth = orbitAz;
        azimuthSource = "orbit";
      }
    }
  }

  const corridorKm = e.ring.length
    ? Math.max(...e.ring.map((p) => haversineKm(pad, p)))
    : haversineKm(pad, e.center) + (e.radiusKm || 0);

  // group sibling areas of the same campaign for drawing
  // （同一发射的落区可能跨多个 FIR，如 ZLHW + ZWUQ，不能按 FIR 过滤）
  const areas = [];
  for (const other of entries) {
    if (other.ring.length < 3) continue;
    if (other !== e) {
      if (!priority.test(other.raw)) continue;
      if (polygonSpanKm(other) < 20) continue;
      const nearOther = Math.min(...other.ring.map((p) => haversineKm(pad, p)));
      if (nearOther > 2500) continue;
      const w = closestWindow(other.windows, netMs);
      if (!w || w.gap > 2 * 3600000) continue;
      if (Math.abs(w.w[0] - best.win.w[0]) > 2 * 3600000) continue;
    }
    areas.push({ code: other.code, ring: other.ring });
    if (areas.length >= 8) break;
  }

  const win = best.win?.w;
  return {
    code: e.code,
    source: e.source,
    azimuth: Math.round(azimuth * 10) / 10,
    azimuthSource,
    far: best.near > 150,
    corridorKm: Math.round(corridorKm),
    nearKm: Math.round(best.near),
    timeGapHours: best.gap,
    areas,
    windowLabel: win
      ? `${fmtDateTime(win[0], mission.tz)}–${fmtDateTime(win[1], mission.tz)}`
      : "—",
  };
}

export async function resolveNotamMatch(mission) {
  try {
    const entries = await loadNotamDataset();
    return matchLaunchNotam(mission, entries);
  } catch {
    return null;
  }
}

/* ------------------------------------------------- rocket feed (真实航警)
 * tools/rocket_notam_collector.py 定期抓取全球航警（notammap.org 全球 NOTAM、
 * FAA TFR 航天活动区、NGA NAVAREA/HYDROLANT 航海通告）并与 LL2 发射任务
 * 预匹配，原子化写入 data/rocket_feed.json。线上优先读 GitHub Actions 每小时
 * 刷新的那一份，读不到再退回部署包里自带的快照。 */
const FEED_URLS = [
  // GitHub Actions 每小时刷新；5 分钟一档的时间戳，避开 raw CDN 的缓存
  `https://raw.githubusercontent.com/uwuyou/orbit-arc-feed/main/data/rocket_feed.json?t=${Math.floor(Date.now() / 300000)}`,
  "./data/rocket_feed.json",
];
const FEED_CACHE_KEY = "rocket.feed.v5";
const FEED_CACHE_TTL = 10 * 60 * 1000;

export async function loadRocketFeed(timeoutMs = 15000, force = false) {
  if (!force) {
    try {
      const cached = sessionStorage.getItem(FEED_CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Date.now() - parsed.at < FEED_CACHE_TTL && parsed.feed?.notices?.length) return parsed.feed;
      }
    } catch {}
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    for (const url of FEED_URLS) {
      try {
        const res = await fetch(url, { signal: controller.signal, cache: "no-cache" });
        if (!res.ok) continue;
        const feed = await res.json();
        if (!feed?.notices?.length) continue;
        try {
          sessionStorage.setItem(FEED_CACHE_KEY, JSON.stringify({ at: Date.now(), feed }));
        } catch {}
        return feed;
      } catch {
        // 该源不可用就试下一个
      }
    }
    throw new Error("航警数据不可用");
  } finally {
    clearTimeout(timer);
  }
}

function feedBoundaryKm(notice, pad) {
  const points = [];
  for (const ring of notice.rings || []) {
    for (const p of ring || []) {
      // 采集脚本输出的 ring 顶点是 [纬度, 经度]
      if (Array.isArray(p) && p.length >= 2) points.push([Number(p[1]), Number(p[0])]);
    }
  }
  if (!points.length && Number.isFinite(Number(notice.lat)) && Number.isFinite(Number(notice.lon))) {
    points.push([Number(notice.lon), Number(notice.lat)]); // [lon, lat]
  }
  if (!points.length) return null;
  return Math.min(...points.map((p) => haversineKm(pad, p)));
}

function feedWindowLabel(n, tz) {
  const fmt = (ms) => (Number.isFinite(ms) ? fmtDateTime(ms, tz) : null);
  const s = Date.parse(n.start || "");
  const e = Date.parse(n.end || "");
  if (!Number.isFinite(s) && !Number.isFinite(e)) return "—";
  if (Number.isFinite(s) && !Number.isFinite(e)) return `${fmt(s)} 起`;
  if (!Number.isFinite(s) && Number.isFinite(e)) return `至 ${fmt(e)}`;
  return `${fmt(s)}–${fmt(e)}`;
}

/** 从 rocket_feed.json 挑出与当前任务相关的真实航警。 */
export function matchLaunchFeed(feed, mission) {
  if (!feed?.notices?.length || !mission) return [];
  const lat = Number(mission.lat);
  const lon = Number(mission.lon);
  const pad = Number.isFinite(lon) && Number.isFinite(lat) ? [lon, lat] : null;
  const missionId = String(mission.id || "");
  const rows = [];
  for (const n of feed.notices) {
    // 只认采集脚本预匹配的航警；时间+距离兜底会把与任务无关的
    // 巨型危险区（上千公里大圆）凑进来，不再采用。
    const matched = missionId && Array.isArray(n.matched_launch_ids)
      && n.matched_launch_ids.map(String).includes(missionId);
    if (!matched) continue;
    const end = Date.parse(n.end || "");
    // 已过期（历史）航警不再参与绘制与面板展示
    if (Number.isFinite(end) && end < Date.now()) continue;
    const distance = pad ? feedBoundaryKm(n, pad) : null;
    const score = Number.isFinite(n.match_score) ? n.match_score : 80;
    rows.push({
      id: n.id,
      noticeId: n.notice_id || n.id,
      kind: n.kind || "NOTAM",
      source: n.source || "",
      country: n.country || "",
      start: n.start,
      end: n.end,
      lat: n.lat,
      lon: n.lon,
      radiusNm: Number(n.radius_nm) || 0,
      rings: n.rings || [],
      raw: n.raw || "",
      distanceKm: distance,
      score,
      confidence: n.match_confidence || "high",
      reasons: n.match_reasons || [],
      windowLabel: feedWindowLabel(n, mission.tz),
    });
  }
  return rows.sort((a, b) => b.score - a.score).slice(0, 6);
}
