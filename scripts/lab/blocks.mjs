// 신엔진 시험(D41) v2 — 공간 블록(8분할 나무) 재분할 + 이웃 블록을 합치며 줄이기. build.mjs(v1, 변환본 타일마다 따로)와 별개.
//   node scripts/lab/blocks.mjs --in <tileset.json 과 c/*.glb 폴더> --out <출력> [--work <임시 폴더>] [--jobs 4] [--leaf 300000] [--region x0,y0,x1,y1]
//
// 왜: 변환본 타일은 같은 면(토공 사면 등)을 여러 타일에 나눠 담는다. 타일마다 따로 줄이면 거친 단계에서 경계선이 1~2px 어긋나
// 틈으로 배경이 보였다(멀리서 흰 점). 경계를 고정하면 틈은 없지만 고정 꼭짓점이 모델 전체 3,600만 개라 3.5~6배 무거워졌다(12-11).
// 공간을 고르게(촘촘한 곳만 더 잘게) 나누면 경계는 블록 면에만 생기고, 위 단계에서 이웃 블록을 합칠 때 그 경계를 함께 줄인다
// (대형 모델 엔진의 방식). 타일 사이 같은 점(좌표 정밀도 차이로 몇 mm 어긋남)은 맞붙여 한 몸으로 줄이고, T자 이음은 이웃 쪽
// 원본 꼭짓점으로 변을 나눈다.
// 형상: 원본 꼭짓점(타일 int16 + 그 타일 이동·배율)만 쓴다 — 새 좌표를 만들지 않는다. 꼭짓점마다 원본 타일 번호를 함께 저장한다.
//
// 1) 세기  : 타일마다 삼각형 중심 → 4 m 칸 수·바깥 상자.
// 2) 나무  : 모델 전체 정육면체에서 삼각형이 LEAF 개를 넘는 칸만 8분할(4 m 까지) → 잎 블록.
// 3) 나누기: 타일마다 삼각형 → 잎(중심) 조각, 그리고 그 삼각형 상자에 닿는 다른 잎의 「이웃 테두리」 조각(압축 파일).
// 4) 잎    : 조각 모으기 → 같은 점 맞붙이기 → 경계 변 T자 나누기 → 이웃 잎과 닿는 꼭짓점 잠금 → 단계 쌓기 → 남은 덩어리는 위로.
// 5) 합치기: 아래 블록들의 남은 덩어리 → 맞붙이기 → 이 블록 밖 잎과 닿는 꼭짓점만 잠금 → 단계 쌓기 → 위로 … 뿌리에서 끝까지.
// 6) 페이지: 블록마다 p<k>.bin, 뿌리의 마지막 단계 페이지 = roots.bin. index.json v2(tiles = 원본 타일 이동·배율, nodes, roots).
import fs from 'node:fs';
import os from 'node:os';
import v8 from 'node:v8';
import path from 'node:path';
import zlib from 'node:zlib';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { readTile } from './glb.mjs';
import { ready, DEFAULT_CONFIG, buildLevels, originalClusters } from './clod.mjs';
import { planPages, encodePageV2, PAGE_LIMITS, ROOT_LIMITS, CLUSTER_WORDS } from './pack.mjs';
import { terrainTree, structureLeaves } from './tileset.mjs';

export const FORMAT_VERSION = 2;
/** 타일 사이 같은 점으로 볼 거리(m): 타일 좌표 정밀도(int16, 타일 크기/65534)가 1~4.6 mm 라 양쪽 반올림 차이 ≤ 4.6 mm. */
const WELD = 0.006;
/** 4 m 칸(나무의 가장 작은 칸). */
const FINE = 4;
const NO_LEAF = 0xffffffff;

// ───────────────────────── 공통 ─────────────────────────

/** 원본 int16 → 타일셋 좌표(m): glTF (X, Y, Z) = t + s·q/32767 → 타일셋 (X, −Z, Y). */
function absOf(ts, x, y, z, out, o) {
  const n = (v) => Math.max(v / 32767, -1);
  const X = ts.t[0] + ts.s[0] * n(x), Y = ts.t[1] + ts.s[1] * n(y), Z = ts.t[2] + ts.s[2] * n(z);
  out[o] = X; out[o + 1] = -Z; out[o + 2] = Y;
}

class UnionFind {
  constructor(n) { this.p = new Int32Array(n); for (let i = 0; i < n; i++) this.p[i] = i; }
  find(a) { const p = this.p; while (p[a] !== a) { p[a] = p[p[a]]; a = p[a]; } return a; }
  union(a, b) { a = this.find(a); b = this.find(b); if (a !== b) { if (a < b) this.p[b] = a; else this.p[a] = b; } }
}

/** 칸 열쇠(문자열) — 칸 번호가 커도 정확하게. */
const cellKey = (x, y, z) => `${x},${y},${z}`;

/** 나무 칸 (깊이, ix, iy, iz) → 숫자 열쇠(깊이 ≤ 15, 칸 번호 < 2^13). */
const nodeKey = (d, x, y, z) => ((d * 8192 + x) * 8192 + y) * 8192 + z;

/** 점들 사이 같은 점 맞붙이기: 서로 다른 무리(group)인 점끼리 거리 ≤ tol 이면 합친다. pts = Float64(x,y,z…), group = 무리 번호. */
function weldPoints(pts, group, ids, uf, tol) {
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
const SEG = new Float64Array(2);
function segParam(px, py, pz, ax, ay, az, bx, by, bz) {
  const ux = bx - ax, uy = by - ay, uz = bz - az, L2 = ux * ux + uy * uy + uz * uz;
  if (L2 < 1e-18) { SEG[0] = 0; SEG[1] = Math.hypot(px - ax, py - ay, pz - az); return SEG; }
  const s = ((px - ax) * ux + (py - ay) * uy + (pz - az) * uz) / L2;
  const cx = ax + ux * s, cy = ay + uy * s, cz = az + uz * s;
  SEG[0] = s; SEG[1] = Math.hypot(px - cx, py - cy, pz - cz);
  return SEG;
}

/** 1 m 칸 번호 → 수 열쇠(각 축 ±16 km 안). 문자열 열쇠보다 훨씬 빠르다. */
const CELL_OFF = 16384;
const ckey = (x, y, z) => ((x + CELL_OFF) * 32768 + (y + CELL_OFF)) * 32768 + (z + CELL_OFF);

/** 선분 ab 가 지나는 칸(크기 cell)을 차례로(3D DDA). 점은 오차 상자만큼 부풀려 넣으므로 둘레 칸은 안 본다. */
function forCellsAlong(ax, ay, az, bx, by, bz, cell, visit) {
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
function forCellsNear(x, y, z, tol, cell, visit) {
  const x0 = Math.floor((x - tol) / cell), x1 = Math.floor((x + tol) / cell);
  const y0 = Math.floor((y - tol) / cell), y1 = Math.floor((y + tol) / cell);
  const z0 = Math.floor((z - tol) / cell), z1 = Math.floor((z + tol) / cell);
  for (let a = x0; a <= x1; a++) for (let b = y0; b <= y1; b++) for (let c = z0; c <= z1; c++) visit(ckey(a, b, c));
}

// ───────────────────────── 1) 세기 ─────────────────────────

/** 타일 하나 → 4 m 칸별 [수, 바깥 상자 6] + 타일 이동·배율. */
async function countTile(buf, frame) {
  const tile = await readTile(buf);
  const ts = { t: tile.translation, s: tile.scale };
  const cells = new Map();
  const P = new Float64Array(9);
  for (const prim of tile.prims) {
    const pos = prim.pos, idx = prim.index;
    for (let t = 0; t < idx.length; t += 3) {
      for (let k = 0; k < 3; k++) { const v = idx[t + k]; absOf(ts, pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2], P, k * 3); }
      const cx = (P[0] + P[3] + P[6]) / 3, cy = (P[1] + P[4] + P[7]) / 3, cz = (P[2] + P[5] + P[8]) / 3;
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
  return { ts, keys, vals };
}

// ───────────────────────── 3) 나누기 ─────────────────────────

/** 잎 찾기: 4 m 칸 번호(ix, iy, iz) → 잎 번호(뿌리부터 내려가며 처음 잎인 칸). */
function makeLeafOf(frame, leafMap) {
  return (ix, iy, iz) => {
    for (let d = 0; d <= frame.D; d++) {
      const sh = frame.D - d, l = leafMap.get(nodeKey(d, ix >> sh, iy >> sh, iz >> sh));
      if (l !== undefined) return l;
    }
    return NO_LEAF;
  };
}

/** 잎 바깥 상자(삼각형이 나간 끝까지)를 64 m 격자에 → 삼각형 상자에 닿는 잎 찾기. */
function makeExtIndex(ext) {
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
async function splitTile(buf, k, frame, leafOf, haloOf, outFile) {
  const tile = await readTile(buf);
  const ts = { t: tile.translation, s: tile.scale };
  const per = new Map(); // 잎 → { prims: [{ prim, tris: [], halo: [], owner: [] }] }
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
        flag[at] = (prim.transparent ? 1 : 0) | (s.halo[j] ? 2 : 0);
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
function readChunk(buf) {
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

// ───────────────────────── 4·5) 블록 빌드 ─────────────────────────

/**
 * 꼭짓점 표(블록): 원본(타일, int16, 색, 부재, 감싸는 부재) + 절대 좌표 + 같은 점 번호(canon) + 잠금·닿는 잎.
 * 늘어나는 배열(push) 대신 크기를 정해 만든다.
 */
function makeTable(n) {
  return { n, tile: new Uint16Array(n), pos: new Int16Array(n * 3), color: new Uint8Array(n * 4), id: new Uint32Array(n), skin: new Uint32Array(n), abs: new Float64Array(n * 3) };
}
function growTable(t, n) {
  const g = makeTable(n);
  g.tile.set(t.tile.subarray(0, Math.min(t.n, n))); g.pos.set(t.pos.subarray(0, Math.min(t.n, n) * 3)); g.color.set(t.color.subarray(0, Math.min(t.n, n) * 4));
  g.id.set(t.id.subarray(0, Math.min(t.n, n))); g.skin.set(t.skin.subarray(0, Math.min(t.n, n))); g.abs.set(t.abs.subarray(0, Math.min(t.n, n) * 3));
  g.n = t.n; // 쓴 개수(용량이 아니라)
  return g;
}

/** 블록 칸에 잎 칸이 들어 있는가. */
const inside = (cell, leafCell) => {
  const [d, x, y, z] = cell, [dl, lx, ly, lz] = leafCell;
  if (dl < d) return false;
  const sh = dl - d;
  return (lx >> sh) === x && (ly >> sh) === y && (lz >> sh) === z;
};

/** 잎 블록: 조각들 → 맞붙이기 · T자 나누기 · 잠금 → 단계 쌓기. */
function buildLeaf(task, ctx) {
  const chunks = task.chunks.map((c) => {
    const fd = fs.openSync(path.join(ctx.work, 'chunks', `t${c.file}.bin`), 'r');
    const buf = Buffer.alloc(c.len);
    fs.readSync(fd, buf, 0, c.len, c.off);
    fs.closeSync(fd);
    return readChunk(buf);
  });
  let nv = 0, nt = 0;
  for (const c of chunks) { nv += c.nv; nt += c.nt; }
  let T = makeTable(nv + 1024);
  const triV = new Uint32Array(nt * 3), triFlag = new Uint8Array(nt), triOwner = new Uint32Array(nt), triTile = new Uint16Array(nt);
  let v0 = 0, t0 = 0;
  for (const c of chunks) {
    const ts = ctx.tiles[c.tile];
    for (let v = 0; v < c.nv; v++) {
      const w = v0 + v;
      T.tile[w] = c.tile;
      T.pos[w * 3] = c.pos[v * 3]; T.pos[w * 3 + 1] = c.pos[v * 3 + 1]; T.pos[w * 3 + 2] = c.pos[v * 3 + 2];
      T.color.set(c.col.subarray(v * 4, v * 4 + 4), w * 4);
      T.id[w] = c.id[v]; T.skin[w] = c.skin[v];
      absOf(ts, c.pos[v * 3], c.pos[v * 3 + 1], c.pos[v * 3 + 2], T.abs, w * 3);
    }
    for (let t = 0; t < c.nt; t++) {
      const w = t0 + t;
      triV[w * 3] = v0 + c.tri[t * 3]; triV[w * 3 + 1] = v0 + c.tri[t * 3 + 1]; triV[w * 3 + 2] = v0 + c.tri[t * 3 + 2];
      triFlag[w] = c.flag[t]; triOwner[w] = c.owner[t]; triTile[w] = c.tile;
    }
    v0 += c.nv; t0 += c.nt;
  }
  T.n = v0;
  // (가) 같은 타일·같은 int16 = 같은 점(타일마다 수 열쇠 — 문자열 열쇠는 느렸다)
  const exactByTile = new Map(), canon0 = new Int32Array(T.n);
  let NP = 0;
  for (let v = 0; v < T.n; v++) {
    let m = exactByTile.get(T.tile[v]);
    if (!m) { m = new Map(); exactByTile.set(T.tile[v], m); }
    const key = ((T.pos[v * 3] + 32768) * 65536 + (T.pos[v * 3 + 1] + 32768)) * 65536 + (T.pos[v * 3 + 2] + 32768);
    let c = m.get(key);
    if (c === undefined) { c = NP++; m.set(key, c); }
    canon0[v] = c;
  }
  const ptAbs = new Float64Array(NP * 3), ptTile = new Int32Array(NP), ptHalo = new Uint8Array(NP), ptOwn = new Uint8Array(NP);
  for (let v = 0; v < T.n; v++) { const c = canon0[v]; ptAbs.set(T.abs.subarray(v * 3, v * 3 + 3), c * 3); ptTile[c] = T.tile[v]; }
  for (let t = 0; t < nt; t++) for (let j = 0; j < 3; j++) { const c = canon0[triV[t * 3 + j]]; if (triFlag[t] & 2) ptHalo[c] = 1; else ptOwn[c] = 1; }
  // (나) 맞붙이기 후보: 자기 삼각형 열린 변(같은 점 번호 기준)의 점 + 테두리 점. 다른 타일 점끼리만 WELD 안이면 같은 점.
  const edgeKey = (a, b) => (a < b ? a * 67108864 + b : b * 67108864 + a);
  const openPoints = (canon) => {
    const cnt = new Map();
    for (let t = 0; t < nt; t++) {
      if (triFlag[t] & 2) continue;
      const cls = triFlag[t] & 1;
      for (let j = 0; j < 3; j++) {
        const a = canon[triV[t * 3 + j]], b = canon[triV[t * 3 + ((j + 1) % 3)]];
        if (a === b) continue;
        const k = edgeKey(a, b) * 2 + cls;
        cnt.set(k, (cnt.get(k) ?? 0) + 1);
      }
    }
    return cnt;
  };
  const cnt0 = openPoints(canon0);
  const weldIds = new Set();
  for (const [k, n] of cnt0) if (n === 1) { const e = Math.floor(k / 2); weldIds.add(Math.floor(e / 67108864)); weldIds.add(e % 67108864); }
  for (let c = 0; c < NP; c++) if (ptHalo[c]) weldIds.add(c);
  const uf = new UnionFind(NP);
  weldPoints(ptAbs, ptTile, weldIds, uf, WELD);
  const canon = new Int32Array(T.n);
  for (let v = 0; v < T.n; v++) canon[v] = uf.find(canon0[v]);
  // 점 무리 정보(뿌리 번호 기준): 테두리·타일 여럿
  const rootHalo = new Uint8Array(NP), rootTiles = new Map();
  for (let c = 0; c < NP; c++) {
    const r = uf.find(c);
    if (ptHalo[c]) rootHalo[r] = 1;
    const s = rootTiles.get(r);
    if (!s) rootTiles.set(r, ptTile[c]); else if (s !== ptTile[c]) rootTiles.set(r, -1); // -1 = 타일 여럿
  }
  // (다) T자 나누기: 자기 열린 변 위에 놓인 점(테두리 점, 또는 다른 타일의 자기 열린 변 점) → 그 점에서 변을 나눔(원본 점 그대로).
  let cnt = openPoints(canon);
  const openSet = new Set();
  for (const [k, n] of cnt) if (n === 1) openSet.add(Math.floor(k / 2));
  const candGrid = new Map(), CELL = 1;
  const candOk = new Uint8Array(NP);
  for (const e of openSet) { candOk[Math.floor(e / 67108864)] = 1; candOk[e % 67108864] = 1; }
  for (let c = 0; c < NP; c++) if (uf.find(c) === c && (candOk[c] || rootHalo[c])) {
    // 오차 상자와 겹치는 칸마다(선분은 지나는 칸만 본다)
    forCellsNear(ptAbs[c * 3], ptAbs[c * 3 + 1], ptAbs[c * 3 + 2], WELD, CELL, (k) => { const l = candGrid.get(k); if (l) l.push(c); else candGrid.set(k, [c]); });
  }
  /** 점 무리 c 의 대표 꼭짓점(위치 복사용): 같은 타일 것을 먼저. */
  const repOf = new Map();
  for (let v = 0; v < T.n; v++) { const r = canon[v]; const cur = repOf.get(r); if (cur === undefined) repOf.set(r, v); }
  let splits = 0;
  const pushNewVertex = (pointRoot, attrFrom) => {
    if (T.n >= T.tile.length) T = growTable(T, Math.ceil(T.tile.length * 1.5) + 1024);
    const src = repOf.get(pointRoot), w = T.n++;
    T.tile[w] = T.tile[src]; T.pos.set(T.pos.subarray(src * 3, src * 3 + 3), w * 3); T.abs.set(T.abs.subarray(src * 3, src * 3 + 3), w * 3);
    T.color.set(T.color.subarray(attrFrom * 4, attrFrom * 4 + 4), w * 4); T.id[w] = T.id[attrFrom]; T.skin[w] = T.skin[attrFrom];
    return w;
  };
  const canonOf = (v) => (v < canon.length ? canon[v] : extraCanon.get(v));
  const extraCanon = new Map();
  const ownTris = [];
  for (let t = 0; t < nt; t++) {
    if (triFlag[t] & 2) continue;
    const vs = [triV[t * 3], triV[t * 3 + 1], triV[t * 3 + 2]];
    // 변마다 놓인 점들
    const onEdge = [[], [], []];
    for (let j = 0; j < 3; j++) {
      const a = canon[vs[j]], b = canon[vs[(j + 1) % 3]];
      if (a === b || !openSet.has(edgeKey(a, b))) continue;
      const ia = vs[j] * 3, ib = vs[(j + 1) % 3] * 3, A = T.abs, ax = A[ia], ay = A[ia + 1], az = A[ia + 2], bx = A[ib], by = A[ib + 1], bz = A[ib + 2];
      let seen = null;
      const list = onEdge[j];
      forCellsAlong(ax, ay, az, bx, by, bz, CELL, (ck) => {
        const l = candGrid.get(ck);
        if (!l) return;
        for (const p of l) {
          if (p === a || p === b) continue;
          if (seen) { if (seen.has(p)) continue; } else seen = new Set();
          seen.add(p);
          // 같은 타일 안의 T자는 그대로(지금 데이터와 같게) — 다른 타일·테두리 점만
          if (!rootHalo[p] && rootTiles.get(p) === triTile[t]) continue;
          const q = segParam(ptAbs[p * 3], ptAbs[p * 3 + 1], ptAbs[p * 3 + 2], ax, ay, az, bx, by, bz);
          if (q[1] <= WELD && q[0] > 1e-4 && q[0] < 1 - 1e-4) list.push({ p, s: q[0] });
        }
      });
      list.sort((x, y) => x.s - y.s);
    }
    if (!onEdge[0].length && !onEdge[1].length && !onEdge[2].length) { ownTris.push(vs[0], vs[1], vs[2], triFlag[t] & 1); continue; }
    // 다각형(꼭짓점 + 변 위 점) → 부채꼴로 나눔: 점이 없는 변의 맞은편 꼭짓점이 있으면 거기서, 없으면 차례로 귀 자르기.
    const ring = [];
    for (let j = 0; j < 3; j++) {
      ring.push(vs[j]);
      for (const { p } of onEdge[j]) { const w = pushNewVertex(p, vs[j]); extraCanon.set(w, p); ring.push(w); splits++; }
    }
    // 볼록 다각형 귀 자르기(같은 직선 위 세 점은 건너뜀)
    const R = ring.slice();
    const P3 = (v) => T.abs.subarray(v * 3, v * 3 + 3);
    const area2 = (a, b, c) => { const A = P3(a), B = P3(b), C = P3(c); const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], wx = C[0] - A[0], wy = C[1] - A[1], wz = C[2] - A[2]; return Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx); };
    let guard = 0;
    while (R.length > 3 && guard++ < 1000) {
      let cut = -1;
      for (let i = 0; i < R.length; i++) {
        const a = R[(i + R.length - 1) % R.length], b = R[i], c = R[(i + 1) % R.length];
        if (area2(a, b, c) > 1e-10) { cut = i; break; }
      }
      if (cut < 0) break;
      const a = R[(cut + R.length - 1) % R.length], b = R[cut], c = R[(cut + 1) % R.length];
      ownTris.push(a, b, c, triFlag[t] & 1);
      R.splice(cut, 1);
    }
    if (R.length === 3 && area2(R[0], R[1], R[2]) > 1e-10) ownTris.push(R[0], R[1], R[2], triFlag[t] & 1);
  }
  // (라) 잠금: 자기 열린 변의 점 중 테두리 점과 같은 점이거나 테두리 변 위에 놓인 점 → 이웃 잎과 닿음(그 잎 번호 기록).
  const NV = T.n;
  const canonAll = new Int32Array(NV);
  for (let v = 0; v < NV; v++) canonAll[v] = canonOf(v);
  const cntAfter = new Map();
  for (let i = 0; i < ownTris.length; i += 4) {
    const cls = ownTris[i + 3];
    for (let j = 0; j < 3; j++) {
      const a = canonAll[ownTris[i + j]], b = canonAll[ownTris[i + ((j + 1) % 3)]];
      if (a === b) continue;
      const k = edgeKey(a, b) * 2 + cls;
      cntAfter.set(k, (cntAfter.get(k) ?? 0) + 1);
    }
  }
  const borderPt = new Set();
  for (const [k, n] of cntAfter) if (n === 1) { const e = Math.floor(k / 2); borderPt.add(Math.floor(e / 67108864)); borderPt.add(e % 67108864); }
  const haloLeavesAt = new Map(); // 점 무리 → 닿는 테두리 잎
  const haloEdges = [];
  for (let t = 0; t < nt; t++) {
    if (!(triFlag[t] & 2)) continue;
    for (let j = 0; j < 3; j++) {
      const r = canon[triV[t * 3 + j]];
      let s = haloLeavesAt.get(r); if (!s) { s = new Set(); haloLeavesAt.set(r, s); } s.add(triOwner[t]);
      haloEdges.push(triV[t * 3 + j], triV[t * 3 + ((j + 1) % 3)], triOwner[t]);
    }
  }
  // 테두리 변은 지나는 칸에, 점은 오차 상자 칸으로 찾는다
  const edgeGrid = new Map();
  for (let i = 0; i < haloEdges.length; i += 3) {
    const ia = haloEdges[i] * 3, ib = haloEdges[i + 1] * 3, A = T.abs;
    forCellsAlong(A[ia], A[ia + 1], A[ia + 2], A[ib], A[ib + 1], A[ib + 2], CELL, (ck) => { const l = edgeGrid.get(ck); if (l) { if (l[l.length - 1] !== i) l.push(i); } else edgeGrid.set(ck, [i]); });
  }
  const touch = new Map(); // 점 무리 → 잎 번호들
  for (const p of borderPt) {
    const s = new Set(haloLeavesAt.get(p) ?? []);
    const x = ptAbs[p * 3], y = ptAbs[p * 3 + 1], z = ptAbs[p * 3 + 2];
    forCellsNear(x, y, z, WELD, CELL, (ck) => {
      const l = edgeGrid.get(ck);
      if (l) for (const i of l) {
        if (s.has(haloEdges[i + 2])) continue;
        const ia = haloEdges[i] * 3, ib = haloEdges[i + 1] * 3, A = T.abs;
        const q = segParam(x, y, z, A[ia], A[ia + 1], A[ia + 2], A[ib], A[ib + 1], A[ib + 2]);
        if (q[1] <= WELD && q[0] > -1e-4 && q[0] < 1 + 1e-4) s.add(haloEdges[i + 2]);
      }
    });
    s.delete(task.leaf);
    if (s.size) touch.set(p, [...s]);
  }
  return finishNode(task, ctx, T, canonAll, touch, ownTris, null, { splits, locked: touch.size });
}

/**
 * 블록 하나 단계 쌓기 + 페이지 + 위로 넘길 것. T = 꼭짓점 표, canonAll = 꼭짓점 → 같은 점 번호, touch = 점 → 닿는 잎들,
 * ownTris = [a, b, c, 투명] (잎일 때) 또는 null, inputs = 아래 블록 덩어리(합칠 때).
 */
function finishNode(task, ctx, T, canonAll, touch, ownTris, inputs, extraStats) {
  const NV = T.n, origin = task.origin;
  // 잠금: 이 블록 밖 잎과 닿는 점
  const lockedPt = new Set();
  for (const [p, leaves] of touch) if (leaves.some((l) => !inside(task.cell, ctx.leafCells[l]))) lockedPt.add(p);
  const lock = new Uint8Array(NV), remap = new Uint32Array(NV);
  // 맞붙인 좌표(같은 점 = 같은 값): 점 무리 대표 꼭짓점의 좌표
  const firstOf = new Map();
  for (let v = 0; v < NV; v++) { const r = canonAll[v]; if (!firstOf.has(r)) firstOf.set(r, v); }
  const positions = new Float32Array(NV * 3), truePositions = new Float64Array(NV * 3);
  const dense = new Map();
  for (let v = 0; v < NV; v++) {
    const r = canonAll[v], f = firstOf.get(r);
    for (let a = 0; a < 3; a++) { positions[v * 3 + a] = T.abs[f * 3 + a] - origin[a]; truePositions[v * 3 + a] = T.abs[v * 3 + a] - origin[a]; }
    let d = dense.get(r); if (d === undefined) { d = dense.size; dense.set(r, d); }
    remap[v] = d;
    if (lockedPt.has(r)) lock[v] = 1;
  }
  const state = { positions, truePositions, remap, lock };
  const cap = Math.max(0.05, task.size / 32);
  const results = [];
  let depthEnd = task.startDepth ?? 0;
  for (const cls of [0, 1]) {
    let clusters, inputTriangles;
    if (ownTris) {
      const idx = [];
      for (let i = 0; i < ownTris.length; i += 4) if (ownTris[i + 3] === cls) idx.push(ownTris[i], ownTris[i + 1], ownTris[i + 2]);
      if (!idx.length) continue;
      clusters = originalClusters(Uint32Array.from(idx), positions, truePositions);
      inputTriangles = idx.length / 3;
    } else {
      clusters = inputs.filter((c) => c.cls === cls).map((c) => ({ indices: c.indices, refined: c.refined, ext: c.ext, bounds: { c: [c.bounds.c[0] - origin[0], c.bounds.c[1] - origin[1], c.bounds.c[2] - origin[2]], r: c.bounds.r, e: c.bounds.e } }));
      if (!clusters.length) continue;
      inputTriangles = clusters.reduce((a, c) => a + c.indices.length / 3, 0);
    }
    const r = buildLevels(state, clusters, { startDepth: task.startDepth ?? 0, final: task.root, cap, inputTriangles });
    depthEnd = Math.max(depthEnd, r.depth);
    results.push({ cls, ...r, inputTriangles });
  }
  // 페이지
  const dags = results.map((r) => ({ transparent: r.cls === 1, vt: T, groups: r.groups }));
  const { pages, groupPage } = dags.length ? planPages(task.node, dags, 0, false) : { pages: [], groupPage: [] };
  const encoded = pages.map((p) => encodePageV2(p, dags, groupPage, origin));
  // 아래 블록 페이지 → 이 블록 페이지 기댐(아래 그룹의 결과 덩어리가 이 블록 그룹에 들어옴)
  const extDeps = [];
  dags.forEach((d, di) => d.groups.forEach((g, gi) => { for (const c of g.clusters) if (c.refined === -2) extDeps.push([c.ext.page, groupPage[di][gi]]); }));
  const metas = pages.map((p, k) => ({
    c: p.clusters, v: p.vertices, t: p.triangles, deps: [...p.deps],
    box: p.box.map((v, i) => +(v + origin[i % 3]).toFixed(3)), err: p.error.map((e) => +e.toPrecision(4)), len: encoded[k].length,
  }));
  // 위로 넘길 것(뿌리가 아니면): 남은 덩어리 + 쓰는 꼭짓점 + 점 무리·닿는 잎
  let topsFile = null, topTriangles = 0;
  if (!task.root) {
    const used = new Map(), order = [];
    const tops = [];
    results.forEach((r, di) => {
      for (const c of r.top) {
        const idx = new Uint32Array(c.indices.length);
        for (let i = 0; i < c.indices.length; i++) { const v = c.indices[i]; let u = used.get(v); if (u === undefined) { u = order.length; used.set(v, u); order.push(v); } idx[i] = u; }
        let ext = null, refined = c.refined;
        if (c.refined >= 0) { const s = dags[di].groups[c.refined].simplified; ext = { pageLocal: groupPage[di][c.refined], simplified: { c: [s.c[0] + origin[0], s.c[1] + origin[1], s.c[2] + origin[2]], r: s.r, e: s.e } }; refined = -2; }
        else if (c.refined === -2) ext = c.ext;
        tops.push({ cls: r.cls, indices: idx, refined, ext, bounds: { c: [c.bounds.c[0] + origin[0], c.bounds.c[1] + origin[1], c.bounds.c[2] + origin[2]], r: c.bounds.r, e: c.bounds.e } });
        topTriangles += c.indices.length / 3;
      }
    });
    const n = order.length, S = makeTable(n), canonSub = new Uint32Array(n), denseSub = new Map();
    const touchSub = [];
    order.forEach((v, i) => {
      S.tile[i] = T.tile[v]; S.pos.set(T.pos.subarray(v * 3, v * 3 + 3), i * 3); S.color.set(T.color.subarray(v * 4, v * 4 + 4), i * 4);
      S.id[i] = T.id[v]; S.skin[i] = T.skin[v]; S.abs.set(T.abs.subarray(v * 3, v * 3 + 3), i * 3);
      const r = canonAll[v];
      let d = denseSub.get(r); if (d === undefined) { d = denseSub.size; denseSub.set(r, d); const t = touch.get(r); if (t) touchSub.push([d, t]); }
      canonSub[i] = d;
    });
    topsFile = path.join(ctx.work, 'tops', `n${task.node}.v8`);
    fs.writeFileSync(topsFile, v8.serialize({ depth: depthEnd, table: S, canon: canonSub, points: denseSub.size, touch: touchSub, clusters: tops }));
  }
  const stats = { inTri: results.reduce((a, r) => a + r.inputTriangles, 0), groups: results.reduce((a, r) => a + r.groups.length, 0), topTriangles, ...extraStats };
  return { node: task.node, metas, encoded, extDeps, topsFile, depth: depthEnd, stats };
}

/** 합치는 블록: 아래 블록들의 남은 덩어리 → 맞붙이기(잠갔던 이음끼리) → 단계 쌓기. */
function buildMerge(task, ctx) {
  const kids = task.children.map((c) => ({ ...v8.deserialize(fs.readFileSync(c.topsFile)), base: c.base }));
  let NV = 0, NPt = 0;
  for (const k of kids) { NV += k.table.n; NPt += k.points; }
  const T = makeTable(NV);
  T.n = NV;
  const canonAll = new Int32Array(NV), ptOwner = new Int32Array(NPt), ptAbs = new Float64Array(NPt * 3);
  const touchPt = new Map(), weldIds = [];
  const inputs = [];
  let v0 = 0, p0 = 0, startDepth = 0;
  kids.forEach((k, ki) => {
    startDepth = Math.max(startDepth, k.depth);
    const S = k.table;
    T.tile.set(S.tile.subarray(0, S.n), v0); T.pos.set(S.pos.subarray(0, S.n * 3), v0 * 3); T.color.set(S.color.subarray(0, S.n * 4), v0 * 4);
    T.id.set(S.id.subarray(0, S.n), v0); T.skin.set(S.skin.subarray(0, S.n), v0); T.abs.set(S.abs.subarray(0, S.n * 3), v0 * 3);
    for (let i = 0; i < S.n; i++) { const p = p0 + k.canon[i]; canonAll[v0 + i] = p; ptOwner[p] = ki; ptAbs.set(S.abs.subarray(i * 3, i * 3 + 3), p * 3); }
    for (const [d, leaves] of k.touch) { touchPt.set(p0 + d, leaves); weldIds.push(p0 + d); }
    for (const c of k.clusters) {
      const idx = new Uint32Array(c.indices.length);
      for (let i = 0; i < idx.length; i++) idx[i] = v0 + c.indices[i];
      let ext = c.ext;
      if (ext && ext.pageLocal !== undefined) ext = { page: k.base + ext.pageLocal, simplified: ext.simplified };
      inputs.push({ cls: c.cls, indices: idx, refined: c.refined, ext, bounds: c.bounds });
    }
    v0 += S.n; p0 += k.points;
  });
  // 잠갔던 이음 점끼리(다른 아래 블록) 맞붙이기
  const uf = new UnionFind(NPt);
  weldPoints(ptAbs, ptOwner, weldIds, uf, WELD);
  for (let v = 0; v < NV; v++) canonAll[v] = uf.find(canonAll[v]);
  const touch = new Map();
  for (const [p, leaves] of touchPt) {
    const r = uf.find(p), s = touch.get(r);
    if (!s) touch.set(r, [...leaves]); else for (const l of leaves) if (!s.includes(l)) s.push(l);
  }
  return finishNode({ ...task, startDepth }, ctx, T, canonAll, touch, null, inputs, {});
}

// ───────────────────────── 주 흐름 ─────────────────────────

if (isMainThread && process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
  const inDir = arg('in'), outDir = arg('out'), jobs = Number(arg('jobs', Math.max(1, os.cpus().length)));
  const work = path.resolve(arg('work', path.join(os.tmpdir(), 'mir-lab-blocks')));
  const LEAF = Number(arg('leaf', 300000));
  const region = arg('region') ? arg('region').split(',').map(Number) : null;
  if (!inDir || !outDir) { console.error('usage: --in <dir> --out <dir>'); process.exit(2); }
  const started = Date.now();
  const sec = () => Math.round((Date.now() - started) / 1000);
  const tileset = JSON.parse(fs.readFileSync(path.join(inDir, 'tileset.json'), 'utf8'));
  const uris = structureLeaves(tileset);
  fs.rmSync(work, { recursive: true, force: true });
  for (const d of ['chunks', 'tops']) fs.mkdirSync(path.join(work, d), { recursive: true });
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  // 모델 범위(구조물 타일 상자) → 뿌리 정육면체
  const boxOf = new Map();
  (function walk(n) { const u = n.content?.uri; if (u && n.boundingVolume?.box) boxOf.set(u, n.boundingVolume.box); for (const c of n.children ?? []) walk(c); })(tileset.root);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const u of uris) {
    const b = boxOf.get(u);
    if (!b) continue;
    for (let i = 0; i < 3; i++) { const h = Math.abs(b[3 + i]) + Math.abs(b[6 + i]) + Math.abs(b[9 + i]); lo[i] = Math.min(lo[i], b[i] - h); hi[i] = Math.max(hi[i], b[i] + h); }
  }
  const span = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) + 8;
  const D = Math.max(1, Math.ceil(Math.log2(span / FINE)));
  const frame = { o: lo.map((v) => Math.floor(v) - 2), D, region };
  console.log(`v2 블록: 타일 ${uris.length} · 뿌리 ${FINE * 2 ** D} m · 깊이 ${D} · 잎 ${LEAF.toLocaleString()} 삼각형 이하${region ? ` · 구역 ${region.join(',')}` : ''}`);

  /** 작업자 풀: tasks(배열 또는 끝없이 채워지는 줄) → onResult. */
  const runPool = (data, queue, onResult) => new Promise((resolve, reject) => {
    let alive = 0, busy = 0;
    const workers = [];
    const pump = () => {
      for (const w of workers) {
        if (w.busy) continue;
        const task = queue.next();
        if (!task) continue;
        w.busy = true; busy++;
        w.postMessage(task);
      }
      if (busy === 0 && queue.done()) { for (const w of workers) w.terminate(); }
    };
    for (let j = 0; j < jobs; j++) {
      const w = new Worker(fileURLToPath(import.meta.url), { workerData: { ...data, work, inDir }, resourceLimits: { maxOldGenerationSizeMb: 3072 } });
      alive++;
      w.busy = false;
      w.on('message', (msg) => {
        w.busy = false; busy--;
        if (msg.error) { reject(new Error(msg.error)); for (const x of workers) x.terminate(); return; }
        try { onResult(msg); } catch (e) { reject(e); return; }
        pump();
      });
      w.on('error', reject);
      w.on('exit', () => { if (--alive === 0) resolve(); });
      workers.push(w);
    }
    queue.wake = pump;
    pump();
  });
  const listQueue = (tasks) => { let i = 0; return { next: () => (i < tasks.length ? tasks[i++] : null), done: () => i >= tasks.length }; };

  // 1) 세기
  const fine = new Map();
  const tiles = new Array(uris.length);
  let counted = 0;
  await runPool({ phase: 'count', frame }, listQueue(uris.map((uri, k) => ({ kind: 'count', k, uri }))), (m) => {
    tiles[m.k] = m.ts;
    for (let i = 0; i < m.keys.length; i++) {
      const key = m.keys[i], e = fine.get(key), v = m.vals.subarray(i * 7, i * 7 + 7);
      if (!e) fine.set(key, Float64Array.from(v));
      else { e[0] += v[0]; for (let a = 0; a < 3; a++) { e[1 + a] = Math.min(e[1 + a], v[1 + a]); e[4 + a] = Math.max(e[4 + a], v[4 + a]); } }
    }
    if (++counted % 200 === 0 || counted === uris.length) console.log(`세기 ${counted}/${uris.length} · 4 m 칸 ${fine.size.toLocaleString()} · ${sec()} s`);
  });
  // 2) 나무: 칸마다 수 → 위로 합산 → 위에서부터 LEAF 넘는 칸만 나눔
  const levelCount = Array.from({ length: D + 1 }, () => new Map());
  for (const [key, e] of fine) {
    let z = key % 8192, rest = (key - z) / 8192, y = rest % 8192; rest = (rest - y) / 8192; let x = rest % 8192;
    for (let d = D; d >= 0; d--) {
      const k = nodeKey(d, x, y, z), m = levelCount[d];
      m.set(k, (m.get(k) ?? 0) + e[0]);
      x >>= 1; y >>= 1; z >>= 1;
    }
  }
  const leaves = [], leafMap = new Map(), nodes = []; // nodes: { cell, parent, children, leaf? }
  const visit = (d, x, y, z, parent) => {
    const n = levelCount[d].get(nodeKey(d, x, y, z)) ?? 0;
    if (!n) return;
    const id = nodes.length;
    nodes.push({ id, cell: [d, x, y, z], parent, children: [], tri: n });
    if (parent >= 0) nodes[parent].children.push(id);
    if (n <= LEAF || d === D) { nodes[id].leaf = leaves.length; leafMap.set(nodeKey(d, x, y, z), leaves.length); leaves.push(id); return; }
    for (let c = 0; c < 8; c++) visit(d + 1, x * 2 + (c & 1), y * 2 + ((c >> 1) & 1), z * 2 + ((c >> 2) & 1), id);
  };
  visit(0, 0, 0, 0, -1);
  // 한 아이만 있는 중간 칸은 건너뛰어도 되지만(일만 늘 뿐) 단순하게 그대로 둔다.
  const leafCells = leaves.map((id) => nodes[id].cell);
  const ext = new Float64Array(leaves.length * 6);
  for (let l = 0; l < leaves.length; l++) ext.set([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], l * 6);
  const leafOfMain = makeLeafOf(frame, leafMap);
  for (const [key, e] of fine) {
    const z = key % 8192; let rest = (key - z) / 8192; const y = rest % 8192; rest = (rest - y) / 8192; const x = rest % 8192;
    const l = leafOfMain(x, y, z);
    if (l === NO_LEAF) continue;
    const o = l * 6;
    for (let a = 0; a < 3; a++) { ext[o + a] = Math.min(ext[o + a], e[1 + a] - WELD); ext[o + 3 + a] = Math.max(ext[o + 3 + a], e[4 + a] + WELD); }
  }
  console.log(`나무: 칸 ${nodes.length} · 잎 ${leaves.length} · 가장 큰 잎 ${Math.max(...leaves.map((id) => nodes[id].tri)).toLocaleString()} 삼각형 · ${sec()} s`);
  // 3) 나누기
  const chunkIndex = Array.from({ length: leaves.length }, () => []);
  let split = 0;
  await runPool({ phase: 'split', frame, leafKeys: [...leafMap], ext, tiles }, listQueue(uris.map((uri, k) => ({ kind: 'split', k, uri }))), (m) => {
    for (const [leaf, off, len] of m.index) chunkIndex[leaf].push({ file: m.k, off, len });
    if (++split % 200 === 0 || split === uris.length) console.log(`나누기 ${split}/${uris.length} · ${sec()} s`);
  });
  const chunkBytes = fs.readdirSync(path.join(work, 'chunks')).reduce((a, f) => a + fs.statSync(path.join(work, 'chunks', f)).size, 0);
  console.log(`조각 ${(chunkBytes / 1048576).toFixed(0)} MB`);
  // 4·5) 블록 빌드(잎 먼저, 아래가 다 끝난 블록부터 합치기)
  const root = 0;
  const pageBase = new Int32Array(nodes.length).fill(-1);
  const nodeMeta = new Array(nodes.length);
  const topsOf = new Array(nodes.length), depthOf = new Int32Array(nodes.length);
  const pending = new Int32Array(nodes.length);
  for (const n of nodes) pending[n.id] = n.children.length;
  const extDepsAll = [];
  let badExt = 0;
  let pageCount = 0, doneNodes = 0;
  const totals = { triangles: 0, dagTriangles: 0, clusters: 0, pages: 0, bytes: 0, rootBytes: 0, splits: 0, locked: 0, nodes: nodes.length, leaves: leaves.length };
  const sizeOf = (cell) => FINE * 2 ** (D - cell[0]);
  const originOf = (cell) => { const s = sizeOf(cell); return [frame.o[0] + (cell[1] + 0.5) * s, frame.o[1] + (cell[2] + 0.5) * s, frame.o[2] + (cell[3] + 0.5) * s]; };
  const ready = [];
  for (const id of leaves) ready.push({ kind: 'leaf', node: id, leaf: nodes[id].leaf, chunks: chunkIndex[nodes[id].leaf], cell: nodes[id].cell, size: sizeOf(nodes[id].cell), origin: originOf(nodes[id].cell), root: id === root });
  const q = { next: () => ready.shift() ?? null, done: () => doneNodes === nodes.length };
  const rootPages = [];
  const rootBufs = [];
  await runPool({ phase: 'build', leafCells, tiles }, q, (m) => {
    const id = m.node, n = nodes[id];
    pageBase[id] = pageCount;
    pageCount += m.metas.length;
    topsOf[id] = m.topsFile; depthOf[id] = m.depth;
    for (const [childPage, local] of m.extDeps) {
      extDepsAll.push([childPage, pageBase[id] + local]);
      if (process.env.LAB_CHECK) {
        // 점검: 아래 페이지의 블록이 이 블록의 자손인가
        let owner = -1;
        for (let q = 0; q < nodes.length; q++) if (pageBase[q] >= 0 && childPage >= pageBase[q] && childPage < pageBase[q] + (nodeMeta[q]?.pages.length ?? 0)) { owner = q; break; }
        let a = owner;
        while (a >= 0 && a !== id) a = nodes[a].parent;
        if (a !== id && (badExt = (badExt ?? 0) + 1) <= 5) console.log(`점검: 블록 ${id}${JSON.stringify(nodes[id].cell)} 의 기댐이 자손 아닌 블록 ${owner}${JSON.stringify(nodes[owner]?.cell)} 페이지 ${childPage}`);
      }
    }
    // 페이지 파일
    let off = 0;
    const bufs = [];
    m.metas.forEach((meta, k) => {
      meta.deps = meta.deps.map((d) => pageBase[id] + d);
      if (id === root && !meta.deps.length) { rootPages.push(pageBase[id] + k); meta.file = 'roots.bin'; meta.rootIdx = rootBufs.length; rootBufs.push(Buffer.from(m.encoded[k])); return; }
      meta.off = off; off += meta.len; bufs.push(Buffer.from(m.encoded[k]));
    });
    fs.writeFileSync(path.join(outDir, `p${id}.bin`), Buffer.concat(bufs));
    // base: 이 블록 페이지의 전역 시작 번호(블록이 끝난 순서로 매김 — 기댐·바깥 페이지 번호가 이 번호를 쓴다)
    nodeMeta[id] = { file: `p${id}.bin`, cell: n.cell, base: pageBase[id], pages: m.metas };
    totals.pages += m.metas.length; totals.bytes += m.metas.reduce((a, p) => a + p.len, 0);
    for (const meta of m.metas) totals.dagTriangles += meta.t;
    if (n.leaf !== undefined) totals.triangles += m.stats.inTri;
    totals.splits += m.stats.splits ?? 0; totals.locked += m.stats.locked ?? 0;
    doneNodes++;
    if (doneNodes % 100 === 0 || doneNodes === nodes.length) console.log(`블록 ${doneNodes}/${nodes.length} · 원본 ${(totals.triangles / 1e6).toFixed(1)}M → 단계 전체 ${(totals.dagTriangles / 1e6).toFixed(1)}M · 페이지 ${totals.pages} · ${(totals.bytes / 1048576).toFixed(0)} MB · ${sec()} s`);
    // 위 블록 준비
    const p = n.parent;
    if (p >= 0 && --pending[p] === 0) {
      const P = nodes[p];
      ready.push({ kind: 'merge', node: p, cell: P.cell, size: sizeOf(P.cell), origin: originOf(P.cell), root: p === root,
        children: P.children.map((c) => ({ topsFile: topsOf[c], base: pageBase[c] })) });
    }
    q.wake?.();
  });
  // 6) 뿌리 페이지 → roots.bin, 기댐(아래 → 위) 붙이기, index.json
  let at = 0;
  const pageNode = new Int32Array(pageCount);
  for (let id = 0; id < nodes.length; id++) for (let k = 0; k < nodeMeta[id].pages.length; k++) pageNode[pageBase[id] + k] = id;
  const pageOf = (g) => (g >= 0 && g < pageCount ? nodeMeta[pageNode[g]].pages[g - pageBase[pageNode[g]]] : null);
  for (const [child, parentPage] of extDepsAll) { const p = pageOf(child); if (p && !p.deps.includes(parentPage)) p.deps.push(parentPage); }
  nodeMeta[root].pages.forEach((p) => { if (p.file === 'roots.bin') { p.off = at; at += p.len; delete p.rootIdx; } });
  fs.writeFileSync(path.join(outDir, 'roots.bin'), Buffer.concat(rootBufs));
  totals.rootBytes = at;
  // 지형(v1 과 같게)
  const tree = region ? [] : terrainTree(tileset);
  const missingTerrain = tree.filter((t) => !fs.existsSync(path.join(inDir, t.uri))).length;
  if (missingTerrain) console.warn(`지형 파일 ${missingTerrain}개가 없어 지형 없이 만듭니다.`);
  const terrain = missingTerrain ? [] : tree.map((t) => {
    const file = `terrain/${path.basename(t.uri)}`;
    fs.mkdirSync(path.join(outDir, 'terrain'), { recursive: true });
    fs.copyFileSync(path.join(inDir, t.uri), path.join(outDir, file));
    return { file, error: t.error, parent: t.parent, box: t.box };
  });
  const index = {
    v: FORMAT_VERSION, kind: 'mir-lab-clusters', createdAt: new Date().toISOString(), source: 'tiles3d-lite 원본 단계 · 공간 블록',
    limits: { page: PAGE_LIMITS, root: ROOT_LIMITS, clusterWords: CLUSTER_WORDS }, config: { ...DEFAULT_CONFIG, leaf: LEAF, weld: WELD, fine: FINE },
    totals: { ...totals, seconds: sec() },
    tiles: tiles.map((ts) => ({ t: ts.t, s: ts.s })),
    nodes: nodeMeta,
    roots: rootPages,
    terrain,
  };
  fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify(index));
  fs.rmSync(work, { recursive: true, force: true });
  console.log(JSON.stringify(index.totals));
} else if (!isMainThread) {
  await ready();
  const ctx = { work: workerData.work, tiles: workerData.tiles, leafCells: workerData.leafCells };
  let leafOf = null, haloOf = null;
  if (workerData.phase === 'split') {
    leafOf = makeLeafOf(workerData.frame, new Map(workerData.leafKeys));
    haloOf = makeExtIndex(workerData.ext);
  }
  parentPort.on('message', async (task) => {
    try {
      if (task.kind === 'count') {
        const r = await countTile(fs.readFileSync(path.join(workerData.inDir, task.uri)), workerData.frame);
        parentPort.postMessage({ k: task.k, ...r }, [r.keys.buffer, r.vals.buffer]);
      } else if (task.kind === 'split') {
        const index = await splitTile(fs.readFileSync(path.join(workerData.inDir, task.uri)), task.k, workerData.frame, leafOf, haloOf, path.join(ctx.work, 'chunks', `t${task.k}.bin`));
        parentPort.postMessage({ k: task.k, index });
      } else {
        const r = task.kind === 'leaf' ? buildLeaf(task, ctx) : buildMerge(task, ctx);
        parentPort.postMessage(r, r.encoded.map((e) => e.buffer));
      }
    } catch (e) {
      parentPort.postMessage({ error: `${task.kind} ${task.k ?? task.node}: ${e?.stack ?? e}` });
    }
  });
}
