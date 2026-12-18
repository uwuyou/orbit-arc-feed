/* 凌日 / 凌月拍摄带：
 * 对弹道上每个采样点，从火箭沿“背离太阳/月亮”的方向反推地面交点，
 * 该交点附近（角半径约 0.30°）就是能看到火箭穿过日面/月面的机位。
 * 整条弹道的交点连起来并加宽成带，画在地图上。 */
import { sunSubpoint } from "./missions.js?v=11";
import { familyOf } from "./vehicle-families.js";
import { loadVehicleSprite } from "./vehicle-mesh.js";

const SUN_ANGLE = (0.3 * Math.PI) / 180;
const MOON_ANGLE = (0.3 * Math.PI) / 180;
/* 火箭从日月正中心穿过：只保留极窄的一条带 */
const SUN_CENTER_ANGLE = (0.02 * Math.PI) / 180;
const MOON_CENTER_ANGLE = (0.02 * Math.PI) / 180;
const DEG = 180 / Math.PI;
const R_EARTH = 6371000;

/* 低精度月球星历（Meeus 简化式），返回 ECEF 位置（米）。 */
export function moonEcef(ms) {
  const rad = Math.PI / 180;
  const jd = ms / 86400000 + 2440587.5;
  const n = jd - 2451545.0;
  const L = (218.316 + 13.176396 * n) * rad;
  const M = (134.963 + 13.064993 * n) * rad;
  const F = (93.272 + 13.22935 * n) * rad;
  const D = (297.85 + 12.190749 * n) * rad;
  const Ms = (357.529 + 0.9856003 * n) * rad;

  const lambda =
    L +
    (6.289 * Math.sin(M) +
      1.274 * Math.sin(2 * D - M) +
      0.658 * Math.sin(2 * D) +
      0.214 * Math.sin(2 * M) -
      0.186 * Math.sin(Ms) -
      0.114 * Math.sin(2 * F)) *
      rad;
  const beta =
    (5.128 * Math.sin(F) +
      0.281 * Math.sin(M + F) -
      0.28 * Math.sin(F - M) -
      0.173 * Math.sin(2 * D - F) -
      0.055 * Math.sin(2 * D - M - F)) *
    rad;
  const distKm = 385001 - 20905 * Math.cos(M);
  const eps = (23.439 - 0.0000004 * n) * rad;

  const x = Math.cos(beta) * Math.cos(lambda);
  const y = Math.cos(beta) * Math.sin(lambda) * Math.cos(eps) - Math.sin(beta) * Math.sin(eps);
  const z = Math.cos(beta) * Math.sin(lambda) * Math.sin(eps) + Math.sin(beta) * Math.cos(eps);

  let gmst = (280.46061837 + 360.98564736629 * n) % 360;
  if (gmst < 0) gmst += 360;
  const g = gmst * rad;
  const r = distKm * 1000;
  return {
    x: (x * Math.cos(g) + y * Math.sin(g)) * r,
    y: (-x * Math.sin(g) + y * Math.cos(g)) * r,
    z: z * r,
  };
}

function unitFromLatLon(latDeg, lonDeg) {
  const rad = Math.PI / 180;
  const lat = latDeg * rad;
  const lon = lonDeg * rad;
  return new Cesium.Cartesian3(Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat));
}

function normalize(v) {
  return Cesium.Cartesian3.normalize(v, new Cesium.Cartesian3());
}

function subtract(a, b) {
  return Cesium.Cartesian3.subtract(a, b, new Cesium.Cartesian3());
}

/* 从火箭 P 沿 dir 方向打到椭球面的交点（取最近的正面交点）。 */
function groundAlong(P, dir) {
  const ray = new Cesium.Ray(P, Cesium.Cartesian3.negate(dir, new Cesium.Cartesian3()));
  const hit = Cesium.IntersectionTests.rayEllipsoid(ray, Cesium.Ellipsoid.WGS84);
  if (!hit) return null;
  const k = hit.start > 0 ? hit.start : hit.stop;
  if (!(k > 0)) return null;
  return Cesium.Cartesian3.add(
    P,
    Cesium.Cartesian3.multiplyByScalar(ray.direction, k, new Cesium.Cartesian3()),
    new Cesium.Cartesian3()
  );
}

function destination(latDeg, lonDeg, bearingDeg, angleDeg) {
  const rad = Math.PI / 180;
  const phi1 = latDeg * rad;
  const lam1 = lonDeg * rad;
  const ang = angleDeg * rad;
  const az = bearingDeg * rad;
  const sinPhi2 = Math.sin(phi1) * Math.cos(ang) + Math.cos(phi1) * Math.sin(ang) * Math.cos(az);
  const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
  const lam2 =
    lam1 +
    Math.atan2(Math.sin(az) * Math.sin(ang) * Math.cos(phi1), Math.cos(ang) - Math.sin(phi1) * Math.sin(phi2));
  return [(lam2 * 180) / Math.PI, (phi2 * 180) / Math.PI];
}

function bodySamples(mission, utcMs, kind) {
  const sun = sunSubpoint(utcMs);
  const sunUnit = unitFromLatLon(sun.lat, sun.lon);
  const moonPos = moonEcef(utcMs);
  const samples = [];
  const step = 4;
  const end = Math.min(mission.orbitTime || 520, 620);
  for (let t = 4; t <= end; t += step) {
    const s = mission.sampleAt(t);
    if (!s || s.alt < 2500) continue;
    const P = s.pos;
    let dir =
      kind === "sun" ? sunUnit : normalize(new Cesium.Cartesian3(moonPos.x, moonPos.y, moonPos.z));
    let O = groundAlong(P, dir);
    if (!O) continue;
    if (kind === "moon") {
      // 月球视差：从观测点重新求一次方向
      dir = normalize(subtract(new Cesium.Cartesian3(moonPos.x, moonPos.y, moonPos.z), O));
      O = groundAlong(P, dir);
      if (!O) continue;
    }
    const up = normalize(O);
    const sinElev = Cesium.Cartesian3.dot(up, dir);
    if (sinElev < 0.02) continue; // 太阳/月亮太低，拍不到
    const dist = Cesium.Cartesian3.distance(P, O);
    const padDist = Cesium.Cartesian3.distance(O, mission.pad.position);
    if (padDist > 3500000) continue;
    samples.push({ t, O, dist, up });
  }
  return samples;
}

function bandPolylines(samples, angle, minHalf) {
  const floor = minHalf || 3500;
  const runs = [];
  let run = [];
  for (const s of samples) {
    if (run.length && Cesium.Cartesian3.distance(run[run.length - 1].O, s.O) > 90000) {
      runs.push(run);
      run = [];
    }
    run.push(s);
  }
  if (run.length) runs.push(run);

  return runs
    .filter((r) => r.length > 2)
    .map((r) => {
      const left = [];
      const right = [];
      for (let i = 0; i < r.length; i++) {
        const a = r[Math.max(0, i - 1)].O;
        const b = r[Math.min(r.length - 1, i + 1)].O;
        const tangent = normalize(subtract(b, a));
        const side = normalize(Cesium.Cartesian3.cross(r[i].up, tangent, new Cesium.Cartesian3()));
        const half = Math.max(r[i].dist * Math.tan(angle), floor);
        left.push(
          Cesium.Cartesian3.add(
            r[i].O,
            Cesium.Cartesian3.multiplyByScalar(side, half, new Cesium.Cartesian3()),
            new Cesium.Cartesian3()
          )
        );
        right.push(
          Cesium.Cartesian3.add(
            r[i].O,
            Cesium.Cartesian3.multiplyByScalar(side, -half, new Cesium.Cartesian3()),
            new Cesium.Cartesian3()
          )
        );
      }
      return left.concat(right.reverse());
    });
}

const TRANSIT_SPECS = [
  { kind: "sun", angle: SUN_ANGLE, color: "#ffb24d", alpha: 0.18, dy: -12, text: "太阳凌日机位带 · 点击模拟穿越日面" },
  { kind: "moon", angle: MOON_ANGLE, color: "#cfe0ff", alpha: 0.18, dy: -12, text: "月球凌月机位带 · 点击模拟穿越月面" },
  // 中心带：只有火箭正好从日面/月面正中心穿过时才成立，叠在宽带上
  { kind: "sun", angle: SUN_CENTER_ANGLE, color: "#ffd98a", alpha: 0.55, minHalf: 420, width: 2.4, dy: -30, text: "凌日中心带 · 火箭穿过日心" },
  { kind: "moon", angle: MOON_CENTER_ANGLE, color: "#eaf3ff", alpha: 0.55, minHalf: 420, width: 2.4, dy: -30, text: "凌月中心带 · 火箭穿过月心" },
];

export function drawTransitBands(viewer, mission, utcMs) {
  const created = [];
  for (const spec of TRANSIT_SPECS) {
    const samples = bodySamples(mission, utcMs, spec.kind);
    if (samples.length < 3) continue;
    const polys = bandPolylines(samples, spec.angle, spec.minHalf);
    for (const poly of polys) {
      if (poly.length < 4) continue;
      const base = Cesium.Color.fromCssColorString(spec.color);
      let mid = poly[0];
      let best = Infinity;
      for (const p of poly) {
        const d = Math.abs(
          Cesium.Cartesian3.distance(p, mission.pad.position) -
            Cesium.Cartesian3.distance(poly[0], mission.pad.position) / 2
        );
        if (d < best) {
          best = d;
          mid = p;
        }
      }
      const entity = viewer.entities.add({
        polygon: {
          hierarchy: new Cesium.PolygonHierarchy(poly),
          material: base.withAlpha(spec.alpha ?? 0.18),
          classificationType: Cesium.ClassificationType.TERRAIN,
        },
        polyline: {
          positions: poly.concat([poly[0]]),
          width: spec.width || 1.6,
          clampToGround: true,
          material: new Cesium.PolylineDashMaterialProperty({
            color: base.withAlpha(0.85),
            dashLength: 12,
          }),
        },
      });
      created.push(entity);
      entity.transitKind = spec.kind;
      const carto = Cesium.Cartographic.fromCartesian(mid);
      if (carto) {
        const label = viewer.entities.add({
          position: Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude, 0),
          label: {
            text: spec.text,
            font: "600 10px ui-monospace, SFMono-Regular, Menlo, monospace",
            fillColor: base,
            showBackground: true,
            backgroundColor: Cesium.Color.fromCssColorString("#0b0906").withAlpha(0.72),
            pixelOffset: new Cesium.Cartesian2(0, spec.dy ?? -12),
            scale: 0.85,
            heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          },
        });
        created.push(label);
        label.transitKind = spec.kind;
      }
    }
  }
  return created;
}

/* --------------------------------------------------------- KML/KMZ 导出
 * 把当前时刻的凌日/凌月机位带（宽带 + 中心带）导出为 KML，可直接叠加到
 * Google Earth / 奥维 / Locus 等软件里做机位规划。 */
function kmlColor(hex, alpha) {
  const c = String(hex).replace("#", "");
  const a = Math.round(Math.max(0, Math.min(1, alpha ?? 1)) * 255).toString(16).padStart(2, "0");
  return `${a}${c.slice(4, 6)}${c.slice(2, 4)}${c.slice(0, 2)}`;
}

export function buildTransitKml(mission, utcMs) {
  const styles = [];
  const marks = [];
  for (const spec of TRANSIT_SPECS) {
    const samples = bodySamples(mission, utcMs, spec.kind);
    if (samples.length < 3) continue;
    const polys = bandPolylines(samples, spec.angle, spec.minHalf);
    if (!polys.length) continue;
    const id = `band-${spec.kind}-${spec.minHalf ? "center" : "wide"}`;
    styles.push(
      `<Style id="${id}"><LineStyle><color>${kmlColor(spec.color, 0.9)}</color><width>${spec.width || 1.6}</width></LineStyle>` +
        `<PolyStyle><color>${kmlColor(spec.color, spec.alpha ?? 0.18)}</color></PolyStyle></Style>`
    );
    for (const poly of polys) {
      if (poly.length < 4) continue;
      const pts = poly.map((p) => {
        const c = Cesium.Cartographic.fromCartesian(p);
        return `${Cesium.Math.toDegrees(c.longitude).toFixed(6)},${Cesium.Math.toDegrees(c.latitude).toFixed(6)},0`;
      });
      pts.push(pts[0]);
      marks.push(
        `<Placemark><name>${spec.text.split(" · ")[0]}</name>` +
          `<styleUrl>#${id}</styleUrl><Polygon><tessellate>1</tessellate>` +
          `<outerBoundaryIs><LinearRing><coordinates>${pts.join(" ")}</coordinates></LinearRing></outerBoundaryIs>` +
          `</Polygon></Placemark>`
      );
    }
  }
  const stamp = new Date(utcMs).toISOString().replace(/\.\d+Z$/, "Z");
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
<Document>
<name>凌日 / 凌月机位带 · ${stamp}</name>
<description>由发射仿真按弹道与日月位置计算的可拍摄机位范围，时间 ${stamp}</description>
${styles.join("\n")}
${marks.join("\n")}
</Document>
</kml>`;
}

/* ------------------------------------------------------- 点击机位带的模拟窗口 */
const BODY_RADIUS = { sun: 0.2665, moon: 0.259 };

function fmtTime(t) {
  const s = Math.max(0, Math.round(t));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export function createTransitPreview(mission, terrainProvider) {
  const card = document.getElementById("transitCard");
  const canvas = document.getElementById("transitCanvas");
  const ctx = canvas?.getContext?.("2d");
  if (!card || !canvas || !ctx) return { open() {}, setTime() {} };

  const titleEl = document.getElementById("transitTitle");
  const infoEl = document.getElementById("transitInfo");
  const mmEl = document.getElementById("transitMm");
  const zoomEl = document.getElementById("transitZoom");
  const closeEl = document.getElementById("transitClose");

  const family = familyOf(mission.family || "generic");

  // 用网站同一套 GLB 模型烘焙侧视精灵，供窗口内绘制真实箭体
  let sprite = null;
  loadVehicleSprite(family)
    .then((image) => {
      sprite = image;
      if (!card.hidden) draw(currentTime);
    })
    .catch((err) => {
      console.warn("vehicle sprite unavailable, fallback to vector", err);
    });

  let mm = Number(zoomEl?.value) || 600;
  let utcMs = Date.now();
  let kind = "sun";
  let observer = null;
  let view = null;
  let horizon = null; // 沿天体方位的真实地形仰角（度）
  let horizonToken = 0;
  let missionTime = 0;
  let currentTime = 0;

  const fovDeg = () => (2 * Math.atan(18 / mm) * 180) / Math.PI;

  function bodyDirAt(kindArg, O, ms) {
    if (kindArg === "sun") {
      const s = sunSubpoint(ms);
      return unitFromLatLon(s.lat, s.lon);
    }
    const m = moonEcef(ms);
    return normalize(subtract(new Cesium.Cartesian3(m.x, m.y, m.z), O));
  }

  function bodyDir(kindArg, O) {
    return bodyDirAt(kindArg, O, utcMs);
  }

  function skyBasis(O) {
    const up = normalize(O);
    const east = normalize(Cesium.Cartesian3.cross(Cesium.Cartesian3.UNIT_Z, up, new Cesium.Cartesian3()));
    return { up, east };
  }

  /* 方向 → 该观测点的地平坐标（高度角 / 方位角，度）。 */
  function skyAngles(dir, O) {
    const { up, east } = skyBasis(O);
    const north = normalize(Cesium.Cartesian3.cross(up, east, new Cesium.Cartesian3()));
    return {
      el: Math.asin(Math.max(-1, Math.min(1, Cesium.Cartesian3.dot(dir, up)))) * DEG,
      az: Math.atan2(Cesium.Cartesian3.dot(dir, east), Cesium.Cartesian3.dot(dir, north)) * DEG,
    };
  }

  function wrapDeg(d) {
    return ((((d + 180) % 360) + 360) % 360) - 180;
  }

  function updateInfo() {
    if (!view || !infoEl) return;
    const cut = view.min < view.radius;
    const bodyName = view.kind === "sun" ? "日面" : "月面";
    infoEl.textContent =
      `${view.kind === "sun" ? "太阳" : "月亮"} · 最近 T+${fmtTime(view.minT)} · ` +
      `最小角距 ${view.min.toFixed(2)}° · ${
        cut ? `火箭穿过${bodyName}` : `未穿过${bodyName}（差 ${(view.min - view.radius).toFixed(2)}°）`
      } · 视场 ${fovDeg().toFixed(2)}° · 构型 ${family.label || ""}`;
  }

  function build(kindArg, O) {
    const baseUtc = utcMs;
    const baseT = missionTime;
    const utcAt = (t) => baseUtc + (t - baseT) * 1000;
    const end = Math.min(mission.orbitTime || 520, 620);
    const rows = [];
    let min = Infinity;
    let minT = 0;
    let refAz = 0;
    let refEl = 0;
    for (let t = 0; t <= end; t += 1) {
      const s = mission.sampleAt(t);
      if (!s) continue;
      const d = normalize(subtract(s.pos, O));
      // 天体不是静止的：逐秒用该时刻的太阳/月亮方向
      const b = bodyDirAt(kindArg, O, utcAt(t));
      const sep = Math.acos(Math.max(-1, Math.min(1, Cesium.Cartesian3.dot(d, b)))) * DEG;
      const a = skyAngles(d, O);
      const ba = skyAngles(b, O);
      rows.push({ t, ax: a.az, ay: a.el, bx: ba.az, by: ba.el });
      if (sep < min) {
        min = sep;
        minT = t;
        refAz = ba.az;
        refEl = ba.el;
      }
    }
    // 以最近接近时刻的天体方位为画面中心，天体与火箭都按真实视运动绘制
    const pts = rows.map((r) => ({
      t: r.t,
      x: wrapDeg(r.ax - refAz) * Math.cos((refEl * Math.PI) / 180),
      y: r.ay - refEl,
    }));
    return {
      kind: kindArg,
      pts,
      min,
      minT,
      radius: BODY_RADIUS[kindArg],
      end,
      refAz,
      refEl,
      baseUtc,
      baseT,
      observer: O,
    };
  }

  /* 沿日月方位取真实地形高度，得到地平线遮挡轮廓。 */
  async function loadHorizon(kindArg, O) {
    if (!terrainProvider) return;
    const token = ++horizonToken;
    const carto = Cesium.Cartographic.fromCartesian(O);
    if (!carto) return;
    const { up, east } = skyBasis(O);
    const north = normalize(Cesium.Cartesian3.cross(up, east, new Cesium.Cartesian3()));
    const dir = bodyDir(kindArg, O);
    const bearing =
      Math.atan2(Cesium.Cartesian3.dot(dir, east), Cesium.Cartesian3.dot(dir, north)) * DEG;
    const lat = Cesium.Math.toDegrees(carto.latitude);
    const lon = Cesium.Math.toDegrees(carto.longitude);
    const eye = (carto.height || 0) + 2;
    const dists = [];
    const points = [];
    for (let d = 300; d <= 45000; d += 300) {
      const [plon, plat] = destination(lat, lon, bearing, (d / R_EARTH) * DEG);
      points.push(Cesium.Cartographic.fromDegrees(plon, plat));
      dists.push(d);
    }
    try {
      const sampled = await Cesium.sampleTerrainMostDetailed(terrainProvider, points);
      if (token !== horizonToken) return;
      horizon = sampled.map((c, i) => ({
        elev: Math.atan2((c.height ?? 0) - eye, dists[i]) * DEG,
        x: i / (sampled.length - 1),
      }));
      draw(currentTime);
    } catch {
      horizon = null;
    }
  }

  function drawSky(w, h, sunElev) {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    if (sunElev > 0) {
      g.addColorStop(0, "#1c3f6e");
      g.addColorStop(0.7, "#7d97b5");
      g.addColorStop(1, "#c9a27a");
    } else {
      g.addColorStop(0, "#03050c");
      g.addColorStop(0.7, "#0a0d18");
      g.addColorStop(1, "#151009");
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  function drawSun(cx, cy, r) {
    const glow = ctx.createRadialGradient(cx, cy, r * 0.35, cx, cy, r * 2.1);
    glow.addColorStop(0, "rgba(255, 214, 120, 0.55)");
    glow.addColorStop(0.5, "rgba(255, 160, 60, 0.22)");
    glow.addColorStop(1, "rgba(255, 120, 30, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 2.1, 0, Math.PI * 2);
    ctx.fill();
    const disk = ctx.createRadialGradient(cx - r * 0.25, cy - r * 0.25, r * 0.2, cx, cy, r);
    disk.addColorStop(0, "#fffdf0");
    disk.addColorStop(0.7, "#ffe9a8");
    disk.addColorStop(1, "#ffc45c");
    ctx.fillStyle = disk;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  /* 真实月相：按日月夹角画明暗界线。 */
  function drawMoon(cx, cy, r, dir, up, east, ms) {
    const sunU = unitFromLatLon(sunSubpoint(ms).lat, sunSubpoint(ms).lon);
    const mE = Cesium.Cartesian3.dot(dir, east);
    const mU = Cesium.Cartesian3.dot(dir, up);
    const sE = Cesium.Cartesian3.dot(sunU, east);
    const sU = Cesium.Cartesian3.dot(sunU, up);
    const elong = Math.acos(Math.max(-1, Math.min(1, Cesium.Cartesian3.dot(dir, sunU))));
    const k = (1 - Math.cos(elong)) / 2;
    const term = Math.abs(2 * k - 1);
    const angle = Math.atan2(-(sU - mU), sE - mE);

    const glow = ctx.createRadialGradient(cx, cy, r * 0.6, cx, cy, r * 2.2);
    glow.addColorStop(0, "rgba(200, 214, 255, 0.16)");
    glow.addColorStop(1, "rgba(180, 200, 255, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 2.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.fillStyle = "#20232a";
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2, false);
    if (k >= 0.5) ctx.ellipse(0, 0, Math.max(0.1, r * term), r, 0, Math.PI / 2, -Math.PI / 2, false);
    else ctx.ellipse(0, 0, Math.max(0.1, r * term), r, 0, Math.PI / 2, -Math.PI / 2, true);
    ctx.closePath();
    const lit = ctx.createRadialGradient(-r * 0.2, -r * 0.2, r * 0.15, 0, 0, r * 1.1);
    lit.addColorStop(0, "#fbfbf5");
    lit.addColorStop(0.75, "#e4e6df");
    lit.addColorStop(1, "#c9ccc5");
    ctx.fillStyle = lit;
    ctx.fill();
    ctx.restore();
  }

  /* 优先绘制网站真实 GLB 模型的侧视精灵；未就绪时退回矢量剪影。
   * 真实比例下远距离火箭只有 1–2 像素宽，这里给最小可辨识尺寸并加深色描边。 */
  function drawRocket(x, y, thrust, rot, scale) {
    const s = Math.max(0.05, Math.min(6, scale || 1));
    const pxH = Math.max(22, 28 * s);
    const aspect = sprite ? sprite.width / sprite.height : 0.16;
    // 真实箭体极为细长，小尺寸下横向略作加宽保证可辨识
    const wAspect = pxH < 120 ? Math.max(aspect, 0.125) : aspect;
    const pxW = Math.max(6, pxH * wAspect);
    const bodyW = Math.max(2.6, Math.min(5, (family.coreRadius / (family.stage1Top || 30)) * 28 * 2));
    const color = family.paint?.body === "carbon" || family.paint?.body === "black" ? "#2b2c30" : "#ecebe4";
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot || 0);
    if (thrust > 0) {
      const flame = ctx.createLinearGradient(0, pxH / 2, 0, pxH / 2 + pxH * 0.5);
      flame.addColorStop(0, "rgba(255, 226, 160, 0.95)");
      flame.addColorStop(1, "rgba(255, 120, 40, 0)");
      ctx.fillStyle = flame;
      ctx.beginPath();
      ctx.moveTo(-pxW * 0.9, pxH / 2);
      ctx.lineTo(0, pxH / 2 + pxH * 0.55);
      ctx.lineTo(pxW * 0.9, pxH / 2);
      ctx.fill();
    }
    if (sprite) {
      // 精灵图中箭体占高度的 94%
      const dh = pxH / 0.94;
      ctx.save();
      if ("filter" in ctx) ctx.filter = "drop-shadow(0 0 1.6px rgba(0,0,0,0.95))";
      ctx.drawImage(sprite, -pxW / 2, -dh / 2, pxW, dh);
      ctx.restore();
      ctx.restore();
      return;
    }
    ctx.scale(pxH / 28, pxH / 28);
    ctx.fillStyle = color;
    ctx.fillRect(-bodyW / 2, -14, bodyW, 28);
    ctx.beginPath();
    ctx.moveTo(-bodyW / 2, -14);
    ctx.lineTo(0, -14 - bodyW * 1.6);
    ctx.lineTo(bodyW / 2, -14);
    ctx.fill();
    const n = Math.min(4, family.boosterCount || 0);
    for (let i = 0; i < n; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const off = side * (bodyW * 0.5 + 1.4 + Math.floor(i / 2) * 2.6);
      ctx.fillStyle = "#d8d6cd";
      ctx.fillRect(off - 1.2, -2.8, 2.4, 15.4);
    }
    ctx.restore();
  }

  function draw(time) {
    const w = canvas.width;
    const h = canvas.height;
    if (!view) {
      drawSky(w, h, -30);
      return;
    }

    const O = view.observer;
    const tNow = Math.max(0, Math.min(view.end, time));
    const nowUtc = view.baseUtc + (tNow - view.baseT) * 1000;
    const { up, east } = skyBasis(O);
    // 天空亮度用当前时刻的太阳高度角
    drawSky(w, h, skyAngles(bodyDirAt("sun", O, nowUtc), O).el);

    const cx = w / 2;
    const cy = h / 2;
    const pxPerDeg = w / fovDeg();

    // 真实地形轮廓（相对画面中心仰角）
    if (horizon && horizon.length) {
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (const p of horizon) {
        const y = cy - (p.elev - view.refEl) * pxPerDeg;
        ctx.lineTo(p.x * w, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle = "rgba(10, 12, 14, 0.96)";
      ctx.fill();
      ctx.strokeStyle = "rgba(120, 140, 150, 0.35)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // 天体：按该时刻的真实方位/高度角投影，随时间在画面中移动
    const bodyDirNow = bodyDirAt(view.kind, O, nowUtc);
    const bodyAng = skyAngles(bodyDirNow, O);
    const bx = wrapDeg(bodyAng.az - view.refAz) * Math.cos((view.refEl * Math.PI) / 180);
    const by = bodyAng.el - view.refEl;
    const bpx = cx + bx * pxPerDeg;
    const bpy = cy - by * pxPerDeg;
    const r = Math.max(4, view.radius * pxPerDeg);
    if (view.kind === "sun") drawSun(bpx, bpy, r);
    else drawMoon(bpx, bpy, r, bodyDirNow, up, east, nowUtc);

    // 弹道视位置
    ctx.strokeStyle = "rgba(180, 220, 255, 0.32)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    view.pts.forEach((p, i) => {
      const px = cx + p.x * pxPerDeg;
      const py = cy - p.y * pxPerDeg;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    const near = view.pts.reduce((a, b) => (Math.hypot(a.x, a.y) <= Math.hypot(b.x, b.y) ? a : b));
    ctx.strokeStyle = view.min < view.radius ? "rgba(120, 255, 170, 0.85)" : "rgba(255, 170, 120, 0.6)";
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(cx + near.x * pxPerDeg, cy - near.y * pxPerDeg, 10, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    const idx = Math.max(0, Math.min(view.pts.length - 1, Math.round(time)));
    const p = view.pts[idx];
    // 用相邻视位置差分求朝向；视运动过慢时扩大取样跨度，避免朝向抖动
    let a = view.pts[Math.max(0, idx - 1)];
    let b = view.pts[Math.min(view.pts.length - 1, idx + 1)];
    let ax = b.x - a.x;
    let ay = b.y - a.y;
    let span = 1;
    while (Math.hypot(ax, ay) < 0.01 && span < 8) {
      span += 1;
      a = view.pts[Math.max(0, idx - span)];
      b = view.pts[Math.min(view.pts.length - 1, idx + span)];
      ax = b.x - a.x;
      ay = b.y - a.y;
    }
    const rot = Math.hypot(ax, ay) < 1e-4 ? 0 : Math.atan2(-ay, ax) + Math.PI / 2;
    const px = cx + p.x * pxPerDeg;
    const py = cy - p.y * pxPerDeg;
    const sample = mission.sampleAt(p.t);
    // 焦段变化时火箭视尺寸同步改变：按真实箭长与斜距求角尺寸
    const slant = sample ? Cesium.Cartesian3.distance(sample.pos, O) : Infinity;
    const angleDeg = ((family.height || 60) / Math.max(1, slant)) * DEG;
    const pxLen = Math.max(3, Math.min(220, angleDeg * pxPerDeg));
    drawRocket(px, py, sample?.thrust || 0, rot, pxLen / 28);

    ctx.fillStyle = "rgba(235, 240, 250, 0.82)";
    ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText(`T+${fmtTime(p.t)}  ${mm} mm  FOV ${fovDeg().toFixed(2)}°  ${family.label || ""}`, 12, 20);
    ctx.fillStyle = view.min < view.radius ? "rgba(120, 255, 170, 0.9)" : "rgba(255, 190, 140, 0.8)";
    ctx.fillText(
      `${view.kind === "sun" ? "SUN" : "MOON"}  R=${view.radius.toFixed(3)}°  MIN=${view.min.toFixed(2)}°`,
      12,
      h - 12
    );
  }

  function close() {
    card.hidden = true;
  }

  function open(kindArg, observerArg) {
    kind = kindArg;
    observer = observerArg;
    view = build(kind, observer);
    horizon = null;
    loadHorizon(kind, observer);
    if (titleEl) titleEl.textContent = kind === "sun" ? "太阳凌日 · 机位模拟" : "月球凌月 · 机位模拟";
    card.hidden = false;
    updateInfo();
    currentTime = Math.max(0, Math.min(view.end, missionTime));
    draw(currentTime);
  }

  /* 由主时钟（点火/时间轴）驱动，不再自己循环播放。 */
  function setMissionTime(t) {
    if (!Number.isFinite(t)) return;
    missionTime = t;
    if (card.hidden || !view) return;
    const clamped = Math.max(0, Math.min(view.end, t));
    if (Math.abs(clamped - currentTime) < 0.15) return;
    currentTime = clamped;
    draw(currentTime);
  }

  function setTime(ms) {
    if (!Number.isFinite(ms) || Math.abs(ms - utcMs) < 10000) return;
    utcMs = ms;
    if (card.hidden || !observer) return;
    view = build(kind, observer);
    updateInfo();
    draw(currentTime);
  }

  zoomEl?.addEventListener("input", () => {
    mm = Math.max(50, Number(zoomEl.value) || 600);
    if (mmEl) mmEl.textContent = String(mm);
    updateInfo();
    draw(currentTime);
  });
  closeEl?.addEventListener("click", close);

  return { open, close, setTime, setMissionTime };
}
