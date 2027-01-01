/**
 * 들 부재(D57) — 모델에서 고른 부재의 크기·방향(위에서 본 가장 작은 네모)과 무게. 순수 계산(tests/equip.test.mjs).
 * 무게는 모델 속성으로: 무게 속성이 있으면 그것, 없으면 체적 × 단위 중량(Revit 재질의 값, 없으면 재료 이름으로 짐작).
 * 어떻게 구했는지를 함께 남겨 화면에 보이고, 사람이 고칠 수 있다.
 */
import type { HeightMap } from './heights';
import type { Vec3 } from './machines';

export type PropRow = readonly [string, string, unknown, string?];

/** 단위 중량 t/m³. */
const DENSITY: { test: RegExp; t: number; label: string }[] = [
  { test: /알루미|alum/i, t: 2.7, label: '알루미늄 2.7' },
  { test: /강철|강재|철골|steel|metal|금속|스틸|h형강|\b(ss|sm|shn|hsb|hsa|stk|sts|sgt)\s*\d{2,3}/i, t: 7.85, label: '강재 7.85' },
  { test: /콘크리트|concrete|\d+\s*mpa|fck|psc|pc\b|wpc/i, t: 2.5, label: '철근콘크리트 2.5' },
  { test: /목재|timber|wood/i, t: 0.8, label: '목재 0.8' },
];

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/,/g, '').match(/-?\d+(\.\d+)?/)?.[0] ?? NaN);
  return Number.isFinite(n) ? n : null;
};

export interface Weight { t: number; how: string }

/** 속성 줄에서 체적(m³). */
export function volumeOf(rows: readonly PropRow[]): number | null {
  for (const [, label, value, unit] of rows) {
    if (!/^(체적|volume)$/i.test(label.trim())) continue;
    const v = num(value), u = `${unit ?? ''} ${typeof value === 'string' ? value : ''}`;
    if (v !== null && v > 0) return /ft|피트/i.test(u) ? v * 0.0283168 : /mm/i.test(u) ? v / 1e9 : v;
  }
  return null;
}

/** 부재 하나의 무게. `rows` 는 부재와 그 재료의 속성, 가까운 것부터. */
export function weightOf(rows: readonly PropRow[]): Weight | null {
  for (const [, label, value, unit] of rows) {
    if (!/^(중량|무게|총\s*중량|weight|mass)$/i.test(label.trim())) continue;
    const v = num(value), u = `${unit ?? ''} ${typeof value === 'string' ? value : ''}`;
    if (v === null || v <= 0) continue;
    if (/kn/i.test(u)) return { t: v / 9.80665, how: `모델 속성 「${label.trim()}」` };
    if (/ton|톤|\bt\b/i.test(u)) return { t: v, how: `모델 속성 「${label.trim()}」` };
    if (/kg|kgf/i.test(u)) return { t: v / 1000, how: `모델 속성 「${label.trim()}」` };
  }
  const vol = volumeOf(rows);
  if (vol === null) return null;
  const m3 = `체적 ${vol.toLocaleString('ko-KR', { maximumFractionDigits: 2 })} m³`;
  for (const [, label, value, unit] of rows) {
    if (!/^(unitweight|단위\s*중량)$/i.test(label.trim())) continue;
    const v = num(value), u = `${unit ?? ''} ${typeof value === 'string' ? value : ''}`;
    if (v !== null && v > 5 && /kn/i.test(u)) return { t: (vol * v) / 9.80665, how: `${m3} × 단위중량 ${v} kN/m³(모델 속성)` };
    if (v !== null && v > 0.2 && /t\//i.test(u)) return { t: vol * v, how: `${m3} × 단위중량 ${v} t/m³(모델 속성)` };
  }
  const text = rows.filter(([g, l]) => /재료|재질|material/i.test(`${g} ${l}`)).map((r) => String(r[2])).join(' ');
  const d = DENSITY.find((x) => x.test.test(text));
  return d ? { t: vol * d.t, how: `${m3} × ${d.label} t/m³(재질명 기준)` } : { t: vol * 2.5, how: `${m3} × 2.5 t/m³(재질 미상 — 철근콘크리트로 가정)` };
}

/** 위에서 본 가장 작은 네모: 가운데, 길이 방향 °, 길이 × 폭. 점은 [x, y, z, …]. */
export function planBox(points: ArrayLike<number>): { at: Vec3; turn: number; size: Vec3 } | null {
  const n = Math.floor(points.length / 3);
  if (n < 1) return null;
  let low = Infinity, high = -Infinity;
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) { const x = points[i * 3], y = points[i * 3 + 1], z = points[i * 3 + 2]; if (!Number.isFinite(x + y + z)) continue; pts.push([x, y]); low = Math.min(low, z); high = Math.max(high, z); }
  if (!pts.length) return null;
  // 볼록 껍질의 한 변과 나란한 네모 가운데 가장 작은 것.
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: [number, number][]) => { const out: [number, number][] = []; for (const p of list) { while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop(); out.push(p); } out.pop(); return out; };
  const hull = pts.length > 2 ? [...half(pts), ...half([...pts].reverse())] : pts;
  let best: { area: number; c: number; s: number; u: [number, number]; v: [number, number] } | null = null;
  for (let i = 0; i < Math.max(1, hull.length); i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length], d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const c = d > 1e-9 ? (b[0] - a[0]) / d : 1, s = d > 1e-9 ? (b[1] - a[1]) / d : 0;
    const u: [number, number] = [Infinity, -Infinity], v: [number, number] = [Infinity, -Infinity];
    for (const p of hull) { const pu = p[0] * c + p[1] * s, pv = -p[0] * s + p[1] * c; u[0] = Math.min(u[0], pu); u[1] = Math.max(u[1], pu); v[0] = Math.min(v[0], pv); v[1] = Math.max(v[1], pv); }
    const area = (u[1] - u[0]) * (v[1] - v[0]);
    if (!best || area < best.area - 1e-9) best = { area, c, s, u, v };
  }
  const { c, s, u, v } = best!, mu = (u[0] + u[1]) / 2, mv = (v[0] + v[1]) / 2, lu = u[1] - u[0], lv = v[1] - v[0];
  let turn = (Math.atan2(s, c) * 180) / Math.PI;
  if (lv > lu) turn += 90;
  turn = ((turn % 180) + 180) % 180;
  return { at: [mu * c - mv * s, mu * s + mv * c, low], turn: turn > 90 ? turn - 180 : turn, size: [Math.max(lu, lv), Math.min(lu, lv), high - low] };
}

/** 받아 온 형상이 원본의 상자 [x0, y0, z0, x1, y1, z1] 와 `within` m 안에서 같은가 — 거친 단계의 형상은 몇십 cm 씩 어긋난다. */
export function matches(points: ArrayLike<number>, box: ArrayLike<number>, within: number): boolean {
  const u = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < points.length; i++) { const a = i % 3; u[a] = Math.min(u[a], points[i]); u[a + 3] = Math.max(u[a + 3], points[i]); }
  return u.every((v, i) => Math.abs(v - box[i]) <= within);
}

/** 비탈지게 놓인 부재: 양 끝에서 잰 단면 높이와, 한쪽 끝에서 다른 쪽까지 오르는 높이(m). `size[2]` 는 둘을 합친 상자 높이다. */
export function lieOf(points: ArrayLike<number>, box: { at: Vec3; turn: number; size: Vec3 }): { depth: number; rise: number } {
  const c = Math.cos((box.turn * Math.PI) / 180), s = Math.sin((box.turn * Math.PI) / 180), half = box.size[0] / 2, zone = Math.max(0.05, box.size[0] * 0.03), ends = [[Infinity, -Infinity], [Infinity, -Infinity]];
  for (let i = 0; i + 2 < points.length; i += 3) {
    const u = (points[i] - box.at[0]) * c + (points[i + 1] - box.at[1]) * s, e = u < zone - half ? ends[0] : u > half - zone ? ends[1] : null;
    if (e) { e[0] = Math.min(e[0], points[i + 2]); e[1] = Math.max(e[1], points[i + 2]); }
  }
  if (!ends.every((e) => e[1] > e[0])) return { depth: box.size[2], rise: 0 };
  const rise = (ends[1][0] + ends[1][1] - ends[0][0] - ends[0][1]) / 2;
  return { depth: Math.min(box.size[2], Math.max(...ends.map((e) => e[1] - e[0]))), rise };
}

type Grid = Pick<HeightMap, 'x0' | 'y0' | 'cell' | 'w' | 'h'>;
/** 세모꼴(점 [x, y, z] × 3) 하나가 덮는 칸마다 그 높이를 알린다. 칸 가운데로 본다 — 곧추선 면은 건너뛴다. */
function raster(points: ArrayLike<number>, t: number, { x0, y0, cell, w, h }: Grid, put: (k: number, z: number) => void): void {
  const ax = points[t], ay = points[t + 1], az = points[t + 2], bx = points[t + 3], by = points[t + 4], bz = points[t + 5], cx = points[t + 6], cy = points[t + 7], cz = points[t + 8], area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
  if (Math.abs(area) < 1e-9) return;
  const i0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - x0) / cell)), i1 = Math.min(w - 1, Math.floor((Math.max(ax, bx, cx) - x0) / cell)), j0 = Math.max(0, Math.floor((Math.min(ay, by, cy) - y0) / cell)), j1 = Math.min(h - 1, Math.floor((Math.max(ay, by, cy) - y0) / cell));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const x = x0 + (i + 0.5) * cell, y = y0 + (j + 0.5) * cell, u = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / area, v = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / area;
    if (u >= -1e-6 && v >= -1e-6 && u + v <= 1 + 1e-6) put(j * w + i, az + u * (bz - az) + v * (cz - az));
  }
}

/** 위에서 본 부재의 윗면: 지도의 칸마다 가장 높은 z. */
export function topOf(points: ArrayLike<number>, grid: Grid): Map<number, number> {
  const out = new Map<number, number>();
  for (let t = 0; t + 8 < points.length; t += 9) raster(points, t, grid, (k, z) => { if (!(out.get(k)! >= z)) out.set(k, z); });
  return out;
}

/** 형상: 세모꼴의 점과, 세모꼴마다의 객체 번호. */
export interface Shapes { points: ArrayLike<number>; ids: ArrayLike<number> }

/** 밑면이 부재(나 이미 찾은 것)의 윗면에서 이만큼 안이면 「이어서 놓이는 것」 m. */
const NEXT = 1;

/**
 * 부재 위에 놓일 것(바닥판·궤도·전주 …) — 부재를 놓을 때는 아직 없는 것. 위에서 보며 한 겹씩 벗겨 부재를 덮은 것을 모두 찾고
 * (`look(빼고 볼 것)` = 부재 둘레의 높이 지도), 그 가운데 부재나 이미 찾은 것에 닿아 이어진 것만 고른다 — 닿는지는 지도 안 칸마다의 밑면으로
 * 보므로 다리 전체가 한 객체인 바닥판도, 바닥판 가장자리에 서서 팔만 부재 위로 뻗은 전주도 되고, 저 위를 따로 지나는 다리는 그대로 둔다.
 */
export function stackOn(points: ArrayLike<number>, own: ReadonlySet<number>, look: (without: Iterable<number>) => HeightMap, shapesOf: (ids: ReadonlySet<number>) => Shapes | null, rounds = 20): number[] {
  const seen = new Set<number>();
  let top: Map<number, number> | null = null, grid: HeightMap | null = null;
  for (let r = 0; r < rounds; r++) {
    grid = look(seen);
    const before = seen.size;
    top ??= topOf(points, grid);
    for (const [k, z] of top) if (grid.z[k] > z + 0.05 && grid.id[k] > 0 && !own.has(grid.id[k])) seen.add(grid.id[k]);
    if (seen.size === before) break;
  }
  const shapes = seen.size ? shapesOf(seen) : null;
  if (!shapes || !top || !grid) return [];
  /** 객체마다 칸의 밑면·윗면. */
  const sides = new Map<number, { low: Map<number, number>; high: Map<number, number> }>();
  for (let t = 0; t + 8 < shapes.points.length; t += 9) {
    const id = shapes.ids[t / 9];
    let s = sides.get(id);
    if (!s) sides.set(id, s = { low: new Map(), high: new Map() });
    const { low, high } = s;
    raster(shapes.points, t, grid, (k, z) => { if (!(low.get(k)! <= z)) low.set(k, z); if (!(high.get(k)! >= z)) high.set(k, z); });
  }
  const reach = new Map(top), out: number[] = [];
  for (let again = true; again;) {
    again = false;
    for (const [id, { low, high }] of sides) {
      if (![...low].some(([k, z]) => z <= reach.get(k)! + NEXT)) continue;
      sides.delete(id); out.push(id); again = true;
      for (const [k, z] of high) if (!(reach.get(k)! >= z)) reach.set(k, z);
    }
  }
  return out;
}
