/**
 * 양중 검토(D57) — 순수 계산(tests/equip.test.mjs). 크레인 한 대로 가운데를 들거나, 두 대로 양 끝을 들어 옮길 때:
 * 하중(하중표) · 올릴 높이 · 붐과 구조물 · 붐과 부재 · 받침 자리 높이 차 · 차체·후미 자리 · 전선 이격.
 * 구조물은 위에서 본 높이 지도(heights.ts)로 본다 — 화면에 보이는 것만 들어 있다(숨긴 부재는 아직 없는 것).
 * 한 대는 크레인이 도는 길(선회·기복)을, 두 대는 부재가 가는 길을 정하고 크레인이 따라간다.
 * 참고용이다: 지반 지지력·바람·붐 휨·두 대의 하중 쏠림(여유로 얹는 PAIR_SHARE 밖)은 보지 않는다.
 */
import { ratedAt } from './chart';
import { cellAt, highestIn, restingAt, widen, type HeightMap, type Layer } from './heights';
import type { Crane, Vec3 } from './machines';
import { angleFor, deg, headAt, rad } from './rig';

export interface Spot {
  /** 부재 밑면 가운데(모델 좌표). */
  at: Vec3;
  /** 부재 길이 방향 °(모델 X 축에서 반시계). */
  turn: number;
}

/** 가까이 있는 전선: 두 점 사이 곧은 선과 전압(kV). */
export interface PowerLine { a: Vec3; b: Vec3; kv: number }

/** 무엇을 어디서 어디로. */
export interface Job {
  /** 부재 무게, 크레인 한 대의 달기기구(훅 블록·와이어·샤클) 무게 t. */
  load: number;
  gear: number;
  /** 부재 길이·폭·높이 m. */
  size: Vec3;
  /** 훅에서 부재 윗면까지 m. */
  sling: number;
  pick: Spot;
  place: Spot;
  /** 두 대로 들 때 달기점: 부재 가운데에서 m. 없으면 한 대. */
  arm?: number;
  lines?: PowerLine[];
}

/** 크레인 한 대가 선 자리. */
export interface Stand {
  /** 선회 중심(바닥)과 차가 보는 쪽 °. */
  at: Vec3;
  turn: number;
  /** 붐 길이 번호(boom.lengths). */
  length: number;
}

export interface LiftPlan extends Job { machine: string; stands: Stand[] }

/** 검토 기준(사람이 바꿀 수 있다). */
export interface Limits {
  /** 하중 사용률 한도(인양 무게 ÷ 하중표). 0.8 = 80 %. */
  use: number;
  /** 붐과 구조물 사이 m(매달린 부재와는 그 반). */
  boom: number;
  /** 부재가 무엇 위로 지나갈 때 띄우는 높이 m. */
  over: number;
}
export const LIMITS: Limits = { use: 0.8, boom: 1, over: 1 };

/** 두 대로 들 때 한 대가 질 수 있는 몫 — 반(50 %)에 쏠림 5 % 를 얹는다. */
export const PAIR_SHARE = 0.55;
export const pairOf = (job: Job): boolean => !!job.arm;
/** 크레인 한 대가 드는 무게(달기기구까지). */
export const needOf = (job: Job): number => job.load * (pairOf(job) ? PAIR_SHARE : 1) + job.gear;

/** 충전전로 이격거리 m — 300 cm, 50 kV 를 넘으면 10 kV 마다 10 cm 씩(산업안전보건기준에 관한 규칙 제322조). */
export const lineGap = (kv: number): number => 3 + Math.max(0, Math.ceil((kv - 50) / 10 - 1e-9)) * 0.1;

/** 받침 자리 높이 차 m: 여기까지는 받침판으로, 여기까지는 받침목·정지로. */
export const LEVEL_OK = 0.3, LEVEL_MAX = 0.8;
/** 붐을 옆으로 이만큼 두껍게 본다(붐 반폭 + 흔들림). */
const BOOM_SIDE = 0.9;
/** 두 크레인의 붐 사이 m. */
const PAIR_GAP = 2;

export const bearing = (a: readonly number[], b: readonly number[]): number => deg(Math.atan2(b[1] - a[1], b[0] - a[0]));
export const flat = (a: readonly number[], b: readonly number[]): number => Math.hypot(b[0] - a[0], b[1] - a[1]);
/** −180 초과 180 이하. */
export const norm = (a: number): number => { const v = ((a % 360) + 360) % 360; return v > 180 ? v - 360 : v; };
/** 부재를 놓은 방향은 앞뒤가 없다: 가까운 쪽으로 도는 각(−90 초과 90 이하). */
export const halfTurn = (a: number): number => { const v = ((a % 180) + 180) % 180; return v > 90 ? v - 180 : v; };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** 부재 네모(가운데·방향)에서 점까지의 거리(안이면 0). */
export function rectGap(cx: number, cy: number, turn: number, L: number, W: number, x: number, y: number): number {
  const c = Math.cos(rad(turn)), s = Math.sin(rad(turn)), u = Math.abs((x - cx) * c + (y - cy) * s) - L / 2, v = Math.abs(-(x - cx) * s + (y - cy) * c) - W / 2;
  return Math.hypot(Math.max(0, u), Math.max(0, v));
}
/** 위에서 본 네모: 가운데, 길이 방향 °, 길이, 폭. */
export interface Rect { x: number; y: number; turn: number; L: number; W: number }
/** 두 네모 사이의 틈(네 방향으로 재어 가장 벌어진 쪽) — 겹치면 음수. */
export function boxGap(a: Rect, b: Rect): number {
  let gap = -Infinity;
  for (const deg of [a.turn, a.turn + 90, b.turn, b.turn + 90]) {
    const c = Math.cos(rad(deg)), s = Math.sin(rad(deg)), half = (r: Rect) => Math.abs(Math.cos(rad(r.turn - deg))) * (r.L / 2) + Math.abs(Math.sin(rad(r.turn - deg))) * (r.W / 2);
    gap = Math.max(gap, Math.abs((b.x - a.x) * c + (b.y - a.y) * s) - half(a) - half(b));
  }
  return gap;
}
/** 크레인이 차지하는 땅: 차체와 받침 네모. */
export function groundRects(crane: Crane, x: number, y: number, turn: number): Rect[] {
  const c = Math.cos(rad(turn)), s = Math.sin(rad(turn)), put = (x0: number, y0: number, x1: number, y1: number): Rect => { const u = (x0 + x1) / 2, v = (y0 + y1) / 2; return { x: x + u * c - v * s, y: y + u * s + v * c, turn, L: x1 - x0, W: y1 - y0 }; };
  const { lo, hi } = crane.body, feet = crane.feet ?? [], out = [put(lo[0], lo[1], hi[0], hi[1])], r = (f: { d: number }) => f.d / 2;
  if (feet.length) out.push(put(Math.min(...feet.map((f) => f.x - r(f))), Math.min(...feet.map((f) => f.y - r(f))), Math.max(...feet.map((f) => f.x + r(f))), Math.max(...feet.map((f) => f.y + r(f)))));
  return out;
}
/** 바닥(트레일러)에 놓인 부재의 네모 — 폭은 트레일러만큼은 본다. */
export const pickRect = (job: Job): Rect => ({ x: job.pick.at[0], y: job.pick.at[1], turn: job.pick.turn, L: job.size[0], W: Math.max(job.size[1], 2.6) });
/** 지반 가까이 있어 크레인과 자리를 다투는 때의 부재: 들기 전(트레일러·야적)과, 거치 위치가 낮으면 놓은 뒤. `z` 는 크레인이 선 바닥. */
export const lowSpots = (job: Job, z: number): Spot[] => [job.pick, job.place].filter((s) => Math.abs(s.at[2] - z) < 4);
/** 바닥에 놓인 부재(기본은 인양 위치)와 크레인 사이: 무게추가 도는 원, 차체·받침 가운데 가까운 쪽. 무게추 아래에 드는 낮은 부재(`z` 에서 1 m 안)는 무게추와 닿지 않는다. */
export function yardGap(crane: Crane, job: Job, x: number, y: number, turn: number, spot: Spot = job.pick, z = -Infinity): { gap: number; tail: boolean } {
  const p = spot === job.pick ? pickRect(job) : { x: spot.at[0], y: spot.at[1], turn: spot.turn, L: job.size[0], W: job.size[1] }, tail = spot.at[2] + job.size[2] > z + 1 ? rectGap(p.x, p.y, p.turn, p.L, p.W, x, y) - (crane.tail ?? 0) : Infinity, body = Math.min(...groundRects(crane, x, y, turn).map((r) => boxGap(r, p)));
  return tail < body ? { gap: tail, tail: true } : { gap: body, tail: false };
}
/** 부재 네모 안의 점에서 `dir` ° 쪽으로 나갈 때 네모를 벗어나는 거리. */
function exit(cx: number, cy: number, turn: number, L: number, W: number, x: number, y: number, dir: number): number {
  const c = Math.cos(rad(turn)), s = Math.sin(rad(turn)), u = (x - cx) * c + (y - cy) * s, v = -(x - cx) * s + (y - cy) * c, du = Math.cos(rad(dir - turn)), dv = Math.sin(rad(dir - turn));
  const a = Math.abs(du) < 1e-9 ? Infinity : ((du > 0 ? L / 2 : -L / 2) - u) / du, b = Math.abs(dv) < 1e-9 ? Infinity : ((dv > 0 ? W / 2 : -W / 2) - v) / dv;
  return Math.max(0, Math.min(a, b));
}

/** 옮기는 순서: 한 대 — 기복 먼저·선회 먼저·함께, 두 대 — 돌리고 옮기기·옮기고 돌리기·함께. */
export type Order = 'luff' | 'swing' | 'both' | 'turn' | 'move';

/** 한 때의 모습: 때(0..1), 부재 가운데·방향, 이 크레인의 훅(선회 중심에서 방향 °·반경). */
export interface Frame { t: number; cx: number; cy: number; turn: number; azimuth: number; radius: number }

/** 크레인이 도는 길(한 대): 부재는 훅 아래에 달려 간다. */
export function swingFrames(at: readonly number[], job: Job, order: 'luff' | 'swing' | 'both', swing: number, fine: number): Frame[] {
  const from = bearing(at, job.pick.at), r0 = flat(at, job.pick.at), r1 = flat(at, job.place.at), turning = halfTurn(job.place.turn - job.pick.turn);
  const turns = Math.max(1, Math.ceil(Math.abs(swing) / fine)), pulls = Math.max(1, Math.ceil(Math.abs(r1 - r0) / (fine / 4))), out: Frame[] = [];
  const add = (azimuth: number, radius: number, t: number) => out.push({ t, azimuth, radius, cx: at[0] + radius * Math.cos(rad(azimuth)), cy: at[1] + radius * Math.sin(rad(azimuth)), turn: job.pick.turn + turning * t });
  if (order === 'both') { const n = Math.max(turns, pulls); for (let i = 0; i <= n; i++) add(from + (swing * i) / n, lerp(r0, r1, i / n), i / n); return out; }
  const n = turns + pulls, arc = (r: number, base: number) => { for (let i = 0; i <= turns; i++) add(from + (swing * i) / turns, r, (base + i) / n); }, pull = (a: number, base: number) => { for (let i = 0; i <= pulls; i++) add(a, lerp(r0, r1, i / pulls), (base + i) / n); };
  if (order === 'swing') { arc(r0, 0); pull(from + swing, turns); } else { pull(from, 0); arc(r1, pulls); }
  return out;
}

/** 부재가 가는 길(두 대): 가운데는 곧게, 양 끝의 훅을 크레인이 따라간다. `side` +1·−1 은 부재 어느 끝인지. */
export function ledFrames(at: readonly number[], job: Job, side: 1 | -1, order: 'turn' | 'move' | 'both', fine: number): Frame[] {
  const turning = halfTurn(job.place.turn - job.pick.turn), way = flat(job.pick.at, job.place.at), arm = (job.arm ?? 0) * side;
  const steps = Math.max(2, Math.ceil(way / (fine / 2)), Math.ceil(Math.abs(turning) / fine)), out: Frame[] = [];
  let before: number | null = null;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, half = (a: number) => Math.min(1, Math.max(0, a)), go = order === 'both' ? t : order === 'turn' ? half(t * 2 - 1) : half(t * 2), spin = order === 'both' ? t : order === 'turn' ? half(t * 2) : half(t * 2 - 1);
    const cx = lerp(job.pick.at[0], job.place.at[0], go), cy = lerp(job.pick.at[1], job.place.at[1], go), turn = job.pick.turn + turning * spin;
    const hx = cx + arm * Math.cos(rad(turn)), hy = cy + arm * Math.sin(rad(turn));
    let azimuth = bearing(at, [hx, hy]);
    if (before !== null) azimuth = before + norm(azimuth - before);
    before = azimuth;
    out.push({ t, cx, cy, turn, azimuth, radius: flat(at, [hx, hy]) });
  }
  return out;
}

export interface Route {
  order: Order;
  frames: Frame[];
  /** 때마다 붐 각도 °. */
  angles: number[];
  /** 옮기는 동안 부재 밑면 높이. */
  travel: number;
  /** 하중 사용률이 가장 큰 때: 사용률(표 밖이면 null)·반경·들 수 있는 무게. */
  load: { use: number | null; radius: number; can: number | null };
  /** 붐과 구조물이 가장 가까울 때: 거리, 그 칸. */
  boom: { gap: number; cell: number };
  /** 부재와 붐이 가장 가까울 때. */
  loadBoom: number;
  /** 훅이 더 올라갈 수 있는 높이(음수면 모자람). */
  room: number;
  /** 부재가 넘는 가장 높은 곳. */
  over: { z: number; cell: number };
  /** 전선과 가장 가까울 때(전선이 없으면 null): 거리와 지켜야 할 거리. */
  line: { gap: number; need: number } | null;
}

/** 지도에서 자주 보는 두 겹(붐 폭·부재 폭만큼 넓힌 것) — 한 번 만들어 여러 자리에 쓴다. */
export interface Ground {
  map: HeightMap; boom: Layer; load: Layer;
  /** 크레인이 서 있는 지반: 먼저 거치한 부재를 얹기 전의 지도(장비 기준). 없으면 map. */
  base?: HeightMap;
}
/** 부재가 지나갈 때 가운데 선에서 옆으로 보는 폭 m. */
export const loadReach = (width: number): number => width / 2 + 0.3;
/** `boom` 은 같은 지도로 이미 넓혀 둔 붐 겹(폭이 다른 부재끼리 같이 쓴다). */
export const groundOf = (map: HeightMap, loadWidth: number, boom?: Layer): Ground => ({ map, boom: boom ?? widen(map, BOOM_SIDE), load: widen(map, loadReach(loadWidth)) });

/** 가까이 있는 두 선분 사이 거리. */
export function segmentGap(p1: readonly number[], q1: readonly number[], p2: readonly number[], q2: readonly number[]): number {
  const sub = (a: readonly number[], b: readonly number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const d1 = sub(q1, p1), d2 = sub(q2, p2), r = sub(p1, p2), a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r), clamp = (v: number) => Math.min(1, Math.max(0, v));
  let s = 0, t = 0;
  if (a <= 1e-9 && e <= 1e-9) return Math.hypot(...r);
  if (a <= 1e-9) t = clamp(f / e);
  else {
    const c = dot(d1, r);
    if (e <= 1e-9) s = clamp(-c / a);
    else { const b = dot(d1, d2), n = a * e - b * b; s = n > 1e-9 ? clamp((b * f - c * e) / n) : 0; t = (b * s + f) / e; if (t < 0) { t = 0; s = clamp(-c / a); } else if (t > 1) { t = 1; s = clamp((b - c) / a); } }
  }
  return Math.hypot(...r.map((v, i) => v + d1[i] * s - d2[i] * t));
}

/** 붐의 두 끝(모델 좌표). */
export function boomLine(crane: Crane, at: readonly number[], length: number, azimuth: number, angle: number): [Vec3, Vec3] {
  const c = Math.cos(rad(azimuth)), s = Math.sin(rad(azimuth)), end = headAt(crane, length, angle), { pivot } = crane.boom;
  return [[at[0] + pivot[0] * c, at[1] + pivot[0] * s, at[2] + pivot[2]], [at[0] + end.radius * c, at[1] + end.radius * s, at[2] + end.height]];
}

/** 부재가 지나는 자리에서 가장 높은 곳. */
export function sweep(frames: readonly Frame[], job: Job, ground: Ground): { z: number; cell: number } {
  const [L] = job.size, { map } = ground, reach = Math.max(1, Math.ceil(L / 2 / Math.max(0.75, map.cell)));
  let z = -Infinity, cell = -1;
  for (const f of frames) {
    const c = Math.cos(rad(f.turn)), s = Math.sin(rad(f.turn));
    for (let i = -reach; i <= reach; i++) { const k = cellAt(map, f.cx + ((L / 2) * i * c) / reach, f.cy + ((L / 2) * i * s) / reach); if (k >= 0 && ground.load.z[k] > z) { z = ground.load.z[k]; cell = ground.load.at[k]; } }
  }
  return { z, cell };
}

/** 한 길을 따라가며 하중·붐·부재·높이·전선을 잰다. 붐이 설 수 없는 반경을 지나면 null. */
export function follow(crane: Crane, stand: Stand, job: Job, order: Order, frames: Frame[], ground: Ground, limits: Limits, over = sweep(frames, job, ground)): Route | null {
  const { map } = ground, [x0, y0, z0] = stand.at, [L, W, H] = job.size, need = needOf(job), col = crane.chart.columns[stand.length];
  const { pivot, size, head, hookMin } = crane.boom, along = head[stand.length][0], angles: number[] = [];
  for (const f of frames) { const a = angleFor(crane, stand.length, f.radius); if (a === null) return null; angles.push(a); }
  const travel = Math.max(over.z === -Infinity ? -Infinity : over.z + limits.over, job.pick.at[2], job.place.at[2]), hook = travel + H + job.sling, top = travel + H;
  let boom = Infinity, boomCell = -1, loadBoom = Infinity, room = Infinity, line: Route['line'] = null, load: Route['load'] = { use: 0, radius: frames[0].radius, can: null };
  const near = (p1: readonly number[], q1: readonly number[]) => { for (const l of job.lines ?? []) { const gap = segmentGap(p1, q1, l.a, l.b), want = lineGap(l.kv); if (!line || gap - want < line.gap - line.need) line = { gap, need: want }; } };
  frames.forEach((f, i) => {
    const can = ratedAt(col, f.radius), use = can === null ? null : need / can;
    // 하중표는 단계 값이라 같은 부하율이 이어진다 — 그 가운데 가장 먼 반경을 적는다.
    if (load.use !== null && (use === null || use > load.use || (use === load.use && f.radius > load.radius))) load = { use, radius: f.radius, can };
    const angle = angles[i], c = Math.cos(rad(angle)), t = Math.tan(rad(Math.min(angle, 89.5))), ux = Math.cos(rad(f.azimuth)), uy = Math.sin(rad(f.azimuth)), end = headAt(crane, stand.length, angle);
    room = Math.min(room, z0 + end.height - hookMin - hook);
    // 붐: 축에서 끝까지(도르래 1 m 더), 그 아래 가장 높은 곳까지의 직각 거리.
    const span = along * c, n = Math.max(2, Math.ceil(span / Math.max(1, map.cell * 2)));
    for (let k = 0; k <= n + 1; k++) {
      const d = k > n ? span + c : (span * k) / n, r = pivot[0] + d, cell = cellAt(map, x0 + r * ux, y0 + r * uy);
      // 크레인이 선 바닥 높이의 것(땅·자기 차체 밑)은 붐에 닿을 수 없다.
      if (cell < 0 || !(ground.boom.z[cell] > z0 + 1)) continue;
      const gap = (z0 + pivot[2] + d * t - ground.boom.z[cell]) * c - size.down;
      if (gap < boom) { boom = gap; boomCell = ground.boom.at[cell]; }
    }
    // 부재: 훅에서 크레인 쪽으로 튀어나온 만큼 들어가 본 붐 밑면.
    const hx = x0 + f.radius * ux, hy = y0 + f.radius * uy, inward = Math.min(exit(f.cx, f.cy, f.turn, L, W, hx, hy, f.azimuth + 180) + BOOM_SIDE / 2, end.radius - pivot[0]);
    loadBoom = Math.min(loadBoom, (z0 + pivot[2] + (end.radius - inward - pivot[0]) * t - top) * c - size.down);
    if (job.lines?.length) {
      near(...boomLine(crane, stand.at, stand.length, f.azimuth, angle));
      near([hx, hy, z0 + end.height], [hx, hy, hook]);
      const dx = (L / 2) * Math.cos(rad(f.turn)), dy = (L / 2) * Math.sin(rad(f.turn));
      near([f.cx - dx, f.cy - dy, top], [f.cx + dx, f.cy + dy, top]); near([f.cx - dx, f.cy - dy, travel], [f.cx + dx, f.cy + dy, travel]);
    }
  });
  return { order, frames, angles, travel, load, boom: { gap: boom, cell: boomCell }, loadBoom, room, over, line };
}

/** 이 길로 되는가 — 하중·붐·높이·부재·전선이 모두 기준 안. */
export const routeClear = (r: Route, limits: Limits): boolean => r.load.use !== null && r.load.use <= limits.use && r.room >= 0 && r.boom.gap >= limits.boom && r.loadBoom >= limits.boom / 2 && (!r.line || r.line.gap >= r.line.need);
/** 얼마나 여유 있는가(음수면 모자람) — 안 되는 길끼리 견줄 때. */
const slack = (r: Route, limits: Limits): number => Math.min(r.load.use === null ? -9 : (limits.use - r.load.use) * 5, r.room, r.boom.gap - limits.boom, r.loadBoom - limits.boom / 2, r.line ? r.line.gap - r.line.need : Infinity);

/** 한 대: 짧게 도는 길부터 여섯 가지(순서 셋 × 방향 둘)를 보고, 되는 첫 길 — 없으면 가장 여유 있는 길. */
export function bestSwing(crane: Crane, stand: Stand, job: Job, ground: Ground, limits: Limits, fine = 3): Route | null {
  const short = norm(bearing(stand.at, job.place.at) - bearing(stand.at, job.pick.at)), long = short > 0 ? short - 360 : short + 360;
  let best: Route | null = null, score = -Infinity;
  for (const swing of [short, long]) for (const order of ['luff', 'swing', 'both'] as const) {
    const r = follow(crane, stand, job, order, swingFrames(stand.at, job, order, swing, fine), ground, limits);
    if (!r) continue;
    if (routeClear(r, limits)) return r;
    const s = slack(r, limits);
    if (s > score) { score = s; best = r; }
  }
  return best;
}

/** 두 대: 부재가 가는 길 셋 가운데. `stands` 의 첫째가 부재의 + 끝, 둘째가 − 끝을 든다. */
export const PAIR_ORDERS = ['both', 'turn', 'move'] as const;
export function pairRoutes(crane: Crane, stands: readonly Stand[], job: Job, order: 'turn' | 'move' | 'both', ground: Ground, limits: Limits, fine = 3): (Route | null)[] {
  let over: Route['over'] | undefined;
  return stands.map((s, i) => { const frames = ledFrames(s.at, job, i ? -1 : 1, order, fine); over ??= sweep(frames, job, ground); return follow(crane, s, job, order, frames, ground, limits, over); });
}

/** 이 자리들로 옮기는 가장 좋은 길 — 크레인마다 하나. */
export function routesFor(crane: Crane, plan: Job & { stands: readonly Stand[] }, ground: Ground, limits: Limits, fine = 2): (Route | null)[] {
  if (!pairOf(plan) || plan.stands.length < 2) return plan.stands.map((s) => bestSwing(crane, s, plan, ground, limits, fine));
  let best: (Route | null)[] | null = null, score = -Infinity;
  for (const order of PAIR_ORDERS) {
    const r = pairRoutes(crane, plan.stands, plan, order, ground, limits, fine), s = Math.min(...r.map((x) => (x ? slack(x, limits) : -99)));
    if (r.every((x) => x && routeClear(x, limits))) return r;
    if (s > score || !best) { score = s; best = r; }
  }
  return best!;
}

export type Grade = 'ok' | 'warn' | 'no';
export type CheckKey = 'load' | 'cover' | 'room' | 'boom' | 'loadBoom' | 'near' | 'level' | 'body' | 'tail' | 'line' | 'pair';
export interface Check {
  key: CheckKey;
  grade: Grade;
  /** 값 하나로 줄인 것(화면·계획서에 그대로). */
  value: string;
  note?: string;
  /** 걸리는 곳의 칸(높이 지도) — 화면에서 짚어 보인다. */
  cell?: number;
  /** 두 대일 때 어느 크레인의 값인지(1·2). */
  who?: number;
}
export const CHECK_NAME: Record<CheckKey, string> = {
  load: '부하율', cover: '상부 지장물', room: '양정', boom: '붐–구조물 이격', loadBoom: '붐–인양물 이격', near: '차체–인양물 이격', level: '아웃트리거부 지반 고저차', body: '설치부 지장물', tail: '후방 선회반경', line: '가공전선 이격', pair: '크레인 상호 이격',
};
const RANK: Record<Grade, number> = { ok: 0, warn: 1, no: 2 };
const m1 = (v: number) => `${v.toFixed(v > 0 && v < 0.1 ? 2 : 1)} m`;

/** 받침 자리: 네 곳의 높이와 크레인을 세울 높이(가장 높은 곳에 맞춰 수평을 잡는다). */
export function footing(crane: Crane, x: number, y: number, turn: number, map: HeightMap): { z: number; spread: number; feet: Vec3[] } | null {
  const c = Math.cos(rad(turn)), s = Math.sin(rad(turn));
  const feet = (crane.feet ?? []).map((f): Vec3 => { const px = x + f.x * c - f.y * s, py = y + f.x * s + f.y * c; return [px, py, restingAt(map, px, py, Math.max(f.d / 2, map.cell))]; });
  if (!feet.length || feet.some((f) => Number.isNaN(f[2]))) return null;
  const z = feet.map((f) => f[2]), top = Math.max(...z);
  return { z: top, spread: top - Math.min(...z), feet };
}

/** 차체가 앉을 자리에 솟은 것(바닥에서 0.4 m 넘게). */
export function blocked(crane: Crane, x: number, y: number, z: number, turn: number, map: HeightMap): { z: number; cell: number } | null {
  const c = Math.cos(rad(turn)), s = Math.sin(rad(turn)), { lo, hi } = crane.body, step = Math.max(map.cell, 0.4);
  let worst: { z: number; cell: number } | null = null;
  for (let a = lo[0]; a <= hi[0] + 1e-6; a += step) for (let b = lo[1]; b <= hi[1] + 1e-6; b += step) {
    const k = cellAt(map, x + a * c - b * s, y + a * s + b * c);
    if (k >= 0 && map.z[k] > z + 0.4 && (!worst || map.z[k] > worst.z)) worst = { z: map.z[k], cell: k };
  }
  return worst;
}

/** 들거나 놓을 자리를 위에서 덮은 것(부재 윗면보다 0.3 m 넘게 높은 곳 가운데 가장 높은 것). 가장자리에 걸친 것은 빼고 본다. */
export function covered(map: HeightMap, spot: Spot, size: Vec3): { z: number; cell: number } | null {
  const c = Math.cos(rad(spot.turn)), s = Math.sin(rad(spot.turn)), a = Math.max(0, size[0] / 2 - 0.5), b = Math.max(0, size[1] / 2 - 0.3), step = Math.max(map.cell, 0.3), top = spot.at[2] + size[2] + 0.3;
  let worst: { z: number; cell: number } | null = null;
  for (let u = -a; u <= a + 1e-6; u += step) for (let v = -b; v <= b + 1e-6; v += step) {
    const k = cellAt(map, spot.at[0] + u * c - v * s, spot.at[1] + u * s + v * c);
    if (k >= 0 && map.z[k] > top && (!worst || map.z[k] > worst.z)) worst = { z: map.z[k], cell: k };
  }
  return worst;
}

/** 무게추가 도는 자리(선회하는 동안 붐 반대쪽)에서 무게추 높이까지 솟은 것과의 여유. `level` 은 칸의 높이. */
function tailRoom(crane: Crane, stand: Stand, route: Route, map: HeightMap, level: (cell: number) => number): { gap: number; cell: number } | null {
  const tail = crane.tail ?? 0;
  let best: { gap: number; cell: number } | null = null, before = Infinity;
  for (const f of route.frames) {
    if (Math.abs(f.azimuth - before) < 5) continue;
    before = f.azimuth;
    for (const off of [-20, 0, 20]) {
      const a = rad(f.azimuth + 180 + off);
      for (let r = Math.max(1.5, tail - 1.5); r <= tail + 1.5; r += Math.max(map.cell, 0.25)) {
        const k = cellAt(map, stand.at[0] + r * Math.cos(a), stand.at[1] + r * Math.sin(a));
        if (k >= 0 && level(k) > stand.at[2] + 1 && (!best || r - tail < best.gap)) { best = { gap: r - tail, cell: k }; break; }
      }
    }
  }
  return best;
}

/** 두 크레인: 붐끼리, 바닥에서(무게추 도는 원·차체·받침) 가장 가까울 때. */
export function pairGap(crane: Crane, stands: readonly Stand[], routes: readonly (Route | null)[]): { boom: number; tail: number } {
  const [a, b] = stands, [ra, rb] = routes, onGround = (s: Stand) => groundRects(crane, s.at[0], s.at[1], s.turn);
  const tail = Math.min(flat(a.at, b.at) - 2 * (crane.tail ?? 0), ...onGround(a).flatMap((p) => onGround(b).map((q) => boxGap(p, q))));
  let boom = Infinity;
  if (ra && rb) for (let i = 0; i < Math.min(ra.frames.length, rb.frames.length); i++) boom = Math.min(boom, segmentGap(...boomLine(crane, a.at, a.length, ra.frames[i].azimuth, ra.angles[i]), ...boomLine(crane, b.at, b.length, rb.frames[i].azimuth, rb.angles[i])));
  return { boom, tail };
}

/** 검토 하나의 결과: 항목들, 크레인마다의 길, 가장 큰 부하율(정격 밖이면 null). */
export interface Review { checks: Check[]; routes: (Route | null)[]; use: number | null }

/**
 * 모든 검토. `nameOf` 는 걸리는 객체의 이름, `earlier` 는 먼저 거치한 인양 부재(장비 기준)와 그 밑면 높이. 두 대면 항목마다 더 나쁜 크레인의 값.
 * 크레인은 그 부재들보다 먼저 서 있었으므로 받침 자리와 차체 자리는 얹기 전의 지반(ground.base)으로 본다.
 */
export function checkLift(crane: Crane, plan: LiftPlan, ground: Ground, limits: Limits, nameOf: (id: number) => string, earlier?: ReadonlyMap<number, number>): Review {
  const { map } = ground, soil = ground.base ?? map, need = needOf(plan), routes = routesFor(crane, plan, ground, limits), found: Check[] = [], two = plan.stands.length > 1;
  const at = (cell: number) => (cell < 0 ? '' : map.id[cell] ? nameOf(map.id[cell]) : '지형');
  const by = (gap: number, limit: number): Grade => (gap < limit / 2 ? 'no' : gap < limit ? 'warn' : 'ok');
  let use: number | null = 0;
  for (const [spot, name] of [[plan.place, '거치'], [plan.pick, '인양']] as const) {
    const c = covered(map, spot, plan.size);
    if (c) found.push(map.id[c.cell] ? { key: 'cover', grade: 'no', value: `${name} 위치 상부`, note: earlier?.has(map.id[c.cell]) ? `${at(c.cell)} — 먼저 거치한 부재입니다. 인양 순서를 변경하세요.` : `${at(c.cell)} — 미시공 부재이면 3D에서 선택해 숨기세요(H).`, cell: c.cell } : { key: 'cover', grade: 'warn', value: `${name} 위치가 지반 하부`, note: '터파기 완료 후 거치하는 조건으로 검토합니다.', cell: c.cell });
  }
  if (!found.length) found.push({ key: 'cover', grade: 'ok', value: '없음' });
  plan.stands.forEach((stand, i) => {
    const add = (c: Check) => found.push(two ? { ...c, who: i + 1 } : c), route = routes[i], col = crane.chart.columns[stand.length];
    if (!route || route.load.use === null || route.load.can === null) {
      const r = route ? route.load.radius : Math.max(flat(stand.at, plan.pick.at), flat(stand.at, plan.place.at));
      use = null;
      add({ key: 'load', grade: 'no', value: '정격 범위 밖', note: `붐 길이 ${m1(col.length)}, 작업반경 ${m1(r)} — ${r < col.radii[0] ? '최소 작업반경 미만입니다. 붐 길이를 줄이거나 크레인을 후퇴 배치하세요.' : '최대 작업반경을 초과합니다. 붐 길이를 늘리거나 크레인을 근접 배치하세요.'}` });
    } else {
      const u = route.load.use;
      if (use !== null) use = Math.max(use, u);
      add({ key: 'load', grade: u > 1 ? 'no' : u > limits.use ? 'warn' : 'ok', value: `${Math.round(u * 100)} %`, note: `총 인양하중 ${need.toFixed(1)} t / 정격총하중 ${route.load.can.toFixed(1)} t (작업반경 ${m1(route.load.radius)})${u > 1 ? ' — 정격총하중 초과' : u > limits.use ? ` — 기준 ${Math.round(limits.use * 100)} % 초과` : ''}` });
    }
    if (route) {
      add({ key: 'room', grade: route.room < 0 ? 'no' : route.room < 0.5 ? 'warn' : 'ok', value: route.room < 0 ? `${m1(-route.room)} 부족` : `여유 ${m1(route.room)}`, note: `부재 하단 기준 인양 높이 ${m1(Math.max(0, route.travel - plan.pick.at[2]))}${route.over.cell >= 0 && map.id[route.over.cell] ? ` (${at(route.over.cell)} 상부 통과)` : ''}`, cell: route.over.cell });
      if (route.boom.gap === Infinity) add({ key: 'boom', grade: 'ok', value: '간섭 없음' });
      else add({ key: 'boom', grade: by(route.boom.gap, limits.boom), value: route.boom.gap < 0 ? '간섭' : `최소 ${m1(route.boom.gap)}`, note: at(route.boom.cell) || undefined, cell: route.boom.cell });
      add({ key: 'loadBoom', grade: by(route.loadBoom, limits.boom / 2), value: route.loadBoom < 0 ? '간섭' : `최소 ${m1(route.loadBoom)}`, note: route.loadBoom < limits.boom / 2 ? '붐 길이를 늘리거나 부재 방향을 조정하세요.' : undefined });
      if (route.line) add({ key: 'line', grade: route.line.gap < route.line.need ? 'no' : route.line.gap < route.line.need + 1 ? 'warn' : 'ok', value: `최소 ${m1(route.line.gap)} (기준 ${m1(route.line.need)})` });
    }
    // 인양 위치(와 지반 가까운 거치 위치)의 부재가 차체·아웃트리거·카운터웨이트와 간섭하나.
    const close = lowSpots(plan, stand.at[2]).map((s) => ({ s, ...yardGap(crane, plan, stand.at[0], stand.at[1], stand.turn, s, stand.at[2]) })).sort((a, b) => a.gap - b.gap)[0];
    if (close) add({ key: 'near', grade: close.gap < 0 ? 'no' : close.gap < 0.5 ? 'warn' : 'ok', value: close.gap < 0 ? '간섭' : `최소 ${m1(close.gap)}`, note: `${close.s === plan.place ? '거치 위치, ' : ''}${close.tail ? '카운터웨이트 기준' : '차체·아웃트리거 기준'}` });
    const base = footing(crane, stand.at[0], stand.at[1], stand.turn, soil);
    if (!base) add({ key: 'level', grade: 'no', value: '지지 지반 없음' });
    else add({ key: 'level', grade: base.spread > LEVEL_MAX ? 'no' : base.spread > LEVEL_OK ? 'warn' : 'ok', value: `${base.spread.toFixed(2)} m`, note: base.spread > LEVEL_OK ? '지반을 정지하거나 깔판·깔목으로 수평을 확보하세요.' : undefined });
    const bump = blocked(crane, stand.at[0], stand.at[1], stand.at[2], stand.turn, soil);
    add(bump ? { key: 'body', grade: 'no', value: `높이 ${m1(bump.z - stand.at[2])}`, note: soil.id[bump.cell] ? nameOf(soil.id[bump.cell]) : '지형', cell: bump.cell } : { key: 'body', grade: 'ok', value: '없음' });
    if (route && crane.tail) {
      // 머리 위로 지나는 먼저 거치한 부재는 무게추와 닿지 않는다.
      const t = tailRoom(crane, stand, route, map, (k) => ((earlier?.get(map.id[k]) ?? -Infinity) > stand.at[2] + crane.body.hi[2] ? soil.z[k] : map.z[k]));
      add(!t ? { key: 'tail', grade: 'ok', value: '간섭 없음', note: `카운터웨이트 선회반경 ${m1(crane.tail)}` } : { key: 'tail', grade: t.gap < 0 ? 'no' : t.gap < 0.5 ? 'warn' : 'ok', value: t.gap < 0 ? '간섭' : `최소 ${m1(t.gap)}`, note: at(t.cell), cell: t.cell });
    }
  });
  if (two) { const g = pairGap(crane, plan.stands, routes), v = Math.min(g.boom, g.tail); found.push({ key: 'pair', grade: g.tail < 0 || g.boom < PAIR_GAP / 2 ? 'no' : g.boom < PAIR_GAP || g.tail < 1 ? 'warn' : 'ok', value: `최소 ${m1(Math.max(0, v))}`, note: g.tail < g.boom ? '하부(카운터웨이트·차체·아웃트리거) 기준' : '붐 기준' }); }
  // 항목마다 가장 나쁜 것 하나.
  const checks: Check[] = [];
  for (const key of Object.keys(CHECK_NAME) as CheckKey[]) {
    const all = found.filter((c) => c.key === key);
    if (all.length) checks.push(all.reduce((a, b) => (RANK[b.grade] > RANK[a.grade] || (b.grade === a.grade && key === 'load' && parseInt(b.value) > parseInt(a.value)) ? b : a)));
  }
  return { checks, routes, use };
}

/** 가장 나쁜 판정. */
export const worst = (checks: readonly Check[]): Grade => (checks.some((c) => c.grade === 'no') ? 'no' : checks.some((c) => c.grade === 'warn') ? 'warn' : 'ok');
/** 판정 사유 한 줄 — 가장 불리한 항목(모두 적합이면 빈 글). */
export function reason(checks: readonly Check[]): string {
  const g = worst(checks), off = g === 'ok' ? [] : checks.filter((c) => c.grade === g), c = off[0];
  return c ? `${CHECK_NAME[c.key]}${c.who ? `(${c.who}호기)` : ''} ${c.value}${off.length > 1 ? ` 외 ${off.length - 1}건` : ''}` : '';
}

/** 재생 한 때: 부재 밑면 가운데·방향, 크레인마다 훅 방향·반경·붐 각도, 훅 높이. */
export interface Moment { phase: 'up' | 'move' | 'down'; load: Vec3; turn: number; hook: number; cranes: { azimuth: number; radius: number; angle: number }[] }

/** 재생: 들어 올리고(0.25 m/s) → 옮기고(선회 3°/s·기복 0.4 m/s) → 내린다(0.2 m/s). 0..1 의 때에 맞는 모습. */
export function timeline(crane: Crane, plan: LiftPlan, routes: readonly (Route | null)[]): { at: (t: number) => Moment; seconds: number; marks: { up: number; down: number } } | null {
  if (!routes.length || routes.some((r) => !r)) return null;
  const all = routes as Route[], n = all[0].frames.length, travel = Math.max(...all.map((r) => r.travel)), H = plan.size[2] + plan.sling;
  const up = Math.max(0.5, travel - plan.pick.at[2]) / 0.25, down = Math.max(0.5, travel - plan.place.at[2]) / 0.2, clock = [0];
  for (let i = 1; i < n; i++) clock.push(clock[i - 1] + Math.max(0.01, ...all.map((r) => Math.max(Math.abs(r.frames[i].azimuth - r.frames[i - 1].azimuth) / 3, Math.abs(r.frames[i].radius - r.frames[i - 1].radius) / 0.4)), ...(all.length > 1 ? [flat([all[0].frames[i].cx, all[0].frames[i].cy], [all[0].frames[i - 1].cx, all[0].frames[i - 1].cy]) / 0.3] : [])));
  const total = up + clock[n - 1] + down;
  const show = (i: number, u: number, z: number, phase: Moment['phase']): Moment => {
    const j = Math.min(n - 1, i + 1), cranes = all.map((r, k) => {
      const a = r.frames[i], b = r.frames[j], radius = lerp(a.radius, b.radius, u);
      return { azimuth: lerp(a.azimuth, b.azimuth, u), radius, angle: angleFor(crane, plan.stands[k].length, radius) ?? r.angles[i] };
    });
    const a = all[0].frames[i], b = all[0].frames[j], one = all.length === 1, at = plan.stands[0].at, c0 = cranes[0];
    // 한 대면 부재는 원호 위(각과 반경에서), 두 대면 곧은 길 위.
    const load: Vec3 = one ? [at[0] + c0.radius * Math.cos(rad(c0.azimuth)), at[1] + c0.radius * Math.sin(rad(c0.azimuth)), z] : [lerp(a.cx, b.cx, u), lerp(a.cy, b.cy, u), z];
    return { phase, load, turn: lerp(a.turn, b.turn, u), hook: z + H, cranes };
  };
  return {
    seconds: total,
    marks: { up: up / total, down: 1 - down / total },
    at: (t) => {
      const time = Math.min(1, Math.max(0, t)) * total;
      if (time <= up) return show(0, 0, lerp(plan.pick.at[2], travel, time / up), 'up');
      const w = time - up;
      if (w >= clock[n - 1]) return show(n - 1, 0, lerp(travel, plan.place.at[2], Math.min(1, (w - clock[n - 1]) / down)), 'down');
      let i = 0;
      while (clock[i + 1] < w) i++;
      return show(i, (w - clock[i]) / (clock[i + 1] - clock[i]), travel, 'move');
    },
  };
}

/** 달기 높이 어림: 한 대는 부재 길이의 네 점 달기(와이어 60°) 1.5~8 m, 두 대는 끝마다 곧게 2 m. */
export const slingFor = (length: number, pair: boolean): number => (pair ? 2 : Math.round(Math.min(8, Math.max(1.5, (length / 4) * Math.tan(rad(60)))) * 10) / 10);

/** 걸리는 칸 가까이 가장 높은 곳(표시할 자리). */
export const spotOf = (map: HeightMap, cell: number): Vec3 | null => {
  if (cell < 0) return null;
  const x = map.x0 + ((cell % map.w) + 0.5) * map.cell, y = map.y0 + (Math.floor(cell / map.w) + 0.5) * map.cell, h = highestIn(map, x, y, map.cell);
  return h ? [x, y, h.z] : null;
};
