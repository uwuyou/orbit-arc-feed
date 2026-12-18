/* Observer sightline cross-section: terrain profile from the observer toward the
 * launch corridor, the ascent projected into the same vertical plane, and the
 * instant the terrain stops hiding the rocket. */

const R_EARTH = 6371000;
const EYE = 2;              // observer eye height above ground, metres
const SAMPLE_COUNT = 88;
const MARGIN = Cesium.Math.toRadians(0.06);

const FONT_MONO = '9px ui-monospace, "SF Mono", "JetBrains Mono", Consolas, monospace';

function niceStep(value) {
  const v = Math.max(1, value);
  const pow = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / pow;
  const s = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return s * pow;
}

function niceCeil(value) {
  const step = niceStep(value / 3);
  return Math.ceil(value / step) * step;
}

export class SightlineProfile {
  constructor({ viewer, mission, canvas, statusEl, elevEl, terrainEl, clearEl }) {
    this.viewer = viewer;
    this.mission = mission;
    this.canvas = canvas;
    this.ctx = canvas?.getContext("2d") || null;
    this.statusEl = statusEl;
    this.elevEl = elevEl;
    this.terrainEl = terrainEl;
    this.clearEl = clearEl;

    this.observer = null;
    this.inv = null;
    this.terrain = null;
    this.traj = [];
    this.clearTime = null;
    this.maxDist = 45000;
    this.padDist = 0;
    this.ready = false;
    this._token = 0;
    this._lastDraw = 0;
    this._point = new Cesium.Cartesian3();
  }

  setObserver(lon, lat, groundHeight) {
    const ground = Number.isFinite(groundHeight) ? groundHeight : 0;
    this.observer = { lon, lat, ground };
    const eye = Cesium.Cartesian3.fromDegrees(lon, lat, ground + EYE);
    this.eye = eye;
    const enu = Cesium.Transforms.eastNorthUpToFixedFrame(eye);
    this.inv = Cesium.Matrix4.inverse(enu, new Cesium.Matrix4());

    const pad = this._project(this.mission.pad.position);
    this.padDist = pad.d;
    this.maxDist = Math.min(160000, Math.max(45000, pad.d * 1.6));

    this.terrain = null;
    this.ready = false;
    this.clearTime = null;
    this._prepareTrajectory();
    const token = ++this._token;
    this._sampleTerrain(token);
  }

  /* ------------------------------------------------------------- geometry */
  _project(cartesian) {
    const local = Cesium.Matrix4.multiplyByPoint(this.inv, cartesian, this._point);
    // local.z already falls away with Earth curvature; +EYE gives height above
    // the observer's own ground level.
    return { d: Math.hypot(local.x, local.y), h: local.z + EYE };
  }

  _prepareTrajectory() {
    const points = [];
    const end = Math.min(620, Math.max(90, this.mission.orbitTime || 350));
    for (let t = 0; t <= end; t += 1) {
      const p = this._project(this.mission.sampleAt(t).pos);
      points.push({ t, d: p.d, h: p.h });
    }
    this.traj = points;
  }

  async _sampleTerrain(token) {
    const bearing = this._bearingToPad();
    const lat1 = Cesium.Math.toRadians(this.observer.lat);
    const lon1 = Cesium.Math.toRadians(this.observer.lon);
    const dists = [];
    const cartos = [];
    for (let i = 0; i < SAMPLE_COUNT; i++) {
      const d = (i / (SAMPLE_COUNT - 1)) * this.maxDist;
      const ang = d / R_EARTH;
      const lat2 = Math.asin(
        Math.sin(lat1) * Math.cos(ang) + Math.cos(lat1) * Math.sin(ang) * Math.cos(bearing)
      );
      const lon2 = lon1 + Math.atan2(
        Math.sin(bearing) * Math.sin(ang) * Math.cos(lat1),
        Math.cos(ang) - Math.sin(lat1) * Math.sin(lat2)
      );
      dists.push(d);
      cartos.push(Cesium.Cartographic.fromRadians(lon2, lat2));
    }

    let heights = null;
    try {
      // level 13 (~20 m per sample) is plenty for the silhouette and avoids
      // pulling the full level-15 tile set across a 100 km transect.
      heights = await Cesium.sampleTerrain(this.viewer.terrainProvider, 13, cartos);
    } catch {}
    if (token !== this._token) return;

    this.terrain = dists.map((d, i) => {
      const h = heights?.[i]?.height;
      const above = Number.isFinite(h) ? h - this.observer.ground : 0;
      // flatten the profile onto the observer's tangent plane
      return { d, h: above - (d * d) / (2 * R_EARTH) };
    });
    this._computeClearTime();
    this.ready = true;
    this._lastDraw = 0;
    this.update(this._lastT ?? 0);
  }

  _bearingToPad() {
    const local = Cesium.Matrix4.multiplyByPoint(this.inv, this.mission.pad.position, this._point);
    if (Math.hypot(local.x, local.y) < 200) {
      // standing on the pad: fall back to the launch azimuth
      return Cesium.Math.toRadians(this.mission.azimuth ?? 90);
    }
    return Math.atan2(local.x, local.y);
  }

  _angle(h, d) {
    return Math.atan2(h - EYE, Math.max(d, 1));
  }

  _terrainAngleAt(d) {
    if (!this.terrain?.length) return -Math.PI / 2;
    let best = -Math.PI / 2;
    for (const p of this.terrain) {
      if (p.d > d) break;
      const a = this._angle(p.h, p.d);
      if (a > best) best = a;
    }
    return best;
  }

  _isClear(d, h) {
    return this._angle(h, d) > this._terrainAngleAt(Math.min(d, this.maxDist)) + MARGIN;
  }

  _computeClearTime() {
    this.clearTime = null;
    const end = Math.min(600, this.traj[this.traj.length - 1]?.t ?? 0);
    for (let t = 0; t <= end; t += 0.5) {
      const p = this._project(this.mission.sampleAt(t).pos);
      if (this._isClear(p.d, p.h)) {
        this.clearTime = t;
        return;
      }
    }
  }

  /* ---------------------------------------------------------------- frame */
  update(t) {
    if (!this.observer || !this.ctx) return;
    this._lastT = t;
    const now = performance.now();
    if (now - this._lastDraw < (this.ready ? 60 : 160)) return;
    this._lastDraw = now;
    this._draw(t);
  }

  _draw(t) {
    const canvas = this.canvas;
    const ctx = this.ctx;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.round(rect.width);
    const H = Math.round(rect.height);
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    const left = 34;
    const right = 10;
    const top = 12;
    const bottom = 22;
    const plotW = Math.max(10, W - left - right);
    const plotH = Math.max(10, H - top - bottom);
    const xOf = (d) => left + (Math.min(d, this.maxDist) / this.maxDist) * plotW;

    // vertical scale: 0–2 km gets the bottom 44% so terrain stays readable,
    // the remaining altitude is compressed above the break.
    let hMax = 2500;
    for (const p of this.traj) {
      if (p.d <= this.maxDist) hMax = Math.max(hMax, p.h);
    }
    if (this.terrain) {
      for (const p of this.terrain) hMax = Math.max(hMax, p.h);
    }
    const yMax = Math.max(8000, niceCeil(hMax * 1.12));
    const BREAK = 2000;
    const bottomFrac = 0.44;
    const yBreak = top + plotH * (1 - bottomFrac);
    const yOf = (h) => {
      const v = Math.max(0, h);
      if (v <= BREAK) return top + plotH - (v / BREAK) * (plotH * bottomFrac);
      return yBreak - ((Math.min(v, yMax) - BREAK) / Math.max(1, yMax - BREAK)) * (plotH * (1 - bottomFrac));
    };

    // ---- grid
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(150, 185, 205, 0.11)";
    ctx.beginPath();
    const xStep = niceStep(this.maxDist / 4);
    for (let d = 0; d <= this.maxDist + 1; d += xStep) {
      const x = xOf(d);
      ctx.moveTo(x, top);
      ctx.lineTo(x, top + plotH);
    }
    const yStep = niceStep((yMax - BREAK) / 2.6);
    const yTicks = [0, 1000, 2000];
    for (let h = BREAK + yStep; h <= yMax; h += yStep) yTicks.push(h);
    for (const h of yTicks) {
      const y = yOf(h);
      ctx.moveTo(left, y);
      ctx.lineTo(left + plotW, y);
    }
    ctx.stroke();

    // ---- axes labels
    ctx.fillStyle = "rgba(124, 147, 162, 0.9)";
    ctx.font = FONT_MONO;
    ctx.textBaseline = "top";
    ctx.textAlign = "center";
    for (let d = 0; d <= this.maxDist + 1; d += xStep) {
      ctx.fillText(`${Math.round(d / 1000)}`, xOf(d), top + plotH + 5);
    }
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const h of yTicks) {
      const label = h === 0 ? "0" : h >= 1000 ? `${Math.round(h / 1000)}km` : `${h}m`;
      ctx.fillText(label, left - 5, yOf(h));
    }
    ctx.textAlign = "left";
    ctx.fillText("km", left + plotW - 8, top + plotH + 5);

    // ---- terrain silhouette
    if (this.terrain) {
      const grad = ctx.createLinearGradient(0, yBreak, 0, top + plotH);
      grad.addColorStop(0, "rgba(255, 178, 90, 0.34)");
      grad.addColorStop(1, "rgba(255, 178, 90, 0.04)");
      ctx.beginPath();
      ctx.moveTo(xOf(0), yOf(0));
      for (const p of this.terrain) ctx.lineTo(xOf(p.d), yOf(p.h));
      ctx.lineTo(xOf(this.maxDist), yOf(0));
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.beginPath();
      for (let i = 0; i < this.terrain.length; i++) {
        const p = this.terrain[i];
        if (i === 0) ctx.moveTo(xOf(p.d), yOf(p.h));
        else ctx.lineTo(xOf(p.d), yOf(p.h));
      }
      ctx.strokeStyle = "rgba(255, 178, 90, 0.75)";
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // ---- projected ascent
    ctx.beginPath();
    let started = false;
    for (const p of this.traj) {
      if (p.d > this.maxDist) break;
      if (!started) { ctx.moveTo(xOf(p.d), yOf(p.h)); started = true; }
      else ctx.lineTo(xOf(p.d), yOf(p.h));
    }
    if (started) {
      ctx.strokeStyle = "rgba(111, 214, 242, 0.9)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // ---- current line of sight
    const sample = this.mission.sampleAt(t);
    const cur = this._project(sample.pos);
    const terrainAngle = this.ready ? this._terrainAngleAt(Math.min(cur.d, this.maxDist)) : -Math.PI / 2;
    const losAngle = this._angle(cur.h, cur.d);
    const blocked = t >= 0 && this.ready && losAngle <= terrainAngle + MARGIN;
    const beyond = cur.d > this.maxDist;
    const lineD = Math.min(cur.d, this.maxDist);
    const lineH = beyond ? cur.h * (this.maxDist / Math.max(cur.d, 1)) : cur.h;

    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = blocked ? "rgba(255, 106, 82, 0.9)" : "rgba(111, 214, 242, 0.85)";
    ctx.beginPath();
    ctx.moveTo(xOf(0), yOf(0));
    ctx.lineTo(xOf(lineD), yOf(lineH));
    ctx.stroke();
    ctx.restore();

    // ---- marker where terrain stops blocking
    if (this.ready && this.clearTime != null) {
      const cs = this.mission.sampleAt(this.clearTime);
      const cp = this._project(cs.pos);
      const cx = xOf(cp.d);
      const cy = yOf(cp.h);
      ctx.save();
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = "rgba(255, 178, 90, 0.55)";
      ctx.beginPath();
      ctx.moveTo(cx, top);
      ctx.lineTo(cx, top + plotH);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = "#ffb25a";
      ctx.fillRect(-3.4, -3.4, 6.8, 6.8);
      ctx.restore();

      const label = `地形遮挡结束 T+${this.clearTime.toFixed(1)}s`;
      ctx.font = FONT_MONO;
      const tw = ctx.measureText(label).width;
      const lx = Math.min(Math.max(cx, left + tw / 2 + 4), left + plotW - tw / 2 - 4);
      ctx.fillStyle = "rgba(6, 12, 18, 0.82)";
      ctx.fillRect(lx - tw / 2 - 5, top + 1, tw + 10, 15);
      ctx.fillStyle = "#ffcf9a";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, lx, top + 9);
    }

    // ---- observer and rocket markers
    ctx.beginPath();
    ctx.arc(xOf(0), yOf(0), 3, 0, Math.PI * 2);
    ctx.fillStyle = "#e7eef4";
    ctx.fill();

    if (!beyond) {
      ctx.beginPath();
      ctx.arc(xOf(cur.d), yOf(cur.h), 4, 0, Math.PI * 2);
      ctx.fillStyle = blocked ? "#ff6a52" : "#6fd6f2";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(xOf(cur.d), yOf(cur.h), 7, 0, Math.PI * 2);
      ctx.strokeStyle = blocked ? "rgba(255,106,82,0.45)" : "rgba(111,214,242,0.4)";
      ctx.lineWidth = 1;
      ctx.stroke();
    } else {
      const y = yOf(cur.h);
      ctx.beginPath();
      ctx.moveTo(left + plotW - 1, y);
      ctx.lineTo(left + plotW - 9, y - 5);
      ctx.lineTo(left + plotW - 9, y + 5);
      ctx.closePath();
      ctx.fillStyle = "#6fd6f2";
      ctx.fill();
      ctx.font = FONT_MONO;
      ctx.fillStyle = "rgba(111, 214, 242, 0.85)";
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      ctx.fillText(`${(cur.d / 1000).toFixed(0)} km`, left + plotW - 10, y - 6);
    }

    // ---- readouts
    const deg = (rad) => `${(rad * 180) / Math.PI >= 0 ? "+" : "−"}${Math.abs((rad * 180) / Math.PI).toFixed(2)}°`;
    if (this.elevEl) this.elevEl.textContent = this.ready ? deg(losAngle) : "—";
    if (this.terrainEl) this.terrainEl.textContent = this.ready ? deg(terrainAngle) : "—";
    if (this.clearEl) {
      this.clearEl.textContent = !this.ready
        ? "采样中"
        : this.clearTime == null
          ? "全程遮挡"
          : `T+${this.clearTime.toFixed(1)}s`;
    }
    if (this.statusEl) {
      let text = "地形采样中…";
      let cls = "pc-status";
      if (this.ready) {
        if (t < 0) text = "倒计时 · 待起飞";
        else if (blocked) { text = "视线被地形遮挡"; cls += " blocked"; }
        else { text = "视线通畅"; cls += " clear"; }
      }
      this.statusEl.textContent = text;
      this.statusEl.className = cls;
    }
  }
}
