/* Real mission library: The Space Devs Launch Library 2 (+ FAA-licensed US commercial flag).
 * All UI-facing strings are localised to Chinese here; raw LL2 values stay on the object. */
import { SITE } from "./config.js";
import { FAMILIES } from "./vehicle-families.js";
import { loadNotamDataset } from "./notam.js";

const API = "https://ll.thespacedevs.com/2.3.0";
const CACHE_KEYS = {
  upcoming: "ll2.upcoming.v5",
  previous: "ll2.previous.v2",
};
const CACHE_TTL = 30 * 60 * 1000;

/* ------------------------------------------------------- vehicle families */
const FAMILY_RULES = [
  [/falcon heavy/i, "falconheavy"],
  [/falcon 9|falcon9/i, "falcon9"],
  [/\belectron\b/i, "electron"],
  [/ariane 6/i, "ariane6"],
  [/atlas v/i, "atlas5"],
  [/soyuz/i, "soyuz"],
  [/vulcan/i, "vulcan"],
  [/\bh3\b|\bh-iia\b|\bh-2a\b/i, "h3"],
  [/long march 5b?|cz[- ]?5b?/i, "cz5"],
  [/long march 7a|cz[- ]?7a/i, "cz7a"],
  [/long march 7|cz[- ]?7/i, "cz7"],
  [/long march 8|cz[- ]?8/i, "cz8"],
  [/long march 6a|cz[- ]?6a/i, "cz6a"],
  [/long march 6c|cz[- ]?6c/i, "cz2"],
  [/long march 6|cz[- ]?6/i, "cz6"],
  [/long march 12|cz[- ]?12/i, "cz12"],
  [/long march 11|cz[- ]?11/i, "cz11"],
  [/long march 2f|cz[- ]?2f/i, "cz3b"],
  [/long march 3b|cz[- ]?3b/i, "cz3b"],
  [/long march 3c|cz[- ]?3c/i, "cz3c"],
  [/long march 2|long march 4|cz[- ]?2|cz[- ]?4/i, "cz2"],
  [/long march|cz[- ]?\d/i, "generic"],
  [/starship|super heavy|new glenn/i, "generic"],
];

export function vehicleFamily(rocketName = "", missionName = "") {
  const haystack = `${rocketName} ${missionName}`;
  for (const [re, id] of FAMILY_RULES) {
    if (re.test(haystack)) return id;
  }
  return "generic";
}

/* --------------------------------------------------------------- 中文化 */
const TERMS = [
  [/Starlink Group ([\d-]+)/gi, "星链 $1 批次"],
  [/Falcon Heavy/gi, "猎鹰重型"],
  [/Falcon 9 Block 5/gi, "猎鹰9号 Block 5"],
  [/Falcon 9/gi, "猎鹰9号"],
  [/\bElectron\b/gi, "电子号"],
  [/Long March 5B/gi, "长征五号B"],
  [/Long March 5/gi, "长征五号"],
  [/Long March 7A/gi, "长征七号甲"],
  [/Long March 7/gi, "长征七号"],
  [/Long March 8/gi, "长征八号"],
  [/Long March 6A/gi, "长征六号甲"],
  [/Long March 6/gi, "长征六号"],
  [/Long March 3B/gi, "长征三号乙"],
  [/Long March 2F/gi, "长征二号F"],
  [/Long March 2D/gi, "长征二号丁"],
  [/CZ-5B/gi, "长征五号B"],
  [/CZ-5/gi, "长征五号"],
  [/CZ-7A/gi, "长征七号甲"],
  [/CZ-7/gi, "长征七号"],
  [/CZ-8/gi, "长征八号"],
  [/CZ-6A/gi, "长征六号甲"],
  [/CZ-6/gi, "长征六号"],
  [/CZ-3B/gi, "长征三号乙"],
  [/CZ-2F/gi, "长征二号F"],
  [/CZ-2D/gi, "长征二号丁"],
  [/Ariane 6/gi, "阿丽亚娜6号"],
  [/Ariane 5/gi, "阿丽亚娜5号"],
  [/Atlas V/gi, "宇宙神5号"],
  [/\bVulcan\b/gi, "火神"],
  [/Soyuz 2\.1a/gi, "联盟2.1a"],
  [/Soyuz 2\.1b/gi, "联盟2.1b"],
  [/\bSoyuz\b/gi, "联盟号"],
  [/\bStarship\b/gi, "星舰"],
  [/New Glenn/gi, "新格伦"],
  [/\bStarlink\b/gi, "星链"],
  [/Test Flight/gi, "试飞"],
  [/\bCrew\b/gi, "载人"],
  [/\bCargo\b/gi, "货运"],
  [/\bDemo\b/gi, "演示"],
  [/\bBlock (\d+)\b/gi, "Block $1"],
];

const CN_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二", "十三", "十四", "十五"];

function cnNumber(n) {
  const v = Number(n);
  return Number.isFinite(v) && v >= 0 && v < CN_DIGITS.length ? CN_DIGITS[v] : String(n);
}

const LONG_MARCH_TERM = [
  [/Long March (\d{1,2})([A-Z]?)/gi, (m, n, s) => `长征${cnNumber(n)}号${s}`],
  [/\bCZ-(\d{1,2})([A-Z]?)/gi, (m, n, s) => `长征${cnNumber(n)}号${s}`],
];

const SITE_TERMS = [
  [/Cape Canaveral Space Force Station, FL, USA/gi, "卡纳维拉尔角太空军基地"],
  [/Cape Canaveral SFS, FL, USA/gi, "卡纳维拉尔角太空军基地"],
  [/Cape Canaveral, FL, USA/gi, "卡纳维拉尔角"],
  [/Kennedy Space Center, FL, USA/gi, "肯尼迪航天中心"],
  [/Vandenberg Space Force Base, CA, USA/gi, "范登堡太空军基地"],
  [/Vandenberg SFB, CA, USA/gi, "范登堡太空军基地"],
  [/Starbase, TX, USA/gi, "得克萨斯星舰基地"],
  [/Mahia Peninsula, New Zealand/gi, "马希亚半岛，新西兰"],
  [/Wenchang Space Launch Site, China/gi, "中国文昌航天发射场"],
  [/Wenchang, China/gi, "中国文昌"],
  [/Jiuquan Satellite Launch Center, China/gi, "酒泉卫星发射中心"],
  [/Xichang Satellite Launch Center, China/gi, "西昌卫星发射中心"],
  [/Taiyuan Satellite Launch Center, China/gi, "太原卫星发射中心"],
  [/Guiana Space Centre, French Guiana/gi, "圭亚那航天中心"],
  [/Baikonur Cosmodrome, Kazakhstan/gi, "拜科努尔航天发射场"],
  [/Tanegashima Space Center, Japan/gi, "种子岛宇宙中心"],
  [/Satish Dhawan Space Centre, India/gi, "萨迪什·达万航天中心"],
  [/Wallops Flight Facility, VA, USA/gi, "沃洛普斯飞行设施"],
  [/Pacific Spaceport Complex, Alaska, USA/gi, "阿拉斯加太平洋航天港"],
];

const PAD_TERMS = [
  [/Rocket Lab Launch Complex 1 ?([A-Z])?/gi, "火箭实验室 1$1 发射场"],
  [/Ariane Launch Area[ -]?(\w+)/gi, "阿丽亚娜 $1 号发射区"],
  [/Space Launch Complex[ -]?([\w/]+)/gi, (m, id) => padLabel(id, "航天发射工位")],
  [/Launch Complex[ -]?([\w/]+)/gi, (m, id) => padLabel(id, "发射工位")],
  [/Launch Pad[ -]?([\w/]+)/gi, (m, id) => padLabel(id, "发射台")],
  [/Launch Area[ -]?([\w/]+)/gi, (m, id) => padLabel(id, "发射区")],
  [/\bSLC[ -]?([\w/]+)/gi, (m, id) => padLabel(id, "航天发射工位")],
  [/\bLC[ -]?([\w/]+)/gi, (m, id) => padLabel(id, "发射工位")],
  [/Pad[ -]?([\w/]+)/gi, (m, id) => padLabel(id, "发射台")],
  [/\bLP[ -]?([\w/]+)/gi, (m, id) => padLabel(id, "发射台")],
];

function padLabel(id, noun) {
  return /[A-Za-z]/.test(id) ? `${id} ${noun}` : `${id} 号${noun}`;
}

const ORBITS = {
  LEO: "近地轨道",
  SSO: "太阳同步轨道",
  PO: "极地轨道",
  GTO: "地球同步转移轨道",
  GEO: "地球同步轨道",
  MEO: "中地球轨道",
  HEO: "高椭圆轨道",
  ISS: "国际空间站轨道",
  LTO: "地月转移轨道",
  TLI: "地月转移轨道",
  "LUNAR FLYBY": "月球飞越",
  SUBORBITAL: "亚轨道",
};

const STATUS = {
  GO: "发射条件正常",
  TBD: "时间待定",
  TBC: "时间待确认",
  HOLD: "暂缓发射",
  SUCCESS: "发射成功",
  FAILURE: "发射失败",
  "IN FLIGHT": "飞行中",
  "PARTIAL FAILURE": "部分失败",
};

const PROVIDERS = {
  SpaceX: "太空探索技术公司",
  CASC: "中国航天科技集团",
  "Rocket Lab": "火箭实验室",
  ULA: "联合发射联盟",
  "United Launch Alliance": "联合发射联盟",
  Arianespace: "阿丽亚娜航天",
  Roscosmos: "俄罗斯航天集团",
  JAXA: "日本宇宙航空研究开发机构",
  "Blue Origin": "蓝色起源",
  ISRO: "印度空间研究组织",
  CNSA: "中国国家航天局",
  "Mitsubishi Heavy Industries": "三菱重工",
  Firefly: "萤火虫航天",
};

const TZ_CITIES = {
  "America/New_York": "美东",
  "America/Detroit": "美东",
  "America/Chicago": "美中",
  "America/Denver": "美西",
  "America/Los_Angeles": "美西",
  "Asia/Shanghai": "北京",
  "Asia/Tokyo": "东京",
  "Pacific/Auckland": "新西兰",
  "Europe/Paris": "欧洲中部",
  "America/Cayenne": "法属圭亚那",
  "Asia/Almaty": "拜科努尔",
  "Asia/Qostanay": "拜科努尔",
  "Asia/Kolkata": "印度",
  "Australia/Adelaide": "澳大利亚",
};

const TZ_ZONES = {
  "America/New_York": "美国东部时间",
  "America/Detroit": "美国东部时间",
  "America/Chicago": "美国中部时间",
  "America/Denver": "美国山地时间",
  "America/Los_Angeles": "美国太平洋时间",
  "Asia/Shanghai": "北京时间",
  "Asia/Tokyo": "日本时间",
  "Asia/Seoul": "韩国时间",
  "Pacific/Auckland": "新西兰时间",
  "Europe/Paris": "欧洲中部时间",
  "America/Cayenne": "法属圭亚那时间",
  "Asia/Almaty": "哈萨克斯坦时间",
  "Asia/Qostanay": "哈萨克斯坦时间",
  "Asia/Kolkata": "印度时间",
  "Australia/Adelaide": "澳大利亚中部时间",
};

function applyTerms(text, terms) {
  if (!text) return text || "";
  let out = String(text);
  for (const [re, rep] of terms) out = out.replace(re, rep);
  return out.replace(/\s*\|\s*/g, " ｜ ").replace(/\s{2,}/g, " ").trim();
}

export function translateName(name) {
  return applyTerms(applyTerms(name, LONG_MARCH_TERM), TERMS);
}

function translatePad(pad) {
  const out = applyTerms(pad, PAD_TERMS);
  return applyTerms(out, SITE_TERMS);
}

function translateSite(site) {
  return applyTerms(site, SITE_TERMS);
}

export function localizeMission(m) {
  if (!m) return m;
  const family = m.family || vehicleFamily(m.rocket, m.name);
  const orbitKey = String(m.orbit || "").toUpperCase();
  const netMs = Date.parse(m.net);
  const sunElev = Number.isFinite(netMs) && Number.isFinite(Number(m.lat)) && Number.isFinite(Number(m.lon))
    ? sunElevationDeg(netMs, Number(m.lat), Number(m.lon))
    : null;
  return {
    ...m,
    family,
    familyCn: FAMILIES[family]?.label || "",
    nameCn: translateName(m.name),
    rocketCn: translateName(m.rocket),
    padCn: translatePad(m.pad),
    siteCn: translateSite(m.site),
    orbitCn: orbitKey === "N/A" ? "" : (ORBITS[orbitKey] || m.orbit || ""),
    statusCn: STATUS[String(m.status || "").toUpperCase()] || m.status || "",
    providerCn: PROVIDERS[m.provider] || m.provider || "",
    sunElev,
    // rocket-cloud / twilight phenomenon window at the pad
    rocketCloud: sunElev !== null && sunElev >= -18 && sunElev <= -2,
  };
}

export function localCity(tz) {
  return TZ_CITIES[tz] || String(tz || "UTC").split("/").pop().replace(/_/g, " ");
}

export function timeZoneLabel(tz) {
  return TZ_ZONES[tz] || `${localCity(tz)}时间`;
}

export function familyLabel(family) {
  return FAMILIES[family]?.label || FAMILIES.generic.label;
}

/* Solar elevation (degrees) at a ground point, low-precision NOAA formula.
 * Used to tag missions that can produce a twilight "rocket cloud": the pad is
 * already in darkness (−18°…−2°) while the high exhaust is still sunlit. */
export function sunElevationDeg(dateMs, latDeg, lonDeg) {
  const rad = Math.PI / 180;
  const jd = dateMs / 86400000 + 2440587.5;
  const n = jd - 2451545.0;
  const L = (280.46 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * rad;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const eps = (23.439 - 0.0000004 * n) * rad;
  const decl = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda)) / rad;
  let gmst = (280.46061837 + 360.98564736629 * n) % 360;
  if (gmst < 0) gmst += 360;
  const hourAngle = (gmst + lonDeg - ra) * rad;
  const phi = latDeg * rad;
  const sinEl = Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(hourAngle);
  return Math.asin(Math.max(-1, Math.min(1, sinEl))) / rad;
}

/* Sub-solar point (lat/lon in degrees) for the twilight belt geometry. */
export function sunSubpoint(dateMs) {
  const rad = Math.PI / 180;
  const jd = dateMs / 86400000 + 2440587.5;
  const n = jd - 2451545.0;
  const L = (280.46 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * rad;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const eps = (23.439 - 0.0000004 * n) * rad;
  const decl = Math.asin(Math.sin(eps) * Math.sin(lambda)) / rad;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda)) / rad;
  let gmst = (280.46061837 + 360.98564736629 * n) % 360;
  if (gmst < 0) gmst += 360;
  let lon = ra - gmst;
  lon = ((lon + 540) % 360) - 180;
  return { lat: decl, lon };
}

/* ------------------------------------------------------------- fallbacks */
const FALLBACK_RAW = [
  {
    id: "fallback-wenchang",
    name: "Long March 5 | Wenchang Payload",
    rocket: "Long March 5",
    provider: "CASC",
    providerType: "Government",
    site: "Wenchang Space Launch Site, China",
    pad: "Launch Complex 101",
    lat: 19.6143,
    lon: 110.9512,
    net: "2026-12-12T10:04:00Z",
    tz: "Asia/Shanghai",
    orbit: "LEO",
    status: "Go",
    faa: false,
    family: "cz5",
  },
  {
    id: "fallback-ksc",
    name: "Falcon 9 Block 5 | Starlink Group 6-71",
    rocket: "Falcon 9 Block 5",
    provider: "SpaceX",
    providerType: "Commercial",
    site: "Kennedy Space Center, FL, USA",
    pad: "Launch Complex 39A",
    lat: 28.6082,
    lon: -80.6041,
    net: "2026-12-12T21:30:00Z",
    tz: "America/New_York",
    orbit: "LEO",
    status: "Go",
    faa: true,
    family: "falcon9",
  },
  {
    id: "fallback-vafb",
    name: "Falcon 9 Block 5 | Starlink Group 9-12",
    rocket: "Falcon 9 Block 5",
    provider: "SpaceX",
    providerType: "Commercial",
    site: "Vandenberg SFB, CA, USA",
    pad: "Space Launch Complex 4E",
    lat: 34.632,
    lon: -120.611,
    net: "2026-12-12T14:00:00Z",
    tz: "America/Los_Angeles",
    orbit: "SSO",
    status: "Go",
    faa: true,
    family: "falcon9",
  },
];

const FALLBACK = FALLBACK_RAW.map(localizeMission);
export const FALLBACK_MISSIONS = FALLBACK;

/* --------------------------------------------------------------- helpers */
export function tzOffsetMinutes(timeZone, dateMs) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "longOffset",
    }).formatToParts(new Date(dateMs));
    const name = parts.find((p) => p.type === "timeZoneName")?.value || "GMT+00:00";
    const m = name.match(/GMT([+-])(\d{2}):(\d{2})/);
    if (!m) return 0;
    return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
  } catch {
    return 0;
  }
}

export function localParts(mission) {
  const netMs = Date.parse(mission.net);
  const off = tzOffsetMinutes(mission.tz, netMs);
  const local = new Date(netMs + off * 60000);
  return {
    netMs,
    offset: off,
    hour: local.getUTCHours() + local.getUTCMinutes() / 60 + local.getUTCSeconds() / 3600,
    dateLabel: `${String(local.getUTCMonth() + 1).padStart(2, "0")}/${String(local.getUTCDate()).padStart(2, "0")}`,
    timeLabel: `${String(local.getUTCHours()).padStart(2, "0")}:${String(local.getUTCMinutes()).padStart(2, "0")}`,
  };
}

export function missionFromParams() {
  const p = new URLSearchParams(location.search);
  if (!p.has("lat") || !p.has("lon")) return null;
  const rocket = p.get("rocket") || "";
  const name = p.get("name") || "真实发射任务";
  // Always re-derive the family from the vehicle name so links created before a
  // family existed (e.g. veh=generic on a Long March 8A) still get the right model.
  const resolved = vehicleFamily(rocket, name);
  return localizeMission({
    id: p.get("id") || "custom",
    name,
    rocket,
    provider: p.get("provider") || "",
    providerType: p.get("ptype") || "",
    site: p.get("site") || "",
    pad: p.get("pad") || "",
    lat: Number(p.get("lat")),
    lon: Number(p.get("lon")),
    net: p.get("net") || `${new Date().toISOString()}`,
    tz: p.get("tz") || "UTC",
    orbit: p.get("orbit") || "",
    status: p.get("status") || "",
    faa: p.get("faa") === "1",
    historical: p.get("hist") === "1",
    family: resolved !== "generic" ? resolved : (p.get("veh") || resolved),
    az: p.has("az") ? Number(p.get("az")) : undefined,
    notamOnly: p.get("nt") === "1",
  });
}

export function missionQuery(m) {
  const p = new URLSearchParams({
    id: m.id, name: m.name, rocket: m.rocket, provider: m.provider,
    ptype: m.providerType || "", site: m.site, pad: m.pad,
    lat: String(m.lat), lon: String(m.lon), net: m.net, tz: m.tz,
    orbit: m.orbit || "", status: m.status || "", faa: m.faa ? "1" : "0",
    veh: m.family || vehicleFamily(m.rocket, m.name),
  });
  if (m.historical || Date.parse(m.net) < Date.now() - 3600 * 1000) p.set("hist", "1");
  if (Number.isFinite(m.az)) p.set("az", String(m.az));
  if (m.notamOnly) p.set("nt", "1");
  return p.toString();
}

export function missionHref(m) {
  return `${location.pathname}?${missionQuery(m)}`;
}

function normalize(r) {
  const pad = r.pad || {};
  const loc = pad.location || {};
  const country = loc.country?.alpha_3_code || "";
  const providerType = r.launch_service_provider?.type?.name || "";
  const lat = Number(pad.latitude);
  const lon = Number(pad.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const rocket = r.rocket?.configuration?.full_name || r.rocket?.configuration?.name || "";
  return {
    id: r.id,
    name: r.name,
    rocket,
    provider: r.launch_service_provider?.name || "",
    providerType,
    site: loc.name || "",
    pad: pad.name && pad.name !== "Unknown Pad" ? pad.name : loc.name || "",
    lat,
    lon,
    net: r.net,
    tz: loc.timezone_name || "UTC",
    orbit: r.mission?.orbit?.abbrev || "",
    status: r.status?.abbrev || "",
    faa: country === "USA" && providerType === "Commercial",
    family: vehicleFamily(rocket, r.name),
    // LL2 2.3.0 不再直接给 crew 数组，用任务类型/计划类型判断是否载人
    crewed: /human exploration|tourism/i.test(r.mission?.type?.name || "")
      || (Array.isArray(r.program) ? r.program : []).some((p) => /human spaceflight/i.test(p?.type?.name || String(p?.type || ""))),
  };
}

async function getJson(url) {
  const res = await fetch(url, { mode: "cors" });
  if (!res.ok) throw new Error(`LL2 HTTP ${res.status}`);
  return res.json();
}

/* ------------------- 载人飞船的返回（着陆/溅落）任务，来自 LL2 事件库 -------------------
 * LL2 的 events 里有 Spacecraft Landing 类型，命名类似 “Shenzhou 23 Landing”
 * “SpaceX Crew-12 Crew Dragon Splashdown”。这类任务不在 launches 里，
 * 这里单独抓取并标成“载人返回”，只展示时间与着陆场。 */
const CREWED_RETURN = /shenzhou|soyuz|crew|starliner|orion|artemis|taikonaut/i;
const CARGO_RETURN = /CRS-|cargo|progress|cygnus/i;
const LANDING_SITES = [
  { re: /jiuquan|dongfeng|东风/i, name: "东风着陆场", lat: 41.31, lon: 100.08, tz: "Asia/Shanghai" },
  { re: /hainan|wenchang/i, name: "海南着陆区", lat: 19.55, lon: 110.9, tz: "Asia/Shanghai" },
  { re: /white sands/i, name: "白沙导弹靶场", lat: 32.4, lon: -106.35, tz: "America/Denver" },
  { re: /dzhezkazgan|kazakh/i, name: "杰兹卡兹甘着陆区", lat: 47.8, lon: 67.7, tz: "Asia/Almaty" },
  { re: /starbase|boca chica/i, name: "博卡奇卡", lat: 25.997, lon: -97.156, tz: "America/Chicago" },
  { re: /pacific/i, name: "太平洋溅落区", lat: 31.5, lon: -119.5, tz: "UTC", approx: true },
  { re: /atlantic/i, name: "大西洋溅落区", lat: 28.0, lon: -79.0, tz: "UTC", approx: true },
];

async function fetchCrewedReturns(scope) {
  const since = new Date(Date.now() - 365 * 86400000).toISOString().replace(/\.\d{3}Z$/, "Z");
  // type=9 是 LL2 的 Spacecraft Landing 类型，服务端过滤后一年只有几条
  const build = (typed) => scope === "previous"
    ? `${API}/events/previous/?limit=100&date__gte=${encodeURIComponent(since)}${typed ? "&type=9" : ""}`
    : `${API}/events/upcoming/?limit=100${typed ? "&type=9" : ""}`;
  let results = [];
  try {
    results = (await getJson(build(true))).results || [];
    if (!results.length) results = (await getJson(build(false))).results || [];
  } catch {
    results = (await getJson(build(false))).results || [];
  }
  const out = [];
  for (const r of results) {
    if (r.type?.name !== "Spacecraft Landing") continue;
    if (!CREWED_RETURN.test(r.name) || CARGO_RETURN.test(r.name)) continue;
    const loc = r.location || "";
    const site = LANDING_SITES.find((s) => s.re.test(loc));
    const base = localizeMission({
      id: `event-${r.id}`,
      name: r.name,
      rocket: "载人飞船",
      provider: "",
      site: site?.name || loc,
      pad: site?.name || loc,
      lat: site?.lat ?? null,
      lon: site?.lon ?? null,
      net: r.date,
      tz: site?.tz || "UTC",
      orbit: "",
      status: "",
      family: "",
      crew: 0,
      crewed: true,
      crewedReturn: true,
      landingApprox: !!site?.approx,
      historical: scope === "previous",
    });
    out.push({
      ...base,
      nameCn: `${translateName(r.name).replace(/\s+(Landing|Splashdown)$/i, "")} · 返回`,
      siteCn: base.siteCn || site?.name || loc,
    });
  }
  return out;
}

/* One full year of past launches (LL2 paginates at 100). */
async function fetchPreviousYear() {
  const since = new Date(Date.now() - 365 * 86400000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const base = `${API}/launches/previous/?limit=100&net__gte=${encodeURIComponent(since)}`;
  const first = await getJson(base);
  const total = Math.min(Number(first.count) || (first.results?.length || 0), 500);
  const pages = Math.ceil(total / 100);
  const rest = await Promise.allSettled(
    Array.from({ length: Math.max(0, pages - 1) }, (_, i) =>
      getJson(`${base}&offset=${(i + 1) * 100}`)
    )
  );
  const batches = [first, ...rest.filter((r) => r.status === "fulfilled").map((r) => r.value)];
  return batches.flatMap((d) => d.results || []);
}

/* ------------------------- 按航区通告补出的“未识别发射”任务 -------------------------
 * LL2 只覆盖公开计划，部分发射（尤其国内）只发布临时危险区通告。
 * 一组时间窗吻合、彼此相邻的危险区若没有任何 LL2 任务覆盖，就按最近的发射场补一条任务。 */
const CN_SITES = [
  { name: "文昌航天发射场", lat: 19.614, lon: 110.951 },
  { name: "酒泉卫星发射中心", lat: 40.958, lon: 100.291 },
  { name: "太原卫星发射中心", lat: 38.849, lon: 111.608 },
  { name: "西昌卫星发射中心", lat: 28.246, lon: 102.027 },
  { name: "海阳东方航天港", lat: 36.7, lon: 121.2 },
];

function kmBetween(a, b) {
  const R = 6371;
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLon = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function ringSpanKm(ring) {
  let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (const [lon, lat] of ring) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return kmBetween([minLon, minLat], [maxLon, maxLat]);
}

function minRingKm(a, b) {
  let best = Infinity;
  for (const p of a) for (const q of b) best = Math.min(best, kmBetween(p, q));
  return best;
}

function bearingBetween(a, b) {
  const rad = Math.PI / 180;
  const p1 = a[1] * rad;
  const p2 = b[1] * rad;
  const dl = (b[0] - a[0]) * rad;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

async function withNotamMissions(items) {
  let entries = [];
  try {
    entries = await loadNotamDataset(12000);
  } catch {
    return items;
  }
  if (!entries?.length) return items;

  const areas = entries.filter(
    (e) => /^Z/i.test(e.fir || "") && e.ring?.length >= 3 && e.windows?.length && ringSpanKm(e.ring) >= 20
  );
  const clusters = [];
  for (const e of areas.sort((a, b) => a.windows[0][0] - b.windows[0][0])) {
    const hit = clusters.find(
      (c) =>
        Math.abs(e.windows[0][0] - c.start) <= 2 * 3600000 &&
        c.entries.some((o) => minRingKm(o.ring, e.ring) <= 2500)
    );
    if (hit) {
      hit.entries.push(e);
      hit.start = Math.min(hit.start, e.windows[0][0]);
    } else {
      clusters.push({ start: e.windows[0][0], entries: [e] });
    }
  }

  const out = [...items];
  for (const c of clusters) {
    const lat0 = c.entries.reduce((s, e) => s + e.center[1], 0) / c.entries.length;
    const lon0 = c.entries.reduce((s, e) => s + e.center[0], 0) / c.entries.length;
    const site = CN_SITES.reduce((best, s) =>
      kmBetween([s.lon, s.lat], [lon0, lat0]) < kmBetween([best.lon, best.lat], [lon0, lat0]) ? s : best
    , CN_SITES[0]);
    const netMs = c.start + 10 * 60000;
    const covered = items.some((m) => {
      const t = Date.parse(m.net);
      return (
        Number.isFinite(t) &&
        Math.abs(t - netMs) <= 3 * 3600000 &&
        kmBetween([site.lon, site.lat], [m.lon, m.lat]) <= 2500
      );
    });
    if (covered) continue;
    const pad = [site.lon, site.lat];
    const far = c.entries.reduce((a, e) => (kmBetween(pad, e.center) > kmBetween(pad, a.center) ? e : a));
    out.push(localizeMission({
      id: `notam-${c.start}`,
      name: `未识别发射 · 航区推算（${c.entries[0].code}）`,
      rocket: "未知型号",
      provider: "航区通告推算",
      providerType: "",
      site: site.name,
      pad: "航区推算机位",
      lat: site.lat,
      lon: site.lon,
      net: new Date(netMs).toISOString(),
      tz: "Asia/Shanghai",
      orbit: "",
      status: "预计",
      faa: false,
      historical: false,
      family: "generic",
      az: Math.round(bearingBetween(pad, far.center) * 10) / 10,
      notamOnly: true,
    }));
  }
  return out;
}

export async function loadMissions(scope = "upcoming") {
  const key = CACHE_KEYS[scope] || CACHE_KEYS.upcoming;
  try {
    const raw = sessionStorage.getItem(key);
    if (raw) {
      const cached = JSON.parse(raw);
      if (Date.now() - cached.at < CACHE_TTL && cached.items?.length) return cached.items;
    }
  } catch {}

  const raw = scope === "previous"
    ? await fetchPreviousYear()
    : ((await getJson(`${API}/launches/upcoming/?limit=50`)).results || []);
  let items = raw
    .map(normalize)
    .filter(Boolean)
    .map((m) => localizeMission({ ...m, historical: scope === "previous" }));
  if (scope !== "previous") items = await withNotamMissions(items);
  try {
    const returns = await fetchCrewedReturns(scope);
    items = items.concat(returns);
  } catch (err) {
    console.warn("[missions] 载人返回任务获取失败", err);
  }
  items.sort((a, b) => Date.parse(a.net) - Date.parse(b.net));
  if (!items.length) throw new Error("LL2 empty");
  try {
    sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), items }));
  } catch {}
  return items;
}

/* ------------------------------------------------------------------ panel */
export class MissionBrowser {
  constructor({ listEl, noteEl, sourceEl, refreshEl, filterEl, currentId, scope }) {
    this.listEl = listEl;
    this.noteEl = noteEl;
    this.sourceEl = sourceEl;
    this.refreshEl = refreshEl;
    this.filterEl = filterEl;
    this.currentId = currentId;
    this.items = [];
    this.filter = "all";
    this.scope = scope === "previous" ? "previous" : "upcoming";
    this.loading = false;

    refreshEl?.addEventListener("click", () => this.reload(true));
    filterEl?.addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      if (btn.dataset.scope) {
        if (this.scope === btn.dataset.scope) return;
        this.scope = btn.dataset.scope;
        this.filter = "all";
        [...filterEl.querySelectorAll("button[data-scope]")].forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
        [...filterEl.querySelectorAll("button[data-filter]")].forEach((b) =>
          b.classList.remove("active")
        );
        filterEl.querySelector('button[data-filter="all"]')?.classList.add("active");
        this.reload(false);
        return;
      }
      if (!btn.dataset.filter) return;
      this.filter = btn.dataset.filter;
      [...filterEl.querySelectorAll("button[data-filter]")].forEach((b) =>
        b.classList.toggle("active", b === btn)
      );
      this.render();
    });
    [...(filterEl?.querySelectorAll("button[data-scope]") || [])].forEach((b) =>
      b.classList.toggle("active", b.dataset.scope === this.scope)
    );
    this.reload(false);
  }

  async reload(force) {
    if (this.loading) return;
    this.loading = true;
    const historical = this.scope === "previous";
    this.listEl.innerHTML = `<li class="mission-empty">${historical ? "正在接入 LL2 近一年历史任务库（首次约 10 秒）…" : "正在接入 LL2 任务库…"}</li>`;
    try {
      if (force) sessionStorage.removeItem(CACHE_KEYS[this.scope] || CACHE_KEYS.upcoming);
      this.items = await loadMissions(this.scope);
      this.sourceEl.textContent = historical ? "LL2 2.3.0 · 近一年" : "LL2 2.3.0 · 实时";
      this.noteEl.textContent = historical
        ? `数据：LL2 近一年历史发射记录（${this.items.length} 条），按当时发射时刻重放弹道；「火箭云」筛选发射时太阳高度角 −18°～−2° 的任务。`
        : "数据：The Space Devs Launch Library 2；载人任务按 crew 标注「出发」，返回/溅落取自 LL2 事件库并标注「返回」；「火箭云」筛选发射时太阳高度角 −18°～−2° 的任务，FAA 标签按美国商业发射许可范围标注。";
    } catch (err) {
      this.items = FALLBACK;
      this.sourceEl.textContent = "离线样例";
      this.noteEl.textContent = `LL2 不可用（${String(err.message || err)}），展示内置样例任务。`;
    }
    this.loading = false;
    this.render();
  }

  render() {
    const cloudBtn = this.filterEl?.querySelector('button[data-filter="twilight"]');
    if (cloudBtn) {
      cloudBtn.textContent = `火箭云 ${this.items.filter((m) => m.rocketCloud).length}`;
    }
    let items = this.items;
    if (this.filter === "faa") items = items.filter((m) => m.faa);
    else if (this.filter === "twilight") items = items.filter((m) => m.rocketCloud);
    else if (this.filter === "crewed") items = items.filter((m) => m.crewed || m.crewedReturn);
    this.listEl.innerHTML = "";
    if (!items.length) {
      this.listEl.innerHTML = `<li class="mission-empty">${this.filter === "twilight" ? "暂无满足火箭云条件的任务（发射时太阳高度角需在 −2°～−18°）" : "暂无符合条件的任务"}</li>`;
      return;
    }
    for (const m of items) {
      const lp = localParts(m);
      const bj = localParts({ ...m, tz: "Asia/Shanghai" });
      const li = document.createElement("li");
      if (m.crewedReturn) {
        const hasCoord = Number.isFinite(Number(m.lat)) && Number.isFinite(Number(m.lon));
        li.className = "mission-item info";
        li.title = hasCoord ? "点击查看再入与着陆仿真" : "溅落区位置未公开 · 仅展示返回时间";
        li.innerHTML = `
        <div class="mi-top">
          <span class="mi-name">${m.nameCn || m.name}</span>
          <span class="mi-badge crew">载人返回</span>
        </div>
        <div class="mi-meta"><span>着陆场</span><i>·</i><span>${m.siteCn || m.site || "—"}</span></div>
        <div class="mi-foot">
          <span class="mi-time">当地 ${lp.dateLabel} ${lp.timeLabel}</span>
          <span class="mi-orbit">${hasCoord ? "再入仿真 →" : ""}</span>
        </div>
        <div class="mi-foot mi-beijing"><span>北京 ${bj.dateLabel} ${bj.timeLabel}</span></div>`;
        if (hasCoord) {
          li.addEventListener("click", () => {
            const q = new URLSearchParams({
              name: m.nameCn || m.name,
              site: m.siteCn || m.site || "着陆场",
              lat: String(m.lat),
              lon: String(m.lon),
              net: m.net || "",
              tz: m.tz || "UTC",
              approx: m.landingApprox ? "1" : "0",
            });
            location.href = `./return.html?${q.toString()}`;
          });
        }
        this.listEl.appendChild(li);
        continue;
      }
      li.className = "mission-item" + (m.id === this.currentId ? " active" : "");
      li.title = m.name;
      const statusBadge = m.historical && m.statusCn
        ? `<span class="mi-badge ${/fail/i.test(m.status || "") ? "fail" : "ok"}">${m.statusCn}</span>`
        : "";
      const cloudBadge = m.rocketCloud ? '<span class="mi-badge cloud">火箭云</span>' : "";
      const crewBadge = m.crewed ? '<span class="mi-badge crew">载人出发</span>' : "";
      const sunText = Number.isFinite(m.sunElev) ? m.sunElev.toFixed(1) : null;
      li.innerHTML = `
        <div class="mi-top">
          <span class="mi-name">${m.nameCn || m.name}</span>
          ${m.faa ? '<span class="mi-badge">FAA</span>' : ""}
          ${m.notamOnly ? '<span class="mi-badge">航区推算</span>' : ""}
          ${crewBadge}
          ${cloudBadge}
          ${statusBadge}
        </div>
        <div class="mi-meta"><span>${m.rocketCn || "—"}</span><i>·</i><span>${m.padCn || m.siteCn}</span></div>
        <div class="mi-foot">
          <span class="mi-time">当地 ${lp.dateLabel} ${lp.timeLabel}</span>
          <span class="mi-orbit">${m.orbitCn || (m.historical ? "" : m.statusCn) || ""}</span>
        </div>
        <div class="mi-foot mi-beijing"><span>北京 ${bj.dateLabel} ${bj.timeLabel}</span></div>
        <div class="mi-family">构型 · ${m.familyCn}${sunText !== null ? ` <i>·</i> 太阳 ${sunText}°` : ""}</div>`;
      li.addEventListener("click", () => {
        location.href = missionHref(m);
      });
      this.listEl.appendChild(li);
    }
  }
}

/* ------------------------------------------------------------------- boot */
export function applyMissionToSite(mission) {
  if (!mission) return null;
  SITE.lat = mission.lat;
  SITE.lon = mission.lon;
  // rough launch azimuth per range so the downrange track points out to sea
  if (mission.lon < -100) SITE.azimuth = 195;
  else if (mission.lon < -60) SITE.azimuth = 90;
  return mission;
}
