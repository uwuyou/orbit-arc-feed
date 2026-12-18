/* 真实天气：用 Open-Meteo 的小时级预报/再分析数据驱动场景。
 * 取发射场（或机位）附近的云量、能见度、降水、风、温湿度，
 * 主时钟在两次整点之间线性插值，历史任务直接用过去若干天的数据。 */
const CACHE_MS = 40 * 60 * 1000;
const KEY = "launchsim.weather.v1";
const HOURLY = [
  "cloud_cover", "cloud_cover_low", "cloud_cover_mid", "cloud_cover_high",
  "visibility", "precipitation", "weather_code",
  "wind_speed_10m", "wind_direction_10m", "wind_speed_500hPa", "wind_direction_500hPa",
  "temperature_2m", "relative_humidity_2m",
].join(",");

const memory = new Map();

function readStore() {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function writeStore(store) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    /* 隐私模式下 sessionStorage 不可用，退回内存缓存 */
  }
}

function lerp(a, b, f) {
  return a + (b - a) * f;
}

function lerpAngle(a, b, f) {
  let d = ((b - a + 540) % 360) - 180;
  return (a + d * f + 360) % 360;
}

/* 把小时序列包装成 at(ms) 采样器。 */
function sampler(hourly) {
  const times = (hourly.time || []).map((t) => Date.parse(`${t}Z`));
  if (!times.length) return null;
  const get = (name) => hourly[name] || [];
  const at = (ms) => {
    if (ms <= times[0]) ms = times[0];
    if (ms >= times[times.length - 1]) ms = times[times.length - 1];
    let lo = 0;
    let hi = times.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= ms) lo = mid;
      else hi = mid;
    }
    const span = times[hi] - times[lo] || 1;
    const f = Math.max(0, Math.min(1, (ms - times[lo]) / span));
    const pick = (name, fallback = 0) => {
      const arr = get(name);
      const a = Number(arr[lo]);
      const b = Number(arr[hi]);
      if (name === "wind_direction_10m" || name === "wind_direction_500hPa") {
        return Number.isFinite(a) && Number.isFinite(b) ? lerpAngle(a, b, f) : fallback;
      }
      if (!Number.isFinite(a) && !Number.isFinite(b)) return fallback;
      return lerp(Number.isFinite(a) ? a : fallback, Number.isFinite(b) ? b : fallback, f);
    };
    return {
      cloudy: pick("cloud_cover") / 100,
      low: pick("cloud_cover_low") / 100,
      mid: pick("cloud_cover_mid") / 100,
      high: pick("cloud_cover_high") / 100,
      visibilityKm: Math.max(0.05, pick("visibility", 20000) / 1000),
      precip: pick("precipitation"),
      code: Math.round(pick("weather_code")),
      windMs: pick("wind_speed_10m"),
      windDeg: pick("wind_direction_10m"),
      windHighMs: pick("wind_speed_500hPa"),
      windHighDeg: pick("wind_direction_500hPa"),
      tempC: pick("temperature_2m", 20),
      humidity: pick("relative_humidity_2m", 70),
    };
  };
  return { at, from: times[0], to: times[times.length - 1] };
}

/* 返回 { at(ms), source }；失败返回 null（调用方按晴天处理）。 */
export async function fetchWeather(lat, lon, utcMs) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const now = Date.now();
  const mem = memory.get(key);
  if (mem && now - mem.stamp < CACHE_MS) return mem.value;
  const store = readStore();
  const cached = store[key];
  if (cached && now - cached.stamp < CACHE_MS) {
    const s = sampler(cached.hourly);
    if (s) {
      const value = { ...s, source: "Open-Meteo · 缓存" };
      memory.set(key, { stamp: cached.stamp, value });
      return value;
    }
  }

  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", lat.toFixed(3));
  url.searchParams.set("longitude", lon.toFixed(3));
  url.searchParams.set("hourly", HOURLY);
  url.searchParams.set("wind_speed_unit", "ms");
  url.searchParams.set("timezone", "UTC");
  url.searchParams.set("past_days", "7");
  url.searchParams.set("forecast_days", "16");
  try {
    const res = await fetch(url, { mode: "cors" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const s = sampler(json.hourly || {});
    if (!s) throw new Error("empty hourly");
    const value = { ...s, source: "Open-Meteo" };
    memory.set(key, { stamp: now, value });
    store[key] = { stamp: now, hourly: json.hourly };
    writeStore(store);
    return value;
  } catch (err) {
    console.warn("[weather] 获取失败，按晴天处理", err);
    return null;
  }
}

/* 云量 → 大气透过率（0.5…1），用于压低天空亮度与曝光。 */
export function lightFactor(w) {
  if (!w) return 1;
  const overcast = Math.pow(w.cloudy, 0.8);
  const rain = Math.min(1, w.precip / 3) * 0.12;
  return Math.max(0.42, 1 - 0.42 * overcast - rain);
}

/* 能见度 → Cesium 雾密度。 */
export function fogDensity(w) {
  const visM = Math.max(600, (w?.visibilityKm ?? 20) * 1000);
  return Math.min(1.3e-4, Math.max(9e-6, 2.2e-5 * (20000 / visM)));
}
