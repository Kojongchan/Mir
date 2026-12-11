// 신엔진 시험(D41) — 가벼운 타일의 원본 단계 전체 → 덩어리 단계 그래프 페이지 파일들. 기존 타일·빌드와 별개.
//   node scripts/lab/build.mjs --in <tileset.json 과 c/*.glb 가 있는 폴더> --out <출력 폴더> [--jobs 4] [--only d931,d1003]
// 출력: index.json(타일·페이지 목록), roots.bin(타일마다 첫 페이지 = 가장 굵은 단계, 처음 열 때 한 번에 받음), p<k>.bin(타일 k 의 나머지 페이지).
import fs from 'node:fs';
import os from 'node:os';
import v8 from 'node:v8';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { readTile, tilesetPositions } from './glb.mjs';
import { ready, buildDag, DEFAULT_CONFIG } from './clod.mjs';
import { planPages, encodePage, PAGE_LIMITS, ROOT_LIMITS, CLUSTER_WORDS } from './pack.mjs';
import { borderInfo, lockAgainst, repairTJunctions } from './tjunction.mjs';

export const FORMAT_VERSION = 1;

/** 타일 읽기 + T자 이음 고치기(설정에 따라). */
async function prepareTile(buf) {
  const tile = await readTile(buf);
  let tjSplits = 0;
  if (DEFAULT_CONFIG.tjunctions) tile.prims = tile.prims.map((prim) => { const r = repairTJunctions(tile, prim); tjSplits += r.splits; return r.prim; });
  return { tile, tjSplits };
}

/** 1차: 타일 준비(T자 이음 고치기) + 열린 가장자리 선분(이웃 타일이 경계 꼭짓점을 고정할 때 씀). 준비한 타일도 돌려줌(2차에서 다시 쓰게). */
export async function tileBorders(buf) {
  const prepared = await prepareTile(buf);
  const { tile } = prepared;
  const parts = tile.prims.map((prim) => borderInfo(tile, prim));
  const out = new Float32Array(parts.reduce((a, x) => a + x.length, 0));
  let at = 0;
  for (const x of parts) { out.set(x, at); at += x.length; }
  return { segs: out, prepared };
}

/**
 * 타일 하나 → { meta, encoded: Uint8Array[] }. tileIndex 는 이 데이터의 타일 번호(덩어리 기록에 들어감).
 * neighborSegs: 이웃 타일들의 열린 가장자리(tileBorders) — 거기 닿는 이 타일 꼭짓점은 단순화에서 고정(타일 경계 틈 방지).
 */
export async function buildTile(buf, tileIndex, uri, neighborSegs = [], prepared = null) {
  const { tile, tjSplits } = prepared ?? await prepareTile(buf);
  const t0 = Date.now();
  const dags = [];
  // 기준점: 타일 꼭짓점 상자의 중심(단순화를 Float32 로 정밀하게).
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  const p64s = tile.prims.map((prim) => {
    const p = tilesetPositions(tile, prim);
    for (let i = 0; i < prim.count; i++) {
      const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
      if (x < x0) x0 = x; if (y < y0) y0 = y; if (z < z0) z0 = z;
      if (x > x1) x1 = x; if (y > y1) y1 = y; if (z > z1) z1 = z;
    }
    return p;
  });
  const origin = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
  const stats = { triangles: 0, dagTriangles: 0, clusters: 0, groups: 0, carried: 0, stuck: 0, levels: 0, tjSplits, seamLocked: 0 };
  tile.prims.forEach((prim, k) => {
    const p = p64s[k], pos = new Float32Array(prim.count * 3);
    for (let i = 0; i < prim.count * 3; i++) pos[i] = p[i] - origin[i % 3];
    const { lock, locked } = lockAgainst(tile, prim, neighborSegs);
    stats.seamLocked += locked;
    const { groups, stats: s } = buildDag({ positions: pos, indices: prim.index, lock }, DEFAULT_CONFIG);
    dags.push({ transparent: prim.transparent, prim, groups });
    stats.triangles += prim.index.length / 3;
    for (const g of groups) for (const c of g.clusters) { stats.dagTriangles += c.indices.length / 3; stats.clusters++; }
    stats.groups += groups.length; stats.carried += s.carried ?? 0; stats.stuck += s.stuck; stats.levels = Math.max(stats.levels, s.levels.length);
  });
  const { pages, groupPage } = planPages(tileIndex, dags, 0);
  const encoded = pages.map((p) => encodePage(p, dags, groupPage, origin));
  stats.ms = Date.now() - t0;
  const meta = {
    uri, t: tile.translation, s: tile.scale,
    pages: pages.map((p, k) => ({
      c: p.clusters, v: p.vertices, t: p.triangles, deps: [...p.deps].sort((a, b) => a - b),
      box: p.box.map((v, i) => +(v + origin[i % 3]).toFixed(3)), err: p.error.map((e) => +e.toPrecision(4)), len: encoded[k].length,
    })),
    stats,
  };
  return { meta, encoded };
}

/**
 * tileset.json → 지형(항공사진) 단계 트리: 내용이 있는 지형 노드를 너비 우선으로 [{ uri, error, parent, box }].
 * 지형은 덩어리로 바꾸지 않고 파일 그대로 그린다(기존 화면과 같은 지형·같은 단계: 전체 → 구역 → 원본).
 */
export function terrainTree(tileset) {
  const out = [];
  const queue = [{ n: tileset.root, kind: 'root', parent: -1 }];
  while (queue.length) {
    const { n, kind, parent } = queue.shift();
    const k = n.extras?.mir ?? kind;
    let me = parent;
    if (k === 'terrain' && n.content?.uri) {
      me = out.length;
      out.push({ uri: n.content.uri, error: +n.geometricError || 0, parent, box: n.boundingVolume?.box ?? null });
    }
    for (const c of n.children ?? []) queue.push({ n: c, kind: k, parent: me });
  }
  return out;
}

/** tileset.json → 원본 단계(오차 0) 구조물 타일 목록(지형 제외), 트리 순서. */
export function structureLeaves(tileset) {
  const out = [];
  const visit = (n, kind) => {
    const k = n.extras?.mir ?? kind;
    const uri = n.content?.uri;
    if (uri && +n.geometricError === 0 && k !== 'terrain') out.push(uri);
    for (const c of n.children ?? []) visit(c, k);
  };
  visit(tileset.root, 'root');
  return out;
}

if (isMainThread && process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
  const inDir = arg('in'), outDir = arg('out'), jobs = Number(arg('jobs', Math.max(1, os.cpus().length))), only = arg('only');
  if (!inDir || !outDir) { console.error('usage: --in <dir> --out <dir>'); process.exit(2); }
  const tileset = JSON.parse(fs.readFileSync(path.join(inDir, 'tileset.json'), 'utf8'));
  let uris = structureLeaves(tileset);
  if (only) { const want = new Set(only.split(',').map((s) => `c/${s}.glb`)); uris = uris.filter((u) => want.has(u)); }
  fs.mkdirSync(outDir, { recursive: true });
  const results = new Array(uris.length);
  const roots = [];
  const started = Date.now();
  const totals = { triangles: 0, dagTriangles: 0, clusters: 0, pages: 0, bytes: 0, rootBytes: 0, tjSplits: 0, seamLocked: 0 };
  /** 작업자 jobs 개로 tasks 를 나눠 돌림. onResult(msg) 가 끝날 때마다 불림. */
  const runPool = (tasks, onResult) => new Promise((resolve, reject) => {
    let next = 0, alive = 0;
    const spawn = () => {
      const w = new Worker(fileURLToPath(import.meta.url), { workerData: { inDir, outDir } });
      alive++;
      const feed = () => { if (next < tasks.length) w.postMessage(tasks[next++]); else w.terminate(); };
      w.on('message', (msg) => {
        if (msg.error) { reject(new Error(`${uris[msg.k]}: ${msg.error}`)); return; }
        onResult(msg);
        feed();
      });
      w.on('error', reject);
      w.on('exit', () => { if (--alive === 0) resolve(); });
      feed();
    };
    for (let j = 0; j < Math.min(jobs, tasks.length); j++) spawn();
  });
  // 1차(타일 경계 고정을 켰을 때만): 타일마다 열린 가장자리 → .borders/b<k>.bin
  const bdir = path.join(outDir, '.borders');
  fs.mkdirSync(bdir, { recursive: true });
  let done = 0;
  if (DEFAULT_CONFIG.seams) await runPool(uris.map((uri, k) => ({ kind: 'borders', k, uri })), () => {
    if (++done % 200 === 0 || done === uris.length) console.log(`가장자리 ${done}/${uris.length} · ${Math.round((Date.now() - started) / 1000)} s`);
  });
  // 이웃 = 타일셋 상자가 2 cm 안으로 겹치는 타일
  const boxOf = new Map();
  (function walk(n) { const u = n.content?.uri; if (u && n.boundingVolume?.box) boxOf.set(u, n.boundingVolume.box); for (const c of n.children ?? []) walk(c); })(tileset.root);
  const aabb = uris.map((u) => {
    const b = boxOf.get(u);
    if (!b) return null;
    const h = [0, 1, 2].map((i) => Math.abs(b[3 + i]) + Math.abs(b[6 + i]) + Math.abs(b[9 + i]) + 0.02);
    return [b[0] - h[0], b[1] - h[1], b[2] - h[2], b[0] + h[0], b[1] + h[1], b[2] + h[2]];
  });
  const neighbors = uris.map((_, k) => {
    const a = aabb[k];
    if (!a || !DEFAULT_CONFIG.seams) return [];
    const out = [];
    for (let j = 0; j < uris.length; j++) {
      const b = aabb[j];
      if (j === k || !b) continue;
      if (a[0] <= b[3] && b[0] <= a[3] && a[1] <= b[4] && b[1] <= a[4] && a[2] <= b[5] && b[2] <= a[5]) out.push(j);
    }
    return out;
  });
  // 2차: 덩어리 단계 빌드(이웃 가장자리에 닿는 꼭짓점 고정)
  done = 0;
  await runPool(uris.map((uri, k) => ({ kind: 'build', k, uri, neighbors: neighbors[k] })), ({ k, meta, encoded }) => {
    // 첫 페이지는 roots.bin 에, 나머지는 p<k>.bin 에.
    let off = 0;
    const rest = encoded.slice(1);
    fs.writeFileSync(path.join(outDir, `p${k}.bin`), Buffer.concat(rest.map((e) => Buffer.from(e))));
    meta.file = `p${k}.bin`;
    meta.pages.forEach((p, i) => { if (i === 0) return; p.off = off; off += p.len; });
    roots[k] = Buffer.from(encoded[0]);
    results[k] = meta;
    totals.triangles += meta.stats.triangles; totals.dagTriangles += meta.stats.dagTriangles; totals.clusters += meta.stats.clusters;
    totals.pages += meta.pages.length; totals.bytes += off + encoded[0].length; totals.rootBytes += encoded[0].length;
    totals.tjSplits += meta.stats.tjSplits ?? 0; totals.seamLocked += meta.stats.seamLocked ?? 0;
    if (++done % 50 === 0 || done === uris.length) console.log(`${done}/${uris.length} 타일 · 원본 ${(totals.triangles / 1e6).toFixed(1)}M → 단계 전체 ${(totals.dagTriangles / 1e6).toFixed(1)}M 삼각형 · 페이지 ${totals.pages} · ${(totals.bytes / 1048576).toFixed(0)} MB (첫 페이지 ${(totals.rootBytes / 1048576).toFixed(1)} MB) · ${Math.round((Date.now() - started) / 1000)} s`);
  });
  fs.rmSync(bdir, { recursive: true, force: true });
  // roots.bin: 타일 순서대로.
  let at = 0;
  results.forEach((m, k) => { m.pages[0].off = at; m.pages[0].file = 'roots.bin'; at += roots[k].length; });
  fs.writeFileSync(path.join(outDir, 'roots.bin'), Buffer.concat(roots));
  // 지형: 단계 트리 그대로, 파일은 terrain/ 에 복사(파일이 하나라도 없으면 — 로컬 시험 등 — 지형 없이).
  const tree = only ? [] : terrainTree(tileset);
  const missingTerrain = tree.filter((t) => !fs.existsSync(path.join(inDir, t.uri))).length;
  if (missingTerrain) console.warn(`지형 파일 ${missingTerrain}개가 없어 지형 없이 만듭니다.`);
  const terrain = missingTerrain ? [] : tree.map((t) => {
    const file = `terrain/${path.basename(t.uri)}`;
    fs.mkdirSync(path.join(outDir, 'terrain'), { recursive: true });
    fs.copyFileSync(path.join(inDir, t.uri), path.join(outDir, file));
    return { file, error: t.error, parent: t.parent, box: t.box };
  });
  const index = {
    v: FORMAT_VERSION, kind: 'mir-lab-clusters', createdAt: new Date().toISOString(), source: 'tiles3d-lite 원본 단계',
    limits: { page: PAGE_LIMITS, root: ROOT_LIMITS, clusterWords: CLUSTER_WORDS }, config: DEFAULT_CONFIG,
    totals: { ...totals, tiles: results.length, seconds: Math.round((Date.now() - started) / 1000) },
    tiles: results,
    terrain,
  };
  fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify(index));
  console.log(JSON.stringify(index.totals));
} else if (!isMainThread) {
  await ready();
  const bfile = (k) => path.join(workerData.outDir, '.borders', `b${k}.bin`);
  const tfile = (k) => path.join(workerData.outDir, '.borders', `t${k}.v8`);
  parentPort.on('message', async ({ kind, k, uri, neighbors }) => {
    try {
      const buf = fs.readFileSync(path.join(workerData.inDir, uri));
      if (kind === 'borders') {
        const { segs, prepared } = await tileBorders(buf);
        fs.writeFileSync(bfile(k), Buffer.from(segs.buffer, segs.byteOffset, segs.byteLength));
        fs.writeFileSync(tfile(k), v8.serialize(prepared));
        parentPort.postMessage({ k });
        return;
      }
      // 파일 버퍼는 4바이트 정렬이 아닐 수 있어 복사해서 본다.
      const neighborSegs = (neighbors ?? []).map((j) => { const b = fs.readFileSync(bfile(j)); const c = new Uint8Array(b.length); c.set(b); return new Float32Array(c.buffer); });
      const prepared = fs.existsSync(tfile(k)) ? v8.deserialize(fs.readFileSync(tfile(k))) : null;
      const { meta, encoded } = await buildTile(buf, k, uri, neighborSegs, prepared);
      parentPort.postMessage({ k, meta, encoded }, encoded.map((e) => e.buffer));
    } catch (e) {
      parentPort.postMessage({ k, error: String(e?.stack ?? e) });
    }
  });
}
