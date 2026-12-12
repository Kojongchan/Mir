// 신엔진 시험(D41) 데이터 빌더 공용 부품 — 원본 타일 읽기·세기·잎 나누기(테두리 포함)·같은 점 맞붙이기·꼭짓점 표.
// blocks.mjs(v2 공간 블록)와 dag.mjs(v3 전역 단계 그래프)가 함께 쓴다. 이 파일은 불러도 아무것도 실행하지 않는다.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { readTile } from './glb.mjs';

/** 타일 사이 같은 점으로 볼 거리(m): 타일 좌표 정밀도(int16, 타일 크기/65534)가 1~4.6 mm 라 양쪽 반올림 차이 ≤ 4.6 mm. */
export const WELD = 0.006;
/** 4 m 칸(나무의 가장 작은 칸). */
export const FINE = 4;
export const NO_LEAF = 0xffffffff;

// ───────────────────────── 공통 ─────────────────────────

/** 원본 int16 → 타일셋 좌표(m): glTF (X, Y, Z) = t + s·q/32767 → 타일셋 (X, −Z, Y). */
export function absOf(ts, x, y, z, out, o) {
  const n = (v) => Math.max(v / 32767, -1);
  const X = ts.t[0] + ts.s[0] * n(x), Y = ts.t[1] + ts.s[1] * n(y), Z = ts.t[2] + ts.s[2] * n(z);
  out[o] = X; out[o + 1] = -Z; out[o + 2] = Y;
}

export class UnionFind {
  constructor(n) { this.p = new Int32Array(n); for (let i = 0; i < n; i++) this.p[i] = i; }
  find(a) { const p = this.p; while (p[a] !== a) { p[a] = p[p[a]]; a = p[a]; } return a; }
  union(a, b) { a = this.find(a); b = this.find(b); if (a !== b) { if (a < b) this.p[b] = a; else this.p[a] = b; } }
}

/** 칸 열쇠(문자열) — 칸 번호가 커도 정확하게. */
export const cellKey = (x, y, z) => `${x},${y},${z}`;

/** 나무 칸 (깊이, ix, iy, iz) → 숫자 열쇠(깊이 ≤ 15, 칸 번호 < 2^13). */
export const nodeKey = (d, x, y, z) => ((d * 8192 + x) * 8192 + y) * 8192 + z;

/** 점들 사이 같은 점 맞붙이기: 서로 다른 무리(group)인 점끼리 거리 ≤ tol 이면 합친다. pts = Float64(x,y,z…), group = 무리 번호. */
export function weldPoints(pts, group, ids, uf, tol) {
  const grid = new Map();
  for (const i of ids) {
    const x = Math.floor(pts[i * 3] / tol), y = Math.floor(pts[i * 3 + 1] / tol), z = Math.floor(pts[i * 3 + 2] / tol);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const l = grid.get(cellKey(x + dx, y + dy, z + dz));
      if (!l) continue;
      for (const j of l) {
        if (group[j] === group[i]) continue;
        const ex = pts[i * 3] - pts[j * 3], ey = pts[i * 3 + 1] - pts[j * 3 + 1], ez = pts[i * 3 + 2] - pts[j * 3 + 2];
        if (ex * ex + ey * ey + ez * ez <= tol * tol) uf.union(i, j);
      }
    }
    const k = cellKey(x, y, z);
    const l = grid.get(k);
    if (l) l.push(i); else grid.set(k, [i]);
  }
}

/** 점 p 에서 선분 ab 까지: SEG[0] = 위치(0~1), SEG[1] = 거리. (매번 객체를 만들지 않게 — 빌드 시간의 큰 몫이었다) */
export const SEG = new Float64Array(2);
export function segParam(px, py, pz, ax, ay, az, bx, by, bz) {
  const ux = bx - ax, uy = by - ay, uz = bz - az, L2 = ux * ux + uy * uy + uz * uz;
  if (L2 < 1e-18) { SEG[0] = 0; SEG[1] = Math.hypot(px - ax, py - ay, pz - az); return SEG; }
  const s = ((px - ax) * ux + (py - ay) * uy + (pz - az) * uz) / L2;
  const cx = ax + ux * s, cy = ay + uy * s, cz = az + uz * s;
  SEG[0] = s; SEG[1] = Math.hypot(px - cx, py - cy, pz - cz);
  return SEG;
}

/** 1 m 칸 번호 → 수 열쇠(각 축 ±16 km 안). 문자열 열쇠보다 훨씬 빠르다. */
export const CELL_OFF = 16384;
export const ckey = (x, y, z) => ((x + CELL_OFF) * 32768 + (y + CELL_OFF)) * 32768 + (z + CELL_OFF);

/** 선분 ab 가 지나는 칸(크기 cell)을 차례로(3D DDA). 점은 오차 상자만큼 부풀려 넣으므로 둘레 칸은 안 본다. */
export function forCellsAlong(ax, ay, az, bx, by, bz, cell, visit) {
  let x = Math.floor(ax / cell), y = Math.floor(ay / cell), z = Math.floor(az / cell);
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const sx = Math.sign(dx), sy = Math.sign(dy), sz = Math.sign(dz);
  const tdx = sx ? cell / Math.abs(dx) : Infinity, tdy = sy ? cell / Math.abs(dy) : Infinity, tdz = sz ? cell / Math.abs(dz) : Infinity;
  let tmx = sx ? ((x + (sx > 0 ? 1 : 0)) * cell - ax) / dx : Infinity;
  let tmy = sy ? ((y + (sy > 0 ? 1 : 0)) * cell - ay) / dy : Infinity;
  let tmz = sz ? ((z + (sz > 0 ? 1 : 0)) * cell - az) / dz : Infinity;
  for (let guard = 0; guard < 1000000; guard++) {
    visit(ckey(x, y, z));
    if (tmx > 1 && tmy > 1 && tmz > 1) break;
    if (tmx <= tmy && tmx <= tmz) { x += sx; tmx += tdx; } else if (tmy <= tmz) { y += sy; tmy += tdy; } else { z += sz; tmz += tdz; }
  }
}

/** 점 (x, y, z) 의 오차(tol) 상자와 겹치는 칸(크기 cell)마다(보통 1개, 많아야 8개). */
export function forCellsNear(x, y, z, tol, cell, visit) {
  const x0 = Math.floor((x - tol) / cell), x1 = Math.floor((x + tol) / cell);
  const y0 = Math.floor((y - tol) / cell), y1 = Math.floor((y + tol) / cell);
  const z0 = Math.floor((z - tol) / cell), z1 = Math.floor((z + tol) / cell);
  for (let a = x0; a <= x1; a++) for (let b = y0; b <= y1; b++) for (let c = z0; c <= z1; c++) visit(ckey(a, b, c));
}

// ───────────────────────── 1) 세기 ─────────────────────────

/** 타일 하나 → 4 m 칸별 [수, 바깥 상자 6] + 타일 이동·배율 + 부재별 [삼각형 수, 넓이 합](objIds·objVals). */
export async function countTile(buf, frame) {
  const tile = await readTile(buf);
  const ts = { t: tile.translation, s: tile.scale };
  const cells = new Map(), objs = new Map();
  const P = new Float64Array(9);
  for (const prim of tile.prims) {
    const pos = prim.pos, idx = prim.index;
    for (let t = 0; t < idx.length; t += 3) {
      for (let k = 0; k < 3; k++) { const v = idx[t + k]; absOf(ts, pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2], P, k * 3); }
      const cx = (P[0] + P[3] + P[6]) / 3, cy = (P[1] + P[4] + P[7]) / 3, cz = (P[2] + P[5] + P[8]) / 3;
      {
        const ax = P[3] - P[0], ay = P[4] - P[1], az = P[5] - P[2], bx = P[6] - P[0], by = P[7] - P[1], bz = P[8] - P[2];
        const id = prim.id[idx[t]], o = objs.get(id), a = 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
        if (o) { o[0]++; o[1] += a; } else objs.set(id, [1, a]);
      }
      const ix = Math.floor((cx - frame.o[0]) / FINE), iy = Math.floor((cy - frame.o[1]) / FINE), iz = Math.floor((cz - frame.o[2]) / FINE);
      if (frame.region && (cx < frame.region[0] || cy < frame.region[1] || cx > frame.region[2] || cy > frame.region[3])) continue;
      const key = nodeKey(frame.D, ix, iy, iz);
      let e = cells.get(key);
      if (!e) { e = [0, Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]; cells.set(key, e); }
      e[0]++;
      for (let k = 0; k < 9; k += 3) {
        if (P[k] < e[1]) e[1] = P[k]; if (P[k + 1] < e[2]) e[2] = P[k + 1]; if (P[k + 2] < e[3]) e[3] = P[k + 2];
        if (P[k] > e[4]) e[4] = P[k]; if (P[k + 1] > e[5]) e[5] = P[k + 1]; if (P[k + 2] > e[6]) e[6] = P[k + 2];
      }
    }
  }
  const keys = new Float64Array(cells.size), vals = new Float64Array(cells.size * 7);
  let i = 0;
  for (const [k, e] of cells) { keys[i] = k; vals.set(e, i * 7); i++; }
  const objIds = new Float64Array(objs.size), objVals = new Float64Array(objs.size * 2);
  i = 0;
  for (const [id, e] of objs) { objIds[i] = id; objVals[i * 2] = e[0]; objVals[i * 2 + 1] = e[1]; i++; }
  return { ts, keys, vals, objIds, objVals };
}

// ───────────────────────── 3) 나누기 ─────────────────────────

/** 잎 찾기: 4 m 칸 번호(ix, iy, iz) → 잎 번호(뿌리부터 내려가며 처음 잎인 칸). */
export function makeLeafOf(frame, leafMap) {
  return (ix, iy, iz) => {
    for (let d = 0; d <= frame.D; d++) {
      const sh = frame.D - d, l = leafMap.get(nodeKey(d, ix >> sh, iy >> sh, iz >> sh));
      if (l !== undefined) return l;
    }
    return NO_LEAF;
  };
}

/** 잎 바깥 상자(삼각형이 나간 끝까지)를 64 m 격자에 → 삼각형 상자에 닿는 잎 찾기. */
export function makeExtIndex(ext) {
  const G = 64, grid = new Map();
  for (let l = 0; l < ext.length / 6; l++) {
    const b = ext.subarray(l * 6, l * 6 + 6);
    if (!(b[0] <= b[3])) continue;
    for (let x = Math.floor(b[0] / G); x <= Math.floor(b[3] / G); x++) for (let y = Math.floor(b[1] / G); y <= Math.floor(b[4] / G); y++) for (let z = Math.floor(b[2] / G); z <= Math.floor(b[5] / G); z++) {
      const k = cellKey(x, y, z), list = grid.get(k);
      if (list) list.push(l); else grid.set(k, [l]);
    }
  }
  return (x0, y0, z0, x1, y1, z1, out) => {
    out.clear();
    for (let x = Math.floor(x0 / G); x <= Math.floor(x1 / G); x++) for (let y = Math.floor(y0 / G); y <= Math.floor(y1 / G); y++) for (let z = Math.floor(z0 / G); z <= Math.floor(z1 / G); z++) {
      const list = grid.get(cellKey(x, y, z));
      if (!list) continue;
      for (const l of list) {
        const o = l * 6;
        if (x0 <= ext[o + 3] && ext[o] <= x1 && y0 <= ext[o + 4] && ext[o + 1] <= y1 && z0 <= ext[o + 5] && ext[o + 2] <= z1) out.add(l);
      }
    }
  };
}

/**
 * 타일 하나 → 잎마다 조각(압축): 그 잎의 삼각형(중심) + 이웃 테두리 삼각형(상자가 그 잎 바깥 상자에 닿는 다른 잎의 것).
 * 조각: [잎, 꼭짓점 수, 삼각형 수, 타일] + int16 위치 + 색 + 부재 + 감싸는 부재 + 삼각형 + 표시(1 투명, 2 테두리) + 테두리 삼각형의 잎.
 */
export async function splitTile(buf, k, frame, leafOf, haloOf, outFile) {
  const tile = await readTile(buf);
  const ts = { t: tile.translation, s: tile.scale };
  const per = new Map(); // 잎 → { prims: [{ prim, tris: [], halo: [], owner: [] }] }
  // 타일 안에서 열린 변(그 변을 쓰는 삼각형이 하나뿐): 같은 int16 위치 = 같은 점. 삼각형마다 변 0·1·2 → 비트 2·3·4.
  const ptKey = (prim, v) => ((prim.pos[v * 3] + 32768) * 65536 + (prim.pos[v * 3 + 1] + 32768)) * 65536 + (prim.pos[v * 3 + 2] + 32768);
  const pid = new Map();
  const pointOf = (prim, v) => { const k = ptKey(prim, v); let i = pid.get(k); if (i === undefined) { i = pid.size; pid.set(k, i); } return i; };
  const edgeUse = new Map();
  const ek = (a, b) => (a < b ? a * 67108864 + b : b * 67108864 + a);
  const triPts = tile.prims.map((prim) => {
    const idx = prim.index, out = new Uint32Array(idx.length);
    for (let i = 0; i < idx.length; i++) out[i] = pointOf(prim, idx[i]);
    for (let t = 0; t < idx.length; t += 3) for (let j = 0; j < 3; j++) {
      const a = out[t + j], b = out[t + ((j + 1) % 3)];
      if (a === b) continue;
      const k = ek(a, b); edgeUse.set(k, (edgeUse.get(k) ?? 0) + 1);
    }
    return out;
  });
  const openMask = (pi, t) => {
    const P2 = triPts[pi]; let m = 0;
    for (let j = 0; j < 3; j++) { const a = P2[t + j], b = P2[t + ((j + 1) % 3)]; if (a !== b && edgeUse.get(ek(a, b)) === 1) m |= 4 << j; }
    return m;
  };
  const P = new Float64Array(9), touched = new Set();
  tile.prims.forEach((prim, pi) => {
    const pos = prim.pos, idx = prim.index;
    for (let t = 0; t < idx.length; t += 3) {
      for (let j = 0; j < 3; j++) { const v = idx[t + j]; absOf(ts, pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2], P, j * 3); }
      const cx = (P[0] + P[3] + P[6]) / 3, cy = (P[1] + P[4] + P[7]) / 3, cz = (P[2] + P[5] + P[8]) / 3;
      if (frame.region && (cx < frame.region[0] || cy < frame.region[1] || cx > frame.region[2] || cy > frame.region[3])) continue;
      const own = leafOf(Math.floor((cx - frame.o[0]) / FINE), Math.floor((cy - frame.o[1]) / FINE), Math.floor((cz - frame.o[2]) / FINE));
      if (own === NO_LEAF) continue;
      const add = (leaf, halo) => {
        let e = per.get(leaf);
        if (!e) { e = tile.prims.map(() => ({ tris: [], halo: [], owner: [] })); per.set(leaf, e); }
        const s = e[pi];
        s.tris.push(t); s.halo.push(halo ? 1 : 0); s.owner.push(own);
      };
      add(own, false);
      haloOf(Math.min(P[0], P[3], P[6]) - WELD, Math.min(P[1], P[4], P[7]) - WELD, Math.min(P[2], P[5], P[8]) - WELD,
        Math.max(P[0], P[3], P[6]) + WELD, Math.max(P[1], P[4], P[7]) + WELD, Math.max(P[2], P[5], P[8]) + WELD, touched);
      for (const l of touched) if (l !== own) add(l, true);
    }
  });
  const fd = fs.openSync(outFile, 'w');
  let off = 0;
  const index = [];
  for (const [leaf, prims] of per) {
    // 꼭짓점 묶음(이 잎에 쓰이는 것만)
    const parts = [];
    let nv = 0, nt = 0;
    prims.forEach((s, pi) => {
      if (!s.tris.length) return;
      const prim = tile.prims[pi], map = new Map(), order = [];
      for (const t of s.tris) for (let j = 0; j < 3; j++) { const v = prim.index[t + j]; if (!map.has(v)) { map.set(v, nv + order.length); order.push(v); } }
      parts.push({ prim, s, map, order, base: nv });
      nv += order.length; nt += s.tris.length;
    });
    const head = new Uint32Array([leaf, nv, nt, k]);
    const pos = new Int16Array(nv * 3 + (nv % 2 ? 1 : 0)), col = new Uint8Array(nv * 4), id = new Uint32Array(nv), skin = new Uint32Array(nv);
    const tri = new Uint32Array(nt * 3), flag = new Uint8Array(nt + ((4 - (nt % 4)) % 4)), owner = new Uint32Array(nt);
    let at = 0;
    for (const { prim, s, map, order, base } of parts) {
      order.forEach((v, j) => {
        const w = base + j;
        pos[w * 3] = prim.pos[v * 3]; pos[w * 3 + 1] = prim.pos[v * 3 + 1]; pos[w * 3 + 2] = prim.pos[v * 3 + 2];
        col.set(prim.color.subarray(v * 4, v * 4 + 4), w * 4);
        id[w] = prim.id[v]; skin[w] = prim.skin ? prim.skin[v] : 0;
      });
      s.tris.forEach((t, j) => {
        tri[at * 3] = map.get(prim.index[t]); tri[at * 3 + 1] = map.get(prim.index[t + 1]); tri[at * 3 + 2] = map.get(prim.index[t + 2]);
        flag[at] = (prim.transparent ? 1 : 0) | (s.halo[j] ? 2 : 0) | openMask(tile.prims.indexOf(prim), t);
        owner[at] = s.owner[j];
        at++;
      });
    }
    const raw = Buffer.concat([head, pos, col, id, skin, tri, flag, owner].map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength)));
    const z = zlib.deflateRawSync(raw, { level: 1 });
    fs.writeSync(fd, z);
    index.push([leaf, off, z.length]);
    off += z.length;
  }
  fs.closeSync(fd);
  return index;
}

/** 조각 하나 풀기. */
export function readChunk(buf) {
  const raw = zlib.inflateRawSync(buf);
  const b = new Uint8Array(raw.length); b.set(raw);
  const head = new Uint32Array(b.buffer, 0, 4), [leaf, nv, nt, tile] = head;
  let at = 16;
  const take = (Ctor, n) => { const a = new Ctor(b.buffer, at, n); at += n * Ctor.BYTES_PER_ELEMENT; return a; };
  const pos = take(Int16Array, nv * 3 + (nv % 2 ? 1 : 0));
  const col = take(Uint8Array, nv * 4), id = take(Uint32Array, nv), skin = take(Uint32Array, nv);
  const tri = take(Uint32Array, nt * 3), flag = take(Uint8Array, nt + ((4 - (nt % 4)) % 4)), owner = take(Uint32Array, nt);
  return { leaf, nv, nt, tile, pos, col, id, skin, tri, flag, owner };
}

/**
 * 꼭짓점 표(블록): 원본(타일, int16, 색, 부재, 감싸는 부재) + 절대 좌표 + 같은 점 번호(canon) + 잠금·닿는 잎.
 * 늘어나는 배열(push) 대신 크기를 정해 만든다.
 */
export function makeTable(n) {
  return { n, tile: new Uint16Array(n), pos: new Int16Array(n * 3), color: new Uint8Array(n * 4), id: new Uint32Array(n), skin: new Uint32Array(n), abs: new Float64Array(n * 3) };
}
export function growTable(t, n) {
  const g = makeTable(n);
  g.tile.set(t.tile.subarray(0, Math.min(t.n, n))); g.pos.set(t.pos.subarray(0, Math.min(t.n, n) * 3)); g.color.set(t.color.subarray(0, Math.min(t.n, n) * 4));
  g.id.set(t.id.subarray(0, Math.min(t.n, n))); g.skin.set(t.skin.subarray(0, Math.min(t.n, n))); g.abs.set(t.abs.subarray(0, Math.min(t.n, n) * 3));
  g.n = t.n; // 쓴 개수(용량이 아니라)
  return g;
}

/** 블록 칸에 잎 칸이 들어 있는가. */
export const inside = (cell, leafCell) => {
  const [d, x, y, z] = cell, [dl, lx, ly, lz] = leafCell;
  if (dl < d) return false;
  const sh = dl - d;
  return (lx >> sh) === x && (ly >> sh) === y && (lz >> sh) === z;
};

