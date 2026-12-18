/* 程序化云层：把 Open-Meteo 的低/中/高云量变成三层真实高度的云团。
 * 每层是一组带柔和噪声纹理的 billboard（sizeInMeters，随距离自然缩放），
 * 按当时地面风/高空风漂移，按太阳高度角着色——阴天压暗、暮光泛橙、夜间成剪影。 */
const LAYER_SPECS = [
  { key: "low", altitude: 1750, radius: 52000, max: 130, size: 6200, thick: 0.5, windScale: 1.0, fade: 0.62, bias: 1.7, seed: 20261214 },
  { key: "mid", altitude: 4700, radius: 72000, max: 84, size: 10500, thick: 0.62, windScale: 1.45, fade: 0.5, bias: 1.4, seed: 7731 },
  { key: "high", altitude: 9300, radius: 98000, max: 48, size: 21000, thick: 0.3, windScale: 2.2, fade: 0.3, bias: 0.9, seed: 40509 },
];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v, a, b) {
  return Math.max(a, Math.min(b, v));
}

/* 一张柔和的积云团纹理：多个径向渐变叠加，再套一圈边缘淡出。 */
function makeTexture() {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext("2d");
  const rnd = mulberry32(9137);
  for (let i = 0; i < 30; i++) {
    const r = 12 + rnd() * 24;
    const x = 64 + (rnd() - 0.5) * 54;
    const y = 66 + (rnd() - 0.5) * 42;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, "rgba(255,255,255,0.34)");
    grad.addColorStop(0.55, "rgba(255,255,255,0.16)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  // 外缘整体淡出，避免出现方块边
  g.globalCompositeOperation = "destination-in";
  const mask = g.createRadialGradient(64, 64, 30, 64, 64, 64);
  mask.addColorStop(0, "rgba(0,0,0,1)");
  mask.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = mask;
  g.fillRect(0, 0, size, size);
  return canvas;
}

export class ProceduralClouds {
  constructor(viewer, lat, lon) {
    this.viewer = viewer;
    this.visible = true;
    this.sunElev = 30;
    this.layers = [];
    this.lastUpdate = -1;
    this.driftClock = 40;
    this.texture = makeTexture();

    const site = Cesium.Cartesian3.fromDegrees(Number(lon), Number(lat), 0);
    const frame = Cesium.Transforms.eastNorthUpToFixedFrame(site);
    const axis = (x, y, z) =>
      Cesium.Matrix4.multiplyByPointAsVector(frame, new Cesium.Cartesian3(x, y, z), new Cesium.Cartesian3());
    this.origin = site;
    this.east = axis(1, 0, 0);
    this.north = axis(0, 1, 0);
    this.up = axis(0, 0, 1);
    this.wind = { low: [0, 0], mid: [0, 0], high: [0, 0] };

    for (const spec of LAYER_SPECS) this.layers.push(this.buildLayer(spec));
    this.applyColors();
  }

  buildLayer(spec) {
    const rnd = mulberry32(spec.seed);
    const collection = new Cesium.BillboardCollection({ scene: this.viewer.scene });
    collection.show = false;
    this.viewer.scene.primitives.add(collection);
    const items = [];
    for (let i = 0; i < spec.max; i++) {
      // 中心略密、边缘稀疏，避免整齐的网格感
      const r = Math.pow(rnd(), spec.bias ?? 1.5) * spec.radius;
      const a = rnd() * Math.PI * 2;
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      const size = spec.size * (0.65 + rnd() * 0.9);
      const billboard = collection.add({
        image: this.texture,
        width: size,
        height: size * spec.thick * (0.8 + rnd() * 0.5),
        sizeInMeters: true,
        color: Cesium.Color.WHITE.withAlpha(0),
        rotation: rnd() * Math.PI * 2,
        distanceDisplayCondition: new Cesium.DistanceDisplayCondition(700, 720000),
        show: false,
      });
      items.push({
        billboard,
        x,
        y,
        alt: spec.altitude * (0.85 + rnd() * 0.3),
        bright: 0.85 + rnd() * 0.3,
        alpha: 0,
      });
    }
    return { spec, collection, items, driftX: 0, driftY: 0, coverage: 0 };
  }

  /* 云量（0…1）决定每层显示多少云团与不透明度。 */
  setWeather(w) {
    const cover = w
      ? { low: w.low ?? w.cloudy ?? 0, mid: w.mid ?? w.cloudy ?? 0, high: w.high ?? w.cloudy ?? 0 }
      : { low: 0, mid: 0, high: 0 };
    for (const layer of this.layers) {
      const cov = clamp(cover[layer.spec.key] ?? 0, 0, 1);
      layer.coverage = cov;
      const n = Math.round(layer.spec.max * clamp(cov * 1.12, 0, 1));
      layer.items.forEach((item, i) => {
        const on = i < n;
        item.billboard.show = on;
        item.alpha = on ? layer.spec.fade * (0.42 + 0.58 * cov) : 0;
      });
      layer.collection.show = this.visible && n > 0;
    }
    if (w) {
      const rad = Math.PI / 180;
      const vec = (deg, ms) => [ms * Math.sin(deg * rad), ms * Math.cos(deg * rad)];
      const lowDeg = w.windDeg ?? 0;
      this.wind.low = vec(lowDeg, w.windMs || 0);
      this.wind.mid = vec(lowDeg + 18, (w.windMs || 0) * 1.35);
      this.wind.high = vec(w.windHighDeg ?? lowDeg, w.windHighMs || 0);
    }
    this.applyColors();
  }

  setVisible(on) {
    this.visible = on;
    for (const layer of this.layers) {
      layer.collection.show = on && layer.items.some((i) => i.billboard.show);
    }
  }

  /* 太阳高度角 → 云的受光颜色：白天纯白、暮光橙粉、夜间深灰蓝剪影。 */
  setSunElevation(deg) {
    if (!Number.isFinite(deg)) return;
    if (Math.abs(deg - this.sunElev) < 0.6) return;
    this.sunElev = deg;
    this.applyColors();
  }

  applyColors() {
    const day = clamp((this.sunElev + 4) / 12, 0, 1);
    const warm = clamp(1 - Math.abs(this.sunElev - 1) / 9, 0, 1);
    const r = clamp(0.07 + 0.93 * day + warm * 0.1, 0, 1);
    const g = clamp(0.09 + 0.88 * day + warm * 0.02, 0, 1);
    const b = clamp(0.14 + 0.82 * day - warm * 0.06, 0, 1);
    for (const layer of this.layers) {
      for (const item of layer.items) {
        const a = clamp(item.alpha * item.bright, 0, 0.92);
        item.billboard.color = new Cesium.Color(r, g, b, a);
      }
    }
  }

  update(dt) {
    if (!this.visible) return;
    const step = Math.min(0.5, Math.max(0, dt || 0));
    let dirty = false;
    this.driftClock += step;
    const reposition = this.driftClock > 0.3;
    if (reposition) {
      this.driftClock = 0;
      dirty = true;
    }
    for (const layer of this.layers) {
      if (!layer.collection.show) continue;
      const w = this.wind[layer.spec.key] || this.wind.low;
      layer.driftX += w[0] * step * layer.spec.windScale;
      layer.driftY += w[1] * step * layer.spec.windScale;
      if (!dirty) continue;
      const R = layer.spec.radius;
      const span = R * 2;
      for (const item of layer.items) {
        if (!item.billboard.show) continue;
        let x = item.x + layer.driftX;
        let y = item.y + layer.driftY;
        x = ((x + R) % span + span) % span - R;
        y = ((y + R) % span + span) % span - R;
        const p = item.billboard.position || new Cesium.Cartesian3();
        p.x = this.origin.x + this.east.x * x + this.north.x * y + this.up.x * item.alt;
        p.y = this.origin.y + this.east.y * x + this.north.y * y + this.up.y * item.alt;
        p.z = this.origin.z + this.east.z * x + this.north.z * y + this.up.z * item.alt;
        item.billboard.position = p;
      }
    }
  }
}
