/* GPU atmospheric scattering sky rendered behind the Cesium canvas. */

const VERT = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;

out vec4 outColor;

uniform vec3  uCamPos;
uniform vec3  uCamRight;
uniform vec3  uCamUp;
uniform vec3  uCamFwd;
uniform vec3  uSunDir;
uniform vec2  uResolution;
uniform float uTanY;
uniform float uAspect;
uniform float uTime;
uniform float uExposure;

const float PI      = 3.141592653589793;
const float R_PLANET = 6371000.0;
const float R_ATMO   = 6471000.0;
const float H_RAY    = 8000.0;
const float H_MIE    = 1200.0;
const vec3  B_RAY    = vec3(5.8e-6, 13.5e-6, 33.1e-6);
const float B_MIE    = 21.0e-6;
const float SUN_I    = 24.0;

vec2 raySphere(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r * r;
  float d = b * b - c;
  if (d < 0.0) return vec2(-1.0);
  d = sqrt(d);
  return vec2(-b - d, -b + d);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

void main() {
  vec2 uv = (gl_FragCoord.xy / uResolution) * 2.0 - 1.0;
  vec3 rd = normalize(uCamFwd + uCamRight * (uv.x * uTanY * uAspect) + uCamUp * (uv.y * uTanY));

  float camR = length(uCamPos);
  float camH = max(camR - R_PLANET, 0.0);

  vec2 ta = raySphere(uCamPos, rd, R_ATMO);
  vec2 tp = raySphere(uCamPos, rd, R_PLANET);

  float tStart = 0.0;
  float tEnd = ta.y;
  if (camH > 100000.0 && ta.x > 0.0) tStart = ta.x;
  if (tEnd < 0.0) tEnd = 0.0;
  if (tp.x > 0.0) tEnd = min(tEnd, tp.x);
  if (tEnd < tStart) tEnd = tStart;

  float mu = dot(rd, uSunDir);
  float phaseR = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
  float g = 0.76;
  float phaseM = 3.0 / (8.0 * PI) *
      ((1.0 - g * g) * (1.0 + mu * mu)) /
      ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));

  vec3 sumR = vec3(0.0);
  vec3 sumM = vec3(0.0);
  float odR = 0.0;
  float odM = 0.0;

  if (tEnd > tStart) {
    const int N = 12;
    float ds = (tEnd - tStart) / float(N);
    for (int i = 0; i < N; i++) {
      vec3 p = uCamPos + rd * (tStart + ds * (float(i) + 0.5));
      float alt = max(length(p) - R_PLANET, 0.0);
      float hr = exp(-alt / H_RAY);
      float hm = exp(-alt / H_MIE);
      odR += hr * ds;
      odM += hm * ds;

      float lr = 0.0;
      float lm = 0.0;
      vec2 tpSun = raySphere(p, uSunDir, R_PLANET);
      // sample is in the planet's shadow: no direct sunlight to scatter
      float sunlit = tpSun.x > 0.0 ? 0.0 : 1.0;
      if (sunlit > 0.0) {
        vec2 tsa = raySphere(p, uSunDir, R_ATMO);
        float lmax = max(tsa.y, 0.0);
        float lds = lmax / 4.0;
        for (int j = 0; j < 4; j++) {
          vec3 q = p + uSunDir * (lds * (float(j) + 0.5));
          float qa = max(length(q) - R_PLANET, 0.0);
          lr += exp(-qa / H_RAY) * lds;
          lm += exp(-qa / H_MIE) * lds;
        }
      }

      vec3 att = exp(-(B_RAY * (odR + lr) + vec3(B_MIE * 1.1) * (odM + lm)));
      sumR += hr * att * ds * sunlit;
      sumM += hm * att * ds * sunlit;
    }
  }

  vec3 color = SUN_I * (sumR * B_RAY * phaseR + sumM * B_MIE * phaseM);

  // ---- sun disk & limb glow
  vec3 planetUp = normalize(uCamPos);
  float sunElev = dot(uSunDir, planetUp);
  vec3 sunTint = mix(vec3(1.0, 0.42, 0.16), vec3(1.0, 0.96, 0.9),
                     smoothstep(-0.035, 0.28, sunElev));
  vec2 tSun = raySphere(uCamPos, uSunDir, R_PLANET);
  float sunVis = tSun.x > 0.0 ? 0.0 : 1.0;
  float ang = acos(clamp(mu, -1.0, 1.0));
  float disk = 1.0 - smoothstep(0.0042, 0.0053, ang);
  color += sunTint * disk * 55.0 * sunVis;
  color += sunTint * 0.5 * exp(-ang * 62.0) * sunVis;

  // ---- star field (direction hashed, so no equirect stretching)
  float lum = dot(color, vec3(0.2126, 0.7152, 0.0722));
  float night = smoothstep(0.022, 0.0015, lum);
  if (night > 0.001) {
    vec3 cell = floor(rd * 320.0);
    float h = hash13(cell);
    if (h > 0.9955) {
      vec3 f = fract(rd * 320.0) - 0.5;
      float d = length(f);
      float mag = (h - 0.9955) / 0.0045;
      float star = smoothstep(0.42, 0.0, d) * (0.35 + mag * mag * 1.4);
      vec3 tint = mix(vec3(0.72, 0.82, 1.0), vec3(1.0, 0.88, 0.72), hash13(cell + 7.3));
      color += tint * star * night * 1.25;
    }
  }

  // ---- exposure + filmic shoulder
  color *= uExposure;
  color = vec3(1.0) - exp(-color);
  color = pow(max(color, 0.0), vec3(1.0 / 2.2));

  float dither = (hash12(gl_FragCoord.xy + uTime) - 0.5) / 255.0;
  outColor = vec4(color + dither, 1.0);
}`;

export class SkyRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
    });
    if (!this.gl) {
      this.failed = true;
      console.warn("[sky] WebGL2 context unavailable, falling back to Cesium atmosphere");
      return;
    }

    const gl = this.gl;
    const vs = gl.createShader(gl.VERTEX_SHADER);
    gl.shaderSource(vs, VERT);
    gl.compileShader(vs);
    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(fs, FRAG);
    gl.compileShader(fs);
    if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      console.error(gl.getShaderInfoLog(fs));
      throw new Error("Atmosphere shader failed to compile");
    }
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error(gl.getProgramInfoLog(prog));
      throw new Error("Atmosphere shader failed to link");
    }
    this.program = prog;
    gl.useProgram(prog);
    this.uniforms = {};
    for (const name of [
      "uCamPos", "uCamRight", "uCamUp", "uCamFwd", "uSunDir", "uResolution",
      "uTanY", "uAspect", "uTime", "uExposure",
    ]) {
      this.uniforms[name] = gl.getUniformLocation(prog, name);
    }
    this.dpr = 1;
    this.resize(window.innerWidth, window.innerHeight);
  }

  resize(width, height) {
    if (this.failed) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(1, Math.floor(width * this.dpr));
    const h = Math.max(1, Math.floor(height * this.dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.width = w;
    this.height = h;
    this.gl.viewport(0, 0, w, h);
  }

  render({ position, right, up, direction, fovy, aspect, sunDir, exposure, time }) {
    if (this.failed) return;
    const gl = this.gl;
    const u = this.uniforms;
    gl.useProgram(this.program);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.uniform3f(u.uCamPos, position.x, position.y, position.z);
    gl.uniform3f(u.uCamRight, right.x, right.y, right.z);
    gl.uniform3f(u.uCamUp, up.x, up.y, up.z);
    gl.uniform3f(u.uCamFwd, direction.x, direction.y, direction.z);
    gl.uniform3f(u.uSunDir, sunDir.x, sunDir.y, sunDir.z);
    gl.uniform2f(u.uResolution, this.width, this.height);
    gl.uniform1f(u.uTanY, Math.tan(fovy * 0.5));
    gl.uniform1f(u.uAspect, aspect);
    gl.uniform1f(u.uTime, time % 1000);
    gl.uniform1f(u.uExposure, exposure);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
