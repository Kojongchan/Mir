// 장비 자료 만들기(D57) — OpenAEC Library(https://open-aec.com/library/, 부품 자료 CC BY 4.0)의 장비를 우리 화면용으로 바꾼다.
//   node scripts/equipment/build.mjs <library 폴더(github.com/OpenAEC-Foundation/website/library)> [나갈 폴더=public/equipment]
// 라이브러리의 계산 코드(LGPL-3.0)는 이 스크립트가 돌 때 그 폴더에서 불러 쓰기만 하고 우리 저장소·앱에는 담지 않는다.
// 나오는 것: machines.json(이름·제원·관절·하중표) + <id>.glb(몸체마다 메시 하나, 그 몸체 좌표·m).
// 형상은 삼각형만 줄인다(오차 TOL m, SMALL m 보다 작은 부품과 타이어 무늬·볼트는 뺌). 관절 값은 라이브러리의 결과와 대조해 1 mm 안에서 맞는지 확인한다.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

const [libArg, outArg] = process.argv.slice(2);
if (!libArg) { console.error('쓰는 법: node scripts/equipment/build.mjs <OpenAEC website/library 폴더> [나갈 폴더]'); process.exit(1); }
const LIB = path.resolve(libArg), OUT = path.resolve(outArg ?? 'public/equipment');
const core = (f) => import(pathToFileURL(path.join(LIB, 'core', f)).href);
const { readFamily, resolve } = await core('engine.js');
const { bodiesOf, bodyMesh } = await core('motion.js');
await Promise.all([MeshoptEncoder.ready, MeshoptSimplifier.ready]);

/** 삼각형 줄이기 허용 오차(m) · 이보다 작은 부품(긴 변, m)과 멀리서 안 보이는 잔손질(타이어 무늬·볼트·톱니)은 뺀다. */
const TOL = 0.012, SMALL = 0.12, FINE = /^wiel-[lr]-(profiel|moer)|bout(-|$)|^draaikrans-tand/;
const mobile = (t) => ({ id: `mobile-${t}`, family: `nl-telescoopkraan-${t}t`, kind: 'mobile', name: `하이드로 크레인 ${t} t` });
const crawler = (t) => ({ id: `crawler-${t}`, family: `nl-rupskraan-${t}t`, kind: 'crawler', name: `크롤러 크레인 ${t} t` });
const pump = (m) => ({ id: `pump-${m}`, family: `nl-betonpomp-${m}m`, kind: 'pump', name: `콘크리트 펌프카 ${m} m` });
const MACHINES = [
  ...[30, 50, 60, 90, 100, 200, 250, 350, 400, 750].map(mobile), ...[100, 300].map(crawler), ...[24, 36, 42, 54].map(pump),
  { id: 'digger-20', family: 'nl-graafmachine', kind: 'digger', name: '굴착기 20 t급' },
  { id: 'trailer', family: 'nl-oplegger-vlak', type: 1, kind: 'prop', name: '평판 트레일러' },
];

const m = (v) => v / 1000;
const r4 = (v) => Math.round(v * 1e4) / 1e4 + 0;
const r6 = (v) => Math.round(v * 1e6) / 1e6 + 0;
/** 몸체 자리(3×3 을 열로 아홉, 옮김 셋) — 옮김만 m 로. */
const placeOf = (p) => [...p.slice(0, 9).map(r6), ...p.slice(9).map((v) => r4(m(v)))];
const same = (a, b, by = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) <= by);
const apply = (p, [x, y, z]) => [p[0] * x + p[3] * y + p[6] * z + p[9], p[1] * x + p[4] * y + p[7] * z + p[10], p[2] * x + p[5] * y + p[8] * z + p[11]];
/** 안쪽 자리 a 를 바깥 자리 b 에 놓은 자리. */
const stack = (a, b) => {
  const t = (x, y, z, w) => [0, 1, 2].map((i) => b[i] * x + b[3 + i] * y + b[6 + i] * z + w * b[9 + i]);
  return [...t(a[0], a[1], a[2], 0), ...t(a[3], a[4], a[5], 0), ...t(a[6], a[7], a[8], 0), ...t(a[9], a[10], a[11], 1)];
};
const worldOf = (bodies, id) => { const b = bodies.find((x) => x.id === id); return !b ? [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] : b.parent === null ? b.place : stack(b.place, worldOf(bodies, b.parent)); };
/** 자리의 역(돌림 + 옮김만). */
const back = (p) => { const t = [p[9], p[10], p[11]], d = (i) => -(p[3 * i] * t[0] + p[3 * i + 1] * t[1] + p[3 * i + 2] * t[2]); return [p[0], p[3], p[6], p[1], p[4], p[7], p[2], p[5], p[8], d(0), d(1), d(2)]; };

const linear = (c) => Math.round(255 * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));

// ── 부품 → 몸체별 메시 ──────────────────────────────────────────────────────────────────────────────────────
/** 부품 하나: 같은 자리 점을 합치고 줄인다. null = 뺄 것. */
/** 하중표 조건을 우리말로(화면·계획서). 모르는 말이 남으면 멈춘다 — 새 장비를 더할 때 여기도 더한다. */
function inKorean(en) {
  const out = en.replace(/(\d),(\d)/g, '$1.$2').split(/,\s*/).map((t) => t
    .replace(/^([\d.]+) t rear and ([\d.]+) t carbody counterweight$/, '카운터웨이트 후방 $1 t + 차체 $2 t')
    .replace(/^([\d.]+) t counterweight$/, '카운터웨이트 $1 t').replace(/^on full outriggers$/, '아웃트리거 최대폭').replace(/^360°$/, '전방위(360°) 작업')
    .replace(/^to (DIN\/ISO|EN 13000)$/, '$1 기준').replace(/^(\d+) %$/, '전도하중의 $1 %'));
  if (!out[0] || out.some((t) => /[a-z]{3}/.test(t))) throw new Error(`하중표 조건을 옮기지 못했습니다: ${en}`);
  return out.join(' · ');
}

function lighter(part) {
  if (FINE.test(part.solid.id)) return null;
  const { points, faces } = bodyMesh(part);
  const seen = new Map(), pos = [], idx = [];
  const at = points.map((p) => { const k = p.map((v) => Math.round(v * 10)).join(); let i = seen.get(k); if (i === undefined) { i = pos.length / 3; seen.set(k, i); pos.push(m(p[0]), m(p[1]), m(p[2])); } return i; });
  for (const [a, b, c] of faces) { const t = [at[a], at[b], at[c]]; if (t[0] !== t[1] && t[1] !== t[2] && t[0] !== t[2]) idx.push(...t); }
  if (!idx.length) return null;
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (let i = 0; i < pos.length; i++) { lo[i % 3] = Math.min(lo[i % 3], pos[i]); hi[i % 3] = Math.max(hi[i % 3], pos[i]); }
  if (Math.max(...hi.map((v, i) => v - lo[i])) < SMALL) return null;
  const P = Float32Array.from(pos);
  // 판·상자처럼 이미 단순한 부품은 그대로(줄이면 얇은 판이 한쪽만 남는다).
  const out = idx.length <= 3 * 48 ? Uint32Array.from(idx) : MeshoptSimplifier.simplify(Uint32Array.from(idx), P, 3, 0, TOL, ['ErrorAbsolute', 'Prune'])[0];
  if (!out.length) return null;
  const colour = part.solid.finish?.colour ?? (part.solid.material === 'glas' ? [0.2, 0.27, 0.3] : [0.42, 0.44, 0.46]);
  return { pos: P, idx: out, colour: colour.map(linear) };
}

/** 모난 곳(35° 넘게 꺾임)은 각지게, 둥근 곳은 매끈하게 — 점마다 법선. */
const CREASE = Math.cos((35 * Math.PI) / 180);
function meshFrom(parts) {
  const out = { pos: [], nor: [], col: [], idx: [] };
  for (const part of parts) {
    const s = lighter(part);
    if (!s) continue;
    const n = s.idx.length / 3, normal = [], area = [], round = new Map();
    for (let t = 0; t < n; t++) {
      const [a, b, c] = [0, 1, 2].map((k) => s.idx[t * 3 + k] * 3), p = s.pos;
      const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]], v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
      const x = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...x) || 1e-12;
      normal.push(x.map((q) => q / l)); area.push(x);
      for (const k of [a, b, c]) { const all = round.get(k); if (all) all.push(t); else round.set(k, [t]); }
    }
    const made = new Map();
    for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) {
      const v = s.idx[t * 3 + k] * 3, sum = [0, 0, 0];
      for (const o of round.get(v)) if (normal[o][0] * normal[t][0] + normal[o][1] * normal[t][1] + normal[o][2] * normal[t][2] > CREASE) area[o].forEach((q, i) => { sum[i] += q; });
      const l = Math.hypot(...sum) || 1, nn = sum.map((q) => Math.round((q / l) * 127)), key = `${v},${nn}`;
      let i = made.get(key);
      if (i === undefined) { i = out.pos.length / 3; made.set(key, i); out.pos.push(s.pos[v], s.pos[v + 1], s.pos[v + 2]); out.nor.push(...nn); out.col.push(...s.colour); }
      out.idx.push(i);
    }
  }
  return out.idx.length ? out : null;
}

// ── GLB(KHR_mesh_quantization + EXT_meshopt_compression, 노드 = 몸체) ───────────────────────────────────────────
function glb(meshes) {
  const views = [], accessors = [], nodes = [], gl = [], chunks = [];
  let fall = 0, packed = 0;
  const pad = (n) => (4 - (n % 4)) % 4, bytes = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const view = (raw, count, stride, mode, target) => {
    const enc = MeshoptEncoder.encodeGltfBuffer(raw, count, stride, mode);
    views.push({ buffer: 1, byteOffset: fall, byteLength: raw.length, ...(mode === 'ATTRIBUTES' ? { byteStride: stride } : {}), target,
      extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset: packed, byteLength: enc.length, byteStride: stride, count, mode } } });
    fall += raw.length + pad(raw.length);
    chunks.push(Buffer.from(enc), Buffer.alloc(pad(enc.length)));
    packed += enc.length + pad(enc.length);
    return views.length - 1;
  };
  let triangles = 0;
  for (const [name, g] of meshes) {
    const idx = Uint32Array.from(g.idx), [remap, unique] = MeshoptEncoder.reorderMesh(idx, true, true);
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (let i = 0; i < g.pos.length; i++) { lo[i % 3] = Math.min(lo[i % 3], g.pos[i]); hi[i % 3] = Math.max(hi[i % 3], g.pos[i]); }
    const mid = lo.map((v, a) => (v + hi[a]) / 2), half = Math.max(...lo.map((v, a) => (hi[a] - v) / 2), 1e-3);
    const pos = new Int16Array(unique * 4), nor = new Int8Array(unique * 4), col = new Uint8Array(unique * 4);
    const min = [32767, 32767, 32767], max = [-32767, -32767, -32767];
    for (let v = 0; v < g.pos.length / 3; v++) {
      const r = remap[v];
      if (r >= unique) continue;
      for (let a = 0; a < 3; a++) { const q = Math.round(((g.pos[v * 3 + a] - mid[a]) / half) * 32767); pos[r * 4 + a] = q; min[a] = Math.min(min[a], q); max[a] = Math.max(max[a], q); nor[r * 4 + a] = g.nor[v * 3 + a]; col[r * 4 + a] = g.col[v * 3 + a]; }
      col[r * 4 + 3] = 255;
    }
    const short = unique < 65536, ix = short ? Uint16Array.from(idx) : idx;
    const add = (o) => accessors.push(o) - 1;
    const a = {
      POSITION: add({ bufferView: view(bytes(pos), unique, 8, 'ATTRIBUTES', 34962), componentType: 5122, normalized: true, count: unique, type: 'VEC3', min, max }),
      NORMAL: add({ bufferView: view(bytes(nor), unique, 4, 'ATTRIBUTES', 34962), componentType: 5120, normalized: true, count: unique, type: 'VEC3' }),
      COLOR_0: add({ bufferView: view(bytes(col), unique, 4, 'ATTRIBUTES', 34962), componentType: 5121, normalized: true, count: unique, type: 'VEC4' }),
    };
    const indices = add({ bufferView: view(bytes(ix), idx.length, short ? 2 : 4, 'TRIANGLES', 34963), componentType: short ? 5123 : 5125, count: idx.length, type: 'SCALAR' });
    gl.push({ primitives: [{ attributes: a, indices, material: 0, mode: 4 }] });
    nodes.push({ name, mesh: gl.length - 1, translation: mid.map(r6), scale: [half, half, half].map(r6) });
    triangles += idx.length / 3;
  }
  const json = Buffer.from(JSON.stringify({
    asset: { version: '2.0', generator: 'MIR equipment', copyright: 'OpenAEC Library (OpenAEC Foundation), CC BY 4.0 — simplified' },
    extensionsUsed: ['KHR_mesh_quantization', 'EXT_meshopt_compression'], extensionsRequired: ['KHR_mesh_quantization', 'EXT_meshopt_compression'],
    scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes: gl,
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 } }],
    accessors, bufferViews: views, buffers: [{ byteLength: packed }, { byteLength: fall, extensions: { EXT_meshopt_compression: { fallback: true } } }],
  }));
  const jsonBuf = Buffer.concat([json, Buffer.alloc(pad(json.length), 0x20)]), bin = Buffer.concat(chunks);
  const head = Buffer.alloc(20), mid = Buffer.alloc(8);
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + jsonBuf.length + bin.length, 8);
  head.writeUInt32LE(jsonBuf.length, 12); head.writeUInt32LE(0x4e4f534a, 16); mid.writeUInt32LE(bin.length, 0); mid.writeUInt32LE(0x004e4942, 4);
  return { buffer: Buffer.concat([head, jsonBuf, mid, bin]), triangles };
}

// ── 와이어·붐 실린더: 두 몸체 사이에 늘어나는 것 ─────────────────────────────────────────────────────────────────
/**
 * 줄(rods)의 양 끝이 무엇을 따라가는지 여러 자세로 확인한다: a = 앞 몸체에 붙음, b = 뒤 몸체에 붙음,
 * A = 두 끝을 잇는 축 위에서 앞 끝부터 일정한 거리, B = 뒤 끝부터 일정한 거리.
 * groups: 붐 길이마다 자세 둘 이상. 길이에 따라 달라지는 자리(크롤러 지브 로프의 이음)는 길이마다 하나씩 남긴다.
 * 축에서 옆(선회체의 y 축)·위(축 × 옆)로 떨어진 거리도 함께.
 */
function strands(link, groups, slew) {
  const frame = (pose, end) => (end.pose ? worldOf(pose.bodies, end.pose) : [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
  const belongs = (id) => link.parts.some((name) => id === name || (id.startsWith(`${name}-`) && /^\d+$/.test(id.slice(name.length + 1))));
  const views = groups.map((poses) => poses.map((pose) => {
    const [fa, fb] = [frame(pose, link.from), frame(pose, link.to)], [a, b] = [apply(fa, link.from.at), apply(fb, link.to.at)];
    const d = b.map((v, i) => v - a[i]), len = Math.hypot(...d), u = d.map((v) => v / len), side = slew ? worldOf(pose.bodies, slew).slice(3, 6) : [0, 1, 0], n = [u[1] * side[2] - u[2] * side[1], u[2] * side[0] - u[0] * side[2], u[0] * side[1] - u[1] * side[0]];
    return { a, b, len, u, n, side, inA: back(fa), inB: back(fb), own: pose.parts.filter((p) => belongs(p.solid.id)), bodies: pose.bodies };
  }));
  const out = [];
  for (const part of views[0][0].own) {
    const lineOf = (v, i) => { const p = v.own.find((q) => q.solid.id === part.solid.id), w = worldOf(v.bodies, p.body); return p.shape.lines[i].map((e) => apply(w, e)); };
    part.shape.lines.forEach((_, i) => {
      const ends = [0, 1].map((e) => {
        const cand = views.map((poses) => poses.map((v) => {
          const p = lineOf(v, i)[e], q = p.map((x, j) => x - v.a[j]), dot = (w) => q[0] * w[0] + q[1] * w[1] + q[2] * w[2], [along, side, off] = [dot(v.u), dot(v.side), dot(v.n)];
          return { a: apply(v.inA, p), b: apply(v.inB, p), A: [along, side, off], B: [v.len - along, side, off] };
        }));
        const off = (list, k) => Math.max(...list.map((c) => Math.hypot(...c[k].map((x, j) => x - list[0][k][j]))));
        const fits = ['a', 'b', 'A', 'B'].map((k) => {
          const at = cand.map((list) => list[0][k].map((v) => r4(m(v))));
          return { k, at, err: Math.max(...cand.map((list) => off(list, k))), still: at.every((p) => same(p, at[0], 0.003)) };
        }).sort((x, y) => x.err - y.err);
        if (fits[0].err > 3) throw new Error(`${part.solid.id}: 끝이 무엇을 따라가는지 모르겠음(${fits[0].err.toFixed(1)} mm)`);
        // 길이가 달라도 그대로인 쪽을 먼저.
        const best = fits.find((f) => f.err <= 3 && f.still) ?? fits[0];
        return { on: best.k, at: best.still ? best.at[0] : best.at };
      });
      out.push({ d: r4(m(part.shape.d)), colour: (part.solid.finish?.colour ?? [0.3, 0.3, 0.31]).map(linear), from: ends[0], to: ends[1] });
    });
  }
  const pt = (e) => ({ body: e.pose ?? null, at: e.at.map((v) => r4(m(v))) });
  return { from: pt(link.from), to: pt(link.to), lines: out };
}

// ── 장비 하나 ───────────────────────────────────────────────────────────────────────────────────────────────────
function build(spec) {
  const fam = readFamily(JSON.parse(readFileSync(path.join(LIB, `api/v1/families/${spec.family}/1.0.0/family.ifcx`), 'utf8')));
  if (fam.identity.license !== 'CC-BY-4.0' || fam.identity.licenseStatus !== 'final') throw new Error(`${spec.family}: 이용 조건 확인 필요(${fam.identity.license})`);
  const type = fam.types[spec.type ?? 0], chart = fam.loadChart, joints = fam.motion?.joints ?? [], has = (n) => fam.parameters.some((p) => p.name === n);
  const base = { ...(has('werk') ? { werk: true } : {}), ...(has('st') ? { st: 100 } : {}), ...(has('pu') ? { pu: 100 } : {}) };
  // 붐이 선회 0°에서 +X 를 보게 맞춘다(라이브러리의 하이드로 크레인은 −X 가 앞).
  let flip = false;
  const made = (v) => {
    const r = resolve(fam, type.path, { ...base, ...v }), b = bodiesOf(r.solids);
    return { parts: b.parts, bodies: flip ? b.bodies.map((x) => (x.parent === null ? { ...x, place: stack(x.place, [-1, 0, 0, 0, -1, 0, 0, 0, 1, 0, 0, 0]) } : x)) : b.bodies, values: r.values };
  };
  const ahead = joints.find((j) => j.kind === 'rotate' && j.axis === 'Z' && j.parameter === 's')?.pose;
  if (ahead) { const rest = made({}), hose = rest.bodies.find((b) => b.id === 'slang'); flip = worldOf(rest.bodies, hose ? hose.id : ahead)[hose ? 9 : 0] < 0; }
  const src = fam.provenance;
  const out = {
    id: spec.id, kind: spec.kind, name: spec.name, model: chart?.crane ?? null,
    source: { name: src.sources?.[0]?.name ?? src.source, url: src.sources?.[0]?.url ?? null, family: spec.family },
  };
  const val = made({}).values, meshes = [];
  const linked = (fam.motion?.links ?? []).flatMap((l) => l.parts), isLink = (id) => linked.some((n) => id === n || (id.startsWith(`${n}-`) && /^\d+$/.test(id.slice(n.length + 1))));

  if (chart) {
    // 크레인: 붐 길이는 하중표의 길이만. 각도 두 곳·길이마다 풀어 무엇이 어떻게 움직이는지 읽는다.
    const lengths = chart.columns.map((c) => c.length), [w0, w1] = [30, 70], hk = 6000;
    const at = lengths.map((L) => made({ lg: Math.round(L * 1000), w: w0, hk })), turned = lengths.map((L) => made({ lg: Math.round(L * 1000), w: w1, hk }));
    const lower = lengths.map((L) => made({ lg: Math.round(L * 1000), w: w1, hk: 9000 }));
    const luff = joints.find((j) => j.parameter === 'w').pose, slew = joints.find((j) => j.parameter === 's').pose, hook = joints.find((j) => j.parameter === 'hk').pose;
    const luffAt = at[0].bodies.find((b) => b.id === luff), pivot = luffAt.place.slice(9).map(m);
    // 어떤 길이에만 있는 몸체(크롤러 붐의 이음)도 모두 담고, 없는 길이의 자리는 null.
    const every = new Map(at.flatMap((x) => x.bodies.map((b) => [b.id, b])));
    out.bodies = [...every.values()].map((b) => {
      const all = at.map((x) => x.bodies.find((y) => y.id === b.id)), place = placeOf(b.place);
      if (b.id === luff) place.splice(0, 9, 1, 0, 0, 0, 1, 0, 0, 0, 1);
      const slide = b.id !== hook && all.some((x) => !x || !same(x.place, b.place)) ? all.map((x) => (x ? x.place.slice(9).map((v) => r4(m(v))) : null)) : null;
      if (slide && all.some((x) => x && !same(x.place.slice(0, 9), b.place.slice(0, 9)))) throw new Error(`${spec.id}: ${b.id} 가 길이에 따라 돌아간다`);
      return { id: b.id, parent: b.parent, place, ...(slide ? { slide } : {}) };
    });
    // 훅: 붐 끝 아래로. R = x0 + L'·cos + h'·sin 꼴을 길이마다 두 각도에서 푼다(두 각도로 두 미지수, 세 번째 각도로 확인).
    const rad = (d) => (d * Math.PI) / 180;
    out.boom = {
      body: luff, slew, hook, pivot: pivot.map(r4), angle: chart.angles, lengths,
      /** 길이마다 [붐 축 방향 거리, 축에 수직(위) 거리] — 피벗에서 훅 줄이 내려오는 점까지. */
      head: lengths.map((L, i) => {
        const p = [at[i], turned[i]].map((x, k) => [m(x.values.R) - pivot[0], m(x.values.Hk + hk) - pivot[2], rad([w0, w1][k])]);
        const est = p.map(([x, z, a]) => [x * Math.cos(a) + z * Math.sin(a), -x * Math.sin(a) + z * Math.cos(a)]);
        if (Math.hypot(est[0][0] - est[1][0], est[0][1] - est[1][1]) > 0.002) throw new Error(`${spec.id} ${L} m: 훅 자리가 붐과 같이 돌지 않는다`);
        return est[0].map(r4);
      }),
      hookMin: m(fam.parameters.find((p) => p.name === 'hk').minimum),
    };
    out.chart = {
      setup: { ko: inKorean(chart.setup.find((t) => t.language === 'en')?.text ?? ''), nl: chart.setup.find((t) => t.language === 'nl')?.text, en: chart.setup.find((t) => t.language === 'en')?.text }, source: chart.source, url: chart.url, consulted: chart.consulted,
      columns: chart.columns.map((c) => ({ length: c.length, radii: c.radii, loads: c.loads })),
    };
    // 메시: 길이에 따라 모양이 바뀌는 부품(크롤러 붐 중간)은 길이마다 따로.
    const shape = (p) => JSON.stringify(p.shape);
    for (const b of out.bodies) {
      const own = at.map((x) => x.parts.filter((p) => p.body === b.id && !isLink(p.solid.id))), there = own.filter((l) => l.length);
      if (!there.length) continue;
      const fixed = there[0].filter((p) => there.every((l) => { const q = l.find((y) => y.solid.id === p.solid.id); return q && shape(q) === shape(p); }));
      const still = meshFrom(fixed), keep = new Set(fixed.map((p) => p.solid.id));
      if (still) meshes.push([b.id, still]);
      const vary = own.map((l) => l.filter((p) => !keep.has(p.solid.id)));
      if (vary.some((l) => l.length)) { b.vary = true; vary.forEach((l, i) => { const g = meshFrom(l); if (g) meshes.push([`${b.id}@${i}`, g]); }); }
    }
    out.links = fam.motion.links.map((l) => strands(l, lengths.map((_, i) => [at[i], turned[i], lower[i]]), slew));
    // 붐 두께(축에서 위·아래·옆, m) — 간섭 확인용. 끝에 달린 도르래 뭉치까지.
    const boomBodies = new Set([luff]); for (let grew = true; grew;) { grew = false; for (const b of out.bodies) if (b.parent && boomBodies.has(b.parent) && !boomBodies.has(b.id)) { boomBodies.add(b.id); grew = true; } }
    const inLuff = back(worldOf(at[0].bodies, luff)); let up = 0, down = 0, side = 0;
    for (const p of at[0].parts) if (boomBodies.has(p.body) && !isLink(p.solid.id)) { const w = stack(worldOf(at[0].bodies, p.body), inLuff); for (const q of bodyMesh(p).points) { const [x, y, z] = apply(w, q); if (x < 0) continue; up = Math.max(up, m(z)); down = Math.max(down, -m(z)); side = Math.max(side, Math.abs(m(y))); } }
    out.boom.size = { up: r4(up), down: r4(down), side: r4(side) };
    out.tail = r4(m(val.Rb));
  } else {
    const at = made({});
    out.bodies = at.bodies.map((b) => ({ id: b.id, parent: b.parent, place: placeOf(b.place) }));
    for (const id of [null, ...at.bodies.map((b) => b.id)]) { const g = meshFrom(at.parts.filter((p) => p.body === id && !isLink(p.solid.id))); if (g) meshes.push([id ?? '', g]); }
    const slew = joints.find((j) => j.kind === 'rotate' && j.axis === 'Z' && ['s', 'g'].includes(j.parameter));
    if (slew?.pose) out.slew = slew.pose;
    if (spec.kind === 'pump') {
      // 펌프카: 마디(arm)마다 값 → 각도(Y 축)가 곧은 관계인지 확인하고 남긴다.
      const turn = (p) => (Math.atan2(p[2], p[0]) * 180) / Math.PI, bodyAt = (v, id) => made(v).bodies.find((b) => b.id === id).place;
      out.arms = joints.filter((j) => /^w\d$/.test(j.parameter)).map((j) => {
        const p = fam.parameters.find((q) => q.name === j.parameter), probe = [0.2, 0.5, 0.8].map((t) => p.minimum + (p.maximum - p.minimum) * t);
        const ang = probe.map((v) => turn(bodyAt({ [j.parameter]: v }, j.pose))), un = [ang[0]]; for (const a of ang.slice(1)) { let x = a; while (x - un.at(-1) > 180) x -= 360; while (x - un.at(-1) < -180) x += 360; un.push(x); }
        const per = (un[2] - un[0]) / (probe[2] - probe[0]);
        if (Math.abs(un[1] - (un[0] + per * (probe[1] - probe[0]))) > 0.01) throw new Error(`${spec.id}: ${j.pose} 의 각도가 곧지 않다`);
        return { body: j.pose, min: p.minimum, max: p.maximum, value: at.values[j.parameter], zero: r4(un[0] - per * probe[0]), per: r4(per) };
      });
      out.reach = { across: r4(m(val.Rh)), up: r4(m(val.Rv)), unfold: r4(m(val.Hu)) };
      // 붐 끝(호스가 달린 점): 마지막 마디 좌표.
      const tip = at.bodies.find((b) => b.id === 'slang') ?? null;
      // 호스는 늘 곧게 늘어진다: 선회 0°에서의 세상 방향(축 아홉)을 남긴다.
      out.tip = tip ? { body: tip.parent, at: tip.place.slice(9).map((v) => r4(m(v))), hose: tip.id, upright: worldOf(at.bodies, tip.id).slice(0, 9).map(r6) } : null;
      out.boomEnd = [r4(m(val.Xh)), r4(m(val.Zh))];
    }
    if (fam.motion?.links?.length) {
      const probe = spec.kind === 'pump' ? [made({}), made({ w1: 40, w2: 140, w3: 100, ...(has('w4') ? { w4: 160 } : {}), ...(has('w5') ? { w5: 120 } : {}) })] : [at, at];
      out.links = fam.motion.links.map((l) => strands(l, [probe], slew?.pose));
    }
  }
  // 받침(아웃트리거) 자리와 크기, 궤도면 네 귀.
  const rest = made(chart ? { lg: Math.round(chart.columns[0].length * 1000), w: 45, hk: 6000 } : {}), pads = rest.parts.filter((p) => /^stempel-\d+-voet$/.test(p.solid.id));
  const box = (list) => { const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; for (const p of list) { const w = worldOf(rest.bodies, p.body); for (const q of bodyMesh(p).points) apply(w, q).forEach((v, i) => { lo[i] = Math.min(lo[i], m(v)); hi[i] = Math.max(hi[i], m(v)); }); } return { lo: lo.map(r4), hi: hi.map(r4) }; };
  if (pads.length) out.feet = pads.map((p) => { const b = box([p]); return { x: r4((b.lo[0] + b.hi[0]) / 2), y: r4((b.lo[1] + b.hi[1]) / 2), d: r4(Math.max(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1])) }; });
  else if (has('ls') && has('bs')) { const [l, b] = [m(val.ls) / 2, m(val.bs - (val.bp ?? 0)) / 2]; out.feet = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([x, y]) => ({ x: r4(x * l), y: r4(y * b), d: r4(m(val.bp ?? 600)) })); }
  // 붐·훅을 뺀 차체의 크기(놓을 자리, 높이).
  const boomish = new Set([out.boom?.body, out.boom?.hook, out.arms?.[0]?.body].filter(Boolean)); for (let grew = true; grew;) { grew = false; for (const b of rest.bodies) if (b.parent && boomish.has(b.parent) && !boomish.has(b.id)) { boomish.add(b.id); grew = true; } }
  out.body = box(rest.parts.filter((p) => !boomish.has(p.body) && !isLink(p.solid.id)));
  if (spec.kind === 'digger') { const all = box(rest.parts); out.reach = { across: r4(Math.max(Math.abs(all.lo[0]), all.hi[0])) }; }
  const file = glb(meshes);
  writeFileSync(path.join(OUT, `${spec.id}.glb`), file.buffer);
  out.triangles = file.triangles; out.bytes = file.buffer.length;
  console.log(`${spec.id.padEnd(12)} ${String(file.triangles).padStart(6)} 삼각형 ${(file.buffer.length / 1024).toFixed(0).padStart(5)} KB  몸체 ${out.bodies.length}  ${chart ? `붐 ${out.boom.lengths[0]}~${out.boom.lengths.at(-1)} m · 최대 ${Math.max(...out.chart.columns.map((c) => Math.max(...c.loads)))} t` : ''}`);
  return out;
}

mkdirSync(OUT, { recursive: true });
const machines = MACHINES.map(build);
writeFileSync(path.join(OUT, 'machines.json'), `${JSON.stringify({ version: 1, credit: 'OpenAEC Library (OpenAEC Foundation) — CC BY 4.0. 형상은 삼각형을 줄여 바꿨습니다.', home: 'https://open-aec.com/library/', machines })}\n`);
console.log('합계', (machines.reduce((s, x) => s + x.bytes, 0) / 1e6).toFixed(2), 'MB');
