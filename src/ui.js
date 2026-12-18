/* HUD wiring: telemetry, phase sequence, timeline, camera & environment controls. */

function metString(t) {
  const sign = t < 0 ? "−" : "+";
  const a = Math.abs(t);
  const h = Math.floor(a / 3600);
  const m = Math.floor((a % 3600) / 60);
  const s = Math.floor(a % 60);
  const pad = (v) => String(v).padStart(2, "0");
  return `T${sign}${h > 0 ? pad(h) + ":" : ""}${pad(m)}:${pad(s)}`;
}

function shortPhase(t) {
  if (t < 0) return `T−${Math.abs(Math.round(t))}s`;
  const m = Math.floor(t / 60);
  const s = Math.round(t % 60);
  return `T+${m}:${String(s).padStart(2, "0")}`;
}

function fmtSpeed(v) {
  if (v >= 1000) return Math.round(v).toLocaleString("en-US");
  return Math.round(v) + " m/s";
}

export class UI {
  constructor(mission, handlers) {
    this.mission = mission;
    this.h = handlers;
    this.el = {};
    const ids = [
      "metTop", "localTime", "sunElev", "lightState", "sunState",
      "mAlt", "mVel", "mRange", "mMach", "mPitch", "mQ", "mG", "mThrust",
      "propText", "propBar1", "propBar2", "phaseList", "liveTag",
      "missionState", "tlTrack", "tlTicks", "tlProgress", "tlCurrent",
      "scrub", "eventBanner", "ebTitle", "ebSub", "btnLaunch", "btnReset",
      "camGrid", "btnAutoCam", "toggleTrail", "toggleSmoke", "toggleGrid", "toggleVoice",
      "presetRow", "timeSlider", "sunAz", "sunAlt", "shadowHeight",
      "exposureSlider", "exposureText", "loading", "loadBar", "loadSteps",
      "aboutModal", "btnAbout", "btnAboutClose", "speedGroup", "tlStart", "tlEnd",
      "simClock", "immMet", "immMeta",
    ];
    for (const id of ids) this.el[id] = document.getElementById(id);
    this.lastPhase = -1;
    this.bannerTimer = 0;
    this.buildPhases();
    this.buildTicks();
    this.bind();
  }

  buildPhases() {
    const list = this.el.phaseList;
    list.innerHTML = "";
    this.phaseItems = this.mission.phases.map((p) => {
      const li = document.createElement("li");
      li.innerHTML = `<span class="ph-time">${shortPhase(p.t)}</span><span class="ph-dot"></span><span class="ph-name">${p.name}</span>`;
      list.appendChild(li);
      return li;
    });
  }

  buildTicks() {
    const wrap = this.el.tlTicks;
    wrap.innerHTML = "";
    const t0 = -10, t1 = 620;
    const toPct = (t) => ((t - t0) / (t1 - t0)) * 100;
    for (let t = 0; t <= 600; t += 60) {
      const i = document.createElement("i");
      i.className = "major";
      i.style.left = toPct(t) + "%";
      i.innerHTML = `<span>+${t / 60}:00</span>`;
      wrap.appendChild(i);
    }
    for (const ev of this.mission.events) {
      const i = document.createElement("i");
      i.style.left = toPct(ev.t) + "%";
      i.title = ev.title;
      wrap.appendChild(i);
    }
  }

  bind() {
    const h = this.h;
    this.el.camGrid.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-cam]");
      if (!btn) return;
      h.onCamera(btn.dataset.cam);
    });
    this.el.toggleTrail.addEventListener("click", () => {
      const on = this.el.toggleTrail.getAttribute("aria-pressed") !== "true";
      this.el.toggleTrail.setAttribute("aria-pressed", String(on));
      h.onToggle("trail", on);
    });
    this.el.toggleSmoke.addEventListener("click", () => {
      const on = this.el.toggleSmoke.getAttribute("aria-pressed") !== "true";
      this.el.toggleSmoke.setAttribute("aria-pressed", String(on));
      h.onToggle("smoke", on);
    });
    this.el.toggleGrid.addEventListener("click", () => {
      const on = this.el.toggleGrid.getAttribute("aria-pressed") !== "true";
      this.el.toggleGrid.setAttribute("aria-pressed", String(on));
      h.onToggle("grid", on);
    });
    this.el.toggleVoice.addEventListener("click", () => {
      const on = this.el.toggleVoice.getAttribute("aria-pressed") !== "true";
      this.el.toggleVoice.setAttribute("aria-pressed", String(on));
      h.onToggle("voice", on);
    });
    this.el.presetRow.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-preset]");
      if (!btn) return;
      [...this.el.presetRow.children].forEach((b) => b.classList.toggle("active", b === btn));
      h.onPreset(btn.dataset.preset);
    });
    this.el.timeSlider.addEventListener("input", () => {
      [...this.el.presetRow.children].forEach((b) => b.classList.remove("active"));
      h.onTime(parseFloat(this.el.timeSlider.value));
    });
    this.el.exposureSlider.addEventListener("input", () => {
      const v = parseFloat(this.el.exposureSlider.value);
      this.el.exposureText.textContent = v.toFixed(2) + "×";
      h.onExposure(v);
    });
    this.el.scrub.addEventListener("input", () => {
      h.onScrub(parseFloat(this.el.scrub.value));
    });
    this.el.btnLaunch.addEventListener("click", () => h.onLaunch());
    this.el.btnReset.addEventListener("click", () => h.onReset());
    this.el.speedGroup.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-speed]");
      if (!btn) return;
      [...this.el.speedGroup.children].forEach((b) => b.classList.toggle("active", b === btn));
      h.onSpeed(parseFloat(btn.dataset.speed));
    });
    this.el.btnAbout.addEventListener("click", () => { this.el.aboutModal.hidden = false; });
    this.el.btnAboutClose.addEventListener("click", () => { this.el.aboutModal.hidden = true; });
    this.el.aboutModal.addEventListener("click", (e) => {
      if (e.target === this.el.aboutModal) this.el.aboutModal.hidden = true;
    });
  }

  setCameraMode(mode, auto) {
    [...this.el.camGrid.querySelectorAll(".cam-btn")].forEach((b) => {
      b.classList.toggle("active", auto ? b.dataset.cam === "auto" : b.dataset.cam === mode);
    });
  }

  setPreset(id) {
    [...this.el.presetRow.children].forEach((b) => b.classList.toggle("active", b.dataset.preset === id));
  }

  showBanner(title, sub) {
    this.el.ebTitle.textContent = title;
    this.el.ebSub.textContent = sub;
    this.el.eventBanner.classList.add("show");
    clearTimeout(this._bannerTO);
    this._bannerTO = setTimeout(() => {
      this.el.eventBanner.classList.remove("show");
    }, 2600);
  }

  setLoading(progress, stepId) {
    this.el.loadBar.style.width = Math.round(progress * 100) + "%";
    if (stepId) {
      const steps = this.el.loadSteps.querySelectorAll("li");
      steps.forEach((li) => {
        if (li.dataset.step === stepId) li.classList.add("done");
      });
    }
  }

  hideLoading() {
    this.el.loading.classList.add("hidden");
    setTimeout(() => { this.el.loading.style.display = "none"; }, 900);
  }

  update(f) {
    const s = f.sample;
    const t = f.t;
    this.el.metTop.textContent = metString(t);
    this.el.localTime.textContent = f.localClock;
    this.el.simClock.textContent = f.localClock;
    this.el.sunElev.textContent = (f.sunElev >= 0 ? "+" : "−") + Math.abs(f.sunElev).toFixed(1) + "°";
    this.el.sunAz.textContent = f.sunAz.toFixed(0) + "°";
    this.el.sunAlt.textContent = (f.sunElev >= 0 ? "+" : "−") + Math.abs(f.sunElev).toFixed(1) + "°";
    this.el.shadowHeight.textContent = f.vehicleSun > 0.55 ? "日照" : f.vehicleSun > 0.15 ? "半影" : "地影";
    this.el.lightState.textContent = f.lightState;
    this.el.sunState.classList.toggle("shadow", f.vehicleSun < 0.4);

    const altKm = s.alt / 1000;
    this.el.mAlt.textContent = altKm >= 100 ? altKm.toFixed(0) : altKm.toFixed(2);
    this.el.mVel.textContent = fmtSpeed(s.speed);
    this.el.mRange.textContent = (s.range / 1000).toFixed(1);
    this.el.mMach.textContent = (s.speed / f.soundSpeed).toFixed(2);
    this.el.mPitch.textContent = (90 - s.pitch).toFixed(1) + "°";
    this.el.mQ.textContent = (s.q / 1000).toFixed(1) + " kPa";
    const g = s.thrust > 0 ? s.thrust / (s.mass * 9.80665) : 0;
    this.el.mG.textContent = g.toFixed(2) + " g";
    this.el.mThrust.textContent = s.thrust > 0 ? (s.thrust / 1000).toFixed(0) + " kN" : "—";

    const p1 = Math.max(0, Math.min(1, s.prop1));
    const p2 = Math.max(0, Math.min(1, s.prop2));
    this.el.propBar1.style.width = (p1 * 50) + "%";
    this.el.propBar2.style.width = (p2 * 50) + "%";
    this.el.propText.textContent = Math.round(((p1 + p2) / 2) * 100) + "%";

    // phase highlight
    let active = 0;
    for (let i = 0; i < this.mission.phases.length; i++) {
      if (t >= this.mission.phases[i].t) active = i;
    }
    if (active !== this.lastPhase) {
      this.phaseItems.forEach((li, i) => {
        li.classList.toggle("active", i === active);
        li.classList.toggle("done", i < active);
      });
      this.lastPhase = active;
    }

    this.el.liveTag.textContent = f.running ? "LIVE" : f.started ? "HOLD" : "STANDBY";
    this.el.liveTag.classList.toggle("live", f.running);

    if (this.el.immMet) this.el.immMet.textContent = metString(t);
    if (this.el.immMeta) {
      this.el.immMeta.textContent = f.observer
        ? `观测点 ${f.observer.lat.toFixed(2)}°, ${f.observer.lon.toFixed(2)}° · ${f.observer.focal}mm`
        : "点击地图设置观测点";
    }

    this.el.tlCurrent.textContent = metString(t);
    const pct = ((Math.max(-10, Math.min(620, t)) + 10) / 630) * 100;
    this.el.tlProgress.style.width = pct + "%";
    if (document.activeElement !== this.el.scrub) this.el.scrub.value = String(t);

    // mission status / launch button
    let state = "待发 · TERMINAL COUNT";
    let btnText = "点火", btnSub = "LIFTOFF", cls = "";
    if (f.started && t < 0) { state = "终端倒计时 · TERMINAL COUNT"; btnText = "倒计时"; btnSub = "COUNTDOWN"; cls = "running"; }
    else if (f.started && t >= 0 && t < 350) { state = "上升段 · ASCENT"; btnText = f.running ? "飞行中" : "已暂停"; btnSub = f.running ? "IN FLIGHT" : "PAUSED"; cls = "running"; }
    else if (f.started && t >= 350) { state = "在轨飞行 · ON ORBIT"; btnText = "在轨"; btnSub = "ON ORBIT"; cls = "running"; }
    if (f.ended) { state = "任务完成 · MISSION COMPLETE"; btnText = "完成"; btnSub = "COMPLETE"; cls = "done"; }
    this.el.missionState.textContent = state;
    const lb = this.el.btnLaunch;
    lb.classList.toggle("running", cls === "running");
    lb.classList.toggle("done", cls === "done");
    lb.querySelector(".lb-text b").textContent = btnText;
    lb.querySelector(".lb-text small").textContent = btnSub;

    this.el.exposureText.textContent = f.exposure.toFixed(2) + "×";
    if (document.activeElement !== this.el.exposureSlider) this.el.exposureSlider.value = String(f.exposure);
    if (document.activeElement !== this.el.timeSlider) this.el.timeSlider.value = String(f.localHour);
  }
}
