/**
 * 들 부재(D57) — 모델에서 고른 부재의 크기·방향(위에서 본 가장 작은 네모)과 무게. 순수 계산(tests/equip.test.mjs).
 * 무게는 모델 속성으로: 무게 속성이 있으면 그것, 없으면 체적 × 단위 중량(Revit 재질의 값, 없으면 재료 이름으로 짐작).
 * 어떻게 구했는지를 함께 남겨 화면에 보이고, 사람이 고칠 수 있다.
 */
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
    if (v !== null && v > 5 && /kn/i.test(u)) return { t: (vol * v) / 9.80665, how: `${m3} × 단위 중량 ${v} kN/m³(모델)` };
    if (v !== null && v > 0.2 && /t\//i.test(u)) return { t: vol * v, how: `${m3} × 단위 중량 ${v} t/m³(모델)` };
  }
  const text = rows.filter(([g, l]) => /재료|재질|material/i.test(`${g} ${l}`)).map((r) => String(r[2])).join(' ');
  const d = DENSITY.find((x) => x.test.test(text));
  return d ? { t: vol * d.t, how: `${m3} × ${d.label} t/m³(재료 이름)` } : { t: vol * 2.5, how: `${m3} × 2.5 t/m³(재료를 몰라 콘크리트로)` };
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

/**
 * 아직 없는 것으로 볼 객체: 부재를 놓을 때 그 위를 덮고 있을 것(바닥판·궤도 …). 부재 네모와 위에서 겹치고, 밑면이 부재 윗면에 가깝거나 더 높은 것.
 * boxes 는 객체마다 [x0,y0,z0,x1,y1,z1](objects.bin).
 */
export function above(boxes: ArrayLike<number>, member: { at: Vec3; turn: number; size: Vec3 }, own: ReadonlySet<number>, slack = 0.3): number[] {
  const [L, W, H] = member.size, a = (member.turn * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), top = member.at[2] + H, out: number[] = [];
  const half = [Math.max(0.1, L / 2 - 0.3), Math.max(0.05, W / 2 - 0.1)];
  // 부재 네모 안의 점 몇 개가 객체 상자에 드는지로 본다(비스듬한 다리의 큰 상자는 겹치기 쉬워 가운데 줄로).
  const probes: [number, number][] = [];
  for (const u of [-0.9, -0.5, 0, 0.5, 0.9]) for (const v of [-0.6, 0, 0.6]) probes.push([member.at[0] + u * half[0] * c - v * half[1] * s, member.at[1] + u * half[0] * s + v * half[1] * c]);
  for (let id = 1; id * 6 + 5 < boxes.length; id++) {
    const o = id * 6, z0 = boxes[o + 2];
    if (!(z0 >= top - slack) || own.has(id)) continue;
    let hit = 0;
    for (const [x, y] of probes) if (x >= boxes[o] && x <= boxes[o + 3] && y >= boxes[o + 1] && y <= boxes[o + 4]) hit++;
    if (hit) out.push(id);
  }
  return out;
}
