// 신엔진 시험(D41) — 가벼운 타일(tiles3d-lite)의 원본 단계 .glb 를 읽는다(읽기만, 기존 빌드와 별개).
// 타일 .glb: 노드 하나(이동 + 배율 = int16 정규화 좌표의 복원), 메시 하나에 프리미티브 최대 둘(불투명·투명),
// POSITION int16 정규화(보폭 8), COLOR_0 RGBA8, _FEATURE_ID_0 float(dbId), 선택 _SKIN float(감싸는 부재 dbId),
// 모든 bufferView 는 EXT_meshopt_compression. 좌표계: glTF (X, Y, Z) → 타일셋 (x, y, z) = (X, −Z, Y).
import { MeshoptDecoder } from 'meshoptimizer';

const SHORT = 5122, UBYTE = 5121, FLOAT = 5126, UINT = 5125;

/**
 * 타일 하나 → { translation, scale, prims: [{ transparent, count, pos: Int16Array(count*3 원본 int16), color: Uint8Array(count*4),
 * id: Uint32Array(count), skin: Uint32Array|null, index: Uint32Array }] }. 좌표는 원본 int16 그대로 둔다(형상 그대로 저장하기 위해).
 */
export async function readTile(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a glb');
  const jsonLength = dv.getUint32(12, true);
  const json = JSON.parse(Buffer.from(buf.buffer, buf.byteOffset + 20, jsonLength).toString('utf8'));
  const binStart = 20 + jsonLength + 8;
  const bin = new Uint8Array(buf.buffer, buf.byteOffset + binStart, dv.getUint32(20 + jsonLength, true));
  await MeshoptDecoder.ready;
  const views = new Map();
  const view = (i) => {
    let v = views.get(i);
    if (v) return v;
    const bv = json.bufferViews[i], m = bv.extensions?.EXT_meshopt_compression;
    if (!m) {
      v = new Uint8Array(bv.byteLength);
      v.set(bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength));
    } else {
      v = new Uint8Array(m.count * m.byteStride);
      MeshoptDecoder.decodeGltfBuffer(v, m.count, m.byteStride, bin.subarray(m.byteOffset ?? 0, (m.byteOffset ?? 0) + m.byteLength), m.mode, m.filter ?? 'NONE');
    }
    views.set(i, v);
    return v;
  };
  const node = json.nodes?.[0] ?? {};
  const translation = node.translation ?? [0, 0, 0], scale = node.scale ?? [1, 1, 1];
  const prims = [];
  for (const prim of json.meshes?.[0]?.primitives ?? []) {
    const a = prim.attributes, acc = (k) => json.accessors[k];
    const pa = acc(a.POSITION), ca = a.COLOR_0 !== undefined ? acc(a.COLOR_0) : null, ia = acc(a._FEATURE_ID_0), xa = acc(prim.indices);
    const sa = a._SKIN !== undefined ? acc(a._SKIN) : null;
    if (!pa || !ia || !xa || pa.componentType !== SHORT) continue;
    const count = pa.count;
    const pv = view(pa.bufferView), stride = json.bufferViews[pa.bufferView].byteStride ?? 6;
    const p16 = new Int16Array(pv.buffer, pv.byteOffset + (pa.byteOffset ?? 0), (count - 1) * (stride / 2) + 3);
    const pos = new Int16Array(count * 3);
    for (let v = 0; v < count; v++) { const o = v * (stride / 2); pos[v * 3] = p16[o]; pos[v * 3 + 1] = p16[o + 1]; pos[v * 3 + 2] = p16[o + 2]; }
    const color = new Uint8Array(count * 4).fill(255);
    if (ca && ca.componentType === UBYTE) {
      const cv = view(ca.bufferView), cs = json.bufferViews[ca.bufferView].byteStride ?? 4;
      for (let v = 0; v < count; v++) for (let k = 0; k < 4; k++) color[v * 4 + k] = cv[(ca.byteOffset ?? 0) + v * cs + k];
    }
    const floats = (acc2) => {
      const fv = view(acc2.bufferView), fs = json.bufferViews[acc2.bufferView].byteStride ?? 4;
      const f = new Float32Array(fv.buffer, fv.byteOffset + (acc2.byteOffset ?? 0), ((acc2.count - 1) * fs) / 4 + 1);
      const out = new Uint32Array(acc2.count);
      for (let v = 0; v < acc2.count; v++) out[v] = Math.max(0, Math.round(f[(v * fs) / 4]));
      return out;
    };
    if (ia.componentType !== FLOAT) continue;
    const id = floats(ia), skin = sa && sa.componentType === FLOAT ? floats(sa) : null;
    const xv = view(xa.bufferView);
    const index = xa.componentType === UINT
      ? new Uint32Array(new Uint32Array(xv.buffer, xv.byteOffset + (xa.byteOffset ?? 0), xa.count))
      : Uint32Array.from(new Uint16Array(xv.buffer, xv.byteOffset + (xa.byteOffset ?? 0), xa.count));
    const material = json.materials?.[prim.material ?? -1];
    const transparent = material?.alphaMode === 'BLEND';
    prims.push({ transparent, count, pos, color, id, skin: skin && skin.some((s) => s > 0) ? skin : null, index });
  }
  return { translation, scale, prims };
}

/** int16 원본 좌표 → 타일셋 좌표(m) — 타일 중심 기준(Float32 정밀도용)과 함께. */
export function tilesetPositions(tile, prim) {
  const [tx, ty, tz] = tile.translation, [sx, sy, sz] = tile.scale;
  const n = (v) => Math.max(v / 32767, -1);
  const out = new Float64Array(prim.count * 3);
  for (let v = 0; v < prim.count; v++) {
    const X = tx + sx * n(prim.pos[v * 3]), Y = ty + sy * n(prim.pos[v * 3 + 1]), Z = tz + sz * n(prim.pos[v * 3 + 2]);
    out[v * 3] = X; out[v * 3 + 1] = -Z; out[v * 3 + 2] = Y;
  }
  return out;
}
