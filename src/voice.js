/* Mission-control voice announcements through the browser speech engine. */

const CN_NUM = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];

const EVENT_LINES = {
  pitch: "程序转弯",
  maxq: "通过最大动压",
  boosterSep: "助推器分离",
  stageSep: "一二级分离",
  stage2: "二级发动机点火",
  fairing: "整流罩分离",
  orbit: "载荷入轨",
};

export class VoiceAnnouncer {
  constructor() {
    this.supported = typeof window !== "undefined" && "speechSynthesis" in window;
    this.enabled = true;
    this.voice = null;
    this.lastSecond = null;
    this.history = [];
    this._current = null;
    if (this.supported) {
      this.pickVoice();
      window.speechSynthesis.onvoiceschanged = () => this.pickVoice();
    }
  }

  pickVoice() {
    try {
      const voices = window.speechSynthesis.getVoices() || [];
      this.voice =
        voices.find((v) => /^zh[-_]CN/i.test(v.lang)) ||
        voices.find((v) => /^zh/i.test(v.lang)) ||
        null;
    } catch {
      this.voice = null;
    }
  }

  /** Must be called from a user gesture so the browser allows speech. */
  unlock() {
    if (!this.supported) return;
    try {
      const u = new SpeechSynthesisUtterance(" ");
      u.volume = 0;
      window.speechSynthesis.speak(u);
    } catch {}
  }

  setEnabled(on) {
    this.enabled = !!on;
    if (!this.enabled) this.cancel();
    else this.say("语音播报已开启");
  }

  cancel() {
    this.lastSecond = null;
    if (!this.supported) return;
    try {
      window.speechSynthesis.cancel();
    } catch {}
  }

  reset() {
    this.cancel();
  }

  say(text) {
    if (!text) return;
    this.history.push(text);
    if (this.history.length > 32) this.history.shift();
    if (!this.supported || !this.enabled) return;
    try {
      const synth = window.speechSynthesis;
      if (synth.speaking || synth.pending) synth.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "zh-CN";
      if (this.voice) u.voice = this.voice;
      u.rate = 1.02;
      u.pitch = 0.92;
      u.volume = 1;
      this._current = u;
      synth.speak(u);
    } catch {}
  }

  /** Per-frame countdown scheduler, driven by mission elapsed time. */
  update(t, running) {
    if (!running) return;
    if (t >= 0 && t < 1.2) {
      if (this.lastSecond !== 0) {
        this.lastSecond = 0;
        this.say("起飞");
      }
      return;
    }
    if (t < -10 || t >= 1.2) return;
    const sec = Math.floor(t); // -10 … -1
    if (sec === this.lastSecond) return;
    this.lastSecond = sec;
    if (sec === -10) this.say("倒计时，十秒");
    else if (sec === -3) this.say("点火");
    else {
      const n = Math.abs(sec);
      if (n >= 1 && n <= 9) this.say(CN_NUM[n]);
    }
  }

  /** Callouts for flight events; ignition/liftoff belong to the countdown. */
  event(id, title) {
    if (id === "ignition" || id === "liftoff") return;
    const line = EVENT_LINES[id] || (title ? String(title) : "");
    if (line) this.say(line);
  }
}
