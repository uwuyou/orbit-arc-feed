/* Site + mission constants shared across modules. */

export const SITE = {
  name: "文昌航天发射场",
  lon: 110.9512,
  lat: 19.6143,
  padHeight: 12,          // metres above ellipsoid (terrain is flattened to this)
  azimuth: 100,           // launch azimuth, degrees from north
  demoDate: "2026-12-12T10:04:00Z", // 18:04 CST
};

export const MISSION = {
  family: "cz5",          // launch-vehicle family, replaced by the selected LL2 task
  t0: -10,
  tEnd: 620,
  liftoff: 0,
  ignition: -3,
  boosterSep: 158,
  stageSep: 160,
  stage2Ignition: 162,
  maxQTime: 49,
  fairingSep: 200,
  orbit: 350,
  step: 0.1,
};

export const COLORS = {
  amber: "#ffb25a",
  cyan: "#6fd6f2",
  red: "#ff6a52",
};
