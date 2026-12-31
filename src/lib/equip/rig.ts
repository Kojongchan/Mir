/**
 * 장비 관절 계산(D57) — 순수 계산(tests/equip.test.mjs). 자세(붐 길이·각도·선회·훅 높이) → 몸체마다의 자리와 와이어 끝.
 */
import type { Crane, LineEnd, Link, Machine, Place, Vec3 } from './machines';

export const STILL: Place = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
export const rad = (d: number) => (d * Math.PI) / 180;
export const deg = (r: number) => (r * 180) / Math.PI;

export const applyPlace = (p: Place, [x, y, z]: readonly number[]): Vec3 =>
  [p[0] * x + p[3] * y + p[6] * z + p[9], p[1] * x + p[4] * y + p[7] * z + p[10], p[2] * x + p[5] * y + p[8] * z + p[11]];

/** 안쪽 자리 `a` 를 바깥 자리 `b` 안에 놓은 자리. */
export function stack(a: Place, b: Place): Place {
  const t = (x: number, y: number, z: number, w: number) => [0, 1, 2].map((i) => b[i] * x + b[3 + i] * y + b[6 + i] * z + w * b[9 + i]);
  return [...t(a[0], a[1], a[2], 0), ...t(a[3], a[4], a[5], 0), ...t(a[6], a[7], a[8], 0), ...t(a[9], a[10], a[11], 1)];
}

/** Z 축으로 돌림(반시계). */
export const turnZ = (d: number): Place => { const c = Math.cos(rad(d)), s = Math.sin(rad(d)); return [c, s, 0, -s, c, 0, 0, 0, 1, 0, 0, 0]; };
/** 붐 들기: X 축을 Z 쪽으로. */
export const liftY = (d: number): Place => { const c = Math.cos(rad(d)), s = Math.sin(rad(d)); return [c, 0, s, 0, 1, 0, -s, 0, c, 0, 0, 0]; };

/** 크레인 자세. */
export interface CranePose {
  /** 붐 길이 번호(boom.lengths). */
  length: number;
  /** 붐 각도 °. */
  angle: number;
  /** 선회 °(0 = 차 앞). */
  slew: number;
  /** 붐 끝에서 훅까지 m. */
  drop: number;
}

/** 붐 끝(훅 줄이 내려오는 점): 선회 중심에서 수평 거리(작업 반경)와 바닥에서 높이. */
export function headAt(m: Crane, length: number, angle: number): { radius: number; height: number } {
  const [x, z] = m.boom.head[length], c = Math.cos(rad(angle)), s = Math.sin(rad(angle));
  return { radius: m.boom.pivot[0] + x * c - z * s, height: m.boom.pivot[2] + x * s + z * c };
}

/** 이 붐 길이로 이 작업 반경에 서는 붐 각도 — 못 서면 null. */
export function angleFor(m: Crane, length: number, radius: number): number | null {
  const [x, z] = m.boom.head[length], r = Math.hypot(x, z), v = (radius - m.boom.pivot[0]) / r;
  if (v > 1 || v < -1) return null;
  const a = deg(Math.acos(v) - Math.atan2(z, x)), [low, high] = m.boom.angle;
  // 하중표의 가장 가까운 반경은 붐을 끝까지 세운 값을 반올림한 것이라 조금 넘을 수 있다.
  return a < low - 1e-6 || a > high + 1.5 ? null : Math.min(a, high);
}

/** 몸체마다 장비 기준 자리. */
export function cranePlaces(m: Crane, pose: CranePose): Map<string, Place> {
  const { boom } = m, head = headAt(m, pose.length, pose.angle), at = new Map<string, Place>();
  const local = (id: string): Place | null => {
    const b = m.bodies.find((x) => x.id === id)!;
    if (id === boom.hook) return [...STILL.slice(0, 9), head.radius, 0, head.height - pose.drop];
    const slide = b.slide?.[pose.length];
    if (b.slide && !slide) return null;
    let p: Place = slide ? [...b.place.slice(0, 9), ...slide] : b.place;
    if (id === boom.slew) p = stack(turnZ(pose.slew), p);
    if (id === boom.body) p = stack(liftY(pose.angle), p);
    return p;
  };
  return placeAll(m, local, at);
}

/** 펌프카·굴착기: 선회와 마디 값(arms 순서). */
export function armPlaces(m: Machine, slew: number, arms: readonly number[]): Map<string, Place> {
  const local = (id: string): Place => {
    const b = m.bodies.find((x) => x.id === id)!;
    const i = m.arms?.findIndex((a) => a.body === id) ?? -1;
    let p: Place = b.place;
    if (i >= 0) { const a = m.arms![i]; p = [...liftY(a.zero + a.per * arms[i]).slice(0, 9), ...b.place.slice(9)]; }
    if (id === m.slew) p = stack(turnZ(slew), p);
    return p;
  };
  const at = placeAll(m, local, new Map()), end = m.tip ? at.get(m.tip.body) : null;
  if (m.tip && end) at.set(m.tip.hose, stack([...m.tip.upright, 0, 0, 0], [...turnZ(slew).slice(0, 9), ...applyPlace(end, m.tip.at)]));
  return at;
}

function placeAll(m: Machine, local: (id: string) => Place | null, at: Map<string, Place>): Map<string, Place> {
  const gone = new Set<string>();
  const of = (id: string): Place | null => {
    const known = at.get(id);
    if (known) return known;
    if (gone.has(id)) return null;
    const own = local(id), parent = m.bodies.find((x) => x.id === id)!.parent, outer = own && parent ? of(parent) : STILL;
    if (!own || !outer) { gone.add(id); return null; }
    const p = parent ? stack(own, outer) : own;
    at.set(id, p);
    return p;
  };
  for (const b of m.bodies) of(b.id);
  return at;
}

/** 와이어·실린더의 두 끝(장비 기준). `length` 는 붐 길이 번호(없으면 0). */
export function linkEnds(link: Link, places: ReadonlyMap<string, Place>, slewBody: string | undefined, length = 0): { a: Vec3; b: Vec3; d: number; colour: Vec3 }[] {
  const pa = link.from.body ? places.get(link.from.body) : STILL, pb = link.to.body ? places.get(link.to.body) : STILL;
  if (!pa || !pb) return [];
  const a = applyPlace(pa, link.from.at), b = applyPlace(pb, link.to.at), d = b.map((v, i) => v - a[i]), len = Math.hypot(...d) || 1;
  const u = d.map((v) => v / len), slew = slewBody ? places.get(slewBody) : undefined, side = slew ? slew.slice(3, 6) : [0, 1, 0];
  const n = [u[1] * side[2] - u[2] * side[1], u[2] * side[0] - u[0] * side[2], u[0] * side[1] - u[1] * side[0]];
  const point = (e: LineEnd): Vec3 => {
    const at = (Array.isArray(e.at[0]) ? (e.at as Vec3[])[length] : e.at) as Vec3;
    if (e.on === 'a') return applyPlace(pa, at);
    if (e.on === 'b') return applyPlace(pb, at);
    const along = e.on === 'A' ? at[0] : len - at[0];
    return [0, 1, 2].map((i) => a[i] + u[i] * along + side[i] * at[1] + n[i] * at[2]) as Vec3;
  };
  return link.lines.map((l) => ({ a: point(l.from), b: point(l.to), d: l.d, colour: l.colour }));
}

/** 펌프카 붐 끝(호스가 달린 곳). */
export function tipAt(m: Machine, slew: number, arms: readonly number[]): Vec3 | null {
  const p = m.tip ? armPlaces(m, slew, arms).get(m.tip.body) : null;
  return p && m.tip ? applyPlace(p, m.tip.at) : null;
}
