/* 首页：全球发射场 + 任务总览。
 * 左侧是全球发射场目录（静态场地 + LL2 任务聚合），右侧是任务库；
 * 选中任务后从详情卡进入 发射仿真 / 凌日凌月 / 载人返回 三个独立板块。 */
import {
  loadMissions,
  missionQuery,
  FALLBACK_MISSIONS,
} from "./missions.js?v=11";
import { loadRocketFeed, orbitInclination } from "./notam.js?v=10";
import { createImageryProvider } from "./terrain.js?v=14";

/* 全球主要发射场（静态目录，保证离线也能浏览；任务按最近场地聚合） */
const SITES = [
  { key: "wenchang", cn: "中国文昌航天发射场", en: "Wenchang, China", lat: 19.6143, lon: 110.9512, tz: "Asia/Shanghai" },
  { key: "jiuquan", cn: "酒泉卫星发射中心", en: "Jiuquan, China", lat: 40.9606, lon: 100.2984, tz: "Asia/Shanghai" },
  { key: "xichang", cn: "西昌卫星发射中心", en: "Xichang, China", lat: 28.246, lon: 102.026, tz: "Asia/Shanghai" },
  { key: "taiyuan", cn: "太原卫星发射中心", en: "Taiyuan, China", lat: 38.849, lon: 111.608, tz: "Asia/Shanghai" },
  { key: "ksc", cn: "肯尼迪航天中心", en: "Kennedy Space Center, USA", lat: 28.5729, lon: -80.649, tz: "America/New_York" },
  { key: "ccsfs", cn: "卡纳维拉尔角太空军基地", en: "Cape Canaveral SFS, USA", lat: 28.4889, lon: -80.5778, tz: "America/New_York" },
  { key: "vafb", cn: "范登堡太空军基地", en: "Vandenberg SFB, USA", lat: 34.632, lon: -120.611, tz: "America/Los_Angeles" },
  { key: "starbase", cn: "得克萨斯星舰基地", en: "Starbase, Texas, USA", lat: 25.997, lon: -97.156, tz: "America/Chicago" },
  { key: "kourou", cn: "圭亚那航天中心", en: "Guiana Space Centre", lat: 5.236, lon: -52.768, tz: "America/Cayenne" },
  { key: "baikonur", cn: "拜科努尔航天发射场", en: "Baikonur Cosmodrome", lat: 45.965, lon: 63.305, tz: "Asia/Almaty" },
  { key: "tanegashima", cn: "种子岛宇宙中心", en: "Tanegashima, Japan", lat: 30.4, lon: 130.97, tz: "Asia/Tokyo" },
  { key: "sriharikota", cn: "萨迪什·达万航天中心", en: "Satish Dhawan, India", lat: 13.72, lon: 80.23, tz: "Asia/Kolkata" },
  { key: "mahia", cn: "马希亚半岛发射场", en: "Mahia Peninsula, NZ", lat: -39.26, lon: 177.86, tz: "Pacific/Auckland" },
  { key: "wallops", cn: "沃洛普斯飞行设施", en: "Wallops Flight Facility, USA", lat: 37.94, lon: -75.466, tz: "America/New_York" },
];

const R_EARTH_KM = 6371;
const DEG = Math.PI / 180;

function kmBetween(a, b) {
  const dLat = (b.lat - a.lat) * DEG;
  const dLon = (b.lon - a.lon) * DEG;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

const state = {
  scope: "upcoming",
  filter: "all",
  tzMode: "site",
  items: [],
  sites: [],
  siteKey: null,
  selected: null,
  loading: false,
  feed: null,
  manual: null,
};

const el = {
  globe: document.getElementById("globe"),
  siteList: document.getElementById("siteList"),
  siteSub: document.getElementById("siteSub"),
  sitePanel: document.getElementById("sitePanel"),
  missionPanel: document.getElementById("missionPanel"),
  missionList: document.getElementById("missionList"),
  missionSource: document.getElementById("missionSource"),
  missionNote: document.getElementById("missionNote"),
  filters: document.getElementById("homeFilters"),
  detail: document.getElementById("missionDetail"),
  loading: document.getElementById("homeLoading"),
};

/* ------------------------------------------------------------------ Cesium */
let viewer = null;
let siteEntities = new Map();
let missionEntities = [];

/* 时间显示：随「当地 / 北京 / UTC」切换，并给出倒计时 */
function tzOf(m) {
  if (state.tzMode === "bj") return "Asia/Shanghai";
  if (state.tzMode === "utc") return "UTC";
  return m.tz || "UTC";
}

function clockParts(m) {
  const ms = Date.parse(m.net || "");
  if (!Number.isFinite(ms)) return { dateLabel: "--", timeLabel: "--" };
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("zh-CN", {
        timeZone: tzOf(m), month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hour12: false,
      }).formatToParts(new Date(ms))
        .filter((p) => p.type !== "literal")
        .map((p) => [p.type, p.value]),
    );
    return { dateLabel: `${parts.month}/${parts.day}`, timeLabel: `${parts.hour}:${parts.minute}` };
  } catch {
    return { dateLabel: "--", timeLabel: "--" };
  }
}

function countdownLabel(ms) {
  if (!Number.isFinite(ms)) return "";
  const left = ms - Date.now();
  if (left <= 0) return "已起飞";
  const days = Math.floor(left / 86400000);
  const hours = Math.floor((left % 86400000) / 3600000);
  const mins = Math.floor((left % 3600000) / 60000);
  if (days > 0) return `T-${days}天${hours}时`;
  if (hours > 0) return `T-${hours}时${mins}分`;
  return `T-${mins}分`;
}

/* 发射窗口：由关联航警的有效时段反推（UTC） */
function windowLabel(notices) {
  const starts = [];
  const ends = [];
  for (const n of notices) {
    const s = Date.parse(n.start || "");
    const e = Date.parse(n.end || "");
    if (Number.isFinite(s)) starts.push(s);
    if (Number.isFinite(e)) ends.push(e);
  }
  if (!starts.length) return "";
  const fmt = (ms) => new Intl.DateTimeFormat("zh-CN", {
    timeZone: "UTC", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(ms));
  const from = fmt(Math.min(...starts));
  const to = ends.length ? fmt(Math.max(...ends)) : "—";
  return `${from}–${to}Z`;
}

function boot() {
  const probe = document.createElement("canvas");
  const webgl2 = !!probe.getContext("webgl2");
  if (!webgl2) {
    // 没有 WebGL2 时仍保留发射场与任务列表，不让整页不可用
    const tip = document.createElement("div");
    tip.className = "globe-fallback";
    tip.innerHTML = "<b>当前浏览器未提供 WebGL2</b><span>地图无法渲染，发射场与任务列表仍可使用</span>";
    el.globe.appendChild(tip);
    startLists();
    setTimeout(() => el.loading.classList.add("hidden"), 500);
    return;
  }
  viewer = new Cesium.Viewer("globe", {
    animation: false,
    baseLayerPicker: false,
    fullscreenButton: false,
    geocoder: false,
    homeButton: false,
    infoBox: false,
    sceneModePicker: false,
    selectionIndicator: false,
    timeline: false,
    navigationHelpButton: false,
    vrButton: false,
    baseLayer: false,
    terrainProvider: new Cesium.EllipsoidTerrainProvider(),
    skyBox: false,
    skyAtmosphere: false,
    scene3DOnly: true,
    requestRenderMode: false,
  });

  const scene = viewer.scene;
  scene.backgroundColor = Cesium.Color.fromCssColorString("#04070b");
  scene.globe.baseColor = Cesium.Color.fromCssColorString("#0a1418");
  scene.globe.showGroundAtmosphere = true;
  scene.globe.enableLighting = true;
  scene.globe.dynamicAtmosphereLighting = false;
  scene.screenSpaceCameraController.minimumZoomDistance = 200000;
  scene.screenSpaceCameraController.maximumZoomDistance = 60000000;
  scene.globe.maximumScreenSpaceError = 1.5;
  scene.globe.tileCacheSize = 1000;
  scene.globe.preloadSiblings = true;
  scene.fog.enabled = false;

  createImageryProvider()
    .then((provider) => {
      viewer.imageryLayers.addImageryProvider(provider);
    })
    .catch((err) => console.warn("[home] imagery unavailable", err));

  viewer.camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(105, 16, 20000000),
    orientation: { heading: 0, pitch: Cesium.Math.toRadians(-90), roll: 0 },
  });

  const handler = new Cesium.ScreenSpaceEventHandler(scene.canvas);
  handler.setInputAction((movement) => {
    const picked = scene.pick(movement.position)?.id;
    if (picked?.feedClick) {
      const fc = picked.feedClick;
      if (fc.missionId) {
        const m = state.items.find((x) => String(x.id) === String(fc.missionId));
        // 打开任务卡，并把相机取景到「发射场 + 关联航警」，方向线随之出现
        if (m) selectMission(m);
        return;
      }
      // 未关联任务的航警：取景到该航警范围
      if (fc.rect) flyToDegrees(fc.rect.west, fc.rect.south, fc.rect.east, fc.rect.north, 0.8);
      return;
    }
    if (picked?.siteKey) {
      selectSite(picked.siteKey === state.siteKey ? null : picked.siteKey);
      return;
    }
    if (picked?.missionId) {
      const m = state.items.find((x) => x.id === picked.missionId);
      if (m) selectMission(m);
    }
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

  startLists();

  loadRocketFeed()
    .then((feed) => {
      state.feed = feed;
      drawFeedNotices();
    })
    .catch(() => {});
  scheduleFeedRefresh();
  // 倒计时每分钟刷一次（只重算文字，不动相机）
  setInterval(() => {
    renderMissions();
    if (state.selected) selectMission(state.selected, { fly: false });
  }, 60000);

  const started = performance.now();
  const wait = setInterval(() => {
    if (scene.globe.tilesLoaded || performance.now() - started > 7000) {
      clearInterval(wait);
      el.loading.classList.add("hidden");
    }
  }, 200);
}

/* 地图不可用时也能先渲染列表 */
function startLists() {
  renderSites();
  selectSite(null, { fly: false });
  loadScope(false);
  initNotamPaste();
}

/* -------------------------------------------------------------- site layer */
function rebuildSites() {
  const groups = SITES.map((s) => ({ ...s, missions: [] }));
  for (const m of state.items) {
    let nearest = null;
    let best = Infinity;
    for (const g of groups) {
      const d = kmBetween(g, { lat: Number(m.lat), lon: Number(m.lon) });
      if (d < best) {
        best = d;
        nearest = g;
      }
    }
    if (nearest && best <= 400) {
      nearest.missions.push(m);
      continue;
    }
    const key = `x:${Number(m.lat).toFixed(2)},${Number(m.lon).toFixed(2)}`;
    let extra = groups.find((g) => g.key === key);
    if (!extra) {
      extra = {
        key,
        cn: m.siteCn || m.site || "发射场",
        en: m.site || "",
        lat: Number(m.lat),
        lon: Number(m.lon),
        tz: m.tz,
        missions: [],
      };
      groups.push(extra);
    }
    extra.missions.push(m);
  }
  state.sites = groups;
}

function renderSites() {
  rebuildSites();
  const sorted = [...state.sites].sort((a, b) => b.missions.length - a.missions.length || a.cn.localeCompare(b.cn));
  el.siteList.innerHTML = "";
  for (const s of sorted) {
    const li = document.createElement("li");
    li.className = "site-item" + (s.key === state.siteKey ? " active" : "");
    li.innerHTML = `
      <span class="site-dot"></span>
      <span class="site-name">${s.cn}<small>${s.en || ""}</small></span>
      <span class="site-count">${s.missions.length || "—"}</span>`;
    li.addEventListener("click", () => selectSite(s.key === state.siteKey ? null : s.key));
    el.siteList.appendChild(li);
  }
  drawSiteMarkers();
}

function drawSiteMarkers() {
  if (!viewer) return;
  for (const entity of siteEntities.values()) viewer.entities.remove(entity);
  siteEntities = new Map();
  for (const s of state.sites) {
    const active = s.key === state.siteKey;
    const count = s.missions.length;
    const entity = viewer.entities.add({
      position: Cesium.Cartesian3.fromDegrees(s.lon, s.lat, 0),
      point: {
        pixelSize: active ? 11 : count ? 7 : 5,
        color: Cesium.Color.fromCssColorString(active ? "#6fd6f2" : count ? "#ffb25a" : "rgba(255,178,90,0.45)"),
        outlineColor: Cesium.Color.fromCssColorString("#04121a"),
        outlineWidth: 1.6,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: 0,
      },
      label: count || active ? {
        text: `${s.cn}${count ? ` · ${count}` : ""}`,
        font: "600 10px ui-monospace, SFMono-Regular, Menlo, monospace",
        fillColor: Cesium.Color.fromCssColorString(active ? "#cdefff" : "#ffd7a8"),
        showBackground: true,
        backgroundColor: Cesium.Color.fromCssColorString("#0b0906").withAlpha(0.72),
        pixelOffset: new Cesium.Cartesian2(0, -16),
        scale: 0.9,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: 0,
        // 全球总览时隐藏地名，放大后出现，保持地球干净
        distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, active ? 32000000 : 9000000),
      } : undefined,
    });
    entity.siteKey = s.key;
    siteEntities.set(s.key, entity);
  }
}

function drawMissionMarkers() {
  if (!viewer) return;
  for (const entity of missionEntities) viewer.entities.remove(entity);
  missionEntities = [];
  if (!state.siteKey) return;
  const site = state.sites.find((s) => s.key === state.siteKey);
  if (!site) return;
  for (const m of site.missions) {
    const hist = m.historical || Date.parse(m.net) < Date.now() - 3600 * 1000;
    const entity = viewer.entities.add({
      position: Cesium.Cartesian3.fromDegrees(Number(m.lon), Number(m.lat), 0),
      point: {
        pixelSize: m.id === state.selected?.id ? 9 : 6,
        color: Cesium.Color.fromCssColorString(hist ? "#93a6b2" : launchTier(Date.parse(m.net || "")).fill),
        outlineColor: Cesium.Color.fromCssColorString("#04121a"),
        outlineWidth: 1.2,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: 0,
      },
    });
    entity.missionId = m.id;
    missionEntities.push(entity);
  }
}

function updateSiteSub() {
  const site = state.sites.find((s) => s.key === state.siteKey);
  el.siteSub.textContent = site
    ? `${site.cn}${site.missions.length ? ` · ${site.missions.length} 个任务` : " · 暂无任务数据"}`
    : state.items.length
      ? `全部发射场 · ${state.items.length} 个任务`
      : "选择一个发射场，查看该场区的任务";
}

function selectSite(key, opts = {}) {
  state.siteKey = key;
  const site = state.sites.find((s) => s.key === key);
  updateSiteSub();
  if (viewer && site && opts.fly !== false) {
    viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(site.lon, site.lat, 1800000),
      orientation: { heading: 0, pitch: Cesium.Math.toRadians(-72), roll: 0 },
      duration: 1.5,
    });
  }
  renderSites();
  renderMissions();
  drawMissionMarkers();
}

/* ------------------------------------------------------------ mission list */
async function loadScope(force) {
  if (state.loading) return;
  state.loading = true;
  const historical = state.scope === "previous";
  el.missionList.innerHTML = `<li class="mission-empty">${historical ? "正在接入 LL2 近一年历史任务库（首次约 10 秒）…" : "正在接入 LL2 任务库…"}</li>`;
  el.missionSource.textContent = "连接中…";
  try {
    if (force) {
      try {
        sessionStorage.removeItem(historical ? "ll2.previous.v2" : "ll2.upcoming.v5");
      } catch {}
    }
    state.items = await loadMissions(state.scope);
    el.missionSource.textContent = historical ? "LL2 2.3.0 · 近一年" : "LL2 2.3.0 · 实时";
    el.missionNote.textContent = historical
      ? `数据：LL2 近一年历史发射记录（${state.items.length} 条）；点击任务可重放当时的发射仿真。`
      : "数据：The Space Devs Launch Library 2；点击场地或任务，进入对应独立板块。";
  } catch (err) {
    state.items = FALLBACK_MISSIONS.map((m) => ({ ...m }));
    el.missionSource.textContent = "离线样例";
    el.missionNote.textContent = `LL2 任务库暂不可用（${String(err.message || err)}），展示内置样例任务；进入板块仍会按任务参数重建场景。`;
  }
  state.loading = false;
  renderSites();
  updateSiteSub();
  renderMissions();
  drawMissionMarkers();
  drawFeedNotices();
}

function siteOf(m) {
  return state.sites.find((s) => s.missions.some((x) => x.id === m.id)) || null;
}

/* ----------------------------------------------------- 真实航警（红色区画）
 * data/rocket_feed.json 中的航警多边形/圆域画到地球；能关联到任务时，
 * 点击航警区即打开对应任务的详情卡。 */
let feedEntities = [];
const FEED_KIND_CN = { NOTAM: "航警", FAA_TFR: "FAA TFR", MSI: "航海通告" };

/* ------------------------------------------------- 手动录入航警（源站缺条兜底）
 * 中国境内发射航警（ZLHW / ZBPE 等）目前没有稳定可达的一手源，允许直接粘贴
 * NOTAM 原文：浏览器本地解析坐标链并绘制，保存在 localStorage 里。 */
const MANUAL_KEY = "orbitarc.manual.notams.v1";
const MANUAL_PATTERNS = [
  // 28.5N 080.5W 之类：数字在前、半球字母在后
  { re: /(\d{2})(\d{2})(\d{2})([NS])\s*[/, -]*\s*(\d{3})(\d{2})(\d{2})([EW])/g, order: "suffix" },
  // 中国写法：N380200E1072900（半球字母在前）
  { re: /([NS])(\d{2})(\d{2})(\d{2})\s*[/, -]*\s*([EW])(\d{3})(\d{2})(\d{2})/g, order: "prefix" },
];

function dmsToDeg(deg, minute, sec, hemi) {
  const value = Number(deg) + Number(minute) / 60 + Number(sec) / 3600;
  if (!Number.isFinite(value)) return NaN;
  return hemi === "S" || hemi === "W" ? -value : value;
}

/* 从 NOTAM 正文里抓坐标链，返回 [纬度, 经度] 顶点（与采集脚本口径一致） */
function parseManualRing(text) {
  const src = String(text || "").toUpperCase();
  for (const { re, order } of MANUAL_PATTERNS) {
    re.lastIndex = 0;
    const pts = [];
    let m;
    while ((m = re.exec(src))) {
      const a = m.slice(1);
      const lat = order === "suffix" ? dmsToDeg(a[0], a[1], a[2], a[3]) : dmsToDeg(a[1], a[2], a[3], a[0]);
      const lon = order === "suffix" ? dmsToDeg(a[4], a[5], a[6], a[7]) : dmsToDeg(a[5], a[6], a[7], a[4]);
      if (Number.isFinite(lat) && Number.isFinite(lon)) pts.push([lat, lon]);
    }
    const cleaned = pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);
    if (cleaned.length >= 3) return cleaned;
  }
  return null;
}

/* B)YYMMDDHHMM C)YYMMDDHHMM 时间窗 → ISO UTC */
function parseManualWindow(text) {
  const m = /B\)\s*(\d{10})\s*C\)\s*(\d{10}|PERM|EST)/i.exec(String(text || ""));
  if (!m) return { start: null, end: null };
  const stamp = (s) => {
    if (!/^\d{10}$/.test(s)) return null;
    const iso = `20${s.slice(0, 2)}-${s.slice(2, 4)}-${s.slice(4, 6)}T${s.slice(6, 8)}:${s.slice(8, 10)}:00Z`;
    return Number.isFinite(Date.parse(iso)) ? iso : null;
  };
  const end = /^\d{10}$/.test(m[2])
    ? stamp(m[2])
    : new Date(Date.now() + 365 * 86400000).toISOString().replace(/\.\d{3}Z$/, "Z");
  return { start: stamp(m[1]), end };
}

function manualNotices() {
  if (!Array.isArray(state.manual)) {
    try {
      const saved = JSON.parse(localStorage.getItem(MANUAL_KEY) || "[]");
      state.manual = Array.isArray(saved) ? saved : [];
    } catch {
      state.manual = [];
    }
  }
  return state.manual;
}

function saveManual() {
  try {
    localStorage.setItem(MANUAL_KEY, JSON.stringify(state.manual || []));
  } catch {
    /* 隐私模式下写不进去也不影响本次绘制 */
  }
}

/* 手动航警就近挂到一条任务上：时间窗重叠 + 3000 km 以内 */
function linkManual(n) {
  let best = null;
  let bestD = Infinity;
  const start = Date.parse(n.start || "");
  const end = Date.parse(n.end || "");
  for (const m of state.items) {
    const net = Date.parse(m.net || "");
    if (Number.isFinite(start) && Number.isFinite(net)) {
      const lo = start - 3 * 3600e3;
      const hi = (Number.isFinite(end) ? end : start) + 3 * 3600e3;
      if (net < lo || net > hi) continue;
    }
    const d = noticeDistanceKm(n, [Number(m.lon), Number(m.lat)]);
    if (d < bestD) {
      bestD = d;
      best = m;
    }
  }
  return bestD <= 3000 ? best : null;
}

function initNotamPaste() {
  const btn = document.getElementById("btnNotamPaste");
  const panel = document.getElementById("notamPaste");
  const text = document.getElementById("npText");
  const msg = document.getElementById("npMsg");
  if (!btn || !panel || !text || !msg) return;
  const toggle = (open) => {
    panel.hidden = !open;
    if (open) text.focus();
  };
  btn.addEventListener("click", () => toggle(panel.hidden));
  document.getElementById("npClose")?.addEventListener("click", () => toggle(false));
  document.getElementById("npDraw")?.addEventListener("click", () => {
    const raw = text.value.trim();
    if (!raw) {
      msg.textContent = "先粘贴 NOTAM 原文";
      return;
    }
    const ring = parseManualRing(raw);
    if (!ring) {
      msg.textContent = "没解析到 3 个以上坐标点，需要 N380200E1072900 这类写法";
      return;
    }
    const idm = /([A-Z]\d{3,4}\/\d{2})\s*NOTAM/i.exec(raw.toUpperCase()) || /([A-Z]\d{3,4}\/\d{2})/.exec(raw.toUpperCase());
    const win = parseManualWindow(raw);
    const notice = {
      id: `manual:${idm ? idm[1] : Date.now()}`,
      notice_id: idm ? idm[1] : "手动航警",
      manual: true, kind: "NOTAM", source: "手动录入",
      start: win.start, end: win.end, rings: [ring], raw: raw.slice(0, 2000),
    };
    state.manual = manualNotices().filter((x) => x.id !== notice.id).concat([notice]);
    saveManual();
    drawFeedNotices();
    const rect = noticeRect(notice);
    if (rect) flyToDegrees(rect.west, rect.south, rect.east, rect.north, 1.2);
    msg.textContent = `已绘制 ${notice.notice_id} · ${ring.length} 个顶点`;
  });
  document.getElementById("npClear")?.addEventListener("click", () => {
    state.manual = [];
    saveManual();
    drawFeedNotices();
    msg.textContent = "已清空手动录入的航警";
  });
  if (manualNotices().length) drawFeedNotices();
}

/* 采集脚本输出的 ring 顶点是 [纬度, 经度]；这里统一转成 [经度, 纬度] */
function ringToLonLat(ring) {
  const out = [];
  for (const p of ring || []) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const lat = Number(p[0]);
    const lon = Number(p[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    out.push([lon, lat]);
  }
  return out;
}

const LAUNCH_HAZARD_RE = /SPACE OPS|ROCKET|DANGER AREA|DEBRIS|LAUNCH|AEROSPACE|FALL AREA|AREA WARNING|SEPARATION|SPLASHDOWN/i;
const NOT_HAZARD_Q = /^Q(OBCE|PICH|PIAU|PIXX|RT|FA|MR|MD|MN)/i;

/* 是否属于「发射相关」航警：FAA 太空行动 TFR，或 Q 码/正文明确是危险区、
 * 航天活动区；塔吊障碍（QOBCE）、进近程序（QPIAU）等一律排除。 */
function isLaunchHazard(n) {
  const raw = String(n.raw || "");
  if (LAUNCH_HAZARD_RE.test(raw)) return true;
  const q = String(n.qcode || "");
  if (NOT_HAZARD_Q.test(q)) return false;
  return /^QW/i.test(q);
}

function hasGeometry(n) {
  return (Array.isArray(n.rings) && n.rings.length > 0)
    || (Number.isFinite(Number(n.lon)) && Number.isFinite(Number(n.lat)) && Number(n.radius_nm) > 0);
}

/* 匹配可信度：FAA TFR 是发射场周边太空行动禁飞区（通常 <100 nm），
 * 距离过远说明是采集脚本按时间窗硬凑的误配，直接剔除。 */
function credibleMatch(n, m) {
  if (!m) return false;
  const d = noticeDistanceKm(n, [Number(m.lon), Number(m.lat)]);
  if (!Number.isFinite(d)) return true;
  const limit = String(n.kind || "").toUpperCase() === "FAA_TFR" ? 400 : 6000;
  return d <= limit;
}

function missionForNotice(n) {
  if (!hasGeometry(n)) return null;  // 关联由采集器按时间窗 + 射向判定，前端不再用关键词二次过滤
  if (!Array.isArray(n.matched_launch_ids)) return null;
  for (const id of n.matched_launch_ids) {
    const m = state.items.find((x) => String(x.id) === String(id));
    if (m && credibleMatch(n, m)) return m;
  }
  return null;
}

function noticesForMission(m) {
  if (!m) return [];
  const now = Date.now();
  const rows = (state.feed?.notices || []).filter((n) => {
    if (!hasGeometry(n)) return false;
    if (!Array.isArray(n.matched_launch_ids) || !n.matched_launch_ids.map(String).includes(String(m.id))) return false;
    const end = Date.parse(n.end || "");
    if (Number.isFinite(end) && end < now) return false;
    return credibleMatch(n, m);
  });
  // 一条发射只有一个主方向：得分最高者；同分取距发射场最远的那块（航区末端）
  const pad = [Number(m.lon), Number(m.lat)];
  rows.sort((a, b) => {
    const sa = Number(a.match_score) || 0;
    const sb = Number(b.match_score) || 0;
    if (sb !== sa) return sb - sa;
    const da = noticeDistanceKm(a, pad);
    const db = noticeDistanceKm(b, pad);
    return db - da;
  });
  return rows;
}

/* 任务 → 有效航警条数，列表渲染时只扫一遍 feed */
function noticeCountMap() {
  const map = new Map();
  const now = Date.now();
  for (const n of state.feed?.notices || []) {
    if (!hasGeometry(n) || !Array.isArray(n.matched_launch_ids)) continue;
    const end = Date.parse(n.end || "");
    if (Number.isFinite(end) && end < now) continue;
    for (const id of n.matched_launch_ids) {
      const key = String(id);
      map.set(key, (map.get(key) || 0) + 1);
    }
  }
  return map;
}

function noticeCentroid(n) {
  const pts = [];
  for (const ring of n.rings || []) for (const p of ringToLonLat(ring)) pts.push(p);
  if (pts.length) {
    return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
  }
  if (Number.isFinite(Number(n.lon)) && Number.isFinite(Number(n.lat))) return [Number(n.lon), Number(n.lat)];
  return null;
}

function noticeDistanceKm(n, pad) {
  const c = noticeCentroid(n);
  if (!c || !pad) return Infinity;
  return kmBetween({ lat: pad[1], lon: pad[0] }, { lat: c[1], lon: c[0] });
}

/* 航警几何的外接矩形（度），用于点击后取景 */
function noticeRect(n) {
  const pts = [];
  if (Array.isArray(n.rings) && n.rings.length) {
    for (const ring of n.rings) for (const p of ringToLonLat(ring)) pts.push(p);
  } else if (Number.isFinite(Number(n.lon)) && Number.isFinite(Number(n.lat)) && Number(n.radius_nm) > 0) {
    const rLat = (Number(n.radius_nm) * 1852) / 111000;
    const rLon = rLat / Math.max(0.2, Math.cos((Number(n.lat) * Math.PI) / 180));
    pts.push([Number(n.lon) - rLon, Number(n.lat) - rLat], [Number(n.lon) + rLon, Number(n.lat) + rLat]);
  }
  if (!pts.length) return null;
  const lons = pts.map((p) => p[0]);
  const lats = pts.map((p) => p[1]);
  return {
    west: Math.min(...lons), east: Math.max(...lons),
    south: Math.min(...lats), north: Math.max(...lats),
  };
}

/* 沿大圆插值（高度抬高，避免长距离直线穿地）
 * 参考站那条青色虚线箭头就是这么画的。 */
function arcPositions(fromLonLat, toLonLat, height = 30000, steps = 96, endHeight = height) {
  const [lon1, lat1] = fromLonLat;
  const [lon2, lat2] = toLonLat;
  const toRad = Math.PI / 180;
  const p1 = { lat: lat1 * toRad, lon: lon1 * toRad };
  const p2 = { lat: lat2 * toRad, lon: lon2 * toRad };
  const d = 2 * Math.asin(Math.sqrt(
    Math.sin((p2.lat - p1.lat) / 2) ** 2
    + Math.cos(p1.lat) * Math.cos(p2.lat) * Math.sin((p2.lon - p1.lon) / 2) ** 2,
  ));
  const pts = [];
  if (!Number.isFinite(d) || d < 1e-9) {
    return Cesium.Cartesian3.fromDegreesArrayHeights([lon1, lat1, height, lon2, lat2, height]);
  }
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const A = Math.sin((1 - f) * d) / Math.sin(d);
    const B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(p1.lat) * Math.cos(p1.lon) + B * Math.cos(p2.lat) * Math.cos(p2.lon);
    const y = A * Math.cos(p1.lat) * Math.sin(p1.lon) + B * Math.cos(p2.lat) * Math.sin(p2.lon);
    const z = A * Math.sin(p1.lat) + B * Math.sin(p2.lat);
    const lat = Math.atan2(z, Math.hypot(x, y)) / toRad;
    const lon = Math.atan2(y, x) / toRad;
    pts.push(lon, lat, height + (endHeight - height) * f);
  }
  return Cesium.Cartesian3.fromDegreesArrayHeights(pts);
}

/* 起点沿方位角前推 distKm，返回 [lon, lat] */
function greatCircleDestination(lat, lon, bearingDeg, distKm) {
  const toRad = Math.PI / 180;
  const d = distKm / 6371;
  const b = bearingDeg * toRad;
  const p1 = lat * toRad;
  const l1 = lon * toRad;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(
    Math.sin(b) * Math.sin(d) * Math.cos(p1),
    Math.cos(d) - Math.sin(p1) * Math.sin(p2),
  );
  return [((l2 / toRad + 540) % 360) - 180, p2 / toRad];
}

function bearingDeg(lon1, lat1, lon2, lat2) {
  const toRad = Math.PI / 180;
  const p1 = lat1 * toRad;
  const p2 = lat2 * toRad;
  const dl = (lon2 - lon1) * toRad;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return ((Math.atan2(y, x) / toRad) + 360) % 360;
}

function groundKm(lon1, lat1, lon2, lat2) {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/* 入轨高度（km）：按轨道类型给一个典型值 */
const ORBIT_ALT_KM = {
  LEO: 400, ISS: 420, SSO: 500, PO: 600, POLAR: 600,
  GTO: 250, GEO: 35786, MEO: 20000, HEO: 500, TLI: 250, LUNAR: 250, SUBORBITAL: 150,
};

/* 轨道地面轨迹：过入轨点、倾角为 incDeg 的整条大圆（取 ±spanDeg） */
function orbitTrackPositions(lat0, lon0, incDeg, altM, spanDeg = 70) {
  const toRad = Math.PI / 180;
  const i = Math.max(0.5, Math.min(179.5, incDeg)) * toRad;
  const sinI = Math.sin(i);
  if (Math.abs(sinI) < 1e-6) return null;
  const ratio = Math.max(-1, Math.min(1, Math.sin(lat0 * toRad) / sinI));
  const u0 = Math.asin(ratio);
  const nodeLon = lon0 * toRad - Math.atan2(Math.cos(i) * Math.sin(u0), Math.cos(u0));
  const pts = [];
  const steps = 72;
  const span = spanDeg * toRad;
  for (let k = 0; k <= steps; k++) {
    const u = u0 - span + (2 * span * k) / steps;
    const lat = Math.asin(sinI * Math.sin(u));
    const lon = nodeLon + Math.atan2(Math.cos(i) * Math.sin(u), Math.cos(u));
    pts.push(((lon / toRad + 540) % 360) - 180, lat / toRad, altM);
  }
  return Cesium.Cartesian3.fromDegreesArrayHeights(pts);
}

/* 发射方向指示线：发射场 → 主航警区，单条虚线 + 箭头 */
let missionDirEntities = [];
function drawMissionDirection(m, notices) {
  for (const ent of missionDirEntities) viewer.entities.remove(ent);
  missionDirEntities = [];
  if (!viewer || !m || !notices?.length) return;
  if (!Number.isFinite(Number(m.lon)) || !Number.isFinite(Number(m.lat))) return;
  const primary = notices[0];
  const c = primary ? noticeCentroid(primary) : null;
  if (!c) return;
  const padLon = Number(m.lon);
  const padLat = Number(m.lat);
  const add = (options) => {
    const ent = viewer.entities.add(options);
    missionDirEntities.push(ent);
    return ent;
  };
  const dirColor = launchTier(Date.parse(m.net || "")).line;
  const dirFill = launchTier(Date.parse(m.net || "")).fill;
  const color = Cesium.Color.fromCssColorString(dirColor);

  // 1) 发射场 → 主落区：贴地的射向走廊
  const corridor = arcPositions([padLon, padLat], c);
  add({
    polyline: {
      positions: corridor,
      width: 2.5,
      material: new Cesium.PolylineDashMaterialProperty({ color, dashLength: 16 }),
    },
  });

  // 2) 落区之外继续沿同一方位爬升到入轨点，再画出该任务的轨道
  const orbitKey = String(m.orbit || "").toUpperCase().replace(/[^A-Z]/g, "");
  const altKm = ORBIT_ALT_KM[orbitKey] ?? 400;
  const bearing = bearingDeg(padLon, padLat, c[0], c[1]);
  const toHazardKm = groundKm(padLon, padLat, c[0], c[1]);
  const insertKm = Math.min(6000, Math.max(toHazardKm * 1.45, 900));
  const insert = greatCircleDestination(padLat, padLon, bearing, insertKm);
  const ascent = arcPositions(c, insert, 30000, 48, altKm * 1000);
  add({
    polyline: {
      positions: ascent,
      width: 2,
      material: new Cesium.PolylineDashMaterialProperty({ color, dashLength: 24, dashPattern: 96 }),
    },
  });

  const inc = orbitInclination(m);
  const track = orbitTrackPositions(insert[1], insert[0], inc, altKm * 1000);
  if (track) {
    add({
      polyline: {
        positions: track,
        width: 1.6,
        material: Cesium.Color.fromCssColorString(dirFill).withAlpha(0.75),
      },
    });
  }

  // 箭头：在入轨点指向飞行方向
  const head = ascent.slice(Math.max(0, ascent.length - 8));
  add({
    polyline: {
      positions: head,
      width: 14,
      material: new Cesium.PolylineArrowMaterialProperty(color),
    },
  });
  // 入轨点标记
  add({
    name: `${m.nameCn || m.name} 入轨点`,
    position: Cesium.Cartesian3.fromDegrees(insert[0], insert[1], altKm * 1000),
    point: {
      pixelSize: 6,
      color: Cesium.Color.fromCssColorString(dirFill),
      outlineColor: Cesium.Color.fromCssColorString("#04121a"),
      outlineWidth: 1.2,
      disableDepthTestDistance: 0,
    },
  });
}

/* 航警/任务按「距发射还有多久」分档配色：越近越红，越远越冷 */
const TIME_TIERS = [
  { max: 24 * 3600e3, fill: "#ff4d3d", line: "#ff9c90", label: "24h 内" },
  { max: 72 * 3600e3, fill: "#ff9f45", line: "#ffc585", label: "3 天内" },
  { max: 7 * 86400e3, fill: "#ffd75a", line: "#ffe89a", label: "7 天内" },
  { max: 30 * 86400e3, fill: "#5fd0a8", line: "#9ce8c8", label: "30 天内" },
  { max: Infinity, fill: "#8fb0c8", line: "#c2d6e6", label: "30 天外" },
];
const FAR_TIER = TIME_TIERS[TIME_TIERS.length - 1];

function launchTier(netMs) {
  if (!Number.isFinite(netMs)) return FAR_TIER;
  const left = netMs - Date.now();
  if (left < 0) return TIME_TIERS[0];
  return TIME_TIERS.find((tier) => left <= tier.max) || FAR_TIER;
}

/* 相机取景：覆盖发射场与关联航警（留边距），或单独的航警矩形 */
function flyToDegrees(w, s, e, n, padDeg = 0.6) {
  if (!viewer) return;
  viewer.camera.flyTo({
    destination: Cesium.Rectangle.fromDegrees(
      Math.max(-179.9, w - padDeg), Math.max(-89.9, s - padDeg),
      Math.min(179.9, e + padDeg), Math.min(89.9, n + padDeg),
    ),
    duration: 1.4,
  });
}

/* 航警几何的近似尺度（km）：多边形取顶点到质心的最大距离，圆形取半径 */
function noticeExtentKm(n) {
  if (Array.isArray(n.rings) && n.rings.length) {
    const pts = [];
    for (const ring of n.rings) for (const p of ringToLonLat(ring)) pts.push(p);
    if (!pts.length) return 0;
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    return Math.max(...pts.map((p) => Math.hypot(p[0] - cx, p[1] - cy) * 111));
  }
  return Number(n.radius_nm) * 1.852;
}

/* 数据由 GitHub 每小时刷新：页面常驻时每 10 分钟静默重取，
 * 重新计算配色、方向线与列表徽标；切回标签页时也立即同步一次 */
const FEED_REFRESH_MS = 10 * 60 * 1000;
function scheduleFeedRefresh() {
  const run = async () => {
    try {
      const feed = await loadRocketFeed(15000, true);
      if (!feed?.notices?.length) return;
      state.feed = feed;
      drawFeedNotices();
      renderMissions();
      drawSiteMarkers();
      drawMissionMarkers();
      if (state.selected) selectMission(state.selected, { fly: false });
    } catch {}
  };
  setInterval(run, FEED_REFRESH_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") run();
  });
}

function drawFeedNotices() {
  if (!viewer) return;
  for (const entity of feedEntities) viewer.entities.remove(entity);
  feedEntities = [];
  const notices = [...(state.feed?.notices || []), ...manualNotices()];
  let linked = 0;
  let greyCount = 0;
  let dotCount = 0;
  for (const n of notices) {
    const manual = !!n.manual;
    // 已过期（历史）航警不再绘制；手动录入的始终保留
    if (!manual) {
      const endMs = Date.parse(n.end || "");
      if (Number.isFinite(endMs) && endMs < Date.now()) continue;
    }
    const mission = manual ? linkManual(n) : missionForNotice(n);
    const hazard = manual || isLaunchHazard(n);
    const rings = (Array.isArray(n.rings) ? n.rings : [])
      .map(ringToLonLat)
      .filter((ring) => ring.length >= 3);
    const isCircle = !rings.length
      && Number.isFinite(Number(n.lon)) && Number.isFinite(Number(n.lat)) && Number(n.radius_nm) > 0;
    const add = (options) => {
      const ent = viewer.entities.add(options);
      ent.feedClick = { noticeId: n.notice_id, missionId: mission ? mission.id : null, rect: noticeRect(n) };
      feedEntities.push(ent);
      return ent;
    };
    // 关联到任务的航警跟随该任务的「距发射时间」配色；无任务归属的保持中性灰蓝
    const fillCss = mission ? launchTier(Date.parse(mission.net || "")).fill : "#7d93ad";
    const lineCss = mission ? launchTier(Date.parse(mission.net || "")).line : "#a7c0d8";

    if (rings.length) {
      const ext = noticeExtentKm(n);
      // 几百米级的碎面（障碍物、临时小禁区）彻底丢弃；几十公里级的小面保留，
      // 但只在放大后出现，既不丢数据也不糊住全球视图
      if (!mission && !hazard && ext < 6) continue;
      const tiny = !mission && !hazard && ext < 30;
      if (mission) linked++;
      else greyCount++;
      const fillAlpha = mission ? 0.34 : ext > 800 ? 0.12 : 0.2;
      // 非任务航警在总览高度隐藏，放大后才出现：全球视图保持干净
      const nearOnly = mission
        ? undefined
        : new Cesium.DistanceDisplayCondition(0, tiny ? 2.6e6 : 1.5e7);
      for (const ll of rings) {
        // 高度抬 120 m：避免与椭球地表 z-fighting，同时不依赖地面分类
        //（某些移动端 GPU 的 ClassificationType.TERRAIN 会静默失败）
        const positions = Cesium.Cartesian3.fromDegreesArrayHeights(ll.flatMap(([lon, lat]) => [lon, lat, 120]));
        if (positions.length < 3) continue;
        add({
          name: n.notice_id,
          polygon: {
            hierarchy: new Cesium.PolygonHierarchy(positions),
            material: Cesium.Color.fromCssColorString(fillCss).withAlpha(fillAlpha),
            distanceDisplayCondition: nearOnly,
          },
          polyline: {
            positions: positions.concat([positions[0]]),
            width: mission ? 2.4 : 1.8,
            material: Cesium.Color.fromCssColorString(lineCss).withAlpha(mission ? 0.95 : 0.7),
            distanceDisplayCondition: nearOnly,
          },
        });
      }
      continue;
    }
    if (!isCircle) continue;

    if (mission) {
      // 关联任务的圆域（例如 FAA 太空行动 TFR）：画成实心面
      const radiusM = Math.max(1500, Number(n.radius_nm) * 1852);
      linked++;
      add({
        name: n.notice_id,
        position: Cesium.Cartesian3.fromDegrees(Number(n.lon), Number(n.lat), 120),
        ellipse: {
          semiMajorAxis: radiusM,
          semiMinorAxis: radiusM,
          height: 120,
          material: Cesium.Color.fromCssColorString(fillCss).withAlpha(0.3),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString(lineCss),
        },
      });
      continue;
    }
    // 没有关联任务的圆形通告：只放一个小蓝点，不画半径圆。
    // 机场周边 5 NM 的通告有几千条，画成圆环会把地球糊成白线球。
    if (!hazard) continue;
    dotCount++;
    add({
      name: `${n.notice_id} 航警`,
      position: Cesium.Cartesian3.fromDegrees(Number(n.lon), Number(n.lat), 0),
      point: {
        pixelSize: 5,
        color: Cesium.Color.fromCssColorString("#3fa9f5").withAlpha(0.85),
        outlineColor: Cesium.Color.fromCssColorString("#04121a"),
        outlineWidth: 1,
        disableDepthTestDistance: 0,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        scaleByDistance: new Cesium.NearFarScalar(1.5e7, 1.0, 6.0e7, 0.45),
      },
    });
  }
  const legend = document.querySelectorAll(".lg-notam-item");
  legend.forEach((node) => { node.hidden = linked === 0; });
  const legend2 = document.querySelector(".lg-notam-item2");
  if (legend2) legend2.hidden = !greyCount && !dotCount;
}

function visibleMissions() {
  const site = state.sites.find((s) => s.key === state.siteKey);
  let items = site ? site.missions : state.items;
  if (state.filter === "crewed") items = items.filter((m) => m.crewed || m.crewedReturn);
  else if (state.filter === "twilight") items = items.filter((m) => m.rocketCloud);
  return [...items].sort((a, b) => Date.parse(a.net) - Date.parse(b.net));
}

function renderMissions() {
  const cloudBtn = el.filters.querySelector('button[data-filter="twilight"]');
  if (cloudBtn) cloudBtn.textContent = `火箭云 ${state.items.filter((m) => m.rocketCloud).length}`;
  const items = visibleMissions();
  const notamCount = noticeCountMap();
  el.missionList.innerHTML = "";
  if (!items.length) {
    el.missionList.innerHTML = `<li class="mission-empty">${
      state.items.length ? "该筛选下暂无任务" : "任务库为空，请刷新或进入默认演示"
    }</li>`;
    return;
  }
  for (const m of items) {
    const lp = clockParts(m);
    const tzTag = state.tzMode === "bj" ? "北京" : state.tzMode === "utc" ? "UTC" : "当地";
    const li = document.createElement("li");
    li.className = "mission-item" + (m.id === state.selected?.id ? " active" : "");
    li.title = m.name;
    const nCount = notamCount.get(String(m.id)) || 0;
    // 与地球上的航警/任务点同色：按距发射时间分档
    li.style.setProperty("--mc", launchTier(Date.parse(m.net || "")).fill);
    const badges = [
      nCount ? `<span class="mi-badge notam">航警 ${nCount}</span>` : "",
      m.crewedReturn ? '<span class="mi-badge ret">载人返回</span>' : "",
      m.crewed ? '<span class="mi-badge crew">载人出发</span>' : "",
      m.rocketCloud ? '<span class="mi-badge cloud">火箭云</span>' : "",
    ].join("");
    const notamCell = m.crewedReturn
      ? '<span class="mi-notam">不适用</span>'
      : nCount
        ? `<span class="mi-notam has">航警 ${nCount} 条</span>`
        : '<span class="mi-notam">无航警</span>';
    li.innerHTML = `
      <div class="mi-top"><span class="mi-name">${m.nameCn || m.name}</span>${badges}</div>
      <div class="mi-meta">${m.rocketCn || "—"} · ${m.siteCn || m.site || "—"}</div>
      <div class="mi-foot">
        <span>${tzTag} ${lp.dateLabel} ${lp.timeLabel} · ${countdownLabel(Date.parse(m.net || ""))}</span>
        <span class="mi-orbit">${notamCell} · ${m.crewedReturn ? "返回" : m.orbitCn || ""}</span>
      </div>`;
    li.addEventListener("click", () => selectMission(m));
    el.missionList.appendChild(li);
  }
}

/* ------------------------------------------------------------ detail drawer */
function returnHref(m) {
  return `./return.html?${new URLSearchParams({
    name: m.nameCn || m.name,
    site: m.siteCn || m.site || "着陆场",
    lat: String(m.lat),
    lon: String(m.lon),
    net: m.net || "",
    tz: m.tz || "UTC",
    approx: m.landingApprox ? "1" : "0",
  }).toString()}`;
}

function selectMission(m, opts = {}) {
  state.selected = m;
  const lp = clockParts(m);
  const tzTag = state.tzMode === "bj" ? "北京" : state.tzMode === "utc" ? "UTC" : (m.tzLabel || m.tz || "UTC");
  const site = siteOf(m);
  const isReturn = !!m.crewedReturn;

  document.getElementById("mdKicker").textContent = isReturn
    ? "CREW RETURN · LL2 EVENT"
    : "MISSION · LAUNCH LIBRARY 2";
  document.getElementById("mdName").textContent = m.nameCn || m.name;
  document.getElementById("mdMeta").innerHTML = isReturn
    ? `着陆场 · ${m.siteCn || m.site || "—"}<i>·</i>${tzTag} ${lp.dateLabel} ${lp.timeLabel}<i>·</i>${countdownLabel(Date.parse(m.net || ""))}`
    : `${m.rocketCn || "运载火箭"}<i>·</i>${m.padCn || m.siteCn || "—"}<i>·</i>${tzTag} ${lp.dateLabel} ${lp.timeLabel}<i>·</i>${countdownLabel(Date.parse(m.net || ""))}`;

  const badges = [];
  if (m.faa) badges.push('<span class="mi-badge">FAA</span>');
  if (m.notamOnly) badges.push('<span class="mi-badge">航区推算</span>');
  if (m.rocketCloud) badges.push('<span class="mi-badge cloud">火箭云</span>');
  if (m.crewed) badges.push('<span class="mi-badge crew">载人出发</span>');
  if (m.crewedReturn) badges.push('<span class="mi-badge ret">载人返回</span>');
  if (m.familyCn) badges.push(`<span class="mi-badge">构型 · ${m.familyCn}</span>`);
  document.getElementById("mdBadges").innerHTML = badges.join("");

  const launch = document.getElementById("mdLaunch");
  const transit = document.getElementById("mdTransit");
  const ret = document.getElementById("mdReturn");
  const q = missionQuery(m);

  if (isReturn) {
    launch.classList.add("disabled");
    launch.removeAttribute("href");
    transit.classList.add("disabled");
    transit.removeAttribute("href");
    const hasCoord = Number.isFinite(Number(m.lat)) && Number.isFinite(Number(m.lon));
    ret.classList.toggle("disabled", !hasCoord);
    if (hasCoord) ret.href = returnHref(m);
    else ret.removeAttribute("href");
    document.getElementById("mdHint").textContent = hasCoord
      ? "载人返回板块：再入走廊、黑障、开伞与着陆全过程。"
      : "该返回事件的落点未公开，仅提供时间信息。";
  } else {
    launch.classList.remove("disabled");
    launch.href = `./launch.html?${q}`;
    transit.classList.remove("disabled");
    transit.href = `./transit.html?${q}`;
    ret.classList.add("disabled");
    ret.removeAttribute("href");
    document.getElementById("mdHint").textContent =
      "三个板块独立加载：发射仿真（全流程）、凌日凌月（机位穿越）、载人返回（需返回事件）。";
  }
  el.detail.hidden = false;
  document.body.classList.add("has-detail");
  renderMissions();
  drawMissionMarkers();

  // 关联航警：详情卡列出编号，并在地球上画「发射场 → 航警」方向线
  const notices = noticesForMission(m);
  const mdNotam = document.getElementById("mdNotam");
  if (mdNotam) {
    if (notices.length) {
      const primary = notices[0];
      const pId = primary.notice_id || primary.id;
      const d = noticeDistanceKm(primary, [Number(m.lon), Number(m.lat)]);
      const distTxt = Number.isFinite(d) ? `${Math.round(d)} km` : "—";
      const more = notices.length > 1 ? ` · 另 ${notices.length - 1} 条同向航警` : "";
      const win = windowLabel(notices);
      mdNotam.innerHTML = `<b>已关联航警（主方向）</b><span>${pId} · 距发射场 ${distTxt}${more}`
        + `${win ? `<i>·</i>通告窗口 ${win}` : ""}</span>`;
      mdNotam.hidden = false;
    } else {
      mdNotam.hidden = isReturn;
      mdNotam.innerHTML = isReturn
        ? ""
        : `<b>航天航警</b><span>未匹配到该任务的航警范围（数据源暂无此发次通告）</span>`;
    }
  }
  drawMissionDirection(m, notices);

  if (opts.fly === false) return;
  const target = site || m;
  if (viewer) {
    if (notices.length) {
      // 取景覆盖发射场与所有关联航警，方向线完整可见
      let w = Number(target.lon), e = Number(target.lon), s = Number(target.lat), n2 = Number(target.lat);
      for (const nt of notices) {
        const r = noticeRect(nt);
        if (!r) continue;
        w = Math.min(w, r.west); e = Math.max(e, r.east);
        s = Math.min(s, r.south); n2 = Math.max(n2, r.north);
      }
      flyToDegrees(w, s, e, n2, 1.2);
    } else {
      viewer.camera.flyTo({
        destination: Cesium.Cartesian3.fromDegrees(Number(target.lon), Number(target.lat), 900000),
        orientation: { heading: 0, pitch: Cesium.Math.toRadians(-62), roll: 0 },
        duration: 1.3,
      });
    }
  }
}

/* -------------------------------------------------------------------- wiring */
el.filters.addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  if (btn.dataset.scope) {
    if (state.scope === btn.dataset.scope) return;
    state.scope = btn.dataset.scope;
    state.filter = "all";
    [...el.filters.querySelectorAll("button[data-scope]")].forEach((b) => b.classList.toggle("active", b === btn));
    [...el.filters.querySelectorAll("button[data-filter]")].forEach((b) => b.classList.toggle("active", b.dataset.filter === "all"));
    state.selected = null;
    el.detail.hidden = true;
    document.body.classList.remove("has-detail");
    drawMissionDirection(null, []);
    loadScope(false);
    return;
  }
  if (btn.dataset.tz) {
    state.tzMode = btn.dataset.tz;
    [...el.filters.querySelectorAll("button[data-tz]")].forEach((b) => b.classList.toggle("active", b === btn));
    renderMissions();
    if (state.selected) selectMission(state.selected, { fly: false });
    return;
  }
  if (!btn.dataset.filter) return;
  state.filter = btn.dataset.filter;
  [...el.filters.querySelectorAll("button[data-filter]")].forEach((b) => b.classList.toggle("active", b === btn));
  renderMissions();
});

document.getElementById("btnRefresh")?.addEventListener("click", () => loadScope(true));
document.getElementById("mdClose")?.addEventListener("click", () => {
  el.detail.hidden = true;
  document.body.classList.remove("has-detail");
  state.selected = null;
  drawMissionDirection(null, []);
  renderMissions();
  drawMissionMarkers();
});
document.getElementById("btnDemo")?.addEventListener("click", () => {
  location.href = "./launch.html";
});

for (const [panel, btn] of [
  [el.sitePanel, document.getElementById("btnSiteCollapse")],
  [el.missionPanel, document.getElementById("btnMissionCollapse2")],
]) {
  btn?.addEventListener("click", () => {
    const collapsed = panel.classList.toggle("collapsed");
    btn.setAttribute("aria-expanded", String(!collapsed));
  });
}

/* 手机端默认折叠两侧面板，避免遮挡地图 */
if (window.innerWidth <= 760) {
  for (const [panel, btn] of [
    [el.sitePanel, document.getElementById("btnSiteCollapse")],
    [el.missionPanel, document.getElementById("btnMissionCollapse2")],
  ]) {
    panel.classList.add("collapsed");
    btn?.setAttribute("aria-expanded", "false");
  }
}

boot();
window.__home = { state, viewer: () => viewer };
