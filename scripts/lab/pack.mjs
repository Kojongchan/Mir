// 신엔진 시험(D41) — 단계 그래프를 화면이 받아 갈 「페이지」로 묶어 이진 파일로 쓴다.
// 페이지 = 그룹 몇 개(그룹의 덩어리는 한 페이지에), 굵은 단계부터 차례로 → 페이지가 기대는(부모) 페이지는 늘 앞에 있다.
// 덩어리 기록(18 단어 = 72 B, 모두 little-endian):
//   0-3  화면 밖 제외용 구 (x, y, z, r)            — 타일셋 좌표(m), float32
//   4-8  자기 단계 구(그 덩어리를 만든 그룹) + 오차 — 원본 덩어리는 오차 0
//   9-13 부모 단계 구(속한 그룹) + 오차             — 마지막 그룹은 오차 +∞
//   14   만든 그룹(더 고운 단계)의 페이지 번호(전역) — 원본은 0xFFFFFFFF
//   15   페이지 안 첫 꼭짓점 번호 | (꼭짓점 수 << 24)   (꼭짓점 ≤ 128)
//   16   페이지 안 첫 삼각형 번호 | (삼각형 수 << 24)   (삼각형 ≤ 128)
//   17   타일 번호 | (투명 1 << 31)
// 꼭짓점 흐름(각각 meshopt 정점 압축): 위치 int16×3 + 0(8 B), 색 RGBA8(4 B), 부재 dbId u32(4 B), 감싸는 부재 dbId u32(4 B)
// 삼각형: 덩어리 안 번호 u8×3 을 u32 하나로(4 B).
import { MeshoptEncoder } from 'meshoptimizer';

export const PAGE_LIMITS = { clusters: 256, vertices: 24576, triangles: 32768 };
// 타일마다 첫 페이지(가장 굵은 단계들)는 작게 — 처음 열 때 모든 타일의 첫 페이지를 한 파일로 받는다(roots.bin).
export const ROOT_LIMITS = { clusters: 24, vertices: 2048, triangles: 2048 };
export const CLUSTER_WORDS = 18;
const NONE = 0xffffffff;

/**
 * 타일 하나의 단계 그래프들(프리미티브별) → 페이지들. 페이지 번호는 firstPage 부터(전역).
 * dags: [{ transparent, prim, groups }] — prim 은 glb.mjs readTile 의 프리미티브(원본 int16 좌표·색·ID·감쌈).
 * 반환: { pages: [{ groups, clusters, vertices, triangles, deps:Set, sphere, minError, maxError, ... }] }
 */
export function planPages(tileIndex, dags, firstPage, rootFirst = true) {
  // 모든 그룹을 (굵은 단계 먼저, 공간 순서) 줄 세운다.
  const all = [];
  dags.forEach((d, di) => d.groups.forEach((g, gi) => all.push({ di, gi, g })));
  const key = (s) => {
    const q = (v) => Math.floor(v / 16) & 0x3ff;
    return q(s.c[0]) * 1048576 + q(s.c[1]) * 1024 + q(s.c[2]);
  };
  all.sort((a, b) => (b.g.depth - a.g.depth) || (key(a.g.simplified) - key(b.g.simplified)));
  const pages = [];
  let cur = null;
  const groupPage = dags.map((d) => new Int32Array(d.groups.length).fill(-1));
  for (const item of all) {
    const clusters = item.g.clusters;
    let verts = 0, tris = 0;
    for (const c of clusters) { verts += uniqueCount(c.indices); tris += c.indices.length / 3; }
    const lim = rootFirst && pages.length === 1 ? ROOT_LIMITS : PAGE_LIMITS; // 지금 채우는 페이지가 첫 페이지면 작게(v1 타일의 뿌리)
    const full = cur && cur.items.length > 0 && (cur.clusters + clusters.length > lim.clusters || cur.vertices + verts > lim.vertices || cur.triangles + tris > lim.triangles);
    if (!cur || full) {
      cur = { index: firstPage + pages.length, tile: tileIndex, items: [], clusters: 0, vertices: 0, triangles: 0, deps: new Set() };
      pages.push(cur);
    }
    cur.items.push(item);
    cur.clusters += clusters.length; cur.vertices += verts; cur.triangles += tris;
    groupPage[item.di][item.gi] = cur.index;
  }
  // 기댐: 페이지 P 의 그룹이 줄어 만든 덩어리(부모)가 있는 페이지들. 부모 덩어리 = refined 가 그 그룹인 덩어리.
  const outputsOf = dags.map(() => new Map());
  dags.forEach((d, di) => d.groups.forEach((g, gi) => {
    for (const c of g.clusters) if (c.refined >= 0) {
      const m = outputsOf[di];
      if (!m.has(c.refined)) m.set(c.refined, new Set());
      m.get(c.refined).add(groupPage[di][gi]);
    }
  }));
  for (const p of pages) {
    for (const { di, gi } of p.items) for (const q of outputsOf[di].get(gi) ?? []) if (q !== p.index) p.deps.add(q);
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, e0 = Infinity, e1 = 0;
    for (const { g } of p.items) {
      const s = g.simplified;
      for (const c of g.clusters) {
        const b = c.bounds;
        x0 = Math.min(x0, b.c[0] - b.r); y0 = Math.min(y0, b.c[1] - b.r); z0 = Math.min(z0, b.c[2] - b.r);
        x1 = Math.max(x1, b.c[0] + b.r); y1 = Math.max(y1, b.c[1] + b.r); z1 = Math.max(z1, b.c[2] + b.r);
      }
      if (Number.isFinite(s.e)) { e0 = Math.min(e0, s.e); e1 = Math.max(e1, s.e); }
    }
    p.box = [x0, y0, z0, x1, y1, z1];
    p.error = [Number.isFinite(e0) ? e0 : 0, e1];
  }
  return { pages, groupPage };
}

function uniqueCount(indices) {
  return new Set(indices).size;
}

/**
 * 페이지 하나를 이진으로. origin = 덩어리 구 좌표를 타일셋 좌표로 되돌릴 기준(빌드에서 타일 중심을 뺐으면 그 값).
 * 반환: Uint8Array — [머리 32 B][압축 흐름 6개]. 머리: 'MLP1', 덩어리 수, 꼭짓점 수, 삼각형 수, 흐름 길이 6개는 뒤에(u32×6).
 */
export function encodePage(page, dags, groupPage, origin) {
  const clusters = [];
  for (const item of page.items) for (const c of item.g.clusters) clusters.push({ c, di: item.di, gi: item.gi, g: item.g });
  const nc = clusters.length;
  const rec = new ArrayBuffer(nc * CLUSTER_WORDS * 4);
  const f = new Float32Array(rec), u = new Uint32Array(rec);
  const pos = new Int16Array(page.vertices * 4), col = new Uint8Array(page.vertices * 4), ids = new Uint32Array(page.vertices), skin = new Uint32Array(page.vertices);
  const tri = new Uint32Array(page.triangles);
  let vAt = 0, tAt = 0;
  const [ox, oy, oz] = origin;
  clusters.forEach(({ c, di, g }, k) => {
    const prim = dags[di].prim, o = k * CLUSTER_WORDS;
    const b = c.bounds;
    f[o] = b.c[0] + ox; f[o + 1] = b.c[1] + oy; f[o + 2] = b.c[2] + oz; f[o + 3] = b.r;
    if (c.refined >= 0) {
      const s = dags[di].groups[c.refined].simplified;
      f[o + 4] = s.c[0] + ox; f[o + 5] = s.c[1] + oy; f[o + 6] = s.c[2] + oz; f[o + 7] = s.r; f[o + 8] = s.e;
      u[o + 14] = groupPage[di][c.refined];
    } else {
      f[o + 4] = b.c[0] + ox; f[o + 5] = b.c[1] + oy; f[o + 6] = b.c[2] + oz; f[o + 7] = b.r; f[o + 8] = 0;
      u[o + 14] = NONE;
    }
    const s = g.simplified;
    f[o + 9] = s.c[0] + ox; f[o + 10] = s.c[1] + oy; f[o + 11] = s.c[2] + oz; f[o + 12] = s.r; f[o + 13] = Number.isFinite(s.e) ? s.e : 3.0e38;
    // 꼭짓점: 덩어리 안에서 처음 나온 순서로.
    const local = new Map(), order = [];
    for (const v of c.indices) if (!local.has(v)) { local.set(v, order.length); order.push(v); }
    for (let j = 0; j < order.length; j++) {
      const v = order[j], w = vAt + j;
      pos[w * 4] = prim.pos[v * 3]; pos[w * 4 + 1] = prim.pos[v * 3 + 1]; pos[w * 4 + 2] = prim.pos[v * 3 + 2];
      col.set(prim.color.subarray(v * 4, v * 4 + 4), w * 4);
      ids[w] = prim.id[v];
      skin[w] = prim.skin ? prim.skin[v] : 0;
    }
    const nt = c.indices.length / 3;
    for (let t = 0; t < nt; t++) tri[tAt + t] = local.get(c.indices[t * 3]) | (local.get(c.indices[t * 3 + 1]) << 8) | (local.get(c.indices[t * 3 + 2]) << 16);
    u[o + 15] = vAt | (order.length << 24);
    u[o + 16] = tAt | (nt << 24);
    u[o + 17] = (page.tile & 0x7fffffff) | (dags[di].transparent ? 0x80000000 : 0);
    vAt += order.length; tAt += nt;
  });
  const bytes = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const streams = [
    MeshoptEncoder.encodeVertexBuffer(new Uint8Array(rec), nc, CLUSTER_WORDS * 4),
    MeshoptEncoder.encodeVertexBuffer(bytes(pos), vAt, 8),
    MeshoptEncoder.encodeVertexBuffer(col.subarray(0, vAt * 4), vAt, 4),
    MeshoptEncoder.encodeVertexBuffer(bytes(ids).subarray(0, vAt * 4), vAt, 4),
    MeshoptEncoder.encodeVertexBuffer(bytes(skin).subarray(0, vAt * 4), vAt, 4),
    MeshoptEncoder.encodeVertexBuffer(bytes(tri).subarray(0, tAt * 4), tAt, 4),
  ];
  const head = new Uint32Array(8);
  head[0] = 0x31504c4d; // 'MLP1'
  head[1] = nc; head[2] = vAt; head[3] = tAt;
  const total = 32 + 24 + streams.reduce((a, s) => a + s.length, 0);
  const out = new Uint8Array(total);
  out.set(new Uint8Array(head.buffer), 0);
  const lens = new Uint32Array(streams.map((s) => s.length));
  out.set(new Uint8Array(lens.buffer), 32);
  let at = 56;
  for (const s of streams) { out.set(s, at); at += s.length; }
  return out;
}

/**
 * v2(공간 블록): 페이지 하나를 이진으로. dags[di] = { transparent, vt, groups } — vt 는 블록의 꼭짓점 표
 * { pos: Int16Array(n*3 원본 int16), tile: Uint16Array(n 원본 타일 번호), color: Uint8Array(n*4), id: Uint32Array(n), skin: Uint32Array|null }.
 * 위치 흐름의 넷째 칸(v1 은 0)에 원본 타일 번호를 넣는다 → 꼭짓점마다 자기 타일의 이동·배율로 복원(원본 좌표 그대로).
 * 덩어리 기록 14: 같은 블록 그룹이면 블록 안 페이지 번호, 아래 블록 그룹이면 (전역 번호 | 0x80000000), 원본이면 없음.
 * origin = 블록 기준점(타일셋 좌표) — 구 좌표를 절대 좌표로. 아래 블록에서 온 덩어리의 자기 단계 구(ext.simplified)는 이미 절대 좌표.
 */
export function encodePageV2(page, dags, groupPage, origin) {
  const clusters = [];
  for (const item of page.items) for (const c of item.g.clusters) clusters.push({ c, di: item.di, gi: item.gi, g: item.g });
  const nc = clusters.length;
  const rec = new ArrayBuffer(nc * CLUSTER_WORDS * 4);
  const f = new Float32Array(rec), u = new Uint32Array(rec);
  const pos = new Int16Array(page.vertices * 4), col = new Uint8Array(page.vertices * 4), ids = new Uint32Array(page.vertices), skin = new Uint32Array(page.vertices);
  const tri = new Uint32Array(page.triangles);
  let vAt = 0, tAt = 0;
  const [ox, oy, oz] = origin;
  clusters.forEach(({ c, di, g }, k) => {
    const vt = dags[di].vt, o = k * CLUSTER_WORDS;
    const b = c.bounds;
    f[o] = b.c[0] + ox; f[o + 1] = b.c[1] + oy; f[o + 2] = b.c[2] + oz; f[o + 3] = b.r;
    if (c.refined >= 0) {
      const s = dags[di].groups[c.refined].simplified;
      f[o + 4] = s.c[0] + ox; f[o + 5] = s.c[1] + oy; f[o + 6] = s.c[2] + oz; f[o + 7] = s.r; f[o + 8] = s.e;
      u[o + 14] = groupPage[di][c.refined];
    } else if (c.refined === -2) {
      const s = c.ext.simplified;
      f[o + 4] = s.c[0]; f[o + 5] = s.c[1]; f[o + 6] = s.c[2]; f[o + 7] = s.r; f[o + 8] = s.e;
      u[o + 14] = (c.ext.page | 0x80000000) >>> 0;
    } else {
      f[o + 4] = b.c[0] + ox; f[o + 5] = b.c[1] + oy; f[o + 6] = b.c[2] + oz; f[o + 7] = b.r; f[o + 8] = 0;
      u[o + 14] = NONE;
    }
    const s = g.simplified;
    f[o + 9] = s.c[0] + ox; f[o + 10] = s.c[1] + oy; f[o + 11] = s.c[2] + oz; f[o + 12] = s.r; f[o + 13] = Number.isFinite(s.e) ? s.e : 3.0e38;
    const local = new Map(), order = [];
    for (const v of c.indices) if (!local.has(v)) { local.set(v, order.length); order.push(v); }
    for (let j = 0; j < order.length; j++) {
      const v = order[j], w = vAt + j;
      pos[w * 4] = vt.pos[v * 3]; pos[w * 4 + 1] = vt.pos[v * 3 + 1]; pos[w * 4 + 2] = vt.pos[v * 3 + 2]; pos[w * 4 + 3] = vt.tile[v];
      col.set(vt.color.subarray(v * 4, v * 4 + 4), w * 4);
      ids[w] = vt.id[v];
      skin[w] = vt.skin ? vt.skin[v] : 0;
    }
    const nt = c.indices.length / 3;
    for (let t = 0; t < nt; t++) tri[tAt + t] = local.get(c.indices[t * 3]) | (local.get(c.indices[t * 3 + 1]) << 8) | (local.get(c.indices[t * 3 + 2]) << 16);
    u[o + 15] = vAt | (order.length << 24);
    u[o + 16] = tAt | (nt << 24);
    u[o + 17] = (dags[di].transparent ? 0x80000000 : 0) >>> 0;
    vAt += order.length; tAt += nt;
  });
  const bytes = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const streams = [
    MeshoptEncoder.encodeVertexBuffer(new Uint8Array(rec), nc, CLUSTER_WORDS * 4),
    MeshoptEncoder.encodeVertexBuffer(bytes(pos).subarray(0, vAt * 8), vAt, 8),
    MeshoptEncoder.encodeVertexBuffer(col.subarray(0, vAt * 4), vAt, 4),
    MeshoptEncoder.encodeVertexBuffer(bytes(ids).subarray(0, vAt * 4), vAt, 4),
    MeshoptEncoder.encodeVertexBuffer(bytes(skin).subarray(0, vAt * 4), vAt, 4),
    MeshoptEncoder.encodeVertexBuffer(bytes(tri).subarray(0, tAt * 4), tAt, 4),
  ];
  const head = new Uint32Array(8);
  head[0] = 0x31504c4d; // 'MLP1'
  head[1] = nc; head[2] = vAt; head[3] = tAt;
  const total = 32 + 24 + streams.reduce((a, s) => a + s.length, 0);
  const out = new Uint8Array(total);
  out.set(new Uint8Array(head.buffer), 0);
  out.set(new Uint8Array(new Uint32Array(streams.map((s) => s.length)).buffer), 32);
  let at = 56;
  for (const s of streams) { out.set(s, at); at += s.length; }
  return out;
}
