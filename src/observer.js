/* Fixed ground observer: click a point, watch the ascent from there, with
 * switchable photographic focal lengths (vertical FOV from a 36x24 frame). */
export class Observer {
  constructor(viewer, mission, vehicle, director, metaEl) {
    this.viewer = viewer;
    this.mission = mission;
    this.vehicle = vehicle;
    this.director = director;
    this.metaEl = metaEl;
    this.active = false;
    this.pos = null;
    this.up = null;
    this.focal = 50;
    this.lat = 0;
    this.lon = 0;
    this.baseFov = viewer.camera.frustum.fov || Cesium.Math.toRadians(60);
    this._lastMeta = 0;
  }

  get lens() {
    return this.focal;
  }

  setFocal(mm) {
    this.focal = mm;
    if (this.active) this.viewer.camera.frustum.fov = Cesium.Math.toRadians(this.fovDeg(mm));
  }

  fovDeg(mm) {
    return (2 * Math.atan(12 / mm) * 180) / Math.PI;
  }

  async enter(lon, lat, height) {
    const token = (this._token || 0) + 1;
    this._token = token;
    let ground = height || 0;
    try {
      const [sampled] = await Cesium.sampleTerrainMostDetailed(
        this.viewer.terrainProvider,
        [Cesium.Cartographic.fromDegrees(lon, lat)]
      );
      if (Number.isFinite(sampled?.height)) ground = sampled.height;
    } catch {}
    if (token !== this._token) return false;

    const eye = Cesium.Cartesian3.fromDegrees(lon, lat, ground + 2);
    this.pos = eye;
    this.lat = lat;
    this.lon = lon;
    this.ground = ground;

    const enu = Cesium.Transforms.eastNorthUpToFixedFrame(eye);
    const up4 = Cesium.Matrix4.getColumn(enu, 2, new Cesium.Cartesian4());
    this.up = new Cesium.Cartesian3(up4.x, up4.y, up4.z);

    const target = this.mission.sampleAt(0).pos;
    const dir = Cesium.Cartesian3.normalize(
      Cesium.Cartesian3.subtract(target, eye, new Cesium.Cartesian3()),
      new Cesium.Cartesian3()
    );
    this.active = false;
    this.viewer.camera.flyTo({
      destination: eye,
      orientation: { direction: dir, up: this.up },
      duration: 1.7,
      complete: () => {
        this.active = true;
        this.viewer.camera.frustum.fov = Cesium.Math.toRadians(this.fovDeg(this.focal));
      },
    });
    return true;
  }

  deactivate() {
    if (!this.active) return;
    this.active = false;
    this.viewer.camera.frustum.fov = this.baseFov;
  }

  update(t) {
    if (!this.pos) return;
    if (this.director.mode !== "free") {
      this.deactivate();
      return;
    }
    if (!this.active) return;

    const target = this.mission.sampleAt(t).pos;
    const dir = Cesium.Cartesian3.normalize(
      Cesium.Cartesian3.subtract(target, this.pos, new Cesium.Cartesian3()),
      new Cesium.Cartesian3()
    );
    this.viewer.camera.setView({
      destination: this.pos,
      orientation: { direction: dir, up: this.up },
    });
    this.viewer.camera.frustum.fov = Cesium.Math.toRadians(this.fovDeg(this.focal));
    this.telemetry(target, dir);
  }

  telemetry(target, dir) {
    const now = performance.now();
    if (now - this._lastMeta < 240 || !this.metaEl) return;
    this._lastMeta = now;
    const slant = Cesium.Cartesian3.distance(this.pos, target) / 1000;
    const elev = (Math.asin(Cesium.Math.clamp(Cesium.Cartesian3.dot(dir, this.up), -1, 1)) * 180) / Math.PI;
    this.metaEl.textContent =
      `距箭体 ${slant.toFixed(1)} km · 仰角 ${elev.toFixed(1)}° · ${this.lat.toFixed(2)}°, ${this.lon.toFixed(2)}° · ${this.focal}mm`;
  }
}
