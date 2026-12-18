/* Exhaust plume, diffusion trail and ground steam. */
import { MISSION } from "./config.js";
import { sunFactor } from "./trajectory.js";
import { propulsionOf, smokeOf } from "./vehicle-families.js";

/* Exhaust-trail tint per propellant. The low pair is the soot/ice colour in
 * thick air; the high pair is the sunlit vacuum plume after ~30 km, where
 * kerosene thins to white, hydrogen to pale blue, hypergolics stay ochre and
 * solids stay dense white. */
const SMOKE_TINTS = {
  kerolox: {
    lit: [0.9, 0.87, 0.83], dark: [0.17, 0.16, 0.15],
    highLit: [0.96, 0.96, 0.96], highDark: [0.26, 0.27, 0.28],
  },
  solid: {
    lit: [0.99, 0.985, 0.96], dark: [0.37, 0.36, 0.34],
    highLit: [1.0, 0.99, 0.95], highDark: [0.44, 0.43, 0.4],
  },
  hydrolox: {
    lit: [0.94, 0.96, 1.0], dark: [0.42, 0.46, 0.52],
    highLit: [0.88, 0.94, 1.0], highDark: [0.3, 0.37, 0.5],
  },
  methalox: {
    lit: [0.93, 0.94, 0.99], dark: [0.25, 0.27, 0.34],
    highLit: [0.9, 0.93, 1.0], highDark: [0.28, 0.31, 0.42],
  },
  hypergolic: {
    lit: [0.95, 0.84, 0.68], dark: [0.34, 0.27, 0.19],
    highLit: [0.97, 0.87, 0.72], highDark: [0.4, 0.32, 0.22],
  },
};
const STEAM_TINT = {
  lit: [0.95, 0.94, 0.9], dark: [0.2, 0.23, 0.26],
  highLit: [0.95, 0.94, 0.9], highDark: [0.2, 0.23, 0.26],
};
const DEFAULT_TINT = SMOKE_TINTS.kerolox;

function tintOf(prop) {
  return SMOKE_TINTS[prop] || DEFAULT_TINT;
}

/* Plume colour per propellant. near/far are nozzle/tail colours in thick air,
 * vac is the expanded high-altitude colour, glow/halo drive the additive
 * billboards that make the flame read as a light source. */
const PLUME_PALETTES = {
  kerolox: {
    core: { near: [1.0, 0.97, 0.9], far: [1.0, 0.68, 0.24] },
    mid: { near: [1.0, 0.78, 0.4], far: [0.94, 0.4, 0.06] },
    outer: { near: [0.96, 0.55, 0.18], far: [0.55, 0.2, 0.03] },
    envelope: { near: [0.8, 0.4, 0.12], far: [0.36, 0.13, 0.02] },
    vac: [0.97, 0.87, 0.62], vacAlpha: 0.55,
    glow: [1.0, 0.66, 0.28], glowVac: [0.98, 0.84, 0.6],
    halo: [0.86, 0.38, 0.08], haloVac: [0.9, 0.76, 0.5],
  },
  hydrolox: {
    core: { near: [0.95, 0.97, 1.0], far: [0.62, 0.78, 1.0] },
    mid: { near: [0.6, 0.75, 1.0], far: [0.26, 0.44, 0.95] },
    outer: { near: [0.38, 0.52, 0.96], far: [0.1, 0.18, 0.58] },
    envelope: { near: [0.3, 0.44, 0.9], far: [0.06, 0.12, 0.4] },
    vac: [0.6, 0.72, 1.0], vacAlpha: 0.42,
    glow: [0.72, 0.84, 1.0], glowVac: [0.58, 0.72, 1.0],
    halo: [0.3, 0.45, 0.95], haloVac: [0.42, 0.6, 1.0],
  },
  methalox: {
    core: { near: [1.0, 0.96, 1.0], far: [0.82, 0.62, 1.0] },
    mid: { near: [0.82, 0.64, 1.0], far: [0.52, 0.32, 0.98] },
    outer: { near: [0.56, 0.4, 0.98], far: [0.2, 0.12, 0.6] },
    envelope: { near: [0.42, 0.3, 0.95], far: [0.1, 0.07, 0.4] },
    vac: [0.75, 0.63, 1.0], vacAlpha: 0.66,
    glow: [0.82, 0.66, 1.0], glowVac: [0.7, 0.56, 1.0],
    halo: [0.42, 0.24, 0.9], haloVac: [0.52, 0.38, 1.0],
  },
  hypergolic: {
    core: { near: [1.0, 0.96, 0.82], far: [1.0, 0.6, 0.16] },
    mid: { near: [1.0, 0.76, 0.3], far: [0.92, 0.4, 0.06] },
    outer: { near: [0.82, 0.42, 0.1], far: [0.46, 0.15, 0.03] },
    envelope: { near: [0.68, 0.3, 0.06], far: [0.3, 0.1, 0.02] },
    vac: [1.0, 0.65, 0.22], vacAlpha: 0.6,
    glow: [1.0, 0.68, 0.24], glowVac: [1.0, 0.62, 0.2],
    halo: [0.8, 0.32, 0.05], haloVac: [0.9, 0.5, 0.12],
  },
  solid: {
    core: { near: [1.0, 0.99, 0.95], far: [1.0, 0.84, 0.5] },
    mid: { near: [1.0, 0.9, 0.64], far: [1.0, 0.6, 0.22] },
    outer: { near: [1.0, 0.68, 0.34], far: [0.74, 0.34, 0.1] },
    envelope: { near: [0.92, 0.58, 0.24], far: [0.5, 0.22, 0.06] },
    vac: [1.0, 0.92, 0.76], vacAlpha: 0.72,
    glow: [1.0, 0.8, 0.4], glowVac: [1.0, 0.9, 0.66],
    halo: [0.92, 0.52, 0.2], haloVac: [1.0, 0.8, 0.5],
  },
};

function paletteOf(prop) {
  return PLUME_PALETTES[prop] || PLUME_PALETTES.kerolox;
}

const FLAME_FALLBACK = [1.0, 0.55, 0.2];

function makePuffTexture() {
  const size = 128;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, size, size);
  ctx.globalCompositeOperation = "lighter";
  const blobs = 9;
  for (let i = 0; i < blobs; i++) {
    const a = (i / blobs) * Math.PI * 2 + Math.random();
    const r = 12 + Math.random() * 22;
    const cx = size / 2 + Math.cos(a) * (6 + Math.random() * 22);
    const cy = size / 2 + Math.sin(a) * (6 + Math.random() * 22);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r + 20);
    g.addColorStop(0, "rgba(255,255,255,0.34)");
    g.addColorStop(0.45, "rgba(255,255,255,0.16)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 20, 0, Math.PI * 2);
    ctx.fill();
  }
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, "rgba(255,255,255,0.5)");
  g.addColorStop(0.4, "rgba(255,255,255,0.22)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return c;
}

function makeGlowTexture() {
  const size = 128;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.18, "rgba(255,238,205,0.95)");
  g.addColorStop(0.45, "rgba(255,170,80,0.35)");
  g.addColorStop(1, "rgba(255,120,40,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return c;
}

export class Effects {
  constructor(viewer, mission) {
    this.viewer = viewer;
    this.scene = viewer.scene;
    this.mission = mission;
    this.t = MISSION.t0;
    this.spawnAcc = 0;
    this.steamAcc = 0;
    // plume trail and ground deluge steam are on by default
    this.trailVisible = true;
    this.smokeVisible = true;

    this.puffImage = makePuffTexture();
    this.glowImage = makeGlowTexture();

    this.trail = this.scene.primitives.add(
      new Cesium.BillboardCollection({ scene: this.scene })
    );
    this.glow = this.scene.primitives.add(
      new Cesium.BillboardCollection({
        scene: this.scene,
        blendOption: Cesium.BlendOption.ADDITIVE,
      })
    );

    this.puffSlots = [];
    const start = this.mission.pad.position;
    for (let i = 0; i < 900; i++) {
      const b = this.trail.add({
        position: start,
        image: this.puffImage,
        sizeInMeters: true,
        scale: 0,
        show: false,
        color: Cesium.Color.WHITE.withAlpha(0.0),
        rotation: Math.random() * Math.PI * 2,
      });
      this.puffSlots.push({
        b, active: false, birth: 0, life: 20, size0: 20, grow: 20,
        sun: 1, alpha: 0.5, steam: false, seed: Math.random(), high: 0, flame: FLAME_FALLBACK,
      });
    }
    this.puffPtr = 0;

    this.glows = [];
    for (let i = 0; i < 6; i++) {
      const b = this.glow.add({
        position: start,
        image: this.glowImage,
        sizeInMeters: true,
        scale: 0,
        show: false,
        color: Cesium.Color.WHITE.withAlpha(0.0),
      });
      this.glows.push(b);
    }
    // soft volumetric glow travelling down the plume body
    this.plumeGlows = [];
    for (let i = 0; i < 2; i++) {
      const b = this.glow.add({
        position: start,
        image: this.glowImage,
        sizeInMeters: true,
        scale: 0,
        show: false,
        color: Cesium.Color.WHITE.withAlpha(0.0),
      });
      this.plumeGlows.push(b);
    }

    this._color = new Cesium.Color();
    this._nozzlePos = new Cesium.Cartesian3();
    this._tmp = new Cesium.Cartesian3();
    this.sunCheck = 0;
    this.flash = this.glow.add({
      position: this.mission.pad.position,
      image: this.glowImage,
      sizeInMeters: true,
      scale: 0,
      show: false,
      color: Cesium.Color.WHITE.withAlpha(0),
    });
    // bright ignition bloom at the second-stage nozzle
    this.stage2Flash = this.glow.add({
      position: this.mission.pad.position,
      image: this.glowImage,
      sizeInMeters: true,
      scale: 0,
      show: false,
      color: Cesium.Color.WHITE.withAlpha(0),
    });
    this._s2Burst = false;
  }

  reset() {
    for (const slot of this.puffSlots) {
      slot.active = false;
      slot.b.show = false;
    }
    this.spawnAcc = 0;
    this.steamAcc = 0;
    if (this.plume) this.plume.layers.forEach((l) => (l.primitive.show = false));
    if (this.bell) this.bell.primitive.show = false;
    this.stage2Flash.show = false;
    this._s2Burst = false;
    if (this.boosterPlumes) this.boosterPlumes.forEach((bp) => (bp.primitive.show = false));
    this.plumeGlows?.forEach((g) => (g.show = false));
    this.glows.forEach((g) => (g.show = false));
    this.flash.show = false;
  }

  setVisible(trail, smoke) {
    this.trail.show = trail;
    this.trailVisible = trail;
    this.smokeVisible = smoke;
  }

  /* 真实风场：地面风带低层烟团、高空风（500hPa）带高层尾迹，
   * 让尾迹/蒸汽按当时的风向风速漂移，而不是笔直上升。 */
  setWind(origin, dirDeg, speedMs, highDirDeg, highSpeedMs) {
    if (!origin || !Number.isFinite(speedMs)) {
      this.wind = null;
      return;
    }
    const m = Cesium.Transforms.eastNorthUpToFixedFrame(origin);
    const rad = Math.PI / 180;
    this.wind = {
      east: Cesium.Matrix4.multiplyByPointAsVector(m, new Cesium.Cartesian3(1, 0, 0), new Cesium.Cartesian3()),
      north: Cesium.Matrix4.multiplyByPointAsVector(m, new Cesium.Cartesian3(0, 1, 0), new Cesium.Cartesian3()),
      low: [speedMs * Math.sin(dirDeg * rad), speedMs * Math.cos(dirDeg * rad)],
      high: [
        (Number.isFinite(highSpeedMs) ? highSpeedMs : speedMs) * Math.sin((Number.isFinite(highDirDeg) ? highDirDeg : dirDeg) * rad),
        (Number.isFinite(highSpeedMs) ? highSpeedMs : speedMs) * Math.cos((Number.isFinite(highDirDeg) ? highDirDeg : dirDeg) * rad),
      ],
    };
  }

  update(t, dt, vehicle, sunDir, sunElev) {
    this.t = t;
    const burning1 = t >= 0 && t < MISSION.stageSep;
    const hasBoosters = (vehicle.rocket?.boosterCount || 0) > 0;
    const boosterOn = hasBoosters && burning1 && t < MISSION.boosterSep;
    const burning2 = t >= MISSION.stage2Ignition && t < this.mission.orbitTime;
    const s = vehicle.sample;
    const b = vehicle.basis;
    if (!s || !b) return;

    // Low sun over the horizon physically paints the sunlit plume gold/rose.
    // Prefer the true solar elevation at the pad (twilight is a ground effect);
    // fall back to the local elevation at the vehicle.
    const sinElev = Cesium.Cartesian3.dot(sunDir, b.up);
    const vehicleElev = (Math.asin(Math.max(-1, Math.min(1, sinElev))) * 180) / Math.PI;
    const elev = Number.isFinite(sunElev) ? sunElev : vehicleElev;
    let sunset = 0;
    if (elev < 0.5) {
      sunset = Math.min(1, Math.max(0, (elev + 18) / 14));
      sunset *= Math.min(1, Math.max(0, (0.5 - elev) / 2.5));
    }
    this.sunset = sunset;

    this.sunCheck += dt;
    const refreshSun = this.sunCheck > 0.4;
    if (refreshSun) this.sunCheck = 0;

    /* ---------------------------------------------------------- trail spawn */
    const prof = this.profileFor(vehicle);
    if (this.trailVisible && (burning1 || burning2)) {
      // after booster jettison only the core stage is still firing
      const coreOnly = burning1 && !boosterOn && !burning2;
      const density = burning2 ? prof.density2 : (coreOnly ? prof.coreDensity : prof.density1);
      const tint = burning2 ? prof.tint2 : (coreOnly ? prof.coreTint : prof.tint1);
      const rate = (burning1 ? 34 : 22) * (0.45 + 0.95 * density) * prof.size;
      const alt = s.alt;
      const pl = propulsionOf(vehicle.family);
      const propNow = burning2 ? pl.prop2 : (coreOnly ? pl.prop1 : (pl.boosterProp || pl.prop1));
      const palNow = paletteOf(propNow);
      const highMix = Math.min(1, Math.max(0, (alt - 12000) / 30000));
      this.spawnAcc += dt * rate;
      const stage2Base = vehicle.rocket?.stage2Base ?? 55;
      const base = burning2
        ? Cesium.Cartesian3.add(
            s.pos,
            Cesium.Cartesian3.multiplyByScalar(b.axis, stage2Base, this._tmp),
            new Cesium.Cartesian3()
          )
        : s.pos;
      while (this.spawnAcc >= 1) {
        this.spawnAcc -= 1;
        const high = alt > 35000;
        let pos;
        let size0;
        let grow;
        let alpha;
        if (alt > 22000) {
          // upper-atmosphere exhaust: lay puffs on a bell-shaped shell instead
          // of a narrow column, with a few long streamers trailing behind
          const bMix = 0.5 + highMix * 0.7;
          const bellR = (high ? 120 : 60) * prof.size * bMix;
          const bellL = (high ? 240 : 120) * prof.size * bMix;
          const tentacle = Math.random() < 0.22;
          const along = tentacle
            ? bellL * (0.95 + Math.random() * 0.6)
            : bellL * (0.1 + Math.random() * 0.8);
          const rr = tentacle
            ? bellR * 0.2 * Math.random()
            : bellR * (0.45 + Math.random() * 0.55);
          const ang = Math.random() * Math.PI * 2;
          pos = Cesium.Cartesian3.add(
            Cesium.Cartesian3.add(
              base,
              Cesium.Cartesian3.multiplyByScalar(b.axis, -along, new Cesium.Cartesian3()),
              new Cesium.Cartesian3()
            ),
            Cesium.Cartesian3.add(
              Cesium.Cartesian3.multiplyByScalar(b.side, Math.cos(ang) * rr, new Cesium.Cartesian3()),
              Cesium.Cartesian3.multiplyByScalar(b.other, Math.sin(ang) * rr, new Cesium.Cartesian3()),
              new Cesium.Cartesian3()
            ),
            new Cesium.Cartesian3()
          );
          size0 = (tentacle ? 14 : 26) * prof.size;
          grow = (tentacle ? 16 : 30) * prof.size;
          alpha = (tentacle ? 0.15 : 0.23) * (0.6 + 0.7 * density);
        } else {
          const spread = (burning1 ? 1.6 : 0.8) * prof.size;
          pos = new Cesium.Cartesian3(
            base.x + (Math.random() - 0.5) * spread * 2,
            base.y + (Math.random() - 0.5) * spread * 2,
            base.z + (Math.random() - 0.5) * spread * 2
          );
          size0 = (high ? 22 : 12 + Math.min(alt * 0.0005, 9)) * prof.size;
          grow = (high ? 20 : 14 + Math.min(alt * 0.001, 14)) * prof.size;
          alpha = (high ? 0.3 : 0.5) * (0.5 + 0.9 * density);
        }
        this.spawnPuff(pos, {
          life: high ? 34 : 22,
          size0,
          grow,
          alpha,
          sunDir,
          steam: false,
          tint,
          high: highMix,
          flame: palNow.glow,
        });
      }

      // one-shot start-up burst right at the second-stage nozzle
      if (burning2 && !this._s2Burst) {
        this._s2Burst = true;
        const stage2Base = vehicle.rocket?.stage2Base ?? 55;
        const nozzle = Cesium.Cartesian3.add(
          s.pos,
          Cesium.Cartesian3.multiplyByScalar(b.axis, stage2Base, new Cesium.Cartesian3()),
          new Cesium.Cartesian3()
        );
        const prop2 = paletteOf(propulsionOf(vehicle.family).prop2);
        for (let i = 0; i < 30; i++) {
          const ang = Math.random() * Math.PI * 2;
          const rr = Math.random() * 7;
          const down = Math.random() * 18;
          const pos = Cesium.Cartesian3.add(
            Cesium.Cartesian3.add(
              nozzle,
              Cesium.Cartesian3.multiplyByScalar(b.axis, -down, new Cesium.Cartesian3()),
              new Cesium.Cartesian3()
            ),
            Cesium.Cartesian3.add(
              Cesium.Cartesian3.multiplyByScalar(b.side, Math.cos(ang) * rr, new Cesium.Cartesian3()),
              Cesium.Cartesian3.multiplyByScalar(b.other, Math.sin(ang) * rr, new Cesium.Cartesian3()),
              new Cesium.Cartesian3()
            ),
            new Cesium.Cartesian3()
          );
          this.spawnPuff(pos, {
            life: 24,
            size0: 9 * prof.size,
            grow: 26 * prof.size,
            alpha: 0.38,
            sunDir,
            steam: false,
            tint,
            high: 1,
            flame: prop2.glow,
          });
        }
      }
    }

    /* ------------------------------------------------------- ignition steam */
    if (this.smokeVisible && t > -0.8 && t < 7.5) {
      this.steamAcc += dt * 26;
      const pad = this.mission.pad;
      while (this.steamAcc >= 1) {
        this.steamAcc -= 1;
        const ang = Math.random() * Math.PI * 2;
        const r = 4 + Math.random() * 30;
        const pos = Cesium.Cartesian3.add(
          pad.position,
          Cesium.Cartesian3.add(
            Cesium.Cartesian3.multiplyByScalar(pad.east, Math.cos(ang) * r, new Cesium.Cartesian3()),
            Cesium.Cartesian3.multiplyByScalar(pad.north, Math.sin(ang) * r, new Cesium.Cartesian3()),
            new Cesium.Cartesian3()
          ),
          new Cesium.Cartesian3()
        );
        this.spawnPuff(pos, {
          life: 11 + Math.random() * 6,
          size0: 9,
          grow: 16,
          alpha: 0.4,
          sunDir,
          steam: true,
          high: 0,
        });
      }
    }

    /* -------------------------------------------------------------- update */
    for (const slot of this.puffSlots) {
      if (!slot.active) continue;
      const age = t - slot.birth;
      if (age < 0) { continue; }
      const f = age / slot.life;
      if (f >= 1) {
        slot.active = false;
        slot.b.show = false;
        continue;
      }
      if (this.wind) {
        const wv = (slot.high || 0) > 0.5 ? this.wind.high : this.wind.low;
        if (wv[0] || wv[1]) {
          const p = slot.b.position;
          const ex = this.wind.east;
          const nx = this.wind.north;
          p.x += (ex.x * wv[0] + nx.x * wv[1]) * dt;
          p.y += (ex.y * wv[0] + nx.y * wv[1]) * dt;
          p.z += (ex.z * wv[0] + nx.z * wv[1]) * dt;
        }
      }
      const size = Math.min(150, slot.size0 + slot.grow * Math.pow(age, 0.72));
      slot.b.scale = size / 128;
      const fadeIn = Math.min(1, age / 0.55);
      const fadeOut = 1 - Math.max(0, (f - 0.55) / 0.45);
      const alpha = Math.max(0, Math.min(1, slot.alpha * fadeIn * fadeOut));

      if (refreshSun) slot.sun = sunFactor(slot.b.position, sunDir);
      const tint = slot.steam ? STEAM_TINT : (slot.tint || DEFAULT_TINT);
      const hi = slot.high || 0;
      const warm = slot.steam ? 0.86 : 1.0;
      // exhaust smoke right behind the engine catches the flame light
      const flame = slot.steam ? 0 : Math.max(0, 1 - age / 1.6) * 0.7;
      const fl = slot.flame || FLAME_FALLBACK;
      const litR = (tint.lit[0] + (tint.highLit[0] - tint.lit[0]) * hi) * warm * (1 - flame) + fl[0] * flame;
      const litG = (tint.lit[1] + (tint.highLit[1] - tint.lit[1]) * hi) * warm * (1 - flame) + fl[1] * flame;
      const litB = (tint.lit[2] + (tint.highLit[2] - tint.lit[2]) * hi) * warm * (1 - flame) + fl[2] * flame;
      const darkR = tint.dark[0] + (tint.highDark[0] - tint.dark[0]) * hi;
      const darkG = tint.dark[1] + (tint.highDark[1] - tint.dark[1]) * hi;
      const darkB = tint.dark[2] + (tint.highDark[2] - tint.dark[2]) * hi;
      const sf = slot.sun;
      const cR = darkR + (litR - darkR) * sf;
      const cG = darkG + (litG - darkG) * sf;
      const cB = darkB + (litB - darkB) * sf;
      // sunlit puffs at twilight take on the sunset colour of the low sun
      const w = (this.sunset || 0) * 0.85 * sf;
      this._color.red = cR * (1 - w) + 1.0 * w;
      this._color.green = cG * (1 - w) + 0.58 * w;
      this._color.blue = cB * (1 - w) + 0.34 * w;
      this._color.alpha = alpha;
      slot.b.color = this._color;
    }

    /* --------------------------------------------------------------- plume */
    this.updatePlume(t, vehicle, b, s, burning1, burning2, boosterOn);

    /* --------------------------------------------------------- pad flash */
    const flash = this.flash;
    if (t > -3.2 && t < 6) {
      const k = t < 0 ? (t + 3.2) / 3.2 : Math.max(0, 1 - t / 6);
      flash.show = true;
      flash.position = this.mission.pad.position;
      flash.scale = (16 + 42 * k) / 128;
      flash.color = new Cesium.Color(1.0, 0.62, 0.28, 0.32 * k);
    } else {
      flash.show = false;
    }
  }

  profileFor(vehicle) {
    if (this._profile && this._profile.id === vehicle.family) return this._profile;
    const p = propulsionOf(vehicle.family);
    const smoke1 = Math.max(smokeOf(p.prop1), smokeOf(p.boosterProp || p.prop1));
    const thrust = p.thrust1 || 7.5e6;
    const size = Math.max(0.7, Math.min(1.6, Math.sqrt(thrust / 7.5e6)));
    this._profile = {
      id: vehicle.family,
      density1: smoke1,
      density2: smokeOf(p.prop2),
      size,
      tint1: tintOf(p.boosterProp || p.prop1),
      tint2: tintOf(p.prop2),
      coreDensity: smokeOf(p.prop1),
      coreTint: tintOf(p.prop1),
    };
    return this._profile;
  }

  updatePlume(t, vehicle, b, s, burning1, burning2, boosterOn) {
    const alt = s.alt;
    const stage2 = burning2;
    const active = burning1 || burning2;
    if (!this.plume) this.buildPlume();
    this.glows.forEach((g) => (g.show = false));
    if (!active) {
      this.plume.layers.forEach((l) => (l.primitive.show = false));
      if (this.bell) this.bell.primitive.show = false;
      if (this.stage2Flash) this.stage2Flash.show = false;
      this.boosterPlumes.forEach((bp) => (bp.primitive.show = false));
      this.plumeGlows.forEach((g) => (g.show = false));
      return;
    }

    const rocket = vehicle.rocket || {};
    const coreR = rocket.coreRadius || 2.5;
    const stage2Base = rocket.stage2Base ?? 55;
    const scale = coreR / 2.5;
    const axis = b.axis, side = b.side, other = b.other;
    const basePos = stage2
      ? Cesium.Cartesian3.add(
          s.pos,
          Cesium.Cartesian3.multiplyByScalar(axis, stage2Base, new Cesium.Cartesian3()),
          new Cesium.Cartesian3()
        )
      : s.pos;
    const growth = 1 + Math.min(alt / 60000, 1) * 1.1;
    const vac = Cesium.Math.clamp((alt - 16000) / 54000, 0, 1);
    // start-up transient in the first ~2 s after second-stage ignition
    const ignite = stage2 ? Math.max(0, 1 - (t - MISSION.stage2Ignition) / 2.2) : 0;
    const pal = paletteOf(stage2 ? propulsionOf(vehicle.family).prop2 : propulsionOf(vehicle.family).prop1);
    const sunset = (this.sunset || 0) * 0.8;
    const vacCol = [
      pal.vac[0] * (1 - sunset) + 1.0 * sunset,
      pal.vac[1] * (1 - sunset) + 0.6 * sunset,
      pal.vac[2] * (1 - sunset) + 0.36 * sunset,
    ];
    const length = (stage2 ? 16 : 24) * scale * (0.7 + growth * 0.7) * (1 + vac * 0.55) * (1 + 0.45 * ignite);
    const radius = (stage2 ? 1.8 : 3.0) * scale * growth * (1 + vac * 1.0) * (1 + 0.3 * ignite);

    const rot = new Cesium.Matrix3();
    Cesium.Matrix3.setColumn(rot, 0, side, rot);
    Cesium.Matrix3.setColumn(rot, 1, other, rot);
    Cesium.Matrix3.setColumn(rot, 2, axis, rot);

    for (const layer of this.plume.layers) {
      const def = layer.def;
      const L = length * def.length;
      const R = radius * def.radius;
      layer.primitive.show = true;
      const center = Cesium.Cartesian3.add(
        basePos,
        Cesium.Cartesian3.multiplyByScalar(axis, -L * 0.5, new Cesium.Cartesian3()),
        new Cesium.Cartesian3()
      );
      const mat = Cesium.Matrix4.fromRotationTranslation(rot, center, new Cesium.Matrix4());
      Cesium.Matrix4.multiplyByScale(mat, new Cesium.Cartesian3(R, R, L), mat);
      layer.primitive.modelMatrix = mat;
      const spec = pal[def.key] || pal.mid;
      const u = layer.material.uniforms;
      u.time = t;
      u.altitude = vac;
      u.intensity = def.intensity * (stage2 ? 0.85 + 0.9 * ignite : 1);
      u.colorNear = new Cesium.Color(spec.near[0], spec.near[1], spec.near[2], def.alpha);
      u.colorFar = new Cesium.Color(spec.far[0], spec.far[1], spec.far[2], def.alpha);
      u.vacColor = new Cesium.Color(vacCol[0], vacCol[1], vacCol[2], 1);
      u.vacAlpha = pal.vacAlpha;
    }

    // second-stage ignition bloom: brief, bright, then fades into the plume
    if (stage2) {
      const tau = t - MISSION.stage2Ignition;
      const fl = this.stage2Flash;
      if (tau >= 0 && tau < 3.2) {
        const k = tau / 3.2;
        fl.show = true;
        fl.position = basePos;
        fl.scale = ((30 + 300 * k) * scale) / 128;
        const fc = pal.glowVac;
        fl.color = new Cesium.Color(fc[0], fc[1], fc[2], 0.9 * Math.pow(1 - k, 1.5));
      } else {
        fl.show = false;
      }
    } else {
      this.stage2Flash.show = false;
    }

    // high-altitude jellyfish bell around the vacuum-expanded plume
    if (this.bell) {
      const bellOn = alt > 18000;
      this.bell.primitive.show = bellOn;
      if (bellOn) {
        const bScale = scale * (0.35 + 0.65 * vac);
        const L = (stage2 ? 170 : 250) * bScale;
        const R = (stage2 ? 85 : 125) * bScale;
        const center = Cesium.Cartesian3.add(
          basePos,
          Cesium.Cartesian3.multiplyByScalar(axis, -L * 0.5, new Cesium.Cartesian3()),
          new Cesium.Cartesian3()
        );
        const mat = Cesium.Matrix4.fromRotationTranslation(rot, center, new Cesium.Matrix4());
        Cesium.Matrix4.multiplyByScale(mat, new Cesium.Cartesian3(R, R, L), mat);
        this.bell.primitive.modelMatrix = mat;
        const u = this.bell.material.uniforms;
        u.time = t;
        u.altitude = vac;
        u.intensity = 0.95 * (stage2 ? 0.8 : 1);
        u.bellColor = new Cesium.Color(vacCol[0], vacCol[1], vacCol[2], 0.55);
      }
    }

    // additive engine glow + wide halo
    const glowSize = (stage2 ? 11 : 18) * scale * growth * (1 + 0.6 * ignite);
    const g0 = this.glows[0];
    g0.show = true;
    g0.position = basePos;
    g0.scale = glowSize / 128;
    g0.color = Cesium.Color.lerp(
      new Cesium.Color(pal.glow[0], pal.glow[1], pal.glow[2], 0.44),
      new Cesium.Color(pal.glowVac[0], pal.glowVac[1], pal.glowVac[2], 0.32),
      vac,
      new Cesium.Color()
    );

    // plumes in vacuum look hollow: let the glow drift down the exhaust column
    for (let i = 0; i < this.plumeGlows.length; i++) {
      const dist = length * (0.42 + 0.3 * i);
      const g = this.plumeGlows[i];
      g.show = true;
      g.position = Cesium.Cartesian3.add(
        basePos,
        Cesium.Cartesian3.multiplyByScalar(axis, -dist, new Cesium.Cartesian3()),
        new Cesium.Cartesian3()
      );
      g.scale = (glowSize * (1.1 + 0.75 * i)) / 128;
      const ga = 0.16 / (i + 1);
      g.color = Cesium.Color.lerp(
        new Cesium.Color(pal.glow[0], pal.glow[1], pal.glow[2], ga),
        new Cesium.Color(pal.glowVac[0], pal.glowVac[1], pal.glowVac[2], ga * 0.7),
        vac,
        new Cesium.Color()
      );
    }

    const halo = this.glows[5];
    if (halo) {
      halo.show = true;
      halo.position = basePos;
      halo.scale = (glowSize * 2.15) / 128;
      halo.color = Cesium.Color.lerp(
        new Cesium.Color(pal.halo[0], pal.halo[1], pal.halo[2], 0.2),
        new Cesium.Color(pal.haloVac[0], pal.haloVac[1], pal.haloVac[2], 0.12),
        vac,
        new Cesium.Color()
      );
    }

    if (boosterOn) {
      const bpPal = paletteOf(propulsionOf(vehicle.family).boosterProp || "solid");
      const bR = rocket.boosterRadius || 3.95;
      const bBase = rocket.boosterBase || 0;
      const angles = (rocket.boosterAngles || []).map((d) => Cesium.Math.toRadians(d));
      for (let i = 0; i < angles.length && i + 1 < this.glows.length; i++) {
        const a = angles[i];
        const p = Cesium.Cartesian3.add(
          s.pos,
          Cesium.Cartesian3.add(
            Cesium.Cartesian3.multiplyByScalar(side, Math.cos(a) * bR, new Cesium.Cartesian3()),
            Cesium.Cartesian3.multiplyByScalar(other, Math.sin(a) * bR, new Cesium.Cartesian3()),
            new Cesium.Cartesian3()
          ),
          new Cesium.Cartesian3()
        );
        const g = this.glows[i + 1];
        g.show = true;
        g.position = p;
        g.scale = (7 * scale * growth) / 128;
        g.color = Cesium.Color.lerp(
          new Cesium.Color(bpPal.glow[0], bpPal.glow[1], bpPal.glow[2], 0.34),
          new Cesium.Color(bpPal.glowVac[0], bpPal.glowVac[1], bpPal.glowVac[2], 0.26),
          vac,
          new Cesium.Color()
        );
      }

      const bu = this.boosterPlumes[0]?.material.uniforms;
      if (bu) {
        const bs = bpPal.mid;
        bu.colorNear = new Cesium.Color(bs.near[0], bs.near[1], bs.near[2], 0.5);
        bu.colorFar = new Cesium.Color(bs.far[0], bs.far[1], bs.far[2], 0.5);
        bu.vacColor = new Cesium.Color(bpPal.vac[0], bpPal.vac[1], bpPal.vac[2], 1);
        bu.vacAlpha = bpPal.vacAlpha;
      }

      this.boosterPlumes.forEach((bp, i) => {
        if (i >= angles.length) {
          bp.primitive.show = false;
          return;
        }
        const a = angles[i];
        const off = Cesium.Cartesian3.add(
          Cesium.Cartesian3.add(
            Cesium.Cartesian3.multiplyByScalar(side, Math.cos(a) * bR, new Cesium.Cartesian3()),
            Cesium.Cartesian3.multiplyByScalar(other, Math.sin(a) * bR, new Cesium.Cartesian3()),
            new Cesium.Cartesian3()
          ),
          Cesium.Cartesian3.multiplyByScalar(axis, bBase, new Cesium.Cartesian3()),
          new Cesium.Cartesian3()
        );
        const bBasePos = Cesium.Cartesian3.add(basePos, off, new Cesium.Cartesian3());
        const L = length * 0.55;
        const R = radius * 0.4;
        bp.primitive.show = true;
        const center = Cesium.Cartesian3.add(
          bBasePos,
          Cesium.Cartesian3.multiplyByScalar(axis, -L * 0.5, new Cesium.Cartesian3()),
          new Cesium.Cartesian3()
        );
        const mat = Cesium.Matrix4.fromRotationTranslation(rot, center, new Cesium.Matrix4());
        Cesium.Matrix4.multiplyByScale(mat, new Cesium.Cartesian3(R, R, L), mat);
        bp.primitive.modelMatrix = mat;
        const u = bp.material.uniforms;
        u.time = t;
        u.altitude = vac;
        u.intensity = 1.15;
      });
    }
  }

  buildPlume() {
    const defs = [
      { key: "core", name: "plumeCore", length: 0.95, radius: 0.52, near: [1.0, 0.97, 0.9], far: [1.0, 0.68, 0.24], alpha: 0.9, intensity: 1.7 },
      { key: "mid", name: "plumeMid", length: 1.25, radius: 1.1, near: [1.0, 0.78, 0.4], far: [0.94, 0.4, 0.06], alpha: 0.55, intensity: 1.0 },
      { key: "outer", name: "plumeOuter", length: 1.65, radius: 2.0, near: [0.96, 0.55, 0.18], far: [0.55, 0.2, 0.03], alpha: 0.28, intensity: 0.58 },
      { key: "envelope", name: "plumeEnvelope", length: 2.2, radius: 3.2, near: [0.8, 0.4, 0.12], far: [0.36, 0.13, 0.02], alpha: 0.1, intensity: 0.3 },
    ];
    this.plume = {
      layers: defs.map((def) => {
        const material = this.makePlumeMaterial(def);
        return { primitive: this.makePlumePrimitive(material), material, def };
      }),
    };
    const shared = this.makePlumeMaterial({
      name: "plumeBooster",
      near: [1.0, 0.9, 0.62],
      far: [1.0, 0.6, 0.22],
      alpha: 0.5,
      intensity: 1.05,
    });
    this.boosterPlumes = [];
    for (let i = 0; i < 4; i++) {
      this.boosterPlumes.push({ primitive: this.makePlumePrimitive(shared), material: shared });
    }

    const bellMaterial = this.makeBellMaterial();
    this.bell = {
      primitive: this.makePlumePrimitive(bellMaterial, this.createBellGeometry()),
      material: bellMaterial,
    };
  }

  makePlumeMaterial(def) {
    const material = new Cesium.Material({
      fabric: {
        type: def.name,
        uniforms: {
          colorNear: new Cesium.Color(def.near[0], def.near[1], def.near[2], def.alpha),
          colorFar: new Cesium.Color(def.far[0], def.far[1], def.far[2], def.alpha),
          vacColor: new Cesium.Color(0.97, 0.87, 0.62, 1),
          vacAlpha: 0.55,
          time: 0,
          altitude: 0,
          intensity: def.intensity,
          seed: Math.random() * 9,
        },
        source: `
          uniform vec4 colorNear;
          uniform vec4 colorFar;
          uniform vec4 vacColor;
          uniform float vacAlpha;
          uniform float time;
          uniform float altitude;
          uniform float intensity;
          uniform float seed;

          czm_material czm_getMaterial(czm_materialInput materialInput) {
            czm_material m = czm_getDefaultMaterial(materialInput);
            float v = clamp(materialInput.st.y, 0.0, 1.0);

            // bright near the nozzle, cooling downstream
            float axial = pow(v, 1.5);

            // soften the silhouette so the cone reads as hot gas, not a solid rod
            vec3 n = normalize(materialInput.normalEC);
            vec3 eye = normalize(materialInput.positionToEyeEC);
            float edge = 0.42 + 0.58 * pow(abs(dot(n, eye)), 1.5);

            // Mach diamonds just below the nozzle, washed out in near-vacuum
            float band = smoothstep(0.55, 1.0, v);
            float diamonds = band * (0.55 + 0.45 * cos(v * 78.0 - time * 3.4 + seed));
            diamonds *= (1.0 - altitude) * 0.85;

            // turbulent flicker + azimuthal swirl + fine grain
            float flick = 0.82 + 0.18 * sin(time * 57.0 + seed * 3.0) * sin(v * 25.0 - time * 31.0);
            float swirl = 0.84 + 0.16 * sin(materialInput.st.x * 31.4 + time * 6.0 + v * 9.0 + seed);
            vec3 gp = fract(vec3(floor(materialInput.st.x * 22.0), floor(v * 44.0 - time * 3.0), 0.37) * 0.1031);
            gp += dot(gp, gp.yzx + 33.33);
            float grain = 0.88 + 0.24 * fract((gp.x + gp.y) * gp.z);

            float heat = axial * (0.8 + diamonds) * flick * swirl * edge * grain * intensity;
            vec3 col = mix(colorFar.rgb, colorNear.rgb, pow(v, 0.8));
            // white-hot core right at the nozzle, strongest in thick air
            col = mix(col, vec3(1.0, 0.97, 0.9), pow(v, 6.0) * (1.0 - altitude * 0.85) * 0.8);
            // vacuum expansion pulls the plume toward the propellant's colour
            float vacAmt = smoothstep(0.04, 0.9, altitude);
            col = mix(col, vacColor.rgb, vacAmt * 0.9);

            m.diffuse = col * 0.2;
            m.emission = col * heat * (1.12 + 0.8 * (1.0 - altitude));
            // keep the cone optically dense along its length so it reads as flame
            float body = pow(v, 0.8);
            m.alpha = clamp(body * (0.5 + 0.9 * heat) * colorNear.a * mix(1.0, vacAlpha, vacAmt), 0.0, 0.94);
            return m;
          }
        `,
      },
      translucent: true,
    });
    return material;
  }

  /* High-altitude jellyfish bell: a translucent, rim-lit shell around the
   * vacuum-expanded exhaust. Fades in above ~20 km. */
  makeBellMaterial() {
    return new Cesium.Material({
      fabric: {
        type: "plumeBell",
        uniforms: {
          bellColor: new Cesium.Color(0.92, 0.94, 1.0, 0.5),
          time: 0,
          altitude: 0,
          intensity: 1.0,
          seed: Math.random() * 9,
        },
        source: `
          uniform vec4 bellColor;
          uniform float time;
          uniform float altitude;
          uniform float intensity;
          uniform float seed;

          czm_material czm_getMaterial(czm_materialInput materialInput) {
            czm_material m = czm_getDefaultMaterial(materialInput);
            float v = clamp(materialInput.st.y, 0.0, 1.0);
            float u = materialInput.st.x;
            vec3 n = normalize(materialInput.normalEC);
            vec3 eye = normalize(materialInput.positionToEyeEC);
            // grazing angles pick up a thin luminous rim, like a real plume shell
            float rim = pow(1.0 - abs(dot(n, eye)), 1.45);

            float shell = smoothstep(0.02, 0.14, v) * (1.0 - smoothstep(0.8, 1.0, v));
            float rings = 0.64 + 0.36 * sin(v * 42.0 - time * 2.4 + seed * 2.0);
            float streak = 0.74 + 0.26 * sin(u * 68.0 + v * 16.0 + time * 1.5 + seed);
            float flick = 0.88 + 0.12 * sin(time * 8.0 + v * 11.0 + seed);
            float fade = smoothstep(0.02, 0.32, altitude);

            float a = intensity * shell * (0.16 + 0.95 * rim) * rings * streak * flick * bellColor.a * fade;
            m.diffuse = bellColor.rgb * 0.1;
            m.emission = bellColor.rgb * (0.22 + 0.9 * rim) * intensity * fade;
            m.alpha = clamp(a, 0.0, 0.46);
            return m;
          }
        `,
      },
      translucent: true,
    });
  }

  createPlumeGeometry() {
    // Bulged exhaust profile: wide near the tail, necking down at the nozzle.
    const profile = [
      [0.0, 0.9], [0.1, 1.0], [0.22, 0.94], [0.35, 0.82], [0.5, 0.72],
      [0.65, 0.62], [0.8, 0.54], [0.9, 0.48], [1.0, 0.42],
    ];
    const radiusAt = (t) => {
      for (let i = 1; i < profile.length; i++) {
        if (t <= profile[i][0]) {
          const [t0, r0] = profile[i - 1];
          const [t1, r1] = profile[i];
          return r0 + ((r1 - r0) * (t - t0)) / (t1 - t0);
        }
      }
      return profile[profile.length - 1][1];
    };

    const rings = 20;
    const seg = 28;
    const positions = [];
    const normals = [];
    const sts = [];
    const indices = [];
    for (let r = 0; r <= rings; r++) {
      const t = r / rings;
      const rad = radiusAt(t);
      const z = t - 0.5;
      for (let i = 0; i <= seg; i++) {
        const a = (i / seg) * Math.PI * 2;
        const cs = Math.cos(a), sn = Math.sin(a);
        positions.push(cs * rad, sn * rad, z);
        normals.push(cs, sn, 0.25);
        sts.push(i / seg, t);
      }
    }
    for (let r = 0; r < rings; r++) {
      for (let i = 0; i < seg; i++) {
        const a = r * (seg + 1) + i;
        const b = a + 1;
        const c = a + seg + 1;
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    }
    const vertexFormat = Cesium.MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat;
    return new Cesium.Geometry({
      attributes: {
        position: new Cesium.GeometryAttribute({
          componentDatatype: Cesium.ComponentDatatype.DOUBLE,
          componentsPerAttribute: 3,
          values: new Float64Array(positions),
        }),
        normal: new Cesium.GeometryAttribute({
          componentDatatype: Cesium.ComponentDatatype.FLOAT,
          componentsPerAttribute: 3,
          values: new Float32Array(normals),
        }),
        st: new Cesium.GeometryAttribute({
          componentDatatype: Cesium.ComponentDatatype.FLOAT,
          componentsPerAttribute: 2,
          values: new Float32Array(sts),
        }),
      },
      indices: new Uint16Array(indices),
      primitiveType: Cesium.PrimitiveType.TRIANGLES,
      boundingSphere: Cesium.BoundingSphere.fromVertices(positions),
      vertexFormat,
    });
  }

  createBellGeometry() {
    // mushroom / jellyfish silhouette: flares fast, then trails into a skirt
    const profile = [
      [0.0, 0.05], [0.03, 0.14], [0.07, 0.3], [0.12, 0.5], [0.19, 0.68],
      [0.27, 0.82], [0.36, 0.92], [0.45, 0.99], [0.53, 1.0], [0.61, 0.95],
      [0.69, 0.84], [0.77, 0.68], [0.85, 0.5], [0.93, 0.3], [1.0, 0.1],
    ];
    const radiusAt = (t) => {
      for (let i = 1; i < profile.length; i++) {
        if (t <= profile[i][0]) {
          const [t0, r0] = profile[i - 1];
          const [t1, r1] = profile[i];
          return r0 + ((r1 - r0) * (t - t0)) / (t1 - t0);
        }
      }
      return profile[profile.length - 1][1];
    };

    const rings = 26;
    const seg = 36;
    const positions = [];
    const normals = [];
    const sts = [];
    const indices = [];
    for (let r = 0; r <= rings; r++) {
      const t = r / rings;
      const rad = radiusAt(t);
      const eps = 1e-3;
      const dr = (radiusAt(Math.min(1, t + eps)) - radiusAt(Math.max(0, t - eps))) / (2 * eps);
      const z = t - 0.5;
      for (let i = 0; i <= seg; i++) {
        const a = (i / seg) * Math.PI * 2;
        const cs = Math.cos(a);
        const sn = Math.sin(a);
        const nl = Math.hypot(1, dr) || 1;
        positions.push(cs * rad, sn * rad, z);
        normals.push(cs / nl, sn / nl, -dr / nl);
        sts.push(i / seg, t);
      }
    }
    for (let r = 0; r < rings; r++) {
      for (let i = 0; i < seg; i++) {
        const a = r * (seg + 1) + i;
        const b = a + 1;
        const c = a + seg + 1;
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    }
    return new Cesium.Geometry({
      attributes: {
        position: new Cesium.GeometryAttribute({
          componentDatatype: Cesium.ComponentDatatype.DOUBLE,
          componentsPerAttribute: 3,
          values: new Float64Array(positions),
        }),
        normal: new Cesium.GeometryAttribute({
          componentDatatype: Cesium.ComponentDatatype.FLOAT,
          componentsPerAttribute: 3,
          values: new Float32Array(normals),
        }),
        st: new Cesium.GeometryAttribute({
          componentDatatype: Cesium.ComponentDatatype.FLOAT,
          componentsPerAttribute: 2,
          values: new Float32Array(sts),
        }),
      },
      indices: new Uint16Array(indices),
      primitiveType: Cesium.PrimitiveType.TRIANGLES,
      boundingSphere: Cesium.BoundingSphere.fromVertices(positions),
      vertexFormat: Cesium.MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat,
    });
  }

  makePlumePrimitive(material, geometry) {
    const geo = geometry || this.createPlumeGeometry();
    const appearance = new Cesium.MaterialAppearance({
      material,
      translucent: true,
      closed: false,
      faceForward: true,
      renderState: {
        blending: Cesium.BlendingState.ADDITIVE_BLEND,
        depthMask: false,
      },
    });
    const primitive = new Cesium.Primitive({
      geometryInstances: new Cesium.GeometryInstance({ geometry: geo }),
      appearance,
      asynchronous: false,
      allowPicking: false,
      compressVertices: false,
    });
    this.scene.primitives.add(primitive);
    primitive.show = false;
    return primitive;
  }

  spawnPuff(position, opts) {
    const slot = this.puffSlots[this.puffPtr++ % this.puffSlots.length];
    slot.active = true;
    slot.birth = this.t;
    slot.life = opts.life;
    slot.size0 = opts.size0;
    slot.grow = opts.grow;
    slot.alpha = opts.alpha;
    slot.steam = opts.steam;
    slot.tint = opts.tint || DEFAULT_TINT;
    slot.high = opts.high || 0;
    slot.flame = opts.flame || FLAME_FALLBACK;
    slot.sun = sunFactor(position, opts.sunDir);
    slot.b.position = position;
    slot.b.show = true;
    slot.b.scale = 0;
    slot.b.rotation = Math.random() * Math.PI * 2;
  }
}
