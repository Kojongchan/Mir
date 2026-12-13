// 신엔진 시험(D41) — 덩어리(클러스터) 단계 그래프 만들기. meshoptimizer 의 clusterlod.h(나나이트 방식, MIT)를 JS 로 옮김.
// 원본 메시를 삼각형 ≤128개 덩어리로 나누고, 이웃 덩어리 몇 개를 묶어(그룹) 절반으로 줄인 뒤 다시 덩어리로 나누기를 반복한다.
// 그룹 경계 꼭짓점은 잠가 틈이 없고, 다음 단계에서 그룹이 바뀌므로 경계가 풀려 계속 줄어든다(지금 타일 사다리가 끊긴 원인 해결).
// 단순화는 원래 꼭짓점만 고르므로(새 좌표를 만들지 않음) 위치·색·부재 ID 는 원본 그대로다.
//
// 그리기 규칙(클러스터 c, 속한 그룹 g, c 를 만든 그룹 r):
//   화면 오차(g.simplified) > 기준  그리고  (r 없음  또는  화면 오차(r.simplified) ≤ 기준)
// 오차·경계구는 단조(부모 ≥ 자식)라 어느 시점에서도 표면이 한 번씩만 덮인다.
import { MeshoptClusterizer, MeshoptSimplifier } from 'meshoptimizer';

export const DEFAULT_CONFIG = {
  maxVertices: 128, minTriangles: 42, maxTriangles: 128,
  partitionSize: 16,          // 그룹당 덩어리 수(목표)
  simplifyRatio: 0.5,         // 단계마다 삼각형 절반(목표)
  simplifyThreshold: 0.85,    // 85 % 넘게 남으면 이번 단계는 못 줄인 것 → 그대로 다음 단계로 넘김
  // 단계별 허용 오차(m): baseError × 2^깊이. BIM 은 따로 떨어진 작은 부재가 많아, 오차 제한 없이 절반을 맞추면 부재를 통째로
  // 지워 첫 단계부터 오차가 수십 m 로 튄다(비탈 타일 931: 15.7 m) — 그러면 원본이 아주 멀리서도 쓰인다. 오차를 단계마다
  // 두 배씩만 허용해 화면 거리도 두 배씩 고르게 바뀌게 한다.
  baseError: 0.01,
  maxError: 2000,             // 이보다 크면 더 줄이지 않는다(마지막 그룹)
  prune: process.env.LAB_PRUNE !== '0',                // 오차보다 작은 떨어진 부품은 굵은 단계에서 뺀다(볼트 등)
  sloppyFallback: false,      // 막히면 격자 단순화(부재 경계를 섞을 수 있어 기본 끔)
  // 열린 가장자리 고정: 부재가 타일 경계에서 잘린 자리(와 판 모양 부재의 테두리)는 타일마다 따로 줄이면 굵은 단계에서 양쪽 선이
  // 어긋나 머리카락 틈이 생긴다(멀리서 사면에 흰 점선 — 가까이 가면 사라짐). 그 가장자리 꼭짓점을 움직이지 않게.
  // (시험해 보니 굵은 단계가 3배로 무거워져 기본 끔 — 대신 아래 T자 이음 고치기로 틈을 막는다.)
  lockBorder: process.env.LAB_LOCK_BORDER === '1',
  // T자 이음 고치기(scripts/lab/tjunction.mjs): 이웃 면 긴 변 위의 꼭짓점에서 변을 나눠 이음을 한 몸으로(틈 없이 단순화).
  // 타일 경계 고정(seams): 이웃 타일의 열린 가장자리에 닿는 꼭짓점을 고정. 둘 다 사면 틈은 막았지만 전체 모델에서 원본 +20 %·
  // 같은 시점 삼각형 3.5~6배(경계 꼭짓점 3,600만 개가 굵은 단계까지 남음, 12-11 측정) → 기본 끔. 시험할 때만 LAB_TJ=1 · LAB_SEAMS=1.
  tjunctions: process.env.LAB_TJ === '1',
  seams: process.env.LAB_SEAMS === '1',
};

const BIG = 3.0e38;

export async function ready() {
  await MeshoptClusterizer.ready;
  await MeshoptSimplifier.ready;
}

/** 꼭짓점 목록의 경계구(축 정렬 상자 중심 + 최대 거리). */
export function sphereOf(positions, verts) {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (const v of verts) {
    const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2];
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (z < z0) z0 = z;
    if (x > x1) x1 = x; if (y > y1) y1 = y; if (z > z1) z1 = z;
  }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = (z0 + z1) / 2;
  let r2 = 0;
  for (const v of verts) {
    const dx = positions[v * 3] - cx, dy = positions[v * 3 + 1] - cy, dz = positions[v * 3 + 2] - cz;
    const d = dx * dx + dy * dy + dz * dz;
    if (d > r2) r2 = d;
  }
  return { c: [cx, cy, cz], r: Math.sqrt(r2), e: 0 };
}

/** 구들을 감싸는 구(보수적), 오차는 최댓값. */
export function mergeSpheres(list) {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, e = 0;
  for (const s of list) {
    x0 = Math.min(x0, s.c[0] - s.r); y0 = Math.min(y0, s.c[1] - s.r); z0 = Math.min(z0, s.c[2] - s.r);
    x1 = Math.max(x1, s.c[0] + s.r); y1 = Math.max(y1, s.c[1] + s.r); z1 = Math.max(z1, s.c[2] + s.r);
    if (s.e > e) e = s.e;
  }
  const c = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
  let r = 0;
  for (const s of list) r = Math.max(r, Math.hypot(s.c[0] - c[0], s.c[1] - c[1], s.c[2] - c[2]) + s.r);
  return { c, r, e };
}

export const uniqueOf = (indices) => {
  const seen = new Set(), out = [];
  for (const v of indices) if (!seen.has(v)) { seen.add(v); out.push(v); }
  return out;
};

/**
 * 부분 메시(전역 인덱스)를 지역 배열로 옮긴다 — WASM 호출마다 전체 꼭짓점을 복사하지 않도록.
 * 반환: { local: Uint32Array 지역 인덱스, pos: Float32Array, lock: Uint8Array|null, back: Uint32Array 지역→전역 }
 */
function compact(indices, positions, locks) {
  const map = new Map(), back = [];
  const local = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i];
    let l = map.get(v);
    if (l === undefined) { l = back.length; map.set(v, l); back.push(v); }
    local[i] = l;
  }
  const pos = new Float32Array(back.length * 3);
  const lock = locks ? new Uint8Array(back.length) : null;
  for (let l = 0; l < back.length; l++) {
    const v = back[l];
    pos[l * 3] = positions[v * 3]; pos[l * 3 + 1] = positions[v * 3 + 1]; pos[l * 3 + 2] = positions[v * 3 + 2];
    if (lock) lock[l] = locks[v];
  }
  return { local, pos, lock, back: Uint32Array.from(back) };
}

/** 삼각형 목록(전역 인덱스) → 덩어리들 { indices: Uint32Array(전역), refined }. */
export function clusterize(indices, positions, cfg, refined) {
  if (indices.length === 0) return [];
  const { local, pos, back } = compact(indices, positions, null);
  const m = MeshoptClusterizer.buildMeshletsFlex(local, pos, 3, cfg.maxVertices, cfg.minTriangles, cfg.maxTriangles, 0, 2.0);
  const out = [];
  for (let i = 0; i < m.meshletCount; i++) {
    const vo = m.meshlets[i * 4], to = m.meshlets[i * 4 + 1], tc = m.meshlets[i * 4 + 3];
    const idx = new Uint32Array(tc * 3);
    for (let j = 0; j < tc * 3; j++) idx[j] = back[m.vertices[vo + m.triangles[to + j]]];
    out.push({ indices: idx, refined, bounds: null });
  }
  return out;
}

/** 덩어리들을 이웃끼리 묶는다(공유 꼭짓점이 많은 순, 모자라면 공간 순서로 채움). 반환: 그룹별 덩어리 번호 배열. */
export function partition(clusters, remap, size) {
  const n = clusters.length;
  if (n <= size) return [clusters.map((_, i) => i)];
  // 공간 순서(모턴 곡선) — 시작점과 채우기에 쓴다.
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (const c of clusters) { const p = c.bounds.c; x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); z0 = Math.min(z0, p[2]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); z1 = Math.max(z1, p[2]); }
  const span = Math.max(x1 - x0, y1 - y0, z1 - z0, 1e-9);
  const part1by2 = (v) => { v &= 0x3ff; v = (v | (v << 16)) & 0x030000ff; v = (v | (v << 8)) & 0x0300f00f; v = (v | (v << 4)) & 0x030c30c3; v = (v | (v << 2)) & 0x09249249; return v; };
  const code = clusters.map((c) => {
    const q = (v, o) => Math.min(1023, Math.max(0, Math.floor(((v - o) / span) * 1023)));
    return (part1by2(q(c.bounds.c[0], x0)) | (part1by2(q(c.bounds.c[1], y0)) << 1) | (part1by2(q(c.bounds.c[2], z0)) << 2)) >>> 0;
  });
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => code[a] - code[b]);
  // 이웃 관계: 같은 위치 꼭짓점을 공유하는 덩어리.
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
  const part = new Int32Array(n).fill(-1), parts = [];
  let cursor = 0;
  for (const seed of order) {
    if (part[seed] >= 0) continue;
    const id = parts.length, members = [seed];
    part[seed] = id;
    const cand = new Map();
    const grow = (c) => { for (const [nb, k] of adj[c]) if (part[nb] < 0) cand.set(nb, (cand.get(nb) ?? 0) + k); };
    grow(seed);
    while (members.length < size && cand.size) {
      let best = -1, bk = -1;
      for (const [c, k] of cand) if (k > bk) { bk = k; best = c; }
      cand.delete(best);
      if (part[best] >= 0) continue;
      part[best] = id; members.push(best); grow(best);
    }
    // 이어진 이웃이 모자라면(따로 떨어진 부재들) 공간 순서상 가까운 것으로 채운다.
    while (members.length < size) {
      while (cursor < n && part[order[cursor]] >= 0) cursor++;
      if (cursor >= n) break;
      const c = order[cursor];
      part[c] = id; members.push(c);
    }
    parts.push(members);
  }
  return parts;
}

/** 그룹 경계(다른 그룹도 쓰는 위치)의 꼭짓점을 잠근다. 같은 위치의 모든 꼭짓점을 함께. */
function lockBoundary(locks, clusters, parts, remap, extraLock) {
  const owner = new Int32Array(remap.length).fill(-1);
  const shared = new Uint8Array(remap.length);
  parts.forEach((members, g) => {
    for (const ci of members) for (const v of clusters[ci].indices) {
      const r = remap[v];
      if (owner[r] === -1) owner[r] = g; else if (owner[r] !== g) shared[r] = 1;
    }
  });
  for (let v = 0; v < remap.length; v++) locks[v] = shared[remap[v]] | (extraLock ? extraLock[v] : 0);
}

export function simplifyGroup(merged, positions, locks, target, limit, cfg) {
  const { local, pos, lock, back } = compact(merged, positions, locks);
  const flags = ['ErrorAbsolute', ...(cfg.prune ? ['Prune'] : []), ...(cfg.lockBorder ? ['LockBorder'] : [])];
  let [out, error] = MeshoptSimplifier.simplifyWithAttributes(local, pos, 3, new Float32Array(0), 0, [], lock, target, limit, flags);
  let sloppy = false;
  if (cfg.sloppyFallback && out.length > target) {
    const [s, e] = MeshoptSimplifier.simplifySloppy(local, pos, 3, lock, target, BIG);
    if (s.length < out.length) { out = s; error = e * MeshoptSimplifier.getScale(pos, 3) * 2; sloppy = true; }
  }
  const global = new Uint32Array(out.length);
  for (let i = 0; i < out.length; i++) global[i] = back[out[i]];
  return { indices: global, error, sloppy };
}

/**
 * 메시 하나의 단계 그래프. mesh = { positions: Float32Array|Float64Array (n*3, m 단위), indices: Uint32Array, lock?: Uint8Array }.
 * 반환: { groups: [{ depth, simplified: {c, r, e}, clusters: [{ indices, refined, bounds }] }], stats }.
 * clusters[k].bounds 는 화면 밖 제외용 꼭 맞는 구, refined 는 그 덩어리를 만든 그룹 번호(-1 = 원본).
 */
export function buildDag(mesh, cfg = DEFAULT_CONFIG) {
  const positions = mesh.positions, nv = positions.length / 3;
  const f32 = positions instanceof Float32Array ? positions : Float32Array.from(positions);
  const remap = MeshoptSimplifier.generatePositionRemap(f32, 3);
  const locks = new Uint8Array(nv);
  const stats = { levels: [], stuck: 0, sloppy: 0 };
  let clusters = clusterize(mesh.indices, positions, cfg, -1);
  for (const c of clusters) c.bounds = sphereOf(positions, uniqueOf(c.indices));
  const groups = [];
  // 빈 덩어리(아래 묶음이 통째로 지워진 자리 표시)는 그 묶음 구 그대로.
  const tight = (c) => (c.indices.length ? sphereOf(positions, uniqueOf(c.indices)) : { ...c.bounds, c: [...c.bounds.c], e: 0 });
  let depth = 0;
  while (clusters.length > 1) {
    const tri = clusters.reduce((a, c) => a + c.indices.length / 3, 0);
    const limit = cfg.baseError * 2 ** depth;
    stats.levels.push({ depth, clusters: clusters.length, triangles: tri, maxError: clusters.reduce((m, c) => Math.max(m, c.bounds.e), 0), limit });
    const parts = partition(clusters, remap, cfg.partitionSize);
    lockBoundary(locks, clusters, parts, remap, mesh.lock ?? null);
    const pending = [];
    let reduced = false;
    for (const members of parts) {
      const group = members.map((i) => clusters[i]);
      let total = 0;
      for (const c of group) total += c.indices.length;
      const merged = new Uint32Array(total);
      let at = 0;
      for (const c of group) { merged.set(c.indices, at); at += c.indices.length; }
      const target = Math.floor((merged.length / 3) * cfg.simplifyRatio) * 3;
      const bounds = mergeSpheres(group.map((c) => c.bounds));
      // 빈 덩어리만 모인 묶음: 줄일 것이 없다(위 단계로 빈 덩어리 하나를 넘긴다).
      const s = merged.length ? simplifyGroup(merged, positions, locks, target, Math.max(limit, bounds.e), cfg) : { indices: new Uint32Array(0), error: 0, sloppy: false };
      if (s.indices.length > merged.length * cfg.simplifyThreshold) {
        if (limit < cfg.maxError) { stats.carried = (stats.carried ?? 0) + 1; pending.push(...group); continue; } // 다음 단계(오차 2배)에서 다시
        stats.stuck++;
        groups.push({ depth, simplified: { ...bounds, e: Infinity }, clusters: group.map((c) => ({ ...c, bounds: c.refined === -1 ? c.bounds : tight(c) })) });
        continue;
      }
      reduced = true;
      if (s.sloppy) stats.sloppy++;
      bounds.e = Math.max(bounds.e, s.error);
      const gid = groups.length;
      groups.push({ depth, simplified: bounds, clusters: group.map((c) => ({ ...c, bounds: c.refined === -1 ? c.bounds : tight(c) })) });
      const outs = clusterize(s.indices, positions, cfg, gid);
      for (const c of outs) { c.bounds = { ...bounds, c: [...bounds.c] }; pending.push(c); }
      // 묶음이 통째로 지워지면(아주 작은 조각 지우기) 위 단계에 이 묶음을 가리키는 덩어리가 없어, 이 묶음이 든 페이지를 아무도
      // 요청하지 않는다(멀리서 몇 px 로 보여야 할 작은 부재가 빠짐). 그리지 않고 길만 가리키는 빈 덩어리를 대신 남긴다.
      if (!outs.length) { pending.push({ indices: new Uint32Array(0), refined: gid, bounds: { ...bounds, c: [...bounds.c] } }); stats.placeholders = (stats.placeholders ?? 0) + 1; }
    }
    clusters = pending;
    depth++;
    if (!reduced && limit >= cfg.maxError) break;
  }
  // 오차 상한까지 가도 하나로 줄지 않은 덩어리들 = 마지막 그룹(늘 그림).
  if (clusters.length > 1) {
    stats.levels.push({ depth, clusters: clusters.length, triangles: clusters.reduce((a, c) => a + c.indices.length / 3, 0), maxError: clusters.reduce((m, c) => Math.max(m, c.bounds.e), 0) });
    groups.push({ depth, simplified: { ...mergeSpheres(clusters.map((c) => c.bounds)), e: Infinity }, clusters: clusters.map((c) => ({ ...c, bounds: c.refined === -1 ? c.bounds : tight(c) })) });
    clusters = [];
  }
  if (clusters.length) {
    const c = clusters[0];
    stats.levels.push({ depth, clusters: 1, triangles: c.indices.length / 3, maxError: c.bounds.e });
    groups.push({ depth, simplified: { ...c.bounds, e: Infinity }, clusters: [{ ...c, bounds: c.refined === -1 ? c.bounds : tight(c) }] });
  }
  return { groups, stats };
}

/**
 * v2(공간 블록 · 합치며 줄이기, scripts/lab/blocks.mjs)용: 주어진 덩어리들로 단계를 이어 쌓는다.
 *   positions: 단순화·이웃 판단용 좌표(Float32, 블록 기준점 기준 — 타일 경계에서 몇 mm 어긋난 같은 점은 같은 값으로 맞붙인 것)
 *   truePositions: 경계구용 실제 좌표(Float64, 같은 기준점) · remap: 같은 자리 번호(이웃·그룹 경계 판단) · lock: 잠근 꼭짓점(바깥 블록과의 이음)
 *   clusters: [{ indices(Uint32 전역), refined(-1 원본 · ≥0 이 블록의 그룹 · -2 아래 블록에서 온 것 = ext), ext?, bounds({c,r,e}) }]
 *   opts: { startDepth, final(뿌리면 끝까지 줄이고 남은 것을 마지막 그룹으로), cap(이 오차를 넘으면 위 블록으로 넘김), inputTriangles }
 * 반환: { groups, top(위 블록으로 넘길 덩어리), depth, stats }
 */
export function buildLevels(state, clusters, opts, cfg = DEFAULT_CONFIG) {
  const { positions, truePositions, remap } = state;
  const locks = new Uint8Array(positions.length / 3);
  const stats = { levels: [], stuck: 0, carried: 0, placeholders: 0 };
  const groups = [];
  const tight = (c) => (c.indices.length ? sphereOf(truePositions, uniqueOf(c.indices)) : { ...c.bounds, c: [...c.bounds.c], e: 0 });
  const memberOf = (c) => ({ ...c, bounds: c.refined === -1 ? c.bounds : tight(c) });
  const triOf = (list) => list.reduce((a, c) => a + c.indices.length / 3, 0);
  const inputTri = opts.inputTriangles ?? triOf(clusters);
  let depth = opts.startDepth ?? 0;
  for (;;) {
    const tri = triOf(clusters);
    if (!opts.final && (clusters.length <= cfg.partitionSize || tri <= inputTri / 8)) break; // 위 블록에서 이웃과 함께
    if (opts.final && clusters.length <= 1) break;
    const limit = cfg.baseError * 2 ** depth;
    stats.levels.push({ depth, clusters: clusters.length, triangles: tri, limit });
    // 오차가 비슷한 것끼리만: 자기 오차가 이번 한도보다 작은 덩어리만 묶어 줄이고, 더 굵은 덩어리는 한도가 따라올 때까지 기다린다.
    // (합치는 블록에 잠겨 있던 원본 경계 덩어리와 이미 굵은 덩어리를 한 그룹에 넣으면 경계 덩어리 오차가 한 번에 16배씩 뛰어,
    // 같은 거리에서 고운 단계에 머물러 삼각형이 5배로 늘었다.)
    const active = [], waiting = [];
    for (const c of clusters) ((c.bounds?.e ?? 0) < limit ? active : waiting).push(c);
    const parts = active.length ? partition(active, remap, cfg.partitionSize) : [];
    // 기다리는 덩어리와 닿은 점도 잠근다(한쪽만 줄이면 틈)
    lockBoundary(locks, waiting.length ? active.concat(waiting) : active, waiting.length ? [...parts, waiting.map((_, k) => active.length + k)] : parts, remap, state.lock ?? null);
    const pending = waiting.slice();
    let reduced = false;
    for (const members of parts) {
      const group = members.map((i) => active[i]);
      let total = 0;
      for (const c of group) total += c.indices.length;
      const merged = new Uint32Array(total);
      let at = 0;
      for (const c of group) { merged.set(c.indices, at); at += c.indices.length; }
      const target = Math.floor((merged.length / 3) * cfg.simplifyRatio) * 3;
      const bounds = mergeSpheres(group.map((c) => c.bounds));
      const s = merged.length ? simplifyGroup(merged, positions, locks, target, Math.max(limit, bounds.e), cfg) : { indices: new Uint32Array(0), error: 0, sloppy: false };
      if (s.indices.length > merged.length * cfg.simplifyThreshold) {
        if (limit < cfg.maxError) { stats.carried++; pending.push(...group); continue; }
        stats.stuck++;
        groups.push({ depth, simplified: { ...bounds, e: Infinity }, clusters: group.map(memberOf) });
        continue;
      }
      reduced = true;
      bounds.e = Math.max(bounds.e, s.error);
      const gid = groups.length;
      groups.push({ depth, simplified: bounds, clusters: group.map(memberOf) });
      const outs = clusterize(s.indices, positions, cfg, gid);
      for (const c of outs) { c.bounds = { ...bounds, c: [...bounds.c] }; pending.push(c); }
      if (!outs.length) { pending.push({ indices: new Uint32Array(0), refined: gid, bounds: { ...bounds, c: [...bounds.c] } }); stats.placeholders++; }
    }
    if (opts.trace) opts.trace.push({ limit, active: active.length, waiting: waiting.length, groups: parts.length, carried: stats.carried, triIn: triOf(active), triOut: triOf(pending) - triOf(waiting) });
    const triBefore = tri;
    clusters = pending;
    depth++;
    // 막힘 → 위 블록으로: 기다리는 덩어리가 없는데 이번 단계가 15 % 도 못 줄였으면 남은 것은 잠긴 블록 경계 띠다. 안쪽만 계속 굵게
    // 만들면 경계 띠가 여러 단계 원본으로 남고 오차 계단이 벌어져(0.08 → 1.2 m) 같은 거리에서 삼각형이 4배였다. 위 블록에서 경계가
    // 풀리므로 거기서 함께 줄인다(최신 클러스터 LOD 처럼 잠긴 경계가 한두 단계만 가게).
    const stall = Number(process.env.LAB_STALL || cfg.stallRatio || 0.85);
    if (!opts.final && waiting.length === 0 && stall < 1 && triOf(clusters) > triBefore * stall) break;
    if (!reduced) {
      if (!opts.final && limit >= (opts.cap ?? cfg.maxError)) break;   // 잠긴 이음 때문에 더 못 줄임 → 위 블록으로
      if (opts.final && limit >= cfg.maxError) break;
    }
  }
  if (opts.trace) {
    // 점검: 남은 삼각형 중 블록 경계(잠긴 점)에 닿은 것의 비율
    let touching = 0, total = 0;
    const L = state.lock;
    for (const c of clusters) for (let i = 0; i < c.indices.length; i += 3) {
      total++;
      if (L && (L[c.indices[i]] || L[c.indices[i + 1]] || L[c.indices[i + 2]])) touching++;
    }
    opts.trace.push({ end: true, total, touching });
  }
  if (opts.final && clusters.length) {
    // 뿌리: 남은 것 = 마지막 그룹(늘 그림)
    groups.push({ depth, simplified: { ...mergeSpheres(clusters.map((c) => c.bounds)), e: Infinity }, clusters: clusters.map(memberOf) });
    clusters = [];
  }
  return { groups, top: clusters, depth, stats };
}

/** v2: 원본 삼각형 → 원본 덩어리(경계구 포함). positions 로 덩어리를 나누고, 경계구는 truePositions 로. */
export function originalClusters(indices, positions, truePositions, cfg = DEFAULT_CONFIG) {
  const out = clusterize(indices, positions, cfg, -1);
  for (const c of out) c.bounds = sphereOf(truePositions, uniqueOf(c.indices));
  return out;
}
