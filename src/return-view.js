/* 载人返回全过程仿真：轨道段（真实轨道面推算）→ 制动点火 → 滑行 →
 * 推进舱分离 → 大底对准来流 → 再入界面 → 黑障 / 火流星 → 开伞 →
 * 防热大底分离 → 反推缓冲 → 着陆。
 *
 * 轨道段用轨道倾角 + 周期做解析推算（子星点经纬度 + 地球自转），
 * 因此地面轨迹会像真实神舟返回一样绕地球一圈：南印度洋 → 太平洋 →
 * 南大西洋点火 → 非洲 / 中东 / 中亚 → 新疆 → 东风着陆场。
 * 再入段从再入界面沿大圆航线插值到着陆场，高度 / 速度按参考锚点插值。 */
import { createImageryProvider, createTerrainProvider, resolvePadHeight } from "./terrain.js?v=14";

const T_START = -5700;         // 轨道段起点（点火前 95 分钟）
const T_OMSEP = -105;          // 轨道舱分离
const T_IGN = 0;               // 制动点火
const T_BURN_END = 160;        // 制动结束
const T_SMSEP = 1459;          // 推进舱分离 · 145 km
const T_TRIM = 1553;           // 大底对准来流 · 120 km
const T_ENTRY = 1629;          // 再入界面 · 100 km
const BLACKOUT = [1707, 2001]; // 黑障
const FIREBALL = [1699, 2014]; // 火流星
const T_CHUTE = 2151;          // 开伞 · 10 km
const T_MAIN = 2173;           // 主伞 · 8 km
const T_SHIELD = 2343;         // 防热大底分离 · 6 km
const T_LAND = 2928;           // 着陆
const ORBIT_ALT = 388000;
const ORBIT_PERIOD = 5538.8;   // 秒，约 92.3 分钟
const ENTRY_RANGE = 3660000;   // 145 km 分离点到着陆场的地面距离（约 3660 km）
const ENTRY_BEARING = 269;     // 分离点位于着陆场正西（中东 / 中亚方向）
const RAD = Math.PI / 180;

const $ = (id) => document.getElementById(id);
const num = (v, f) => (Number.isFinite(Number(v)) ? Number(v) : f);

function parse() {
  const p = new URLSearchParams(location.search);
  return {
    name: p.get("name") || "神舟返回",
    site: p.get("site") || "东风着陆场",
    lat: num(p.get("lat"), 41.31),
    lon: num(p.get("lon"), 100.08),
    net: p.get("net") || "",
    tz: p.get("tz") || "Asia/Shanghai",
    approx: p.get("approx") === "1",
  };
}

/* 按任务名识别飞船型号，决定外形配色、伞数与着陆方式。 */
function craftProfile(name) {
  const n = String(name || "");
  if (/shenzhou|神舟/i.test(n)) {
    return { label: "神舟飞船", landing: "land", chutes: 1, retro: true, om: true, chuteColor: "#f6efe2",
      body: "#d9dde3", shield: "#3a3f46", accent: "#c8452c" };
  }
  if (/soyuz|联盟/i.test(n)) {
    return { label: "联盟号", landing: "land", chutes: 1, retro: true, om: true, chuteColor: "#f4efe6",
      body: "#a9b0a6", shield: "#33383c", accent: "#7a8b6f" };
  }
  if (/starliner|星际客机/i.test(n)) {
    return { label: "星际客机", landing: "land", chutes: 3, retro: false, chuteColor: "#f2f4f8",
      body: "#e7ebf0", shield: "#2f353b", accent: "#1f6fd0" };
  }
  if (/orion|猎户座/i.test(n)) {
    return { label: "猎户座", landing: "water", chutes: 3, retro: false, chuteColor: "#f4f6fa",
      body: "#dfe4ea", shield: "#2b3138", accent: "#b8c4d4" };
  }
  return { label: "龙飞船", landing: "water", chutes: 4, retro: false, chuteColor: "#f4f7ff",
    body: "#eef2f7", shield: "#242a30", accent: "#0f5fb0" };
}

function glowTexture(color) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  grad.addColorStop(0, color.replace("ALPHA", "0.95"));
  grad.addColorStop(0.42, color.replace("ALPHA", "0.5"));
  grad.addColorStop(1, color.replace("ALPHA", "0"));
  g.fillStyle = grad;
  g.beginPath();
  g.arc(64, 64, 62, 0, Math.PI * 2);
  g.fill();
  return c;
}

function destination(latDeg, lonDeg, bearingDeg, distanceM) {
  const R = 6371000;
  const d = distanceM / R;
  const phi1 = latDeg * RAD;
  const lam1 = lonDeg * RAD;
  const az = bearingDeg * RAD;
  const sinPhi2 = Math.sin(phi1) * Math.cos(d) + Math.cos(phi1) * Math.sin(d) * Math.cos(az);
  const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
  const lam2 = lam1 + Math.atan2(Math.sin(az) * Math.sin(d) * Math.cos(phi1), Math.cos(d) - Math.sin(phi1) * Math.sin(phi2));
  return [(lam2 * 180) / Math.PI, (phi2 * 180) / Math.PI];
}

function bearingBetween(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * RAD;
  const p2 = lat2 * RAD;
  const dl = (lon2 - lon1) * RAD;
  return (
    Math.atan2(
      Math.sin(dl) * Math.cos(p2),
      Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)
    ) / RAD
  );
}

/* 目标高 altM 时，地面观测点能看见它的最大球面角半径（视线仰角 ≥ elevDeg）。
 * elevDeg = 0 即地平线极限，仰角越大可见范围越小。 */
function capAngleRad(altM, elevDeg) {
  const R = 6371000;
  const k = 1 + Math.max(0, altM) / R;
  const tan = Math.tan(elevDeg * RAD);
  const c = 1 / (k * Math.sqrt(1 + tan * tan));
  return Math.max(0.001, Math.acos(Math.max(-1, Math.min(1, c))) - elevDeg * RAD);
}

/* 火流星可观测范围：火流星是返回舱自身再入加热发光，与太阳无关，
 * 因此只由几何视距决定——每个时刻的可见区是一个以星下点为圆心、
 * 按当时高度换算的球面圆，整段弹道的可见范围就是这些圆的并集，
 * 外形为两端圆头的胶囊形（与观测示意一致）。 */
function haversineM(aLat, aLon, bLat, bLon) {
  const dLat = (bLat - aLat) * RAD;
  const dLon = (bLon - aLon) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/* 圆并集的边界：以轨迹中心为极点，按方位角扫一圈，取各圆沿该方位
 * 相交的最远距离，得到光滑外包络。 */
function envelopeRing(samples, elevDeg, seg = 192) {
  let cLat = 0;
  let cLon = 0;
  for (const s of samples) {
    cLat += s.lat;
    cLon += s.lon;
  }
  cLat /= samples.length;
  cLon /= samples.length;

  const radii = samples.map((s) => capAngleRad(s.alt, elevDeg) * 6371000);
  const dists = samples.map((s) => haversineM(cLat, cLon, s.lat, s.lon));
  const brgs = samples.map((s) => bearingBetween(cLat, cLon, s.lat, s.lon));

  const ring = [];
  for (let j = 0; j < seg; j++) {
    const az = (360 * j) / seg;
    let reach = 0;
    for (let i = 0; i < samples.length; i++) {
      const delta = (az - brgs[i]) * RAD;
      const off = dists[i] * Math.sin(delta);
      if (Math.abs(off) >= radii[i]) continue;
      const t = dists[i] * Math.cos(delta) + Math.sqrt(radii[i] * radii[i] - off * off);
      if (t > reach) reach = t;
    }
    const [lon, lat] = destination(cLat, cLon, az, Math.max(1, reach));
    ring.push(lon, lat);
  }
  return ring;
}

function addFireballBand(viewer, descent) {
  const CAPS = [
    { elev: 8, color: "#5fd2ff", outline: "#f2feff", alpha: 0.26, width: 3, dash: false, dy: 18, text: "火流星可见范围 · 视线仰角 ≥ 8°" },
    { elev: 20, color: "#ffb84f", outline: "#ffe6b8", alpha: 0.28, width: 2.4, dash: true, dy: 32, text: "最佳观测区 · 仰角 ≥ 20°" },
  ];
  const samples = [];
  for (let t = FIREBALL[0]; t <= FIREBALL[1]; t += 3) {
    const s = descent.at(t);
    const c = Cesium.Cartographic.fromCartesian(s.pos);
    if (!c) continue;
    samples.push({
      lat: Cesium.Math.toDegrees(c.latitude),
      lon: Cesium.Math.toDegrees(c.longitude),
      alt: s.alt,
    });
  }
  if (samples.length < 2) return [];

  const created = [];
  for (const cap of CAPS) {
    const ring = envelopeRing(samples, cap.elev);
    const fill = Cesium.Color.fromCssColorString(cap.color);
    const line = Cesium.Color.fromCssColorString(cap.outline);
    const entity = viewer.entities.add({
      polygon: {
        hierarchy: new Cesium.PolygonHierarchy(Cesium.Cartesian3.fromDegreesArray(ring)),
        material: fill.withAlpha(cap.alpha),
        classificationType: Cesium.ClassificationType.TERRAIN,
      },
      polyline: {
        positions: Cesium.Cartesian3.fromDegreesArray(ring.concat(ring.slice(0, 2))),
        width: cap.width,
        clampToGround: true,
        material: cap.dash
          ? new Cesium.PolylineDashMaterialProperty({ color: line.withAlpha(0.95), dashLength: 18 })
          : new Cesium.ColorMaterialProperty(line.withAlpha(0.95)),
      },
    });
    created.push(entity);

    const mid = samples[Math.floor(samples.length / 2)];
    created.push(
      viewer.entities.add({
        position: Cesium.Cartesian3.fromDegrees(mid.lon, mid.lat, 0),
        label: {
          text: cap.text,
          font: "600 10px ui-monospace, SFMono-Regular, Menlo, monospace",
          fillColor: line,
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString("#07121a").withAlpha(0.75),
          pixelOffset: new Cesium.Cartesian2(0, cap.dy),
          scale: 0.85,
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      })
    );
  }
  return created;
}

/* 在锚点之间做平滑插值（smoothstep，保证速度/高度连续可导） */
function piecewise(t, pts) {
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (t <= pts[i][0]) {
      const [t0, v0] = pts[i - 1];
      const [t1, v1] = pts[i];
      const f = (t - t0) / (t1 - t0);
      return v0 + (v1 - v0) * (f * f * (3 - 2 * f));
    }
  }
  return pts[pts.length - 1][1];
}

/* 高度锚点（海拔）：388 km 轨道 → 制动 → 滑行下降 → 再入 → 开伞 → 触地。
 * 触地高度取落点真实地面高程，保证返回舱停在地表而不是悬空 1 km。 */
function altAt(t, ground = 1000) {
  return piecewise(t, [
    [T_START, ORBIT_ALT],
    [T_IGN, ORBIT_ALT],
    [T_BURN_END, 385000],
    [T_SMSEP, 145000],
    [T_ENTRY, 100000],
    [1706, 80300],
    [1817, 56800],
    [2001, 39900],
    [2068, 28100],
    [2120, 16750],
    [T_CHUTE, 10000],
    [T_MAIN, 8070],
    [T_SHIELD, 6000],
    [T_LAND, Math.max(0, ground) + 1.3],
  ]);
}

/* 速度锚点（m/s，地心系相对速度，取自神舟 23 返回剖面） */
function speedAt(t) {
  return piecewise(t, [
    [T_START, 7313],
    [T_IGN, 7317],
    [T_BURN_END, 7182],
    [T_SMSEP, 7477],
    [T_ENTRY, 7530],
    [1706, 7540],
    [1817, 6767],
    [2001, 2801],
    [2016, 2382],
    [2068, 987],
    [2120, 294],
    [T_CHUTE, 188],
    [T_MAIN, 72],
    [T_SHIELD, 10],
    [T_LAND, 7],
  ]);
}

/* 过载锚点（g）：再入减速峰值出现在最大过载点，开伞后稳定在 1 g 附近 */
function gLoadAt(t) {
  return piecewise(t, [
    [T_START, 0],
    [T_ENTRY, 0],
    [1706, 0.08],
    [1817, 1.95],
    [2001, 3.19],
    [2016, 3.28],
    [2068, 2.46],
    [2120, 1.27],
    [T_CHUTE, 1.72],
    [T_MAIN, 1.04],
    [T_SHIELD, 1.0],
    [T_LAND, 1.0],
  ]);
}

/* 1 = 大底朝后（制动姿态，发动机朝前），0 = 大底朝前（再入姿态） */
function shieldAftAt(t) {
  const ramp = (a, b) => Math.max(0, Math.min(1, (t - a) / (b - a)));
  if (t <= T_TRIM) return 1;
  if (t <= T_ENTRY) return 1 - ramp(T_TRIM, T_ENTRY);
  return 0;
}

function attackAngleAt(t) {
  if (t < T_ENTRY) return 0;
  return Math.min(13, ((t - T_ENTRY) / 120) * 13);
}

function phaseOf(t) {
  if (t >= T_LAND - 0.5) return "已着陆";
  if (t >= T_MAIN) return "伞降";
  if (t >= BLACKOUT[1]) return "超声速减速";
  if (t >= BLACKOUT[0]) return "黑障";
  if (t >= T_ENTRY) return "再入";
  if (t >= T_BURN_END) return "滑行";
  if (t >= T_IGN) return "制动点火";
  return "在轨";
}

/* 落点地面高程：Open-Meteo 高程接口（含 CORS，海区返回 0）优先，
 * 失败再退回 Cesium 地形采样，取较大值避免落到地面以下。 */
async function groundElevation(lat, lon) {
  try {
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}`;
    const res = await fetch(url, { mode: "cors" });
    if (res.ok) {
      const json = await res.json();
      const h = Number(json?.elevation?.[0]);
      if (Number.isFinite(h) && h > -100) return Math.max(0, h);
    }
  } catch {
    /* 网络不可用时退回地形采样 */
  }
  return 0;
}

/* 轨道段子星点：u 为轨道幅角，倾角固定，经度叠加地球自转（t0 为锚定时刻） */
function orbitSubpoint(t, uEntry, node, incRad, t0 = T_ENTRY) {
  const n = (360 / ORBIT_PERIOD) * RAD;
  const u = uEntry + n * (t - t0);
  const lat = Math.asin(Math.sin(incRad) * Math.sin(u));
  const off = Math.atan2(Math.cos(incRad) * Math.sin(u), Math.cos(u));
  const lon = node + off - (360.9856 / 86164) * (t - t0) * RAD;
  let deg = (lon / RAD) % 360;
  if (deg > 180) deg -= 360;
  if (deg < -180) deg += 360;
  return [deg, lat / RAD];
}

/* 构建完整弹道：轨道段用轨道面推算，再入段沿大圆插值到着陆场 */
function buildDescent(lat, lon, groundH = 0) {
  const n = T_LAND - T_START;
  const alt = new Float64Array(n + 1);
  const spd = new Float64Array(n + 1);
  for (let i = 0; i <= n; i++) {
    const t = T_START + i;
    alt[i] = altAt(t, groundH);
    spd[i] = speedAt(t);
  }

  // 145 km 分离点：位于着陆场正西 3660 km，与再入走廊 / 轨道面衔接
  const [eLon, eLat] = destination(lat, lon, ENTRY_BEARING, ENTRY_RANGE);
  const incRad = Math.max(41.5, Math.abs(lat) + 0.2, Math.abs(eLat) + 0.2) * RAD;
  const uEntry = Math.asin(Math.max(-1, Math.min(1, Math.sin(eLat * RAD) / Math.sin(incRad))));
  const node = eLon * RAD - Math.atan2(Math.cos(incRad) * Math.sin(uEntry), Math.cos(uEntry));

  // 分离后沿“分离点 → 着陆场”的大圆飞行：地面距离由速度积分得到，
  // 并归一化到总航程，保证 T_LAND 时刻正好落在着陆场（落点与视角重合）。
  const dist = new Float64Array(n + 1);
  for (let i = 1; i <= n; i++) {
    const t = T_START + i;
    const step = t > T_SMSEP + 0.5 ? (spd[i - 1] + spd[i]) / 2 : 0;
    dist[i] = dist[i - 1] + step;
  }
  const scale = ENTRY_RANGE / Math.max(1, dist[n]);
  for (let i = 0; i <= n; i++) dist[i] *= scale;

  const pts = [];
  const geo = [];
  for (let i = 0; i <= n; i++) {
    const t = T_START + i;
    if (t <= T_SMSEP) {
      const [lo, la] = orbitSubpoint(t, uEntry, node, incRad, T_SMSEP);
      pts.push(Cesium.Cartesian3.fromDegrees(lo, la, alt[i]));
      geo.push([lo, la]);
    } else {
      // 再入段：沿大圆按剩余距离插值，末端精确落到着陆场
      const remain = Math.max(0, ENTRY_RANGE - dist[i]);
      const [lo, la] = destination(lat, lon, ENTRY_BEARING, remain);
      pts.push(Cesium.Cartesian3.fromDegrees(lo, la, alt[i]));
      geo.push([lo, la]);
    }
  }

  // 沿轨迹累计地面距离（轨道段 + 再入段）
  const cum = new Float64Array(n + 1);
  const R = 6371000;
  for (let i = 1; i <= n; i++) {
    const [lo0, la0] = geo[i - 1];
    const [lo1, la1] = geo[i];
    const dLat = (la1 - la0) * RAD;
    const dLon = (lo1 - lo0) * RAD;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(la0 * RAD) * Math.cos(la1 * RAD) * Math.sin(dLon / 2) ** 2;
    cum[i] = cum[i - 1] + 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  const total = cum[n];

  function at(t) {
    const c = Math.max(T_START, Math.min(T_LAND, t));
    const f = c - T_START;
    const i = Math.min(n - 1, Math.floor(f));
    const k = f - i;
    const j = i + 1;
    const pos = Cesium.Cartesian3.lerp(pts[i], pts[j], k, new Cesium.Cartesian3());
    const speed = spd[i] + (spd[j] - spd[i]) * k;
    const altitude = alt[i] + (alt[j] - alt[i]) * k;
    const done = cum[i] + (cum[j] - cum[i]) * k;
    const gLoad = Math.max(0, gLoadAt(c));
    return { pos, speed, alt: altitude, gLoad, toGo: total - done };
  }

  return { at, pts, geo, total, entry: { lon: eLon, lat: eLat }, orbit: { u0: uEntry, node, incRad, t0: T_SMSEP } };
}

/* 返回舱姿态：速度方向 + 大底朝向 + 再入攻角 */
function capsuleFrame(pos, vel, shieldAft, aoa) {
  const dir = Cesium.Cartesian3.normalize(vel, new Cesium.Cartesian3());
  const up = Cesium.Cartesian3.normalize(pos, new Cesium.Cartesian3());
  const axis = Cesium.Cartesian3.negate(dir, new Cesium.Cartesian3());
  if (aoa > 0.01) {
    const rad = (aoa * Math.PI) / 180;
    Cesium.Cartesian3.multiplyByScalar(axis, Math.cos(rad), axis);
    Cesium.Cartesian3.add(axis, Cesium.Cartesian3.multiplyByScalar(up, Math.sin(rad), new Cesium.Cartesian3()), axis);
  }
  if (shieldAft > 0.5) Cesium.Cartesian3.negate(axis, axis);
  const localZ = Cesium.Cartesian3.normalize(axis, new Cesium.Cartesian3());
  // 垂直下降时 localZ 与地心方向几乎平行，叉乘会退化，需要换参考轴
  let localX = Cesium.Cartesian3.cross(localZ, up, new Cesium.Cartesian3());
  if (Cesium.Cartesian3.magnitude(localX) < 1e-5) {
    localX = Cesium.Cartesian3.cross(localZ, Cesium.Cartesian3.UNIT_Z, new Cesium.Cartesian3());
  }
  if (Cesium.Cartesian3.magnitude(localX) < 1e-5) {
    localX = Cesium.Cartesian3.cross(localZ, Cesium.Cartesian3.UNIT_X, new Cesium.Cartesian3());
  }
  Cesium.Cartesian3.normalize(localX, localX);
  const localY = Cesium.Cartesian3.cross(localZ, localX, new Cesium.Cartesian3());
  const m = new Cesium.Matrix3();
  Cesium.Matrix3.setColumn(m, 0, localX, m);
  Cesium.Matrix3.setColumn(m, 1, localY, m);
  Cesium.Matrix3.setColumn(m, 2, localZ, m);
  return { quat: Cesium.Quaternion.fromRotationMatrix(m), dir, up };
}

function canopyTexture() {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(64, 60, 6, 64, 64, 62);
  grad.addColorStop(0, "rgba(255,255,255,0.95)");
  grad.addColorStop(0.62, "rgba(246,246,250,0.72)");
  grad.addColorStop(1, "rgba(240,244,255,0)");
  g.fillStyle = grad;
  g.beginPath();
  g.arc(64, 64, 62, 0, Math.PI * 2);
  g.fill();
  return c;
}

async function boot() {
  const info = parse();
  const craft = craftProfile(info.name);
  const landMs = Date.parse(info.net);
  const hasLand = Number.isFinite(landMs);

  $("rtTitle").textContent = info.name;
  $("rtSite").textContent = `${info.site} · ${craft.label}`;
  $("rtSiteName").textContent = info.site;
  $("rtCraft").textContent = `${craft.label} · ${craft.landing === "water" ? "海上溅落" : "陆地着陆"} · ${craft.chutes} 伞`;
  $("rtCoord").textContent = `${info.lat.toFixed(3)}°, ${info.lon.toFixed(3)}°${info.approx ? "（近似）" : ""}`;
  $("rtBanner").innerHTML = craft.landing === "water"
    ? "<b>SPLASHDOWN</b><span>返回舱已溅落</span>"
    : "<b>TOUCHDOWN</b><span>返回舱已着陆</span>";
  if (info.approx) {
    const note = $("rtNote");
    if (note) note.textContent += "溅落区坐标取该海区中心，实际落点由任务方现场公布。";
  }
  document.title = `${info.name} · 再入与着陆`;

  const fmt = (ms) => {
    const d = new Date(ms);
    const p = (v) => String(v).padStart(2, "0");
    return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
  };
  $("rtLandTime").textContent = hasLand ? fmt(landMs) : "—";

  const terrain = await createTerrainProvider();
  // 以渲染所用的地形高程为准（保证返回舱停在地表、与落点视角重合），
  // 地形取不到时再退回高程接口。
  const terrainH = await resolvePadHeight(terrain, info.lon, info.lat);
  const groundH = terrainH > 5 ? terrainH : Math.max(0, await groundElevation(info.lat, info.lon));
  const descent = buildDescent(info.lat, info.lon, groundH);
  $("rtTrack").textContent = `${(descent.total / 1000).toFixed(0)} km`;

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
    scene3DOnly: true,
    requestRenderMode: false,
  });
  viewer.imageryLayers.addImageryProvider(await createImageryProvider());
  for (const ref of ["World_Transportation", "World_Boundaries_and_Places"]) {
    const layer = viewer.imageryLayers.addImageryProvider(new Cesium.UrlTemplateImageryProvider({
      url: `https://server.arcgisonline.com/ArcGIS/rest/services/Reference/${ref}/MapServer/tile/{z}/{y}/{x}`,
      tilingScheme: new Cesium.WebMercatorTilingScheme(),
      maximumLevel: 19,
    }));
    layer.alpha = ref === "World_Transportation" ? 0.85 : 1;
  }
  viewer.scene.globe.depthTestAgainstTerrain = true;
  if (viewer.scene.skyAtmosphere) viewer.scene.skyAtmosphere.show = true;
  if (viewer.scene.fog) viewer.scene.fog.enabled = true;
  // 让光照随主时钟变化：真实昼夜与太阳高度
  viewer.scene.globe.enableLighting = true;
  viewer.scene.globe.dynamicAtmosphereLighting = true;
  viewer.scene.globe.dynamicAtmosphereLightingFromSun = true;
  viewer.scene.globe.atmosphereLightIntensity = 12;

  if (hasLand) {
    viewer.clock.currentTime = Cesium.JulianDate.fromDate(new Date(landMs - (T_LAND - T_START) * 1000));
    viewer.clock.shouldAnimate = false;
  }

  const state = {
    t: T_START,
    playing: false,
    speed: 8,
    follow: true,
    zoom: 1,
  };
  let sample = descent.at(state.t);
  let frame = capsuleFrame(sample.pos, Cesium.Cartesian3.subtract(descent.at(T_START + 1).pos, descent.at(T_START).pos, new Cesium.Cartesian3()), shieldAftAt(state.t), 0);

  const capsulePos = new Cesium.CallbackProperty(() => sample.pos, false);
  const capsuleOri = new Cesium.CallbackProperty(() => frame.quat, false);

  viewer.entities.add({
    position: capsulePos,
    orientation: capsuleOri,
    cylinder: {
      length: 2.6,
      topRadius: 0.62,
      bottomRadius: 1.95,
      slices: 24,
      material: Cesium.Color.fromCssColorString(craft.body),
      outline: true,
      outlineColor: Cesium.Color.fromCssColorString(craft.accent).withAlpha(0.7),
    },
  });

  // 防热大底：分离后脱离下落
  const shieldPos = new Cesium.Cartesian3();
  const shieldEntity = viewer.entities.add({
    position: new Cesium.CallbackProperty(() => shieldPos, false),
    orientation: capsuleOri,
    cylinder: {
      length: 0.4,
      topRadius: 1.95,
      bottomRadius: 1.95,
      slices: 24,
      material: Cesium.Color.fromCssColorString(craft.shield),
    },
  });

  // 推进舱 / 服务舱：舱体 + 两侧太阳翼 + 主发动机喷管
  const smPos = new Cesium.Cartesian3();
  const smEntity = viewer.entities.add({
    position: new Cesium.CallbackProperty(() => smPos, false),
    orientation: capsuleOri,
    cylinder: {
      length: 5.4,
      topRadius: 1.5,
      bottomRadius: 1.5,
      slices: 20,
      material: Cesium.Color.fromCssColorString("#b9c2cc"),
      outline: true,
      outlineColor: Cesium.Color.fromCssColorString("#5a636d"),
    },
    show: true,
  });
  const smPanels = [];
  for (const sgn of [-1, 1]) {
    smPanels.push(viewer.entities.add({
      position: new Cesium.CallbackProperty(() => {
        const side = Cesium.Cartesian3.cross(frame.dir, frame.up, new Cesium.Cartesian3());
        Cesium.Cartesian3.normalize(side, side);
        return Cesium.Cartesian3.add(smPos, Cesium.Cartesian3.multiplyByScalar(side, sgn * 4.6, new Cesium.Cartesian3()), new Cesium.Cartesian3());
      }, false),
      orientation: capsuleOri,
      box: {
        dimensions: new Cesium.Cartesian3(6.4, 0.12, 2.6),
        material: Cesium.Color.fromCssColorString("#20304a"),
        outline: true,
        outlineColor: Cesium.Color.fromCssColorString("#8fb6d8").withAlpha(0.55),
      },
    }));
  }
  const smNozzle = viewer.entities.add({
    position: new Cesium.CallbackProperty(
      () => Cesium.Cartesian3.add(smPos, Cesium.Cartesian3.multiplyByScalar(frame.dir, 2.8, new Cesium.Cartesian3()), new Cesium.Cartesian3()),
      false
    ),
    orientation: capsuleOri,
    cylinder: {
      length: 1.3,
      topRadius: 0.95,
      bottomRadius: 0.35,
      slices: 16,
      material: Cesium.Color.fromCssColorString("#6b7480"),
    },
  });

  // 轨道舱（神舟 / 联盟）：制动前 105 s 分离
  const omPos = new Cesium.Cartesian3();
  const omEntity = craft.om
    ? viewer.entities.add({
        position: new Cesium.CallbackProperty(() => omPos, false),
        orientation: capsuleOri,
        cylinder: {
          length: 3.4,
          topRadius: 1.25,
          bottomRadius: 1.25,
          slices: 20,
          material: Cesium.Color.fromCssColorString("#d7dce2"),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString("#78818c"),
        },
      })
    : null;
  const omPanels = [];
  if (craft.om) {
    for (const sgn of [-1, 1]) {
      omPanels.push(viewer.entities.add({
        position: new Cesium.CallbackProperty(() => {
          const side = Cesium.Cartesian3.cross(frame.dir, frame.up, new Cesium.Cartesian3());
          Cesium.Cartesian3.normalize(side, side);
          return Cesium.Cartesian3.add(omPos, Cesium.Cartesian3.multiplyByScalar(side, sgn * 3.4, new Cesium.Cartesian3()), new Cesium.Cartesian3());
        }, false),
        orientation: capsuleOri,
        box: {
          dimensions: new Cesium.Cartesian3(4.6, 0.1, 2.2),
          material: Cesium.Color.fromCssColorString("#20304a"),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString("#8fb6d8").withAlpha(0.55),
        },
      }));
    }
  }
  let omDetached = null;
  let smDetached = null;
  let shieldDetached = null;

  /* 空间站：按任务选型号——神舟/联盟对接天宫，其余对国际空间站。
   * 与飞船共用同一轨道面，制动点火前一起绕地飞行。 */
  const orbit = descent.orbit;
  const isTiangong = /shenzhou|神舟/i.test(info.name);
  const stationName = isTiangong ? "天宫空间站" : "国际空间站";
  const stBase = new Cesium.Cartesian3();
  const stQuat = new Cesium.Quaternion();
  const stRot = new Cesium.Matrix3();
  const stCallback = (fn) => new Cesium.CallbackProperty(fn, false);
  function orbitPoint(t, altM) {
    const [lo, la] = orbitSubpoint(t, orbit.u0, orbit.node, orbit.incRad, orbit.t0);
    return Cesium.Cartesian3.fromDegrees(lo, la, altM);
  }
  function stPoint(x, y, z) {
    return Cesium.Cartesian3.add(
      stBase,
      Cesium.Matrix3.multiplyByVector(stRot, new Cesium.Cartesian3(x, y, z), new Cesium.Cartesian3()),
      new Cesium.Cartesian3()
    );
  }
  const stHull = Cesium.Color.fromCssColorString("#d5dbe2");
  const stLab = Cesium.Color.fromCssColorString("#c3cbd4");
  const stTruss = Cesium.Color.fromCssColorString("#a8b1bb");
  const stLine = Cesium.Color.fromCssColorString("#6f7a86");
  const stPanel = Cesium.Color.fromCssColorString("#1a2f4e");
  const stPanelLine = Cesium.Color.fromCssColorString("#7fa8d4").withAlpha(0.55);
  const stPart = (shape, x, y, z) =>
    viewer.entities.add({
      position: stCallback(() => stPoint(x, y, z)),
      orientation: stCallback(() => stQuat),
      ...shape,
    });
  const stLabel = {
    text: stationName,
    font: "600 10px 'Inter', sans-serif",
    fillColor: Cesium.Color.fromCssColorString("#cfe6ff"),
    outlineColor: Cesium.Color.fromCssColorString("#07121a"),
    outlineWidth: 3,
    style: Cesium.LabelStyle.FILL_AND_OUTLINE,
    pixelOffset: new Cesium.Cartesian2(0, -24),
  };
  const cyl = (len, r, mat) => ({
    cylinder: { length: len, topRadius: r, bottomRadius: r, slices: 22, material: mat, outline: true, outlineColor: stLine },
  });
  const panel = (x, y, z) => ({
    box: {
      dimensions: new Cesium.Cartesian3(x, y, z),
      material: stPanel,
      outline: true,
      outlineColor: stPanelLine,
    },
  });
  const shell = (x, y, z, mat) => ({
    box: {
      dimensions: new Cesium.Cartesian3(x, y, z),
      material: mat,
      outline: true,
      outlineColor: stLine,
    },
  });

  if (isTiangong) {
    // 天和核心舱（沿飞行方向）+ 对接端口
    stPart({ ...cyl(16.6, 2.1, stHull), label: stLabel }, 0, 0, 0);
    stPart(cyl(1.6, 0.75, stTruss), 0, 0, 9.1);
    // 问天 / 梦天实验舱（横向 T 字构型）
    for (const sgn of [-1, 1]) {
      stPart(shell(8.8, 4.2, 4.2, stLab), sgn * 8.6, 0, 0);
      // 实验舱大型柔性太阳翼
      stPart(panel(26, 0.14, 6.4), sgn * 26.5, 0, 0);
      // 核心舱太阳翼
      stPart(panel(14, 0.12, 4.2), sgn * 10, 0, -6.6);
      // 实验舱外挂载荷 / 散热片
      stPart(shell(2.2, 0.2, 3.4, stTruss), sgn * 8.6, 3.1, 0);
    }
  } else {
    // 国际空间站：加压舱段 + 主桁架 + 四组太阳翼
    stPart({ ...cyl(15, 4.2, stHull), label: stLabel }, 0, 0, 0);
    stPart(shell(44, 1.1, 1.1, stTruss), 0, 0, -8.6);
    for (const sgn of [-1, 1]) {
      stPart(shell(7.6, 4.2, 4.2, stLab), sgn * 9.4, 0, 0);
      stPart(cyl(5.4, 2.1, stHull), sgn * 9.4, 0, 7.6);
      // 桁架两端各两组太阳翼
      stPart(panel(0.18, 14, 4.8), sgn * 11.5, 10.6, -8.6);
      stPart(panel(0.18, 14, 4.8), sgn * 11.5, -10.6, -8.6);
      stPart(panel(0.18, 14, 4.8), sgn * 19.5, 10.6, -8.6);
      stPart(panel(0.18, 14, 4.8), sgn * 19.5, -10.6, -8.6);
      // 散热板
      stPart(panel(0.14, 8, 5.2), sgn * 15.5, 0, -8.6);
    }
  }

  const canopyImg = canopyTexture();
  const canopies = [];
  const chuteLines = [];
  for (let i = 0; i < craft.chutes; i++) {
    const ang = (i / craft.chutes) * Math.PI * 2;
    const spread = craft.chutes === 1 ? 0 : 10 + craft.chutes * 1.2;
    const offX = Math.cos(ang) * spread;
    const offY = Math.sin(ang) * spread;
    canopies.push(viewer.entities.add({
      position: new Cesium.CallbackProperty(() => {
        const up = frame.up;
        const side = Cesium.Cartesian3.cross(frame.dir, up, new Cesium.Cartesian3());
        const back = Cesium.Cartesian3.cross(side, up, new Cesium.Cartesian3());
        return Cesium.Cartesian3.add(
          Cesium.Cartesian3.add(sample.pos, Cesium.Cartesian3.multiplyByScalar(up, 22, new Cesium.Cartesian3()), new Cesium.Cartesian3()),
          Cesium.Cartesian3.add(
            Cesium.Cartesian3.multiplyByScalar(back, offX, new Cesium.Cartesian3()),
            Cesium.Cartesian3.multiplyByScalar(side, offY, new Cesium.Cartesian3()),
            new Cesium.Cartesian3()
          ),
          new Cesium.Cartesian3()
        );
      }, false),
      billboard: {
        image: canopyImg,
        width: craft.chutes === 1 ? 24 : 13,
        height: craft.chutes === 1 ? 19 : 10,
        sizeInMeters: true,
        color: Cesium.Color.fromCssColorString(craft.chuteColor).withAlpha(0.9),
        show: false,
      },
    }));
    chuteLines.push(viewer.entities.add({
      polyline: {
        positions: new Cesium.CallbackProperty(() => {
          const up = frame.up;
          const side = Cesium.Cartesian3.cross(frame.dir, up, new Cesium.Cartesian3());
          const back = Cesium.Cartesian3.cross(side, up, new Cesium.Cartesian3());
          const top = Cesium.Cartesian3.add(
            Cesium.Cartesian3.add(sample.pos, Cesium.Cartesian3.multiplyByScalar(up, 21, new Cesium.Cartesian3()), new Cesium.Cartesian3()),
            Cesium.Cartesian3.add(
              Cesium.Cartesian3.multiplyByScalar(back, offX * 0.8, new Cesium.Cartesian3()),
              Cesium.Cartesian3.multiplyByScalar(side, offY * 0.8, new Cesium.Cartesian3()),
              new Cesium.Cartesian3()
            ),
            new Cesium.Cartesian3()
          );
          return [sample.pos, top];
        }, false),
        width: 1,
        material: Cesium.Color.fromCssColorString("#e8eef8").withAlpha(0.55),
        show: false,
      },
    }));
  }

  const plasmaEntity = viewer.entities.add({
    position: capsulePos,
    billboard: {
      image: glowTexture("rgba(255,140,60,ALPHA)"),
      width: 12,
      height: 12,
      sizeInMeters: true,
      color: Cesium.Color.fromCssColorString("#ff8a44").withAlpha(0.75),
      show: false,
    },
  });

  const FIRE_TRAIL = 16;
  const fireTrail = [];
  for (let i = 1; i <= FIRE_TRAIL; i++) {
    fireTrail.push(viewer.entities.add({
      position: new Cesium.CallbackProperty(() => descent.at(state.t - i * 0.55).pos, false),
      billboard: {
        image: glowTexture("rgba(255,170,90,ALPHA)"),
        width: 26 - i * 0.6,
        height: 14 - i * 0.35,
        sizeInMeters: true,
        color: Cesium.Color.fromCssColorString("#ffb070").withAlpha(0.5),
        show: false,
      },
    }));
  }

  // 火流星轨迹：把已飞过的一段弹道单独提亮描边，形成发光尾迹
  const fireStreak = viewer.entities.add({
    polyline: {
      positions: new Cesium.CallbackProperty(() => {
        const list = [];
        for (let k = 34; k >= 0; k--) list.push(descent.at(state.t - k * 0.9).pos);
        return list;
      }, false),
      width: 9,
      material: new Cesium.PolylineGlowMaterialProperty({
        color: Cesium.Color.fromCssColorString("#ff7a2f").withAlpha(0.85),
        glowPower: 0.42,
        taperPower: 0.42,
      }),
      show: false,
    },
  });

  // 火流星轨迹：整段预先取样，出现后以炽热双层发光重点着色
  const fireArcPts = descent.pts.slice(
    Math.round(FIREBALL[0] - T_START),
    Math.round(FIREBALL[1] - T_START) + 1
  );
  const fireArc = viewer.entities.add({
    polyline: {
      positions: fireArcPts,
      width: 12,
      material: new Cesium.PolylineGlowMaterialProperty({
        color: Cesium.Color.fromCssColorString("#ff4a00").withAlpha(0.4),
        glowPower: 0.55,
      }),
      show: false,
    },
  });
  const fireArcCore = viewer.entities.add({
    polyline: {
      positions: fireArcPts,
      width: 3.2,
      material: new Cesium.PolylineGlowMaterialProperty({
        color: Cesium.Color.fromCssColorString("#ffe0a3").withAlpha(0.95),
        glowPower: 0.22,
      }),
      show: false,
    },
  });

  const retroEntity = viewer.entities.add({
    position: new Cesium.CallbackProperty(
      () => Cesium.Cartesian3.add(sample.pos, Cesium.Cartesian3.multiplyByScalar(frame.dir, 2.6, new Cesium.Cartesian3()), new Cesium.Cartesian3()),
      false
    ),
    billboard: {
      image: glowTexture("rgba(255,214,150,ALPHA)"),
      width: 5,
      height: 8,
      sizeInMeters: true,
      color: Cesium.Color.fromCssColorString("#ffd08a").withAlpha(0.92),
      show: false,
    },
  });

  const hitColor = craft.landing === "water" ? "#bfe6ff" : "#d8c9a8";
  const hitEntity = viewer.entities.add({
    position: Cesium.Cartesian3.fromDegrees(info.lon, info.lat, 0),
    ellipse: {
      semiMajorAxis: new Cesium.CallbackProperty(() => Math.max(1, (state.t - T_LAND + 0.2) * 24), false),
      semiMinorAxis: new Cesium.CallbackProperty(() => Math.max(1, (state.t - T_LAND + 0.2) * 24), false),
      material: new Cesium.CallbackProperty(
        () => Cesium.Color.fromCssColorString(hitColor).withAlpha(Math.max(0, 0.55 - (state.t - T_LAND) * 0.045)),
        false
      ),
      height: 0,
      heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      show: false,
    },
  });

  if (craft.landing === "water") {
    viewer.entities.add({
      position: Cesium.Cartesian3.fromDegrees(info.lon + 0.004, info.lat + 0.002, 0),
      point: { pixelSize: 6, color: Cesium.Color.fromCssColorString("#9beeff"), heightReference: Cesium.HeightReference.CLAMP_TO_GROUND },
      label: {
        text: "回收船",
        font: "500 10px 'Inter', sans-serif",
        fillColor: Cesium.Color.fromCssColorString("#9beeff"),
        outlineColor: Cesium.Color.fromCssColorString("#04121a"),
        outlineWidth: 2,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new Cesium.Cartesian2(0, -12),
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        show: new Cesium.CallbackProperty(() => state.t >= T_LAND - 30, false),
      },
    });
  }

  viewer.entities.add({
    position: Cesium.Cartesian3.fromDegrees(info.lon, info.lat, 0),
    point: { pixelSize: 9, color: Cesium.Color.fromCssColorString("#ffb24d"), outlineColor: Cesium.Color.BLACK, outlineWidth: 2, heightReference: Cesium.HeightReference.CLAMP_TO_GROUND },
    label: {
      text: `着陆场 · ${info.site}`,
      font: "600 12px 'Inter', sans-serif",
      fillColor: Cesium.Color.fromCssColorString("#ffd6a3"),
      outlineColor: Cesium.Color.fromCssColorString("#120c05"),
      outlineWidth: 3,
      style: Cesium.LabelStyle.FILL_AND_OUTLINE,
      pixelOffset: new Cesium.Cartesian2(0, -18),
      heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    },
  });

  // 轨道段起点
  viewer.entities.add({
    position: descent.pts[0],
    point: { pixelSize: 6, color: Cesium.Color.fromCssColorString("#9beeff") },
    label: {
      text: "轨道段起点",
      font: "500 10px 'Inter', sans-serif",
      fillColor: Cesium.Color.fromCssColorString("#bfefff"),
      outlineColor: Cesium.Color.fromCssColorString("#04121a"),
      outlineWidth: 2,
      style: Cesium.LabelStyle.FILL_AND_OUTLINE,
      pixelOffset: new Cesium.Cartesian2(0, -14),
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    },
  });

  // 制动点火点
  {
    const idx = Math.round(T_IGN - T_START);
    viewer.entities.add({
      position: descent.pts[idx],
      point: { pixelSize: 7, color: Cesium.Color.fromCssColorString("#ffb84f") },
      label: {
        text: "制动点火",
        font: "500 10px 'Inter', sans-serif",
        fillColor: Cesium.Color.fromCssColorString("#ffd9a0"),
        outlineColor: Cesium.Color.fromCssColorString("#150d04"),
        outlineWidth: 2,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new Cesium.Cartesian2(0, -14),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
  }

  // 完整返回轨迹：一条连续弧线（青白主轨迹 + 再入段琥珀高亮叠加）
  const arcPts = [];
  for (let i = 0; i < descent.pts.length; i += 3) arcPts.push(descent.pts[i]);
  arcPts.push(descent.pts[descent.pts.length - 1]);
  viewer.entities.add({
    polyline: {
      positions: arcPts,
      width: 2,
      arcType: Cesium.ArcType.NONE,
      material: new Cesium.PolylineGlowMaterialProperty({
        color: Cesium.Color.fromCssColorString("#c8ecff").withAlpha(0.7),
        glowPower: 0.12,
      }),
      depthFailMaterial: new Cesium.ColorMaterialProperty(
        Cesium.Color.fromCssColorString("#c8ecff").withAlpha(0.3)
      ),
    },
  });
  const entryPts = descent.pts.slice(Math.round(T_SMSEP - T_START));
  viewer.entities.add({
    polyline: {
      positions: entryPts,
      width: 3,
      arcType: Cesium.ArcType.NONE,
      material: new Cesium.PolylineGlowMaterialProperty({
        color: Cesium.Color.fromCssColorString("#ffb24d").withAlpha(0.85),
        glowPower: 0.16,
      }),
      depthFailMaterial: new Cesium.ColorMaterialProperty(
        Cesium.Color.fromCssColorString("#ffb24d").withAlpha(0.35)
      ),
    },
  });

  // 关键航点
  for (const wp of [
    { t: T_ENTRY, text: "再入界面 · 100 km" },
    { t: T_CHUTE, text: "开伞 · 10 km" },
  ]) {
    const pos = descent.pts[Math.round(wp.t - T_START)];
    if (!pos) continue;
    viewer.entities.add({
      position: pos,
      point: { pixelSize: 6, color: Cesium.Color.fromCssColorString("#ffd9a0") },
      label: {
        text: wp.text,
        font: "500 10px 'Inter', sans-serif",
        fillColor: Cesium.Color.fromCssColorString("#ffe4bd"),
        outlineColor: Cesium.Color.fromCssColorString("#150d04"),
        outlineWidth: 2,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new Cesium.Cartesian2(0, -13),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
  }

  // 火流星可观测范围（贴地走廊，可开关）
  const bandEntities = addFireballBand(viewer, descent);
  const bandBtn = $("rtBandToggle");
  if (bandBtn) {
    bandBtn.addEventListener("click", () => {
      const on = !bandBtn.classList.contains("active");
      bandBtn.classList.toggle("active", on);
      bandEntities.forEach((e) => {
        e.show = on;
      });
    });
  }

  const EVENTS = [
    { t: -105, id: "omsep", title: "轨道舱分离", en: "ORBITAL MODULE SEP", detail: "点火前 105 s" },
    { t: T_IGN, id: "burn", title: "制动点火", en: "DEORBIT BURN", detail: "持续 160 s，降轨至再入走廊" },
    { t: T_BURN_END, id: "burnend", title: "制动结束", en: "BURN CUTOFF", detail: "转入滑行段" },
    { t: T_SMSEP, id: "modsep", title: "推进舱分离", en: "SERVICE MODULE SEP", detail: "高度 145 km" },
    { t: T_TRIM, id: "trim", title: "大底对准来流", en: "HEAT SHIELD FORWARD", detail: "高度 120 km，建立再入攻角" },
    { t: T_ENTRY, id: "entry", title: "再入界面", en: "ENTRY INTERFACE", detail: "高度 100 km" },
    { t: BLACKOUT[0], id: "blackout", title: "进入黑障", en: "COMM BLACKOUT", detail: "高度 80 km，等离子鞘" },
    { t: 1817, id: "heat", title: "峰值加热", en: "PEAK HEATING", detail: "防热大底承受最高热流" },
    { t: BLACKOUT[1], id: "recover", title: "恢复通信", en: "SIGNAL RECOVERED", detail: "高度 40 km" },
    { t: 2016, id: "maxg", title: "最大过载", en: "MAX DECELERATION", detail: "约 3.3 g" },
    { t: T_CHUTE, id: "chute", title: "开伞", en: "DROGUE CHUTE", detail: "高度 10 km" },
    { t: T_MAIN, id: "main", title: craft.chutes > 1 ? `主伞 × ${craft.chutes}` : "主伞", en: "MAIN CHUTE", detail: "高度 8 km" },
    { t: T_SHIELD, id: "shield", title: "防热大底分离", en: "HEAT SHIELD JETTISON", detail: "高度 6 km" },
    ...(craft.retro ? [{ t: T_LAND - 2, id: "retro", title: "软着陆发动机", en: "SOFT LANDING MOTORS", detail: "触地前点火缓冲" }] : []),
    craft.landing === "water"
      ? { t: T_LAND, id: "land", title: "溅落", en: "SPLASHDOWN", detail: "返回舱落水" }
      : { t: T_LAND, id: "land", title: "着陆", en: "TOUCHDOWN", detail: "返回舱触地" },
  ];
  const listEl = $("rtEvents");
  listEl.innerHTML = EVENTS.map(
    (e) => `<li data-id="${e.id}"><i></i><div><b>${e.title}</b><span>${e.en}</span></div><small>${e.detail}</small></li>`
  ).join("");
  const eventEls = [...listEl.querySelectorAll("li")];

  const metFmt = (t) => {
    const s = Math.round(t);
    const a = Math.abs(s);
    const p = (v) => String(Math.floor(v)).padStart(2, "0");
    const h = Math.floor(a / 3600);
    const m = Math.floor((a % 3600) / 60);
    const sec = a % 60;
    return h > 0 ? `T${s < 0 ? "−" : "+"}${p(h)}:${p(m)}:${p(sec)}` : `T${s < 0 ? "−" : "+"}${p(m)}:${p(sec)}`;
  };

  function clockText(t) {
    if (!hasLand) return "—";
    const ms = landMs - (T_LAND - t) * 1000;
    const d = new Date(ms);
    const p = (v) => String(v).padStart(2, "0");
    const bj = new Date(ms + 8 * 3600 * 1000);
    return `北京 ${p(bj.getUTCHours())}:${p(bj.getUTCMinutes())}:${p(bj.getUTCSeconds())} · UTC ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
  }

  function updateScene() {
    sample = descent.at(state.t);
    const vel = Cesium.Cartesian3.subtract(
      descent.at(Math.min(T_LAND, state.t + 1.5)).pos,
      descent.at(Math.max(T_START, state.t - 1.5)).pos,
      new Cesium.Cartesian3()
    );
    frame = capsuleFrame(sample.pos, vel, shieldAftAt(state.t), attackAngleAt(state.t));

    const chuteOn = state.t >= T_CHUTE && state.t < T_LAND - 0.2;
    canopies.forEach((c) => { c.billboard.show = chuteOn; });
    chuteLines.forEach((l) => { l.polyline.show = chuteOn; });

    /* ---- 组合体分离：轨道舱 → 推进舱 → 防热大底，分离后各自漂移远去 ---- */
    const along = shieldAftAt(state.t) > 0.5 ? 1 : -1;
    const sideV = Cesium.Cartesian3.normalize(Cesium.Cartesian3.cross(frame.dir, frame.up, new Cesium.Cartesian3()), new Cesium.Cartesian3());
    const put = (out, pos, dir, dist) => Cesium.Cartesian3.add(pos, Cesium.Cartesian3.multiplyByScalar(dir, dist, new Cesium.Cartesian3()), out);

    // 防热大底
    if (state.t < T_SHIELD) {
      put(shieldPos, sample.pos, frame.dir, along * 1.5);
      shieldDetached = null;
    } else if (!shieldDetached) {
      shieldDetached = { pos: Cesium.Cartesian3.clone(shieldPos), t: state.t };
    } else {
      const dt = Math.max(0, state.t - shieldDetached.t);
      Cesium.Cartesian3.add(
        shieldDetached.pos,
        Cesium.Cartesian3.multiplyByScalar(frame.up, -(1.4 * dt + 1.8 * dt * dt), new Cesium.Cartesian3()),
        shieldPos
      );
    }
    shieldEntity.show = state.t < T_SHIELD + 50;

    // 推进舱 / 服务舱
    if (state.t < T_SMSEP) {
      put(smPos, sample.pos, frame.dir, along * 4.0);
      smDetached = null;
    } else if (!smDetached) {
      smDetached = { pos: Cesium.Cartesian3.clone(smPos), t: state.t };
    } else {
      const dt = Math.max(0, state.t - smDetached.t);
      const p = Cesium.Cartesian3.add(
        smDetached.pos,
        Cesium.Cartesian3.multiplyByScalar(frame.dir, -1.8 * dt, new Cesium.Cartesian3()),
        new Cesium.Cartesian3()
      );
      Cesium.Cartesian3.add(p, Cesium.Cartesian3.multiplyByScalar(sideV, 0.35 * dt, new Cesium.Cartesian3()), smPos);
    }
    const smOn = state.t < T_SMSEP + 180;
    smEntity.show = smOn;
    smNozzle.show = smOn;
    smPanels.forEach((e) => { e.show = smOn; });

    // 轨道舱
    if (omEntity) {
      if (state.t < T_OMSEP) {
        put(omPos, sample.pos, frame.dir, along * -3.0);
        omDetached = null;
      } else if (!omDetached) {
        omDetached = { pos: Cesium.Cartesian3.clone(omPos), t: state.t };
      } else {
        const dt = Math.max(0, state.t - omDetached.t);
        const p = Cesium.Cartesian3.add(
          omDetached.pos,
          Cesium.Cartesian3.multiplyByScalar(frame.dir, -0.9 * dt, new Cesium.Cartesian3()),
          new Cesium.Cartesian3()
        );
        Cesium.Cartesian3.add(p, Cesium.Cartesian3.multiplyByScalar(frame.up, 0.3 * dt, new Cesium.Cartesian3()), omPos);
      }
      const omOn = state.t < T_OMSEP + 240;
      omEntity.show = omOn;
      omPanels.forEach((e) => { e.show = omOn; });
    }

    // 空间站：沿同一轨道面运行
    {
      const p0 = orbitPoint(state.t, ORBIT_ALT);
      const vv = Cesium.Cartesian3.subtract(
        orbitPoint(state.t + 3, ORBIT_ALT),
        orbitPoint(state.t - 3, ORBIT_ALT),
        new Cesium.Cartesian3()
      );
      const dirS = Cesium.Cartesian3.normalize(vv, new Cesium.Cartesian3());
      // 停在返回舱后侧方（约 60 m），跟随时能和飞船同框
      const sideS = Cesium.Cartesian3.normalize(
        Cesium.Cartesian3.cross(dirS, Cesium.Cartesian3.normalize(p0, new Cesium.Cartesian3()), new Cesium.Cartesian3()),
        new Cesium.Cartesian3()
      );
      Cesium.Cartesian3.add(p0, Cesium.Cartesian3.multiplyByScalar(dirS, -55, new Cesium.Cartesian3()), stBase);
      Cesium.Cartesian3.add(stBase, Cesium.Cartesian3.multiplyByScalar(sideS, 26, new Cesium.Cartesian3()), stBase);
      Cesium.Quaternion.clone(capsuleFrame(stBase, vv, false, 0).quat, stQuat);
      Cesium.Matrix3.fromQuaternion(stQuat, stRot);
    }

    const plasma = state.t >= BLACKOUT[0] && state.t <= BLACKOUT[1];
    plasmaEntity.billboard.show = plasma;
    if (plasma) {
      const flicker = 0.5 + 0.5 * Math.sin(state.t * 7.3);
      plasmaEntity.billboard.color = Cesium.Color.fromCssColorString("#ff8a44").withAlpha(0.55 + flicker * 0.35);
      const size = sample.alt > 60000 ? 18 : 13;
      plasmaEntity.billboard.width = size;
      plasmaEntity.billboard.height = size;
    }

    const fire = state.t >= FIREBALL[0] && state.t <= FIREBALL[1];
    fireTrail.forEach((e, i) => {
      e.billboard.show = fire && state.t - (i + 1) * 0.55 > FIREBALL[0] - 2;
      if (e.billboard.show) e.billboard.color = Cesium.Color.fromCssColorString("#ffb070").withAlpha(0.55 - i * 0.028);
    });
    fireStreak.polyline.show = fire;
    if (fire) {
      const heat = Math.min(1, Math.max(0, (state.t - FIREBALL[0]) / 60));
      fireStreak.polyline.width = 6 + heat * 8;
      fireStreak.polyline.material.color = Cesium.Color.fromCssColorString("#ff6a1e").withAlpha(0.55 + heat * 0.4);
    }
    // 火流星整段轨迹：出现后重点着色，加热过程中逐渐变亮变粗
    if (state.t >= FIREBALL[0]) {
      const heat = Math.min(1, Math.max(0, (state.t - FIREBALL[0]) / 45));
      fireArc.polyline.show = true;
      fireArc.polyline.width = 8 + heat * 10;
      fireArc.polyline.material.color = Cesium.Color.fromCssColorString("#ff4300")
        .withAlpha(fire ? 0.35 + heat * 0.35 : 0.16);
      fireArcCore.polyline.show = fire;
    }
    const overlay = document.querySelector(".rt-plasma");
    if (overlay) overlay.style.opacity = plasma ? String(0.24 + 0.16 * Math.sin(state.t * 9)) : "0";

    // 天空亮度跟随真实时间：主时钟每秒同步到 Cesium 时钟，太阳位置随之移动
    if (hasLand) {
      viewer.clock.currentTime = Cesium.JulianDate.fromDate(new Date(landMs - (T_LAND - state.t) * 1000));
    }

    retroEntity.billboard.show = craft.retro && state.t >= T_LAND - 2.2 && state.t < T_LAND - 0.4;
    hitEntity.show = state.t >= T_LAND - 0.2;
  }

  /* 相机与数值面板：必须等实体按本帧时间求值后再执行（preRender），
   * 否则播放时模型会比相机慢一帧，高速下直接甩出视野。 */
  function updateView() {
    $("rtAlt").textContent = (sample.alt / 1000).toFixed(sample.alt > 10000 ? 1 : 2);
    $("rtVel").textContent = Math.round(sample.speed);
    $("rtMach").textContent = (sample.speed / 340).toFixed(sample.alt > 10000 ? 1 : 2);
    $("rtG").textContent = sample.gLoad.toFixed(2);
    $("rtDist").textContent = Math.max(0, sample.toGo / 1000).toFixed(0);
    $("rtPhase").textContent = phaseOf(state.t);
    $("rtMet").textContent = metFmt(state.t);
    $("rtClock").textContent = clockText(state.t);
    $("rtTimeLabel").textContent = metFmt(state.t);
    $("rtScrub").value = String(state.t);
    eventEls.forEach((el) => {
      const ev = EVENTS.find((e) => e.id === el.dataset.id);
      el.classList.toggle("done", state.t >= ev.t);
      el.classList.toggle("now", state.t >= ev.t && state.t < ev.t + 25);
    });

    $("rtBanner").hidden = state.t < T_LAND - 0.4;
  }

  /* 跟随 = 纯平移：相机不覆写朝向与距离，只把"模型位移"原样加到相机位置上，
   * 模型因此钉在画面里不动，而拖动 / 滚轮 / 缩放这些自由视角始终有效。 */
  let anchorPrev = null;
  function followAnchor() {
    return state.t < T_LAND
      ? sample.pos
      : Cesium.Cartesian3.fromDegrees(info.lon, info.lat, groundH);
  }
  function followTranslate() {
    if (!state.follow) {
      anchorPrev = null;
      return;
    }
    const anchor = followAnchor();
    if (anchorPrev) {
      const delta = Cesium.Cartesian3.subtract(anchor, anchorPrev, new Cesium.Cartesian3());
      if (Cesium.Cartesian3.magnitudeSquared(delta) > 1e-8) {
        const cam = viewer.camera;
        cam.position = Cesium.Cartesian3.add(cam.position, delta, new Cesium.Cartesian3());
      }
    }
    anchorPrev = Cesium.Cartesian3.clone(anchor, new Cesium.Cartesian3());
  }
  /* 首次进入或点「跟随返回舱」时，按当前阶段给一个默认机位 */
  function frameFollow() {
    if (!state.follow) return;
    const key =
      state.t < T_OMSEP ? "om"
      : state.t < T_SMSEP ? "sm"
      : state.t < T_ENTRY ? "entry"
      : state.t < T_CHUTE ? "hot"
      : state.t < T_LAND ? "chute"
      : "land";
    const range = { om: 70, sm: 40, entry: 60, hot: 150, chute: 70, land: 420 }[key] * state.zoom;
    viewer.camera.lookAt(
      followAnchor(),
      new Cesium.HeadingPitchRange(Cesium.Math.toRadians(200), Cesium.Math.toRadians(-16), range)
    );
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    anchorPrev = Cesium.Cartesian3.clone(followAnchor(), new Cesium.Cartesian3());
  }

  /* 每帧时序：postRender 推进时间、算好模型位置并同步平移相机，
   * preRender 刷新数值面板；模型与相机严格同步，高速播放也不会丢模型。 */
  function frameTick() {
    const now = performance.now();
    const dt = Math.min(0.2, (now - (frameTick._last || now)) / 1000);
    frameTick._last = now;
    if (state.playing) {
      state.t = Math.min(T_LAND, state.t + dt * state.speed);
      if (state.t >= T_LAND) state.playing = false;
    }
    updateScene();
    followTranslate();
  }
  function refresh() {
    updateScene();
    updateView();
  }
  viewer.scene.postRender.addEventListener(frameTick);
  viewer.scene.preRender.addEventListener(updateView);
  updateScene();
  updateView();
  frameFollow();

  $("rtPlay").addEventListener("click", () => {
    if (state.t >= T_LAND) state.t = T_ENTRY - 240;
    state.playing = !state.playing;
    $("rtPlay").textContent = state.playing ? "⏸ 暂停" : "▶ 播放返回";
  });
  $("rtSpeedGroup").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-speed]");
    if (!btn) return;
    state.speed = Number(btn.dataset.speed);
    [...$("rtSpeedGroup").children].forEach((b) => b.classList.toggle("active", b === btn));
  });
  $("rtScrub").addEventListener("input", (e) => {
    state.t = Number(e.target.value);
    state.playing = false;
    $("rtPlay").textContent = "▶ 播放返回";
    refresh();
  });
  $("rtCamFollow").addEventListener("click", () => {
    state.follow = true;
    state.zoom = 1;
    $("rtCamFollow").classList.add("active");
    $("rtCamSite").classList.remove("active");
    refresh();
    // 按当前阶段的默认机位重新取景
    frameFollow();
  });
  $("rtCamSite").addEventListener("click", () => {
    state.follow = false;
    $("rtCamSite").classList.add("active");
    $("rtCamFollow").classList.remove("active");
    viewer.camera.lookAt(
      Cesium.Cartesian3.fromDegrees(info.lon, info.lat, groundH),
      new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-38), 26000)
    );
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  });

  // 拖动 / 滚轮 / 缩放完全交给 Cesium 原生控制：跟随只做平移，不会抢相机
  refresh();
}

boot().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML("beforeend", `<div style="position:fixed;inset:auto 0 0 0;padding:14px;background:#2a0d08;color:#ffd8cc;font:12px monospace;z-index:99">返回仿真启动失败：${err.message}</div>`);
});
