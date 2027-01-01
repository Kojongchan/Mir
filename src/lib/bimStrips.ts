/**
 * 길게 뻗은 구조물(다리·터널)을 토막으로 나눠 옆에서 찍는 계획(순수). 1 km 넘는 다리를 한 화면에 담으면 어느 부재가 칠해졌는지 보이지 않아,
 * 뻗은 방향으로 나눈 토막을 여러 줄로 붙인다(기성 현황도). 좌표는 모델 좌표(x·y 평면, z 위).
 */
type Pt = [number, number];
/** 상자 [x0,y0,z0,x1,y1,z1]. */
export type Box = ArrayLike<number>;
/** 뻗은 방향(u)·옆 방향(v)·높이(z)로 잰 토막 하나. */
export interface Strip { axis: Pt; u: Pt; v: Pt; z: Pt; ids: number[] }

/** 2D 점들의 주축(길게 뻗은 방향). 점이 모자라거나 둥글면 null. */
export function principalAxis(pts: readonly Pt[]): Pt | null {
  if (pts.length < 2) return null;
  const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length, my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y] of pts) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); }
  if (sxx + syy < 1) return null;
  const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return [Math.cos(ang), Math.sin(ang)];
}

const MAX_STRIPS = 4, STRIP_LENGTH = 400;
/** 부재 상자들 → 토막(400 m 마다, 많아야 4줄). 부재는 가운데가 든 토막에 들어간다. */
export function planStrips(items: readonly { id: number; box: Box }[]): Strip[] {
  const list = items.filter(({ box }) => box.length >= 6 && Array.from({ length: 6 }, (_, k) => box[k]).every(Number.isFinite));
  if (!list.length) return [];
  const mid = ({ box }: { box: Box }): Pt => [(box[0] + box[3]) / 2, (box[1] + box[4]) / 2];
  const first = list[0].box, axis = principalAxis(list.map(mid)) ?? (first[3] - first[0] >= first[4] - first[1] ? [1, 0] : [0, 1] as Pt);
  const along = (p: Pt) => p[0] * axis[0] + p[1] * axis[1], across = (p: Pt) => -p[0] * axis[1] + p[1] * axis[0];
  const us = list.map((x) => along(mid(x))), lo = us.reduce((m, v) => Math.min(m, v), Infinity), hi = us.reduce((m, v) => Math.max(m, v), -Infinity);
  const n = Math.min(MAX_STRIPS, Math.max(1, Math.ceil((hi - lo) / STRIP_LENGTH))), step = (hi - lo) / n || 1;
  const parts = Array.from({ length: n }, () => [] as typeof list);
  list.forEach((x, k) => parts[Math.min(n - 1, Math.floor((us[k] - lo) / step))].push(x));
  return parts.flatMap((part, k): Strip[] => {
    if (!part.length) return [];
    const s: Strip = { axis, u: [Infinity, -Infinity], v: [Infinity, -Infinity], z: [Infinity, -Infinity], ids: part.map((x) => x.id) };
    const grow = (r: Pt, v: number) => { r[0] = Math.min(r[0], v); r[1] = Math.max(r[1], v); };
    for (const { box } of part) {
      for (const x of [box[0], box[3]]) for (const y of [box[1], box[4]]) { grow(s.u, along([x, y])); grow(s.v, across([x, y])); }
      grow(s.z, box[2]); grow(s.z, box[5]);
    }
    // 토막 경계를 크게 넘는 긴 부재(선형 등) 때문에 토막이 넓어지지 않게.
    if (n > 1) { const a = lo + k * step, pad = step * 0.08; s.u = [Math.max(s.u[0], a - pad), Math.min(s.u[1], a + step + pad)]; }
    return [s];
  });
}
