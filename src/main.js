/* Entry point: builds the Wenchang launch scene and runs the mission clock. */
import { SITE, MISSION } from "./config.js";
import { SkyRenderer } from "./sky.js";
import { createTerrainProvider, createImageryProvider, resolvePadHeight } from "./terrain.js?v=14";
import { buildMission, sunFactor } from "./trajectory.js";
import { Vehicle } from "./models.js";
import { Effects } from "./effects.js";
import { CameraDirector } from "./camera.js?v=9";
import { UI } from "./ui.js";
import { VoiceAnnouncer } from "./voice.js";
import { MissionBrowser, missionFromParams, localParts, applyMissionToSite, localCity, timeZoneLabel, sunElevationDeg, sunSubpoint } from "./missions.js?v=11";
import { azimuthForMission, deriveRangeInfo, resolveNotamMatch, loadRocketFeed, matchLaunchFeed } from "./notam.js?v=10";
import { Observer } from "./observer.js";
import { createTwilightBand } from "./twilight.js?v=11";
import { drawTransitBands, createTransitPreview, buildTransitKml, moonEcef } from "./transit.js?v=11";
import { fetchWeather, lightFactor, fogDensity } from "./weather.js";
import { ProceduralClouds } from "./clouds.js";
import { SightlineProfile } from "./profile.js";

const PRESETS = {
  dawn: 6.67,
  day: 12.0,
  golden: 17.55,
  dusk: 18.07,
  night: 21.0,
};

/* 独立板块：?view=transit 进入凌日凌月仿真 */
const VIEW_PARAMS = new URLSearchParams(location.search);
const TRANSIT_MODE = VIEW_PARAMS.get("view") === "transit";
if (TRANSIT_MODE) document.body.classList.add("transit-mode");

/* Target-orbit shapes per mission type. Circular orbits use an altitude;
 * transfer/high orbits use a perigee × apogee ellipse. */
const ORBIT_SPECS = {
  LEO: { kind: "circ", alt: 420, label: "近地轨道" },
  SSO: { kind: "circ", alt: 650, inc: 97.8, label: "太阳同步轨道" },
  PO: { kind: "circ", alt: 600, inc: 90, label: "极地轨道" },
  ISS: { kind: "circ", alt: 420, inc: 51.6, label: "国际空间站轨道" },
  MEO: { kind: "circ", alt: 20200, inc: 55, label: "中地球轨道" },
  GEO: { kind: "circ", alt: 35786, inc: 0.05, label: "地球同步轨道" },
  GTO: { kind: "ell", rp: 200, ra: 35786, label: "地球同步转移轨道" },
  HEO: { kind: "ell", rp: 500, ra: 39700, inc: 63.4, label: "高椭圆轨道" },
  LTO: { kind: "ell", rp: 200, ra: 384400, label: "地月转移轨道" },
  TLI: { kind: "ell", rp: 200, ra: 384400, label: "地月转移轨道" },
};

function launchInclination(latDeg, azDeg) {
  const phi = (latDeg * Math.PI) / 180;
  const inc = Math.acos(Math.max(-1, Math.min(1, Math.cos(phi) * Math.sin((azDeg * Math.PI) / 180)))) * 180 / Math.PI;
  return Math.max(inc, Math.abs(latDeg));
}

/* Builds an Earth-centred orbit ring that passes over the launch site. */
function buildOrbitLine(orbitType, lat, lon, azimuth) {
  const key = String(orbitType || "LEO").toUpperCase().replace(/[^A-Z]/g, "");
  if (key.includes("SUBORBITAL")) return null;
  const spec = ORBIT_SPECS[key] || ORBIT_SPECS.LEO;
  const RAD = Math.PI / 180;
  const R = 6371000;
  const incDeg = spec.inc ?? launchInclination(lat, azimuth);
  const inc = incDeg * RAD;
  const sinI = Math.sin(inc);
  const cosI = Math.cos(inc);

  let a = 0;
  let e = 0;
  let circAlt = 0;
  if (spec.kind === "ell") {
    const rp = R + spec.rp * 1000;
    const ra = R + spec.ra * 1000;
    a = (rp + ra) / 2;
    e = (ra - rp) / (ra + rp);
  } else {
    circAlt = spec.alt * 1000;
  }

  // argument of latitude where the orbit crosses the pad latitude
  let uSite = 0;
  if (Math.abs(sinI) > 1e-3) {
    const s = Math.sin(lat * RAD) / sinI;
    if (Math.abs(s) <= 1) uSite = Math.asin(s);
  }
  // shift the ascending node so the pad longitude lies on the orbit
  const lon0 = lon * RAD - Math.atan2(cosI * Math.sin(uSite), Math.cos(uSite));

  const N = 360;
  const positions = [];
  let bestLon = lon;
  let bestLat = lat;
  let bestH = 0;
  let bestScore = -Infinity;
  for (let i = 0; i <= N; i++) {
    const u = (i / N) * Math.PI * 2;
    const latR = Math.asin(Math.max(-1, Math.min(1, sinI * Math.sin(u))));
    const lonR = lon0 + Math.atan2(cosI * Math.sin(u), Math.cos(u));
    const r = e ? (a * (1 - e * e)) / (1 + e * Math.cos(u)) : R + circAlt;
    const h = Math.max(0, r - R);
    positions.push(Cesium.Cartesian3.fromRadians(lonR, latR, h));
    const score = e ? r : Math.abs(latR);
    if (score > bestScore) {
      bestScore = score;
      bestLon = lonR;
      bestLat = latR;
      bestH = h;
    }
  }

  const altText = spec.kind === "ell"
    ? `${spec.rp} × ${spec.ra} km`
    : `${Math.round(circAlt / 1000)} km`;
  return {
    positions,
    labelPos: Cesium.Cartesian3.fromRadians(bestLon, bestLat, bestH),
    text: `${spec.label} · ${altText} · ${incDeg.toFixed(1)}°`,
  };
}

const realMission = applyMissionToSite(missionFromParams());
const historicalMission = !!realMission
  && (!!realMission.historical || Date.parse(realMission.net) < Date.now() - 3600 * 1000);
const missionClock = realMission ? localParts(realMission) : null;
const demoMission = { lat: SITE.lat, lon: SITE.lon, orbit: "LEO", net: SITE.demoDate, tz: "Asia/Shanghai" };
const launchMission = realMission || demoMission;
if (realMission) MISSION.family = realMission.family;
const launchAzimuth = azimuthForMission(launchMission);
if (Number.isFinite(launchAzimuth)) SITE.azimuth = launchAzimuth;
SITE.orbit = launchMission.orbit || "LEO";

// Start the NOTAM lookup immediately so it overlaps Cesium initialization.
// Historical launches have no live airspace notices, so the range is derived.
const notamPromise = realMission && !historicalMission && (!Number.isFinite(Number(realMission.az)) || realMission.notamOnly)
  ? resolveNotamMatch(realMission)
  : Promise.resolve(null);

const state = {
  t: MISSION.t0,
  running: false,
  started: false,
  ended: false,
  speed: 1,
  baseHour: missionClock ? missionClock.hour : PRESETS.dusk,
  epochDayMs: missionClock
    ? Math.floor((missionClock.netMs + missionClock.offset * 60000) / 86400000) * 86400000
    : Date.UTC(2026, 11, 12),
  tzOffset: missionClock ? missionClock.offset : 480,
  exposure: 1.35,
  showTrail: true,
  showSmoke: true,
  autoCam: true,
  camMode: "tower",
  sunDir: new Cesium.Cartesian3(1, 0, 0),
  sunElev: 0,
  sunAz: 0,
  vehicleSun: 1,
  weatherLight: 1,
  lastEvent: -1,
  lastDay: -1,
};

const scratch = {
  jd: new Cesium.JulianDate(),
  epoch: null,
  sunPos: new Cesium.Cartesian3(),
  mat: new Cesium.Matrix3(),
  dir: new Cesium.Cartesian3(),
  carto: new Cesium.Cartographic(),
  modelLight: new Cesium.Cartesian3(1, 1, 1),
  ibl: new Cesium.Cartesian2(1, 1),
};

function fatal(message) {
  const box = document.querySelector("#loading .loading-inner");
  if (!box) return;
  box.innerHTML = `<h2>无法启动三维场景</h2><p>WEBGL2 REQUIRED</p>
    <small class="loading-hint" style="display:block;margin-top:18px;font-size:11px;line-height:1.9;letter-spacing:0.04em">
      ${message}</small>`;
  const bar = document.querySelector(".loading-bar");
  if (bar) bar.style.display = "none";
}

function applyMissionBranding() {
  const launch = realMission || { net: SITE.demoDate, tz: "Asia/Shanghai" };
  const lp = localParts(launch);
  const clockEl = document.getElementById("launchClock");
  const tzEl = document.getElementById("launchTz");
  if (clockEl) clockEl.textContent = `${lp.dateLabel} ${lp.timeLabel}`;
  if (tzEl) {
    const bj = localParts({ net: launch.net, tz: "Asia/Shanghai" });
    tzEl.textContent = realMission
      ? realMission.tz === "Asia/Shanghai"
        ? `北京时间 · ${bj.timeLabel}`
        : `${timeZoneLabel(realMission.tz)} · 北京 ${bj.dateLabel} ${bj.timeLabel}`
      : "北京时间 · 默认演示";
    if (historicalMission) tzEl.textContent += " · 历史回放";
  }
  if (!realMission) return;
  const title = document.getElementById("brandTitle");
  const sub = document.getElementById("brandSub");
  const label = document.getElementById("localLabel");
  if (title) title.textContent = realMission.nameCn || realMission.name;
  if (sub) {
    const left = realMission.rocketCn || "运载火箭";
    const right = realMission.padCn || realMission.siteCn || "";
    sub.innerHTML = `${left} <em>／</em> ${right}`;
  }
  if (label) {
    label.textContent = `当地时间 · ${localCity(realMission.tz)}`;
  }
  const loadingTitle = document.querySelector("#loading .loading-inner h2");
  if (loadingTitle) loadingTitle.textContent = `正在建立${realMission.siteCn || "发射场"}`;
  document.title = `${realMission.nameCn || realMission.name} · Cesium 发射仿真`;
}

let notamEntities = [];

function bearingDegrees(a, b) {
  const rad = Math.PI / 180;
  const p1 = a[1] * rad;
  const p2 = b[1] * rad;
  const dl = (b[0] - a[0]) * rad;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function groundDistanceKm(a, b) {
  const R = 6371;
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLon = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function drawNotamAreas(viewer, areas, launch) {
  for (const entity of notamEntities) viewer.entities.remove(entity);
  notamEntities = [];
  if (!areas?.length) return;
  const padLon = Number(launch?.lon);
  const padLat = Number(launch?.lat);
  const hasPad = Number.isFinite(padLon) && Number.isFinite(padLat);
  const padPos = hasPad ? Cesium.Cartesian3.fromDegrees(padLon, padLat, 0) : null;
  for (const area of areas) {
    if (!area.ring || area.ring.length < 3) continue;
    const flat = [];
    for (const [lon, lat] of area.ring) flat.push(lon, lat);
    const positions = Cesium.Cartesian3.fromDegreesArray(flat);
    const closed = positions.concat([positions[0]]);
    notamEntities.push(viewer.entities.add({
      name: area.code,
      polygon: {
        hierarchy: new Cesium.PolygonHierarchy(positions),
        material: Cesium.Color.fromCssColorString("#ff8a3d").withAlpha(0.32),
        classificationType: Cesium.ClassificationType.TERRAIN,
      },
      polyline: {
        positions: closed,
        width: 3,
        clampToGround: true,
        material: new Cesium.PolylineDashMaterialProperty({
          color: Cesium.Color.fromCssColorString("#ffb066").withAlpha(0.9),
          dashLength: 16,
        }),
      },
    }));

    // 发射场 → 航区 方向线：用来判断射向
    if (!hasPad) continue;
    const cx = area.ring.reduce((s, p) => s + p[0], 0) / area.ring.length;
    const cy = area.ring.reduce((s, p) => s + p[1], 0) / area.ring.length;
    const az = bearingDegrees([padLon, padLat], [cx, cy]);
    const km = groundDistanceKm([padLon, padLat], [cx, cy]);
    const endPos = Cesium.Cartesian3.fromDegrees(cx, cy, 0);
    notamEntities.push(viewer.entities.add({
      name: `${area.code} 方向线`,
      polyline: {
        positions: [padPos, endPos],
        width: 2,
        clampToGround: true,
        material: new Cesium.PolylineDashMaterialProperty({
          color: Cesium.Color.fromCssColorString("#59e0ff").withAlpha(0.95),
          dashLength: 20,
        }),
      },
      label: {
        text: `${Math.round(az)}° · ${Math.round(km)} km`,
        font: "600 11px 'Inter', sans-serif",
        fillColor: Cesium.Color.fromCssColorString("#9beeff"),
        outlineColor: Cesium.Color.fromCssColorString("#04121a"),
        outlineWidth: 3,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new Cesium.Cartesian2(0, -14),
        verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      },
      position: endPos,
    }));
  }
}

/* 真实航警快照（tools/rocket_notam_collector.py → data/rocket_feed.json） */
let feedNotices = [];
let feedGeneratedAt = "";
const FEED_KIND_CN = { NOTAM: "航空 NOTAM", FAA_TFR: "FAA TFR", MSI: "航海通告 MSI" };

function feedCentroid(n) {
  const pts = [];
  for (const ring of n.rings || []) for (const p of ring || []) pts.push(p);
  if (pts.length) {
    return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
  }
  if (Number.isFinite(Number(n.lon)) && Number.isFinite(Number(n.lat))) return [Number(n.lon), Number(n.lat)];
  return null;
}

/* 采集器的环是 [纬度, 经度]，绘制前统一转成 [经度, 纬度] */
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

/* 射线法判断点是否在环内（航警区尺度小，经纬度平面判定足够） */
function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat)
      && lon < ((xj - xi) * (lat - yi)) / ((yj - yi) || 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function drawFeedNotices(viewer, notices) {
  for (const entity of feedEntities) viewer.entities.remove(entity);
  feedEntities = [];
  for (const n of notices) {
    if (n.rings?.length) {
      for (const raw of n.rings) {
        const ring = ringToLonLat(raw);
        if (ring.length < 3) continue;
        const flat = ring.flatMap(([lon, lat]) => [lon, lat, 120]);
        const positions = Cesium.Cartesian3.fromDegreesArrayHeights(flat);
        if (positions.length < 3) continue;
        const closed = positions.concat([positions[0]]);
        feedEntities.push(viewer.entities.add({
          name: n.noticeId,
          polygon: {
            hierarchy: new Cesium.PolygonHierarchy(positions),
            material: Cesium.Color.fromCssColorString("#ff4d4d").withAlpha(0.24),
          },
          polyline: {
            positions: closed,
            width: 2.5,
            material: new Cesium.PolylineDashMaterialProperty({
              color: Cesium.Color.fromCssColorString("#ff7a6b").withAlpha(0.95),
              dashLength: 14,
            }),
          },
        }));
      }
    } else if (Number.isFinite(Number(n.lon)) && Number.isFinite(Number(n.lat)) && n.radiusNm > 0) {
      const radiusM = Number(n.radiusNm) * 1852;
      feedEntities.push(viewer.entities.add({
        name: n.noticeId,
        position: Cesium.Cartesian3.fromDegrees(Number(n.lon), Number(n.lat), 120),
        ellipse: {
          semiMajorAxis: radiusM,
          semiMinorAxis: radiusM,
          height: 120,
          material: Cesium.Color.fromCssColorString("#ff4d4d").withAlpha(0.24),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString("#ff7a6b").withAlpha(0.9),
        },
      }));
    }
    const c = feedCentroid(n);
    if (c) {
      const pos = Cesium.Cartesian3.fromDegrees(c[0], c[1], 0);
      feedEntities.push(viewer.entities.add({
        name: `${n.noticeId} 标签`,
        position: pos,
        label: {
          text: `${n.noticeId} · ${FEED_KIND_CN[n.kind] || n.kind}`,
          font: "600 11px 'Inter', sans-serif",
          fillColor: Cesium.Color.fromCssColorString("#ffb3ab"),
          outlineColor: Cesium.Color.fromCssColorString("#1a0503"),
          outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cesium.Cartesian2(0, -12),
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 9000000),
        },
      }));
    }
  }
}

/* 一级分离点是否落在航警区内：拿弹道采样点做交叉验证，
 * 绿色=命中通告范围，琥珀=没命中（说明这条航警跟本发次可能无关） */
let impactEntities = [];
function drawImpactCheck(viewer, notices, missionObj) {
  for (const entity of impactEntities) viewer.entities.remove(entity);
  impactEntities = [];
  if (!viewer || !notices.length || !missionObj?.sampleAt) return;
  const sample = missionObj.sampleAt(MISSION.stageSep);
  if (!sample?.pos) return;
  const carto = Cesium.Cartographic.fromCartesian(sample.pos);
  if (!carto) return;
  const lon = Cesium.Math.toDegrees(carto.longitude);
  const lat = Cesium.Math.toDegrees(carto.latitude);
  let hit = null;
  for (const n of notices) {
    if (!n.rings?.length) continue;
    for (const raw of n.rings) {
      const ring = ringToLonLat(raw);
      if (ring.length >= 3 && pointInRing(lon, lat, ring)) { hit = n.noticeId; break; }
    }
    if (hit) break;
  }
  const color = Cesium.Color.fromCssColorString(hit ? "#5fd0a8" : "#ffb25a");
  impactEntities.push(viewer.entities.add({
    name: "一级分离点",
    position: Cesium.Cartesian3.fromDegrees(lon, lat, 400),
    point: {
      pixelSize: 7,
      color,
      outlineColor: Cesium.Color.fromCssColorString("#04121a"),
      outlineWidth: 1.4,
      disableDepthTestDistance: 0,
    },
    label: {
      text: hit ? `一级分离点 · 命中 ${hit}` : "一级分离点 · 未落入航警区",
      font: "600 11px 'Inter', sans-serif",
      fillColor: color,
      outlineColor: Cesium.Color.fromCssColorString("#04121a"),
      outlineWidth: 3,
      style: Cesium.LabelStyle.FILL_AND_OUTLINE,
      pixelOffset: new Cesium.Cartesian2(0, -14),
      verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
      disableDepthTestDistance: 0,
      distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 12000000),
    },
  }));
}

function applyFeedToPanel() {
  const block = document.getElementById("feedBlock");
  if (!block) return;
  if (!feedNotices.length) {
    block.hidden = true;
    return;
  }
  block.hidden = false;
  const stamp = document.getElementById("feedStamp");
  if (stamp) {
    const at = Date.parse(feedGeneratedAt || "");
    stamp.textContent = Number.isFinite(at)
      ? `快照 ${new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }).format(new Date(at))}Z`
      : "";
  }
  const list = document.getElementById("feedList");
  if (list) {
    list.innerHTML = feedNotices.map((n) => {
      const conf = n.confidence === "high" ? "高" : n.confidence === "medium" ? "中" : "—";
      const dist = n.distanceKm != null ? `距发射场 ${Math.round(n.distanceKm)} km` : "";
      const reason = (n.reasons || []).slice(0, 2).join(" · ");
      const cls = String(n.kind).toLowerCase();
      return `<li><b>${n.noticeId}</b><span class="fk ${cls}">${FEED_KIND_CN[n.kind] || n.kind}</span><em>${n.windowLabel}</em>`
        + `<small>${[dist, reason, `匹配度 ${conf}`].filter(Boolean).join(" · ")}</small></li>`;
    }).join("");
  }
}

/* Twilight "rocket cloud" viewing footprint: while the pad is between −2° and
 * −18° solar elevation, the high exhaust is still sunlit and can be seen from
 * everywhere the plume is above the horizon. The circle tracks the rocket and
 * grows with altitude, so it unfolds with the trajectory. */
let cloudEntity = null;
let cloudShown = false;
let cloudKey = "";
const CLOUD_EARTH_R = 6371000;

function hideCloudArea() {
  if (cloudEntity) cloudEntity.show = false;
  cloudShown = false;
}

/* Clip [lon,lat] ring to the twilight band with a locally linear sun-elevation
 * model, so only the part of the footprint inside −2°…−18° survives. */
function clipTwilight(points, e0, a, b, lat0, lon0) {
  const val = (p) => e0 + a * (p[1] - lat0) + b * (p[0] - lon0);
  let poly = points;
  for (const [bound, keepAbove] of [[-18, true], [-2, false]]) {
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const A = poly[i];
      const B = poly[(i + 1) % poly.length];
      const va = val(A);
      const vb = val(B);
      const ia = keepAbove ? va >= bound : va <= bound;
      const ib = keepAbove ? vb >= bound : vb <= bound;
      if (ia) out.push(A);
      if (ia !== ib) {
        const t = (bound - va) / (vb - va);
        out.push([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t]);
      }
    }
    poly = out;
    if (poly.length < 3) return [];
  }
  return poly;
}

function updateCloudArea(viewer, lon, lat, radiusM, sunElev, utcMs) {
  const ok = sunElev <= -2 && sunElev >= -18;
  const condEl = document.getElementById("cloudCondition");
  if (condEl) {
    const text = ok ? `可见 · ${sunElev.toFixed(1)}°` : `不满足 · ${sunElev.toFixed(1)}°`;
    if (condEl.textContent !== text) condEl.textContent = text;
  }
  if (!ok || !(radiusM > 200000)) {
    hideCloudArea();
    return;
  }
  const key = `${Math.round(lon * 100)}:${Math.round(lat * 100)}:${Math.round(radiusM / 5000)}:${sunElev.toFixed(1)}`;
  if (key === cloudKey && cloudShown) return;
  cloudKey = key;

  // local sun-elevation plane: e = e0 + a·(lat−lat0) + b·(lon−lon0)
  const d = 0.5;
  const e0 = sunElevationDeg(utcMs, lat, lon);
  const a = (sunElevationDeg(utcMs, lat + d, lon) - sunElevationDeg(utcMs, lat - d, lon)) / (2 * d);
  const b = (sunElevationDeg(utcMs, lat, lon + d) - sunElevationDeg(utcMs, lat, lon - d)) / (2 * d);
  if (Math.abs(a) + Math.abs(b) < 1e-4) {
    hideCloudArea();
    return;
  }

  const ang = radiusM / CLOUD_EARTH_R;
  const phi = (lat * Math.PI) / 180;
  const lam = (lon * Math.PI) / 180;
  const ring = [];
  const N = 96;
  for (let i = 0; i < N; i++) {
    const az = (i / N) * Math.PI * 2;
    const sinPhi2 = Math.sin(phi) * Math.cos(ang) + Math.cos(phi) * Math.sin(ang) * Math.cos(az);
    const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
    const lam2 = lam + Math.atan2(
      Math.sin(az) * Math.sin(ang) * Math.cos(phi),
      Math.cos(ang) - Math.sin(phi) * Math.sin(phi2)
    );
    ring.push([(lam2 * 180) / Math.PI, (phi2 * 180) / Math.PI]);
  }
  const poly = clipTwilight(ring, e0, a, b, lat, lon);
  if (poly.length < 3) {
    hideCloudArea();
    return;
  }
  const flat = [];
  let sumLon = 0;
  let sumLat = 0;
  for (const [pLon, pLat] of poly) {
    flat.push(pLon, pLat);
    sumLon += pLon;
    sumLat += pLat;
  }
  const cLon = sumLon / poly.length;
  const cLat = sumLat / poly.length;
  const positions = Cesium.Cartesian3.fromDegreesArray(flat);
  const label = `火箭云可见范围 · 半径 ${Math.round(radiusM / 1000)} km · 暮光带`;
  if (!cloudEntity) {
    cloudEntity = viewer.entities.add({
      position: Cesium.Cartesian3.fromDegrees(cLon, cLat, 40),
      polygon: {
        hierarchy: new Cesium.PolygonHierarchy(positions),
        material: Cesium.Color.fromCssColorString("#6fd6f2").withAlpha(0.06),
        classificationType: Cesium.ClassificationType.TERRAIN,
      },
      polyline: {
        positions: positions.concat([positions[0]]),
        width: 2,
        clampToGround: true,
        material: new Cesium.PolylineDashMaterialProperty({
          color: Cesium.Color.fromCssColorString("#9fe6ff").withAlpha(0.8),
          dashLength: 18,
        }),
      },
      label: {
        text: label,
        font: "600 11px ui-monospace, SFMono-Regular, Menlo, monospace",
        fillColor: Cesium.Color.fromCssColorString("#d9f4ff"),
        showBackground: true,
        backgroundColor: Cesium.Color.fromCssColorString("#120d08").withAlpha(0.75),
        pixelOffset: new Cesium.Cartesian2(0, -14),
      },
    });
  } else {
    cloudEntity.polygon.hierarchy = new Cesium.PolygonHierarchy(positions);
    cloudEntity.polyline.positions = positions.concat([positions[0]]);
    cloudEntity.position = Cesium.Cartesian3.fromDegrees(cLon, cLat, 40);
    cloudEntity.label.text = label;
  }
  cloudEntity.show = true;
  cloudShown = true;
}

function applyRangeInfo(info) {
  if (!info) return;
  const set = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  set("notamAz", info.azLabel);
  set("notamInc", info.incLabel);
  set("notamRange", info.rangeLabel);
  set("notamCorridor", info.corridorLabel);
  set("notamWindow", info.windowLabel);
  set("notamCode", info.codeLabel);
  set("notamNote", info.note);
  // 真实航警快照可用时，编号与禁航时段以实测值覆盖推算值
  if (feedNotices.length) {
    const best = feedNotices[0];
    set("notamWindow", best.windowLabel);
    set("notamCode", `${best.noticeId}（${FEED_KIND_CN[best.kind] || best.kind}）`);
    const stamp = Date.parse(feedGeneratedAt || "");
    const at = Number.isFinite(stamp)
      ? new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }).format(new Date(stamp)) + "Z"
      : "";
    set("notamNote", `已匹配 ${feedNotices.length} 条真实航警${at ? `（快照 ${at}）` : ""}，红区为通告边界；其余字段按轨道推算。`);
  }
}

/* The 2-DOF integrator runs to a fixed cap; the visible timeline stops just
 * after orbital insertion so the scrubber matches the mission. */
function finalizeTimeline(mission) {
  MISSION.orbit = mission.orbitTime;
  MISSION.tEnd = Math.min(1500, Math.round(mission.orbitTime + 45));
}

async function boot() {
  const probe = document.createElement("canvas");
  if (!probe.getContext("webgl2")) {
    fatal("当前浏览器未提供 WebGL2 上下文，CesiumJS 1.120 与大气散射着色器均需要 WebGL2。请更新浏览器或开启硬件加速后重试。");
    return;
  }
  const canvas = document.getElementById("skyCanvas");
  const sky = new SkyRenderer(canvas);
  const skyOk = !sky.failed;
  const terrain = await createTerrainProvider();
  SITE.padHeight = await resolvePadHeight(terrain, SITE.lon, SITE.lat);
  const mission = buildMission();
  mission.family = MISSION.family;
  finalizeTimeline(mission);
  const pendingInfo = deriveRangeInfo(launchMission, mission, MISSION.family, null);
  pendingInfo.note = historicalMission
    ? "历史任务 · 按弹道推算航区（无实时禁航信息）。"
    : "正在匹配航区 NOTAM…";
  applyRangeInfo(pendingInfo);

  notamPromise.then((match) => {
    if (!match) {
      const info = deriveRangeInfo(launchMission, mission, MISSION.family, null);
      if (historicalMission) info.note = "历史任务 · 按弹道推算航区（无实时禁航信息）。";
      applyRangeInfo(info);
      return;
    }
    if (match.azimuthSource === "notam" && Math.abs(match.azimuth - SITE.azimuth) > 0.5) {
      SITE.azimuth = match.azimuth;
      Object.assign(mission, buildMission());
      mission.family = MISSION.family;
      finalizeTimeline(mission);
    }
    drawNotamAreas(viewer, match.areas, launchMission);
    applyRangeInfo(deriveRangeInfo(launchMission, mission, MISSION.family, match));
  });

  loadRocketFeed().then((feed) => {
    if (!feed) return;
    feedGeneratedAt = feed.generated_at || "";
    feedNotices = matchLaunchFeed(feed, launchMission);
    if (viewer && feedNotices.length) {
      drawFeedNotices(viewer, feedNotices);
      drawImpactCheck(viewer, feedNotices, mission);
    }
    applyFeedToPanel();
    if (feedNotices.length) applyRangeInfo(deriveRangeInfo(launchMission, mission, MISSION.family, null));
  }).catch(() => {});

  let last = performance.now();
  let lastUi = 0;
  let lastSun = 0;
  let lastCloud = 0;
  let orbitEntity = null;
  let orbitBuilt = false;
  let lastClockText = "";

  applyMissionBranding();

  // 发射轨迹：从发射台沿弹道一直画到入轨点，随任务推进逐段增长，入轨后保留
  let ascentTrail = null;
  let ascentPts = null;
  let ascentKey = "";
  function ensureAscentTrail() {
    const key = `${MISSION.orbit.toFixed(1)}|${SITE.azimuth}`;
    if (ascentPts && key === ascentKey) return;
    ascentKey = key;
    const pts = [mission.pad?.position || mission.sampleAt(0).pos];
    for (let tt = 1; tt <= MISSION.orbit; tt += 2) {
      const s = mission.sampleAt(tt);
      if (s?.pos) pts.push(s.pos);
    }
    ascentPts = pts;
    if (ascentTrail) viewer.entities.remove(ascentTrail);
    ascentTrail = viewer.entities.add({
      polyline: {
        positions: new Cesium.CallbackProperty(() => {
          const n = Math.max(2, Math.round((Math.max(0, state.t) / MISSION.orbit) * (ascentPts.length - 1)) + 1);
          return ascentPts.slice(0, Math.min(ascentPts.length, n));
        }, false),
        width: 2,
        arcType: Cesium.ArcType.NONE,
        material: new Cesium.PolylineGlowMaterialProperty({
          color: Cesium.Color.fromCssColorString("#ffcf7a").withAlpha(0.85),
          glowPower: 0.2,
        }),
        depthFailMaterial: new Cesium.ColorMaterialProperty(
          Cesium.Color.fromCssColorString("#ffcf7a").withAlpha(0.35)
        ),
      },
    });
  }

  const voice = new VoiceAnnouncer();

  const ui = new UI(mission, {
    onLaunch: () => {
      voice.unlock();
      if (!state.started) {
        resetSimulation();
        state.started = true;
        state.running = true;
      } else if (state.ended) {
        resetSimulation();
        state.started = true;
        state.running = true;
      } else {
        state.running = !state.running;
      }
    },
    onReset: () => resetSimulation(),
    onScrub: (v) => {
      state.t = v;
      state.running = false;
      state.started = v > MISSION.t0 + 0.01;
      state.ended = false;
      state.lastEvent = mission.events.filter((e) => e.t <= v).length - 1;
      effects?.reset();
      voice.reset();
    },
    onSpeed: (v) => { state.speed = v; },
    onCamera: (mode) => {
      if (mode === "auto") {
        state.autoCam = true;
        director.setMode("auto");
      } else {
        state.autoCam = false;
        state.camMode = mode;
        director.setMode(mode);
      }
      ui.setCameraMode(mode, mode === "auto");
    },
    onToggle: (key, on) => {
      if (key === "trail") {
        state.showTrail = on;
        effects.setVisible(on, state.showSmoke);
      } else if (key === "smoke") {
        state.showSmoke = on;
        effects.setVisible(state.showTrail, on);
      } else if (key === "grid") {
        grid.show = on;
      } else if (key === "voice") {
        voice.setEnabled(on);
      }
    },
    onPreset: (id) => {
      if (!(id in PRESETS)) return;
      state.baseHour = PRESETS[id];
      ui.setPreset(id);
      ui.el.timeSlider.value = String(state.baseHour);
      syncEpoch();
    },
    onTime: (hour) => {
      state.baseHour = hour;
      syncEpoch();
    },
    onExposure: (v) => { state.exposure = v; },
    onToggleAuto: () => {},
  });
  ui.setLoading(0.04, "sky");
  if (realMission) ui.setPreset("");

  const viewer = new Cesium.Viewer("cesiumContainer", {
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
    terrainProvider: terrain,
    skyBox: !skyOk,
    skyAtmosphere: !skyOk,
    scene3DOnly: true,
    shadows: true,
    requestRenderMode: false,
    contextOptions: {
      webgl: {
        alpha: true,
        antialias: true,
        powerPreference: "high-performance",
        preserveDrawingBuffer: true,
      },
    },
  });

  const scene = viewer.scene;
  if (!skyOk) {
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = true;
    scene.backgroundColor = Cesium.Color.fromCssColorString("#0a1016");
    canvas.style.display = "none";
  } else {
    scene.backgroundColor = new Cesium.Color(0, 0, 0, 0);
  }
  scene.skyBox && (scene.skyBox.show = false);
  scene.skyAtmosphere && (scene.skyAtmosphere.show = false);
  scene.sun && (scene.sun.show = false);
  scene.moon && (scene.moon.show = false);
  scene.fog.enabled = false;
  scene.globe.showGroundAtmosphere = false;
  scene.globe.enableLighting = true;
  scene.globe.dynamicAtmosphereLighting = false;
  scene.globe.showWaterEffect = true;
  scene.globe.oceanNormalMapUrl = "./vendor/cesium/Assets/Textures/waterNormals.jpg";
  scene.globe.baseColor = Cesium.Color.fromCssColorString("#0a1414");
  scene.globe.depthTestAgainstTerrain = true;
  scene.globe.maximumScreenSpaceError = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ? 2.2 : 1.4;
  scene.globe.tileCacheSize = 1200;
  scene.globe.preloadAncestors = true;
  scene.globe.preloadSiblings = true;
  scene.highDynamicRange = false;
  scene.shadowMap.softShadows = true;
  scene.shadowMap.maximumDistance = 42000;
  scene.shadowMap.size = 2048;
  scene.screenSpaceCameraController.enableInputs = false;
  scene.screenSpaceCameraController.minimumZoomDistance = 8;
  scene.screenSpaceCameraController.maximumZoomDistance = 20000000;

  if (scene.light && "intensity" in scene.light) scene.light.intensity = 2.1;

  const imageryLayer = viewer.imageryLayers.addImageryProvider(await createImageryProvider());

  // 路网叠加（Bing 带标注底图已含地名与国界，这里只补道路细节）
  for (const ref of [
    { url: "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}", alpha: 0.7, credit: "Esri · World Transportation" },
  ]) {
    const layer = viewer.imageryLayers.addImageryProvider(new Cesium.UrlTemplateImageryProvider({
      url: ref.url,
      tilingScheme: new Cesium.WebMercatorTilingScheme(),
      minimumLevel: 0,
      maximumLevel: 19,
      credit: new Cesium.Credit(ref.credit),
    }));
    layer.alpha = ref.alpha;
  }
  viewer.clock.shouldAnimate = false;
  viewer.clock.clockRange = Cesium.ClockRange.CLAMPED;
  ui.setLoading(0.14, "imagery");
  syncEpoch();

  // reference grid
  const grid = scene.primitives.add(new Cesium.PolylineCollection());
  buildGrid(grid, mission.pad);
  grid.show = false;

  // 晨昏带：随任务时刻生成，随仿真时钟缓慢西移
  const launchUtcMs = state.epochDayMs + state.baseHour * 3600000 - state.tzOffset * 60000;
  const twilightBand = createTwilightBand(viewer, launchUtcMs, SITE.lat, SITE.lon);
  // 凌日 / 凌月机位带（随主时钟每 45 秒重建一次）
  let transitEntities = [];
  let transitUtc = Number.NEGATIVE_INFINITY;
  let lastUtcMs = launchUtcMs;
  const refreshTransit = (ms) => {
    if (Math.abs(ms - transitUtc) < 45000) return;
    transitUtc = ms;
    for (const e of transitEntities) viewer.entities.remove(e);
    transitEntities = drawTransitBands(viewer, mission, ms);
  };
  refreshTransit(launchUtcMs);
  const transitPreview = createTransitPreview(mission, terrain);
  transitPreview.setTime(launchUtcMs);

  // 导出凌日/凌月机位带 KML
  document.getElementById("transitExport")?.addEventListener("click", () => {
    const kml = buildTransitKml(mission, lastUtcMs);
    const blob = new Blob([kml], { type: "application/vnd.google-earth.kml+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const stamp = new Date(lastUtcMs).toISOString().slice(0, 16).replace(/[:T]/g, "");
    a.href = url;
    a.download = `${(realMission?.nameCn || launchMission.name || "mission").replace(/[\\/:*?"<>|]/g, "_")}-transit-${stamp}.kml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  });

  const vehicle = new Vehicle(viewer, mission, scene.primitives);
  const effects = new Effects(viewer, mission);
  effects.setVisible(state.showTrail, state.showSmoke);

  /* ------------------------------------------------ 凌日凌月（独立板块） */
  if (TRANSIT_MODE) {
    const section = document.getElementById("transitSection");
    const tsMission = document.getElementById("tsMission");
    const tsMeta = document.getElementById("tsMeta");
    const canvas = document.getElementById("transitCanvas");
    if (canvas) {
      canvas.width = 1280;
      canvas.height = 720;
    }
    if (section) section.hidden = false;
    if (tsMission) tsMission.textContent = realMission ? (realMission.nameCn || realMission.name) : "文昌默认演示";
    document.title = `${realMission ? (realMission.nameCn || realMission.name) : "文昌"} · 凌日凌月`;

    const lbTitle = document.querySelector(".launch-btn .lb-text b");
    const lbSub = document.querySelector(".launch-btn .lb-text small");
    if (lbTitle) lbTitle.textContent = "播放";
    if (lbSub) lbSub.textContent = "PLAY";

    let transitKind = VIEW_PARAMS.get("tk") === "moon" ? "moon" : "sun";

    // 从机位带标签实体里挑一个离发射场最近的机位
    const bandObserver = (kind) => {
      let best = null;
      let bestD = Infinity;
      const now = Cesium.JulianDate.now();
      for (const e of transitEntities) {
        if (e.transitKind !== kind || !e.position) continue;
        const pos = e.position.getValue ? e.position.getValue(now) : e.position;
        if (!pos) continue;
        const d = Cesium.Cartesian3.distance(pos, mission.pad.position);
        if (d < bestD) {
          bestD = d;
          best = pos;
        }
      }
      return best ? Cesium.Cartesian3.clone(best) : Cesium.Cartesian3.clone(mission.pad.position);
    };

    // 该机位上火箭与日面/月面的最近接近时刻
    const closestApproach = (kind, O) => {
      const baseUtc = state.epochDayMs + state.baseHour * 3600000 - state.tzOffset * 60000;
      const end = Math.min(MISSION.orbit || 350, 620);
      let best = { sep: Infinity, t: 0 };
      for (let t = 0; t <= end; t += 1) {
        const s = mission.sampleAt(t);
        if (!s) continue;
        const d = Cesium.Cartesian3.normalize(
          Cesium.Cartesian3.subtract(s.pos, O, new Cesium.Cartesian3()),
          new Cesium.Cartesian3()
        );
        let body;
        if (kind === "sun") {
          const sp = sunSubpoint(baseUtc + t * 1000);
          const p = Cesium.Cartesian3.fromDegrees(sp.lon, sp.lat, 0);
          body = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(p, O, p), p);
        } else {
          const mp = moonEcef(baseUtc + t * 1000);
          const p = new Cesium.Cartesian3(mp.x, mp.y, mp.z);
          body = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(p, O, p), p);
        }
        const sep =
          Math.acos(Cesium.Math.clamp(Cesium.Cartesian3.dot(d, body), -1, 1)) * (180 / Math.PI);
        if (sep < best.sep) best = { sep, t };
      }
      return best;
    };

    const openTransit = (kind, opts = {}) => {
      transitKind = kind;
      const obs = bandObserver(kind);
      transitPreview.open(kind, obs);
      const near = closestApproach(kind, obs);
      const carto = Cesium.Cartographic.fromCartesian(obs);
      if (tsMeta && carto) {
        const lat = Cesium.Math.toDegrees(carto.latitude).toFixed(2);
        const lon = Cesium.Math.toDegrees(carto.longitude).toFixed(2);
        tsMeta.textContent =
          `机位 ${lon}°, ${lat}° · 最近接近 T+${Math.round(near.t)}s · 角距 ${near.sep.toFixed(2)}°（${near.sep <= 0.3 ? "可穿过" : "未穿过"}）`;
      }
      for (const b of document.querySelectorAll("#tsKinds button")) {
        b.classList.toggle("active", b.dataset.tk === kind);
      }
      if (opts.fly !== false && carto) {
        state.autoCam = false;
        director.setMode("free");
        viewer.camera.flyTo({
          destination: Cesium.Cartesian3.fromRadians(
            carto.longitude,
            carto.latitude,
            260000
          ),
          orientation: {
            heading: 0,
            pitch: Cesium.Math.toRadians(-78),
            roll: 0,
          },
          duration: 1.4,
        });
      }
      if (opts.seek !== false) seekTo(Math.max(0, near.t - 20));
    };

    document.getElementById("tsKinds")?.addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn || !btn.dataset.tk) return;
      openTransit(btn.dataset.tk);
    });
    document.getElementById("tsBest")?.addEventListener("click", () => openTransit(transitKind));
    document.getElementById("tsPlay")?.addEventListener("click", () => {
      if (!state.started || state.ended) seekTo(0);
      state.running = true;
    });

    setTimeout(() => openTransit(transitKind), 700);
  }

  /* ------------------------------------------------------------ 真实天气 */
  let weatherSeries = null;
  let weatherHour = -1;
  const padPos3 = Cesium.Cartesian3.fromDegrees(Number(launchMission.lon), Number(launchMission.lat), 0);
  const clouds = new ProceduralClouds(viewer, Number(launchMission.lat), Number(launchMission.lon));
  const btnClouds = document.getElementById("toggleClouds");
  btnClouds?.addEventListener("click", () => {
    const on = btnClouds.getAttribute("aria-pressed") !== "true";
    btnClouds.setAttribute("aria-pressed", String(on));
    clouds.setVisible(on);
  });

  const rainCanvas = document.createElement("canvas");  rainCanvas.className = "rain-layer";
  document.getElementById("app").appendChild(rainCanvas);
  const rainCtx = rainCanvas.getContext("2d");
  const drops = [];
  let rainLevel = 0;
  let rainSlow = false;

  function resizeRain() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    rainCanvas.width = Math.floor(window.innerWidth * dpr);
    rainCanvas.height = Math.floor(window.innerHeight * dpr);
    rainCanvas.style.width = `${window.innerWidth}px`;
    rainCanvas.style.height = `${window.innerHeight}px`;
    rainCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resizeRain();
  window.addEventListener("resize", resizeRain);

  function applyWeather(w) {
    if (viewer.scene.fog) {
      viewer.scene.fog.enabled = true;
      viewer.scene.fog.density = fogDensity(w);
    }
    state.weatherLight = lightFactor(w);
    rainLevel = w ? Math.min(1, Math.max(0, w.precip / 4)) : 0;
    const set = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };
    set("wxCloud", w ? `${Math.round(w.cloudy * 100)}%` : "—");
    set("wxVis", w ? `${w.visibilityKm.toFixed(1)} km` : "—");
    set("wxWind", w ? `${w.windMs.toFixed(0)} m/s · ${Math.round(w.windDeg)}°` : "—");
    set("wxTemp", w ? `${w.tempC.toFixed(1)}°C · ${Math.round(w.humidity)}%` : "—");
    if (w) effects.setWind(padPos3, w.windDeg, w.windMs, w.windHighDeg, w.windHighMs);
    clouds.setWeather(w);
  }

  fetchWeather(Number(launchMission.lat), Number(launchMission.lon), launchUtcMs).then((s) => {
    weatherSeries = s;
    applyWeather(s ? s.at(launchUtcMs) : null);
    const el = document.getElementById("wxSource");
    if (el) el.textContent = s ? s.source : "无法获取 · 按晴好处理";
  });

  let rainLast = performance.now();
  function rainLoop(now) {
    requestAnimationFrame(rainLoop);
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (rainLevel <= 0.02) {
      if (!rainSlow) {
        rainCtx.clearRect(0, 0, w, h);
        rainSlow = true;
      }
      drops.length = 0;
      rainLast = now;
      return;
    }
    rainSlow = false;
    const dt = Math.min(0.06, Math.max(0.008, (now - rainLast) / 1000));
    rainLast = now;
    let slant = 0;
    if (weatherSeries) {
      const cam = Cesium.Math.toDegrees(viewer.camera.heading);
      slant = Math.sin(((weatherSeries.at(lastUtcMs).windDeg - cam) * Math.PI) / 180) * 0.5;
    }
    rainCtx.clearRect(0, 0, w, h);
    const target = Math.round(50 + rainLevel * 170);
    while (drops.length < target) {
      drops.push({ x: Math.random() * w, y: Math.random() * h, l: 9 + Math.random() * 16, v: 620 + Math.random() * 520 });
    }
    while (drops.length > target) drops.pop();
    rainCtx.strokeStyle = `rgba(198,222,255,${(0.1 + rainLevel * 0.22).toFixed(3)})`;
    rainCtx.lineWidth = 1.1;
    rainCtx.beginPath();
    for (const d of drops) {
      d.y += d.v * dt;
      d.x += d.v * slant * dt;
      if (d.y > h + 20) {
        d.y = -d.l;
        d.x = Math.random() * w;
      }
      if (d.x < -30) d.x += w + 60;
      else if (d.x > w + 30) d.x -= w + 60;
      rainCtx.moveTo(d.x, d.y);
      rainCtx.lineTo(d.x + d.l * slant * 0.35, d.y + d.l);
    }
    rainCtx.stroke();
  }
  requestAnimationFrame(rainLoop);
  const director = new CameraDirector(viewer, mission);
  director.setMode("auto");

  // 用户拖动 / 缩放画面即接管相机，视角按钮同步到“自由”
  document.addEventListener("camera:free", () => {
    state.autoCam = false;
    state.camMode = "free";
    ui.setCameraMode("free", false);
  });

  // click anywhere on the globe to set a fixed ground observer for the ascent
  const observer = new Observer(viewer, mission, vehicle, director, document.getElementById("obsMeta"));

  // 地图上的机位标记：用一枚火箭标出点击位置
  let observerMarker = null;
  let rocketIcon = null;
  function rocketBillboard() {
    if (rocketIcon) return rocketIcon;
    const c = document.createElement("canvas");
    c.width = 72;
    c.height = 72;
    const g = c.getContext("2d");
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = "52px 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif";
    g.fillText("🚀", 36, 38);
    rocketIcon = c;
    return c;
  }
  function markObserver(lon, lat) {
    const position = Cesium.Cartesian3.fromDegrees(lon, lat, 0);
    if (!observerMarker) {
      observerMarker = viewer.entities.add({
        position,
        billboard: {
          image: rocketBillboard(),
          width: 30,
          height: 30,
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          scaleByDistance: new Cesium.NearFarScalar(2000, 1.3, 3000000, 0.85),
        },
        label: {
          text: "机位 · OBSERVER",
          font: "600 10px ui-monospace, Menlo, monospace",
          fillColor: Cesium.Color.fromCssColorString("#ffb04c"),
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString("#0b0906").withAlpha(0.72),
          pixelOffset: new Cesium.Cartesian2(0, -34),
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          scaleByDistance: new Cesium.NearFarScalar(2000, 1, 3000000, 0.7),
        },
      });
    } else {
      observerMarker.position = position;
    }
  }

  const obsCard = document.getElementById("obsCard");
  const obsTitle = document.getElementById("obsTitle");
  const lensRow = document.getElementById("lensRow");
  const profileCard = document.getElementById("profileCard");
  const profile = new SightlineProfile({
    viewer,
    mission,
    canvas: document.getElementById("profileCanvas"),
    statusEl: document.getElementById("profileStatus"),
    elevEl: document.getElementById("pcElev"),
    terrainEl: document.getElementById("pcTerrain"),
    clearEl: document.getElementById("pcClear"),
  });
  let lens = 50;
  const obsCoord = document.getElementById("obsCoord");
  const obsLon = document.getElementById("obsLon");
  const obsLat = document.getElementById("obsLat");
  lensRow?.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      lens = Number(btn.dataset.mm) || 50;
      observer.setFocal(lens);
      if (obsTitle) {
        obsTitle.textContent = observer.pos ? `观测点 · ${lens}mm` : "观测点 · 未设置";
      }
      lensRow.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });

  function setObserverAt(lon, lat, height) {
    director.setMode("free");
    markObserver(lon, lat);
    if (obsCard) obsCard.hidden = false;
    if (profileCard) profileCard.hidden = false;
    if (obsTitle) obsTitle.textContent = `观测点 · ${lens}mm`;
    if (obsLon) obsLon.value = lon.toFixed(4);
    if (obsLat) obsLat.value = lat.toFixed(4);
    observer.setFocal(lens);
    observer.enter(lon, lat, height || 0).then((ok) => {
      if (ok) profile.setObserver(observer.lon, observer.lat, observer.ground);
    });
  }

  // manual camera placement: type a longitude/latitude and fly the observer there
  obsCoord?.addEventListener("submit", (event) => {
    event.preventDefault();
    const lon = Number.parseFloat(obsLon?.value ?? "");
    const lat = Number.parseFloat(obsLat?.value ?? "");
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
    const clampedLat = Math.max(-85, Math.min(85, lat));
    const wrappedLon = ((lon + 540) % 360) - 180;
    setObserverAt(wrappedLon, clampedLat, 0);
  });
  document.getElementById("btnObsOpen")?.addEventListener("click", () => {
    if (obsCard) obsCard.hidden = false;
    obsLon?.focus();
    obsLon?.select();
  });

  // 任务列表折叠
  const missionBlock = document.getElementById("missionBlock");
  const btnMissionCollapse = document.getElementById("btnMissionCollapse");
  btnMissionCollapse?.addEventListener("click", () => {
    if (!missionBlock) return;
    const collapsed = missionBlock.classList.toggle("collapsed");
    btnMissionCollapse.classList.toggle("collapsed", collapsed);
    btnMissionCollapse.setAttribute("aria-expanded", String(!collapsed));
    btnMissionCollapse.title = collapsed ? "展开任务列表" : "折叠任务列表";
  });

  // 左右两大面板整体折叠（只保留标题行）
  for (const [panelId, btnId, label] of [
    ["panelLeft", "btnLeftCollapse", "飞行遥测面板"],
    ["panelRight", "btnRightCollapse", "右侧面板"],
  ]) {
    const panel = document.getElementById(panelId);
    const btn = document.getElementById(btnId);
    btn?.addEventListener("click", () => {
      if (!panel) return;
      const collapsed = panel.classList.toggle("collapsed");
      btn.setAttribute("aria-expanded", String(!collapsed));
      btn.title = collapsed ? `展开${label}` : `折叠${label}`;
    });
  }

  // 窄屏默认折叠两侧面板，先保证地图不被遮挡
  if (window.innerWidth <= 760) {
    for (const [panelId, btnId] of [
      ["panelLeft", "btnLeftCollapse"],
      ["panelRight", "btnRightCollapse"],
    ]) {
      const panel = document.getElementById(panelId);
      const btn = document.getElementById(btnId);
      panel?.classList.add("collapsed");
      btn?.setAttribute("aria-expanded", "false");
    }
  }

  // 整块面板折叠：只保留标题行（手机端点击标题展开为底部抽屉）
  const clickHandler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
  clickHandler.setInputAction((movement) => {
    const ray = viewer.camera.getPickRay(movement.position);
    const picked = ray ? viewer.scene.globe.pick(ray, viewer.scene) : null;
    const cartesian = picked || viewer.camera.pickEllipsoid(movement.position, Cesium.Ellipsoid.WGS84);
    const hitEntity = viewer.scene.pick(movement.position)?.id;
    if (hitEntity?.transitKind) {
      if (cartesian) {
        // 机位带上的点击点同样标记为观测机位
        const carto = Cesium.Cartographic.fromCartesian(cartesian);
        if (carto) {
          markObserver(Cesium.Math.toDegrees(carto.longitude), Cesium.Math.toDegrees(carto.latitude));
        }
        transitPreview.open(hitEntity.transitKind, cartesian);
      }
      return;
    }
    if (!cartesian) return;
    // ignore rays that only hit the far side of the globe (sky clicks)
    const camDir = Cesium.Cartesian3.normalize(viewer.camera.positionWC, new Cesium.Cartesian3());
    const obsDir = Cesium.Cartesian3.normalize(cartesian, new Cesium.Cartesian3());
    if (Cesium.Cartesian3.dot(camDir, obsDir) < 0.15) return;
    const carto = Cesium.Cartographic.fromCartesian(cartesian);
    setObserverAt(
      Cesium.Math.toDegrees(carto.longitude),
      Cesium.Math.toDegrees(carto.latitude),
      carto.height || 0
    );
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

  // immersive viewing: hide every panel except the scene, the observer card and
  // the sightline profile; Esc (or the HUD button) restores the interface.
  const btnImmersive = document.getElementById("btnImmersive");
  const btnExitImmersive = document.getElementById("btnExitImmersive");
  function setImmersive(on) {
    document.body.classList.toggle("immersive", on);
    if (btnImmersive) btnImmersive.textContent = on ? "退出沉浸" : "沉浸观看";
    if (on && observer.pos) director.setMode("free");
    const immTitle = document.getElementById("immTitle");
    const brand = document.getElementById("brandTitle");
    if (immTitle) immTitle.textContent = brand?.textContent || "发射观测";
  }
  btnImmersive?.addEventListener("click", () =>
    setImmersive(!document.body.classList.contains("immersive"))
  );
  btnExitImmersive?.addEventListener("click", () => setImmersive(false));
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && document.body.classList.contains("immersive")) setImmersive(false);
  });

  function resetSimulation() {
    state.t = MISSION.t0;
    state.running = false;
    state.started = false;
    state.ended = false;
    state.lastEvent = -1;
    effects.reset();
    voice.reset();
    vehicle.update(MISSION.t0);
    director.snapNext = true;
  }

  /* 凌日板块：把任务时钟直接跳到指定任务时刻并开始播放 */
  function seekTo(t) {
    state.t = Math.max(MISSION.t0, t);
    state.started = state.t > MISSION.t0 + 0.01;
    state.running = true;
    state.ended = false;
    state.lastEvent = mission.events.filter((e) => e.t <= state.t).length - 1;
    effects.reset();
    voice.reset();
    director.snapNext = true;
  }

  function applyDaylight(elev) {
    // 0 = full night, 1 = full daylight; twilight fades between -6° and +5°
    const t = Cesium.Math.clamp((elev + 6) / 11, 0, 1);
    const day = t * t * (3 - 2 * t);
    state.lastDay = day;

    // 卫星影像保持可读：夜间只轻微压暗，避免地图发黑看不清
    const bright = 0.55 + 0.45 * day;
    if (imageryLayer) imageryLayer.brightness = bright;

    const amb = 0.13 + 0.87 * day;
    scratch.modelLight.x = amb * 0.94;
    scratch.modelLight.y = amb * 0.96;
    scratch.modelLight.z = amb;
    scratch.ibl.x = 0.2 + 0.8 * day;
    scratch.ibl.y = 0.2 + 0.8 * day;

    const apply = (model) => {
      if (!model) return;
      model.lightColor = scratch.modelLight;
      model.imageBasedLightingFactor = scratch.ibl;
    };
    const models = vehicle.models || {};
    for (const key of Object.keys(models)) {
      const value = models[key];
      if (Array.isArray(value)) value.forEach(apply);
      else apply(value);
    }
  }

  function updateSun(now) {
    const localHour = state.baseHour + (state.t - MISSION.t0) / 3600;
    const hourWrapped = ((localHour % 24) + 24) % 24;
    if (now - lastSun > 120) {
      lastSun = now;
      if (!scratch.epoch) syncEpoch();
      Cesium.JulianDate.addSeconds(scratch.epoch, state.t - MISSION.t0, scratch.jd);
      viewer.clock.currentTime = scratch.jd;
      const sunPos = Cesium.Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(
        scratch.jd,
        scratch.sunPos
      );
      const icrf = Cesium.Transforms.computeIcrfToFixedMatrix(scratch.jd, scratch.mat);
      let dir = sunPos;
      if (icrf) {
        dir = Cesium.Matrix3.multiplyByVector(icrf, sunPos, scratch.dir);
      }
      Cesium.Cartesian3.normalize(dir, state.sunDir);
      const pad = mission.pad;
      const up = Cesium.Cartesian3.normalize(pad.up, new Cesium.Cartesian3());
      const elev = Cesium.Math.toDegrees(Math.asin(Cesium.Math.clamp(
        Cesium.Cartesian3.dot(state.sunDir, up), -1, 1
      )));
      const az = Cesium.Math.toDegrees(Math.atan2(
        Cesium.Cartesian3.dot(state.sunDir, pad.east),
        Cesium.Cartesian3.dot(state.sunDir, pad.north)
      ));
      state.sunElev = elev;
      state.sunAz = (az + 360) % 360;
      applyDaylight(elev);
    }
    const s = mission.sampleAt(state.t);
    state.vehicleSun = sunFactor(s.pos, state.sunDir);
    return hourWrapped;
  }

  function syncEpoch() {
    const utcMs = state.epochDayMs + state.baseHour * 3600 * 1000 - state.tzOffset * 60000;
    scratch.epoch = Cesium.JulianDate.fromDate(new Date(utcMs));
    lastSun = 0;
  }

  scene.preRender.addEventListener(() => {
    const now = performance.now();
    const dt = Math.min(0.08, Math.max(0.0005, (now - last) / 1000));
    last = now;

    if (state.running && !state.ended) {
      state.t += dt * state.speed;
      if (state.t >= MISSION.tEnd) {
        state.t = MISSION.tEnd;
        state.running = false;
        state.ended = true;
      }
    }

    const hourWrapped = updateSun(now);
    voice.update(state.t, state.running && !state.ended);
    vehicle.update(state.t);
    observer.update(state.t);
    if (profileCard && !profileCard.hidden) profile.update(state.t);
    effects.update(state.t, dt, vehicle, state.sunDir, state.sunElev);
    clouds.update(dt);
    clouds.setSunElevation(state.sunElev);
    director.update(state.t, dt, vehicle);

    // ---- atmosphere
    const camera = viewer.camera;
    const fovy = camera.frustum.fovy || Cesium.Math.toRadians(60);
    const aspect = camera.frustum.aspectRatio ||
      viewer.canvas.clientWidth / Math.max(1, viewer.canvas.clientHeight);
    sky.render({
      position: camera.positionWC,
      right: camera.rightWC,
      up: camera.upWC,
      direction: camera.directionWC,
      fovy,
      aspect,
      sunDir: state.sunDir,
      exposure: state.exposure * state.weatherLight,
      time: now / 1000,
    });

    // ---- event banners
    if (state.running) {
      for (let i = state.lastEvent + 1; i < mission.events.length; i++) {
        const ev = mission.events[i];
        if (state.t < ev.t - 0.02) break;
        ui.showBanner(ev.title, ev.en);
        voice.event(ev.id, ev.title);
        state.lastEvent = i;
      }
    }

    // ---- HUD
    if (now - lastUi > 80) {
      lastUi = now;
      const sample = mission.sampleAt(state.t);
      const hh = Math.floor(hourWrapped);
      const mm = Math.floor((hourWrapped - hh) * 60);
      const ss = Math.floor((((hourWrapped - hh) * 60) - mm) * 60);
      const pad2 = (v) => String(v).padStart(2, "0");
      lastClockText = `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
      ui.update({
        t: state.t,
        sample,
        running: state.running,
        started: state.started,
        ended: state.ended,
        localClock: lastClockText,
        localHour: hourWrapped,
        sunElev: state.sunElev,
        sunAz: state.sunAz,
        vehicleSun: state.vehicleSun,
        lightState: lightLabel(state.sunElev),
        soundSpeed: speedOfSound(sample.alt),
        exposure: state.exposure,
        observer: observer.pos
          ? { lat: observer.lat, lon: observer.lon, focal: observer.focal }
          : null,
      });
      if (state.autoCam) ui.setCameraMode("auto", true);
    }

    // ---- twilight rocket-cloud viewing footprint
    if (now - lastCloud > 600) {
      lastCloud = now;
      const cloudSample = mission.sampleAt(state.t);
      const alt = Math.max(0, cloudSample.alt || 0);
      const horizon = alt > 1000
        ? Math.min(1400000, CLOUD_EARTH_R * Math.acos(CLOUD_EARTH_R / (CLOUD_EARTH_R + alt)))
        : 0;
      const carto = Cesium.Cartographic.fromCartesian(cloudSample.pos);
      const utcMs =
        state.epochDayMs + state.baseHour * 3600000 - state.tzOffset * 60000 +
        (state.t - MISSION.t0) * 1000;
      updateCloudArea(
        viewer,
        Cesium.Math.toDegrees(carto.longitude),
        Cesium.Math.toDegrees(carto.latitude),
        horizon,
        state.sunElev,
        utcMs
      );
      twilightBand.update(utcMs);
      refreshTransit(utcMs);
      transitPreview.setTime(utcMs);
      lastUtcMs = utcMs;
      const hourKey = Math.floor(utcMs / 3600000);
      if (weatherSeries && hourKey !== weatherHour) {
        weatherHour = hourKey;
        applyWeather(weatherSeries.at(utcMs));
      }
    }
    // 模拟窗口的时间运动由主时钟（点火 / 时间轴）驱动
    transitPreview.setMissionTime(state.t);

    // ---- target orbit line, revealed at orbital insertion
    ensureAscentTrail();
    if (!orbitBuilt && state.t >= MISSION.orbit - 0.5) {
      orbitBuilt = true;
      const orbitInfo = buildOrbitLine(SITE.orbit, SITE.lat, SITE.lon, SITE.azimuth);
      if (orbitInfo) {
        orbitEntity = viewer.entities.add({
          polyline: {
            positions: orbitInfo.positions,
            width: 2,
            arcType: Cesium.ArcType.NONE,
            material: new Cesium.PolylineGlowMaterialProperty({
              glowPower: 0.16,
              color: Cesium.Color.fromCssColorString("#6fd6f2").withAlpha(0.85),
            }),
          },
          position: orbitInfo.labelPos,
          label: {
            text: orbitInfo.text,
            font: "600 10px ui-monospace, SFMono-Regular, Menlo, monospace",
            fillColor: Cesium.Color.fromCssColorString("#cdefff"),
            showBackground: true,
            backgroundColor: Cesium.Color.fromCssColorString("#04121a").withAlpha(0.78),
            pixelOffset: new Cesium.Cartesian2(0, -12),
            scale: 0.9,
            distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 1e8),
          },
        });
      }
    }
    if (orbitEntity) orbitEntity.show = state.t >= MISSION.orbit - 0.5;
  });

  window.addEventListener("resize", () => {
    sky.resize(window.innerWidth, window.innerHeight);
  });

  // ---- load assets
  Promise.resolve(vehicle.load((p, step) => ui.setLoading(p, step)))
    .then(() => {
      ui.setLoading(0.9, "terrain");
      ui.setLoading(0.96, "models");
      director.update(MISSION.t0, 0.016, vehicle);
      // Keep the curtain up until the visible terrain quads have streamed in
      // (or the network is clearly too slow), so the first frame is not halved.
      const started = performance.now();
      const waitTiles = setInterval(() => {
        if (viewer.scene.globe.tilesLoaded || performance.now() - started > 9000) {
          clearInterval(waitTiles);
          ui.setLoading(1, "sky");
          ui.hideLoading();
        }
      }, 200);
    })
    .catch((err) => {
      console.error(err);
      ui.hideLoading();
    });

  new MissionBrowser({
    listEl: document.getElementById("missionList"),
    noteEl: document.getElementById("missionNote"),
    sourceEl: document.getElementById("missionSource"),
    refreshEl: document.getElementById("btnMissionRefresh"),
    filterEl: document.getElementById("missionFilters"),
    currentId: realMission ? realMission.id : "",
    scope: historicalMission ? "previous" : "upcoming",
  });

  window.__mission = { viewer, mission, state, vehicle, effects, director, ui, sky, voice, observer, profile };
}

function buildGrid(collection, pad) {
  const material = Cesium.Material.fromType("Color", {
    color: new Cesium.Color(0.45, 0.8, 0.9, 0.22),
  });
  const step = 200;
  for (let i = -5; i <= 5; i++) {
    const d = i * step;
    addLine(collection, pad, d, -1000, d, 1000, material);
    addLine(collection, pad, -1000, d, 1000, d, material);
  }
}

function addLine(collection, pad, e0, n0, e1, n1, material) {
  const p0 = new Cesium.Cartesian3(
    pad.position.x + pad.east.x * e0 + pad.north.x * n0 + pad.up.x * 0.4,
    pad.position.y + pad.east.y * e0 + pad.north.y * n0 + pad.up.y * 0.4,
    pad.position.z + pad.east.z * e0 + pad.north.z * n0 + pad.up.z * 0.4
  );
  const p1 = new Cesium.Cartesian3(
    pad.position.x + pad.east.x * e1 + pad.north.x * n1 + pad.up.x * 0.4,
    pad.position.y + pad.east.y * e1 + pad.north.y * n1 + pad.up.y * 0.4,
    pad.position.z + pad.east.z * e1 + pad.north.z * n1 + pad.up.z * 0.4
  );
  collection.add({ positions: [p0, p1], width: 1, material });
}

function speedOfSound(alt) {
  const h = Math.max(0, alt) / 1000;
  if (h < 11) return 340.3 - 4.1 * (h / 11) * 1.1;
  if (h < 25) return 295;
  return 295;
}

function lightLabel(elev) {
  if (elev > 6) return "白昼";
  if (elev > -0.9) return "金色时刻";
  if (elev > -6) return "暮光";
  return "夜间";
}

boot().catch((err) => {
  console.error(err);
  fatal(String(err && err.message ? err.message : err));
});
