/* 读取网站实际使用的 GLB 火箭模型（与三维场景同一套 assets/models/families），
 * 把芯级、二级、整流罩与助推器拼成完整构型，正交投影成一张侧视精灵图，
 * 供凌日/凌月模拟窗口使用真实箭体外形与涂装。 */
const MODEL_BASE = "./assets/models/families/";
const SPRITE_H = 640;

const cache = new Map();

const COMPONENTS = {
  5120: ["getInt8", 1],
  5121: ["getUint8", 1],
  5122: ["getInt16", 2],
  5123: ["getUint16", 2],
  5125: ["getUint32", 4],
  5126: ["getFloat32", 4],
};
const ARITY = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

function readGlb(buffer) {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error("invalid glb");
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset + 8 <= buffer.byteLength) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (type === 0x4e4f534a) {
      json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, start, length)));
    } else if (type === 0x004e4942) {
      bin = buffer.slice(start, start + length);
    }
    offset = start + length;
  }
  if (!json || !bin) throw new Error("glb missing chunks");
  return { json, bin };
}

function readAccessor(json, bin, index) {
  const acc = json.accessors[index];
  const viewDef = json.bufferViews[acc.bufferView];
  const [getter, size] = COMPONENTS[acc.componentType];
  const arity = ARITY[acc.type];
  const dv = new DataView(bin);
  const base = (viewDef.byteOffset || 0) + (acc.byteOffset || 0);
  const stride = viewDef.byteStride || arity * size;
  const out = new Float64Array(acc.count * arity);
  for (let i = 0; i < acc.count; i++) {
    for (let k = 0; k < arity; k++) {
      out[i * arity + k] = dv[getter](base + i * stride + k * size, true);
    }
  }
  return { data: out, count: acc.count };
}

/* 单个 GLB → 世界坐标三角形（米，Z 向上）。 */
function readPart(json, bin, ox, oy, oz) {
  const tris = [];
  for (const mesh of json.meshes || []) {
    for (const prim of mesh.primitives || []) {
      if (prim.mode !== undefined && prim.mode !== 4) continue;
      const posAccessor = prim.attributes?.POSITION;
      if (posAccessor === undefined) continue;
      const pos = readAccessor(json, bin, posAccessor);
      const idx = prim.indices !== undefined ? readAccessor(json, bin, prim.indices) : null;
      const material = json.materials?.[prim.material];
      const factor = material?.pbrMetallicRoughness?.baseColorFactor || [0.82, 0.82, 0.8, 1];
      const rgb = [factor[0], factor[1], factor[2]];
      const count = idx ? idx.count : pos.count;
      for (let i = 0; i + 2 < count; i += 3) {
        const a = (idx ? idx.data[i] : i) * 3;
        const b = (idx ? idx.data[i + 1] : i + 1) * 3;
        const c = (idx ? idx.data[i + 2] : i + 2) * 3;
        // glTF 为 Y 向上，与 Cesium 一致地转换成 Z 向上后再叠加部件偏移
        const vert = (k) => [pos.data[k] + ox, -pos.data[k + 2] + oy, pos.data[k + 1] + oz];
        tris.push({ p: [vert(a), vert(b), vert(c)], rgb });
      }
    }
  }
  return tris;
}

async function fetchPart(familyId, name, ox, oy, oz) {
  const res = await fetch(`${MODEL_BASE}${familyId}/${name}`);
  if (!res.ok) throw new Error(`model ${name} ${res.status}`);
  const { json, bin } = readGlb(await res.arrayBuffer());
  return readPart(json, bin, ox, oy, oz);
}

/* 任务构型的全部箭体部件。 */
async function loadVehicleTriangles(family) {
  const id = family.id || "generic";
  const jobs = [
    fetchPart(id, "core.glb", 0, 0, 0),
    fetchPart(id, "stage2.glb", 0, 0, family.stage2Base || 0),
    fetchPart(id, "fairing_a.glb", 0, 0, family.fairingBase || 0),
    fetchPart(id, "fairing_b.glb", 0, 0, family.fairingBase || 0),
  ];
  const boosters = family.boosterCount || 0;
  for (let i = 0; i < boosters; i++) {
    const a = (((family.boosterAngles?.[i] ?? (i * 360) / boosters) * Math.PI) / 180);
    jobs.push(
      fetchPart(
        id,
        "booster.glb",
        Math.cos(a) * (family.boosterRadius || 0),
        Math.sin(a) * (family.boosterRadius || 0),
        family.boosterBase || 0
      )
    );
  }
  const groups = await Promise.all(jobs);
  return groups.flat();
}

/* 选择让助推器横向展开最明显的观察方位，避免助推器正好挡在芯级后面。 */
function viewRotation(family) {
  const n = family.boosterCount || 0;
  if (!n) return 0;
  const angles = [];
  for (let i = 0; i < n; i++) {
    angles.push((((family.boosterAngles?.[i] ?? (i * 360) / n) * Math.PI) / 180));
  }
  let best = 0;
  let bestScore = -1;
  for (let d = 0; d < 90; d += 5) {
    const t = (d * Math.PI) / 180;
    const score = angles.reduce((sum, a) => sum + Math.abs(Math.cos(a + t)), 0);
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best;
}

/* 侧视正交投影 + 简单朗伯着色，一次性烘焙成精灵图。 */
function bakeSprite(tris, family) {
  const theta = viewRotation(family);
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  const verts = tris.map((t) => ({
    rgb: t.rgb,
    p: t.p.map(([x, y, z]) => [x * cosT - y * sinT, x * sinT + y * cosT, z]),
  }));
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const t of verts) {
    for (const p of t.p) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[2] < minZ) minZ = p[2];
      if (p[2] > maxZ) maxZ = p[2];
    }
  }
  const height = Math.max(1, maxZ - minZ);
  const scale = (SPRITE_H * 0.94) / height;
  const width = Math.max(24, Math.round((maxX - minX) * scale * 1.14));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = SPRITE_H;
  const ctx = canvas.getContext("2d");
  const cx = (minX + maxX) / 2;
  const baseY = SPRITE_H * 0.97;

  // 相机在 -Y 一侧朝 +Y 看：y 越大越远，先画远面
  const ordered = verts
    .map((t) => ({ ...t, depth: (t.p[0][1] + t.p[1][1] + t.p[2][1]) / 3 }))
    .sort((a, b) => b.depth - a.depth);

  const light = [-0.42, -0.78, 0.46];
  const lightLen = Math.hypot(light[0], light[1], light[2]);
  light[0] /= lightLen;
  light[1] /= lightLen;
  light[2] /= lightLen;

  for (const t of ordered) {
    const [a, b, c] = t.p;
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    // 背面翻转，保证朝向相机受光
    if (ny > 0) { nx = -nx; ny = -ny; nz = -nz; }
    const lambert = Math.max(0, nx * light[0] + ny * light[1] + nz * light[2]);
    const shade = 0.42 + 0.72 * lambert;
    const r = Math.min(255, Math.round(t.rgb[0] * 255 * shade));
    const g = Math.min(255, Math.round(t.rgb[1] * 255 * shade));
    const bl = Math.min(255, Math.round(t.rgb[2] * 255 * shade));
    ctx.fillStyle = `rgb(${r},${g},${bl})`;
    ctx.beginPath();
    ctx.moveTo((a[0] - cx) * scale + width / 2, baseY - (a[2] - minZ) * scale);
    ctx.lineTo((b[0] - cx) * scale + width / 2, baseY - (b[2] - minZ) * scale);
    ctx.lineTo((c[0] - cx) * scale + width / 2, baseY - (c[2] - minZ) * scale);
    ctx.closePath();
    ctx.fill();
  }
  return canvas;
}

/* 返回该构型的侧视精灵图（已缓存）。 */
export function loadVehicleSprite(family) {
  const key = family?.id || "generic";
  if (cache.has(key)) return cache.get(key);
  const job = loadVehicleTriangles(family).then((tris) => bakeSprite(tris, family));
  cache.set(key, job);
  return job;
}
