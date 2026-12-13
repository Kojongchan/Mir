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
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { ready, DEFAULT_CONFIG, buildLevels, originalClusters } from './clod.mjs';
import { planPages, encodePageV2, PAGE_LIMITS, ROOT_LIMITS, CLUSTER_WORDS } from './pack.mjs';
import { terrainTree, structureLeaves } from './tileset.mjs';
import {
  WELD, FINE, NO_LEAF, UnionFind, nodeKey, weldPoints, segParam, forCellsAlong, forCellsNear, countTile, makeLeafOf, makeExtIndex, absOf,
  splitTile, readChunk, makeTable, growTable, inside,
} from './blocklib.mjs';

export const FORMAT_VERSION = 2;

// ───────────────────────── 4·5) 블록 빌드 ─────────────────────────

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
  if (process.env.LAB_NOWELD !== '1') weldPoints(ptAbs, ptTile, weldIds, uf, WELD);
  const canon = new Int32Array(T.n);
  for (let v = 0; v < T.n; v++) canon[v] = uf.find(canon0[v]);
  if (process.env.LAB_ZIP === '1') {
    // 지퍼 맞붙이기: 다른 타일의 열린 변끼리 양 끝점이 1:1 로 맞는 곳(맞닿은 면의 이음)만 꿰맨다. 어긋나거나(T자) 셋 이상 얽힌 곳은
    // 꿰매지 않는다 — 얽힌 점은 단순화가 줄이지 못해(비다양체) 같은 거리에서 삼각형이 2~3배였다.
    const pairCount = new Map(), pairTiles = new Map();
    for (const [k, n] of cnt0) {
      if (n !== 1) continue;
      const e = Math.floor(k / 2), a0 = Math.floor(e / 67108864), b0 = e % 67108864;
      const a = uf.find(a0), b = uf.find(b0);
      if (a === b) continue;
      const ek = edgeKey(a, b);
      pairCount.set(ek, (pairCount.get(ek) ?? 0) + 1);
      const t = ptTile[a0], s0 = pairTiles.get(ek);
      if (s0 === undefined) pairTiles.set(ek, t); else if (s0 !== t) pairTiles.set(ek, -1);
    }
    const zipped = new Uint8Array(NP);
    for (const [ek, n] of pairCount) if (n === 2 && pairTiles.get(ek) === -1) { zipped[Math.floor(ek / 67108864)] = 1; zipped[ek % 67108864] = 1; }
    let kept = 0, undone = 0;
    for (let v = 0; v < T.n; v++) {
      const r = canon[v];
      if (r !== canon0[v] && !zipped[r]) { canon[v] = canon0[v]; undone++; } else if (r !== canon0[v]) kept++;
    }
    if (process.env.LAB_TRACE) fs.appendFileSync(process.env.LAB_TRACE, JSON.stringify({ zip: { kept, undone, pairs: [...pairCount.values()].filter((n) => n === 2).length } }) + '\n');
  }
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
    if (process.env.LAB_NOTJ === '1' || (!onEdge[0].length && !onEdge[1].length && !onEdge[2].length)) { ownTris.push(vs[0], vs[1], vs[2], triFlag[t] & 1); continue; }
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
  if (process.env.LAB_NOLOCK !== '1') for (const [p, leaves] of touch) if (leaves.some((l) => !inside(task.cell, ctx.leafCells[l]))) lockedPt.add(p);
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
    const trace = process.env.LAB_TRACE ? [] : null;
    const r = buildLevels(state, clusters, { startDepth: task.startDepth ?? 0, final: task.root, cap, inputTriangles, trace });
    if (trace) fs.appendFileSync(process.env.LAB_TRACE, JSON.stringify({ node: task.node, cell: task.cell, kind: ownTris ? 'leaf' : 'merge', cls, locked: lockedPt.size, inputTriangles, top: r.top.length, trace }) + '\n');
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
  // 합치는 블록도 한도를 가장 작은 것부터(덩어리마다 자기 오차가 한도를 넘을 때까지 기다림 — clod buildLevels).
  // 단계 번호(depth)는 블록 안 순서일 뿐이라(페이지 순서·기댐은 블록 안에서만) 0 부터 다시 센다.
  void startDepth;
  return finishNode({ ...task, startDepth: 0 }, ctx, T, canonAll, touch, null, inputs, {});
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
      const w = new Worker(fileURLToPath(import.meta.url), { workerData: { ...data, work, inDir }, resourceLimits: { maxOldGenerationSizeMb: Number(process.env.LAB_WORKER_MB || 3072) } });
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
