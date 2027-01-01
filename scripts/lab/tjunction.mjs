// 신엔진 시험(D41) — 이음 틈 막기(굵은 단계에서 사면 등에 머리카락 틈이 생기던 것).
// 1) T자 이음 고치기: BIM 면은 이웃 면과 꼭짓점을 나눠 쓰지 않는 경우가 많다(한쪽 긴 변에 다른 쪽의 잘게 나뉜 변이 붙음). 원본 단계엔
//    틈이 없지만 단순화하면 양쪽 가장자리가 따로 움직여 틈이 생긴다. 열린 가장자리 위에 다른 꼭짓점이 놓인 곳마다 그 변을 그 점에서
//    나눠 같은 위치의 꼭짓점을 갖게 한다 → 단순화가 이음을 함께 움직인다(meshoptimizer: 같은 위치 = 이음새). 모양 그대로.
// 2) 타일 경계 고정: 한 부재가 여러 타일에 나뉘어 있으면(변환기의 조각 단위) 타일마다 따로 줄여 경계에서 틈이 생긴다. 이웃 타일의
//    열린 가장자리에 닿는 꼭짓점만 고정한다(진짜 바깥 테두리는 그대로 줄임) — borderInfo + lockAgainst.
import { tilesetPositions } from './glb.mjs';

/** 같은 타일 안 같은 위치(가벼운 타일 int16 좌표)를 숫자 하나로(정확히 같을 때만 같음). */
const keyAt = (pos, v) => (pos[v * 3] + 32768) * 4294967296 + (pos[v * 3 + 1] + 32768) * 65536 + (pos[v * 3 + 2] + 32768);

/** 열린 가장자리(위치 기준으로 한 삼각형만 쓰는 변) 목록 [{t, k}] — 삼각형 t 의 k 번째 변. */
function openEdges(pos, index, n) {
  const key = new Float64Array(n);
  for (let v = 0; v < n; v++) key[v] = keyAt(pos, v);
  const use = new Map();
  const nt = index.length / 3;
  for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
    let a = key[index[t * 3 + k]], b = key[index[t * 3 + (k + 1) % 3]];
    if (a === b) continue;
    if (a > b) { const x = a; a = b; b = x; }
    let m = use.get(a);
    if (!m) { m = new Map(); use.set(a, m); }
    const u = m.get(b);
    if (u) u.n++; else m.set(b, { n: 1, t, k });
  }
  const out = [];
  for (const m of use.values()) for (const u of m.values()) if (u.n === 1) out.push(u);
  return { border: out, key };
}

/**
 * T자 이음 고치기. prim(readTile 결과의 한 묶음) → 고친 prim(꼭짓점·삼각형이 늘 수 있음). eps(m): 점이 변 위라고 볼 거리.
 * 반환 { prim, splits }.
 */
export function repairTJunctions(tile, prim, eps = 0.004, maxPasses = 4) {
  let p = tilesetPositions(tile, prim);
  let n = prim.count;
  let pos = prim.pos, color = prim.color, id = prim.id, skin = prim.skin;
  let index = prim.index;
  let splits = 0;
  const CELL = 2;
  for (let pass = 0; pass < maxPasses; pass++) {
    const { border, key } = openEdges(pos, index, n);
    if (!border.length) break;
    const nt = index.length / 3;
    // 열린 가장자리 위의 꼭짓점(위치마다 하나)
    const bverts = new Map();
    for (const { t, k } of border) for (const v of [index[t * 3 + k], index[t * 3 + (k + 1) % 3]]) if (!bverts.has(key[v])) bverts.set(key[v], v);
    // 열린 변을 2 m 격자에 넣는다
    const grid = new Map();
    const cellKey = (x, y, z) => (x + 2e5) * 1.6e11 + (y + 2e5) * 4e5 + (z + 2e5);
    border.forEach((e, i) => {
      const a = index[e.t * 3 + e.k], b = index[e.t * 3 + (e.k + 1) % 3];
      const lo = [0, 1, 2].map((j) => Math.floor((Math.min(p[a * 3 + j], p[b * 3 + j]) - eps) / CELL));
      const hi = [0, 1, 2].map((j) => Math.floor((Math.max(p[a * 3 + j], p[b * 3 + j]) + eps) / CELL));
      if ((hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1) > 4096) return; // 아주 긴 변은 건너뜀
      for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
        const ck = cellKey(x, y, z);
        const l = grid.get(ck);
        if (l) l.push(i); else grid.set(ck, [i]);
      }
    });
    // 변마다 그 위에 놓인 점들(위치마다 하나)
    const cut = new Map();
    for (const [kv, v] of bverts) {
      const qx = p[v * 3], qy = p[v * 3 + 1], qz = p[v * 3 + 2];
      const l = grid.get(cellKey(Math.floor(qx / CELL), Math.floor(qy / CELL), Math.floor(qz / CELL)));
      if (!l) continue;
      for (const i of l) {
        const e = border[i];
        const ia = index[e.t * 3 + e.k], ib = index[e.t * 3 + (e.k + 1) % 3];
        if (key[ia] === kv || key[ib] === kv) continue;
        const ax = p[ia * 3], ay = p[ia * 3 + 1], az = p[ia * 3 + 2];
        const ux = p[ib * 3] - ax, uy = p[ib * 3 + 1] - ay, uz = p[ib * 3 + 2] - az;
        const L2 = ux * ux + uy * uy + uz * uz;
        if (L2 < 1e-10) continue;
        const wx = qx - ax, wy = qy - ay, wz = qz - az;
        const s = (wx * ux + wy * uy + wz * uz) / L2;
        if (s <= 0.001 || s >= 0.999) continue;
        if (Math.hypot(wx - ux * s, wy - uy * s, wz - uz * s) > eps) continue;
        const l = cut.get(i);
        if (l) l.push({ s, v }); else cut.set(i, [{ s, v }]);
      }
    }
    if (!cut.size) break;
    // 나누기: 새 꼭짓점 = 그 점의 위치(원래 있던 점) + 변 주인 부재의 속성. 삼각형 (x,y,z) 의 변 xy 위 점 m1..mk(변 따라 순서) →
    // (x,m1,z) (m1,m2,z) … (mk,y,z). 한 삼각형에서는 이번 회차에 한 변만(나머지 변은 다음 회차에 다시 찾음).
    const triCut = new Map();
    let add = 0;
    for (const [i, l] of cut) {
      const t = border[i].t;
      if (triCut.has(t)) continue;
      l.sort((a, b) => a.s - b.s);
      triCut.set(t, { k: border[i].k, pts: l });
      add += l.length;
    }
    const npos = new Int16Array((n + add) * 3); npos.set(pos.subarray(0, n * 3));
    const ncolor = new Uint8Array((n + add) * 4); ncolor.set(color.subarray(0, n * 4));
    const nid = new Uint32Array(n + add); nid.set(id.subarray(0, n));
    const nskin = skin ? new Uint32Array(n + add) : null; if (nskin) nskin.set(skin.subarray(0, n));
    const np = new Float64Array((n + add) * 3); np.set(p.subarray(0, n * 3));
    const out = new Uint32Array(index.length + add * 3);
    let m = n, o = 0;
    for (let t = 0; t < nt; t++) {
      const a = index[t * 3], b = index[t * 3 + 1], c = index[t * 3 + 2];
      const cutHere = triCut.get(t);
      if (!cutHere) { out[o++] = a; out[o++] = b; out[o++] = c; continue; }
      const tri = [a, b, c], x = tri[cutHere.k], y = tri[(cutHere.k + 1) % 3], z = tri[(cutHere.k + 2) % 3];
      let prev = x;
      for (const { v } of cutHere.pts) {
        npos[m * 3] = pos[v * 3]; npos[m * 3 + 1] = pos[v * 3 + 1]; npos[m * 3 + 2] = pos[v * 3 + 2];
        ncolor.set(color.subarray(x * 4, x * 4 + 4), m * 4);
        nid[m] = id[x];
        if (nskin) nskin[m] = skin[x];
        np[m * 3] = p[v * 3]; np[m * 3 + 1] = p[v * 3 + 1]; np[m * 3 + 2] = p[v * 3 + 2];
        out[o++] = prev; out[o++] = m; out[o++] = z;
        prev = m; m++; splits++;
      }
      out[o++] = prev; out[o++] = y; out[o++] = z;
    }
    pos = npos; color = ncolor; id = nid; skin = nskin; p = np; n = m; index = out.subarray(0, o);
  }
  return { prim: { ...prim, count: n, pos, color, id, skin, index: Uint32Array.from(index) }, splits };
}

/** 열린 가장자리 선분들(타일셋 좌표, 6개씩 Float32) — 이웃 타일이 경계 꼭짓점을 고정할 때 쓴다. */
export function borderInfo(tile, prim) {
  const p = tilesetPositions(tile, prim);
  const { border } = openEdges(prim.pos, prim.index, prim.count);
  const segs = new Float32Array(border.length * 6);
  border.forEach(({ t, k }, i) => {
    const a = prim.index[t * 3 + k], b = prim.index[t * 3 + (k + 1) % 3];
    segs[i * 6] = p[a * 3]; segs[i * 6 + 1] = p[a * 3 + 1]; segs[i * 6 + 2] = p[a * 3 + 2];
    segs[i * 6 + 3] = p[b * 3]; segs[i * 6 + 4] = p[b * 3 + 1]; segs[i * 6 + 5] = p[b * 3 + 2];
  });
  return segs;
}

/**
 * 이 prim 의 열린 가장자리 꼭짓점 중 이웃 타일의 열린 가장자리(선분)에 eps 안으로 닿는 것 → 고정 표(Uint8Array, 꼭짓점마다).
 * neighborSegs: Float32Array 들(borderInfo 결과).
 */
export function lockAgainst(tile, prim, neighborSegs, eps = 0.01) {
  const lock = new Uint8Array(prim.count);
  if (!neighborSegs.length) return { lock, locked: 0 };
  const p = tilesetPositions(tile, prim);
  const { border } = openEdges(prim.pos, prim.index, prim.count);
  if (!border.length) return { lock, locked: 0 };
  const CELL = 1;
  const cellKey = (x, y, z) => (x + 2e5) * 1.6e11 + (y + 2e5) * 4e5 + (z + 2e5);
  // 이 타일 열린 꼭짓점의 범위(이웃 선분 중 이 근처 것만 격자에)
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  const verts = new Set();
  for (const { t, k } of border) for (const v of [prim.index[t * 3 + k], prim.index[t * 3 + (k + 1) % 3]]) verts.add(v);
  for (const v of verts) {
    x0 = Math.min(x0, p[v * 3]); y0 = Math.min(y0, p[v * 3 + 1]); z0 = Math.min(z0, p[v * 3 + 2]);
    x1 = Math.max(x1, p[v * 3]); y1 = Math.max(y1, p[v * 3 + 1]); z1 = Math.max(z1, p[v * 3 + 2]);
  }
  const grid = new Map();
  for (const segs of neighborSegs) for (let i = 0; i < segs.length; i += 6) {
    const ax = segs[i], ay = segs[i + 1], az = segs[i + 2], bx = segs[i + 3], by = segs[i + 4], bz = segs[i + 5];
    if (Math.max(ax, bx) < x0 - eps || Math.min(ax, bx) > x1 + eps || Math.max(ay, by) < y0 - eps || Math.min(ay, by) > y1 + eps || Math.max(az, bz) < z0 - eps || Math.min(az, bz) > z1 + eps) continue;
    const lo = [Math.floor((Math.min(ax, bx) - eps) / CELL), Math.floor((Math.min(ay, by) - eps) / CELL), Math.floor((Math.min(az, bz) - eps) / CELL)];
    const hi = [Math.floor((Math.max(ax, bx) + eps) / CELL), Math.floor((Math.max(ay, by) + eps) / CELL), Math.floor((Math.max(az, bz) + eps) / CELL)];
    if ((hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1) > 4096) continue;
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
      const ck = cellKey(x, y, z);
      const l = grid.get(ck);
      if (l) l.push(segs, i); else grid.set(ck, [segs, i]);
    }
  }
  let locked = 0;
  for (const v of verts) {
    const qx = p[v * 3], qy = p[v * 3 + 1], qz = p[v * 3 + 2];
    const l = grid.get(cellKey(Math.floor(qx / CELL), Math.floor(qy / CELL), Math.floor(qz / CELL)));
    if (!l) continue;
    for (let j = 0; j < l.length; j += 2) {
      const segs = l[j], i = l[j + 1];
      const ax = segs[i], ay = segs[i + 1], az = segs[i + 2];
      const ux = segs[i + 3] - ax, uy = segs[i + 4] - ay, uz = segs[i + 5] - az;
      const wx = qx - ax, wy = qy - ay, wz = qz - az;
      const L2 = ux * ux + uy * uy + uz * uz;
      const s = L2 > 1e-12 ? Math.max(0, Math.min(1, (wx * ux + wy * uy + wz * uz) / L2)) : 0;
      if (Math.hypot(wx - ux * s, wy - uy * s, wz - uz * s) <= eps) { lock[v] = 1; locked++; break; }
    }
  }
  return { lock, locked };
}
