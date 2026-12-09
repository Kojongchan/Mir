// Read-only measurement of a model's SVF for the 3D Tiles build (docs/3D엔진_진단.md; user 12-09: "반복 형상 한 벌 저장·
// 평면 정리는 측정 후 진행", "전차선 1개 비교 이미지 먼저"). Nothing is written to R2 or the database: results go to the log.
//   shared      fragments per geometry (instancing): triangles drawn vs stored once
//   duplicates  fragments with the same geometry and placement, or the same triangle count and box (to 1 mm) under
//               different objects (a model attached twice: 연제교 상선 전철주.rvt and .nwc). Coincident copies also stop the
//               simplifier: meshopt keeps every vertex whose position another island shares (scripts/tiles3d.mjs)
//   reduction   tolerance-bounded simplification (0.1 / 0.5 / 1 mm, borders kept) of the heaviest fragments and a sample
//   objects     DIAG_OPTIONS objects=<dbId+dbId…>: the exact triangles of those objects, gzip+base64 in "GEOM" lines
// Env: MODEL_CACHE_PREFIX (the model's R2 folder) or URN; APS_CLIENT_ID / APS_CLIENT_SECRET; R2_* (read only).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { openSvfSource } from './svf-precise.mjs';
import { cacheKey } from './cache-key.mjs';

const env = process.env;
const opts = Object.fromEntries((env.DIAG_OPTIONS || '').split(',').map(s => s.trim()).filter(Boolean)
  .map(s => { const [k, ...v] = s.split('='); return [k.trim(), v.join('=').trim() || '1']; }));
const prefix = env.MODEL_CACHE_PREFIX || (env.URN ? cacheKey(env.URN) : '');
if (!/^[A-Za-z0-9]{1,40}$/.test(prefix)) throw new Error('Invalid cache identifier');
const { S3Client, GetObjectCommand } = await import('@aws-sdk/client-s3');
const s3 = new S3Client({ region: 'auto', endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY } });
const getJson = async Key => {
  try {
    const r = await s3.send(new GetObjectCommand({ Bucket: env.R2_BUCKET, Key }));
    const b = Buffer.from(await r.Body.transformToByteArray());
    return JSON.parse((b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b).toString());
  } catch (e) { if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return null; throw e; }
};
const urn = env.URN || (await getJson(`${prefix}/claim.json`))?.urn || '';
if (!/^[A-Za-z0-9_-]+=*$/.test(urn)) throw new Error('Model URN unknown');
let token = null;
const getToken = async () => {
  if (token && token.until > Date.now()) return token.value;
  const basic = Buffer.from(`${env.APS_CLIENT_ID}:${env.APS_CLIENT_SECRET}`).toString('base64');
  const r = await fetch('https://developer.api.autodesk.com/authentication/v2/token', { method: 'POST',
    headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'data:read viewables:read' }) });
  const d = await r.json();
  if (!r.ok || !d.access_token) throw new Error('APS token failed');
  token = { value: d.access_token, until: Date.now() + (Math.min(d.expires_in ?? 3600, 3600) - 300) * 1000 };
  return token.value;
};
const dir = path.join(env.RUNNER_TEMP || os.tmpdir(), `svf-audit-${prefix}`);
const source = await openSvfSource({ urn, getToken, region: env.APS_REGION || 'US', dir, log: console.log });
const svfUtils = (await import('svf-utils')).default;
const svfFile = fs.readdirSync(dir).map(f => path.join(dir, f)).find(f => f.endsWith('.svf'));
const reader = await svfUtils.SVFReader.FromFileSystem(svfFile);
const list = await reader.readFragments(), geoms = await reader.readGeometries();

// Object names and the file each object came from (meta index), for the log.
const pointer = await getJson(`${prefix}/meta/current.json`);
const tree = pointer ? await getJson(`${prefix}/meta/${pointer.gen}/tree.json`) : null;
const nameOf = id => tree?.name?.[id] ?? '';
const fileOf = id => {
  for (let k = id, n = 0; k > 0 && n < 64; k = tree?.parent?.[k] ?? 0, n++) if (/\.(rvt|nwc|nwd|dwg|ifc|dgn)$/i.test(nameOf(k))) return nameOf(k);
  return '';
};
const label = id => `${id} ${nameOf(id)}${fileOf(id) ? ` (${fileOf(id)})` : ''}`;
const out = { fragments: list.length, geometries: geoms.length };

// ── shared geometry ────────────────────────────────────────────────────────────────────────────────
const shown = f => !!list[f]?.visible;
const prims = g => geoms[g]?.primCount ?? 0;
const byGeom = new Map(), fragTypes = {};
for (let f = 0; f < list.length; f++) {
  if (!shown(f)) continue;
  const g = list[f].geometryID;
  const l = byGeom.get(g);
  if (l) l.push(f); else byGeom.set(g, [f]);
}
let drawn = 0, stored = 0, sharedFragments = 0;
for (const [g, fl] of byGeom) {
  const t = geoms[g]?.fragType ?? -1;
  fragTypes[t] = (fragTypes[t] ?? 0) + fl.length;
  drawn += prims(g) * fl.length; stored += prims(g);
  if (fl.length > 1) sharedFragments += fl.length;
}
const topShared = [...byGeom].filter(([, fl]) => fl.length > 1).sort((a, b) => prims(b[0]) * (b[1].length - 1) - prims(a[0]) * (a[1].length - 1)).slice(0, 15)
  .map(([g, fl]) => ({ triangles: prims(g), copies: fl.length, saved: prims(g) * (fl.length - 1), sample: label(list[fl[0]].dbID) }));
out.shared = { visibleFragments: [...byGeom.values()].reduce((n, l) => n + l.length, 0), fragTypes, primitivesDrawn: drawn, primitivesStoredOnce: stored,
  saved: drawn - stored, savedShare: +(1 - stored / Math.max(1, drawn)).toFixed(3), fragmentsSharing: sharedFragments, top: topShared };
console.log('SHARED', JSON.stringify(out.shared));

// ── duplicates ─────────────────────────────────────────────────────────────────────────────────────
const r6 = x => Math.round((x ?? 0) * 1e6) / 1e6, mm = x => Math.round((x ?? 0) * 1000);
const placeKey = tf => JSON.stringify([tf?.t, tf?.q, tf?.s, tf?.matrix].map(o => (o && typeof o === 'object' ? Object.values(o).map(r6) : o ?? null)));
const sameGeometry = new Map(), sameBox = new Map();
for (let f = 0; f < list.length; f++) {
  if (!shown(f)) continue;
  const fr = list[f], k1 = `${fr.geometryID}|${placeKey(fr.transform)}`, b = fr.bbox ?? [];
  const k2 = `${prims(fr.geometryID)}|${[0, 1, 2, 3, 4, 5].map(i => mm(b[i])).join(',')}`;
  for (const [m, k] of [[sameGeometry, k1], [sameBox, k2]]) { const l = m.get(k); if (l) l.push(f); else m.set(k, [f]); }
}
const dupStats = m => {
  let groups = 0, extra = 0, extraTriangles = 0;
  const pairs = new Map(); // object pair → triangles
  for (const fl of m.values()) {
    const objects = new Set(fl.map(f => list[f].dbID));
    if (fl.length < 2 || objects.size < 2) continue;
    groups++; extra += fl.length - 1; extraTriangles += prims(list[fl[0]].geometryID) * (fl.length - 1);
    const ids = [...objects].sort((a, b) => a - b), key = ids.slice(0, 2).join('+');
    pairs.set(key, (pairs.get(key) ?? 0) + prims(list[fl[0]].geometryID));
  }
  const files = new Map();
  for (const [key, t] of pairs) { const [a, b] = key.split('+').map(Number); const k = `${fileOf(a)} ↔ ${fileOf(b)}`; files.set(k, (files.get(k) ?? 0) + t); }
  return { groups, extraFragments: extra, extraTriangles,
    byFiles: [...files].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, t]) => ({ files: k, triangles: t })),
    top: [...pairs].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, t]) => ({ objects: k.split('+').map(Number).map(label), triangles: t })) };
};
out.duplicates = { sameGeometryAndPlace: dupStats(sameGeometry), sameTrianglesAndBox: dupStats(sameBox) };
console.log('DUPLICATES', JSON.stringify(out.duplicates));

// ── tolerance-bounded reduction ───────────────────────────────────────────────────────────────────
const { MeshoptSimplifier } = await import('meshoptimizer');
await MeshoptSimplifier.ready;
const TOLS = [0.0001, 0.0005, 0.001];
/** One vertex per position (0.01 mm), local float32 positions and the welded index. */
const weld = piece => {
  const n = piece.pos.length / 3, mn = [0, 1, 2].map(k => { let m = Infinity; for (let i = k; i < piece.pos.length; i += 3) m = Math.min(m, piece.pos[i]); return m; });
  const map = new Map(), at = new Uint32Array(n), local = [];
  for (let i = 0; i < n; i++) {
    const key = [0, 1, 2].map(k => Math.round((piece.pos[i * 3 + k] - mn[k]) * 1e5)).join(',');
    let j = map.get(key);
    if (j === undefined) { j = local.length / 3; map.set(key, j); local.push(piece.pos[i * 3] - mn[0], piece.pos[i * 3 + 1] - mn[1], piece.pos[i * 3 + 2] - mn[2]); }
    at[i] = j;
  }
  return { min: mn, local: Float32Array.from(local), idx: Uint32Array.from(piece.idx, i => at[i]) };
};
// The simplifier's own error (quadrics: distance to the planes of the original faces, extended) misses thin parts: a 20 mm
// contact wire lost whole metres at "error 0" (12-09). Each result is measured: the largest distance from the vertices and
// triangle centres of either surface to the other; a result off by more than 1.5× the tolerance counts as not reduced.
const closestOnTri = (p, a, b, c) => {
  const ab = [b[0]-a[0], b[1]-a[1], b[2]-a[2]], ac = [c[0]-a[0], c[1]-a[1], c[2]-a[2]], ap = [p[0]-a[0], p[1]-a[1], p[2]-a[2]];
  const dot = (u, v) => u[0]*v[0]+u[1]*v[1]+u[2]*v[2];
  const d1 = dot(ab, ap), d2 = dot(ac, ap); if (d1 <= 0 && d2 <= 0) return a;
  const bp = [p[0]-b[0], p[1]-b[1], p[2]-b[2]], d3 = dot(ab, bp), d4 = dot(ac, bp); if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1*d4 - d3*d2; if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1/(d1-d3); return [a[0]+v*ab[0], a[1]+v*ab[1], a[2]+v*ab[2]]; }
  const cp = [p[0]-c[0], p[1]-c[1], p[2]-c[2]], d5 = dot(ab, cp), d6 = dot(ac, cp); if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5*d2 - d1*d6; if (vb <= 0 && d2 >= 0 && d6 <= 0) { const x = d2/(d2-d6); return [a[0]+x*ac[0], a[1]+x*ac[1], a[2]+x*ac[2]]; }
  const va = d3*d6 - d5*d4; if (va <= 0 && (d4-d3) >= 0 && (d5-d6) >= 0) { const x = (d4-d3)/((d4-d3)+(d5-d6)); return [b[0]+x*(c[0]-b[0]), b[1]+x*(c[1]-b[1]), b[2]+x*(c[2]-b[2])]; }
  const den = 1/(va+vb+vc), v = vb*den, x = vc*den; return [a[0]+ab[0]*v+ac[0]*x, a[1]+ab[1]*v+ac[1]*x, a[2]+ab[2]*v+ac[2]*x];
};
const surface = (P, I, cell) => {
  const grid = new Map();
  for (let t = 0; t < I.length; t += 3) {
    const lo = [0, 1, 2].map(k => Math.floor(Math.min(P[I[t]*3+k], P[I[t+1]*3+k], P[I[t+2]*3+k]) / cell));
    const hi = [0, 1, 2].map(k => Math.floor(Math.max(P[I[t]*3+k], P[I[t+1]*3+k], P[I[t+2]*3+k]) / cell));
    if ((hi[0]-lo[0]+1) * (hi[1]-lo[1]+1) * (hi[2]-lo[2]+1) > 4096) { const l = grid.get('big'); if (l) l.push(t); else grid.set('big', [t]); continue; }
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) { const k = `${x},${y},${z}`; const l = grid.get(k); if (l) l.push(t); else grid.set(k, [t]); }
  }
  return { P, I, cell, grid };
};
/** Whether p is within `limit` of the surface (stops at the first triangle that close). */
const near = (S, p, limit) => {
  const c = [0, 1, 2].map(k => Math.floor(p[k] / S.cell)), reach = Math.ceil(limit / S.cell);
  const test = t => { const v = i => [S.P[S.I[t+i]*3], S.P[S.I[t+i]*3+1], S.P[S.I[t+i]*3+2]]; const q = closestOnTri(p, v(0), v(1), v(2)); return Math.hypot(p[0]-q[0], p[1]-q[1], p[2]-q[2]) <= limit; };
  for (let x = c[0]-reach; x <= c[0]+reach; x++) for (let y = c[1]-reach; y <= c[1]+reach; y++) for (let z = c[2]-reach; z <= c[2]+reach; z++)
    for (const t of S.grid.get(`${x},${y},${z}`) ?? []) if (test(t)) return true;
  for (const t of S.grid.get('big') ?? []) if (test(t)) return true;
  return false;
};
const points = (P, I) => { const out = []; for (let t = 0; t < I.length; t += 3) { for (let k = 0; k < 3; k++) out.push([P[I[t+k]*3], P[I[t+k]*3+1], P[I[t+k]*3+2]]);
  out.push([0, 1, 2].map(k => (P[I[t]*3+k] + P[I[t+1]*3+k] + P[I[t+2]*3+k]) / 3)); } return out; };
/** Every vertex and triangle centre of each surface within `limit` of the other (stops at the first one that is not). */
const within = (P, A, B, limit) => {
  // Cells about the size of a triangle (median edge), at least the limit.
  const edges = []; for (let t = 0; t < A.length; t += 3 * Math.max(1, Math.floor(A.length / 3000))) edges.push(Math.hypot(...[0, 1, 2].map(k => P[A[t]*3+k] - P[A[t+1]*3+k])));
  edges.sort((x, y) => x - y);
  const cell = Math.max(limit, edges[Math.floor(edges.length / 2)] ?? limit, 1e-4), SA = surface(P, A, cell), SB = surface(P, B, cell);
  for (const p of points(P, B)) if (!near(SA, p, limit)) return false;
  for (const p of points(P, A)) if (!near(SB, p, limit)) return false;
  return true;
};
const reduce = w => TOLS.map(tol => {
  const n = w.idx.length / 3;
  if (w.idx.length < 6) return { claimed: n, verified: n };
  let out;
  try { out = MeshoptSimplifier.simplify(w.idx, w.local, 3, 3, tol, ['ErrorAbsolute', 'LockBorder'])[0]; } catch { return { claimed: n, verified: n }; }
  const m = out.length / 3;
  if (m === n) return { claimed: n, verified: n };
  const ok = m > 0 && within(w.local, w.idx, out, tol * 1.5);
  return { claimed: m, verified: ok ? m : n, ok };
});
let seed = 12345;
const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
const meshFrags = [...byGeom.values()].flat().filter(f => prims(list[f].geometryID) >= 12);
meshFrags.sort((a, b) => prims(list[b].geometryID) - prims(list[a].geometryID));
const heavy = meshFrags.slice(0, Number(opts.heavy ?? 300));
const rest = meshFrags.slice(heavy.length), sample = [];
for (let k = 0, want = Math.min(rest.length, Number(opts.sample ?? 800)); k < want; k++) sample.push(rest[Math.floor(rand() * rest.length)]);
const measure = async frags => {
  const totals = { fragments: 0, triangles: 0, claimed: TOLS.map(() => 0), verified: TOLS.map(() => 0), refused: TOLS.map(() => 0) }, rows = [];
  for (let k = 0; k < frags.length; k += 200) {
    const pieces = await source.pieces(frags.slice(k, k + 200), [0, 0, 0]);
    for (const [f, piece] of pieces) {
      if (!piece) continue;
      const w = weld(piece), after = reduce(w), n = w.idx.length / 3;
      totals.fragments++; totals.triangles += n;
      after.forEach((a, i) => { totals.claimed[i] += a.claimed; totals.verified[i] += a.verified; if (a.verified === n && a.claimed < n) totals.refused[i]++; });
      rows.push({ f, id: list[f].dbID, triangles: n, after: after.map(a => a.verified), claimed: after.map(a => a.claimed) });
    }
  }
  const share = a => a.map(x => +(x / Math.max(1, totals.triangles)).toFixed(3));
  return { ...totals, claimedShare: share(totals.claimed), verifiedShare: share(totals.verified), rows };
};
const heavyM = await measure(heavy), sampleM = await measure([...new Set(sample)]);
out.reduction = { tolerancesMm: TOLS.map(t => t * 1000),
  heavy: { ...heavyM, rows: undefined, top: heavyM.rows.slice(0, 20).map(r => ({ object: label(r.id), triangles: r.triangles, after: r.after, claimed: r.claimed })) },
  sample: { ...sampleM, rows: undefined } };
console.log('REDUCTION', JSON.stringify(out.reduction));
console.log(`SVF downloads: ${source.downloadedMB} MB`);

// ── exact triangles of chosen objects ─────────────────────────────────────────────────────────────
const wanted = String(opts.objects ?? '').split('+').map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 4);
for (const id of wanted) {
  const frags = [];
  for (let f = 0; f < list.length; f++) if (list[f].dbID === id && shown(f)) frags.push(f);
  const pieces = [...(await source.pieces(frags, [0, 0, 0])).values()].filter(Boolean);
  if (!pieces.length) { console.log(`GEOM ${id} none`); continue; }
  const mn = [0, 1, 2].map(k => Math.min(...pieces.map(p => { let m = Infinity; for (let i = k; i < p.pos.length; i += 3) m = Math.min(m, p.pos[i]); return m; })));
  const parts = pieces.map(p => ({ pos: Buffer.from(Float32Array.from(p.pos, (x, i) => x - mn[i % 3]).buffer).toString('base64'),
    idx: Buffer.from(Uint32Array.from(p.idx).buffer).toString('base64') }));
  const blob = gzipSync(JSON.stringify({ id, name: nameOf(id), file: fileOf(id), min: mn, parts }), { level: 9 }).toString('base64');
  const CH = 8000, total = Math.ceil(blob.length / CH);
  console.log(`GEOM ${id} begin ${total} ${pieces.reduce((n, p) => n + p.idx.length / 3, 0)} triangles`);
  for (let k = 0; k < total; k++) console.log(`GEOM ${id} ${k} ${blob.slice(k * CH, (k + 1) * CH)}`);
}
console.log('AUDIT done');
