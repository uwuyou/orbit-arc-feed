/* 晨昏带：以太阳直射点为中心、角半径 90°（太阳高度角 0°）到 108°（−18°）的
 * 球面圆环。整条带是一次性生成的半透明网格，随时间只做绕地轴旋转，
 * 因此不需要每帧重建几何。 */
import { sunSubpoint } from "./missions.js?v=11";

const RINGS = 14;
const SEGMENTS = 240;
const INNER = 90; // 太阳高度角 0°
const OUTER = 108; // 太阳高度角 −18°

let textureUrl = "";

function bandTexture() {
  if (textureUrl) return textureUrl;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 4;
  const ctx = canvas.getContext("2d");
  const grad = ctx.createLinearGradient(0, 0, 256, 0);
  grad.addColorStop(0.0, "rgba(255, 178, 104, 0.03)");
  grad.addColorStop(0.12, "rgba(255, 150, 104, 0.15)");
  grad.addColorStop(0.3, "rgba(236, 132, 158, 0.23)");
  grad.addColorStop(0.52, "rgba(156, 130, 216, 0.27)");
  grad.addColorStop(0.74, "rgba(96, 106, 198, 0.21)");
  grad.addColorStop(0.9, "rgba(56, 66, 146, 0.1)");
  grad.addColorStop(1.0, "rgba(32, 38, 96, 0.02)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 4);
  textureUrl = canvas.toDataURL("image/png");
  return textureUrl;
}

function destination(latDeg, lonDeg, bearingDeg, angleDeg) {
  const rad = Math.PI / 180;
  const phi1 = latDeg * rad;
  const lam1 = lonDeg * rad;
  const ang = angleDeg * rad;
  const az = bearingDeg * rad;
  const sinPhi2 = Math.sin(phi1) * Math.cos(ang) + Math.cos(phi1) * Math.sin(ang) * Math.cos(az);
  const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
  const lam2 = lam1 + Math.atan2(
    Math.sin(az) * Math.sin(ang) * Math.cos(phi1),
    Math.cos(ang) - Math.sin(phi1) * Math.sin(phi2)
  );
  return [(lam2 * 180) / Math.PI, (phi2 * 180) / Math.PI];
}

function buildGeometry(centerLat, centerLon) {
  const count = (RINGS + 1) * (SEGMENTS + 1);
  const lonLat = new Array(count * 2);
  const st = new Float32Array(count * 2);
  for (let i = 0; i <= RINGS; i++) {
    const radius = INNER + ((OUTER - INNER) * i) / RINGS;
    for (let j = 0; j <= SEGMENTS; j++) {
      const az = (360 * j) / SEGMENTS;
      const [lon, lat] = destination(centerLat, centerLon, az, radius);
      const k = i * (SEGMENTS + 1) + j;
      lonLat[k * 2] = lon;
      lonLat[k * 2 + 1] = lat;
      st[k * 2] = i / RINGS;
      st[k * 2 + 1] = j / SEGMENTS;
    }
  }
  const points = Cesium.Cartesian3.fromDegreesArray(lonLat);
  const values = new Float64Array(points.length * 3);
  for (let p = 0; p < points.length; p++) {
    values[p * 3] = points[p].x;
    values[p * 3 + 1] = points[p].y;
    values[p * 3 + 2] = points[p].z;
  }
  const indices = new Uint16Array(RINGS * SEGMENTS * 6);
  let n = 0;
  for (let i = 0; i < RINGS; i++) {
    for (let j = 0; j < SEGMENTS; j++) {
      const a = i * (SEGMENTS + 1) + j;
      const b = a + 1;
      const c = a + SEGMENTS + 1;
      const d = c + 1;
      indices[n++] = a;
      indices[n++] = c;
      indices[n++] = b;
      indices[n++] = b;
      indices[n++] = c;
      indices[n++] = d;
    }
  }
  return new Cesium.Geometry({
    attributes: {
      position: new Cesium.GeometryAttribute({
        componentDatatype: Cesium.ComponentDatatype.DOUBLE,
        componentsPerAttribute: 3,
        values,
      }),
      st: new Cesium.GeometryAttribute({
        componentDatatype: Cesium.ComponentDatatype.FLOAT,
        componentsPerAttribute: 2,
        values: st,
      }),
    },
    indices,
    primitiveType: Cesium.PrimitiveType.TRIANGLES,
    boundingSphere: Cesium.BoundingSphere.fromVertices(values),
  });
}

/* 晨昏带上离发射场最近的一点，用来挂标注。 */
function anchor(sun, siteLat, siteLon) {
  const rad = Math.PI / 180;
  const phi1 = sun.lat * rad;
  const lam1 = sun.lon * rad;
  const phi2 = siteLat * rad;
  const lam2 = siteLon * rad;
  const y = Math.sin(lam2 - lam1) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(lam2 - lam1);
  const bearing = Math.atan2(y, x) / rad;
  return destination(sun.lat, sun.lon, bearing, 99);
}

export function createTwilightBand(viewer, utcMs, siteLat, siteLon) {
  const sun0 = sunSubpoint(utcMs);
  const primitive = viewer.scene.primitives.add(
    new Cesium.Primitive({
      geometryInstances: new Cesium.GeometryInstance({ geometry: buildGeometry(sun0.lat, sun0.lon) }),
      appearance: new Cesium.EllipsoidSurfaceAppearance({
        material: new Cesium.Material({
          fabric: {
            type: "Image",
            uniforms: {
              image: bandTexture(),
              repeat: new Cesium.Cartesian2(1, 1),
              color: Cesium.Color.WHITE,
            },
          },
          translucent: true,
        }),
        aboveGround: true,
        translucent: true,
        flat: true,
        closed: false,
        faceForward: false,
      }),
      allowPicking: false,
    })
  );

  const rot = new Cesium.Matrix3();
  const modelMatrix = new Cesium.Matrix4();
  const earthRadius = Cesium.Ellipsoid.WGS84.maximumRadius;
  let label = null;

  return {
    primitive,
    update(nowMs) {
      const sun = sunSubpoint(nowMs);
      let dLon = sun.lon - sun0.lon;
      dLon = ((dLon + 540) % 360) - 180;
      Cesium.Matrix3.fromRotationZ(Cesium.Math.toRadians(dLon), rot);
      Cesium.Matrix4.fromRotationTranslation(rot, Cesium.Cartesian3.ZERO, modelMatrix);
      // 抬高一点：贴地会与地球深度打架（碎成一块块），抬升量随相机高度放大，
      // 这样近景只抬 150 m，远景最多抬 12 km，深度精度足够。
      const camHeight = Math.abs(viewer.camera.positionCartographic.height);
      const lift = Math.min(12000, Math.max(150, camHeight * 0.0009));
      Cesium.Matrix4.multiplyByUniformScale(modelMatrix, (earthRadius + lift) / earthRadius, modelMatrix);
      primitive.modelMatrix = modelMatrix;

      const [lon, lat] = anchor(sun, siteLat, siteLon);
      const pos = Cesium.Cartesian3.fromDegrees(lon, lat, 60);
      if (!label) {
        label = viewer.entities.add({
          position: pos,
          label: {
            text: "晨昏带 · 太阳高度角 0°～−18°",
            font: "600 10px ui-monospace, SFMono-Regular, Menlo, monospace",
            fillColor: Cesium.Color.fromCssColorString("#e8ddff"),
            showBackground: true,
            backgroundColor: Cesium.Color.fromCssColorString("#0e0a18").withAlpha(0.72),
            pixelOffset: new Cesium.Cartesian2(0, -12),
            scale: 0.9,
            heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          },
        });
      } else {
        label.position = pos;
      }
    },
  };
}
