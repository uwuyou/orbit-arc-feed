/* 2-DOF ascent simulation -> geodetic trajectory, vehicle attitude and staging data. */
import { SITE, MISSION } from "./config.js";
import { FAMILIES, propulsionOf } from "./vehicle-families.js";

const G0 = 9.80665;
const R_EARTH = 6371000;

const PITCH_SEGMENTS = [
  [0, 8, 0, 0],
  [8, 18, 0, 4],
  [18, 35, 4, 12],
  [35, 55, 12, 24],
  [55, 80, 24, 38],
  [80, 110, 38, 52],
  [110, 158, 52, 66],
  [158, 240, 66, 78],
  [240, 340, 78, 86],
  [340, 620, 86, 90],
];

function pitchAt(t, scale = 1) {
  const tt = t / scale;
  const segs = PITCH_SEGMENTS;
  if (tt <= segs[0][1]) return 0;
  for (const [a, b, p0, p1] of segs) {
    if (tt >= a && tt <= b) {
      const u = (tt - a) / (b - a);
      return p0 + (p1 - p0) * u;
    }
  }
  return 90;
}

const ORBIT_SPEED = {
  LEO: 7700, ISS: 7660, SSO: 7600, PO: 7600, POLAR: 7600,
  GTO: 10050, GEO: 10050, MEO: 9400, HEO: 9500, TLI: 10800, LUNAR: 10800,
};

const lerp = (a, b, f) => a + (b - a) * f;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function buildMission() {
  const family = FAMILIES[MISSION.family] || FAMILIES.generic;
  const hasBoosters = (family.boosterCount || 0) > 0;
  const ellipsoid = Cesium.Ellipsoid.WGS84;
  const padCarto = Cesium.Cartographic.fromDegrees(SITE.lon, SITE.lat, SITE.padHeight);
  const padPosition = Cesium.Cartesian3.fromRadians(
    padCarto.longitude, padCarto.latitude, padCarto.height
  );
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(padPosition);
  const east = Cesium.Matrix4.getColumn(enu, 0, new Cesium.Cartesian4());
  const north = Cesium.Matrix4.getColumn(enu, 1, new Cesium.Cartesian4());
  const up = Cesium.Matrix4.getColumn(enu, 2, new Cesium.Cartesian4());
  const eastV = Cesium.Cartesian3.normalize(new Cesium.Cartesian3(east.x, east.y, east.z), new Cesium.Cartesian3());
  const northV = Cesium.Cartesian3.normalize(new Cesium.Cartesian3(north.x, north.y, north.z), new Cesium.Cartesian3());
  const upV = Cesium.Cartesian3.normalize(new Cesium.Cartesian3(up.x, up.y, up.z), new Cesium.Cartesian3());

  const pad = {
    position: padPosition,
    carto: padCarto,
    east: eastV,
    north: northV,
    up: upV,
    frame: enu,
  };

  const startPosition = Cesium.Cartesian3.add(
    padPosition,
    Cesium.Cartesian3.multiplyByScalar(upV, 9, new Cesium.Cartesian3()),
    new Cesium.Cartesian3()
  );

  const az = Cesium.Math.toRadians(SITE.azimuth);
  const hdPad = Cesium.Cartesian3.normalize(
    Cesium.Cartesian3.add(
      Cesium.Cartesian3.multiplyByScalar(eastV, Math.sin(az), new Cesium.Cartesian3()),
      Cesium.Cartesian3.multiplyByScalar(northV, Math.cos(az), new Cesium.Cartesian3()),
      new Cesium.Cartesian3()
    ),
    new Cesium.Cartesian3()
  );

  /* ------------------------------------------------------- vehicle profile */
  const prop = propulsionOf(MISSION.family);
  const mass0 = prop.liftoffMass || 870000;
  const mdot1 = prop.mdot1 || 4200;
  const thrust1 = Math.max(prop.thrust1 || 15.5e6, mass0 * 9.81 * 1.2);
  const burn1 = Math.min(260, Math.max(90, (prop.prop1Mass || mass0 * 0.72) / mdot1));
  const sepMass = prop.sepMass || 60000;
  const boosterFrac = prop.boosterProp === "solid" ? 0.58 : 0.8;
  const boosterSep = hasBoosters
    ? Math.min(burn1 - 2, Math.max(45, prop.boosterBurn || burn1 * boosterFrac))
    : burn1;
  const stage2Ignition = burn1 + 2;
  const fairingSep = burn1 + 40;
  MISSION.boosterSep = boosterSep;
  MISSION.stageSep = burn1;
  MISSION.stage2Ignition = stage2Ignition;
  MISSION.fairingSep = fairingSep;

  const orbitKey = String(SITE.orbit || "LEO").toUpperCase().replace(/[^A-Z]/g, "");
  const targetSpeed = ORBIT_SPEED[orbitKey] || 7700;
  const burn2 = Math.min(520, Math.max(200, (prop.prop2Mass || 30000) / (prop.mdot2 || 95)));
  const coreRadius = FAMILIES[MISSION.family]?.coreRadius || 1.8;
  const cda1 = Math.PI * coreRadius * coreRadius * 0.9;
  const cda2 = Math.PI * coreRadius * coreRadius * 0.55;
  const thrust2 = sepMass * 18.5;
  const pitchScale = Math.min(1.7, Math.max(0.75, burn1 / 164));

  const pitchFor = (time) => {
    const p = pitchAt(time, pitchScale);
    return time >= stage2Ignition ? Math.min(p, 62) : p;
  };

  /* ------------------------------------------------------------ integrate */
  const dt = 0.01;
  const tEnd = 1500;

  let t = 0, alt = 0, range = 0, vUp = 0, vDown = 0, mass = mass0;
  let maxQ = 0, maxQTime = 0, orbitTime = null;
  let lastSample = -Infinity;

  const samples = [];
  const sampleStep = MISSION.step;

  // pre-launch pad samples
  for (let tt = MISSION.t0; tt < 0; tt += sampleStep) {
    samples.push(makeSample(tt, startPosition, 0, 0, 0, 0, 0, 0, 0, mass0, 0, 1, 0));
  }

  while (t <= tEnd + 1e-6) {
    const stage1 = t < burn1;
    if (!stage1 && mass > sepMass) mass = sepMass;
    const stage2 = t >= stage2Ignition && !orbitTime && t < 1420;
    let thrust = 0, mdot = 0, cda = 0;
    if (stage1) { thrust = thrust1; mdot = mdot1; cda = cda1; }
    else if (stage2) {
      thrust = thrust2;
      mdot = mass > sepMass * 0.22 ? (prop.mdot2 || 95) : 0;
      cda = cda2;
    }

    const rho = alt < 150000 ? 1.225 * Math.exp(-Math.max(alt, 0) / 8000) : 0;
    const g = G0 * Math.pow(R_EARTH / (R_EARTH + alt), 2);
    const speed = Math.hypot(vUp, vDown);
    const q = 0.5 * rho * speed * speed;
    if (q > maxQ) { maxQ = q; maxQTime = t; }

    const drag = 0.5 * rho * speed * speed * cda;
    const dragK = speed > 0 ? drag / speed : 0;
    const p = (pitchFor(t) * Math.PI) / 180;
    const aUp = (thrust * Math.cos(p) - dragK * vUp) / mass - g + (vDown * vDown) / (R_EARTH + alt);
    const aDown = (thrust * Math.sin(p) - dragK * vDown) / mass;

    vUp += aUp * dt;
    vDown += aDown * dt;
    alt += vUp * dt;
    range += vDown * dt;
    mass -= mdot * dt;
    t += dt;
    if (alt < 0) alt = 0;

    if (!orbitTime && speed >= targetSpeed) orbitTime = t;

    if (t - lastSample >= sampleStep - 1e-9) {
      lastSample = t;
      const geo = greatCircle(SITE.lat, SITE.lon, range);
      const pos = Cesium.Cartesian3.fromDegrees(geo.lon, geo.lat, SITE.padHeight + 9 + alt);
      const pitch = pitchFor(t);
      const prop1 = stage1 ? clamp01(1 - (mdot1 * t) / (mdot1 * burn1)) : 0;
      const prop2Frac = stage2 ? clamp01(1 - (mdot * (t - stage2Ignition)) / (prop.prop2Mass || 30000)) : (orbitTime ? 0 : 1);
      samples.push(makeSample(
        t, pos, alt, speed, vUp, vDown, q, range, pitch, mass, thrust,
        prop1, prop2Frac
      ));
    }
  }

  const orbit = orbitTime ?? Math.min(tEnd - 40, Math.max(stage2Ignition + burn2, 400));
  samples.sort((a, b) => a.t - b.t);

  const events = [
    {
      id: "ignition", t: MISSION.ignition, title: "点火", en: "IGNITION",
      detail: hasBoosters
        ? `一级发动机与 ${family.boosterCount} 台助推器点火，推力爬升至额定值。`
        : "一级发动机点火，推力爬升至额定值。",
    },
    { id: "liftoff", t: 0, title: "起飞", en: "LIFTOFF", detail: "释放牵制机构，运载火箭离开发射台。" },
    { id: "pitch", t: Math.round(12 * pitchScale), title: "程序转弯", en: "PITCH-OVER", detail: `开始按射向 ${Math.round(SITE.azimuth)}° 程序转弯。` },
    { id: "maxq", t: maxQTime, title: "最大动压", en: "MAX-Q", detail: `气动压力达到峰值 ${(maxQ / 1000).toFixed(1)} kPa。` },
    ...(hasBoosters
      ? [{
          id: "boosterSep", t: MISSION.boosterSep, title: "助推器分离", en: "BOOSTER SEPARATION",
          detail: `${family.boosterCount} 台助推器推进剂耗尽，分离并向两侧抛离。`,
        }]
      : []),
    { id: "stageSep", t: MISSION.stageSep, title: "一二级分离", en: "STAGE SEPARATION", detail: "一级发动机关机，级间分离。" },
    { id: "stage2", t: MISSION.stage2Ignition, title: "二级点火", en: "STAGE 2 IGNITION", detail: "二级发动机点火，继续加速。" },
    { id: "fairing", t: MISSION.fairingSep, title: "整流罩分离", en: "FAIRING JETTISON", detail: "抛整流罩，卫星暴露于空间环境。" },
    { id: "orbit", t: orbit, title: "入轨", en: "ORBITAL INSERTION", detail: `速度达到 ${(targetSpeed / 1000).toFixed(2)} km/s，二级关机，载荷进入预定轨道。` },
  ];

  const phases = [
    { t: MISSION.t0, name: "终端倒计时", en: "TERMINAL COUNT" },
    { t: MISSION.ignition, name: "点火", en: "IGNITION" },
    { t: 0, name: "起飞", en: "LIFTOFF" },
    { t: Math.round(12 * pitchScale), name: "程序转弯", en: "PITCH-OVER" },
    { t: maxQTime, name: "最大动压", en: "MAX-Q" },
    ...(hasBoosters ? [{ t: MISSION.boosterSep, name: "助推分离", en: "BOOSTER SEP" }] : []),
    { t: MISSION.stageSep, name: "一二级分离", en: "STAGE SEP" },
    { t: MISSION.fairingSep, name: "抛整流罩", en: "FAIRING" },
    { t: orbit, name: "入轨", en: "ORBIT" },
  ];

  /* --------------------------------------------------------------- access */
  const n = samples.length;
  const first = samples[0], last = samples[n - 1];

  function sampleAt(time) {
    const tt = Math.max(first.t, Math.min(last.t, time));
    if (tt <= first.t) return first;
    if (tt >= last.t) return last;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].t <= tt) lo = mid;
      else hi = mid;
    }
    const a = samples[lo], b = samples[hi];
    const f = Math.max(0, Math.min(1, (tt - a.t) / (b.t - a.t || 1)));
    if (f <= 0) return a;
    if (f >= 1) return b;
    return {
      t: tt,
      pos: Cesium.Cartesian3.lerp(a.pos, b.pos, f, new Cesium.Cartesian3()),
      alt: lerp(a.alt, b.alt, f),
      speed: lerp(a.speed, b.speed, f),
      vUp: lerp(a.vUp, b.vUp, f),
      vDown: lerp(a.vDown, b.vDown, f),
      q: lerp(a.q, b.q, f),
      range: lerp(a.range, b.range, f),
      pitch: lerp(a.pitch, b.pitch, f),
      mass: lerp(a.mass, b.mass, f),
      thrust: lerp(a.thrust, b.thrust, f),
      prop1: lerp(a.prop1, b.prop1, f),
      prop2: lerp(a.prop2, b.prop2, f),
    };
  }

  const scratch = {
    up: new Cesium.Cartesian3(),
    east: new Cesium.Cartesian3(),
    north: new Cesium.Cartesian3(),
    hd: new Cesium.Cartesian3(),
    axis: new Cesium.Cartesian3(),
    side: new Cesium.Cartesian3(),
    other: new Cesium.Cartesian3(),
    vel: new Cesium.Cartesian3(),
  };

  function basisAt(time, result = {}) {
    const s = sampleAt(time);
    const up = Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(s.pos, result.up || new Cesium.Cartesian3());
    const east = Cesium.Cartesian3.normalize(
      Cesium.Cartesian3.cross(Cesium.Cartesian3.UNIT_Z, up, result.east || new Cesium.Cartesian3()),
      result.east || new Cesium.Cartesian3()
    );
    const north = Cesium.Cartesian3.cross(up, east, result.north || new Cesium.Cartesian3());
    const hd = Cesium.Cartesian3.normalize(
      Cesium.Cartesian3.add(
        Cesium.Cartesian3.multiplyByScalar(east, Math.sin(az), result.hd || new Cesium.Cartesian3()),
        Cesium.Cartesian3.multiplyByScalar(north, Math.cos(az), result.hd || new Cesium.Cartesian3()),
        result.hd || new Cesium.Cartesian3()
      ),
      result.hd || new Cesium.Cartesian3()
    );
    const p = (s.pitch * Math.PI) / 180;
    const axis = Cesium.Cartesian3.normalize(
      Cesium.Cartesian3.add(
        Cesium.Cartesian3.multiplyByScalar(up, Math.cos(p), result.axis || new Cesium.Cartesian3()),
        Cesium.Cartesian3.multiplyByScalar(hd, Math.sin(p), result.axis || new Cesium.Cartesian3()),
        result.axis || new Cesium.Cartesian3()
      ),
      result.axis || new Cesium.Cartesian3()
    );
    const side = Cesium.Cartesian3.normalize(
      Cesium.Cartesian3.cross(hd, up, result.side || new Cesium.Cartesian3()),
      result.side || new Cesium.Cartesian3()
    );
    const other = Cesium.Cartesian3.cross(axis, side, result.other || new Cesium.Cartesian3());
    return { sample: s, up, east, north, hd, axis, side, other };
  }

  function velocityAt(time) {
    const a = sampleAt(time - 0.06);
    const b = sampleAt(time + 0.06);
    return Cesium.Cartesian3.divideByScalar(
      Cesium.Cartesian3.subtract(b.pos, a.pos, scratch.vel),
      0.12,
      scratch.vel
    );
  }

  return {
    pad,
    hdPad,
    samples,
    events,
    phases,
    maxQ,
    maxQTime,
    orbitTime: orbit,
    sampleAt,
    basisAt,
    velocityAt,
    azimuth: SITE.azimuth,
    targetSpeed,
    burn1,
    burn2,
  };
}

function makeSample(t, pos, alt, speed, vUp, vDown, q, range, pitch, mass, thrust, prop1, prop2) {
  return { t, pos, alt, speed, vUp, vDown, q, range, pitch, mass, thrust, prop1, prop2 };
}

function greatCircle(lat1Deg, lon1Deg, distance) {
  const lat1 = Cesium.Math.toRadians(lat1Deg);
  const lon1 = Cesium.Math.toRadians(lon1Deg);
  const az = Cesium.Math.toRadians(SITE.azimuth);
  const ang = distance / R_EARTH;
  const sinLat2 = Math.sin(lat1) * Math.cos(ang) + Math.cos(lat1) * Math.sin(ang) * Math.cos(az);
  const lat2 = Math.asin(Math.max(-1, Math.min(1, sinLat2)));
  const lon2 = lon1 + Math.atan2(
    Math.sin(az) * Math.sin(ang) * Math.cos(lat1),
    Math.cos(ang) - Math.sin(lat1) * Math.sin(lat2)
  );
  return {
    lat: Cesium.Math.toDegrees(lat2),
    lon: Cesium.Math.toDegrees(lon2),
  };
}

/* Sun visibility for a point in ECEF (used by the exhaust trail shader-ish lighting). */
export function sunFactor(position, sunDir) {
  const len = Cesium.Cartesian3.magnitude(position);
  if (len < 1) return 0;
  const cos = Cesium.Cartesian3.dot(position, sunDir) / len;
  if (cos >= 0) return 1;
  const perp = Math.sqrt(Math.max(0, len * len - cos * cos * len * len));
  const start = 6371000 - 9000;
  const end = 6371000 + 32000;
  if (perp > end) return 1;
  if (perp < start) {
    // fully inside the umbra, softened near the terminator
    const terminator = Math.max(0, 1 - Math.abs(cos) * 6.5);
    return 0.06 + terminator * 0.12;
  }
  return Math.min(1, (perp - start) / (end - start));
}
