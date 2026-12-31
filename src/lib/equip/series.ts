/**
 * 장비 기준 양중(D59) — 크레인을 한 위치에 고정하고 부재 여러 개를 순서대로 인양한다. 순수 계산(tests/equip.test.mjs).
 * 부재 하나의 검토는 lift.ts 그대로다. 여기는 그 사이의 일이다: 먼저 거치한 부재를 지형에 얹고, 모든 부재에 맞는 붐 길이와 인양 위치를 찾고,
 * 같은 위치에서 기종을 견주고, 차례로 재생한다. 부재 기준은 부재가 하나뿐인 같은 계산이다.
 */
import { farthest, ratedAt } from './chart';
import { cellAt, drivable, type HeightMap, type Layer } from './heights';
import { LEVEL_OK, blocked, boxGap, checkLift, flat, footing, groundOf, halfTurn, loadReach, needOf, norm, pairOf, pickRect, worst, yardGap, type CheckKey, type Grade, type Ground, type Job, type Limits, type LiftPlan, type Review, type Spot, type Stand } from './lift';
import type { Crane } from './machines';
import { topOf } from './member';
import { angleFor, headAt, rad } from './rig';
import { hooksOf, type Why } from './suggest';

/** 먼저 거치한 부재: 객체 번호, 가장 낮은 밑면 높이, 높이 지도의 칸마다의 윗면(높은 칸부터). */
export interface Placed { id: number; low: number; top: readonly (readonly [cell: number, z: number])[] }
export function placedOf(id: number, points: ArrayLike<number>, map: HeightMap): Placed {
  let low = Infinity;
  for (let i = 2; i < points.length; i += 3) low = Math.min(low, points[i]);
  return { id, low, top: [...topOf(points, map)].sort((a, b) => b[1] - a[1]) };
}

/** 부재를 얹은 새 지도. */
export function mapWith(map: HeightMap, placed: readonly Placed[]): HeightMap {
  if (!placed.length) return map;
  const out = { ...map, z: map.z.slice(), id: map.id.slice() };
  for (const p of placed) for (const [k, z] of p.top) if (!(out.z[k] >= z)) { out.z[k] = z; out.id[k] = p.id; }
  return out;
}

/** 지도와 넓힌 겹에 부재 하나를 얹고, 되돌리는 함수를 준다 — 크레인을 끄는 동안 부재마다 지도를 통째로 다시 넓히지 않게. */
function lay(map: HeightMap, layers: readonly Layer[], { id, top }: Placed): () => void {
  const was: [number, number, number][] = [], undo = layers.map((): number[] => []);
  for (const [k, z] of top) {
    if (map.z[k] >= z) continue;
    was.push([k, map.z[k], map.id[k]]);
    map.z[k] = z; map.id[k] = id;
    const i = k % map.w, j = (k - i) / map.w;
    layers.forEach(({ z: zs, at, n }, l) => {
      for (let b = Math.max(0, j - n); b <= Math.min(map.h - 1, j + n); b++) for (let c = b * map.w + Math.max(0, i - n); c <= b * map.w + Math.min(map.w - 1, i + n); c++) {
        if (zs[c] >= z) continue;
        undo[l].push(c, zs[c], at[c]);
        zs[c] = z; at[c] = k;
      }
    });
  }
  return () => {
    layers.forEach(({ z: zs, at }, l) => { for (let u = undo[l].length - 3; u >= 0; u -= 3) { zs[undo[l][u]] = undo[l][u + 1]; at[undo[l][u]] = undo[l][u + 2]; } });
    for (const [k, z, d] of was) { map.z[k] = z; map.id[k] = d; }
  };
}

/** 한 지형 위의 인양 순서. */
export interface Site {
  /** 부재마다의 지형(인양 부재는 모두 빼고 본 것). 폭이 같으면 같은 것을 쓴다. */
  grounds: Ground[];
  /** 순서대로 검토한다 — 앞 순서의 부재는 거치된 것으로 본다. 계획이 없는 부재(중량 미입력)는 null. */
  review(crane: Crane, plans: readonly (LiftPlan | null)[], limits: Limits, nameOf: (id: number) => string): (Review | null)[];
  /** k 번째 부재를 인양할 때의 지도. */
  mapAt(k: number): HeightMap;
}
export function siteOf(map: HeightMap, lifts: readonly { width: number; placed: Placed | null }[]): Site {
  // 얹었다 되돌리는 것은 따로 둔 지도에 — 받은 지도는 그대로 크레인이 선 지반이다.
  const byReach = new Map<number, Ground>(), work: HeightMap = { ...map, z: map.z.slice(), id: map.id.slice() };
  let boom: Layer | undefined;
  const grounds = lifts.map(({ width }) => {
    const key = Math.round(loadReach(width) / map.cell);
    let g = byReach.get(key);
    if (!g) { byReach.set(key, g = { ...groundOf(map, width, boom), map: work, base: map }); boom = g.boom; }
    return g;
  });
  const layers = [...(boom ? [boom] : []), ...[...byReach.values()].map((g) => g.load)];
  return {
    grounds,
    review(crane, plans, limits, nameOf) {
      const undo: (() => void)[] = [], earlier = new Map<number, number>();
      try {
        return plans.map((p, k) => {
          const r = p ? checkLift(crane, p, grounds[k], limits, nameOf, earlier) : null, { placed } = lifts[k];
          if (placed && k < plans.length - 1) { undo.push(lay(work, layers, placed)); earlier.set(placed.id, placed.low); }
          return r;
        });
      } finally { for (const u of undo.reverse()) u(); }
    },
    mapAt: (k) => mapWith(map, lifts.slice(0, k).flatMap((l) => l.placed ?? [])),
  };
}

const RANK: Record<Grade, number> = { ok: 0, warn: 1, no: 2 };
/** 가장 불리한 부재: 판정이 나쁜 것, 같으면 부하율이 큰 것(정격 밖이 가장 크다). 검토한 부재가 없으면 0. */
export const governing = (reviews: readonly (Review | null)[]): number => reviews.reduce((b, r, i) => {
  const a = reviews[b];
  if (!r || (a && b === i)) return b;
  if (!a) return i;
  const d = RANK[worst(r.checks)] - RANK[worst(a.checks)];
  return d > 0 || (d === 0 && (r.use ?? Infinity) > (a.use ?? Infinity)) ? i : b;
}, 0);
/** 전체 판정: 가장 나쁜 부재의 것. 하나도 없으면 null. */
export const overall = (reviews: readonly (Review | null)[]): Grade | null => { const done = reviews.filter((r): r is Review => !!r); return done.length ? worst(done.flatMap((r) => r.checks)) : null; };

/** 추천 위치를 고를 때의 감점(suggest 의 check): 부적합이 있으면 Infinity, 아니면 주의 항목 수 — 지반 고저차는 자리 순위에 이미 들어 있어 빼고. */
export const faults = (reviews: readonly (Review | null)[]): number => { const all = reviews.flatMap((r) => r?.checks ?? []); return !all.length || worst(all) === 'no' ? Infinity : all.filter((c) => c.grade === 'warn' && c.key !== 'level').length; };

/** 2대: 1호기가 가까운 쪽 끝을 들도록 부재의 앞뒤를 정한다(부재 방향은 앞뒤가 없다). 인양할 때의 방향도 거치할 때와 이어지게 맞춘다. */
export function facing<J extends Job>(job: J, stands: readonly Stand[]): J {
  if (!pairOf(job) || stands.length < 2) return job;
  const pick: Spot = { at: job.pick.at, turn: norm(job.place.turn - halfTurn(job.place.turn - job.pick.turn)) }, way = (a: 1 | -1) => { const h = [hooksOf({ ...job, pick }, a), hooksOf({ ...job, pick }, a === 1 ? -1 : 1)]; return h.reduce((s, e, i) => s + flat(stands[i].at, e.place) + flat(stands[i].at, e.pick), 0); };
  if (way(1) <= way(-1)) return { ...job, pick };
  const back = (s: Spot): Spot => ({ at: s.at, turn: norm(s.turn + 180) });
  return { ...job, pick: back(pick), place: back(job.place) };
}

const sideOf = (job: Job, i: number): 1 | -1 | undefined => (pairOf(job) ? (i ? -1 : 1) : undefined);
/** 크레인마다 인양할 때와 거치할 때의 작업반경 m. */
export const radiiOf = (plan: Job & { stands: readonly Stand[] }): { pick: number; place: number }[] => plan.stands.map((s, i) => { const h = hooksOf(plan, sideOf(plan, i)); return { pick: flat(s.at, h.pick), place: flat(s.at, h.place) }; });
/** 인양·거치하는 두 순간만 본 여유: 부하율(정격 밖이면 Infinity)과 모자란 양정 m(음수면 남음). */
function ends(crane: Crane, length: number, job: Job, stand: Stand, side: 1 | -1 | undefined, limits: Limits): { use: number; short: number } {
  const { pick, place } = hooksOf(job, side), need = needOf(job), tall = job.size[2] + job.sling;
  let use = 0, short = -Infinity;
  for (const [hook, z] of [[pick, job.pick.at[2]], [place, job.place.at[2] + limits.over]] as const) {
    const r = flat(stand.at, hook), can = ratedAt(crane.chart.columns[length], r), angle = angleFor(crane, length, r);
    if (can === null || angle === null) return { use: Infinity, short: 0 };
    use = Math.max(use, need / can);
    short = Math.max(short, z + tall - (stand.at[2] + headAt(crane, length, angle).height - crane.boom.hookMin));
  }
  return { use, short };
}

/**
 * 붐 길이마다의 검토 결과(부재 순서대로)를 견준 값(낮을수록 좋다): 부적합 항목 수, 주의인 부재 수, 그다음 부하율의 합.
 * 어느 길이로도 못 드는 부재와, 어느 길이로도 풀리지 않는 부적합(설치부 지장물 등)은 넣지 않는다 — 그것 때문에 나머지를 고르지 못하게 되지 않도록.
 */
function demerits(all: readonly (readonly (Review | null)[])[]): number[] {
  const no = (r: Review | null, key: CheckKey) => !!r?.checks.some((c) => c.grade === 'no' && c.key === key), always = (k: number, key: CheckKey) => all.every((one) => no(one[k], key));
  return all.map((one) => one.reduce((s, r, k) => (!r || always(k, 'load') ? s : s + r.checks.filter((c) => c.grade === 'no' && !always(k, c.key)).length * 1000 + (r.checks.some((c) => c.grade === 'warn') ? 30 : 0) + Math.min(r.use ?? 9, 9)), 0));
}

/**
 * 붐 길이 자동: 이 위치의 크레인으로 모든 부재를 인양할 수 있는 가장 짧은 길이(번호). 두 순간의 부하율·양정으로 추린 뒤 `review` 로 전체를 검토해
 * 처음 통과하는 것을 쓰고, 없으면 가장 덜 나쁜 것. 어느 길이로도 안 되는 부재(너무 멀거나 무거움)는 빼고 고른다 — 그 부재 때문에 나머지가 나빠지지 않게.
 */
export function fitLengths(crane: Crane, jobs: readonly Job[], stands: readonly Stand[], limits: Limits, review: (lengths: number[]) => readonly (Review | null)[], most = 5): number[] {
  const lists = stands.map((s, k) => {
    // 부재 × 붐 길이: 모자란 만큼(0 이면 됨).
    const lack = jobs.map((job) => crane.boom.lengths.map((_, i) => { const e = ends(crane, i, job, s, sideOf(job, k), limits); return (e.use === Infinity ? 100 : Math.max(0, e.use - limits.use) * 10) + Math.max(0, e.short); })), can = lack.filter((l) => l.some((v) => v === 0));
    const miss = crane.boom.lengths.map((_, i) => (can.length ? can.filter((l) => l[i] > 0).length * 1000 : 0) + (can.length ? can : lack).reduce((v, l) => v + l[i], 0)), low = Math.min(...miss);
    return miss.flatMap((v, i) => (v <= low + 0.01 ? [i] : [])).slice(0, most);
  });
  const tried: { lengths: number[]; r: readonly (Review | null)[] }[] = [];
  for (let j = 0; j < Math.max(...lists.map((l) => l.length)); j++) {
    const lengths = lists.map((l) => l[Math.min(j, l.length - 1)]), r = review(lengths);
    if (overall(r) === 'ok') return lengths;
    tried.push({ lengths, r });
  }
  const v = demerits(tried.map((x) => x.r));
  return tried[v.indexOf(Math.min(...v))].lengths;
}

/** 같은 위치에 이 기종을 설치하면: 가장 불리한 부재의 부하율(가장 유리한 붐 길이로), 안 되면 까닭. 붐 간섭은 보지 않는 비교용. */
export function rateAt(crane: Crane, jobs: readonly Job[], stands: readonly Stand[], limits: Limits): { use: number | null; why: Why | null } {
  let use = 0;
  for (const [k, s] of stands.entries()) {
    const all = crane.boom.lengths.map((_, i) => jobs.map((job) => ends(crane, i, job, s, sideOf(job, k), limits))), top = (e: { use: number }[]) => Math.max(...e.map((x) => x.use));
    const high = all.filter((e) => e.every((x) => x.short <= 0)), best = Math.min(Infinity, ...high.map(top));
    if (best === Infinity) return { use: null, why: all.some((e) => top(e) <= limits.use) ? 'height' : 'load' };
    use = Math.max(use, best);
  }
  return { use, why: use > limits.use ? 'load' : null };
}

/** 이 방향으로 앉을 수 있나: 아웃트리거 자리가 고르고 차체에 걸리는 것이 없다. */
export const sits = (crane: Crane, s: Stand, map: HeightMap): boolean => { const f = footing(crane, s.at[0], s.at[1], s.turn, map); return !!f && f.spread <= LEVEL_OK && !blocked(crane, s.at[0], s.at[1], f.z, s.turn, map); };
/** 크레인을 처음 세울 때의 차체 방향(15° 간격): 아웃트리거 자리가 가장 고르고 차체에 걸리는 것이 없는 쪽(같으면 지금 방향). */
export function headingAt(crane: Crane, x: number, y: number, map: HeightMap, now = 0): number {
  let best = now, low = Infinity;
  for (let i = 0; i < 24; i++) {
    const turn = norm(now + i * 15), f = footing(crane, x, y, turn, map), v = !f ? 99 : f.spread + (blocked(crane, x, y, f.z, turn, map) ? 10 : 0) + i * 1e-3;
    if (v < low) { low = v; best = turn; }
  }
  return best;
}

/**
 * 인양 위치(트레일러) 찾기 — 고정한 크레인 둘레에서 작업반경이 작고 평탄하며 차가 들어갈 수 있고, 크레인·거치 위치와 겹치지 않는 곳.
 * `job` 은 가장 무거운 부재(인양 위치는 아직 없다), `lift` 는 지반에서 부재 밑면까지 m. 좋은 것부터 `verify` 로 확인하고, 통과하는 것이 없으면 가장 좋은 것 —
 * 이 크레인으로 못 드는 무게여도 자리는 정해, 얼마나 모자란지 검토가 말하게 한다.
 */
export function yardBy(map: HeightMap, crane: Crane, stands: readonly Stand[], job: Omit<Job, 'pick'>, lift: number, limits: Limits, verify: (ground: Spot) => boolean = () => true): Spot | null {
  const ok = drivable(map, stands.map((s): [number, number] => [s.at[0], s.at[1]])), [L, W] = job.size, wide = Math.max(W, 3) + 1, arm = job.arm ?? 0;
  const whole = (at: Spot['at'], turn: number): Job => facing({ ...job, pick: { at: [at[0], at[1], at[2] + lift], turn } }, stands), rated = farthest(crane, needOf(whole([0, 0, 0], 0)) / limits.use), most = Math.min(45, farthest(crane, 0)), far = most + arm;
  const cx = stands.reduce((v, s) => v + s.at[0], 0) / stands.length, cy = stands.reduce((v, s) => v + s.at[1], 0) / stands.length, target = { x: job.place.at[0], y: job.place.at[1], turn: job.place.turn, L, W: Math.max(W, 2.6) };
  const turns = [...new Set([job.place.turn, job.place.turn + 90, stands[0].turn].map((t) => Math.round(halfTurn(t))))], all: { v: number; at: Spot }[] = [];
  for (let dy = -far; dy <= far; dy += 2) for (let dx = -far; dx <= far; dx += 2) {
    const x = cx + dx, y = cy + dy, mid = cellAt(map, x, y);
    if (mid < 0 || !ok[mid]) continue;
    for (const turn of turns) {
      const c = Math.cos(rad(turn)), s = Math.sin(rad(turn)), j = whole([x, y, map.z[mid]], turn), radii = stands.map((st, i) => flat(st.at, hooksOf(j, sideOf(j, i)).pick));
      if (radii.some((r) => r > most)) continue;
      if (![-L / 2, L / 2].every((u) => { const k = cellAt(map, x + u * c, y + u * s); return k >= 0 && ok[k]; })) continue;
      let min = Infinity, max = -Infinity;
      for (let u = -L / 2 - 1; u <= L / 2 + 1; u += 1) for (let v = -wide / 2; v <= wide / 2; v += 0.7) { const k = cellAt(map, x + u * c - v * s, y + u * s + v * c), z = k < 0 ? NaN : map.z[k]; min = Math.min(min, z); max = Math.max(max, z); }
      if (!(max - min < 1.2) || stands.some((st) => Math.abs(max - st.at[2]) > 3)) continue;
      const at: Spot = { at: [x, y, max], turn }, k = whole(at.at, turn);
      if (stands.some((st) => yardGap(crane, k, st.at[0], st.at[1], st.turn).gap < 1)) continue;
      const swing = stands.length > 1 ? 0 : Math.abs(norm(Math.atan2(y - cy, x - cx) * (180 / Math.PI) - Math.atan2(target.y - cy, target.x - cx) * (180 / Math.PI)));
      all.push({ v: Math.max(...radii) + (radii.some((r) => r > rated) ? 30 : 0) + (max - min) * 4 + Math.abs(halfTurn(turn - job.place.turn)) * 0.03 + swing * 0.015 + (boxGap(pickRect(k), target) < 1 ? 10 : 0), at });
    }
  }
  all.sort((a, b) => a.v - b.v);
  return all.slice(0, 40).find((a) => verify(a.at))?.at ?? all[0]?.at ?? null;
}

/** 재생 위치: 몇 번째 부재(k)의 어느 때(t) — 0→1 인양·선회·거치, 1→2 빈 훅으로 인양 위치에 복귀. 마지막 부재는 1 에서 끝난다. */
export interface Clock { k: number; t: number }
/** 막대에서 부재 하나의 폭 가운데 인양~거치가 차지하는 몫, 복귀에 걸리는 시간(인양~거치의 몇 배). */
const SET = 0.82, BACK = 0.35;
/** 재생 막대의 자리(0..1). 부재마다 같은 폭. */
export const toBar = ({ k, t }: Clock, n: number): number => (k + (t <= 1 ? t * SET : SET + (t - 1) * (1 - SET))) / (n - 1 + SET);
export function fromBar(v: number, n: number): Clock {
  const x = Math.min(1, Math.max(0, v)) * (n - 1 + SET), k = Math.min(n - 1, Math.floor(x + 1e-9)), u = Math.max(0, x - k);
  return { k, t: Math.abs(u - SET) < 1e-9 ? 1 : u < SET ? u / SET : 1 + (u - SET) / (1 - SET) };
}
/** `dt` 초 뒤의 재생 위치. `span(k)` = 그 부재의 인양~거치를 몇 초에 보일지. 마지막 부재를 거치하면 거기 머문다. */
export function advance(clock: Clock, n: number, dt: number, span: (k: number) => number): Clock {
  let { k, t } = clock, left = dt;
  for (let guard = 0; guard < 2 * n + 2; guard++) {
    if (t >= 1 && k >= n - 1) return { k: n - 1, t: 1 };
    const leg = Math.max(0.1, span(k) * (t < 1 ? 1 : BACK)), to = t < 1 ? 1 : 2, need = (to - t) * leg;
    if (left < need) return { k, t: t + left / leg };
    left -= need;
    if (to === 1) t = 1; else { k++; t = 0; }
  }
  return { k, t };
}
