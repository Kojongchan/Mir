import test from 'node:test';
import assert from 'node:assert/strict';
import { reduceExact, within, withoutObjects } from '../scripts/exact-reduce.mjs';
import { packMeshes, weldGroup } from '../scripts/tiles3d.mjs';

const groupOf = (meshes, id = 7) => weldGroup(packMeshes(meshes.map(m => ({ entity: 0, rgba: [120, 130, 140, 255], textured: false, ...m })), () => id, { frag: true }).opaque);
const plane = (nx, ny, size = 1) => { // a flat square split into nx × ny cells
  const world = [], tri = [];
  for (let y = 0; y <= ny; y++) for (let x = 0; x <= nx; x++) world.push(x * size / nx, y * size / ny, 0);
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const a = y * (nx + 1) + x; tri.push(a, a + 1, a + nx + 2, a, a + nx + 2, a + nx + 1); }
  return { world: Float64Array.from(world), tri: Uint32Array.from(tri) };
};
/**
 * A thin triangular tube (20 mm) along `path(s)` as the contact wire is modelled: three lengthwise corner lines, the
 * bottom one with a vertex at every other station and the two upper ones at the stations between, the faces between
 * neighbouring lines zipped.
 */
const tube = (length, step, path) => {
  const r = 0.01, angles = [Math.PI, Math.PI / 3, -Math.PI / 3], world = [], lines = [[], [], []];
  const stations = Math.round(length / step);
  for (let k = 0; k <= stations; k++) {
    const c = path(k * step);
    for (const j of k % 2 === 0 ? [0] : [1, 2]) { lines[j].push({ v: world.length / 3, s: k * step }); world.push(c[0], c[1] + Math.cos(angles[j]) * r, c[2] + Math.sin(angles[j]) * r); }
  }
  for (const l of lines) { // both ends closed at the first and last station
    if (l[0].s > 0) { const c = path(0); l.unshift({ v: world.length / 3, s: 0 }); world.push(c[0], c[1] + Math.cos(angles[lines.indexOf(l)]) * r, c[2] + Math.sin(angles[lines.indexOf(l)]) * r); }
    if (l[l.length - 1].s < stations * step) { const c = path(stations * step); l.push({ v: world.length / 3, s: stations * step }); world.push(c[0], c[1] + Math.cos(angles[lines.indexOf(l)]) * r, c[2] + Math.sin(angles[lines.indexOf(l)]) * r); }
  }
  const tri = [];
  for (const [x, y] of [[0, 1], [1, 2], [2, 0]]) {
    const A = lines[x], B = lines[y];
    let i = 0, j = 0;
    while (i < A.length - 1 || j < B.length - 1) {
      if (j >= B.length - 1 || (i < A.length - 1 && A[i + 1].s <= B[j + 1].s)) { tri.push(A[i].v, B[j].v, A[i + 1].v); i++; }
      else { tri.push(A[i].v, B[j].v, B[j + 1].v); j++; }
    }
  }
  return { world: Float64Array.from(world), tri: Uint32Array.from(tri) };
};
const surfaceClose = (g0, g1, limit) => { // both groups over their own vertices: merge positions for `within`
  const n0 = g0.pos.length / 3, P = Float64Array.from([...g0.pos, ...g1.pos]);
  return within(P, g0.idx, Uint32Array.from(g1.idx, v => v + n0), limit);
};

test('a finely split flat face keeps its shape with fewer triangles; ids and colours stay', async () => {
  const g = groupOf([plane(20, 20)]);
  const { group, stats } = await reduceExact(g);
  assert.ok(group.idx.length < g.idx.length / 4, `${group.idx.length / 3} of ${g.idx.length / 3}`);
  assert.ok(surfaceClose(g, group, 0.00075));
  assert.deepEqual([...new Set(group.ids)], [7]);
  assert.deepEqual([...group.rgba.subarray(0, 4)], [120, 130, 140, 255]);
  assert.equal('frag' in group, false);
  assert.equal(stats.triangles, 800);
  assert.equal(stats.after, group.idx.length / 3);
});

test('a straight thin tube is rebuilt from its corner lines within the tolerance', async () => {
  const g = groupOf([tube(20, 0.078, s => [s, 0, 0])]);
  const { group, stats } = await reduceExact(g);
  assert.ok(group.idx.length / 3 <= 40, `${group.idx.length / 3} triangles`);
  assert.ok(surfaceClose(g, group, 0.00075));
  assert.equal(stats.pieces, 1);
});

test('a sagging thin tube keeps its curve: only as many corners as the tolerance allows go', async () => {
  const sag = s => [s, -0.2 * Math.sin(Math.PI * s / 20), 0]; // 20 cm sag over 20 m
  const g = groupOf([tube(20, 0.078, sag)]);
  const { group } = await reduceExact(g);
  assert.ok(group.idx.length < g.idx.length, 'fewer triangles');
  assert.ok(group.idx.length > 40, 'more than the straight one');
  assert.ok(surfaceClose(g, group, 0.00075));
});

test('a surface that cannot lose a vertex within the tolerance stays as it was', async () => {
  const p = plane(10, 10);
  for (let i = 2; i < p.world.length; i += 3) p.world[i] = ((i * 7919) % 13) * 0.004; // 4 mm bumps everywhere
  const g = groupOf([p]);
  const { group } = await reduceExact(g);
  assert.ok(surfaceClose(g, group, 0.00075));
});

test('two source meshes welded end to end are taken one by one', async () => {
  const a = tube(10, 0.078, s => [s, 0, 0]), b = tube(10, 0.078, s => [10 + s, 0, 0]);
  const g = groupOf([a, b]);
  const { stats, group } = await reduceExact(g);
  assert.equal(stats.pieces, 2);
  assert.ok(surfaceClose(g, group, 0.00075));
});

test('withoutObjects drops the given objects only', () => {
  const g = packMeshes([{ entity: 1, world: Float64Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), tri: Uint32Array.from([0, 1, 2]), rgba: [1, 2, 3, 255] },
    { entity: 2, world: Float64Array.from([0, 0, 1, 1, 0, 1, 0, 1, 1]), tri: Uint32Array.from([0, 1, 2]), rgba: [1, 2, 3, 255] }], e => e * 10).opaque;
  const out = withoutObjects(g, new Set([10]));
  assert.deepEqual([...new Set(out.ids)], [20]);
  assert.equal(out.idx.length, 3);
  assert.equal(withoutObjects(g, new Set([10, 20])), null);
  assert.equal(withoutObjects(g, new Set()), g);
});
