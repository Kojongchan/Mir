/**
 * 크레인 자리 찾기(D57) — 부재를 어디서 들어 어디에 놓을지만 정하면, 차가 갈 수 있는 땅을 훑어 「여기 세우면 된다」를 칠하고
 * 가장 여유 있는 자리·붐 길이·차 방향을 고른다. 작은 크레인부터 보며, 되는 크레인 몇 대만 찾으면 멈춘다.
 * 두 대로 들 때는 부재 양 끝마다 따로 훑고, 서로 부딪치지 않는 짝을 고른다. 순수 계산(화면이 멈추지 않게 나눠 돈다).
 */
import { farthest, ratedAt } from './chart';
import { cellAt, type HeightMap } from './heights';
import { PAIR_ORDERS, bestSwing, blocked, flat, follow, footing, halfTurn, ledFrames, needOf, pairGap, pairOf, pairRoutes, rectGap, routeClear, sweep, yardGap, type Ground, type Job, type Limits, type Route, type Stand } from './lift';
import { isCrane, maxLoad, type Crane, type Machine } from './machines';
import { angleFor, headAt, rad } from './rig';

export interface Place extends Stand {
  /** 하중 사용률(길에서 가장 큰 값). */
  use: number;
  /** 받침 자리 높이 차 m. */
  spread: number;
  /** 붐과 구조물 사이 m. */
  gap: number;
}

export interface Found {
  crane: Crane;
  /** 두 대로 드는 것인가. */
  two: boolean;
  /** 되는 자리 — 한 대면 목록 하나, 두 대면 부재 +끝·−끝을 드는 자리 목록 둘. */
  places: Place[][];
  /** 고른 자리(한 대 또는 두 대). */
  best: Place[] | null;
  stride: number;
  why: Why | null;
}
/** 자리가 없을 때 가장 흔한 까닭. */
export type Why = 'load' | 'height' | 'boom' | 'ground' | 'pair';
export const WHY_TEXT: Record<Why, string> = { load: '정격총하중 부족', height: '양정 부족', boom: '붐–구조물 간섭', ground: '설치 위치 없음', pair: '크레인 상호 간섭' };

const HEADINGS = Array.from({ length: 12 }, (_, i) => i * 30);
type Led = { side: 1 | -1; order: 'turn' | 'move' | 'both' };

/** 낮을수록 좋다: 하중 여유 > 바닥 고르기 > 짧은 붐. */
const score = (s: Place, crane: Crane) => s.use + s.spread * 0.4 + (s.length / crane.boom.lengths.length) * 0.05 + (s.gap < 2 ? 0.1 : 0);

/** 부재의 이 끝(두 대일 때)이 있는 자리. */
const endOf = (spot: { at: readonly number[]; turn: number }, arm: number) => [spot.at[0] + arm * Math.cos(rad(spot.turn)), spot.at[1] + arm * Math.sin(rad(spot.turn))];

/** 한 자리에 세워 보기 — 되면 자세, 안 되면 까닭. `led` 가 있으면 두 대 가운데 그 끝을 드는 크레인. */
export function tryStand(crane: Crane, job: Job, x: number, y: number, z: number, ground: Ground, limits: Limits, led?: Led, over?: Route['over']): Place | Why {
  const need = needOf(job), arm = led ? (job.arm ?? 0) * led.side : 0, tall = job.size[2] + job.sling;
  // 부재의 앞뒤는 가까운 쪽으로 돈다: 놓을 때의 방향을 들 때에서 이어 잰다.
  const p = endOf(job.pick, arm), q = endOf({ at: job.place.at, turn: job.pick.turn + halfTurn(job.place.turn - job.pick.turn) }, arm), rp = flat([x, y], p), rq = flat([x, y], q);
  // 바닥에 놓인 부재가 무게추 자리를 막으면 안 된다.
  const onGround = Math.abs(job.pick.at[2] - z) < 4;
  if (onGround && rectGap(job.pick.at[0], job.pick.at[1], job.pick.turn, job.size[0], job.size[1], x, y) < (crane.tail ?? 0) + 0.5) return 'ground';
  let why: Why = 'load', tries = 0;
  for (let i = 0; i < crane.boom.lengths.length && tries < 3; i++) {
    const col = crane.chart.columns[i], a = ratedAt(col, rp), b = ratedAt(col, rq);
    if (a === null || b === null || need / Math.min(a, b) > limits.use) continue;
    const up = angleFor(crane, i, rp), down = angleFor(crane, i, rq);
    if (up === null || down === null) continue;
    if (z + headAt(crane, i, down).height - crane.boom.hookMin < job.place.at[2] + tall + limits.over || z + headAt(crane, i, up).height - crane.boom.hookMin < job.pick.at[2] + tall) { if (why === 'load') why = 'height'; continue; }
    tries++;
    const stand: Stand = { at: [x, y, z], turn: 0, length: i };
    const route = led ? follow(crane, stand, job, led.order, ledFrames(stand.at, job, led.side, led.order, 9), ground, limits, over) : bestSwing(crane, stand, job, ground, limits, 9);
    if (!route || !routeClear(route, limits)) { why = !route || route.load.use === null || route.load.use > limits.use ? why : route.room < 0 ? 'height' : 'boom'; continue; }
    // 차 방향: 바닥이 가장 고른 쪽.
    let best: Place | null = null;
    for (const turn of HEADINGS) {
      if (onGround && yardGap(crane, job, x, y, turn).gap < 0.5) continue;
      const f = footing(crane, x, y, turn, ground.map);
      if (!f || f.spread > 0.8 || (best && f.spread >= best.spread) || blocked(crane, x, y, f.z, turn, ground.map)) continue;
      best = { at: [x, y, f.z], turn, length: i, use: route.load.use!, spread: f.spread, gap: route.boom.gap };
    }
    return best ?? 'ground';
  }
  return why;
}

export interface SuggestOptions { stride?: number; signal?: AbortSignal; slice?: number; pause?: () => Promise<void> }

/** 되는 자리 훑기 한 번: `slice` ms 마다 쉰다. */
async function scan(crane: Crane, job: Job, ground: Ground, ok: Uint8Array, limits: Limits, stride: number, opts: SuggestOptions, led?: Led): Promise<{ places: Place[]; why: Record<Why, number> }> {
  const { map } = ground, places: Place[] = [], why: Record<Why, number> = { load: 0, height: 0, boom: 0, ground: 0, pair: 0 }, arm = led ? (job.arm ?? 0) * led.side : 0;
  const far = farthest(crane, needOf(job) / limits.use), p = endOf(job.pick, arm), q = endOf({ at: job.place.at, turn: job.pick.turn + halfTurn(job.place.turn - job.pick.turn) }, arm);
  // 들 자리와 놓을 자리에서 모두 닿는 네모 안만.
  const x0 = Math.max(map.x0, p[0] - far, q[0] - far), x1 = Math.min(map.x0 + map.w * map.cell, p[0] + far, q[0] + far), y0 = Math.max(map.y0, p[1] - far, q[1] - far), y1 = Math.min(map.y0 + map.h * map.cell, p[1] + far, q[1] + far);
  const pause = opts.pause ?? (() => new Promise<void>((r) => { setTimeout(r); })), slice = opts.slice ?? 14, over = led ? sweep(ledFrames([x0, y0, 0], job, led.side, led.order, 9), job, ground) : undefined;
  let since = performance.now();
  // 격자는 지도에 맞춘다 — 양 끝을 따로 훑어도 같은 자리끼리 견줄 수 있게.
  const first = (v: number, base: number) => base + (Math.ceil((v - base) / stride - 0.5) + 0.5) * stride;
  for (let y = first(y0, map.y0); y < y1; y += stride) for (let x = first(x0, map.x0); x < x1; x += stride) {
    if (performance.now() - since > slice) { await pause(); if (opts.signal?.aborted) throw new DOMException('그만둠', 'AbortError'); since = performance.now(); }
    if (flat([x, y], p) > far || flat([x, y], q) > far) continue;
    const k = cellAt(map, x, y);
    if (k < 0 || !ok[k]) continue;
    const r = tryStand(crane, job, x, y, map.z[k], ground, limits, led, over);
    if (typeof r === 'string') why[r]++; else places.push(r);
  }
  return { places, why };
}

/** 가장자리에 홀로 있는 칸보다 둘레도 되는 칸을 고른다(조금 옮겨 세워도 되게). 좋은 순서로. */
function ranked(places: Place[], crane: Crane, stride: number): Place[] {
  const key = (x: number, y: number) => `${Math.round(x / stride)},${Math.round(y / stride)}`, set = new Set(places.map((s) => key(s.at[0], s.at[1])));
  const lone = (s: Place) => 4 - [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([a, b]) => set.has(key(s.at[0] + a * stride, s.at[1] + b * stride))).length;
  return places.map((s) => ({ s, v: score(s, crane) + lone(s) * 0.04 })).sort((a, b) => a.v - b.v).map((x) => x.s);
}
const most = (why: Record<Why, number>): Why => { const k = (Object.keys(why) as Why[]).sort((a, b) => why[b] - why[a])[0]; return why[k] ? k : 'load'; };

/** 이 크레인으로 되는 자리와 가장 좋은 자리. */
export async function suggest(crane: Crane, job: Job, ground: Ground, ok: Uint8Array, limits: Limits, opts: SuggestOptions = {}): Promise<Found> {
  const stride = Math.max(opts.stride ?? 2, ground.map.cell);
  if (farthest(crane, needOf(job) / limits.use) <= 0) return { crane, two: pairOf(job), places: pairOf(job) ? [[], []] : [[]], best: null, stride, why: 'load' };
  if (!pairOf(job)) {
    const { places, why } = await scan(crane, job, ground, ok, limits, stride, opts), best = ranked(places, crane, stride)[0];
    return { crane, two: false, places: [places], best: best ? [best] : null, stride, why: best ? null : most(why) };
  }
  let kept: Found | null = null;
  for (const order of PAIR_ORDERS) {
    const a = await scan(crane, job, ground, ok, limits, stride, opts, { side: 1, order }), b = await scan(crane, job, ground, ok, limits, stride, opts, { side: -1, order });
    const why = Object.fromEntries((Object.keys(a.why) as Why[]).map((k) => [k, (a.places.length ? 0 : a.why[k]) + (b.places.length ? 0 : b.why[k])])) as Record<Why, number>;
    const found: Found = { crane, two: true, places: [a.places, b.places], best: null, stride, why: a.places.length && b.places.length ? 'pair' : most(why) };
    // 좋은 자리끼리 짝지어, 붐과 무게추가 서로 떨어진 첫 짝.
    const [A, B] = [ranked(a.places, crane, stride).slice(0, 60), ranked(b.places, crane, stride).slice(0, 60)], pairs: { v: number; p: Place[] }[] = [];
    A.forEach((s, i) => B.forEach((t, j) => { if (flat(s.at, t.at) > 2 * (crane.tail ?? 0) + 1) pairs.push({ v: i + j, p: [s, t] }); }));
    pairs.sort((x, y) => x.v - y.v);
    for (const { p } of pairs.slice(0, 60)) {
      const routes = pairRoutes(crane, p, job, order, ground, limits, 6), g = pairGap(crane, p, routes);
      if (routes.every((r) => r && routeClear(r, limits)) && g.boom >= 2 && g.tail >= 1) return { ...found, best: p, why: null };
    }
    if (!kept || found.places[0].length + found.places[1].length > kept.places[0].length + kept.places[1].length) kept = found;
  }
  return kept!;
}

/** 작은 크레인부터: 되는 크레인을 `enough` 대 찾을 때까지. 하나 볼 때마다 알린다. */
export async function suggestCranes(machines: readonly Machine[], job: Job, ground: Ground, ok: Uint8Array, limits: Limits, onFound: (f: Found) => void, opts: SuggestOptions & { enough?: number } = {}): Promise<Found[]> {
  const cranes = machines.filter(isCrane).sort((a, b) => maxLoad(a) - maxLoad(b)), out: Found[] = [];
  let good = 0;
  for (const crane of cranes) {
    if (good >= (opts.enough ?? 3)) break;
    const f = await suggest(crane, job, ground, ok, limits, opts);
    out.push(f);
    if (f.best) good++;
    onFound(f);
  }
  return out;
}

/** 높이 지도를 만들 구역: 들 자리와 놓을 자리 둘레 `reach` m, 한 변 `most` m 까지. */
export function areaFor(pick: readonly number[], place: readonly number[], reach: number, limit = 240): [number, number, number, number] {
  const cx = (pick[0] + place[0]) / 2, cy = (pick[1] + place[1]) / 2;
  const hx = Math.min(limit / 2, Math.abs(pick[0] - place[0]) / 2 + reach), hy = Math.min(limit / 2, Math.abs(pick[1] - place[1]) / 2 + reach);
  return [cx - hx, cy - hy, cx + hx, cy + hy];
}

/** 설치 가능 위치의 색: 부하율이 한도의 70 % 이하 · 88 % 이하 · 그 위. */
export const SHADES = [0.7, 0.88] as const;
export const shade = (use: number, limits: Limits): 0 | 1 | 2 => (use <= limits.use * SHADES[0] ? 0 : use <= limits.use * SHADES[1] ? 1 : 2);

/**
 * 부재를 내려놓고 들 자리(트레일러)를 저절로 찾기: 놓을 자리 둘레에서 가장 낮고 고르고 빈 땅 가운데 가까운 곳.
 * 부재와 나란히 놓는다. 없으면 null.
 */
export function findYard(map: HeightMap, place: { at: readonly number[]; turn: number }, size: readonly number[], from = 6, to = 45): { at: [number, number, number]; turn: number } | null {
  const [L, W] = size, c = Math.cos(rad(place.turn)), s = Math.sin(rad(place.turn)), wide = Math.max(W, 3) + 1;
  let best: { at: [number, number, number]; turn: number } | null = null, low = Infinity;
  for (let d = from; d <= to; d += 2) for (const side of [1, -1]) for (const slide of [0, L / 2, -L / 2, L, -L]) {
    const cx = place.at[0] - s * d * side + c * slide, cy = place.at[1] + c * d * side + s * slide;
    let min = Infinity, max = -Infinity;
    for (let u = -L / 2 - 1; u <= L / 2 + 1; u += 1) for (let v = -wide / 2; v <= wide / 2; v += 0.7) {
      const k = cellAt(map, cx + u * c - v * s, cy + u * s + v * c), z = k < 0 ? NaN : map.z[k];
      if (Number.isNaN(z)) { min = NaN; break; }
      min = Math.min(min, z); max = Math.max(max, z);
    }
    if (!(max - min < 1.2)) continue;
    // 다리 위가 아니라 땅: 놓을 자리보다 낮을수록, 가까울수록.
    const v = (max - place.at[2]) * 1.5 + d + Math.abs(slide) * 0.3 + (max - min) * 4;
    if (v < low) { low = v; best = { at: [cx, cy, max], turn: place.turn }; }
  }
  return best;
}
