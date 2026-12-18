/**
 * Procedural GLB builder for the launch complex and per-family launch vehicles.
 * Run: node tools/build-models.mjs
 * Output: assets/models/site.glb, arm.glb + assets/models/families/<family>/*.glb
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FAMILIES } from "../src/vehicle-families.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "assets", "models");
fs.mkdirSync(OUT, { recursive: true });

/* ------------------------------------------------------------------ math */
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/* -------------------------------------------------------------- materials */
const MATERIALS = {
  concrete: { color: [0.52, 0.51, 0.48, 1], metallic: 0.02, roughness: 0.94 },
  concreteDark: { color: [0.3, 0.3, 0.29, 1], metallic: 0.02, roughness: 0.97 },
  asphalt: { color: [0.16, 0.16, 0.17, 1], metallic: 0, roughness: 0.95 },
  steel: { color: [0.23, 0.25, 0.25, 1], metallic: 0.55, roughness: 0.55 },
  steelLight: { color: [0.58, 0.6, 0.6, 1], metallic: 0.55, roughness: 0.48 },
  steelBlue: { color: [0.2, 0.24, 0.26, 1], metallic: 0.5, roughness: 0.6 },
  paintWhite: { color: [0.93, 0.93, 0.9, 1], metallic: 0.04, roughness: 0.42 },
  paintRed: { color: [0.62, 0.08, 0.06, 1], metallic: 0.05, roughness: 0.5 },
  black: { color: [0.045, 0.045, 0.05, 1], metallic: 0.2, roughness: 0.6 },
  darkMetal: { color: [0.13, 0.13, 0.14, 1], metallic: 0.75, roughness: 0.4 },
  gold: { color: [0.82, 0.63, 0.24, 1], metallic: 0.9, roughness: 0.34, emissive: [0.02, 0.015, 0.004] },
  yellow: { color: [0.8, 0.58, 0.1, 1], metallic: 0.2, roughness: 0.5 },
  aviationRed: { color: [0.7, 0.05, 0.04, 1], metallic: 0, roughness: 0.4, emissive: [0.55, 0.02, 0.01] },
  water: { color: [0.32, 0.38, 0.4, 1], metallic: 0.1, roughness: 0.5 },
  paintBlue: { color: [0.1, 0.19, 0.38, 1], metallic: 0.15, roughness: 0.45 },
  paintGrey: { color: [0.71, 0.72, 0.71, 1], metallic: 0.14, roughness: 0.5 },
  paintOlive: { color: [0.5, 0.53, 0.44, 1], metallic: 0.15, roughness: 0.55 },
  carbon: { color: [0.085, 0.085, 0.095, 1], metallic: 0.35, roughness: 0.34 },
  copper: { color: [0.62, 0.39, 0.2, 1], metallic: 0.55, roughness: 0.45 },
};

/* ---------------------------------------------------------------- builder */
class Group {
  constructor() {
    this.pos = [];
    this.nor = [];
    this.idx = [];
  }
  vert(p, n) {
    const i = this.pos.length / 3;
    this.pos.push(p[0], p[1], p[2]);
    this.nor.push(n[0], n[1], n[2]);
    return i;
  }
  tri(a, b, c) {
    this.idx.push(a, b, c);
  }
  quad(a, b, c, d) {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }
}

class Model {
  constructor(name) {
    this.name = name;
    this.groups = new Map();
  }
  g(mat) {
    if (!this.groups.has(mat)) this.groups.set(mat, new Group());
    return this.groups.get(mat);
  }
  /** Axis aligned (or basis aligned) box. */
  box(cx, cy, cz, sx, sy, sz, mat, basis) {
    const g = this.g(mat);
    const ex = basis ? basis[0] : [1, 0, 0];
    const ey = basis ? basis[1] : [0, 1, 0];
    const ez = basis ? basis[2] : [0, 0, 1];
    const c = [cx, cy, cz];
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const corner = (a, b, d) =>
      add(c, add(add(mul(ex, a * hx), mul(ey, b * hy)), mul(ez, d * hz)));
    const P = [];
    for (const a of [-1, 1]) for (const b of [-1, 1]) for (const d of [-1, 1]) P.push(corner(a, b, d));
    // index: (a,b,d) -> ((a>0)<<2)|((b>0)<<1)|(d>0)
    const id = (a, b, d) => ((a > 0 ? 4 : 0) | (b > 0 ? 2 : 0) | (d > 0 ? 1 : 0));
    const face = (ids, n) => {
      const vs = ids.map((i) => g.vert(P[i], n));
      g.quad(vs[0], vs[1], vs[2], vs[3]);
    };
    face([id(1, -1, -1), id(1, 1, -1), id(1, 1, 1), id(1, -1, 1)], ex);
    face([id(-1, -1, -1), id(-1, -1, 1), id(-1, 1, 1), id(-1, 1, -1)], mul(ex, -1));
    face([id(-1, 1, -1), id(-1, 1, 1), id(1, 1, 1), id(1, 1, -1)], ey);
    face([id(-1, -1, -1), id(1, -1, -1), id(1, -1, 1), id(-1, -1, 1)], mul(ey, -1));
    face([id(-1, -1, 1), id(1, -1, 1), id(1, 1, 1), id(-1, 1, 1)], ez);
    face([id(-1, -1, -1), id(-1, 1, -1), id(1, 1, -1), id(1, -1, -1)], mul(ez, -1));
  }
  /** Beam with rectangular section between two points. */
  beam(p0, p1, w, h, mat) {
    const d = sub(p1, p0);
    const L = len(d);
    if (L < 1e-4) return;
    const ey = mul(d, 1 / L);
    const ref = Math.abs(ey[1]) > 0.92 ? [0, 0, 1] : [0, 1, 0];
    const ex = norm(cross(ref, ey));
    const ez = norm(cross(ex, ey));
    const mid = mul(add(p0, p1), 0.5);
    this.box(mid[0], mid[1], mid[2], w, L, h, mat, [ex, ey, ez]);
  }
  addQuadN(a, b, c, d, na, nb, nc, nd, mat) {
    const g = this.g(mat);
    const i0 = g.vert(a, na), i1 = g.vert(b, nb), i2 = g.vert(c, nc), i3 = g.vert(d, nd);
    g.quad(i0, i1, i2, i3);
  }
  cylinder({
    y0, y1, r0, r1, seg = 28, mat, x = 0, z = 0,
    caps = true, thetaStart = 0, thetaLength = Math.PI * 2, capMat,
  }) {
    const g = this.g(mat);
    const dy = y1 - y0;
    const dr = r1 - r0;
    const ring = [];
    for (let i = 0; i <= seg; i++) {
      const t = thetaStart + (thetaLength * i) / seg;
      const cs = Math.cos(t), sn = Math.sin(t);
      const n = norm([cs * dy, -dr, sn * dy]);
      ring.push({
        lo: g.vert([x + r0 * cs, y0, z + r0 * sn], n),
        hi: g.vert([x + r1 * cs, y1, z + r1 * sn], n),
      });
    }
    for (let i = 0; i < seg; i++) {
      const a = ring[i], b = ring[i + 1];
      g.quad(a.lo, b.lo, b.hi, a.hi);
    }
    if (caps) {
      const cm = capMat || mat;
      if (r1 > 1e-4) {
        const gc = this.g(cm);
        const center = gc.vert([x, y1, z], [0, 1, 0]);
        const ids = [];
        for (let i = 0; i <= seg; i++) {
          const t = thetaStart + (thetaLength * i) / seg;
          ids.push(gc.vert([x + r1 * Math.cos(t), y1, z + r1 * Math.sin(t)], [0, 1, 0]));
        }
        for (let i = 0; i < seg; i++) gc.tri(center, ids[i], ids[i + 1]);
      }
      if (r0 > 1e-4) {
        const gc = this.g(cm);
        const center = gc.vert([x, y0, z], [0, -1, 0]);
        const ids = [];
        for (let i = 0; i <= seg; i++) {
          const t = thetaStart + (thetaLength * i) / seg;
          ids.push(gc.vert([x + r0 * Math.cos(t), y0, z + r0 * Math.sin(t)], [0, -1, 0]));
        }
        for (let i = 0; i < seg; i++) gc.tri(center, ids[i + 1], ids[i]);
      }
    }
  }
  /** Surface of revolution around the Y axis. profile = [[r,y], ...] bottom -> top. */
  lathe(profile, mat, { seg = 32, thetaStart = 0, thetaLength = Math.PI * 2, fill = false } = {}) {
    const g = this.g(mat);
    const rings = [];
    for (let p = 0; p < profile.length; p++) {
      const [r, y] = profile[p];
      const prev = profile[Math.max(0, p - 1)];
      const next = profile[Math.min(profile.length - 1, p + 1)];
      let dr = next[0] - prev[0];
      let dy = next[1] - prev[1];
      if (p === 0) { dr = profile[1][0] - r; dy = profile[1][1] - y; }
      if (p === profile.length - 1) { dr = r - prev[0]; dy = y - prev[1]; }
      const nr = dy, ny = -dr;
      // ensure outward normal (profile goes bottom->top, radius positive)
      const sgn = nr * Math.sign(r || 1) >= 0 ? 1 : -1;
      const rn = norm([nr * sgn, ny * sgn]);
      const ring = [];
      for (let i = 0; i <= seg; i++) {
        const t = thetaStart + (thetaLength * i) / seg;
        const cs = Math.cos(t), sn = Math.sin(t);
        const n = norm([rn[0] * cs, rn[1], rn[0] * sn]);
        ring.push(g.vert([r * cs, y, r * sn], n));
      }
      rings.push(ring);
    }
    for (let p = 0; p < rings.length - 1; p++) {
      for (let i = 0; i < seg; i++) {
        g.quad(rings[p][i], rings[p][i + 1], rings[p + 1][i + 1], rings[p + 1][i]);
      }
    }
    if (fill) {
      // close the half-shell along the split plane (z = 0)
      const gm = this.g(mat);
      for (let p = 0; p < profile.length - 1; p++) {
        const [r0, y0] = profile[p];
        const [r1, y1] = profile[p + 1];
        if (r0 < 1e-4 && r1 < 1e-4) continue;
        const a = gm.vert([r0, y0, 0], [0, 0, 1]);
        const b = gm.vert([r1, y1, 0], [0, 0, 1]);
        const c = gm.vert([0, y1, 0], [0, 0, 1]);
        const d = gm.vert([0, y0, 0], [0, 0, 1]);
        gm.quad(a, b, c, d);
      }
    }
  }
  sphere({ cx = 0, cy = 0, cz = 0, r = 1, mat, seg = 28, rings = 18 }) {
    const g = this.g(mat);
    const grid = [];
    for (let j = 0; j <= rings; j++) {
      const phi = (Math.PI * j) / rings;
      const row = [];
      for (let i = 0; i <= seg; i++) {
        const th = (Math.PI * 2 * i) / seg;
        const n = [Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th)];
        row.push(g.vert([cx + n[0] * r, cy + n[1] * r, cz + n[2] * r], n));
      }
      grid.push(row);
    }
    for (let j = 0; j < rings; j++) {
      for (let i = 0; i < seg; i++) {
        g.quad(grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]);
      }
    }
  }
  tube(p0, p1, r, mat, seg = 10) {
    const d = sub(p1, p0);
    const L = len(d);
    const ey = mul(d, 1 / L);
    const ref = Math.abs(ey[1]) > 0.92 ? [0, 0, 1] : [0, 1, 0];
    const ex = norm(cross(ref, ey));
    const ez = norm(cross(ex, ey));
    const g = this.g(mat);
    const ring = [];
    for (let i = 0; i <= seg; i++) {
      const t = (Math.PI * 2 * i) / seg;
      const cs = Math.cos(t), sn = Math.sin(t);
      const n = norm(add(mul(ex, cs), mul(ez, sn)));
      ring.push({
        a: g.vert(add(p0, mul(n, r)), n),
        b: g.vert(add(p1, mul(n, r)), n),
      });
    }
    for (let i = 0; i < seg; i++) {
      g.quad(ring[i].a, ring[i + 1].a, ring[i + 1].b, ring[i].b);
    }
  }
}

/* --------------------------------------------------------------- GLB save */
function saveGLB(model, filename, dir = OUT) {
  const groups = [...model.groups.entries()].filter(([, g]) => g.idx.length);
  const binParts = [];
  const bufferViews = [];
  const accessors = [];
  const primitives = [];
  const materials = [];
  const matIndex = new Map();
  let byteLength = 0;

  const pad4 = () => {
    const p = (4 - (byteLength % 4)) % 4;
    if (p) {
      binParts.push(Buffer.alloc(p));
      byteLength += p;
    }
  };

  for (const [matName, g] of groups) {
    if (!matIndex.has(matName)) {
      matIndex.set(matName, materials.length);
      const m = MATERIALS[matName];
      if (!m) throw new Error(`Unknown material ${matName}`);
      materials.push({
        name: matName,
        doubleSided: true,
        pbrMetallicRoughness: {
          baseColorFactor: m.color,
          metallicFactor: m.metallic,
          roughnessFactor: m.roughness,
        },
        ...(m.emissive
          ? { emissiveFactor: m.emissive.map((v) => Math.min(1, v)) }
          : {}),
      });
    }

    pad4();
    const positions = new Float32Array(g.pos);
    const posOffset = byteLength;
    binParts.push(Buffer.from(positions.buffer));
    byteLength += positions.byteLength;
    bufferViews.push({ buffer: 0, byteOffset: posOffset, byteLength: positions.byteLength, target: 34962 });
    const posAccessor = accessors.length;
    let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        mn[k] = Math.min(mn[k], positions[i + k]);
        mx[k] = Math.max(mx[k], positions[i + k]);
      }
    }
    accessors.push({
      bufferView: bufferViews.length - 1, componentType: 5126, count: positions.length / 3,
      type: "VEC3", min: mn, max: mx,
    });

    pad4();
    const normals = new Float32Array(g.nor);
    const norOffset = byteLength;
    binParts.push(Buffer.from(normals.buffer));
    byteLength += normals.byteLength;
    bufferViews.push({ buffer: 0, byteOffset: norOffset, byteLength: normals.byteLength, target: 34962 });
    const norAccessor = accessors.length;
    accessors.push({ bufferView: bufferViews.length - 1, componentType: 5126, count: normals.length / 3, type: "VEC3" });

    pad4();
    const indices = new Uint32Array(g.idx);
    const idxOffset = byteLength;
    binParts.push(Buffer.from(indices.buffer));
    byteLength += indices.byteLength;
    bufferViews.push({ buffer: 0, byteOffset: idxOffset, byteLength: indices.byteLength, target: 34963 });
    const idxAccessor = accessors.length;
    accessors.push({ bufferView: bufferViews.length - 1, componentType: 5125, count: indices.length, type: "SCALAR" });

    primitives.push({
      attributes: { POSITION: posAccessor, NORMAL: norAccessor },
      indices: idxAccessor,
      material: matIndex.get(matName),
    });
  }

  const gltf = {
    asset: { version: "2.0", generator: "wenchang-procedural-builder" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: model.name }],
    meshes: [{ name: model.name, primitives }],
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength }],
  };

  const jsonBuf = Buffer.from(JSON.stringify(gltf), "utf8");
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  const binBuf = Buffer.concat(binParts);
  const binPad = (4 - (binBuf.length % 4)) % 4;
  const binChunk = Buffer.concat([binBuf, Buffer.alloc(binPad)]);

  const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // glTF
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonChunk.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4); // JSON
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binChunk.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4); // BIN

  const out = Buffer.concat([header, jsonHeader, jsonChunk, binHeader, binChunk]);
  fs.writeFileSync(path.join(dir, filename), out);
  const tris = primitives.length
    ? groups.reduce((s, [, g]) => s + g.idx.length / 3, 0)
    : 0;
  console.log(`${filename.padEnd(18)} ${(out.length / 1024).toFixed(0)} KB  ${tris.toFixed(0)} tris  ${groups.length} materials`);
}

/* ------------------------------------------------------------------ layout */
const L = {
  padRadius: 78,
  padHeight: 12,       // absolute terrain elevation (m)
  deckTop: 0,          // pad local Y of the concrete deck
  mountTop: 9,         // rocket base height above deck
  tower: { cx: 16, cz: 0, size: 12, height: 94, bays: 17 },
  armY: [42, 60],
  armHingeX: 9.7,
  masts: [[-34, -30], [34, -30], [-34, 30], [34, 30]],
  rocket: {
    height: 80,
    coreTop: 55,
    stage2Base: 55,
    fairingBase: 67,
    fairingTop: 80,
    boosterBase: 0.6,
    boosterRadius: 3.95,
    boosterAngles: [45, 135, 225, 315],
  },
};

/* -------------------------------------------------------------------- site */
function buildSite() {
  const m = new Model("launch_complex");

  // ---- foundation slab with a central flame trench running south (+Z)
  const H = 4.5;
  m.box(-39.5, -H / 2, 0, 61, H, 150, "concrete");
  m.box(39.5, -H / 2, 0, 61, H, 150, "concrete");
  m.box(0, -H / 2, -39.5, 18, H, 71, "concrete");
  // trench floor + walls
  m.box(0, -4.4, 31, 18, 1.2, 70, "concreteDark");
  m.box(-9.3, -2.2, 31, 1.4, 5.6, 70, "concrete");
  m.box(9.3, -2.2, 31, 1.4, 5.6, 70, "concrete");
  // flame deflector wedge
  for (let i = 0; i < 8; i++) {
    const z = -5 + i * 1.4;
    const h = 0.35 * (i + 1);
    m.box(0, -4.4 + h / 2, z, 16, h, 1.5, "concreteDark");
  }
  // deck edge piers
  for (let i = -3; i <= 3; i++) {
    m.box(i * 18, -3.2, -74, 2, 1.6, 2, "steel");
    m.box(i * 18, -3.2, 74, 2, 1.6, 2, "steel");
  }
  // painted hazard border
  m.box(0, 0.06, -72, 132, 0.12, 1.8, "yellow");
  m.box(-69, 0.06, 0, 1.8, 0.12, 122, "yellow");
  m.box(69, 0.06, 0, 1.8, 0.12, 122, "yellow");

  // ---- launch mount
  const mount = 9;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      m.box(sx * 5.4, mount / 2, sz * 5.4, 2.2, mount, 2.2, "steel");
      // diagonal braces
      m.beam([sx * 5.4, 1.2, sz * 5.4], [sx * 2.6, 8.6, sz * 2.6], 0.5, 0.5, "steel");
    }
  }
  for (const s of [-1, 1]) {
    m.box(0, mount + 0.8, s * 5.4, 13.5, 1.6, 2.2, "steel");
    m.box(s * 5.4, mount + 0.8, 0, 2.2, 1.6, 13.5, "steel");
    m.box(0, 0.7, s * 5.4, 18, 1.4, 1.8, "steel");
    m.box(s * 5.4, 0.7, 0, 1.8, 1.4, 18, "steel");
  }
  // hold-down clamps
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    m.box(Math.cos(a) * 3.35, mount + 1.2, Math.sin(a) * 3.35, 1.5, 2.4, 1.1, "yellow");
  }
  // umbilical mast next to the mount
  m.box(-6.5, mount / 2, -6.5, 1.4, mount, 1.4, "steel");
  m.box(-6.5, mount + 1.2, -6.5, 2.4, 2.4, 2.4, "yellow");

  // ---- tower lattice
  const T = L.tower;
  const half = T.size / 2;
  const bay = T.height / T.bays;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      m.box(T.cx + sx * half, T.height / 2, T.cz + sz * half, 0.75, T.height, 0.75, "steel");
    }
  }
  for (let b = 0; b <= T.bays; b++) {
    const y = b * bay;
    // horizontals
    m.box(T.cx, y, T.cz - half, T.size, 0.42, 0.42, "steel");
    m.box(T.cx, y, T.cz + half, T.size, 0.42, 0.42, "steel");
    m.box(T.cx - half, y, T.cz, 0.42, 0.42, T.size, "steel");
    m.box(T.cx + half, y, T.cz, 0.42, 0.42, T.size, "steel");
    if (b < T.bays) {
      const y2 = (b + 1) * bay;
      const dir = b % 2 === 0 ? 1 : -1;
      for (const s of [-1, 1]) {
        m.beam([T.cx - half, y, T.cz + s * half], [T.cx + half, y2, T.cz + s * half], 0.3, 0.3, "steel");
        m.beam([T.cx + half, y, T.cz + s * half], [T.cx - half, y2, T.cz + s * half], 0.3, 0.3, "steel");
        m.beam([T.cx + s * half, y, T.cz - half], [T.cx + s * half, y2, T.cz + half], 0.3, 0.3, "steel");
        m.beam([T.cx + s * half, y, T.cz + half], [T.cx + s * half, y2, T.cz - half], 0.3, 0.3, "steel");
      }
    }
  }
  // platforms + railings
  for (let p = 1; p <= 8; p++) {
    const y = 10.5 + (p - 1) * 10.4;
    const w = 2.0;
    m.box(T.cx, y, T.cz - half + w / 2, T.size, 0.28, w, "steelLight");
    m.box(T.cx, y, T.cz + half - w / 2, T.size, 0.28, w, "steelLight");
    m.box(T.cx - half + w / 2, y, T.cz, w, 0.28, T.size - w * 2, "steelLight");
    m.box(T.cx + half - w / 2, y, T.cz, w, 0.28, T.size - w * 2, "steelLight");
    for (const s of [-1, 1]) {
      m.box(T.cx, y + 1.05, T.cz + s * (half - w / 2), T.size, 0.09, 0.09, "yellow");
      m.box(T.cx + s * (half - w / 2), y + 1.05, T.cz, 0.09, 0.09, T.size, "yellow");
    }
  }
  // elevator core
  m.box(T.cx + half - 2.4, T.height / 2, T.cz, 3.0, T.height, 3.0, "steelBlue");
  // tower cap / crane
  m.box(T.cx, T.height + 6, T.cz, 3.4, 12, 3.4, "steelBlue");
  m.box(T.cx - 6.5, T.height + 11, T.cz, 14, 1.2, 1.2, "steelLight");
  m.box(T.cx + 5, T.height + 9.2, T.cz, 3.2, 3.2, 3.2, "steel");
  m.cylinder({ y0: T.height + 12, y1: T.height + 18, r0: 0.18, r1: 0.05, mat: "steelLight", x: T.cx, z: T.cz, seg: 8 });
  // aviation lights
  for (const [x, z] of [[T.cx, T.cz], [T.cx - 13, T.cz]]) {
    m.sphere({ cx: x, cy: T.height + (x === T.cx ? 18.2 : 11.9), cz: z, r: 0.32, mat: "aviationRed", seg: 10, rings: 7 });
  }
  // tower service platforms reaching toward the vehicle (stubs)
  for (const y of L.armY) {
    m.box(T.cx - half + 1.1, y - 0.4, 0, 2.2, 1.0, 4.4, "steelLight");
  }

  // ---- lightning masts
  for (const [mx, mz] of L.masts) {
    const h = 108;
    const base = 1.7, top = 0.55;
    const cols = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (const [sx, sz] of cols) {
      m.beam([mx + sx * base / 2, 0, mz + sz * base / 2], [mx + sx * top / 2, h, mz + sz * top / 2], 0.28, 0.28, "steelLight");
    }
    for (let y = 10; y < h; y += 12) {
      const w = base + (top - base) * (y / h);
      const w2 = base + (top - base) * ((y + 12) / h);
      for (const s of [-1, 1]) {
        m.beam([mx - w / 2, y, mz + s * w / 2], [mx + w / 2, y + 0.1, mz + s * w / 2], 0.16, 0.16, "steelLight");
        m.beam([mx + s * w / 2, y, mz - w / 2], [mx + s * w / 2, y + 0.1, mz + w / 2], 0.16, 0.16, "steelLight");
      }
      // tapered X braces
      m.beam([mx - w / 2, y, mz - w / 2], [mx + w2 / 2, y + 12, mz + w2 / 2], 0.14, 0.14, "steelLight");
      m.beam([mx + w / 2, y, mz - w / 2], [mx - w2 / 2, y + 12, mz + w2 / 2], 0.14, 0.14, "steelLight");
    }
    m.sphere({ cx: mx, cy: h + 0.5, cz: mz, r: 0.34, mat: "aviationRed", seg: 10, rings: 7 });
  }

  // ---- propellant spheres
  for (const [sx, sz] of [[-92, -46], [-72, -62]]) {
    m.sphere({ cx: sx, cy: 12.5, cz: sz, r: 7.2, mat: "paintWhite", seg: 30, rings: 20 });
    for (const [lx, lz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      m.box(sx + lx * 4.0, 3.2, sz + lz * 4.0, 0.8, 6.4, 0.8, "steel");
    }
    m.tube([sx, 12.5, sz], [sx, 1.2, sz + 10], 0.35, "steelLight");
  }
  m.tube([-92, 1.2, -36], [-12, 1.2, -10], 0.55, "steelLight");
  m.tube([-72, 1.2, -52], [-12, 1.2, -14], 0.45, "steelLight");

  // ---- water tower
  m.tube([-70, 0, 52], [-70, 43, 52], 2.0, "steelLight");
  m.cylinder({ y0: 40, y1: 58, r0: 6.2, r1: 6.2, mat: "water", x: -70, z: 52, seg: 30 });
  m.cylinder({ y0: 58, y1: 61, r0: 6.4, r1: 2.2, mat: "paintWhite", x: -70, z: 52, seg: 30 });
  m.tube([-70, 41, 52], [-14, 1.2, 6], 0.5, "steelLight");

  // ---- control bunker / support buildings
  m.box(92, 5.5, 66, 30, 11, 20, "concrete");
  m.box(92, 11.6, 66, 32, 1.2, 22, "concreteDark");
  m.box(76, 3.2, 78, 12, 6.4, 10, "concrete");
  m.cylinder({ y0: 11, y1: 25, r0: 0.16, r1: 0.08, mat: "steelLight", x: 101, z: 70, seg: 8 });
  m.sphere({ cx: 101, cy: 25.4, cz: 70, r: 0.35, mat: "aviationRed", seg: 8, rings: 6 });

  // ---- support road stubs
  m.box(0, 0.08, 95, 30, 0.16, 42, "asphalt");
  m.box(55, 0.08, 55, 36, 0.16, 18, "asphalt");

  return m;
}
saveGLB(buildSite(), "site.glb");

/* ------------------------------------------------------------------- arms */
function buildArm() {
  const m = new Model("service_arm");
  const LEN = 6.9;
  const W = 2.4, H = 2.6;
  for (const sz of [-1, 1]) {
    for (const sy of [-1, 1]) {
      m.beam([0.2, sy * H / 2, sz * W / 2], [-LEN, sy * H / 2, sz * W / 2], 0.26, 0.26, "steel");
    }
  }
  const steps = 5;
  for (let i = 0; i <= steps; i++) {
    const x = -LEN * (i / steps);
    for (const sy of [-1, 1]) {
      m.beam([x, sy * H / 2, -W / 2], [x, sy * H / 2, W / 2], 0.2, 0.2, "steel");
    }
    for (const sz of [-1, 1]) {
      m.beam([x, -H / 2, sz * W / 2], [x, H / 2, sz * W / 2], 0.2, 0.2, "steel");
    }
    if (i < steps) {
      const x2 = -LEN * ((i + 1) / steps);
      m.beam([x, -H / 2, -W / 2], [x2, H / 2, -W / 2], 0.16, 0.16, "steel");
      m.beam([x, H / 2, W / 2], [x2, -H / 2, W / 2], 0.16, 0.16, "steel");
      m.beam([x, -H / 2, W / 2], [x2, H / 2, W / 2], 0.16, 0.16, "steel");
      m.beam([x, H / 2, -W / 2], [x2, -H / 2, -W / 2], 0.16, 0.16, "steel");
    }
  }
  // white access room at the tip
  m.box(-LEN - 1.05, 0, 0, 2.2, 3.0, W + 0.4, "paintWhite");
  m.box(-LEN - 1.05, -1.1, 0, 2.2, 0.2, W + 0.4, "steel");
  m.box(-LEN + 0.15, 2.4, 0, 1.2, 0.25, 1.2, "yellow");
  // hinge
  m.cylinder({ y0: -1.5, y1: 1.5, r0: 0.55, r1: 0.55, mat: "darkMetal", x: 0, z: 0, seg: 14 });
  return m;
}
saveGLB(buildArm(), "arm.glb");

/* ----------------------------------------------------------------- rocket */
const TAU = Math.PI * 2;

function addNozzle(m, x, z, rExit, rThroat, y0, y1, seg = 18) {
  const g = m.g("darkMetal");
  const rings = [];
  const steps = 6;
  const slope = (rExit - rThroat) / Math.max(0.001, y1 - y0);
  const n = norm([1, -slope, 0]);
  for (let s = 0; s <= steps; s++) {
    const f = s / steps;
    const r = rThroat + (rExit - rThroat) * Math.pow(f, 0.7);
    const y = y0 + (y1 - y0) * f;
    const ring = [];
    for (let i = 0; i <= seg; i++) {
      const a = (TAU * i) / seg;
      const cs = Math.cos(a), sn = Math.sin(a);
      ring.push(g.vert([x + r * cs, y, z + r * sn], norm([n[0] * cs, n[1], n[0] * sn])));
    }
    rings.push(ring);
  }
  for (let s = 0; s < rings.length - 1; s++) {
    for (let i = 0; i < seg; i++) g.quad(rings[s][i], rings[s][i + 1], rings[s + 1][i + 1], rings[s + 1][i]);
  }
}

function engineLayout(count, R) {
  const pts = [];
  if (count >= 8) {
    const ringCount = Math.min(8, count - 1);
    for (let i = 0; i < ringCount; i++) {
      const a = (i / ringCount) * TAU;
      pts.push([Math.cos(a) * R * 0.58, Math.sin(a) * R * 0.58]);
    }
    pts.push([0, 0]);
  } else if (count >= 4) {
    for (let i = 0; i < count; i++) {
      const a = (i / count) * TAU + Math.PI / 4;
      pts.push([Math.cos(a) * R * 0.5, Math.sin(a) * R * 0.5]);
    }
  } else if (count === 2) {
    pts.push([-R * 0.44, 0], [R * 0.44, 0]);
  } else {
    pts.push([0, 0]);
  }
  return pts;
}

function buildCore(cfg) {
  const m = new Model("core_stage");
  const R = cfg.coreRadius;
  const top = cfg.stage1Top;
  const paint = cfg.paint;

  const bellH = Math.min(3.2, Math.max(0.5, R * 0.95));
  const skirt = Math.min(top * 0.16, Math.max(bellH * 1.6, R * 2.2));
  const exitR = cfg.engines >= 8 ? R * 0.26 : cfg.engines >= 4 ? R * 0.38 : cfg.engines === 2 ? R * 0.55 : R * 0.72;
  for (const [ex, ez] of engineLayout(cfg.engines, R)) {
    addNozzle(m, ex, ez, exitR, exitR * 0.45, 0.1, bellH);
  }

  // thrust structure / heat shield
  m.cylinder({ y0: bellH * 0.9, y1: skirt, r0: R * 0.76, r1: R * 0.99, mat: "darkMetal", seg: 32 });
  // tanks
  m.cylinder({ y0: skirt, y1: top * 0.93, r0: R, r1: R, mat: paint.body, seg: 40 });

  // paint bands
  const bandH = Math.max(0.16, top * 0.012);
  for (const f of [0.17, 0.63, 0.9]) {
    m.cylinder({ y0: top * f, y1: top * f + bandH, r0: R * 1.006, r1: R * 1.006, mat: paint.band, seg: 40, caps: false });
  }
  // raceways
  m.box(R * 0.99, top * 0.5, 0, Math.max(0.14, R * 0.15), top * 0.76, Math.max(0.1, R * 0.1), "steelLight");
  m.box(-R * 0.99, top * 0.5, 0, Math.max(0.1, R * 0.1), top * 0.76, Math.max(0.14, R * 0.15), "steelLight");

  // interstage
  const istageH = Math.min(top * 0.14, 7);
  m.cylinder({ y0: top - istageH, y1: top, r0: R * 1.005, r1: R * 1.005, mat: paint.interstage, seg: 40 });
  m.cylinder({ y0: top - Math.max(0.5, top * 0.014), y1: top, r0: R * 1.06, r1: R * 1.06, mat: paint.accent, seg: 40, caps: false });

  // roll-control thrusters
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + 0.45;
    m.box(
      Math.cos(a) * R * 1.02, top - istageH - Math.max(0.5, R * 0.25), Math.sin(a) * R * 1.02,
      Math.max(0.14, R * 0.13), Math.max(0.35, R * 0.24), Math.max(0.14, R * 0.13), "darkMetal"
    );
  }

  // stowed grid fins (falcon family)
  if (cfg.gridFins) {
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * TAU + Math.PI / 4;
      m.box(
        Math.cos(a) * R * 1.09, top - istageH - R * 1.35, Math.sin(a) * R * 1.09,
        Math.max(0.1, R * 0.09), Math.max(0.8, R * 1.3), Math.max(0.8, R * 1.2), "darkMetal"
      );
    }
  }
  return m;
}

function buildBooster(cfg) {
  const m = new Model("booster");
  const R = cfg.boosterR;
  const H = cfg.boosterHeight;
  const paint = cfg.paint;
  const bodyTop = H - cfg.boosterNose;

  addNozzle(m, 0, 0, R * 0.62, R * 0.26, 0.05, Math.min(1.8, H * 0.11));

  if (cfg.boosterTaper > 0) {
    m.cylinder({ y0: H * 0.055, y1: bodyTop, r0: R, r1: R * (1 - cfg.boosterTaper), mat: paint.body, seg: 32 });
  } else {
    m.cylinder({ y0: H * 0.055, y1: bodyTop, r0: R, r1: R, mat: paint.body, seg: 32 });
  }
  const bandH = Math.max(0.2, H * 0.022);
  m.cylinder({ y0: bodyTop * 0.2, y1: bodyTop * 0.2 + bandH, r0: R * 1.012, r1: R * 1.012, mat: paint.band, seg: 32, caps: false });
  m.cylinder({ y0: H * 0.055, y1: H * 0.055 + bandH, r0: R * 1.012, r1: R * 1.012, mat: paint.accent, seg: 32, caps: false });

  const rTop = cfg.boosterTaper > 0 ? R * (1 - cfg.boosterTaper) : R;
  const prof = [];
  const steps = 12;
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const r = rTop * Math.cos((f * Math.PI) / 2) ** 0.72;
    prof.push([Math.max(0.04, r), bodyTop + f * cfg.boosterNose]);
  }
  m.lathe(prof, paint.body, { seg: 30 });

  for (const y of [H * 0.17, H * 0.72]) {
    m.box(0, y, -R * 0.98, Math.max(0.2, R * 0.28), Math.max(0.2, R * 0.28), R * 0.55, "steel");
  }
  return m;
}

function buildStage2(cfg) {
  const m = new Model("upper_stage");
  const R = cfg.coreRadius;
  const len = cfg.fairingBase - cfg.stage2Base;
  const paint = cfg.paint;
  const noz = Math.min(2.2, Math.max(0.45, len * 0.14));

  m.cylinder({ y0: -noz, y1: 0, r0: R * 0.5, r1: R * 0.26, mat: "darkMetal", seg: 24 });
  m.cylinder({ y0: 0, y1: len, r0: R, r1: R, mat: paint.body, seg: 40 });
  m.cylinder({ y0: len * 0.16, y1: len * 0.16 + Math.max(0.18, len * 0.04), r0: R * 1.006, r1: R * 1.006, mat: paint.band, seg: 40, caps: false });
  m.cylinder({ y0: len * 0.84, y1: len * 0.84 + Math.max(0.14, len * 0.03), r0: R * 1.006, r1: R * 1.006, mat: paint.accent, seg: 40, caps: false });
  m.box(R * 0.98, len * 0.5, 0, Math.max(0.1, R * 0.11), len * 0.68, Math.max(0.08, R * 0.09), "steelLight");
  m.cylinder({ y0: len - Math.min(1.2, len * 0.16), y1: len, r0: R * 0.56, r1: R * 0.45, mat: "steel", seg: 24 });
  return m;
}

function fairingProfile(cfg) {
  const R = cfg.fairingRadius;
  const len = cfg.fairingTop - cfg.fairingBase;
  const straight = len * 0.18;
  const p = [[R, 0], [R, straight]];
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    const f = i / steps;
    p.push([Math.max(0.04, R * Math.cos((f * Math.PI) / 2) ** 0.78), straight + f * (len - straight)]);
  }
  return p;
}

function buildFairing(cfg, start) {
  const m = new Model(start === 0 ? "fairing_a" : "fairing_b");
  const len = cfg.fairingTop - cfg.fairingBase;
  const R = cfg.fairingRadius;
  const shell = cfg.paint.fairing || cfg.paint.body;
  m.lathe(fairingProfile(cfg), shell, { seg: 26, thetaStart: start, thetaLength: Math.PI, fill: true });
  m.lathe(
    [[R * 1.004, len * 0.12], [R * 1.004, len * 0.12 + Math.max(0.2, len * 0.04)]],
    cfg.paint.accent,
    { seg: 26, thetaStart: start, thetaLength: Math.PI, fill: false }
  );
  return m;
}

function buildPayload(cfg) {
  const m = new Model("payload");
  const len = cfg.fairingTop - cfg.fairingBase;
  const r = cfg.fairingRadius * 0.46;
  const h = len * 0.42;
  m.cylinder({ y0: 0, y1: h, r0: r, r1: r, mat: "gold", seg: 24 });
  m.cylinder({ y0: h, y1: h + r * 0.6, r0: r, r1: r * 0.35, mat: "gold", seg: 24 });
  const span = cfg.fairingRadius * 0.94;
  for (const s of [-1, 1]) {
    m.box(s * span, h * 0.5, 0, span * 0.72, Math.max(0.06, h * 0.03), h * 0.5, "darkMetal");
    m.box(s * span, h * 0.5, 0, span * 0.72, Math.max(0.08, h * 0.04), Math.max(0.06, h * 0.03), "gold");
  }
  return m;
}

/* ---------------------------------------------------------- family output */
for (const cfg of Object.values(FAMILIES)) {
  const dir = path.join(OUT, "families", cfg.id);
  fs.mkdirSync(dir, { recursive: true });
  saveGLB(buildCore(cfg), "core.glb", dir);
  if (cfg.boosterCount > 0) saveGLB(buildBooster(cfg), "booster.glb", dir);
  saveGLB(buildStage2(cfg), "stage2.glb", dir);
  saveGLB(buildFairing(cfg, 0), "fairing_a.glb", dir);
  saveGLB(buildFairing(cfg, Math.PI), "fairing_b.glb", dir);
  saveGLB(buildPayload(cfg), "payload.glb", dir);
}

fs.writeFileSync(path.join(OUT, "families.json"), JSON.stringify(FAMILIES, null, 2));
console.log("\nfamilies.json written");
