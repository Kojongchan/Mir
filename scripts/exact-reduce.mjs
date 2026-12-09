// Fewer triangles, the same shape (user 12-09: "형상정보·속성정보가 원본하고 틀어지지 않는 하에 줄일 수 있는 건 줄인다"). Each
// piece (connected triangles of one object) of a tile's original level is reduced within `tol` and kept only when the
// measured distance between the two surfaces is within `limit` both ways: every vertex and points over every triangle of
// either surface lie that close to the other. The simplifier's own error (distance to the planes of the original faces,
// extended) misses thin parts — a 20 mm contact wire lost whole metres at "error 0", shotcrete shells folded through —
// so nothing is taken on its word. Only the piece's own vertices are used: positions, colours and the object id of every
// vertex stay as they were (the properties are looked up by that id).
//   tube pieces   long thin pieces (wires, rails, pipes, bars): the vertices along each lengthwise corner line are thinned
//                 (Douglas–Peucker within tol) and the faces between neighbouring lines joined again
//   other pieces  meshopt simplify (absolute error, borders locked)
// The smaller verified result wins; a piece with none stays as it was.
import { MeshoptSimplifier } from 'meshoptimizer';

// ── distance check ────────────────────────────────────────────────────────────────────────────────────────────────
const closestOnTri = (p, a, b, c) => {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = [p[0] - b[0], p[1] - b[1], p[2] - b[2]], d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return [a[0] + v * ab[0], a[1] + v * ab[1], a[2] + v * ab[2]]; }
  const cp = [p[0] - c[0], p[1] - c[1], p[2] - c[2]], d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const x = d2 / (d2 - d6); return [a[0] + x * ac[0], a[1] + x * ac[1], a[2] + x * ac[2]]; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const x = (d4 - d3) / (d4 - d3 + (d5 - d6)); return [b[0] + x * (c[0] - b[0]), b[1] + x * (c[1] - b[1]), b[2] + x * (c[2] - b[2])]; }
  const den = 1 / (va + vb + vc), v = vb * den, x = vc * den;
  return [a[0] + ab[0] * v + ac[0] * x, a[1] + ab[1] * v + ac[1] * x, a[2] + ab[2] * v + ac[2] * x];
};
const vertex = (P, i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
/** Triangles of (P, I) on a grid of `cell` metres (triangles over 4,096 cells in one list, checked always). */
function surface(P, I, cell) {
  const grid = new Map(), big = [];
  for (let t = 0; t < I.length; t += 3) {
    const lo = [0, 1, 2].map(k => Math.floor(Math.min(P[I[t] * 3 + k], P[I[t + 1] * 3 + k], P[I[t + 2] * 3 + k]) / cell));
    const hi = [0, 1, 2].map(k => Math.floor(Math.max(P[I[t] * 3 + k], P[I[t + 1] * 3 + k], P[I[t + 2] * 3 + k]) / cell));
    if ((hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1) > 4096) { big.push(t); continue; }
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
      const k = `${x},${y},${z}`, l = grid.get(k);
      if (l) l.push(t); else grid.set(k, [t]);
    }
  }
  return { P, I, cell, grid, big };
}
/** Whether p is within `limit` of the surface (stops at the first triangle that close). */
function near(S, p, limit) {
  const c = [0, 1, 2].map(k => Math.floor(p[k] / S.cell)), reach = Math.ceil(limit / S.cell);
  const test = t => { const q = closestOnTri(p, vertex(S.P, S.I[t]), vertex(S.P, S.I[t + 1]), vertex(S.P, S.I[t + 2])); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) <= limit; };
  for (let x = c[0] - reach; x <= c[0] + reach; x++) for (let y = c[1] - reach; y <= c[1] + reach; y++) for (let z = c[2] - reach; z <= c[2] + reach; z++)
    for (const t of S.grid.get(`${x},${y},${z}`) ?? []) if (test(t)) return true;
  for (const t of S.big) if (test(t)) return true;
  return false;
}
/** Points on (P, I): every vertex, and a barycentric lattice over each triangle at most `step` apart (8 per side at most). */
function* points(P, I, step) {
  for (let t = 0; t < I.length; t += 3) {
    const a = vertex(P, I[t]), b = vertex(P, I[t + 1]), c = vertex(P, I[t + 2]);
    const longest = Math.max(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]), Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]));
    const k = Math.max(3, Math.min(8, Math.ceil(longest / step)));
    for (let i = 0; i <= k; i++) for (let j = 0; i + j <= k; j++) {
      const u = i / k, v = j / k, w = 1 - u - v;
      yield [a[0] * w + b[0] * u + c[0] * v, a[1] * w + b[1] * u + c[1] * v, a[2] * w + b[2] * u + c[2] * v];
    }
  }
}
/** Every point of each surface (A and B: index lists over the same positions P) within `limit` of the other. */
export function within(P, A, B, limit) {
  const edges = [];
  for (let t = 0; t < A.length; t += 3 * Math.max(1, Math.floor(A.length / 3000))) {
    const a = vertex(P, A[t]), b = vertex(P, A[t + 1]);
    edges.push(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
  }
  edges.sort((x, y) => x - y);
  const cell = Math.max(limit, edges[Math.floor(edges.length / 2)] ?? limit, 1e-4), step = Math.max(cell, 0.05);
  const SA = surface(P, A, cell), SB = surface(P, B, cell);
  for (const p of points(P, B, step)) if (!near(SA, p, limit)) return false;
  for (const p of points(P, A, step)) if (!near(SB, p, limit)) return false;
  return true;
}

// ── tube pieces ───────────────────────────────────────────────────────────────────────────────────────────────────
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** The lengthwise axis of a piece (its two farthest vertices) when it is long and thin: { a, u, length } | null. */
function tubeAxis(P, nv) {
  if (nv < 8) return null;
  let A = 0, B = 0;
  for (let i = 1; i < nv; i++) if (Math.hypot(...sub(vertex(P, i), vertex(P, 0))) > Math.hypot(...sub(vertex(P, A), vertex(P, 0)))) A = i;
  for (let i = 0; i < nv; i++) if (Math.hypot(...sub(vertex(P, i), vertex(P, A))) > Math.hypot(...sub(vertex(P, B), vertex(P, A)))) B = i;
  const a = vertex(P, A), length = Math.hypot(...sub(vertex(P, B), a));
  if (length < 0.3) return null;
  const u = norm(sub(vertex(P, B), a));
  let width = 0;
  for (let i = 0; i < nv; i++) { const d = sub(vertex(P, i), a); width = Math.max(width, Math.hypot(...sub(d, mul(u, dot(d, u))))); }
  return length >= 8 * width ? { a, u, length } : null;
}

/**
 * A long thin piece rebuilt from its own vertices: lengthwise corner lines (vertices whose place across the piece,
 * seen from the local centre, is within `same` of the next one's) thinned within `tol`, faces between neighbouring lines
 * zipped again. Triangles not between two lines (end caps) stay, with their vertices. Index list, or null.
 */
function tubeIndices(P, I, axis, tol, same) {
  const nv = P.length / 3, { a, u } = axis;
  const t = Array.from({ length: nv }, (_, i) => dot(sub(vertex(P, i), a), u));
  // Local centre: mean of the vertices within ±0.15 m along the axis.
  const order = [...t.keys()].sort((x, y) => t[x] - t[y]);
  const centre = new Array(nv);
  let lo = 0, hi = 0, sum = [0, 0, 0];
  for (const i of order) {
    while (hi < nv && t[order[hi]] <= t[i] + 0.15) { sum = add(sum, vertex(P, order[hi])); hi++; }
    while (t[order[lo]] < t[i] - 0.15) { sum = sub(sum, vertex(P, order[lo])); lo++; }
    centre[i] = mul(sum, 1 / (hi - lo));
  }
  const perp = v => { const o = sub(vertex(P, v), centre[v]); return sub(o, mul(u, dot(o, u))); };
  // Corner lines: vertices joined by an edge along the piece whose place across it stays within `same`.
  const up = Int32Array.from({ length: nv }, (_, i) => i);
  const find = x => { while (up[x] !== x) x = up[x] = up[up[x]]; return x; };
  for (let q = 0; q < I.length; q += 3) for (let k = 0; k < 3; k++) {
    const x = I[q + k], y = I[q + (k + 1) % 3];
    if (Math.abs(t[y] - t[x]) > 0.003 && Math.hypot(...sub(perp(x), perp(y))) < same) up[find(x)] = find(y);
  }
  const lineOf = new Int32Array(nv), lines = [], ids = new Map();
  for (let v = 0; v < nv; v++) { const r = find(v); let k = ids.get(r); if (k === undefined) { k = lines.length; ids.set(r, k); lines.push([]); } lineOf[v] = k; lines[k].push(v); }
  for (const l of lines) l.sort((x, y) => t[x] - t[y]);
  if (lines.filter(l => l.length > 3).length < 2) return null;
  // Triangles between two lines (with their facing: out from the centre or in) and the others (kept).
  const pairs = new Map(), extra = [], must = new Uint8Array(nv);
  for (let q = 0; q < I.length; q += 3) {
    const set = new Set([lineOf[I[q]], lineOf[I[q + 1]], lineOf[I[q + 2]]]);
    if (set.size !== 2) { extra.push(I[q], I[q + 1], I[q + 2]); must[I[q]] = must[I[q + 1]] = must[I[q + 2]] = 1; continue; }
    const [x, y] = [...set].sort((p, r) => p - r), key = `${x},${y}`;
    const n = cross(sub(vertex(P, I[q + 1]), vertex(P, I[q])), sub(vertex(P, I[q + 2]), vertex(P, I[q])));
    const c = mul(add(add(vertex(P, I[q]), vertex(P, I[q + 1])), vertex(P, I[q + 2])), 1 / 3);
    const e = pairs.get(key) ?? { outward: 0 };
    e.outward += Math.sign(dot(n, sub(c, centre[I[q]])));
    pairs.set(key, e);
  }
  if (extra.length > 0.2 * I.length) return null;
  const range = l => [t[l[0]], t[l[l.length - 1]]];
  // Where a line meets a shorter one, the vertices around that one's ends stay (the zips meet there).
  for (const key of pairs.keys()) {
    const [x, y] = key.split(',').map(Number);
    for (const [p, q] of [[x, y], [y, x]]) {
      const [l0, l1] = range(lines[q]), L = lines[p];
      let i0 = 0, i1 = L.length - 1;
      for (let k = 0; k < L.length; k++) if (t[L[k]] <= l0) i0 = k;
      for (let k = L.length - 1; k >= 0; k--) if (t[L[k]] >= l1) i1 = k;
      must[L[i0]] = 1; must[L[i1]] = 1;
    }
  }
  const thin = l => {
    const keep = Uint8Array.from(l, v => must[v]);
    keep[0] = keep[l.length - 1] = 1;
    const dp = (s, e) => {
      if (e <= s + 1) return;
      const d = sub(vertex(P, l[e]), vertex(P, l[s])), dl = Math.hypot(...d) || 1;
      let far = -1, fd = 0;
      for (let k = s + 1; k < e; k++) { const x = Math.hypot(...cross(sub(vertex(P, l[k]), vertex(P, l[s])), d)) / dl; if (x > fd) { fd = x; far = k; } }
      if (fd > tol) { keep[far] = 1; dp(s, far); dp(far, e); }
    };
    let s = 0;
    for (let k = 1; k < l.length; k++) if (keep[k]) { dp(s, k); s = k; }
    return l.filter((_, k) => keep[k]);
  };
  const kept = lines.map(thin);
  const clip = (L, l0, l1) => {
    let i0 = 0, i1 = L.length - 1;
    for (let k = 0; k < L.length; k++) if (t[L[k]] <= l0) i0 = k;
    for (let k = L.length - 1; k >= 0; k--) if (t[L[k]] >= l1) i1 = k;
    return L.slice(i0, i1 + 1);
  };
  const out = [];
  for (const [key, e] of pairs) {
    const [x, y] = key.split(',').map(Number), sign = e.outward >= 0 ? 1 : -1;
    const [xl, xh] = range(lines[x]), [yl, yh] = range(lines[y]);
    const La = clip(kept[x], yl, yh), Lb = clip(kept[y], xl, xh);
    if (La.length + Lb.length < 3) continue;
    const emit = (p, q, r) => {
      const n = cross(sub(vertex(P, q), vertex(P, p)), sub(vertex(P, r), vertex(P, p)));
      const c = mul(add(add(vertex(P, p), vertex(P, q)), vertex(P, r)), 1 / 3);
      if (Math.sign(dot(n, sub(c, centre[p]))) === sign) out.push(p, q, r); else out.push(p, r, q);
    };
    let i = 0, j = 0;
    while (i < La.length - 1 || j < Lb.length - 1) {
      if (j >= Lb.length - 1 || (i < La.length - 1 && t[La[i + 1]] <= t[Lb[j + 1]])) { emit(La[i], Lb[j], La[i + 1]); i++; }
      else { emit(La[i], Lb[j], Lb[j + 1]); j++; }
    }
  }
  out.push(...extra);
  return out.length < I.length ? Uint32Array.from(out) : null;
}

// ── pieces ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A piece's verified reduced index list (over P), or null: the smaller of the simplifier's and (long thin pieces) the tube's. */
function reducePiece(P, I, tol, limit, stats) {
  let best = null, kind = null;
  try {
    const [r] = MeshoptSimplifier.simplify(I, Float32Array.from(P), 3, 3, tol, ['ErrorAbsolute', 'LockBorder']);
    if (r.length && r.length < I.length) { if (within(P, I, r, limit)) { best = r; kind = 'simplified'; } else stats.refused++; }
  } catch { /* kept as it is */ }
  const axis = tubeAxis(P, P.length / 3);
  if (axis) for (const same of [0.006, 0.003, 0.0015, 0.0008]) {
    const r = tubeIndices(P, I, axis, tol, same);
    if (!r || (best && r.length >= best.length)) continue;
    if (within(P, I, r, limit)) { best = r; kind = 'tubes'; break; }
  }
  if (kind) stats[kind]++;
  return best;
}

/** `group` with only the triangles `idx` (over its vertices), unused vertices dropped. */
export function keepTriangles(group, idx) {
  const remap = new Int32Array(group.ids.length).fill(-1);
  let n = 0;
  for (const v of idx) if (remap[v] < 0) remap[v] = n++;
  const out = { pos: new Float64Array(n * 3), rgba: new Uint8Array(n * 4), ids: new Float32Array(n), idx: new Uint32Array(idx.length) };
  if (group.skin) out.skin = new Float32Array(n);
  for (let v = 0; v < remap.length; v++) {
    const r = remap[v];
    if (r < 0) continue;
    out.pos[r * 3] = group.pos[v * 3]; out.pos[r * 3 + 1] = group.pos[v * 3 + 1]; out.pos[r * 3 + 2] = group.pos[v * 3 + 2];
    out.rgba.set(group.rgba.subarray(v * 4, v * 4 + 4), r * 4);
    out.ids[r] = group.ids[v];
    if (group.skin) out.skin[r] = group.skin[v];
  }
  for (let k = 0; k < idx.length; k++) out.idx[k] = remap[idx[k]];
  return out;
}

/** `group` without the triangles of these objects (null when none is left). */
export function withoutObjects(group, drop) {
  if (!group || !drop?.size) return group;
  const idx = [];
  for (let k = 0; k < group.idx.length; k += 3) if (!drop.has(group.ids[group.idx[k]])) idx.push(group.idx[k], group.idx[k + 1], group.idx[k + 2]);
  if (idx.length === group.idx.length) return group;
  return idx.length ? keepTriangles(group, idx) : null;
}

/** Triangle starts of each piece: triangles joined by shared vertices, within one source mesh when `frag` is given. */
function piecesOf(group) {
  const byMesh = new Map();
  for (let k = 0; k < group.idx.length; k += 3) { const f = group.frag ? group.frag[k / 3] : 0; const l = byMesh.get(f); if (l) l.push(k); else byMesh.set(f, [k]); }
  const out = [];
  for (const starts of byMesh.values()) {
    const at = new Map(), up = [];
    const local = v => { let l = at.get(v); if (l === undefined) { l = up.length; at.set(v, l); up.push(l); } return l; };
    const find = x => { while (up[x] !== x) x = up[x] = up[up[x]]; return x; };
    for (const k of starts) { const a = find(local(group.idx[k])); up[find(local(group.idx[k + 1]))] = a; up[find(local(group.idx[k + 2]))] = find(a); }
    const pieces = new Map();
    for (const k of starts) { const r = find(at.get(group.idx[k])); const l = pieces.get(r); if (l) l.push(k); else pieces.set(r, [k]); }
    out.push(...pieces.values());
  }
  return out;
}

/**
 * `group` (welded: one vertex per position within an object and colour; `frag`: each triangle's source mesh, from
 * packMeshes(…, { frag: true })) with each piece reduced as above, and the statistics { pieces, triangles, after,
 * simplified, tubes, refused }. A piece is one source mesh's connected triangles, so a long wire welded end to end is
 * still taken span by span. Pieces under `minTriangles` are left alone. The result has no `frag`.
 */
export async function reduceExact(group, { tol = 0.0005, limit = 0.00075, minTriangles = 24 } = {}) {
  const stats = { pieces: 0, triangles: 0, after: 0, simplified: 0, tubes: 0, refused: 0 };
  if (!group) return { group, stats };
  const { frag: _frag, ...plain } = group;
  if (group.idx.length < 3) return { group: plain, stats };
  await MeshoptSimplifier.ready;
  const pieces = piecesOf(group);
  const out = [];
  let changed = false;
  for (const starts of pieces) {
    stats.pieces++; stats.triangles += starts.length;
    const keepAsIs = () => { for (const k of starts) out.push(group.idx[k], group.idx[k + 1], group.idx[k + 2]); stats.after += starts.length; };
    if (starts.length < minTriangles) { keepAsIs(); continue; }
    // The piece in its own frame (positions relative to its first vertex, float64).
    const local = new Map(), back = [];
    const I = new Uint32Array(starts.length * 3);
    starts.forEach((k, s) => { for (let j = 0; j < 3; j++) { const v = group.idx[k + j]; let l = local.get(v); if (l === undefined) { l = back.length; local.set(v, l); back.push(v); } I[s * 3 + j] = l; } });
    const o = back[0], P = new Float64Array(back.length * 3);
    back.forEach((v, l) => { for (let a = 0; a < 3; a++) P[l * 3 + a] = group.pos[v * 3 + a] - group.pos[o * 3 + a]; });
    const r = reducePiece(P, I, tol, limit, stats);
    if (!r) { keepAsIs(); continue; }
    for (const l of r) out.push(back[l]);
    stats.after += r.length / 3;
    changed = true;
  }
  return { group: changed ? keepTriangles(plain, out) : plain, stats };
}
