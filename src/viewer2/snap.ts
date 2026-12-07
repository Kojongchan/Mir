import { Mesh, Sphere, Vector3, type BufferAttribute, type Object3D, type Plane } from 'three';

/**
 * 측정 스냅(CAD 의 끝점·선 스냅처럼): 클릭한 곳 가까이에 있는 그 객체의 꼭짓점(점) 또는 모서리(선 — 두 면이 꺾이는 곳이나
 * 면의 가장자리)로 점을 옮긴다. 화면에 그려진 타일의 삼각형을 그대로 쓴다(그 객체·그 둘레만 훑음 — 클릭 한 번에 몇 ms).
 * 평면 안을 나누는 삼각형의 대각선은 모서리가 아니다(두 면의 법선이 같으면 건너뜀).
 */
export type SnapKind = 'vertex' | 'edge' | 'face';
export type SnapResult = { point: Vector3; kind: SnapKind };

/** Faces meeting at more than this angle make an edge (a curved surface's facets, a few degrees apart, do not). */
const EDGE_COS = Math.cos((20 * Math.PI) / 180);
const MAX_TRIANGLES = 40000;

const a = new Vector3(), b = new Vector3(), c = new Vector3(), n = new Vector3(), e1 = new Vector3(), e2 = new Vector3();
const local = new Vector3(), sphere = new Sphere();

function closestOnSegment(p: Vector3, s0: Vector3, s1: Vector3, out: Vector3): Vector3 {
  const d = e1.subVectors(s1, s0), l2 = d.lengthSq();
  const t = l2 > 0 ? Math.max(0, Math.min(1, e2.subVectors(p, s0).dot(d) / l2)) : 0;
  return out.copy(s0).addScaledVector(d, t);
}

/**
 * Snap `hit` (scene frame, on object `dbId`) within `radius` metres: a vertex first, else the nearest edge point, else
 * the hit itself. Points cut away by a section plane (`planes`) are skipped.
 */
export function snapNear(root: Object3D, dbId: number, hit: Vector3, radius: number, opts: { vertex: boolean; edge: boolean }, planes: Plane[]): SnapResult {
  const face: SnapResult = { point: hit.clone(), kind: 'face' };
  if (!dbId || radius <= 0 || (!opts.vertex && !opts.edge)) return face;
  const kept = (p: Vector3) => planes.every(pl => pl.distanceToPoint(p) >= -1e-4);
  const r2 = radius * radius;
  let bestV: Vector3 | null = null, bestVd = r2;
  // Edge key (quantised end points, 1 mm) → its two ends and the normals of the faces that share it.
  const edges = new Map<string, { s0: Vector3; s1: Vector3; normals: Vector3[] }>();
  const key = (p: Vector3) => `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)},${Math.round(p.z * 1000)}`;
  let triangles = 0;

  root.traverseVisible(obj => {
    if (triangles >= MAX_TRIANGLES || !(obj instanceof Mesh)) return;
    const g = obj.geometry, pos = g.getAttribute('position') as BufferAttribute | undefined, ids = g.getAttribute('_feature_id_0') as BufferAttribute | undefined;
    if (!pos || !ids) return;
    if (!g.boundingSphere) g.computeBoundingSphere();
    sphere.copy(g.boundingSphere!).applyMatrix4(obj.matrixWorld);
    if (sphere.distanceToPoint(hit) > radius) return;
    const m = obj.matrixWorld, scale = Math.max(1e-9, m.getMaxScaleOnAxis());
    local.copy(hit).applyMatrix4(m.clone().invert());
    const lr = radius / scale;
    const index = g.getIndex(), count = index ? index.count : pos.count;
    const at = (i: number) => (index ? index.getX(i) : i);
    for (let t = 0; t + 2 < count && triangles < MAX_TRIANGLES; t += 3) {
      const i0 = at(t), i1 = at(t + 1), i2 = at(t + 2);
      if (Math.round(ids.getX(i0)) !== dbId) continue;
      a.fromBufferAttribute(pos, i0); b.fromBufferAttribute(pos, i1); c.fromBufferAttribute(pos, i2);
      // Triangle box against the local sphere around the hit.
      if (Math.min(a.x, b.x, c.x) > local.x + lr || Math.max(a.x, b.x, c.x) < local.x - lr
        || Math.min(a.y, b.y, c.y) > local.y + lr || Math.max(a.y, b.y, c.y) < local.y - lr
        || Math.min(a.z, b.z, c.z) > local.z + lr || Math.max(a.z, b.z, c.z) < local.z - lr) continue;
      triangles++;
      a.applyMatrix4(m); b.applyMatrix4(m); c.applyMatrix4(m);
      n.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a));
      if (n.lengthSq() < 1e-18) continue;
      n.normalize();
      const corners = [a.clone(), b.clone(), c.clone()];
      if (opts.vertex) for (const p of corners) {
        const d = p.distanceToSquared(hit);
        if (d < bestVd && kept(p)) { bestVd = d; bestV = p; }
      }
      if (opts.edge) for (let k = 0; k < 3; k++) {
        const s0 = corners[k], s1 = corners[(k + 1) % 3];
        const k0 = key(s0), k1 = key(s1), id = k0 < k1 ? `${k0}|${k1}` : `${k1}|${k0}`;
        const edge = edges.get(id);
        if (edge) edge.normals.push(n.clone());
        else edges.set(id, { s0, s1, normals: [n.clone()] });
      }
    }
  });

  if (bestV) return { point: bestV, kind: 'vertex' };
  if (opts.edge) {
    let best: Vector3 | null = null, bestD = r2;
    const q = new Vector3();
    for (const { s0, s1, normals } of edges.values()) {
      // An edge: a border (one face) or faces at an angle (|cos| below EDGE_COS — double-sided, so either orientation).
      const feature = normals.length === 1 || normals.some((u, i) => normals.slice(i + 1).some(v => Math.abs(u.dot(v)) < EDGE_COS));
      if (!feature) continue;
      closestOnSegment(hit, s0, s1, q);
      const d = q.distanceToSquared(hit);
      if (d < bestD && kept(q)) { bestD = d; best = q.clone(); }
    }
    if (best) return { point: best, kind: 'edge' };
  }
  return face;
}
