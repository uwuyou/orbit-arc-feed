/* Loads the per-family procedural GLB assets and animates the launch vehicle through staging. */
import { MISSION } from "./config.js";
import { familyOf, DEFAULT_FAMILY } from "./vehicle-families.js";

const MODEL_BASE = "./assets/models/";
const PAD_BASE = 9; // rocket base height above the pad deck (m)

function basisMatrix(side, other, axis) {
  const m = new Cesium.Matrix3();
  Cesium.Matrix3.setColumn(m, 0, side, m);
  Cesium.Matrix3.setColumn(m, 1, other, m);
  Cesium.Matrix3.setColumn(m, 2, axis, m);
  return m;
}

/* ------------------------------------------------------------ hull decals */
const DECAL_STYLES = {
  cz5: { flag: "cn", agency: "中国航天 CASC", vehicle: "CZ-5" },
  cz7: { flag: "cn", agency: "中国航天 CASC", vehicle: "CZ-7" },
  cz7a: { flag: "cn", agency: "中国航天 CASC", vehicle: "CZ-7A" },
  cz8: { flag: "cn", agency: "中国航天 CASC", vehicle: "CZ-8" },
  cz6a: { flag: "cn", agency: "中国航天 CASC", vehicle: "CZ-6A" },
  cz6: { flag: "cn", agency: "中国航天 CASC", vehicle: "CZ-6" },
  cz12: { flag: "cn", agency: "中国航天 CASC", vehicle: "CZ-12" },
  cz2: { flag: "cn", agency: "中国航天 CASC", vehicle: "CZ-2" },
  cz3b: { flag: "cn", agency: "中国航天 CASC", vehicle: "CZ-3B" },
  cz3c: { flag: "cn", agency: "中国航天 CASC", vehicle: "CZ-3C" },
  cz11: { flag: "cn", agency: "中国航天 CASC", vehicle: "CZ-11" },
  falcon9: { flag: "us", agency: "SPACEX", vehicle: "FALCON 9" },
  falconheavy: { flag: "us", agency: "SPACEX", vehicle: "FALCON HEAVY" },
  electron: { flag: "nz", agency: "ROCKET LAB", vehicle: "ELECTRON" },
  ariane6: { flag: "eu", agency: "ARIANESPACE", vehicle: "ARIANE 6" },
  atlas5: { flag: "us", agency: "ULA", vehicle: "ATLAS V" },
  vulcan: { flag: "us", agency: "ULA", vehicle: "VULCAN" },
  soyuz: { flag: "ru", agency: "ROSCOSMOS", vehicle: "SOYUZ" },
  h3: { flag: "jp", agency: "JAXA", vehicle: "H3" },
  generic: { flag: null, agency: "LAUNCH", vehicle: "VEHICLE" },
};

function star(ctx, cx, cy, r, points = 5) {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const rad = i % 2 === 0 ? r : r * 0.4;
    const a = -Math.PI / 2 + (i * Math.PI) / points;
    const x = cx + Math.cos(a) * rad;
    const y = cy + Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
}

function drawFlag(ctx, x, y, w, h, country) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  if (country === "cn") {
    ctx.fillStyle = "#de2910";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "#ffde00";
    star(ctx, x + w * 0.18, y + h * 0.3, h * 0.13);
    for (const [u, v] of [[0.36, 0.16], [0.44, 0.29], [0.44, 0.44], [0.36, 0.57]]) {
      star(ctx, x + w * u, y + h * v, h * 0.045);
    }
  } else if (country === "us") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "#b22234";
    for (let i = 0; i < 7; i++) ctx.fillRect(x, y + (i * 2 * h) / 13, w, h / 13);
    ctx.fillStyle = "#3c3b6e";
    ctx.fillRect(x, y, w * 0.42, (h * 7) / 13);
    ctx.fillStyle = "#ffffff";
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 5; c++) {
        ctx.beginPath();
        ctx.arc(x + (w * 0.42 * (c + 0.8)) / 5.6, y + (h * 7 * (r + 0.75)) / (13 * 4.4), h * 0.021, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (country === "ru") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x, y, w, h / 3);
    ctx.fillStyle = "#0039a6";
    ctx.fillRect(x, y + h / 3, w, h / 3);
    ctx.fillStyle = "#d52b1e";
    ctx.fillRect(x, y + (2 * h) / 3, w, h / 3);
  } else if (country === "eu") {
    ctx.fillStyle = "#003399";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "#ffcc00";
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      star(ctx, x + w / 2 + Math.cos(a) * w * 0.3, y + h / 2 + Math.sin(a) * h * 0.34, h * 0.045);
    }
  } else if (country === "jp") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "#bc002d";
    ctx.beginPath();
    ctx.arc(x + w / 2, y + h / 2, h * 0.3, 0, Math.PI * 2);
    ctx.fill();
  } else if (country === "nz") {
    ctx.fillStyle = "#00247d";
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = h * 0.12;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + w * 0.42, y + h * 0.5);
    ctx.moveTo(x + w * 0.42, y);
    ctx.lineTo(x, y + h * 0.5);
    ctx.moveTo(x + w * 0.21, y);
    ctx.lineTo(x + w * 0.21, y + h * 0.5);
    ctx.moveTo(x, y + h * 0.25);
    ctx.lineTo(x + w * 0.42, y + h * 0.25);
    ctx.stroke();
    ctx.strokeStyle = "#cc142b";
    ctx.lineWidth = h * 0.05;
    ctx.stroke();
    ctx.fillStyle = "#cc142b";
    for (const [u, v] of [[0.78, 0.2], [0.88, 0.38], [0.72, 0.5], [0.84, 0.66], [0.66, 0.78]]) {
      star(ctx, x + w * u, y + h * v, h * 0.07, 4);
    }
  } else {
    ctx.fillStyle = "#20262b";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "#e8eef2";
    star(ctx, x + w / 2, y + h / 2, h * 0.24);
  }
  ctx.restore();
  ctx.strokeStyle = "rgba(10,16,20,0.28)";
  ctx.lineWidth = 2;
  ctx.strokeRect(x, y, w, h);
}

function fitText(ctx, text, maxWidth, weight, size, color) {
  let s = size;
  do {
    ctx.font = `${weight} ${s}px "Arial Narrow", Arial, "Helvetica Neue", sans-serif`;
    if (ctx.measureText(text).width <= maxWidth) break;
    s -= 2;
  } while (s > 16);
  ctx.fillStyle = color;
  ctx.textBaseline = "middle";
  ctx.fillText(text, 0, 0);
}

function createDecalTexture(family) {
  const style = DECAL_STYLES[family.id] || DECAL_STYLES.generic;
  const canvas = document.createElement("canvas");
  canvas.width = 768;
  canvas.height = 384;
  const ctx = canvas.getContext("2d");
  drawFlag(ctx, 24, 112, 250, 160, style.flag);
  const darkBody = family.paint?.body !== "carbon" && family.paint?.body !== "black";
  const ink = darkBody ? "#16202a" : "#f2f6f8";
  ctx.save();
  ctx.translate(320, 150);
  fitText(ctx, style.agency, 410, 800, 92, ink);
  ctx.restore();
  ctx.save();
  ctx.translate(320, 246);
  fitText(ctx, style.vehicle, 410, 700, 78, ink);
  ctx.restore();
  return canvas.toDataURL("image/png");
}

function decalGeometry(radius, z0, z1, thetaCenter, angle, seg = 28) {
  const positions = [];
  const normals = [];
  const st = [];
  const indices = [];
  const a0 = thetaCenter - angle / 2;
  for (let i = 0; i <= seg; i++) {
    const t = a0 + (angle * i) / seg;
    const c = Math.cos(t);
    const s = Math.sin(t);
    positions.push(radius * c, radius * s, z0, radius * c, radius * s, z1);
    normals.push(c, s, 0, c, s, 0);
    // image top maps to v=0 (Cesium textures are not flipped by default)
    st.push(i / seg, 1, i / seg, 0);
  }
  for (let i = 0; i < seg; i++) {
    const a = i * 2;
    indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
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
        values: new Float32Array(st),
      }),
    },
    indices: new Uint16Array(indices),
    primitiveType: Cesium.PrimitiveType.TRIANGLES,
    boundingSphere: Cesium.BoundingSphere.fromVertices(positions),
  });
}

function buildVehicleDecals(family) {
  const r = family.coreRadius + 0.03;
  const h = Math.max(1.0, Math.min(2.6, family.stage1Top * 0.055));
  const z0 = family.boosterCount
    ? Math.min(family.stage1Top - h - 1.2, Math.max(family.stage1Top * 0.8, family.boosterBase + family.boosterHeight + 1.2))
    : family.stage1Top * 0.42;
  const width = h * 2;
  const angle = Math.min(2.35, width / r);
  const image = createDecalTexture(family);
  return [0, Math.PI].map((center) => ({
    geometry: decalGeometry(r, z0, z0 + h, center, angle),
    image,
  }));
}


export class Vehicle {
  constructor(viewer, mission, layer) {
    this.viewer = viewer;
    this.scene = viewer.scene;
    this.mission = mission;
    this.layer = layer;
    this.family = mission.family || DEFAULT_FAMILY;
    this.rocket = familyOf(this.family);
    this.armY = [PAD_BASE + this.rocket.height * 0.42, PAD_BASE + this.rocket.height * 0.62];
    this.armAngle = 0;
    this.models = {};
    this.sep = null;
    this.loaded = false;
    this._tmp = {
      rot: new Cesium.Matrix3(),
      m4: new Cesium.Matrix4(),
      pos: new Cesium.Cartesian3(),
      vel: new Cesium.Cartesian3(),
      q: new Cesium.Quaternion(),
      rx: new Cesium.Matrix3(),
      rz: new Cesium.Matrix3(),
      basis: null,
    };
  }

  async load(onProgress) {
    const dir = `${MODEL_BASE}families/${this.rocket.id}/`;
    const opts = (url, matrix) => ({
      url,
      modelMatrix: matrix,
      shadows: Cesium.ShadowMode.ENABLED,
      allowPicking: false,
    });

    const padFrame = this.mission.pad.frame;

    onProgress?.(0.08, "models");
    const site = await Cesium.Model.fromGltfAsync(opts(`${MODEL_BASE}site.glb`, padFrame));
    this.scene.primitives.add(site);
    this.models.site = site;

    const core = await Cesium.Model.fromGltfAsync(opts(`${dir}core.glb`, padFrame));
    this.scene.primitives.add(core);
    this.models.core = core;

    // national flag / agency markings wrapped on the core stage
    this.models.decals = [];
    try {
      for (const def of buildVehicleDecals(this.rocket)) {
        const decal = new Cesium.Primitive({
          geometryInstances: new Cesium.GeometryInstance({ geometry: def.geometry }),
          appearance: new Cesium.MaterialAppearance({
            material: new Cesium.Material({
              fabric: { type: "Image", uniforms: { image: def.image } },
              translucent: true,
            }),
            translucent: true,
            closed: false,
            faceForward: true,
          }),
          asynchronous: false,
        });
        this.scene.primitives.add(decal);
        this.models.decals.push(decal);
      }
    } catch (err) {
      console.warn("vehicle decals unavailable", err);
    }
    onProgress?.(0.28, "models");

    const stage2 = await Cesium.Model.fromGltfAsync(opts(`${dir}stage2.glb`, padFrame));
    this.scene.primitives.add(stage2);
    this.models.stage2 = stage2;

    const payload = await Cesium.Model.fromGltfAsync(opts(`${dir}payload.glb`, padFrame));
    this.scene.primitives.add(payload);
    this.models.payload = payload;
    onProgress?.(0.42, "models");

    const fairingA = await Cesium.Model.fromGltfAsync(opts(`${dir}fairing_a.glb`, padFrame));
    const fairingB = await Cesium.Model.fromGltfAsync(opts(`${dir}fairing_b.glb`, padFrame));
    this.scene.primitives.add(fairingA);
    this.scene.primitives.add(fairingB);
    this.models.fairing = [fairingA, fairingB];
    onProgress?.(0.55, "models");

    this.models.boosters = [];
    if (this.rocket.boosterCount > 0) {
      for (let i = 0; i < this.rocket.boosterCount; i++) {
        const b = await Cesium.Model.fromGltfAsync(opts(`${dir}booster.glb`, padFrame));
        b._angle = Cesium.Math.toRadians(this.rocket.boosterAngles[i] ?? (i * 360) / this.rocket.boosterCount);
        this.scene.primitives.add(b);
        this.models.boosters.push(b);
      }
    }

    this.models.arms = [];
    for (let i = 0; i < 2; i++) {
      const arm = await Cesium.Model.fromGltfAsync(opts(`${MODEL_BASE}arm.glb`, padFrame));
      arm._y = this.armY[i];
      this.scene.primitives.add(arm);
      this.models.arms.push(arm);
    }
    onProgress?.(0.72, "models");

    this.loaded = true;
    this.update(MISSION.t0);
  }

  update(t) {
    if (!this.loaded) return;
    const m = this.mission;
    const s = m.sampleAt(t);
    const b = m.basisAt(t, this._tmp.basis || (this._tmp.basis = {}));
    const side = b.side, other = b.other, axis = b.axis;
    const pos = s.pos;
    const rocket = this.rocket;

    // base vehicle frame
    const rot = basisMatrix(side, other, axis);
    const vehicleMatrix = Cesium.Matrix4.fromRotationTranslation(rot, pos, this._tmp.m4);
    const padFrame = m.pad.frame;

    const stage1Attached = t < MISSION.stageSep;
    const fairingAttached = t < MISSION.fairingSep;
    const boostersAttached = t < MISSION.boosterSep;

    // ---- core / stage 1
    if (stage1Attached) {
      this.models.core.modelMatrix = Cesium.Matrix4.clone(vehicleMatrix, this.models.core.modelMatrix);
      this.models.core.show = true;
    } else {
      this._placeSeparated(
        this.models.core,
        this._stage1Sep(),
        t,
        0,
        0.55,
        0.9,
        46
      );
    }

    // decals ride on the core hull, including after separation
    if (this.models.decals) {
      const showDecals = this.models.core.show;
      for (const d of this.models.decals) {
        d.show = showDecals;
        if (showDecals) Cesium.Matrix4.clone(this.models.core.modelMatrix, d.modelMatrix);
      }
    }

    // ---- stage 2 stack
    const m2 = Cesium.Matrix4.multiply(
      vehicleMatrix,
      Cesium.Matrix4.fromTranslation(
        new Cesium.Cartesian3(0, 0, rocket.stage2Base),
        new Cesium.Matrix4()
      ),
      new Cesium.Matrix4()
    );
    this.models.stage2.modelMatrix = m2;
    this.models.stage2.show = true;

    // ---- payload
    const payloadMatrix = Cesium.Matrix4.multiply(
      vehicleMatrix,
      Cesium.Matrix4.fromTranslation(new Cesium.Cartesian3(0, 0, rocket.fairingBase + 0.4), new Cesium.Matrix4()),
      new Cesium.Matrix4()
    );
    this.models.payload.modelMatrix = payloadMatrix;
    this.models.payload.show = t >= MISSION.fairingSep - 0.1;

    // ---- fairing halves
    if (fairingAttached) {
      const base = Cesium.Matrix4.multiply(
        vehicleMatrix,
        Cesium.Matrix4.fromTranslation(new Cesium.Cartesian3(0, 0, rocket.fairingBase), new Cesium.Matrix4()),
        new Cesium.Matrix4()
      );
      this.models.fairing[0].modelMatrix = Cesium.Matrix4.clone(base, this.models.fairing[0].modelMatrix);
      this.models.fairing[1].modelMatrix = Cesium.Matrix4.clone(base, this.models.fairing[1].modelMatrix);
      this.models.fairing[0].show = true;
      this.models.fairing[1].show = true;
    } else {
      this._placeFairingHalf(this.models.fairing[0], t, -1);
      this._placeFairingHalf(this.models.fairing[1], t, 1);
    }

    // ---- boosters
    this.models.boosters.forEach((b, i) => {
      const a = b._angle;
      if (boostersAttached) {
        const local = new Cesium.Cartesian3(
          Math.cos(a) * rocket.boosterRadius,
          Math.sin(a) * rocket.boosterRadius,
          rocket.boosterBase
        );
        b.modelMatrix = Cesium.Matrix4.multiply(
          vehicleMatrix,
          Cesium.Matrix4.fromTranslation(local, new Cesium.Matrix4()),
          new Cesium.Matrix4()
        );
        b.show = true;
      } else {
        this._placeSeparated(b, this._boosterSep(i), t, 0, 1.25, 1.9, 34);
      }
    });

    // ---- service arms
    const targetAngle = t >= MISSION.ignition ? Cesium.Math.toRadians(-82) : 0;
    this.armAngle += (targetAngle - this.armAngle) * 0.12;
    this.models.arms.forEach((arm) => {
      const rotZ = Cesium.Matrix3.fromRotationZ(this.armAngle, new Cesium.Matrix3());
      const local = Cesium.Matrix4.fromRotationTranslation(
        rotZ,
        new Cesium.Cartesian3(9.7, 0, arm._y),
        new Cesium.Matrix4()
      );
      arm.modelMatrix = Cesium.Matrix4.multiply(padFrame, local, new Cesium.Matrix4());
      arm.show = true;
    });

    this._lastBasis = b;
    this._lastSample = s;
  }

  _stage1Sep() {
    if (!this.sep) this._buildSepData();
    return this.sep.stage1;
  }
  _boosterSep(i) {
    if (!this.sep) this._buildSepData();
    return this.sep.boosters[i];
  }
  _fairingSep() {
    if (!this.sep) this._buildSepData();
    return this.sep.fairing;
  }

  _buildSepData() {
    const m = this.mission;
    const rocket = this.rocket;
    const data = { boosters: [], fairing: null, stage1: null };

    const b1 = m.basisAt(MISSION.boosterSep);
    const p1 = m.sampleAt(MISSION.boosterSep).pos;
    const v1 = Cesium.Cartesian3.clone(m.velocityAt(MISSION.boosterSep), new Cesium.Cartesian3());
    data.boosters = this.models.boosters.map((model) => {
      const a = model._angle;
      const radial = Cesium.Cartesian3.normalize(
        Cesium.Cartesian3.add(
          Cesium.Cartesian3.multiplyByScalar(b1.side, Math.cos(a), new Cesium.Cartesian3()),
          Cesium.Cartesian3.multiplyByScalar(b1.other, Math.sin(a), new Cesium.Cartesian3()),
          new Cesium.Cartesian3()
        ),
        new Cesium.Cartesian3()
      );
      const pos = Cesium.Cartesian3.add(
        Cesium.Cartesian3.add(
          p1,
          Cesium.Cartesian3.multiplyByScalar(radial, rocket.boosterRadius, new Cesium.Cartesian3()),
          new Cesium.Cartesian3()
        ),
        Cesium.Cartesian3.multiplyByScalar(b1.axis, rocket.boosterBase, new Cesium.Cartesian3()),
        new Cesium.Cartesian3()
      );
      const vel = Cesium.Cartesian3.add(
        Cesium.Cartesian3.add(v1, Cesium.Cartesian3.multiplyByScalar(radial, 11, new Cesium.Cartesian3()), new Cesium.Cartesian3()),
        Cesium.Cartesian3.multiplyByScalar(b1.axis, 2, new Cesium.Cartesian3()),
        new Cesium.Cartesian3()
      );
      return {
        t: MISSION.boosterSep,
        pos,
        vel,
        rot: basisMatrix(
          Cesium.Cartesian3.clone(b1.side),
          Cesium.Cartesian3.clone(b1.other),
          Cesium.Cartesian3.clone(b1.axis)
        ),
        up: Cesium.Cartesian3.clone(b1.up),
        side: Cesium.Cartesian3.clone(b1.side),
        other: Cesium.Cartesian3.clone(b1.other),
        axis: Cesium.Cartesian3.clone(b1.axis),
      };
    });

    const b2 = m.basisAt(MISSION.stageSep);
    data.stage1 = {
      t: MISSION.stageSep,
      pos: Cesium.Cartesian3.clone(m.sampleAt(MISSION.stageSep).pos),
      vel: Cesium.Cartesian3.add(
        m.velocityAt(MISSION.stageSep),
        Cesium.Cartesian3.multiplyByScalar(b2.axis, -3, new Cesium.Cartesian3()),
        new Cesium.Cartesian3()
      ),
      rot: basisMatrix(
        Cesium.Cartesian3.clone(b2.side),
        Cesium.Cartesian3.clone(b2.other),
        Cesium.Cartesian3.clone(b2.axis)
      ),
      up: Cesium.Cartesian3.clone(b2.up),
      side: Cesium.Cartesian3.clone(b2.side),
      other: Cesium.Cartesian3.clone(b2.other),
      axis: Cesium.Cartesian3.clone(b2.axis),
    };

    const b3 = m.basisAt(MISSION.fairingSep);
    const p3 = m.sampleAt(MISSION.fairingSep).pos;
    const v3 = m.velocityAt(MISSION.fairingSep);
    data.fairing = {
      t: MISSION.fairingSep,
      pos: Cesium.Cartesian3.add(
        p3,
        Cesium.Cartesian3.multiplyByScalar(b3.axis, rocket.fairingBase, new Cesium.Cartesian3()),
        new Cesium.Cartesian3()
      ),
      vel: Cesium.Cartesian3.clone(v3),
      rot: basisMatrix(
        Cesium.Cartesian3.clone(b3.side),
        Cesium.Cartesian3.clone(b3.other),
        Cesium.Cartesian3.clone(b3.axis)
      ),
      up: Cesium.Cartesian3.clone(b3.up),
      side: Cesium.Cartesian3.clone(b3.side),
      other: Cesium.Cartesian3.clone(b3.other),
      axis: Cesium.Cartesian3.clone(b3.axis),
    };

    this.sep = data;
  }

  _placeSeparated(model, sep, t, extraZ, tumbleX, tumbleZ, life) {
    const tau = t - sep.t;
    if (tau < 0) { model.show = false; return; }
    if (tau > life) { model.show = false; return; }
    model.show = true;

    const g = Cesium.Cartesian3.multiplyByScalar(sep.up, -9.6, new Cesium.Cartesian3());
    const pos = Cesium.Cartesian3.add(
      sep.pos,
      Cesium.Cartesian3.multiplyByScalar(sep.vel, tau, new Cesium.Cartesian3()),
      new Cesium.Cartesian3()
    );
    Cesium.Cartesian3.add(
      pos,
      Cesium.Cartesian3.multiplyByScalar(g, 0.5 * tau * tau, new Cesium.Cartesian3()),
      pos
    );
    Cesium.Cartesian3.add(
      pos,
      Cesium.Cartesian3.multiplyByScalar(sep.axis, extraZ, new Cesium.Cartesian3()),
      pos
    );

    const rx = Cesium.Matrix3.fromRotationX(tumbleX * tau, new Cesium.Matrix3());
    const rz = Cesium.Matrix3.fromRotationZ(tumbleZ * tau, new Cesium.Matrix3());
    const rr = Cesium.Matrix3.multiply(sep.rot, Cesium.Matrix3.multiply(rx, rz, new Cesium.Matrix3()), new Cesium.Matrix3());
    model.modelMatrix = Cesium.Matrix4.fromRotationTranslation(rr, pos, new Cesium.Matrix4());
  }

  _placeFairingHalf(model, t, sign) {
    const sep = this._fairingSep();
    const tau = t - sep.t;
    if (tau < 0) { model.show = false; return; }
    if (tau > 34) { model.show = false; return; }
    model.show = true;

    const side = new Cesium.Cartesian3(0, 0, 0);
    Cesium.Cartesian3.multiplyByScalar(sep.other, sign * 3.2, side);
    const grow = Cesium.Cartesian3.multiplyByScalar(sep.other, sign * 14 * tau, new Cesium.Cartesian3());
    const g = Cesium.Cartesian3.multiplyByScalar(sep.up, -9.4, new Cesium.Cartesian3());
    const pos = Cesium.Cartesian3.add(
      Cesium.Cartesian3.add(sep.pos, side, new Cesium.Cartesian3()),
      Cesium.Cartesian3.multiplyByScalar(sep.vel, tau, new Cesium.Cartesian3()),
      new Cesium.Cartesian3()
    );
    Cesium.Cartesian3.add(pos, grow, pos);
    Cesium.Cartesian3.add(
      pos,
      Cesium.Cartesian3.multiplyByScalar(g, 0.5 * tau * tau, new Cesium.Cartesian3()),
      pos
    );

    const axis = sep.axis;
    const q = Cesium.Quaternion.fromAxisAngle(axis, sign * 0.9 * tau, new Cesium.Quaternion());
    const rr = Cesium.Matrix3.fromQuaternion(q, new Cesium.Matrix3());
    const rot = Cesium.Matrix3.multiply(rr, sep.rot, new Cesium.Matrix3());
    model.modelMatrix = Cesium.Matrix4.fromRotationTranslation(rot, pos, new Cesium.Matrix4());
  }

  get basis() { return this._lastBasis; }
  get sample() { return this._lastSample; }
}
