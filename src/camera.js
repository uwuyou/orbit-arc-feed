/* Cinematic camera rig: pad, tracking, chase, onboard and free orbit. */
import { MISSION } from "./config.js";

const scratch = () => ({
  pos: new Cesium.Cartesian3(),
  dir: new Cesium.Cartesian3(),
  up: new Cesium.Cartesian3(),
});

export class CameraDirector {
  constructor(viewer, mission) {
    this.viewer = viewer;
    this.camera = viewer.camera;
    this.mission = mission;
    this.mode = "auto";
    this.snapNext = true;
    this.current = { pos: new Cesium.Cartesian3(), dir: new Cesium.Cartesian3(), up: new Cesium.Cartesian3(), fov: 0.9 };
    this.desired = { pos: new Cesium.Cartesian3(), dir: new Cesium.Cartesian3(), up: new Cesium.Cartesian3(), fov: 0.9 };
    this.shake = 0;
    this.freeEnabled = false;
    this.bindUserRelease();
  }

  /* 任何视角下只要用户拖动 / 缩放画面，就把相机控制权交给用户 */
  bindUserRelease() {
    const canvas = this.viewer.canvas;
    const release = () => this.releaseToFree();
    for (const type of ["pointerdown", "touchstart", "wheel"]) {
      canvas.addEventListener(type, release, { capture: true, passive: true });
    }
  }

  releaseToFree() {
    if (this.mode === "free") return;
    this.setMode("free");
    document.dispatchEvent(new CustomEvent("camera:free"));
  }

  setMode(mode) {
    this.mode = mode;
    this.snapNext = true;
    const free = mode === "free";
    this.sceneController().enableInputs = free;
    if (!free) this.viewer.scene.screenSpaceCameraController.enableInputs = false;
  }

  sceneController() {
    return this.viewer.scene.screenSpaceCameraController;
  }

  effectiveMode(t) {
    if (this.mode !== "auto") return this.mode;
    if (t < 7) return "tower";
    if (t < 26) return "track";
    if (t < (MISSION.stageSep || 158) + 55) return "chase";
    return "onboard";
  }

  update(t, dt, vehicle) {
    const mode = this.effectiveMode(t);
    if (mode === "free") {
      this.sceneController().enableInputs = true;
      return;
    }
    this.sceneController().enableInputs = false;

    const s = vehicle.sample;
    const b = vehicle.basis;
    if (!s || !b) return;
    const d = this.desired;
    const target = Cesium.Cartesian3.add(
      s.pos,
      Cesium.Cartesian3.multiplyByScalar(b.axis, 34, new Cesium.Cartesian3()),
      new Cesium.Cartesian3()
    );

    if (mode === "tower") {
      this.fromPadEnu(96, -218, 10, d.pos);
      d.fov = Cesium.Math.toRadians(56);
      this.lookAt(d.pos, target, b.up, d);
      this.shake = t < 12 ? 0.5 : 0.15;
    } else if (mode === "track") {
      this.fromPadEnu(360, -600, 3, d.pos);
      const dist = Cesium.Cartesian3.distance(d.pos, target);
      const aspect = this.camera.frustum.aspectRatio || 1.7;
      const vfov = 2 * Math.atan(118 / Math.max(dist, 1));
      d.fov = Cesium.Math.clamp(
        2 * Math.atan(Math.tan(vfov / 2) * aspect),
        Cesium.Math.toRadians(1.4),
        Cesium.Math.toRadians(40)
      );
      this.lookAt(d.pos, target, b.up, d);
      this.shake = t < 12 ? 0.25 : 0.03;
    } else if (mode === "chase") {
      const off = Cesium.Cartesian3.add(
        Cesium.Cartesian3.multiplyByScalar(b.side, 238, new Cesium.Cartesian3()),
        Cesium.Cartesian3.multiplyByScalar(b.other, 52, new Cesium.Cartesian3()),
        new Cesium.Cartesian3()
      );
      Cesium.Cartesian3.add(off, Cesium.Cartesian3.multiplyByScalar(b.axis, 58, new Cesium.Cartesian3()), off);
      Cesium.Cartesian3.add(s.pos, off, d.pos);
      d.fov = Cesium.Math.toRadians(52);
      this.lookAt(d.pos, target, b.up, d);
      this.shake = 0.02;
    } else if (mode === "onboard") {
      const p = Cesium.Cartesian3.add(
        s.pos,
        Cesium.Cartesian3.multiplyByScalar(b.axis, 88, new Cesium.Cartesian3()),
        new Cesium.Cartesian3()
      );
      Cesium.Cartesian3.add(p, Cesium.Cartesian3.multiplyByScalar(b.side, 4, new Cesium.Cartesian3()), p);
      d.pos = p;
      d.dir = Cesium.Cartesian3.normalize(
        Cesium.Cartesian3.add(
          Cesium.Cartesian3.multiplyByScalar(b.up, -0.6, new Cesium.Cartesian3()),
          Cesium.Cartesian3.multiplyByScalar(b.hd, 0.72, new Cesium.Cartesian3()),
          new Cesium.Cartesian3()
        ),
        new Cesium.Cartesian3()
      );
      d.up = Cesium.Cartesian3.clone(b.axis);
      d.fov = Cesium.Math.toRadians(68);
      this.shake = 0;
    }

    // smooth
    const k = this.snapNext ? 1 : 1 - Math.exp(-dt * 3.2);
    Cesium.Cartesian3.lerp(this.current.pos, d.pos, k, this.current.pos);
    Cesium.Cartesian3.lerp(this.current.dir, d.dir, k, this.current.dir);
    Cesium.Cartesian3.normalize(this.current.dir, this.current.dir);
    Cesium.Cartesian3.lerp(this.current.up, d.up, k, this.current.up);
    Cesium.Cartesian3.normalize(this.current.up, this.current.up);
    this.current.fov += (d.fov - this.current.fov) * k;
    this.snapNext = false;

    // ignition shake
    if (this.shake > 0 && t > -1 && t < 16) {
      const amp = this.shake * Math.max(0, 1 - t / 16);
      const p = this.current.pos;
      p.x += (Math.random() - 0.5) * amp;
      p.y += (Math.random() - 0.5) * amp;
      p.z += (Math.random() - 0.5) * amp;
    }

    this.camera.frustum.fov = this.current.fov;
    this.camera.setView({
      destination: this.current.pos,
      orientation: { direction: this.current.dir, up: this.current.up },
    });
  }

  fromPadEnu(east, north, up, result) {
    const pad = this.mission.pad;
    result.x = pad.position.x + pad.east.x * east + pad.north.x * north + pad.up.x * up;
    result.y = pad.position.y + pad.east.y * east + pad.north.y * north + pad.up.y * up;
    result.z = pad.position.z + pad.east.z * east + pad.north.z * north + pad.up.z * up;
    return result;
  }

  lookAt(pos, target, up, out) {
    out.dir = Cesium.Cartesian3.normalize(
      Cesium.Cartesian3.subtract(target, pos, out.dir || new Cesium.Cartesian3()),
      out.dir || new Cesium.Cartesian3()
    );
    // orthonormalise up against the view direction
    const proj = Cesium.Cartesian3.multiplyByScalar(
      out.dir,
      Cesium.Cartesian3.dot(up, out.dir),
      new Cesium.Cartesian3()
    );
    const ortho = Cesium.Cartesian3.subtract(up, proj, new Cesium.Cartesian3());
    out.up = Cesium.Cartesian3.normalize(ortho, out.up || new Cesium.Cartesian3());
  }
}
