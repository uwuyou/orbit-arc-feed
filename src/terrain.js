/* Terrain + imagery.
 * The globe uses Cesium's own terrain provider: the built-in ellipsoid surface
 * loads instantly and needs no tiles. Supplying a Cesium ion token (via
 * window.CESIUM_ION_TOKEN before this module runs, or localStorage
 * "cesium.ionToken") switches to streamed Cesium World Terrain instead. */

const ionToken = () => {
  try {
    return globalThis.CESIUM_ION_TOKEN || localStorage.getItem("cesium.ionToken") || "";
  } catch {
    return globalThis.CESIUM_ION_TOKEN || "";
  }
};

export async function createTerrainProvider() {
  const token = ionToken();
  if (token) {
    try {
      Cesium.Ion.defaultAccessToken = token;
      return await Cesium.createWorldTerrainAsync({
        requestWaterMask: false,
        requestVertexNormals: false,
      });
    } catch (err) {
      console.warn("[terrain] Cesium World Terrain 不可用，回退内置椭球地形", err);
    }
  }
  return new Cesium.EllipsoidTerrainProvider();
}

export async function createImageryProvider() {
  const token = ionToken();
  if (token) {
    Cesium.Ion.defaultAccessToken = token;
    // Cesium ion · Bing Maps Aerial with Labels：亚米级影像 + 国界/地名标注，
    // 与 Cesium 默认底图一致的清晰观感
    try {
      return await Cesium.IonImageryProvider.fromAssetId(3);
    } catch (err) {
      console.warn("[terrain] Cesium Bing 带标注影像不可用，回退纯影像", err);
      try {
        return await Cesium.IonImageryProvider.fromAssetId(2);
      } catch (err2) {
        console.warn("[terrain] Cesium Bing 影像不可用，回退 Sentinel-2", err2);
        try {
          return await Cesium.IonImageryProvider.fromAssetId(3954);
        } catch (err3) {
          console.warn("[terrain] Cesium ion 影像不可用，回退 Esri", err3);
        }
      }
    }
  }
  return new Cesium.UrlTemplateImageryProvider({
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    tilingScheme: new Cesium.WebMercatorTilingScheme(),
    minimumLevel: 0,
    maximumLevel: 19,
    credit: new Cesium.Credit("Esri · World Imagery"),
  });
}

/** Sample the chosen terrain at the pad so the launcher sits on the ground. */
const padHeightCache = new Map();

export async function resolvePadHeight(terrainProvider, lon, lat) {
  const key = `${lon.toFixed(3)},${lat.toFixed(3)}`;
  if (padHeightCache.has(key)) return padHeightCache.get(key);
  const promise = (async () => {
    try {
      const [sampled] = await Cesium.sampleTerrain(
        terrainProvider,
        14,
        [Cesium.Cartographic.fromDegrees(lon, lat)]
      );
      if (Number.isFinite(sampled?.height)) {
        return Math.max(0.5, Math.round(sampled.height * 10) / 10);
      }
    } catch {}
    return 0.5;
  })();
  padHeightCache.set(key, promise);
  return promise;
}
