// 신엔진 시험(D41) 데이터 빌더 v3 — 모델 전체를 하나의 클러스터 단계 그래프로(Nanite·meshoptimizer clusterlod 방식).
//
// v2(공간 블록 8분할 나무)는 블록 경계가 위 블록에서 합쳐질 때까지 여러 단계 잠겨 경계 띠가 원본으로 남았다(같은 거리 삼각형 3~4배).
// 최신 방식은 메시 전체를 단계별로 처리한다: 단계마다 이웃 덩어리를 새로 묶고(묶음 경계만 그 단계에서 잠금) 절반으로 줄인 뒤 다시 덩어리로.
// 전체 모델(2억 삼각형)을 한 번에 메모리에 둘 수 없어, 단계마다 덩어리를 공간 순서로 정렬해 창(window)으로 나눠 처리하고
// 창 경계를 단계마다 반 칸씩 엇갈려 어느 경계도 한 단계 넘게 잠기지 않게 한다. 창 밖과 공유하는 점은 그 단계에서만 잠근다.
// 타일 사이 이음은 양 끝점이 1:1 로 맞는 열린 변끼리만 같은 점으로(지퍼) — 얽힌 점(비다양체)은 단순화가 줄이지 못한다.
//
// 사용: node dag.mjs --in <tiles3d-lite 폴더> --out <출력> [--work <작업 폴더>] [--jobs N] [--leaf 100000] [--window 2048] [--region x0,y0,x1,y1]
// 출력 형식은 v2 와 같다(index.json: tiles·nodes(base)·roots·terrain, 페이지 'MLP1') — 엔진은 그대로.
import fs from 'node:fs';
import os from 'node:os';
import v8 from 'node:v8';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { MeshoptEncoder } from 'meshoptimizer';
import { ready, DEFAULT_CONFIG, partition, simplifyGroup, clusterize, sphereOf, mergeSpheres, uniqueOf } from './clod.mjs';
import { PAGE_LIMITS, CLUSTER_WORDS } from './pack.mjs';
import { terrainTree, structureLeaves } from './tileset.mjs';
import { WELD, FINE, NO_LEAF, UnionFind, nodeKey, weldPoints, countTile, makeLeafOf, makeExtIndex, splitTile, readChunk, absOf } from './blocklib.mjs';
import { joinTContacts } from './tjoin.mjs';

export const FORMAT_VERSION = 2;
const NONE = 0xffffffff;
const BIG = 3.0e38;

// ───────────────────────── 덩어리(cluster) 기록 ─────────────────────────
// 꼭짓점 기록: 원본 타일·int16 위치(그리기용 — 원본 그대로) + 색·부재·감싸는 부재 + 같은 점 열쇠(khi, klo).
// 같은 점 열쇠 = 그 점 무리 대표(타일, int16 위치): khi = 타일 × 65536 + (x + 32768), klo = (y + 32768) × 65536 + (z + 32768).
// 단순화는 대표의 위치(같은 점은 같은 값)로 한다 — 그리는 위치는 각자 원본(차이 ≤ 6 mm).

function emptyCluster(cls, n, ntri) {
  return {
    cls, n, tile: new Uint16Array(n), pos: new Int16Array(n * 3), color: new Uint8Array(n * 4), id: new Uint32Array(n), skin: new Uint32Array(n),
    khi: new Uint32Array(n), klo: new Uint32Array(n), idx: new Uint8Array(ntri * 3), lod: [0, 0, 0, 0, 0], cull: [0, 0, 0, 0], refined: null,
  };
}

/** 열쇠 → 대표 위치(타일셋 좌표, Float64). */
function keyPos(tiles, khi, klo, out, o) {
  const tile = khi >>> 16, x = (khi & 0xffff) - 32768, y = (klo >>> 16) - 32768, z = (klo & 0xffff) - 32768;
  absOf(tiles[tile], x, y, z, out, o);
}

// ───────────────────────── 창 하나: 묶기 → 잠금 → 단순화 → 다시 덩어리 ─────────────────────────

/**
 * 창(덩어리 목록 own, 이웃 창 덩어리 halo)을 한 단계 처리.
 * 반환: groups(끝난 묶음: 단순화된 구 + 구성원 덩어리), next(다음 단계 덩어리: 단순화 결과 + 못 줄여 넘긴 것), stats.
 */
function processWindow(own, halo, level, tiles, cfg, final, eligible = null) {
  const limit = cfg.baseError * 2 ** level;
  // 창 꼭짓점 공간(메모리 아끼게 형식 배열 + 정렬로): 같은 (같은 점 열쇠, 부재, 감싸는 부재, 색) = 한 꼭짓점.
  // 그리는 위치(타일·int16)는 열쇠에서 나오므로(prepLeaf) 열쇠가 같으면 위치도 같다.
  let N0 = 0;
  for (const c of own) N0 += c.n;
  const iKhi = new Uint32Array(N0), iKlo = new Uint32Array(N0), iId = new Uint32Array(N0), iSkin = new Uint32Array(N0), iCol = new Uint32Array(N0);
  const base = new Uint32Array(own.length);
  let at = 0;
  own.forEach((c, k) => {
    base[k] = at;
    for (let i = 0; i < c.n; i++, at++) {
      iKhi[at] = c.khi[i]; iKlo[at] = c.klo[i]; iId[at] = c.id[i]; iSkin[at] = c.skin[i];
      iCol[at] = (c.color[i * 4] | (c.color[i * 4 + 1] << 8) | (c.color[i * 4 + 2] << 16) | (c.color[i * 4 + 3] << 24)) >>> 0;
    }
  });
  const ord = new Uint32Array(N0);
  for (let i = 0; i < N0; i++) ord[i] = i;
  ord.sort((a, b) => (iKhi[a] - iKhi[b]) || (iKlo[a] - iKlo[b]) || (iId[a] - iId[b]) || (iSkin[a] - iSkin[b]) || (iCol[a] - iCol[b]));
  // 한 번 훑어 꼭짓점·같은 점(canon)·잠금 열쇠(같은 점, 부재) 번호를 매긴다.
  const vOf = new Uint32Array(N0);
  const first = []; // 꼭짓점마다 대표 인스턴스
  const canonOf = [], lkOf = [];
  let NC = 0, NL = 0;
  for (let j = 0; j < N0; j++) {
    const i = ord[j];
    if (j > 0) {
      const p = ord[j - 1];
      const sameKey = iKhi[i] === iKhi[p] && iKlo[i] === iKlo[p];
      const sameLock = sameKey && iId[i] === iId[p];
      const sameVert = sameLock && iSkin[i] === iSkin[p] && iCol[i] === iCol[p];
      if (sameVert) { vOf[i] = first.length - 1; continue; }
      if (!sameKey) NC++;
      if (!sameLock) NL++;
    }
    vOf[i] = first.length;
    first.push(i); canonOf.push(NC); lkOf.push(NL);
  }
  NL++;
  const NV = first.length;
  let cap = NV + 64;
  const V = { tile: new Uint16Array(cap), pos: new Int16Array(cap * 3), color: new Uint8Array(cap * 4), id: new Uint32Array(cap), skin: new Uint32Array(cap), khi: new Uint32Array(cap), klo: new Uint32Array(cap) };
  const remap = Uint32Array.from(canonOf), lk = Uint32Array.from(lkOf);
  for (let v = 0; v < NV; v++) {
    const i = first[v];
    V.khi[v] = iKhi[i]; V.klo[v] = iKlo[i]; V.id[v] = iId[i]; V.skin[v] = iSkin[i];
    V.tile[v] = iKhi[i] >>> 16; V.pos[v * 3] = (iKhi[i] & 0xffff) - 32768; V.pos[v * 3 + 1] = (iKlo[i] >>> 16) - 32768; V.pos[v * 3 + 2] = (iKlo[i] & 0xffff) - 32768;
    const col = iCol[i];
    V.color[v * 4] = col & 255; V.color[v * 4 + 1] = (col >>> 8) & 255; V.color[v * 4 + 2] = (col >>> 16) & 255; V.color[v * 4 + 3] = col >>> 24;
  }
  const clusterIdx = own.map((c, k) => {
    const idx = new Uint32Array(c.idx.length), b = base[k];
    for (let i = 0; i < idx.length; i++) idx[i] = vOf[b + c.idx[i]];
    return idx;
  });
  // 위치: 대표 위치(같은 점 = 같은 값), 창 중심 기준 Float32(단순화) + Float64(구)
  let abs = new Float64Array(cap * 3);
  let cx = 0, cy = 0, cz = 0;
  for (let v = 0; v < NV; v++) { keyPos(tiles, V.khi[v], V.klo[v], abs, v * 3); cx += abs[v * 3]; cy += abs[v * 3 + 1]; cz += abs[v * 3 + 2]; }
  const origin = NV ? [cx / NV, cy / NV, cz / NV] : [0, 0, 0];
  let positions = new Float32Array(cap * 3);
  for (let v = 0; v < NV; v++) for (let a = 0; a < 3; a++) positions[v * 3 + a] = abs[v * 3 + a] - origin[a];
  // 새 꼭짓점(위치 = 기존 꼭짓점 src, 색·번호 = 부재 견본 tpl) — 이음이 다른 부재 쪽으로 줄었을 때 그 삼각형 부재의 꼭짓점
  let count = NV;
  const addVertex = (src, tpl) => {
    if (count >= cap) {
      const n = cap * 2, grow = (a, k) => { const b = new a.constructor(n * k); b.set(a); return b; };
      V.tile = grow(V.tile, 1); V.pos = grow(V.pos, 3); V.color = grow(V.color, 4); V.id = grow(V.id, 1); V.skin = grow(V.skin, 1); V.khi = grow(V.khi, 1); V.klo = grow(V.klo, 1);
      abs = grow(abs, 3); positions = grow(positions, 3); cap = n;
    }
    const v = count++;
    V.tile[v] = V.tile[src]; V.pos.set(V.pos.subarray(src * 3, src * 3 + 3), v * 3); V.khi[v] = V.khi[src]; V.klo[v] = V.klo[src];
    V.id[v] = V.id[tpl]; V.skin[v] = V.skin[tpl]; V.color.set(V.color.subarray(tpl * 4, tpl * 4 + 4), v * 4);
    abs.set(abs.subarray(src * 3, src * 3 + 3), v * 3); positions.set(positions.subarray(src * 3, src * 3 + 3), v * 3);
    return v;
  };
  // 부재 사이 이음(한 면이 부재만 나뉜 곳): 모서리 하나를 정확히 두 삼각형이 쓰고 그 둘이 다른 부재면, 그 모서리 양 끝점은
  // 두 부재를 함께 다룬다(위치 같게 · 잠금 같게) — 사면 조각·소단처럼 이어진 면이 멀리서 벌어지지 않게(흰 점선).
  // 한 점에서 맞닿기만 한 부재(모서리를 같이 쓰지 않음)는 따로 — 그래야 여러 겹 봉합선으로 굳지 않는다.
  const NCC = NV ? remap[NV - 1] + 1 : 0;
  const coupled = new Uint8Array(NCC);
  const seamObjs = new Map(); // 이음 점 → 그 이음을 이루는 부재들(이 부재들의 꼭짓점만 합친다 — 그 점에 닿기만 한 다른 부재까지 합치면 나비넥타이 꼬임 → 고정)
  const addSeam = (c, id) => { let l = seamObjs.get(c); if (!l) { l = []; seamObjs.set(c, l); } if (!l.includes(id)) l.push(id); };
  if (process.env.LAB_COUPLE !== '0') {
    // 부재 크기(창 안 상자 대각선): 이번 단계 오차 한도의 K 배보다 작은 부재는 잇지 않는다(LAB_CPK) — 작은 부품이 큰 면에 이어지면
    // 「오차보다 작은 조각 지우기」가 안 되어 거친 단계에 남는다. 그 크기에서 틈은 화면 몇 화소 이하.
    const K = Number(process.env.LAB_CPK || 0), big = new Set();
    if (K > 0) {
      const box = new Map();
      for (let v = 0; v < NV; v++) {
        let b = box.get(V.id[v]); if (!b) { b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]; box.set(V.id[v], b); }
        for (let a = 0; a < 3; a++) { const x = abs[v * 3 + a]; if (x < b[a]) b[a] = x; if (x > b[a + 3]) b[a + 3] = x; }
      }
      for (const [id, b] of box) if (Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) >= K * limit) big.add(id);
    }
    const edges = new Map(); // (점, 점) → [수, 첫 부재, 둘째 부재]
    for (let k = 0; k < own.length; k++) {
      const idx = clusterIdx[k];
      for (let t = 0; t < idx.length; t += 3) for (let j = 0; j < 3; j++) {
        const va = idx[t + j], a = remap[va], b = remap[idx[t + ((j + 1) % 3)]];
        if (a === b) continue;
        const key = a < b ? a * 67108864 + b : b * 67108864 + a, id = V.id[va];
        const e = edges.get(key);
        if (e === undefined) { edges.set(key, [1, id, -1]); continue; }
        e[0]++;
        if (id !== e[1] && e[2] === -1) e[2] = id;
      }
    }
    for (const [key, e] of edges) {
      if (e[0] !== 2 || e[2] === -1) continue;
      if (K > 0 && (!big.has(e[1]) || !big.has(e[2]))) continue;
      if (eligible && (!eligible.has(e[1]) || !eligible.has(e[2]))) continue; // 이음 처리 대상 부재끼리만
      const a = Math.floor(key / 67108864), b = key % 67108864;
      coupled[a] = 1; coupled[b] = 1;
      addSeam(a, e[1]); addSeam(a, e[2]); addSeam(b, e[1]); addSeam(b, e[2]);
    }
    // 세 부재 이상이 한 변을 쓰는 곳(합치면 비다양체 → 단순화가 그 끝점을 고정해 거친 단계가 멈춘다)은 이음에서 뺀다(LAB_NMFREE).
    if (process.env.LAB_NMFREE !== '0') {
      for (let pass = 0; pass < 2; pass++) {
        const cnt = new Map();
        for (let k = 0; k < own.length; k++) {
          const idx = clusterIdx[k];
          for (let t = 0; t < idx.length; t += 3) for (let j = 0; j < 3; j++) {
            const va = idx[t + j], vb = idx[t + ((j + 1) % 3)], a = remap[va], b = remap[vb];
            if (a === b || !coupled[a] || !coupled[b] || !seamObjs.get(a)?.includes(V.id[va]) || !seamObjs.get(b)?.includes(V.id[vb])) continue;
            const key = a < b ? a * 67108864 + b : b * 67108864 + a;
            cnt.set(key, (cnt.get(key) ?? 0) + 1);
          }
        }
        let n = 0;
        for (const [key, c] of cnt) if (c >= 3) { const a = Math.floor(key / 67108864), b = key % 67108864; coupled[a] = 0; coupled[b] = 0; seamObjs.delete(a); seamObjs.delete(b); n++; }
        if (!n) break;
      }
    }
  }
  // 단순화용 위치: 부재마다 아주 작게(≤ 1.2 mm) 통째로 옮긴다. 단순화 도구는 위치가 똑같은 꼭짓점을 한 점(봉합선)으로 보는데,
  // 서로 다른 부재가 맞닿은 점까지 한 점으로 보면 여러 겹 봉합선이 되어 움직이지 않는다(중간 단계 +17~32 %).
  // 부재 통째 이동이라 부재 안 오차는 그대로이고, 결과는 원래 꼭짓점 번호라 그리는 위치는 원본 그대로다. 이음 점은 옮기지 않는다.
  const joined = new Uint8Array(NV);
  for (let v = 0; v < NV; v++) { const c = remap[v]; if (coupled[c] && seamObjs.get(c)?.includes(V.id[v])) joined[v] = 1; }
  let simpPos = positions;
  if (process.env.LAB_SIMPL !== 'split') {
    simpPos = new Float32Array(positions.length);
    for (let v = 0; v < NV; v++) {
      if (joined[v]) { simpPos[v * 3] = positions[v * 3]; simpPos[v * 3 + 1] = positions[v * 3 + 1]; simpPos[v * 3 + 2] = positions[v * 3 + 2]; continue; }
      const h = Math.imul(V.id[v] >>> 0, 2654435761) >>> 26; // 6비트
      simpPos[v * 3] = positions[v * 3] + ((h & 3) + 1) * 0.0003;
      simpPos[v * 3 + 1] = positions[v * 3 + 1] + (((h >> 2) & 3) + 1) * 0.0003;
      simpPos[v * 3 + 2] = positions[v * 3 + 2] + (((h >> 4) & 3) + 1) * 0.0003;
    }
  }
  // 창 밖(이웃 창 덩어리)과 공유하는 점 = 이번 단계 잠금(부재 가리지 않고 — 창 경계는 적고 한 단계뿐). 둘 다 열쇠 순으로 정렬돼 나란히 훑는다.
  const outsideC = new Uint8Array(NCC);
  if (halo && halo.n) {
    let h = 0;
    for (let v = 0; v < NV; v++) {
      if (v > 0 && remap[v] === remap[v - 1]) continue;
      const a = V.khi[v], b = V.klo[v];
      while (h < halo.n && (halo.khi[h] < a || (halo.khi[h] === a && halo.klo[h] < b))) h++;
      if (h < halo.n && halo.khi[h] === a && halo.klo[h] === b) outsideC[remap[v]] = 1;
    }
  }
  // 잠금 열쇠: 이음 점은 점만(두 부재 함께), 나머지는 (점, 부재)
  const NK = NL + NCC;
  const lockOf = new Uint32Array(NV);
  for (let v = 0; v < NV; v++) lockOf[v] = joined[v] ? NL + remap[v] : lk[v];
  const groups = [], next = [], stats = { groups: 0, carried: 0, stuck: 0, reduced: 0, triIn: 0, triOut: 0, points: NCC, outside: 0, sharedPts: 0, coupled: 0 };
  for (let i = 0; i < NCC; i++) { stats.outside += outsideC[i]; stats.coupled += coupled[i]; }
  const toWin = (b) => ({ c: [b[0] - origin[0], b[1] - origin[1], b[2] - origin[2]], r: b[3], e: b[4] ?? 0 });
  const fromWin = (s) => [s.c[0] + origin[0], s.c[1] + origin[1], s.c[2] + origin[2], s.r, s.e];
  for (const cls of [0, 1]) {
    const members = [];
    own.forEach((c, i) => { if (c.cls === cls) members.push(i); });
    if (!members.length) continue;
    const clusters = members.map((i) => ({ indices: clusterIdx[i], bounds: toWin(own[i].lod), src: own[i] }));
    // 마지막(뿌리): 남은 것을 하나의 「늘 그림」 묶음으로
    if (final) {
      groups.push({ simplified: [...fromWin(mergeSpheres(clusters.map((c) => c.bounds))).slice(0, 4), Infinity], members: clusters.map((c) => c.src) });
      continue;
    }
    const growK = Number(process.env.LAB_RGROW || 0) || Infinity;
    const parts = process.env.LAB_PART === 'old' ? partition(clusters, remap, cfg.partitionSize) : partitionCompact(clusters, remap, cfg.partitionSize, growK);
    // 잠금: 다른 묶음(이 창 안)도 쓰는 잠금 열쇠 + 창 밖과 공유하는 점
    const owner = new Int32Array(NK).fill(-1), shared = new Uint8Array(NK);
    parts.forEach((ms, g) => { for (const ci of ms) for (const v of clusters[ci].indices) { const i = lockOf[v]; if (owner[i] === -1) owner[i] = g; else if (owner[i] !== g) shared[i] = 1; } });
    const locks = new Uint8Array(NV);
    for (let v = 0; v < NV; v++) locks[v] = shared[lockOf[v]] | outsideC[remap[v]];
    for (let i = 0; i < NK; i++) if (owner[i] >= 0 && shared[i]) stats.sharedPts++;
    // 점검: 이음 점(열쇠 ≥ NL)이 묶음 경계에 걸리는 비율 vs 나머지
    for (let i = 0; i < NK; i++) if (owner[i] >= 0) { if (i >= NL) { stats.cpUsed = (stats.cpUsed ?? 0) + 1; if (shared[i]) stats.cpLocked = (stats.cpLocked ?? 0) + 1; } else { stats.npUsed = (stats.npUsed ?? 0) + 1; if (shared[i]) stats.npLocked = (stats.npLocked ?? 0) + 1; } }
    // 단순화 위상(LAB_TOPO): 부재 이음 점은 두 부재 꼭짓점을 한 꼭짓점으로 → 이음이 안쪽 변처럼 자유롭게 줄고(봉합선·복잡 꼭짓점으로 굳지 않음)
    // 두 부재가 같은 점을 쓰므로 틈이 없다. 결과 삼각형은 자기 부재 꼭짓점으로 되돌린다.
    // 기본 끔: 한 꼭짓점으로 합치면 단순화가 두 부재 경계를 넘나들어 결과 삼각형의 부재가 띠 모양으로 섞였다(사면 1276·1281번
    // 줄무늬 — 선택·숨기기가 엉뚱한 띠까지). 봉합선(두 부재 꼭짓점을 따로, 이음을 따라서만 함께 줄임)이 부재 경계를 지킨다.
    const topo = process.env.LAB_TOPO === '1';
    const topoOf = new Int32Array(NV), topoRep = [], atCanon = new Map(), tplOf = new Map(), idsAt = new Map();
    const isCoupledT0 = (t) => joined[topoRep[t]] === 1;
    let topoPos = null, topoLock = null;
    if (topo) {
      const cT = new Map();
      for (const c of clusters) for (const v of c.indices) { if (!tplOf.has(V.id[v])) tplOf.set(V.id[v], v); }
      for (let v = 0; v < NV; v++) {
        const c = remap[v];
        if (joined[v]) {
          let t = cT.get(c); if (t === undefined) { t = topoRep.length; cT.set(c, t); topoRep.push(v); }
          topoOf[v] = t;
          const k = `${c}:${V.id[v]}`; if (!atCanon.has(k)) atCanon.set(k, v);
          let l = idsAt.get(c); if (!l) { l = []; idsAt.set(c, l); } if (!l.includes(V.id[v])) l.push(V.id[v]);
        } else { topoOf[v] = topoRep.length; topoRep.push(v); }
      }
      topoPos = new Float32Array(topoRep.length * 3); topoLock = new Uint8Array(topoRep.length);
      // 점검: 위상에서 세 삼각형 이상이 쓰는 변(비다양체) — 단순화가 그 끝점을 고정한다
      if (process.env.LAB_TOPOSTAT === '1') {
        const em = new Map();
        for (const c of clusters) for (let i = 0; i < c.indices.length; i += 3) for (let j = 0; j < 3; j++) {
          const a = topoOf[c.indices[i + j]], b = topoOf[c.indices[i + ((j + 1) % 3)]];
          if (a === b) continue;
          const k = a < b ? a * 67108864 + b : b * 67108864 + a;
          em.set(k, (em.get(k) ?? 0) + 1);
        }
        const nm = new Set();
        let nmE = 0, nmECoupled = 0;
        for (const [k, n] of em) if (n >= 3) { nmE++; const a = Math.floor(k / 67108864), b = k % 67108864; nm.add(a); nm.add(b); if (isCoupledT0(a) || isCoupledT0(b)) nmECoupled++; }
        stats.nmEdges = (stats.nmEdges ?? 0) + nmE; stats.nmEdgesCoupled = (stats.nmEdgesCoupled ?? 0) + nmECoupled; stats.nmVerts = (stats.nmVerts ?? 0) + nm.size; stats.topoVerts = (stats.topoVerts ?? 0) + topoRep.length; stats.topoEdges = (stats.topoEdges ?? 0) + em.size;
      }
      topoRep.forEach((v, t) => { topoPos[t * 3] = simpPos[v * 3]; topoPos[t * 3 + 1] = simpPos[v * 3 + 1]; topoPos[t * 3 + 2] = simpPos[v * 3 + 2]; });
      for (let v = 0; v < NV; v++) if (locks[v]) topoLock[topoOf[v]] = 1;
    }
    const isCoupledT = (t) => joined[topoRep[t]] === 1;
    void isCoupledT;
    const backToWindow = (ti) => {
      const out = new Uint32Array(ti.length);
      for (let i = 0; i < ti.length; i += 3) {
        // 이 삼각형의 부재: 이음 아닌 꼭짓점들 중 많은 쪽, 모두 이음이면 세 점에 공통인 부재
        const cand = [];
        for (let j = 0; j < 3; j++) if (!isCoupledT(ti[i + j])) cand.push(V.id[topoRep[ti[i + j]]]);
        let obj;
        if (cand.length) obj = cand.sort((a, b) => cand.filter((x) => x === b).length - cand.filter((x) => x === a).length)[0];
        else {
          const sets = [0, 1, 2].map((j) => idsAt.get(remap[topoRep[ti[i + j]]]) ?? []);
          obj = sets[0].find((x) => sets[1].includes(x) && sets[2].includes(x)) ?? sets[0][0];
        }
        for (let j = 0; j < 3; j++) {
          const t = ti[i + j], r = topoRep[t];
          let v;
          if (!isCoupledT(t) && V.id[r] === obj) v = r;
          else {
            const k = `${remap[r]}:${obj}`;
            v = atCanon.get(k);
            if (v === undefined) { v = addVertex(r, tplOf.get(obj) ?? r); atCanon.set(k, v); stats.added = (stats.added ?? 0) + 1; }
          }
          out[i + j] = v;
        }
      }
      return out;
    };
    for (const ms of parts) {
      const group = ms.map((i) => clusters[i]);
      let total = 0;
      for (const c of group) total += c.indices.length;
      const merged = new Uint32Array(total);
      let o = 0;
      for (const c of group) { merged.set(c.indices, o); o += c.indices.length; }
      stats.triIn += total / 3;
      const bounds = mergeSpheres(group.map((c) => c.bounds));
      // 목표 = 이번 단계 오차 한도 안에서 최대한(0). 「단계마다 절반」(0.5)은 500 m 구역 같은 시점 50.2만 vs 35.9만으로 무거웠다.
      const ratio = process.env.LAB_RATIO !== undefined ? Number(process.env.LAB_RATIO) : 0;
      let s;
      if (!merged.length) s = { indices: new Uint32Array(0), error: 0 };
      else if (topo) {
        const mt = new Uint32Array(merged.length);
        for (let i = 0; i < merged.length; i++) mt[i] = topoOf[merged[i]];
        const r = simplifyGroup(mt, topoPos, topoLock, Math.floor((merged.length / 3) * ratio) * 3, Math.max(limit, bounds.e), cfg);
        s = { indices: backToWindow(r.indices), error: r.error };
      } else if (process.env.LAB_SIMPL === 'split') s = simplifyByObject(merged, positions, locks, ratio, Math.max(limit, bounds.e), cfg, V.id);
      else if (process.env.LAB_THIN !== '0') s = simplifyThinAware(merged, positions, simpPos, locks, ratio, Math.max(limit, bounds.e), cfg, stats);
      else s = simplifyGroup(merged, simpPos, locks, Math.floor((merged.length / 3) * ratio) * 3, Math.max(limit, bounds.e), cfg);
      if (s.indices.length > merged.length * cfg.simplifyThreshold) {
        if (limit < cfg.maxError) { stats.carried++; for (const c of group) next.push(c.src); stats.triOut += total / 3; continue; }
        stats.stuck++;
        groups.push({ simplified: [...fromWin(bounds).slice(0, 4), Infinity], members: group.map((c) => c.src) });
        continue;
      }
      stats.reduced++;
      bounds.e = Math.max(bounds.e, s.error);
      const gi = groups.length;
      const simplified = fromWin(bounds);
      groups.push({ simplified, members: group.map((c) => c.src) });
      const outs = clusterize(s.indices, positions, cfg, gi);
      for (const oc of outs) next.push(toCluster(oc.indices, cls, V, abs, simplified, gi));
      // 묶음이 통째로 지워졌으면 길만 가리키는 빈 덩어리(그 묶음 페이지를 요청하게)
      if (!outs.length) next.push(toCluster(new Uint32Array(0), cls, V, abs, simplified, gi));
      stats.triOut += s.indices.length / 3;
    }
  }
  stats.groups = groups.length;
  return { groups, next, stats };
}

/** 두 구를 감싸는 구. */
function merge2(a, b) {
  const dx = b.c[0] - a.c[0], dy = b.c[1] - a.c[1], dz = b.c[2] - a.c[2], d = Math.hypot(dx, dy, dz);
  if (d + b.r <= a.r) return { c: [...a.c], r: a.r };
  if (d + a.r <= b.r) return { c: [...b.c], r: b.r };
  const r = (d + a.r + b.r) / 2, k = (r - a.r) / d;
  return { c: [a.c[0] + dx * k, a.c[1] + dy * k, a.c[2] + dz * k], r };
}

/**
 * 덩어리 묶기(공간이 촘촘하게): 맞닿은(같은 점을 쓰는) 덩어리를 먼저, 모자라면 지금 묶음에서 가장 가까운 덩어리로 채운다.
 * 예전 방식(모자라면 공간 순서상 다음 것)은 가끔 멀리 떨어진 덩어리를 집어 묶음 구가 실제 범위의 5배까지 부풀었고,
 * 큰 구는 위 단계로 물려 올라가 화면 오차를 보수적으로 만들어(구 안에 카메라 → 늘 고운 단계) 같은 시점에서 무거웠다.
 * 가까운 것이 너무 멀면(묶음 구의 2배 밖) 묶음을 작게 끝낸다.
 */
function partitionCompact(clusters, remap, size, growK = Infinity) {
  const n = clusters.length;
  if (n <= size) return [clusters.map((_, i) => i)];
  const owners = new Map();
  for (let ci = 0; ci < n; ci++) {
    const seen = new Set();
    for (const v of clusters[ci].indices) {
      const r = remap[v];
      if (seen.has(r)) continue;
      seen.add(r);
      const l = owners.get(r);
      if (l) l.push(ci); else owners.set(r, [ci]);
    }
  }
  const adj = Array.from({ length: n }, () => new Map());
  for (const l of owners.values()) {
    if (l.length < 2 || l.length > 64) continue;
    for (let a = 0; a < l.length; a++) for (let b = 0; b < l.length; b++) if (a !== b) adj[l[a]].set(l[b], (adj[l[a]].get(l[b]) ?? 0) + 1);
  }
  // 중심 격자(가까운 덩어리 찾기)
  const radii = clusters.map((c) => c.bounds.r).sort((a, b) => a - b);
  const cell = Math.max(0.5, radii[Math.floor(n / 2)] * 2);
  const grid = new Map();
  const ck = (x, y, z) => `${x},${y},${z}`;
  const cellOf = (c) => [Math.floor(c[0] / cell), Math.floor(c[1] / cell), Math.floor(c[2] / cell)];
  clusters.forEach((c, i) => { const [x, y, z] = cellOf(c.bounds.c); const k = ck(x, y, z), l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]); });
  // 씨앗 순서: 공간 순서(모턴)
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (const c of clusters) { const p = c.bounds.c; x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); z0 = Math.min(z0, p[2]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); z1 = Math.max(z1, p[2]); }
  const span = Math.max(x1 - x0, y1 - y0, z1 - z0, 1e-9);
  const q = (v, o) => Math.min(131071, Math.max(0, Math.floor(((v - o) / span) * 131071)));
  const code = clusters.map((c) => morton17(q(c.bounds.c[0], x0), q(c.bounds.c[1], y0), q(c.bounds.c[2], z0)));
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => code[a] - code[b]);
  const part = new Int32Array(n).fill(-1), parts = [];
  const nearest = (S, lim) => {
    // 고리 모양으로 칸을 넓히며 가장 가까운 미배정 덩어리(중심 거리)
    const [cx, cy, cz] = cellOf(S.c), K = Math.max(1, Math.ceil(lim / cell));
    let best = -1, bd = Infinity;
    for (let k = 0; k <= K; k++) {
      if (best >= 0 && (k - 1) * cell > bd) break;
      for (let a = -k; a <= k; a++) for (let b = -k; b <= k; b++) for (let d = -k; d <= k; d++) {
        if (Math.max(Math.abs(a), Math.abs(b), Math.abs(d)) !== k) continue;
        const l = grid.get(ck(cx + a, cy + b, cz + d));
        if (!l) continue;
        for (let j = l.length - 1; j >= 0; j--) {
          const i = l[j];
          if (part[i] >= 0) { l[j] = l[l.length - 1]; l.pop(); continue; }
          const p = clusters[i].bounds.c, dist = Math.hypot(p[0] - S.c[0], p[1] - S.c[1], p[2] - S.c[2]);
          if (dist < bd && dist <= lim) { bd = dist; best = i; }
        }
      }
    }
    return best;
  };
  for (const seed of order) {
    if (part[seed] >= 0) continue;
    const id = parts.length, members = [seed];
    part[seed] = id;
    let S = { c: [...clusters[seed].bounds.c], r: clusters[seed].bounds.r }, minR = clusters[seed].bounds.r;
    // 크기가 비슷한 것끼리: 묶음 구가 가장 작은 구성원 구의 growK 배를 넘지 않게. 작은 부재 덩어리가 큰 덩어리와 묶이면 큰 구를
    // 물려받아(묶음에서 나온 덩어리는 묶음 구를 자기 구로 갖는다) 위 단계로 계속 이어지고, 화면 오차가 보수적이 되어 늘 고운 단계였다.
    const fits = (c) => merge2(S, clusters[c].bounds).r <= growK * Math.max(1e-3, Math.min(minR, clusters[c].bounds.r));
    const cand = new Map();
    const grow = (c) => { for (const [nb, k] of adj[c]) if (part[nb] < 0) cand.set(nb, (cand.get(nb) ?? 0) + k); };
    grow(seed);
    while (members.length < size) {
      let pick = -1;
      if (cand.size) {
        let bk = -1;
        for (const [c, k] of cand) {
          if (part[c] >= 0) { cand.delete(c); continue; }
          if (k > bk && fits(c)) { bk = k; pick = c; }
        }
        if (pick >= 0) cand.delete(pick);
      }
      if (pick < 0) { pick = nearest(S, Math.max(2 * S.r, cell)); if (pick >= 0 && !fits(pick)) pick = -1; }
      if (pick < 0) break;
      part[pick] = id; members.push(pick); grow(pick);
      S = merge2(S, clusters[pick].bounds); minR = Math.min(minR, clusters[pick].bounds.r);
    }
    parts.push(members);
  }
  return parts;
}

/**
 * 묶음 하나를 부재마다 따로 줄인다. 한 번에 줄이면 서로 다른 부재가 같은 자리에 둔 꼭짓점(맞닿은 모서리)을 단순화가
 * 「여러 겹 봉합선」으로 보고 움직이지 않아(복잡 꼭짓점 = 고정) 중간 단계가 덜 줄었다(같은 오차 +17~32 %).
 * 같은 부재 안의 이음·잠금은 그대로라 부재 표면에는 틈이 없다. 오차 = 부재들 중 최댓값.
 */
function simplifyByObject(merged, positions, locks, ratio, limit, cfg, ids) {
  const byObj = new Map();
  for (let t = 0; t < merged.length; t += 3) {
    const id = ids[merged[t]];
    let a = byObj.get(id); if (!a) { a = []; byObj.set(id, a); }
    a.push(merged[t], merged[t + 1], merged[t + 2]);
  }
  if (byObj.size <= 1 || process.env.LAB_PEROBJ === '0') return simplifyGroup(merged, positions, locks, Math.floor((merged.length / 3) * ratio) * 3, limit, cfg);
  const out = [];
  let error = 0;
  for (const tris of byObj.values()) {
    const idx = Uint32Array.from(tris);
    const r = simplifyGroup(idx, positions, locks, Math.floor((idx.length / 3) * ratio) * 3, limit, cfg);
    for (let i = 0; i < r.indices.length; i++) out.push(r.indices[i]);
    if (r.error > error) error = r.error;
  }
  return { indices: Uint32Array.from(out), error };
}

/**
 * 가는 부재 지키기(LAB_THIN, 기본 켬). 굵기가 화면 1화소보다 가늘어도 길게 이어진 부재(막대·전선·기둥·까치발)는 선으로 보인다.
 * 오차 한도만 보고 줄이면 단면이 납작하게 눌려 통째로 안 보이게 됐다(봉합선 빌드 중간 시점 — 고운 단계엔 있는 전철주 쪽 막대
 * 11286·16502번이 단면 0.12~0.24 m 에서 49·20 삼각형 조각으로 남아 화면에서 빠짐). 주성분으로 「막대형」을 고르는 방법은
 * ㄱ자처럼 꺾여 한 덩이인 부재를 놓쳤다(16502번).
 * 그래서 모양을 미리 가리지 않고 「줄인 뒤 검사」한다: 묶음을 한 번에 줄이고, 연결 덩이마다 겉넓이가 L 넘게 줄었으면(눌려 사라짐 —
 * 곡면을 거칠게 줄여도 몇 % 뿐, 납작해지면 50 % 이상) 그 덩이만 따로 오차 상한을 낮춰(실효 굵기 × B → ÷4 …) 다시 줄인다.
 * 덩이 전체가 한도보다 작거나(지워도 1화소 안) 실효 굵기(넓이 ÷ 2π·크기)가 한도 / C 보다 가늘면(1/4화소 미만 — 원본에서도
 * 거의 안 보임) 검사하지 않는다. 구역 시험(C·L): 16·0.15 중간 +32 %·사면 +32 %, 4·0.15 +17 %·+35 %, 4·0.3 +5 %·+25 %(기본) — 막대는 모두 원본과 같음.
 */
function simplifyThinAware(merged, positions, simpPos, locks, ratio, limit, cfg, stats) {
  const L = Number(process.env.LAB_THINL || 0.3), B = Number(process.env.LAB_THINB || 0.25), C = Number(process.env.LAB_THINC || 4);
  const first = simplifyGroup(merged, simpPos, locks, Math.floor((merged.length / 3) * ratio) * 3, limit, cfg);
  if (limit <= 0 || first.indices.length === merged.length) return first;
  const loc = new Map(), verts = [];
  for (let i = 0; i < merged.length; i++) { const v = merged[i]; if (!loc.has(v)) { loc.set(v, verts.length); verts.push(v); } }
  const n = verts.length, par = new Int32Array(n);
  for (let i = 0; i < n; i++) par[i] = i;
  const find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  const unite = (a, b) => { a = find(a); b = find(b); if (a !== b) par[b] = a; };
  for (let t = 0; t < merged.length; t += 3) { const a = loc.get(merged[t]); unite(a, loc.get(merged[t + 1])); unite(a, loc.get(merged[t + 2])); }
  const area = (idx, t) => {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    return 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  };
  const before = new Map(), after = new Map();
  for (let t = 0; t < merged.length; t += 3) { const r = find(loc.get(merged[t])); before.set(r, (before.get(r) ?? 0) + area(merged, t)); }
  for (let t = 0; t < first.indices.length; t += 3) { const r = find(loc.get(first.indices[t])); after.set(r, (after.get(r) ?? 0) + area(first.indices, t)); }
  // 넓이가 크게 준 덩이만 크기·굵기 재기
  const lost = new Map();
  for (const [r, a0] of before) if (a0 > 0 && (after.get(r) ?? 0) < (1 - L) * a0) lost.set(r, { a0, cx: 0, cy: 0, cz: 0, k: 0, ext: 0 });
  if (!lost.size) return first;
  for (let i = 0; i < n; i++) { const q = lost.get(find(i)); if (!q) continue; const v = verts[i]; q.cx += positions[v * 3]; q.cy += positions[v * 3 + 1]; q.cz += positions[v * 3 + 2]; q.k++; }
  for (const q of lost.values()) { q.cx /= q.k; q.cy /= q.k; q.cz /= q.k; }
  for (let i = 0; i < n; i++) {
    const q = lost.get(find(i)); if (!q) continue;
    const v = verts[i], d = Math.hypot(positions[v * 3] - q.cx, positions[v * 3 + 1] - q.cy, positions[v * 3 + 2] - q.cz);
    if (d > q.ext) q.ext = d;
  }
  for (const [r, q] of lost) { q.w = q.a0 / (2 * Math.PI * Math.max(q.ext, 1e-6)); if (q.ext <= limit || q.w * C < limit) lost.delete(r); }
  if (!lost.size) return first;
  const out = [];
  for (let t = 0; t < first.indices.length; t += 3) if (!lost.has(find(loc.get(first.indices[t])))) out.push(first.indices[t], first.indices[t + 1], first.indices[t + 2]);
  const byComp = new Map();
  for (let t = 0; t < merged.length; t += 3) {
    const r = find(loc.get(merged[t])); if (!lost.has(r)) continue;
    let a = byComp.get(r); if (!a) { a = []; byComp.set(r, a); } a.push(merged[t], merged[t + 1], merged[t + 2]);
  }
  let error = first.error;
  for (const [r, tris] of byComp) {
    const q = lost.get(r), idx = Uint32Array.from(tris);
    let cap = Math.min(limit / 2, q.w * B), kept = null, last = null;
    for (let tries = 0; tries < 3 && !kept; tries++, cap /= 4) {
      const s = simplifyGroup(idx, simpPos, locks, Math.floor((idx.length / 3) * ratio) * 3, cap, cfg);
      let a1 = 0;
      for (let t = 0; t < s.indices.length; t += 3) a1 += area(s.indices, t);
      if (a1 >= (1 - L) * q.a0) kept = s;
      last = s;
    }
    // 아주 작은 상한에서도 넓이가 줄면 그건 눌림이 아니라 겹친 면·속 면이 빠진 것 — 그 결과를 쓴다(LAB_THINKEEP=1 이면 원래 그대로)
    const res = kept ? kept.indices : process.env.LAB_THINKEEP === '1' ? idx : last.indices;
    for (let i = 0; i < res.length; i++) out.push(res[i]);
    stats.thinComps = (stats.thinComps ?? 0) + 1; stats.thinIn = (stats.thinIn ?? 0) + idx.length / 3; stats.thinOut = (stats.thinOut ?? 0) + res.length / 3;
    if (!kept) stats.thinKept = (stats.thinKept ?? 0) + 1;
  }
  return { indices: Uint32Array.from(out), error };
}

/** 창 꼭짓점 공간의 삼각형 목록 → 덩어리 기록(자기 꼭짓점 표). lod = 만든 묶음의 구·오차, cull = 꼭 맞는 구. */
function toCluster(indices, cls, V, abs, lod, groupLocal) {
  const map = new Map(), order = [];
  for (const v of indices) if (!map.has(v)) { map.set(v, order.length); order.push(v); }
  const c = emptyCluster(cls, order.length, indices.length / 3);
  order.forEach((v, j) => {
    c.tile[j] = V.tile[v]; c.pos[j * 3] = V.pos[v * 3]; c.pos[j * 3 + 1] = V.pos[v * 3 + 1]; c.pos[j * 3 + 2] = V.pos[v * 3 + 2];
    c.color[j * 4] = V.color[v * 4]; c.color[j * 4 + 1] = V.color[v * 4 + 1]; c.color[j * 4 + 2] = V.color[v * 4 + 2]; c.color[j * 4 + 3] = V.color[v * 4 + 3];
    c.id[j] = V.id[v]; c.skin[j] = V.skin[v]; c.khi[j] = V.khi[v]; c.klo[j] = V.klo[v];
  });
  for (let i = 0; i < indices.length; i++) c.idx[i] = map.get(indices[i]);
  c.lod = [...lod];
  c.cull = order.length ? tightSphere(abs, order) : [lod[0], lod[1], lod[2], lod[3]];
  c.refined = groupLocal; // 창 처리 뒤 (단계, 창, 묶음) 으로 바뀜
  return c;
}

/** 꼭 맞는 구(Float64 위치, 꼭짓점 목록). */
function tightSphere(abs, verts) {
  const s = sphereOf(abs, verts);
  // 단순화는 같은 점 대표 위치로, 그리기는 각자 원본 위치로 — 차이(≤ 수 mm)만큼 여유
  return [s.c[0], s.c[1], s.c[2], s.r + 0.02];
}

// ───────────────────────── 0단계: 잎(칸)마다 조각 → 같은 점(지퍼) → 원본 덩어리 → 한 단계 ─────────────────────────

function prepLeaf(task, ctx) {
  const chunks = task.chunks.map((c) => {
    const fd = fs.openSync(path.join(ctx.work, 'chunks', `t${c.file}.bin`), 'r');
    const buf = Buffer.alloc(c.len);
    fs.readSync(fd, buf, 0, c.len, c.off);
    fs.closeSync(fd);
    return readChunk(buf);
  });
  let nv = 0, nt = 0;
  for (const c of chunks) { nv += c.nv; nt += c.nt; }
  const vTile = new Uint16Array(nv), vPos = new Int16Array(nv * 3), vCol = new Uint8Array(nv * 4), vId = new Uint32Array(nv), vSkin = new Uint32Array(nv);
  const triV = new Uint32Array(nt * 3), triFlag = new Uint8Array(nt);
  let v0 = 0, t0 = 0;
  for (const c of chunks) {
    for (let v = 0; v < c.nv; v++) {
      const w = v0 + v;
      vTile[w] = c.tile; vPos[w * 3] = c.pos[v * 3]; vPos[w * 3 + 1] = c.pos[v * 3 + 1]; vPos[w * 3 + 2] = c.pos[v * 3 + 2];
      vCol.set(c.col.subarray(v * 4, v * 4 + 4), w * 4); vId[w] = c.id[v]; vSkin[w] = c.skin[v];
    }
    for (let t = 0; t < c.nt; t++) {
      const w = t0 + t;
      triV[w * 3] = v0 + c.tri[t * 3]; triV[w * 3 + 1] = v0 + c.tri[t * 3 + 1]; triV[w * 3 + 2] = v0 + c.tri[t * 3 + 2];
      triFlag[w] = c.flag[t];
    }
    v0 += c.nv; t0 += c.nt;
  }
  // (가) 같은 타일·같은 int16 = 같은 점(타일마다 수 열쇠)
  const byTile = new Map(), pt = new Int32Array(nv);
  const ptKhi = [], ptKlo = [], ptTile = [];
  for (let v = 0; v < nv; v++) {
    let m = byTile.get(vTile[v]); if (!m) { m = new Map(); byTile.set(vTile[v], m); }
    const k = ((vPos[v * 3] + 32768) * 65536 + (vPos[v * 3 + 1] + 32768)) * 65536 + (vPos[v * 3 + 2] + 32768);
    let p = m.get(k);
    if (p === undefined) {
      p = ptKhi.length; m.set(k, p);
      ptKhi.push(vTile[v] * 65536 + (vPos[v * 3] + 32768)); ptKlo.push((vPos[v * 3 + 1] + 32768) * 65536 + (vPos[v * 3 + 2] + 32768)); ptTile.push(vTile[v]);
    }
    pt[v] = p;
  }
  const NP = ptKhi.length;
  const ptAbs = new Float64Array(NP * 3);
  for (let p = 0; p < NP; p++) keyPos(ctx.tiles, ptKhi[p], ptKlo[p], ptAbs, p * 3);
  // (나) 지퍼: 타일 안에서 열린 변(조각 표시 비트 2·3·4 — 원본 타일 전체로 계산해 어느 잎에서나 같다)의 끝점 중 다른 타일 점과 6 mm 안이면
  // 후보로 합치고, 합친 뒤 그 변이 다른 타일의 열린 변 하나와 정확히 짝이 될 때만 남긴다.
  const weldIds = new Set();
  for (let t = 0; t < nt; t++) for (let j = 0; j < 3; j++) if (triFlag[t] & (4 << j)) { weldIds.add(pt[triV[t * 3 + j]]); weldIds.add(pt[triV[t * 3 + ((j + 1) % 3)]]); }
  const uf = new UnionFind(NP);
  if (process.env.LAB_NOZIP !== '1') weldPoints(ptAbs, Int32Array.from(ptTile), weldIds, uf, WELD); // 점검용: 이음 없이(v1 처럼 틈)
  const edgeKey = (a, b) => (a < b ? a * 67108864 + b : b * 67108864 + a);
  const pairCount = new Map(), pairTile = new Map();
  for (let t = 0; t < nt; t++) for (let j = 0; j < 3; j++) {
    if (!(triFlag[t] & (4 << j))) continue;
    const a0 = pt[triV[t * 3 + j]], b0 = pt[triV[t * 3 + ((j + 1) % 3)]];
    const a = uf.find(a0), b = uf.find(b0);
    if (a === b) continue;
    const ek = edgeKey(a, b);
    pairCount.set(ek, (pairCount.get(ek) ?? 0) + 1);
    const tl = ptTile[a0], s0 = pairTile.get(ek);
    if (s0 === undefined) pairTile.set(ek, tl); else if (s0 !== tl) pairTile.set(ek, -1);
  }
  const zipped = new Uint8Array(NP);
  for (const [ek, n] of pairCount) if (n === 2 && pairTile.get(ek) === -1) { zipped[Math.floor(ek / 67108864)] = 1; zipped[ek % 67108864] = 1; }
  // 대표: 지퍼로 묶인 무리는 가장 작은 열쇠(타일, x, y, z) — 어느 잎에서 봐도 같다. 나머지는 자기 자신.
  const repKhi = Uint32Array.from(ptKhi), repKlo = Uint32Array.from(ptKlo);
  const best = new Map();
  for (let p = 0; p < NP; p++) {
    const r = uf.find(p);
    if (r === p && !zipped[r]) continue;
    if (!zipped[r]) continue;
    const b = best.get(r);
    if (b === undefined || ptKhi[p] < ptKhi[b] || (ptKhi[p] === ptKhi[b] && ptKlo[p] < ptKlo[b])) best.set(r, p);
  }
  for (let p = 0; p < NP; p++) { const r = uf.find(p); if (!zipped[r]) continue; const b = best.get(r); if (b !== undefined) { repKhi[p] = ptKhi[b]; repKlo[p] = ptKlo[b]; } }
  // (다) 이어 붙인 점은 꼭짓점 하나로: 그리는 위치 = 대표(원본 타일 중 하나의 int16 위치 그대로, 다른 쪽과 차이 ≤ 6 mm).
  // 같은 자리·다른 꼭짓점으로 남겨 두면 단순화가 그 줄을 봉합선(seam)으로 다뤄 거의 줄이지 못한다(같은 시점 1.5배).
  // 같은 점이라도 부재·색이 다르면 따로(부재 사이 경계는 원본 그대로).
  // (라) 부재 사이 T자 이음 고치기(LAB_TJOIN=1): 같은 점 번호(대표 열쇠) → 다른 부재 열린 변 위 점에서 그 변을 나눈다(scripts/lab/tjoin.mjs).
  let ownTris = null, ownCls = null, extra = [];
  const cpId = new Map(), cpKhi = [], cpKlo = [];
  const cpOf = new Int32Array(nv);
  for (let v = 0; v < nv; v++) {
    const p = pt[v], k = `${repKhi[p]}:${repKlo[p]}`;
    let c = cpId.get(k); if (c === undefined) { c = cpKhi.length; cpId.set(k, c); cpKhi.push(repKhi[p]); cpKlo.push(repKlo[p]); }
    cpOf[v] = c;
  }
  let tjSplits = 0;
  if (process.env.LAB_TJOIN !== '0') {
    const cpPos = new Float64Array(cpKhi.length * 3);
    for (let c = 0; c < cpKhi.length; c++) keyPos(ctx.tiles, cpKhi[c], cpKlo[c], cpPos, c * 3);
    const r = joinTContacts(nt, nv, triV, triFlag, vId, cpOf, cpPos, WELD, ctx.eligible);
    ownTris = r.tris; ownCls = r.cls; extra = r.newVerts; tjSplits = r.splitEdges;
  }
  // 꼭짓점 표(원본 + T자 나누기로 생긴 것): 새 꼭짓점은 상대 부재 꼭짓점(src)의 색·번호 + 그 점의 대표 위치
  const NVX = nv + extra.length;
  const xKhi = (v) => (v < nv ? repKhi[pt[v]] : cpKhi[extra[v - nv].cp]), xKlo = (v) => (v < nv ? repKlo[pt[v]] : cpKlo[extra[v - nv].cp]);
  const xs = (v) => (v < nv ? v : extra[v - nv].src);
  const uniq = new Map(), U = { tile: [], pos: [], color: [], id: [], skin: [], khi: [], klo: [] };
  const vu = new Int32Array(NVX);
  for (let v = 0; v < NVX; v++) {
    const khi = xKhi(v), klo = xKlo(v), a = xs(v);
    const k = `${khi}:${klo}:${vId[a]}:${vSkin[a]}:${vCol[a * 4]}:${vCol[a * 4 + 1]}:${vCol[a * 4 + 2]}:${vCol[a * 4 + 3]}`;
    let u = uniq.get(k);
    if (u === undefined) {
      u = U.tile.length; uniq.set(k, u);
      U.tile.push(khi >>> 16); U.pos.push((khi & 0xffff) - 32768, (klo >>> 16) - 32768, (klo & 0xffff) - 32768);
      U.color.push(vCol[a * 4], vCol[a * 4 + 1], vCol[a * 4 + 2], vCol[a * 4 + 3]); U.id.push(vId[a]); U.skin.push(vSkin[a]); U.khi.push(khi); U.klo.push(klo);
    }
    vu[v] = u;
  }
  const NU = U.tile.length;
  const abs = new Float64Array(NU * 3);
  for (let u = 0; u < NU; u++) keyPos(ctx.tiles, U.khi[u], U.klo[u], abs, u * 3);
  let ox = 0, oy = 0, oz = 0;
  for (let u = 0; u < NU; u++) { ox += abs[u * 3]; oy += abs[u * 3 + 1]; oz += abs[u * 3 + 2]; }
  ox /= Math.max(1, NU); oy /= Math.max(1, NU); oz /= Math.max(1, NU);
  const positions = new Float32Array(NU * 3);
  for (let u = 0; u < NU; u++) { positions[u * 3] = abs[u * 3] - ox; positions[u * 3 + 1] = abs[u * 3 + 1] - oy; positions[u * 3 + 2] = abs[u * 3 + 2] - oz; }
  // 원본 덩어리: 자기 삼각형만(테두리 삼각형은 이웃 잎이 자기 것으로 만든다)
  const own = [];
  let merged = 0;
  for (const cls of [0, 1]) {
    const tris = [];
    const take = (x, y, z) => {
      const a = vu[x], b = vu[y], c = vu[z];
      if (a === b || b === c || a === c) { merged++; return; } // 6 mm 안 꼭짓점 둘이 한 점이 된 삼각형(원본에서도 1화소 미만)
      tris.push(a, b, c);
    };
    if (ownTris) { for (let t = 0; t < ownCls.length; t++) if (ownCls[t] === cls) take(ownTris[t * 3], ownTris[t * 3 + 1], ownTris[t * 3 + 2]); }
    else for (let t = 0; t < nt; t++) if (!(triFlag[t] & 2) && (triFlag[t] & 1) === cls) take(triV[t * 3], triV[t * 3 + 1], triV[t * 3 + 2]);
    if (!tris.length) continue;
    for (const c of clusterize(Uint32Array.from(tris), positions, ctx.cfg, -1)) {
      const sph = tightSphere(abs, uniqueOf(c.indices));
      own.push(toCluster(c.indices, cls, U, abs, [...sph, 0], null));
    }
  }
  for (const c of own) c.refined = null;
  return { own, collapsed: merged, tjSplits };
}

// ───────────────────────── 파일: 덩어리·묶음 기록 ─────────────────────────

function writeRecords(file, list) {
  const fd = fs.openSync(file, 'w'), loc = [];
  let off = 0;
  for (const x of list) { const b = v8.serialize(x); fs.writeSync(fd, b); loc.push([off, b.length]); off += b.length; }
  fs.closeSync(fd);
  return loc;
}

function readRecords(refs) {
  // refs: [{ file, off, len }] → 객체들(같은 파일은 한 번 열기)
  const out = new Array(refs.length), byFile = new Map();
  refs.forEach((r, i) => { const l = byFile.get(r.file); if (l) l.push(i); else byFile.set(r.file, [i]); });
  for (const [file, list] of byFile) {
    const fd = fs.openSync(file, 'r');
    for (const i of list) { const r = refs[i]; const b = Buffer.alloc(r.len); fs.readSync(fd, b, 0, r.len, r.off); out[i] = v8.deserialize(b); }
    fs.closeSync(fd);
  }
  return out;
}

/** 창 처리 결과를 파일로: 다음 단계 덩어리(→ L+1 창 파일), 끝난 묶음(→ 묶음 파일). 주 스레드에는 요약만. */
function writeResult(ctx, level, win, r) {
  const nextFile = path.join(ctx.work, `L${level + 1}`, `w${win}.bin`);
  const groupFile = path.join(ctx.work, `G${level}`, `w${win}.bin`);
  // 다음 단계 덩어리의 refined: 이번 창 묶음 번호(local) → [단계, 창, 묶음]. 넘긴(못 줄인) 덩어리는 그대로.
  const nextList = r.next.map((c) => (typeof c.refined === 'number' ? { ...c, refined: [level, win, c.refined] } : c));
  const nloc = nextList.length ? writeRecords(nextFile, nextList) : [];
  const gloc = r.groups.length ? writeRecords(groupFile, r.groups) : [];
  const meta = (c) => [c.cull[0], c.cull[1], c.cull[2], c.cull[3], c.lod[4], c.idx.length / 3, c.n, c.cls];
  return {
    next: nextList.map((c, i) => ({ file: nextFile, off: nloc[i][0], len: nloc[i][1], m: meta(c) })),
    groups: r.groups.map((g, i) => ({
      file: groupFile, off: gloc[i][0], len: gloc[i][1], s: g.simplified,
      n: g.members.length, v: g.members.reduce((a, c) => a + c.n, 0), t: g.members.reduce((a, c) => a + c.idx.length / 3, 0),
      refs: [...new Set(g.members.filter((c) => Array.isArray(c.refined)).map((c) => c.refined.join(',')))],
    })),
    stats: r.stats,
  };
}

// ───────────────────────── 페이지 ─────────────────────────

/** 페이지 하나(덩어리들) → 'MLP1' 이진(v2 와 같은 형식: 꼭짓점마다 원본 타일). */
function encodePage(clusters) {
  const nc = clusters.length;
  let nvt = 0, ntt = 0;
  for (const { c } of clusters) { nvt += c.n; ntt += c.idx.length / 3; }
  const rec = new ArrayBuffer(nc * CLUSTER_WORDS * 4), f = new Float32Array(rec), u = new Uint32Array(rec);
  const pos = new Int16Array(nvt * 4), col = new Uint8Array(nvt * 4), ids = new Uint32Array(nvt), skin = new Uint32Array(nvt), tri = new Uint32Array(ntt);
  let vAt = 0, tAt = 0;
  clusters.forEach(({ c, parent, refinedPage }, k) => {
    const o = k * CLUSTER_WORDS;
    f[o] = c.cull[0]; f[o + 1] = c.cull[1]; f[o + 2] = c.cull[2]; f[o + 3] = c.cull[3];
    f[o + 4] = c.lod[0]; f[o + 5] = c.lod[1]; f[o + 6] = c.lod[2]; f[o + 7] = c.lod[3]; f[o + 8] = c.lod[4];
    f[o + 9] = parent[0]; f[o + 10] = parent[1]; f[o + 11] = parent[2]; f[o + 12] = parent[3]; f[o + 13] = Number.isFinite(parent[4]) ? parent[4] : BIG;
    u[o + 14] = refinedPage === null ? NONE : ((refinedPage | 0x80000000) >>> 0);
    for (let j = 0; j < c.n; j++) {
      const w = vAt + j;
      pos[w * 4] = c.pos[j * 3]; pos[w * 4 + 1] = c.pos[j * 3 + 1]; pos[w * 4 + 2] = c.pos[j * 3 + 2]; pos[w * 4 + 3] = c.tile[j];
      col.set(c.color.subarray(j * 4, j * 4 + 4), w * 4);
      ids[w] = c.id[j]; skin[w] = c.skin[j];
    }
    const nt = c.idx.length / 3;
    for (let t = 0; t < nt; t++) tri[tAt + t] = c.idx[t * 3] | (c.idx[t * 3 + 1] << 8) | (c.idx[t * 3 + 2] << 16);
    u[o + 15] = vAt | (c.n << 24);
    u[o + 16] = tAt | (nt << 24);
    u[o + 17] = (c.cls === 1 ? 0x80000000 : 0) >>> 0;
    vAt += c.n; tAt += nt;
  });
  const bytes = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const streams = [
    MeshoptEncoder.encodeVertexBuffer(new Uint8Array(rec), nc, CLUSTER_WORDS * 4),
    MeshoptEncoder.encodeVertexBuffer(bytes(pos), vAt, 8),
    MeshoptEncoder.encodeVertexBuffer(col, vAt, 4),
    MeshoptEncoder.encodeVertexBuffer(bytes(ids), vAt, 4),
    MeshoptEncoder.encodeVertexBuffer(bytes(skin), vAt, 4),
    MeshoptEncoder.encodeVertexBuffer(bytes(tri), tAt, 4),
  ];
  const head = new Uint32Array(8);
  head[0] = 0x31504c4d; head[1] = nc; head[2] = vAt; head[3] = tAt;
  const out = new Uint8Array(32 + 24 + streams.reduce((a, s) => a + s.length, 0));
  out.set(new Uint8Array(head.buffer), 0);
  out.set(new Uint8Array(new Uint32Array(streams.map((s) => s.length)).buffer), 32);
  let at = 56;
  for (const s of streams) { out.set(s, at); at += s.length; }
  return out;
}

// ───────────────────────── 주 흐름 ─────────────────────────

/** 21비트 모턴(축마다 17비트 → 51비트, Number 로 정확). */
function morton17(x, y, z) {
  let code = 0, bit = 1;
  for (let i = 0; i < 17; i++) {
    if (x & (1 << i)) code += bit;
    if (y & (1 << i)) code += bit * 2;
    if (z & (1 << i)) code += bit * 4;
    bit *= 8;
  }
  return code;
}

if (isMainThread && process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
  const inDir = arg('in'), outDir = arg('out'), jobs = Number(arg('jobs', Math.max(1, os.cpus().length)));
  const work = path.resolve(arg('work', path.join(os.tmpdir(), 'mir-lab-dag')));
  const LEAF = Number(arg('leaf', 100000)), WIN = Number(arg('window', 2048));
  // 다시 돌리기(--resume): 원본 덩어리 준비까지 끝낸 작업 폴더(prep.v8)가 있으면 세기·나누기·준비를 건너뛴다(전체 모델 준비 약 40분).
  const resume = process.argv.includes('--resume') && fs.existsSync(path.join(work, 'prep.v8'));
  const region = arg('region') ? arg('region').split(',').map(Number) : null;
  if (!inDir || !outDir) { console.error('usage: --in <dir> --out <dir>'); process.exit(2); }
  const started = Date.now();
  const sec = () => Math.round((Date.now() - started) / 1000);
  // 메모리(프로세스 전체 — 작업자 스레드 포함). GitHub 빌드 컴퓨터(16 GB)가 메모리 부족으로 끊긴 적이 있어 단계마다 남긴다.
  const mem = () => { const m = process.memoryUsage(); return `메모리 ${(m.rss / 1e9).toFixed(1)} GB(주 힙 ${(m.heapUsed / 1e9).toFixed(1)})`; };
  const cfg = DEFAULT_CONFIG;
  const tileset = JSON.parse(fs.readFileSync(path.join(inDir, 'tileset.json'), 'utf8'));
  const uris = structureLeaves(tileset);
  if (!resume) fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(path.join(work, 'chunks'), { recursive: true });
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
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
  console.log(`v3 전역 단계 그래프: 타일 ${uris.length} · 잎 ${LEAF.toLocaleString()} 삼각형 이하 · 창 ${WIN} 덩어리${region ? ` · 구역 ${region.join(',')}` : ''}`);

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
      const w = new Worker(fileURLToPath(import.meta.url), { workerData: { ...data, work, inDir }, resourceLimits: { maxOldGenerationSizeMb: Number(process.env.LAB_WORKER_MB || 4096) } });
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
    pump();
  });
  const listQueue = (tasks) => { let i = 0; return { next: () => (i < tasks.length ? tasks[i++] : null), done: () => i >= tasks.length }; };

  // 단계 그래프 기록(주 스레드): 묶음 요약·번호, 지금 단계 덩어리 요약
  const groupsMeta = []; // { level, file, off, len, s, n, v, t, refs, gid }
  const groupId = new Map(); // `${level},${win},${g}` → gid
  let current = []; // 지금 단계 덩어리 요약: { file, off, len, m: [cx, cy, cz, r, e, tris, verts, cls] }
  const collect = (level, win, res) => {
    res.groups.forEach((g, gi) => { groupId.set(`${level},${win},${gi}`, groupsMeta.length); groupsMeta.push({ level, ...g }); });
    for (const c of res.next) current.push(c);
  };
  const stat = { groups: 0, carried: 0, stuck: 0, reduced: 0, triIn: 0, triOut: 0, points: 0, outside: 0, sharedPts: 0, coupled: 0, nmEdges: 0, nmEdgesCoupled: 0, nmVerts: 0, topoVerts: 0, topoEdges: 0, added: 0, cpUsed: 0, cpLocked: 0, npUsed: 0, npLocked: 0, thinComps: 0, thinIn: 0, thinOut: 0, thinKept: 0 };
  const addStat = (s) => { for (const k of Object.keys(stat)) stat[k] += s[k] ?? 0; };
  let tiles = new Array(uris.length), original = 0, collapsed = 0, tjSplits = 0;
  // 이음 처리 대상 부재: 평균 삼각형 넓이가 기준(LAB_TJAREA, m²) 이상 — 사면·토공처럼 큰 삼각형으로 된 면.
  // 촘촘한 부재(교량 거더 등, 평균 0.001~0.009 m²)는 조각이 많아 이어 붙이면 단순화가 멈춘다(같은 구역 오차 1.28 m 에서 0.46만 → 20.8만).
  const objStat = new Map();
  let eligible = [];
  if (resume) {
    const st = v8.deserialize(fs.readFileSync(path.join(work, 'prep.v8')));
    ({ tiles, current, original, collapsed, tjSplits } = st);
    eligible = st.eligible ?? [];
    console.log(`다시 돌리기: 원본 덩어리 ${current.length.toLocaleString()} · ${(original / 1e6).toFixed(2)}M 삼각형(세기·나누기·준비 건너뜀) · ${mem()}`);
  } else {
  // 1) 세기
  const fine = new Map();
  await runPool({ phase: 'count', frame }, listQueue(uris.map((uri, k) => ({ kind: 'count', k, uri }))), (m) => {
    tiles[m.k] = m.ts;
    for (let i = 0; i < m.objIds.length; i++) { const id = m.objIds[i], o = objStat.get(id); if (o) { o[0] += m.objVals[i * 2]; o[1] += m.objVals[i * 2 + 1]; } else objStat.set(id, [m.objVals[i * 2], m.objVals[i * 2 + 1]]); }
    for (let i = 0; i < m.keys.length; i++) {
      const key = m.keys[i], e = fine.get(key), v = m.vals.subarray(i * 7, i * 7 + 7);
      if (!e) fine.set(key, Float64Array.from(v));
      else { e[0] += v[0]; for (let a = 0; a < 3; a++) { e[1 + a] = Math.min(e[1 + a], v[1 + a]); e[4 + a] = Math.max(e[4 + a], v[4 + a]); } }
    }
  });
  const minArea = Number(process.env.LAB_TJAREA ?? 0.02);
  for (const [id, [n, a]] of objStat) if (n > 0 && a / n >= minArea) eligible.push(id);
  console.log(`세기 끝 · 4 m 칸 ${fine.size.toLocaleString()} · 부재 ${objStat.size.toLocaleString()} 중 이음 처리 대상 ${eligible.length.toLocaleString()}(평균 삼각형 ≥ ${minArea} m²) · ${mem()} · ${sec()} s`);
  // 2) 잎(0단계 창): 칸마다 수 → 위에서부터 LEAF 넘는 칸만 나눔
  const levelCount = Array.from({ length: D + 1 }, () => new Map());
  for (const [key] of fine) {
    let z = key % 8192, rest = (key - z) / 8192, y = rest % 8192; rest = (rest - y) / 8192; let x = rest % 8192;
    for (let d = D; d >= 0; d--) { const k = nodeKey(d, x, y, z), m = levelCount[d]; m.set(k, (m.get(k) ?? 0) + fine.get(key)[0]); x >>= 1; y >>= 1; z >>= 1; }
  }
  const leaves = [], leafMap = new Map();
  const visit = (d, x, y, z) => {
    const n = levelCount[d].get(nodeKey(d, x, y, z)) ?? 0;
    if (!n) return;
    if (n <= LEAF || d === D) { leafMap.set(nodeKey(d, x, y, z), leaves.length); leaves.push({ cell: [d, x, y, z], tri: n }); return; }
    for (let c = 0; c < 8; c++) visit(d + 1, x * 2 + (c & 1), y * 2 + ((c >> 1) & 1), z * 2 + ((c >> 2) & 1));
  };
  visit(0, 0, 0, 0);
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
  console.log(`잎 ${leaves.length} · ${sec()} s`);
  // 3) 나누기(테두리 포함 조각 + 타일 안 열린 변 표시)
  const chunkIndex = Array.from({ length: leaves.length }, () => []);
  await runPool({ phase: 'split', frame, leafKeys: [...leafMap], ext, tiles }, listQueue(uris.map((uri, k) => ({ kind: 'split', k, uri }))), (m) => {
    for (const [leaf, off, len] of m.index) chunkIndex[leaf].push({ file: m.k, off, len });
  });
  console.log(`나누기 끝 · ${mem()} · ${sec()} s`);

  // 4) 원본 덩어리(잎마다: 같은 점·T자 이음·덩어리 나누기)
  fs.mkdirSync(path.join(work, 'L0'), { recursive: true });
  const leafTasks = leaves.map((lf, l) => ({ kind: 'prep', win: l, chunks: chunkIndex[l], tri: lf.tri })).filter((t) => t.chunks.length).sort((a, b) => b.tri - a.tri);
  await runPool({ phase: 'dag', tiles, cfg, eligible }, listQueue(leafTasks), (m) => { for (const c of m.next) current.push(c); original += m.original; collapsed += m.collapsed; tjSplits += m.tjSplits; });
  console.log(`원본 덩어리 · ${(original / 1e6).toFixed(2)}M 삼각형 · 덩어리 ${current.length} · 이어 붙여 없어진 삼각형 ${collapsed} · T자 나눈 변 ${tjSplits} · ${mem()} · ${sec()} s`);
  fs.writeFileSync(path.join(work, 'prep.v8'), v8.serialize({ tiles, current, original, collapsed, tjSplits, eligible }));
  }
  // 모델 정육면체(모턴용)
  const cube = { o: frame.o, s: Math.max(span, 1) };
  let level = 0;
  for (;;) {
    const list = current;
    current = [];
    const tris = list.reduce((a, c) => a + c.m[5], 0);
    const final = list.length <= cfg.partitionSize * 2 || level >= 40;
    // 창: 모턴 순서(단계마다 반 창 크기만큼 엇갈림)로 WIN 개씩
    const order = (shift) => {
      const q = (v, o) => Math.min(131071, Math.max(0, Math.floor(((v - o + shift) / (cube.s + 2 * Math.abs(shift))) * 131071)));
      const codes = list.map((c) => morton17(q(c.m[0], cube.o[0]), q(c.m[1], cube.o[1]), q(c.m[2], cube.o[2])));
      return list.map((_, i) => i).sort((a, b) => codes[a] - codes[b]);
    };
    let idx = order(0);
    const cut = (ord) => { const w = []; for (let i = 0; i < ord.length; i += WIN) w.push(ord.slice(i, i + WIN)); return final ? [ord] : w; };
    let windows = cut(idx);
    if (level > 0 && windows.length > 1) {
      // 단계마다 다른 만큼 엇갈림(창 크기 중간값 × 황금비 소수부) — 같은 경계가 두 단계 연속 잠기지 않게
      const ext3 = windows.map((w) => { let a = Infinity, b = -Infinity; for (const i of w) { a = Math.min(a, list[i].m[0]); b = Math.max(b, list[i].m[0]); } return b - a; }).sort((a, b) => a - b);
      const frac = (level * 0.6180339887) % 1;
      const shiftBy = (ext3[Math.floor(ext3.length / 2)] || 0) * (0.25 + 0.5 * frac);
      idx = order(shiftBy);
      windows = cut(idx);
    }
    // 테두리: 다른 창 덩어리 중 이 창의 어떤 덩어리와 실제로 겹치는 것(같은 점을 쓰는 두 덩어리는 구가 반드시 겹친다).
    // 예전엔 「창 바깥 상자에 닿는 것 전부」였는데, 긴 노선에서 공간 순서 창은 띄엄띄엄 이어져 상자가 수 km → 테두리 수십만 개를
    // 작업자가 다 읽어 전체 모델에서 메모리 13.8 GB(강제 종료, 12-12).
    const winOf = new Int32Array(list.length);
    windows.forEach((w, wi) => { for (const i of w) winOf[i] = wi; });
    const lo3 = [Infinity, Infinity, Infinity], hi3 = [-Infinity, -Infinity, -Infinity];
    for (const c of list) for (let a = 0; a < 3; a++) { lo3[a] = Math.min(lo3[a], c.m[a]); hi3[a] = Math.max(hi3[a], c.m[a]); }
    const vol = Math.max(1, hi3[0] - lo3[0]) * Math.max(1, hi3[1] - lo3[1]) * Math.max(1, hi3[2] - lo3[2]);
    const G = Math.max(1, Math.cbrt(vol / Math.max(1, list.length)) * 2);
    const grid = new Map(), big = [];
    const gk = (a, b, d) => ((a + 32768) * 65536 + (b + 32768)) * 65536 + (d + 32768); // 칸 번호 ±32768 안(좌표/칸 — 모델 수십 km 까지)
    const cellsOf = (m, visit) => {
      const a0 = Math.floor((m[0] - m[3]) / G), a1 = Math.floor((m[0] + m[3]) / G), b0 = Math.floor((m[1] - m[3]) / G), b1 = Math.floor((m[1] + m[3]) / G);
      const d0 = Math.floor((m[2] - m[3]) / G), d1 = Math.floor((m[2] + m[3]) / G);
      if ((a1 - a0 + 1) * (b1 - b0 + 1) * (d1 - d0 + 1) > 64) return false;
      for (let a = a0; a <= a1; a++) for (let b = b0; b <= b1; b++) for (let d = d0; d <= d1; d++) visit(gk(a, b, d));
      return true;
    };
    list.forEach((c, i) => { if (!cellsOf(c.m, (k) => { const l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]); })) big.push(i); });
    const near = (A, B) => { const dx = A[0] - B[0], dy = A[1] - B[1], dz = A[2] - B[2], rr = A[3] + B[3]; return dx * dx + dy * dy + dz * dz <= rr * rr; };
    let haloTotal = 0;
    const tasks = windows.map((w, wi) => {
      const halo = new Set();
      if (!final) {
        for (const i of w) {
          const A = list[i].m;
          const ok = cellsOf(A, (k) => { const l = grid.get(k); if (l) for (const j of l) if (winOf[j] !== wi && !halo.has(j) && near(A, list[j].m)) halo.add(j); });
          if (!ok) for (let j = 0; j < list.length; j++) if (winOf[j] !== wi && !halo.has(j) && near(A, list[j].m)) halo.add(j); // 아주 큰 덩어리(드묾)
        }
        for (const j of big) if (winOf[j] !== wi && !halo.has(j)) for (const i of w) if (near(list[i].m, list[j].m)) { halo.add(j); break; }
      }
      haloTotal += halo.size;
      const ref = (i) => ({ file: list[i].file, off: list[i].off, len: list[i].len });
      return { kind: 'level', level, win: wi, final, own: w.map(ref), halo: [...halo].map(ref), tri: w.reduce((a, i) => a + list[i].m[5], 0) };
    }).sort((a, b) => b.tri - a.tri);
    fs.mkdirSync(path.join(work, `L${level + 1}`), { recursive: true }); fs.mkdirSync(path.join(work, `G${level}`), { recursive: true });
    const before = { ...stat };
    await runPool({ phase: 'dag', tiles, cfg, eligible }, listQueue(tasks), (m) => { collect(level, m.win, m); addStat(m.stats); });
    const d = (k) => stat[k] - before[k];
    console.log(`단계 ${level} (한도 ${(cfg.baseError * 2 ** level).toPrecision(3)} m) · 덩어리 ${list.length} (${(tris / 1e6).toFixed(2)}M) · 창 ${windows.length} · 줄인 묶음 ${d('reduced')} · 넘김 ${d('carried')} · 점 ${d('points')} 중 창 밖 잠금 ${(100 * d('outside') / Math.max(1, d('points'))).toFixed(1)}% · 묶음 경계 잠금 ${(100 * d('sharedPts') / Math.max(1, d('points'))).toFixed(1)}% · 부재 이음 ${(100 * d('coupled') / Math.max(1, d('points'))).toFixed(1)}%${d('topoVerts') ? ` · 비다양체 변 ${d('nmEdges')}(이음 ${d('nmEdgesCoupled')}) 꼭짓점 ${(100 * d('nmVerts') / d('topoVerts')).toFixed(1)}%` : ''}${d('added') ? ` · 새 꼭짓점 ${d('added')}` : ''}${d('thinComps') ? ` · 가는 덩이 ${d('thinComps')}(${(d('thinIn') / 1e3).toFixed(0)}K→${(d('thinOut') / 1e3).toFixed(0)}K, 그대로 ${d('thinKept')})` : ''}${d('cpUsed') ? ` · 잠김: 이음 점 ${(100 * d('cpLocked') / d('cpUsed')).toFixed(0)}% / 그 밖 ${(100 * d('npLocked') / Math.max(1, d('npUsed'))).toFixed(0)}%` : ''} · 테두리 덩어리 ${haloTotal} · 다음 ${current.length}${final ? ' · 마지막' : ''} · ${mem()} · ${sec()} s`);
    if (level > 0) fs.rmSync(path.join(work, `L${level}`), { recursive: true, force: true }); // L0(원본 덩어리)은 다시 돌리기용으로 끝까지 둔다
    if (final || !current.length) break;
    level++;
  }

  // 5) 페이지: 묶음을 (굵은 단계 먼저, 공간 순서) 줄 세워 담기 → 기댐(그 묶음을 줄여 만든 덩어리가 든 묶음의 페이지)
  const parents = groupsMeta.map(() => new Set());
  groupsMeta.forEach((g, gi) => { for (const r of g.refs) { const src = groupId.get(r); if (src !== undefined) parents[src].add(gi); } });
  const q = (v, o) => Math.min(131071, Math.max(0, Math.floor(((v - o) / cube.s) * 131071)));
  const gorder = groupsMeta.map((_, i) => i).sort((a, b) => (groupsMeta[b].level - groupsMeta[a].level)
    || (morton17(q(groupsMeta[a].s[0], cube.o[0]), q(groupsMeta[a].s[1], cube.o[1]), q(groupsMeta[a].s[2], cube.o[2])) - morton17(q(groupsMeta[b].s[0], cube.o[0]), q(groupsMeta[b].s[1], cube.o[1]), q(groupsMeta[b].s[2], cube.o[2]))));
  const pages = [], pageOfGroup = new Int32Array(groupsMeta.length).fill(-1);
  let cur = null;
  for (const gi of gorder) {
    const g = groupsMeta[gi];
    const full = cur && cur.groups.length && (cur.c + g.n > PAGE_LIMITS.clusters || cur.v + g.v > PAGE_LIMITS.vertices || cur.t + g.t > PAGE_LIMITS.triangles);
    if (!cur || full) { cur = { groups: [], c: 0, v: 0, t: 0 }; pages.push(cur); }
    cur.groups.push(gi); cur.c += g.n; cur.v += g.v; cur.t += g.t;
    pageOfGroup[gi] = pages.length - 1;
  }
  // 파일(노드): 페이지 64장씩. 뿌리 = 기댐 없는 페이지(가장 굵은 묶음) → roots.bin.
  const PER = 64, nodes = [], rootPages = [], rootBufs = [];
  let rootAt = 0, bytes = 0, dagTri = 0;
  for (let p0 = 0; p0 < pages.length; p0 += PER) {
    const ni = nodes.length, file = `p${ni}.bin`, metas = [], bufs = [];
    let off = 0;
    for (let p = p0; p < Math.min(pages.length, p0 + PER); p++) {
      const pg = pages[p];
      const deps = new Set();
      for (const gi of pg.groups) for (const pa of parents[gi]) { const pp = pageOfGroup[pa]; if (pp !== p) deps.add(pp); }
      // 페이지의 덩어리: 묶음 구성원(부모 = 그 묶음의 단순화 구), refined → 그 묶음을 만든 묶음의 페이지
      const groupObjs = readRecords(pg.groups.map((gi) => groupsMeta[gi]));
      const clusters = [];
      const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      let e0 = Infinity, e1 = 0;
      groupObjs.forEach((go, k) => {
        const parent = go.simplified;
        if (Number.isFinite(parent[4])) { e0 = Math.min(e0, parent[4]); e1 = Math.max(e1, parent[4]); }
        for (const c of go.members) {
          let refinedPage = null;
          if (Array.isArray(c.refined)) { const src = groupId.get(c.refined.join(',')); if (src !== undefined) refinedPage = pageOfGroup[src]; }
          clusters.push({ c, parent, refinedPage });
          for (let a = 0; a < 3; a++) { box[a] = Math.min(box[a], c.cull[a] - c.cull[3]); box[a + 3] = Math.max(box[a + 3], c.cull[a] + c.cull[3]); }
        }
        void k;
      });
      const enc = encodePage(clusters);
      dagTri += pg.t;
      const meta = { c: pg.c, v: pg.v, t: pg.t, deps: [...deps], box: box.map((v) => +v.toFixed(3)), err: [Number.isFinite(e0) ? +e0.toPrecision(4) : 0, +e1.toPrecision(4)], len: enc.length };
      if (!deps.size) { rootPages.push(p); meta.file = 'roots.bin'; meta.off = rootAt; rootAt += enc.length; rootBufs.push(Buffer.from(enc)); }
      else { meta.off = off; off += enc.length; bufs.push(Buffer.from(enc)); }
      bytes += enc.length;
      metas.push(meta);
    }
    fs.writeFileSync(path.join(outDir, file), Buffer.concat(bufs));
    nodes.push({ file, base: p0, pages: metas });
  }
  fs.writeFileSync(path.join(outDir, 'roots.bin'), Buffer.concat(rootBufs));
  // 지형(v1·v2 와 같게)
  const tree = region ? [] : terrainTree(tileset);
  const missingTerrain = tree.filter((t) => !fs.existsSync(path.join(inDir, t.uri))).length;
  const terrain = missingTerrain ? [] : tree.map((t) => {
    const file = `terrain/${path.basename(t.uri)}`;
    fs.mkdirSync(path.join(outDir, 'terrain'), { recursive: true });
    fs.copyFileSync(path.join(inDir, t.uri), path.join(outDir, file));
    return { file, error: t.error, parent: t.parent, box: t.box };
  });
  const totals = { triangles: original, collapsed, dagTriangles: dagTri, clusters: 0, pages: pages.length, bytes, rootBytes: rootAt, groups: groupsMeta.length, levels: level + 1, seconds: sec(), ...stat };
  const index = {
    v: FORMAT_VERSION, kind: 'mir-lab-clusters', createdAt: new Date().toISOString(), source: 'tiles3d-lite 원본 단계 · 전역 단계 그래프(v3)',
    limits: { page: PAGE_LIMITS, clusterWords: CLUSTER_WORDS }, config: { ...cfg, leaf: LEAF, window: WIN, weld: WELD },
    totals, tiles: tiles.map((ts) => ({ t: ts.t, s: ts.s })), nodes, roots: rootPages, terrain,
  };
  fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify(index));
  if (process.env.LAB_KEEP !== '1') fs.rmSync(work, { recursive: true, force: true });
  console.log(JSON.stringify(totals));
} else if (!isMainThread) {
  await ready();
  const ctx = { work: workerData.work, tiles: workerData.tiles, cfg: workerData.cfg, eligible: workerData.eligible ? new Set(workerData.eligible) : null };
  let leafOf = null, haloOf = null;
  if (workerData.phase === 'split') {
    leafOf = makeLeafOf(workerData.frame, new Map(workerData.leafKeys));
    haloOf = makeExtIndex(workerData.ext);
  }
  parentPort.on('message', async (task) => {
    try {
      if (task.kind === 'count') {
        const r = await countTile(fs.readFileSync(path.join(workerData.inDir, task.uri)), workerData.frame);
        parentPort.postMessage({ k: task.k, ...r }, [r.keys.buffer, r.vals.buffer, r.objIds.buffer, r.objVals.buffer]);
      } else if (task.kind === 'split') {
        const index = await splitTile(fs.readFileSync(path.join(workerData.inDir, task.uri)), task.k, workerData.frame, leafOf, haloOf, path.join(ctx.work, 'chunks', `t${task.k}.bin`));
        parentPort.postMessage({ k: task.k, index });
      } else if (task.kind === 'prep') {
        const { own, collapsed, tjSplits } = prepLeaf(task, ctx);
        const original = own.reduce((a, c) => a + c.idx.length / 3, 0);
        const file = path.join(ctx.work, 'L0', `p${task.win}.bin`);
        const loc = own.length ? writeRecords(file, own) : [];
        const meta = (c) => [c.cull[0], c.cull[1], c.cull[2], c.cull[3], c.lod[4], c.idx.length / 3, c.n, c.cls];
        parentPort.postMessage({ win: task.win, original, collapsed, tjSplits, next: own.map((c, i) => ({ file, off: loc[i][0], len: loc[i][1], m: meta(c) })) });
      } else if (task.kind === 'level') {
        const own = readRecords(task.own);
        // 테두리 덩어리의 (열쇠, 부재) — 정렬해 두면 창 꼭짓점과 나란히 훑어 맞춘다
        const hs = readRecords(task.halo);
        let n = 0;
        for (const c of hs) n += c.n;
        const hk = new Uint32Array(n), hl = new Uint32Array(n), hd = new Uint32Array(n);
        let k = 0;
        for (const c of hs) for (let i = 0; i < c.n; i++, k++) { hk[k] = c.khi[i]; hl[k] = c.klo[i]; hd[k] = c.id[i]; }
        const o = new Uint32Array(n);
        for (let i = 0; i < n; i++) o[i] = i;
        o.sort((a, b) => (hk[a] - hk[b]) || (hl[a] - hl[b]) || (hd[a] - hd[b]));
        const halo = { n, khi: Uint32Array.from(o, (i) => hk[i]), klo: Uint32Array.from(o, (i) => hl[i]), id: Uint32Array.from(o, (i) => hd[i]) };
        const r = processWindow(own, halo, task.level, ctx.tiles, ctx.cfg, task.final, ctx.eligible);
        parentPort.postMessage({ win: task.win, ...writeResult(ctx, task.level, task.win, r) });
      }
    } catch (e) {
      parentPort.postMessage({ error: `${task.kind} ${task.k ?? task.win}: ${e?.stack ?? e}` });
    }
  });
}
