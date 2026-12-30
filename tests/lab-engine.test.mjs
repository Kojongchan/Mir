// 신엔진 시험(D41): 전체를 띄워 두고 보이는 것만 그리는 데 쓰는 계산 — 화면용 형식(형상 그대로) · 무엇을 받을지 · 브라우저 저장소 · 성능 재기.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function compile(file, modules = {}) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function('exports', 'require', code)(exports, name => { if (name in modules) return modules[name]; throw new Error(`unexpected import ${name}`); });
  return exports;
}
const F = compile('src/lab/format.ts', { meshoptimizer: { MeshoptDecoder: {} } });
const R = compile('src/lab/residency.ts', { './format': F });
const W = compile('src/lab/shaders.ts');
const V = compile('src/lab/visibility.ts', { './shaders': W });
const B = compile('src/lib/viewBench.ts');

let seed = 20261230;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const near = (a, b, e = 1e-4) => assert.ok(Math.abs(a - b) <= e, `${a} ≈ ${b}`);

/** 만든 쪽: 덩어리 셋(꼭짓점 40개씩), 타일 둘, 색 여섯. 파일 형식(18단어 · 꼭짓점 20 B)으로. */
function rawPage() {
  const tiles = [{ t: [100, 20, -300], s: [50, 10, 80] }, { t: [180, 22, -310], s: [30, 12, 60] }], nv = 120, nc = 3, nt = 90;
  const pos = new Uint16Array(nv * 4), col = new Uint32Array(nv), ids = new Uint32Array(nv), skin = new Uint32Array(nv);
  const s16 = new Int16Array(pos.buffer);
  for (let v = 0; v < nv; v++) {
    for (let a = 0; a < 3; a++) s16[v * 4 + a] = Math.round((rnd() * 2 - 1) * 32767);
    pos[v * 4 + 3] = v % 7 === 0 ? 1 : 0;
    col[v] = [0xff0000ff, 0xff00ff00, 0x80ff0000][Math.floor(rnd() * 3)] >>> 0; ids[v] = 1000 + Math.floor(rnd() * 4); skin[v] = v < 60 ? 0 : 77;
  }
  const rec = new Uint32Array(nc * F.FILE_WORDS), f = new Float32Array(rec.buffer);
  const at = v => { const t = tiles[pos[v * 4 + 3]], q = i => Math.max(s16[v * 4 + i] / 32767, -1); return [t.t[0] + t.s[0] * q(0), -(t.t[2] + t.s[2] * q(2)), t.t[1] + t.s[1] * q(1)]; };
  for (let k = 0; k < nc; k++) {
    const o = k * F.FILE_WORDS, pts = Array.from({ length: 40 }, (_, i) => at(k * 40 + i));
    const c = [0, 1, 2].map(a => (Math.min(...pts.map(p => p[a])) + Math.max(...pts.map(p => p[a]))) / 2);
    f.set(c, o); f[o + 3] = Math.max(...pts.map(p => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2])));
    f.set([c[0] + 1, c[1], c[2], 60 + k, 0.01 * (k + 1)], o + 4); f.set([c[0], c[1] + 2, c[2], 90 + k, k === 2 ? Infinity : 0.05 * (k + 1)], o + 9);
    rec[o + 14] = [3, 0x80000000 | 900, F.NO_PAGE][k]; rec[o + 15] = (k * 40) | (40 << 24); rec[o + 16] = (k * 30) | (30 << 24); rec[o + 17] = k === 1 ? 0x80000000 : 0;
  }
  return { tiles, at, raw: { rec, pos, col, ids, skin, tri: Uint32Array.from({ length: nt }, (_, i) => i * 7) }, nv, nc };
}

test('화면용 형식: 좌표 16비트 · 색 · 부재 번호가 하나도 달라지지 않고, 쪽 번호는 전역으로', () => {
  const { tiles, raw, nv, nc } = rawPage();
  const p = F.packPage(raw, { tiles: F.tileTable(tiles), base: 500, tile: -1 });
  assert.equal(p.clusterCount, nc); assert.equal(p.vertexCount, nv); assert.ok(p.attrCount <= 48 && p.attrs.length === p.attrCount * F.ATTR_WORDS);
  for (let v = 0; v < nv; v++) {
    const a = p.vertices[v * 2], b = p.vertices[v * 2 + 1], row = (b >>> 16) * 4;
    assert.deepEqual([a & 0xffff, a >>> 16, b & 0xffff], [raw.pos[v * 4], raw.pos[v * 4 + 1], raw.pos[v * 4 + 2]]);
    assert.deepEqual([...p.attrs.subarray(row, row + 4)], [raw.pos[v * 4 + 3], raw.col[v], raw.ids[v], raw.skin[v]]);
  }
  assert.deepEqual([...p.triangles], [...raw.tri]);
  const at = (k, i) => p.clusters[k * F.CLUSTER_WORDS + i], f = new Float32Array(p.clusters.buffer);
  assert.deepEqual([at(0, 14), at(1, 14), at(2, 14)], [503, 900, F.NO_PAGE]); // 블록 안 번호 → 전역, 이미 전역인 것은 그대로
  assert.deepEqual([at(1, 15), at(1, 16), (at(1, 17) >>> 11) & 0xff, (at(1, 17) >>> 19) & 0xff, (at(1, 17) >>> 27) & 1], [40, 30, 40, 30, 1]);
  assert.equal((at(0, 17) >>> 27) & 1, 0);
  assert.ok(Number.isFinite(f[2 * F.CLUSTER_WORDS + 13]) && f[2 * F.CLUSTER_WORDS + 13] > 1e29); // 가장 굵은 단계의 부모 오차 +∞ → 큰 수
  assert.deepEqual([...p.finePage], [503, 900]); // 더 곱게 할 묶음은 묶음마다 따로
  near(p.fine[3], 60); near(p.fine[4], 0.01);
});

test('쪽을 통째로 건너뛰는 구와 가림 시험 상자는 늘 실제보다 크거나 같다(보이는 것을 빼지 않게)', () => {
  const { tiles, raw, at } = rawPage(), p = F.packPage(raw, { tiles: F.tileTable(tiles), base: 0, tile: -1 }), f = new Float32Array(p.clusters.buffer);
  const holds = (b, x, y, z, r, e) => { assert.ok(Math.hypot(x - b[0], y - b[1], z - b[2]) + r <= b[3] + 1e-3); assert.ok(b[4] >= e); };
  for (let k = 0; k < 3; k++) {
    const o = k * F.CLUSTER_WORDS;
    if (p.clusters[o + 14] !== F.NO_PAGE) holds(p.fineBound, f[o + 4], f[o + 5], f[o + 6], f[o + 7], f[o + 8]);
    holds(p.parentBound, f[o + 9], f[o + 10], f[o + 11], f[o + 12], f[o + 13]);
    // LATE 셰이더와 같은 식으로 상자를 풀어 본다
    const r = f[o + 3] * 1.00001 + 0.005, s = (2 * r) / 255, q0 = p.clusters[o + 19], q1 = p.clusters[o + 20];
    const lo = [q0 & 255, (q0 >>> 8) & 255, (q0 >>> 16) & 255], hi = [q0 >>> 24, q1 & 255, (q1 >>> 8) & 255];
    for (let v = k * 40; v < k * 40 + 40; v++) at(v).forEach((x, a) => {
      assert.ok(f[o + a] - r + lo[a] * s <= x && x <= f[o + a] - r + hi[a] * s, `덩어리 ${k} 축 ${a}`);
    });
  }
  // 아무 상자나 넣어도(구에 꽉 차거나 점이거나) 작아지지 않는다
  for (let i = 0; i < 500; i++) {
    const c = [rnd() * 9000 - 4500, rnd() * 9000, rnd() * 80], r = 0.02 + rnd() * rnd() * 200, lo = c.map(x => x - r * rnd() * 0.577), hi = c.map(x => x + r * rnd() * 0.577);
    const [a, b] = F.boxBits(c, r, lo, hi), Rr = r * 1.00001 + 0.005, k = (2 * Rr) / 255;
    [a & 255, (a >>> 8) & 255, (a >>> 16) & 255].forEach((q, n) => assert.ok(c[n] - Rr + q * k <= lo[n]));
    [a >>> 24, b & 255, (b >>> 8) & 255].forEach((q, n) => assert.ok(c[n] - Rr + q * k >= hi[n]));
  }
});

test('셰이더가 읽는 덩어리 기록 길이 = 담는 길이', () => {
  const words = Object.values(W).filter(v => typeof v === 'string').flatMap(v => [...v.matchAll(/const W = (\d+)u/g)].map(m => +m[1]));
  assert.ok(words.length >= 3);
  assert.deepEqual([...new Set(words)], [F.CLUSTER_WORDS]);
});

/** 쪽 여섯(번호 순 = 굵은 단계부터): 0 이 뿌리, 뒤로 갈수록 곱다. */
const page = (err, deps, file, off, len = 100, size = 1000) => ({ c: 10, v: size, t: size, deps, box: [0, 0, 0, 1, 1, 1], err: [0, err], file, off, len });
const pages = [page(9, [], 'a', 0), page(2, [0], 'a', 100), page(0.5, [1], 'a', 200), page(0.1, [2], 'b', 0), page(0.05, [2], 'b', 100), page(0.03, [4], 'b', 200)], deps = pages.map(p => p.deps);

test('늘 띄워 둘 쪽: 정밀도까지의 쪽과 기대는 쪽 전부, 메모리에 들어가는 가장 고운 것', () => {
  assert.deepEqual(R.wholeSet(pages, deps, [0], 0.04), [0, 1, 2, 3, 4]);
  assert.deepEqual(R.wholeSet(pages, deps, [0], 0.4), [0, 1, 2]);
  assert.deepEqual(R.wholeSet([...pages, page(3, [5], 'c', 0)], [...deps, [5]], [0], 1), [0, 1, 2, 4, 5, 6]); // 기대는 쪽이 고와도 함께
  const each = R.pageBytes(pages[0]);
  assert.equal(R.planWhole(pages, deps, [0], each * 5).error, 0.04);
  const tight = R.planWhole(pages, deps, [0], each * 3.5);
  assert.equal(tight.error, 0.16); assert.deepEqual(tight.pages, [0, 1, 2]); assert.equal(tight.gpuBytes, each * 3); assert.equal(tight.downloadBytes, 300);
  assert.equal(R.planWhole(pages, deps, [0], 1).error, 2.56); // 아주 작은 기기: 가장 굵은 것이라도 띄운다
});

test('한 번에 받을 묶음: 같은 파일에서 잇달아 있는 것만, 크기 한도까지, 이미 있는 것은 건너뜀', () => {
  const list = [0, 1, 2, 3, 4, 5], have = new Set([0]);
  const miss = q => !have.has(q);
  let r = R.nextRun(pages, list, miss, 0, 1000);
  assert.deepEqual(r, { run: [1, 2], next: 3 }); // 파일이 바뀌면 끊는다
  r.run.forEach(q => have.add(q));
  r = R.nextRun(pages, list, miss, r.next, 250);
  assert.deepEqual(r, { run: [3, 4], next: 5 }); // 크기 한도
  have.add(5);
  assert.deepEqual(R.nextRun(pages, list, miss, 5, 250), { run: [], next: 6 });
  assert.deepEqual(R.nextRun(pages, [3, 5], miss, 0, 1000).run, [3]); // 사이가 비면 끊는다
});

test('메모리 자리: 가까운 곳이 전체 띄우기 몫을 넘보지 않고, 넣고 빼도 새거나 겹치지 않는다', () => {
  const m = new R.Rooms([1000, 2000], [600, 1200]);
  assert.equal(m.near, 0);
  const near = [];
  for (let i = 0; i < 9; i++) { const at = m.take([100, 100], false); if (at) near.push(at); }
  assert.equal(near.length, 4); // 1000 − 600 = 400 까지만, 전체가 아직 하나도 안 떴어도
  assert.equal(m.near, 1);
  const kept = [];
  for (let i = 0; i < 6; i++) kept.push(m.take([100, 200], true)); // 늘 띄울 쪽은 모두 들어간다
  assert.ok(kept.every(Boolean)); assert.equal(m.near, 1);
  assert.equal(m.take([100, 100], true), null); // 정말 꽉 차면 아무것도 잡지 않는다
  m.give(near[0], [100, 100], false);
  assert.equal(m.near, 0.75);
  assert.deepEqual(m.take([100, 900], false), null); // 한 칸이라도 모자라면 다른 칸도 그대로
  assert.deepEqual(m.take([100, 100], false), near[0]);
  // 아무렇게나 넣고 빼도 겹치지 않는다
  const r = new R.Rooms([5000], [3000]), live = new Map(), own = new Int32Array(5000).fill(-1);
  let id = 0;
  for (let i = 0; i < 4000; i++) {
    if (live.size && rnd() < 0.48) {
      const k = [...live.keys()][Math.floor(rnd() * live.size)], x = live.get(k);
      for (let c = x.at[0]; c < x.at[0] + x.n; c++) { assert.equal(own[c], k); own[c] = -1; }
      r.give(x.at, [x.n], x.always); live.delete(k);
    } else {
      const n = 1 + Math.floor(rnd() * 200), always = rnd() < 0.4 && [...live.values()].reduce((a, x) => a + (x.always ? x.n : 0), 0) + n <= 3000, at = r.take([n], always);
      if (!at) continue;
      for (let c = at[0]; c < at[0] + n; c++) { assert.equal(own[c], -1); own[c] = id; }
      live.set(id++, { at, n, always });
    }
    const nearUsed = [...live.values()].reduce((a, x) => a + (x.always ? 0 : x.n), 0);
    assert.ok(nearUsed <= 2000); assert.ok(Math.abs(r.near - nearUsed / 2000) < 1e-9);
  }
  for (const x of live.values()) r.give(x.at, [x.n], x.always);
  assert.deepEqual(r.take([5000], true), [0]); // 다 놓으면 한 덩어리로 합쳐져 있다
});

test('그린 양: 먼저 그린 것 + 새로 드러난 것 + 투명', () => {
  const c = V.readCounters(Uint32Array.from([12, 300, 40, 3000, 5, 600, 2, 90, 0, 0]));
  assert.equal(c.clusters, 47); assert.equal(c.triangles, 1230); assert.equal(c.glassTriangles, 30); assert.equal(c.opaqueIndices, 3600); assert.equal(c.over, false);
  assert.equal(V.COUNTER_WORDS, 10);
});

test('브라우저 저장소: 한 번 받은 구간은 다시 받지 않고, 다시 만든 데이터의 예전 파일만 지운다', async () => {
  const boxes = new Map(), kept = new Map(), asked = [];
  const cache = {
    match: async k => (boxes.has(k) ? new Response(boxes.get(k)) : undefined), put: async (k, r) => { boxes.set(k, new Uint8Array(await r.arrayBuffer())); },
    keys: async () => [...boxes.keys()].map(url => ({ url })), delete: async r => boxes.delete(r.url ?? r),
  };
  const before = { caches: globalThis.caches, fetch: globalThis.fetch, localStorage: globalThis.localStorage };
  const file = Uint8Array.from({ length: 50 }, (_, i) => i);
  globalThis.caches = { open: async () => cache, delete: async () => true };
  globalThis.localStorage = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)); } };
  globalThis.fetch = async (url, init) => { asked.push([url, init.headers?.Range ?? '', init.priority]); return new Response(file.slice()); }; // 구간을 무시하는 서버
  try {
    const P = compile('src/lab/pageCache.ts');
    assert.deepEqual([...await P.bytesOf('https://x/a?sig=1', 'lab/h/aa', 10, 14)], [10, 11, 12, 13, 14]);
    await new Promise(r => setTimeout(r, 5));
    assert.deepEqual([...await P.bytesOf('https://x/a?sig=2', 'lab/h/aa', 10, 14, true)], [10, 11, 12, 13, 14]); // 서명 주소가 달라도 저장된 것
    assert.deepEqual(asked, [['https://x/a?sig=1', 'bytes=10-14', 'high']]);
    await P.bytesOf('https://x/b', 'lab/h/bb');
    await new Promise(r => setTimeout(r, 5));
    assert.equal(await P.dropOld('p1', ['lab/h/aa', 'lab/h/bb']), 0);
    assert.equal(await P.dropOld('p1', ['lab/h/bb', 'lab/h/cc']), 1); // aa 는 이제 안 쓴다
    assert.deepEqual([...boxes.keys()], ['https://lab.invalid/lab/h/bb']);
    assert.equal(await P.dropOld('p2', ['lab/h/dd']), 0); // 다른 현장 것은 건드리지 않는다
    assert.equal(boxes.size, 1);
  } finally { Object.assign(globalThis, before); }
});

test('성능 재기의 길: 전체에서 시작해 전체로 끝나고, 노선 따라 세 곳을 가까이', () => {
  const boxes = [];
  for (let i = 0; i < 400; i++) { const x = i * 20, y = x * 0.5, z = i % 40 === 0 ? 30 : 5; boxes.push(x, y, -10, x + 4, y + 4, z); }
  boxes.push(NaN, NaN, NaN, NaN, NaN, NaN); // 형상 없는 부재
  const route = B.benchRoute(boxes);
  assert.equal(route.length, 11);
  assert.deepEqual(route[0], route[10]);
  const d = v => Math.hypot(...v.position.map((p, a) => p - v.target[a]));
  assert.ok(d(route[0]) > 5000); near(d(route[1]), 700, 1e-6); near(d(route[2]), 110, 1e-6);
  assert.ok(route.every(v => v.position[1] > v.target[1])); // 늘 위에서(장면 좌표 Y 위)
  near(route[1].target[1], 30, 1e-6); // 그 근처에서 가장 높은 부재를 겨눈다
  assert.deepEqual(B.benchRoute([]), []);
  assert.deepEqual(B.poseAt(route, 0), route[0]); assert.deepEqual(B.poseAt(route, 1), route[10]);
  const mid = B.poseAt(route, 0.05); // 첫 구간의 가운데
  route[0].position.forEach((p, a) => near(mid.position[a], (p + route[1].position[a]) / 2, 1e-6));
});

test('성능 재기의 숫자: 평균 · 느린 5% · 가장 긴 멈춤, 멈추면 결과 없음, 끝나면 보던 시점으로', async () => {
  const s = B.summarizeFrames([...Array(95).fill(10), ...Array(5).fill(50)]);
  assert.deepEqual(s, { frames: 100, seconds: 1.2, fps: 83.3, low: 20, worstMs: 50 });
  assert.equal(B.summarizeFrames([]).fps, 0);
  const raf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = f => setTimeout(f, 5);
  try {
    const start = { position: [1, 2, 3], target: [4, 5, 6] }, far = { position: [9, 9, 9], target: [0, 0, 0] };
    let view = start, listeners = new Set(), steps = [];
    const host = { getView: () => view, setView: v => { view = v; for (const l of listeners) l(); }, onViewChange: l => { listeners.add(l); return () => listeners.delete(l); } };
    const o = { ready: () => true, onStep: (step, left) => steps.push(`${step}${left}`), signal: new AbortController().signal, seconds: 0.3 };
    const r = await B.runBench(host, [far, start, far], o);
    assert.ok(r.frames > 5 && r.fps > 10 && r.seconds < 1);
    assert.deepEqual(view, start); assert.equal(listeners.size, 0);
    assert.deepEqual(steps.slice(0, 4), ['prepare3', 'prepare2', 'prepare1', 'run1']);
    const c = new AbortController(); setTimeout(() => c.abort(), 20);
    assert.equal(await B.runBench(host, [far, start], { ...o, signal: c.signal }), null);
    assert.deepEqual(view, start);
  } finally { globalThis.requestAnimationFrame = raf; }
});
