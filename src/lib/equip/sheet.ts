/**
 * 크레인 작업계획서(D57) — 인쇄용 HTML 한 벌(A4 가로 두 쪽). 순수 계산(tests/equip.test.mjs).
 * 평면도·입면도는 통합모델과 장비를 위·옆에서 곧게 본 실제 그림(TilesViewer.drawing) 위에 반경·구역·치수만 얹는다.
 */
import { ratedAt } from './chart';
import { cellAt, heightAt, type HeightMap } from './heights';
import { CHECK_NAME, groundRects, needOf, pairOf, reason, worst, type Check, type Grade, type Limits, type LiftPlan, type Route, type Spot } from './lift';
import type { Crane, Vec3 } from './machines';
import { headAt, rad } from './rig';

/** 장비 기준(D59): 인양 순서의 부재 하나. 중량을 모르면 plan 이 없다. */
export interface SheetLift { name: string; load: number; /** 단면 높이 m(없으면 plan.size[2]). */ depth?: number; plan: LiftPlan | null; routes: readonly (Route | null)[]; checks: readonly Check[] | null; use: number | null }

export interface SheetData {
  site: string;
  title: string;
  day: string | null;
  member: string;
  /** 부재 단면 높이 m(비탈지게 놓이면 plan.size[2] 보다 작다). */
  depth: number;
  /** 길이 방향으로 오르는 높이 m(부재 방향 plan.place.turn 쪽으로). */
  rise: number;
  weightHow: string;
  crane: Crane;
  plan: LiftPlan;
  limits: Limits;
  checks: readonly Check[];
  routes: readonly (Route | null)[];
  map: HeightMap;
  /** 장비 기준이면 인양 순서대로의 부재 전부 — 위의 member·plan·checks·routes 는 그 가운데 가장 불리한 `main` 번째다. */
  lifts?: readonly SheetLift[];
  main?: number;
  /** 상세 모델 데이터를 일부 받지 못한 채 검토했다. */
  rough?: boolean;
  /** 평면도(planFrame)·입면도(sideFrame)의 실제 모델 그림(데이터 주소). */
  planPic: string | null;
  sidePic: string | null;
  /** 지금 3D 화면. */
  view: string | null;
  memo: string;
  model: string;
  credit: string;
  author: string;
}

export const GRADE_TEXT: Record<Grade, string> = { ok: '적합', warn: '주의', no: '부적합' };
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const f1 = (v: number) => v.toFixed(1), n2 = (v: number) => (Math.round(v * 100) / 100).toString();

/** 출입 통제 반경 m: 훅이 가장 멀리 간 때 + 매달린 부재가 돌 수 있는 반 길이 + 1 m. */
export const clearRadius = (plan: LiftPlan, route: Route): number => Math.max(...route.frames.map((f) => f.radius)) + Math.hypot(plan.size[0], plan.size[1]) / (pairOf(plan) ? 4 : 2) + 1;

const corners = (s: Spot, L: number, W: number): [number, number][] => [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([a, b]) => {
  const c = Math.cos(rad(s.turn)), t = Math.sin(rad(s.turn)), u = (a * L) / 2, v = (b * W) / 2;
  return [s.at[0] + u * c - v * t, s.at[1] + u * t + v * c];
});

type Shown = Pick<SheetData, 'crane' | 'plan' | 'routes' | 'lifts' | 'main'>;
/** 계획에 든 인양 전부(부재 기준이면 하나). */
const everyLift = (d: Pick<SheetData, 'plan' | 'routes' | 'lifts'>): { plan: LiftPlan; routes: readonly (Route | null)[] }[] => d.lifts?.flatMap(({ plan, routes }) => (plan ? [{ plan, routes }] : [])) ?? [{ plan: d.plan, routes: d.routes }];
/** 크레인 `i` 의 출입 통제 반경 — 부재가 여럿이면 가장 큰 것. 길이 하나도 없으면 null. */
const clearOf = (d: Pick<SheetData, 'plan' | 'routes' | 'lifts'>, i: number): number | null => { const all = everyLift(d).flatMap((l) => (l.routes[i] ? [clearRadius(l.plan, l.routes[i]!)] : [])); return all.length ? Math.max(...all) : null; };

/** 평면도가 담는 범위: 가운데와 크기 m — 출입 통제 구역이 다 들어가게. */
export interface PlanFrame { cx: number; cy: number; size: [number, number] }
export function planFrame(d: Shown, w: number, h: number): PlanFrame {
  const { crane, plan } = d, [L, W] = plan.size, pts: [number, number][] = [...corners(plan.pick, L, W), ...everyLift(d).flatMap((l) => corners(l.plan.place, l.plan.size[0], l.plan.size[1]))];
  plan.stands.forEach((s, i) => { const r = clearOf(d, i) ?? (crane.tail ?? 4) + 4; pts.push([s.at[0] - r, s.at[1] - r], [s.at[0] + r, s.at[1] + r]); });
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const wide = Math.max((x1 - x0) * 1.04, ((y1 - y0) * 1.04 * w) / h, 20);
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, size: [wide, (wide * h) / w] };
}

/** 입면도의 카메라: 부재를 놓는 순간 붐이 오른쪽으로 눕는 쪽에서. `left`·`bottom` 은 크레인 자리(바닥)에서 그림 왼쪽 아래까지 m. */
export interface SideFrame { at: Vec3; look: Vec3; size: [number, number]; depth: [number, number]; left: number; bottom: number }
export function sideFrame({ crane, plan, routes, map }: Pick<SheetData, 'crane' | 'plan' | 'routes' | 'map'>, i: number, w: number, h: number): SideFrame | null {
  const r = routes[i], st = plan.stands[i];
  if (!r || !st) return null;
  const last = r.frames.length - 1, f = r.frames[last], head = headAt(crane, st.length, r.angles[last]), u = [Math.cos(rad(f.azimuth)), Math.sin(rad(f.azimuth))], look: Vec3 = [-u[1], u[0], 0];
  // 차체와 부재의 귀퉁이: 붐 방향으로 어디까지, 카메라 쪽으로 얼마나 나오나.
  const pts = [...corners(plan.place, plan.size[0], plan.size[1]), ...groundRects(crane, st.at[0], st.at[1], st.turn).flatMap((q) => corners({ at: [q.x, q.y, 0], turn: q.turn }, q.L, q.W))];
  const along = pts.map((p) => (p[0] - st.at[0]) * u[0] + (p[1] - st.at[1]) * u[1]), front = Math.max(...pts.map((p) => -((p[0] - st.at[0]) * look[0] + (p[1] - st.at[1]) * look[1])));
  const x0 = Math.min(...along, -(crane.tail ?? 4)) - 1.5, x1 = Math.max(...along, f.radius) + 2.5;
  let low = 0;
  for (let x = x0; x <= x1; x += 1) { const z = heightAt(map, st.at[0] + x * u[0], st.at[1] + x * u[1]); if (!Number.isNaN(z)) low = Math.min(low, z - st.at[2]); }
  // 두 대면 뒤에 선 크레인의 붐 끝도 잘리지 않게.
  const top = Math.max(...routes.map((o, j) => (o && plan.stands[j] ? headAt(crane, plan.stands[j].length, o.angles[o.angles.length - 1]).height + plan.stands[j].at[2] - st.at[2] : 0)));
  const y0 = Math.max(low, -10) - 3.6, y1 = Math.max(head.height, top) + 2.5, s = Math.max((x1 - x0) / w, (y1 - y0) / h), size: [number, number] = [w * s, h * s], mid = (x0 + x1) / 2;
  return { at: [st.at[0] + mid * u[0], st.at[1] + mid * u[1], st.at[2] + y0 + size[1] / 2], look, size, depth: [front + 0.6, 30], left: mid - size[0] / 2, bottom: y0 };
}

const halo = (mm: (v: number) => string) => `<style>.halo{paint-order:stroke;stroke:#fff;stroke-width:${mm(0.75)};stroke-linejoin:round}</style>`;

/** 평면도(mm 크기 w × h): 위에서 본 실제 모델·크레인·부재 그림 위에 반경과 구역만 얹는다. */
export function planSvg(d: Shown & Pick<SheetData, 'planPic'>, w: number, h: number): string {
  const { crane, plan, routes } = d, [L, W] = plan.size, { cx, cy, size: [wide, tall] } = planFrame(d, w, h), s = wide / w;
  const X = (x: number) => n2(x - cx + wide / 2), Y = (y: number) => n2(cy - y + tall / 2), mm = (v: number) => n2(v * s), poly = (p: readonly (readonly number[])[]) => p.map((q) => `${X(q[0])},${Y(q[1])}`).join(' '), dashes = (t: string) => ` stroke-dasharray="${t.split(' ').map((v) => mm(Number(v))).join(' ')}"`;
  // 가운데로 맞춘 글이 그림 밖으로 잘리지 않게(한글 2.7 mm, 그 밖 1.5 mm 로 어림한 폭만큼 안쪽으로).
  const text = (x: number, y: number, t: string, o = '') => { const half = ([...t].reduce((v, c) => v + (c > '\u1100' ? 2.7 : 1.5), 0) / 2 + 1) * s, at = Math.min(cx + wide / 2 - half, Math.max(cx - wide / 2 + half, x)); return `<text x="${X(at)}" y="${Y(y)}" font-size="${mm(2.7)}" text-anchor="middle" dominant-baseline="middle" class="halo" ${o}>${esc(t)}</text>`; };
  const circle = (x: number, y: number, r: number, colour: string, wd: number, dash = '') => `<circle cx="${X(x)}" cy="${Y(y)}" r="${n2(r)}" fill="none" stroke="${colour}" stroke-width="${mm(wd)}"${dash ? dashes(dash) : ''}/>`, out: string[] = [];
  if (d.planPic) out.push(`<image href="${esc(d.planPic)}" x="0" y="0" width="${n2(wide)}" height="${n2(tall)}" preserveAspectRatio="none"/>`);
  for (const l of d.lifts ?? []) if (l.plan) out.push(`<polygon points="${poly(corners(l.plan.place, l.plan.size[0], l.plan.size[1]))}" fill="none" stroke="#1d4ed8" stroke-width="${mm(0.3)}"/>`);
  out.push(`<polygon points="${poly(corners(plan.pick, L, W))}" fill="none" stroke="#1d4ed8" stroke-width="${mm(0.4)}"${dashes('1.6 1')}/><polygon points="${poly(corners(plan.place, L, W))}" fill="none" stroke="#1d4ed8" stroke-width="${mm(0.4)}"/>`);
  const midX = plan.stands.reduce((v, st) => v + st.at[0], 0) / plan.stands.length, midY = plan.stands.reduce((v, st) => v + st.at[1], 0) / plan.stands.length;
  plan.stands.forEach((st, i) => {
    const [x, y] = st.at, r = routes[i], last = r?.frames[r.frames.length - 1];
    // 그림이 없으면(3D 를 못 그린 때) 차체를 네모로라도.
    if (!d.planPic) for (const q of groundRects(crane, x, y, st.turn)) out.push(`<polygon points="${poly(corners({ at: [q.x, q.y, 0], turn: q.turn }, q.L, q.W))}" fill="#facc1566" stroke="#111827" stroke-width="${mm(0.3)}"/>`);
    // 글은 붐·부재가 없는 바깥쪽에: 한 대면 붐 반대쪽, 두 대면 서로 먼 쪽.
    const away = plan.stands.length > 1 ? Math.atan2(y - midY, x - midX) : rad((last?.azimuth ?? 0) + 180), on = (a: number, dist: number, t: string, o: string) => text(x + dist * Math.cos(a), y + dist * Math.sin(a), t, o);
    if (crane.tail) out.push(circle(x, y, crane.tail, '#c2410c', 0.35, '1.4 1'));
    if (r && last) {
      const clear = clearOf(d, i)!, first = r.frames[0], tip = (f: { azimuth: number; radius: number }): [number, number] => [x + f.radius * Math.cos(rad(f.azimuth)), y + f.radius * Math.sin(rad(f.azimuth))], end = tip(last);
      out.push(circle(x, y, clear, '#dc2626', 0.6, '3 1.6'), circle(x, y, first.radius, '#15803d', 0.3, '1 1'), circle(x, y, last.radius, '#15803d', 0.45));
      out.push(`<polyline points="${poly(r.frames.map(tip))}" fill="none" stroke="#f59e0b" stroke-width="${mm(0.7)}"/><line x1="${X(x)}" y1="${Y(y)}" x2="${X(end[0])}" y2="${Y(end[1])}" stroke="#111827" stroke-width="${mm(0.25)}"${dashes('3 .8 .6 .8')}/>`);
      out.push(on(away, clear - 2.6 * s, `출입통제구역 R=${f1(clear)} m`, 'fill="#b91c1c" font-weight="700"'), on(away + (Math.sin(away) > 0 ? 0.55 : -0.55), last.radius, `작업반경 R=${f1(last.radius)} m`, 'fill="#166534" font-weight="700"'));
    }
    out.push(`<circle cx="${X(x)}" cy="${Y(y)}" r="${mm(0.7)}" fill="#111827" stroke="#fff" stroke-width="${mm(0.25)}"/>`, on(away, (crane.tail ?? 3) + 2.4 * s, plan.stands.length > 1 ? `크레인 ${i + 1}호기` : '크레인', 'fill="#111827" font-weight="700"'));
  });
  for (const l of plan.lines ?? []) out.push(`<line x1="${X(l.a[0])}" y1="${Y(l.a[1])}" x2="${X(l.b[0])}" y2="${Y(l.b[1])}" stroke="#dc2626" stroke-width="${mm(0.6)}"/>`, text((l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2 + 2 * s, `가공전선 ${l.kv} kV`, 'fill="#b91c1c"'));
  // 부재 글은 두 자리의 바깥쪽으로 — 서로와 붐에 겹치지 않게.
  const side = [plan.place.at[0] - plan.pick.at[0], plan.place.at[1] - plan.pick.at[1]], far = Math.hypot(side[0], side[1]) || 1, name = (p: Spot, k: number, t: string) => { const c = Math.cos(rad(p.turn)) * L * 0.27, v = Math.sin(rad(p.turn)) * L * 0.27, up = Math.sign(v) || 1; return text(p.at[0] + c * up + (side[0] / far) * k * (W / 2 + 2.2 * s), p.at[1] + v * up + (side[1] / far) * k * (W / 2 + 2.2 * s), t, 'fill="#1e3a8a" font-weight="700"'); };
  out.push(name(plan.pick, -1, '인양 위치'));
  if (!d.lifts) out.push(name(plan.place, 1, '거치 위치'));
  // 장비 기준: 거치 위치마다 인양 순서 번호 — 나란한 부재끼리 겹치지 않게 길이 방향으로 엇갈려.
  d.lifts?.forEach((l, k) => {
    if (!l.plan) return;
    const { at, turn } = l.plan.place, u = ((k % 3) - 1) * 0.22 * l.plan.size[0], x = at[0] + u * Math.cos(rad(turn)), y = at[1] + u * Math.sin(rad(turn));
    out.push(`<circle cx="${X(x)}" cy="${Y(y)}" r="${mm(2.2)}" fill="${k === d.main ? '#b45309' : '#1d4ed8'}" stroke="#fff" stroke-width="${mm(0.35)}"/><text x="${X(x)}" y="${Y(y)}" font-size="${mm(2.7)}" text-anchor="middle" dominant-baseline="central" fill="#fff" font-weight="700">${k + 1}</text>`);
  });
  // 축척 막대
  const bar = [50, 20, 10, 5].find((v) => v < wide * 0.3) ?? 5, bx = wide * 0.03, by = tall - wide * 0.03;
  out.push(`<path d="M${n2(bx)} ${n2(by)}h${bar}" stroke="#fff" stroke-width="${mm(1.7)}"/><path d="M${n2(bx)} ${n2(by)}h${bar}" stroke="#111827" stroke-width="${mm(0.9)}"/><text x="${n2(bx + bar + s * 1.5)}" y="${n2(by + s)}" font-size="${mm(2.7)}" class="halo">${bar} m</text>`);
  return `<svg viewBox="0 0 ${n2(wide)} ${n2(tall)}" style="width:${w}mm;height:${h}mm" xmlns="http://www.w3.org/2000/svg">${halo(mm)}${out.join('')}</svg>`;
}

/** 입면도: 크레인 `i` 가 부재를 놓는 순간을 붐 옆에서 — 실제 모델 그림 위에 치수만. 없으면 빈 글. */
export function sideSvg(d: Pick<SheetData, 'crane' | 'plan' | 'routes' | 'map' | 'sidePic' | 'depth' | 'rise'>, i: number, w: number, h: number): string {
  const { crane, plan, map } = d, r = d.routes[i], st = plan.stands[i], frame = sideFrame(d, i, w, h);
  if (!r || !st || !frame) return '';
  const { size: [wide, tall], left, bottom, look, depth } = frame, s = wide / w, last = r.frames.length - 1, f = r.frames[last], angle = r.angles[last], head = headAt(crane, st.length, angle), [px, , pz] = crane.boom.pivot, base = st.at[2];
  const X = (x: number) => n2(x - left), Y = (y: number) => n2(tall - (y - bottom)), mm = (v: number) => n2(v * s), text = (x: number, y: number, t: string, o = '') => `<text x="${X(x)}" y="${Y(y)}" font-size="${mm(2.7)}" class="halo" ${o}>${esc(t)}</text>`, out: string[] = [];
  // 땅: 그림을 자른 자리의 지형 높이 아래를 흙색으로(구조물에 덮인 곳은 양옆을 잇는다).
  const ground: [number, number][] = [];
  for (let x = left; x <= left + wide; x += 0.5) { const k = cellAt(map, st.at[0] + x * look[1] - look[0] * depth[0], st.at[1] - x * look[0] - look[1] * depth[0]); if (k >= 0 && !map.id[k] && !Number.isNaN(map.z[k])) ground.push([x, map.z[k] - base]); }
  if (ground.length > 3) out.push(`<polygon points="${X(left)},${Y(bottom)} ${X(left)},${Y(ground[0][1])} ${ground.map((p) => `${X(p[0])},${Y(p[1])}`).join(' ')} ${X(left + wide)},${Y(ground[ground.length - 1][1])} ${X(left + wide)},${Y(bottom)}" fill="#ddd3c4"/>`);
  if (d.sidePic) out.push(`<image href="${esc(d.sidePic)}" x="0" y="0" width="${n2(wide)}" height="${n2(tall)}" preserveAspectRatio="none"/>`);
  const z = plan.place.at[2] - base, travel = r.travel - base, hook = z + plan.size[2] + plan.sling;
  out.push(`<line x1="${X(px)}" y1="${Y(pz)}" x2="${X(head.radius)}" y2="${Y(head.height)}" stroke="#111827" stroke-width="${mm(0.25)}" stroke-dasharray="${mm(3)} ${mm(0.8)} ${mm(0.6)} ${mm(0.8)}"/>`);
  // 부재는 앞의 구조물에 가려도 어디 있는지 보이게 테두리를 두른다(비탈지면 기운 대로).
  const turn = rad(plan.place.turn - f.azimuth), half = Math.abs(Math.cos(turn)) * (plan.size[0] / 2) + Math.abs(Math.sin(turn)) * (plan.size[1] / 2), mid = f.radius - (pairOf(plan) ? (plan.arm ?? 0) * (i ? -1 : 1) * Math.cos(turn) : 0), up = plan.size[2] - d.depth, low = d.rise * Math.cos(turn) >= 0 ? [z, z + up] : [z + up, z];
  out.push(`<polygon points="${X(mid - half)},${Y(low[0])} ${X(mid + half)},${Y(low[1])} ${X(mid + half)},${Y(low[1] + d.depth)} ${X(mid - half)},${Y(low[0] + d.depth)}" fill="${d.sidePic ? 'none' : '#60a5fa'}" stroke="#1d4ed8" stroke-width="${mm(0.45)}"/>`);
  if (!d.sidePic) out.push(`<path d="M${X(f.radius)} ${Y(head.height)}V${Y(hook)}" stroke="#111827" stroke-width="${mm(0.3)}"/>`);
  if (travel > z + 0.3) out.push(`<path d="M0 ${Y(travel)}H${n2(wide)}" stroke="#d97706" stroke-width="${mm(0.35)}" stroke-dasharray="${mm(1.6)} ${mm(1.1)}"/>`, text(left, travel, `선회 시 부재 하단 +${f1(travel)} m`, `dx="${mm(1)}" dy="${mm(-0.9)}" fill="#b45309"`));
  // 붐 글은 그 줄과 먼 쪽(붐의 아래 1/3 또는 위 3/4)에.
  const along = [0.34, 0.74].sort((a, b) => Math.abs(pz + (head.height - pz) * b - travel) - Math.abs(pz + (head.height - pz) * a - travel))[0];
  out.push(text(px + (head.radius - px) * along, pz + (head.height - pz) * along, `붐 길이 ${f1(crane.boom.lengths[st.length])} m (${Math.round(angle)}°)`, `text-anchor="end" dx="${mm(-3.5)}" font-weight="700"`));
  out.push(text(head.radius, head.height, `+${f1(head.height)} m`, `dx="${mm(3)}"`), text(f.radius, hook, `훅 높이 +${f1(hook)} m`, `dx="${mm(2.5)}"`), text(f.radius, z, `거치 높이 +${f1(z)} m`, `dx="${mm(2.5)}" dy="${mm(3)}" fill="#1e3a8a"`));
  const dy = bottom + s * 4.6;
  out.push(`<path d="M${X(0)} ${Y(dy)}H${X(f.radius)}M${X(0)} ${Y(dy - s * 1.4)}v${mm(-2.8)}M${X(f.radius)} ${Y(dy - s * 1.4)}v${mm(-2.8)}" stroke="#111827" stroke-width="${mm(0.35)}" fill="none"/>`, text(f.radius / 2, dy, `작업반경 ${f1(f.radius)} m`, `text-anchor="middle" dy="${mm(3.3)}" font-weight="700"`));
  return `<svg viewBox="0 0 ${n2(wide)} ${n2(tall)}" style="width:${w}mm;height:${h}mm" xmlns="http://www.w3.org/2000/svg">${halo(mm)}${out.join('')}</svg>`;
}

/** 계획서 1쪽 그림의 크기 mm. */
export const PLAN_MM = [166, 150] as const, SIDE_MM = [106, 66] as const;
/** 입면도로 그릴 크레인: 하중 사용률이 가장 큰 쪽. */
export const heaviest = (routes: readonly (Route | null)[]): number => routes.reduce((b, r, i) => ((r?.load.use ?? 9) > (routes[b]?.load.use ?? 9) ? i : b), 0);

/** 하중표에서 쓰는 줄 둘레만. */
function chartRows(crane: Crane, length: number, radius: number): { radius: number; load: number; used: boolean }[] {
  const col = crane.chart.columns[length], k = col.radii.findIndex((r) => r >= radius - 1e-6), at = k < 0 ? col.radii.length - 1 : k, from = Math.max(0, Math.min(at - 4, col.radii.length - 9));
  return col.radii.slice(from, from + 9).map((r, i) => ({ radius: r, load: col.loads[from + i], used: from + i === at }));
}

/** 안전 대책 초안: 검토 결과에서 나온 것만 값과 함께. */
export function safetyNotes(d: Pick<SheetData, 'plan' | 'crane' | 'routes' | 'checks' | 'limits' | 'lifts'>): string[] {
  const { plan, checks } = d, every = everyLift(d), routes = every.flatMap((l) => l.routes), r = routes.find(Boolean), out: string[] = [], got = (k: Check['key']) => checks.find((c) => c.key === k);
  const high = Math.max(...every.map((l) => l.plan.place.at[2])) - Math.min(...plan.stands.map((s) => s.at[2])), uses = d.lifts?.flatMap((l) => (l.checks ? [l.use] : [])), use = !uses ? got('load')?.value ?? '—' : uses.includes(null) ? '정격 범위 밖' : `${Math.round(Math.max(...(uses as number[])) * 100)} %`;
  if (high >= 2) out.push(`추락 — 거치 높이 ${f1(high)} m${pairOf(d.plan) ? '(낮은 쪽 크레인 설치 지반 기준)' : ''}. 거치부 작업자는 안전대를 부착설비에 체결하고, 작업발판과 안전난간을 설치한다.`);
  out.push('낙하 — 줄걸이 용구(와이어로프·샤클·훅 해지장치)를 작업 전 점검하고, 지면에서 20~30 cm 인양 후 정지하여 균형을 확인한다. 유도로프로 부재 회전을 방지하고 인양물 하부 출입을 금지한다.');
  if (r) out.push(`전도 — 아웃트리거를 최대폭으로 신장하고 깔판·깔목으로 지지한다(지반 고저차 ${got('level')?.value ?? '—'}, 지반지지력 별도 검토). 작업반경 ${f1(Math.max(...routes.map((x) => x?.load.radius ?? 0)))} m, 부하율 ${use} 이내로 작업하고 과부하방지장치를 확인한다.`);
  if (r) out.push(`협착 — 출입통제구역(반경 ${f1(Math.max(...plan.stands.map((_, i) => clearOf(d, i) ?? 0)))} m, 적색 점선) 내 관계자 외 출입을 금지하고 신호수를 배치한다.${d.crane.tail ? ` 카운터웨이트 선회반경(${f1(d.crane.tail)} m) 내 접근을 금지한다.` : ''}`);
  out.push('붕괴 — 거치 후 부재 고정(전도방지 조치) 상태를 확인한 다음 줄걸이를 해체한다.');
  if (pairOf(plan)) out.push('2대 동시 인양 — 작업지휘자 1인의 신호에 따라 동시에 조작하고, 하중이 편중되지 않도록 부재를 수평으로 유지한다.');
  const line = got('line');
  if (line) out.push(`감전 — 가공전선과 이격거리 ${line.value.match(/기준 ([\d.]+ m)/)?.[1] ?? '기준값'} 이상을 유지하고(붐·와이어로프·인양물), 감시인을 배치하거나 전선을 이설·방호한다.`);
  out.push('악천후 — 강풍·우천·강설·안개로 위험이 예상되면 작업을 중지한다(제조사 한계풍속 확인).');
  return out;
}

/**
 * 정격총하중 곡선(mm 크기 w × h): 크레인 `i` 의 붐 길이에서 작업반경마다의 정격총하중과 기준선(부하율 한도), 그 위에 부재마다 부하율이 가장 큰 순간을
 * 인양 순서 번호로 — 얼마나 여유 있는지 한눈에. 그릴 것이 없으면 빈 글.
 */
export function curveSvg(d: Pick<SheetData, 'crane' | 'plan' | 'limits' | 'lifts' | 'main'>, i: number, w: number, h: number): string {
  const col = d.crane.chart.columns[d.plan.stands[i]?.length], pts = (d.lifts ?? []).flatMap((l, k) => { const r = l.routes[i]; return l.plan && r ? [{ k, r: r.load.radius, t: needOf(l.plan) }] : []; }).sort((a, b) => a.r - b.r);
  if (!col || !pts.length) return '';
  const top = Math.max(...pts.map((p) => p.t)) * 2.7, far = Math.max(...pts.map((p) => p.r)), step = (span: number) => [1, 2, 5, 10, 20, 50, 100, 200].find((v) => span / v <= 7) ?? 500, sx = step(far * 1.5), x1 = Math.ceil((far * 1.5) / sx) * sx, sy = step(top), y1 = Math.ceil(top / sy) * sy;
  const [L, R, T, B] = [12, 4, 8, 11], X = (r: number) => n2(L + (r / x1) * (w - L - R)), Y = (t: number) => n2(h - B - (t / y1) * (h - T - B)), text = (x: string | number, y: string | number, s: string, o = '') => `<text x="${x}" y="${y}" font-size="2.7" ${o}>${esc(s)}</text>`;
  const line = (k: number) => col.radii.map((r, j) => `${X(r)},${Y(col.loads[j] * k)}`).join(' '), out: string[] = [];
  for (let v = 0; v <= y1; v += sy) out.push(`<path d="M${L} ${Y(v)}H${n2(w - R)}" stroke="${v ? '#e7e5e4' : '#57534e'}" stroke-width=".2"/>`, text(L - 1.2, Y(v), String(v), 'text-anchor="end" dominant-baseline="middle" fill="#57534e"'));
  for (let v = 0; v <= x1; v += sx) out.push(text(X(v), n2(h - B + 3.8), String(v), 'text-anchor="middle" fill="#57534e"'));
  // 글은 곡선에서 비켜난 곳에: 정격은 곡선 위쪽, 기준선은 아래쪽.
  const at = col.radii.findIndex((r, j) => col.loads[j] < y1 * 0.8 && r > x1 * 0.12), on = at < 0 ? col.radii.length - 1 : at;
  out.push(`<g clip-path="inset(0)"><svg x="${L}" y="${T}" width="${n2(w - L - R)}" height="${n2(h - T - B)}" viewBox="${L} ${T} ${n2(w - L - R)} ${n2(h - T - B)}"><polyline points="${line(1)}" fill="none" stroke="#1d4ed8" stroke-width=".6"/><polyline points="${line(d.limits.use)}" fill="none" stroke="#b45309" stroke-width=".45" stroke-dasharray="1.8 1.1"/></svg></g>`);
  out.push(text(X(col.radii[on]), Y(col.loads[on]), '정격총하중', 'dx="1.6" dy="-1" class="halo" font-weight="700" fill="#1e3a8a"'), text(X(col.radii[on]), Y(col.loads[on] * d.limits.use), `기준(부하율 ${Math.round(d.limits.use * 100)} %)`, 'dx="-1.6" dy="2.6" text-anchor="end" class="halo" fill="#92400e"'));
  // 점은 제자리에, 번호는 축 바로 위에 나란히(겹치지 않게 벌려) — 하중을 잘못 읽지 않게.
  const spots = pts.map((p) => Number(X(p.r)));
  for (let again = 0; again < 60; again++) for (let j = 1; j < spots.length; j++) { const lack = 4.8 - (spots[j] - spots[j - 1]); if (lack > 1e-3) { spots[j - 1] -= lack / 2; spots[j] += lack / 2; } }
  const row = Number(Y(0)) - 3.6;
  pts.forEach((p, j) => out.push(`<path d="M${X(p.r)} ${Y(p.t)}L${n2(spots[j])} ${n2(row)}" stroke="#78716c" stroke-width=".2"/><circle cx="${n2(spots[j])}" cy="${n2(row)}" r="2.1" fill="${p.k === d.main ? '#b45309' : '#1d4ed8'}" stroke="#fff" stroke-width=".35"/><text x="${n2(spots[j])}" y="${n2(row)}" font-size="2.6" text-anchor="middle" dominant-baseline="central" fill="#fff" font-weight="700">${p.k + 1}</text>`));
  for (const p of pts) out.push(`<circle cx="${X(p.r)}" cy="${Y(p.t)}" r="1" fill="#111827" stroke="#fff" stroke-width=".3"/>`);
  out.push(text(n2(w - R), n2(h - 1.4), '작업반경 (m)', 'text-anchor="end" fill="#44403c"'), text(2, 4.2, '하중 (t)', 'fill="#44403c"'));
  return `<svg viewBox="0 0 ${w} ${h}" style="width:${w}mm;height:${h}mm" xmlns="http://www.w3.org/2000/svg">${halo((v) => n2(v))}${out.join('')}</svg>`;
}

/** 부재별 인양 검토표 한 쪽의 줄 수, 이만큼까지는 그 아래에 정격총하중 곡선도. */
const ROWS = 22, CURVE = 10;
/** 계획서 쪽수: 1쪽 배치도·제원, 2쪽 3D·검토 결과·안전대책, 부재가 여럿이면 그 뒤에 부재별 인양 검토표. */
export const pagesOf = (lifts?: readonly SheetLift[]): number => 2 + Math.ceil((lifts?.length ?? 0) / ROWS);

/** 부재별 인양 검토표(장비 기준): 인양 순서대로 한 줄씩. 2대면 작업반경을 「1호기 / 2호기」로. */
function liftTable(d: SheetData, from: number): string {
  const { crane } = d, two = pairOf(d.plan), pair = (v: readonly (number | undefined)[]) => v.map((x) => (x === undefined ? '—' : f1(x))).join(' / ');
  const body = d.lifts!.slice(from, from + ROWS).map((l, i) => {
    const k = from + i, { plan: p, checks } = l, name = `<td>${k + 1}</td><td class="l">${esc(l.name)}</td>`;
    if (!p) return `<tr>${name}<td colspan="8" class="l">부재 중량 미입력 — 검토하지 않음</td><td>—</td><td></td></tr>`;
    const heavy = heaviest(l.routes), r = l.routes[heavy], can = r && ratedAt(crane.chart.columns[p.stands[heavy].length], r.load.radius), base = Math.min(...p.stands.map((s) => s.at[2]));
    return `<tr${k === d.main ? ' class="is"' : ''}>${name}<td>${[p.size[0], p.size[1], l.depth ?? p.size[2]].map((v) => f1(v)).join(' × ')}</td><td>${f1(p.load)}</td><td>${f1(needOf(p))}</td><td>${pair(l.routes.map((x) => x?.frames[0].radius))}</td><td>${pair(l.routes.map((x) => x?.frames[x.frames.length - 1].radius))}</td><td>${f1(p.place.at[2] - base)}</td><td>${can ? f1(can) : '정격 밖'}</td><td><b>${l.use === null ? '—' : `${Math.round(l.use * 100)} %`}</b></td><td>${checks ? `<span class="g ${worst(checks)}">${GRADE_TEXT[worst(checks)]}</span>` : '—'}</td><td class="l">${checks ? esc(reason(checks)) : ''}</td></tr>`;
  }).join('');
  const stands = d.plan.stands.map((s, i) => ({ svg: d.lifts!.length <= CURVE ? curveSvg(d, i, two ? 133 : 160, 72) : '', name: `정격총하중 곡선 — ${two ? `${i + 1}호기, ` : ''}붐 길이 ${f1(crane.boom.lengths[s.length])} m` })).filter((c) => c.svg);
  return `<table class="lifts"><thead><tr>${['인양<br>순서', '인양 부재', '규격 L × B × H<br>(m)', '부재 중량<br>(t)', '총 인양하중<br>(t)', '작업반경<br>인양 (m)', '작업반경<br>거치 (m)', '거치 높이<br>(m)', '정격총하중<br>(t)', '부하율', '판정', '비고'].map((t) => `<th>${t}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>
<p class="tip">크레인은 이동하지 않으며, 설치 위치·붐 길이·달기구는 모든 부재에 동일하게 적용했습니다. 앞 순서의 부재는 거치된 상태로 보고 간섭·양정을 검토했습니다.${two ? ' 2대 동시 인양의 총 인양하중은 크레인 1대 분담분(55 %)이며, 작업반경은 1호기 / 2호기, 정격총하중·부하율은 불리한 크레인의 값, 거치 높이는 낮은 쪽 크레인 설치 지반 기준입니다.' : ''} 음영은 가장 불리한 부재(1·2쪽의 기준)입니다.</p>${stands.length ? `<div class="curves">${stands.map((c) => `<figure><h2>${c.name}</h2>${c.svg}</figure>`).join('')}</div><p class="tip">점은 부재마다 부하율이 가장 큰 순간의 작업반경과 총 인양하중이며, 번호는 인양 순서입니다.</p>` : ''}`;
}

export function sheetHtml(d: SheetData): string {
  const { crane, plan, checks, routes, limits, lifts } = d, two = pairOf(plan), need = needOf(plan), key = (k: Check['key']) => checks.find((c) => c.key === k), no = (d.main ?? 0) + 1;
  const grades = lifts?.flatMap((l) => (l.checks ? [worst(l.checks)] : [])), g = lifts ? worst(lifts.flatMap((l) => l.checks ?? [])) : worst(checks), why = grades ? (['ok', 'warn', 'no'] as const).map((x) => `${GRADE_TEXT[x]} ${grades.filter((v) => v === x).length}`).join(' · ') : reason(checks);
  const heavy = heaviest(routes), route = routes[heavy], stand = plan.stands[heavy];
  const can = route ? ratedAt(crane.chart.columns[stand.length], route.load.radius) : null, swing = route ? Math.abs(route.frames[route.frames.length - 1].azimuth - route.frames[0].azimuth) : 0;
  const row = (k: string, v: string) => `<tr><th>${k}</th><td>${v}</td></tr>`, stamp = (t: string) => `<td><b>${t}</b><i></i></td>`, date = d.day ? d.day.replace(/^(\d+)-0?(\d+)-0?(\d+)$/, '$1년 $2월 $3일') : '작업일 미정';
  const lengths = [...new Set(plan.stands.map((s) => `${f1(crane.boom.lengths[s.length])} m`))].join(' · '), rows = route ? chartRows(crane, stand.length, route.load.radius) : [];
  const foot = `<footer><span>참고용 검토서 — 실제 투입 장비의 정격총하중표, 지반지지력, 풍하중을 별도 확인한 후 사용하세요. 이격거리는 통합모델(${esc(d.model || '모델')})에 모델링된 객체 기준입니다.</span><span>${esc(d.credit.split('. 형상')[0])}</span></footer>`;
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${esc(d.title)} 중량물 취급 작업계획서</title><style>
@page{size:A4 landscape;margin:0}*{box-sizing:border-box}html{--z:1}body{margin:0;background:#e7e5e4;color:#111827;font:9.5pt/1.45 Pretendard,'Malgun Gothic','Apple SD Gothic Neo',sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.page{zoom:var(--z);position:relative;width:297mm;height:210mm;margin:6mm auto;padding:9mm 10mm 8mm;background:#fff;overflow:hidden;break-after:page}
@media print{body{background:#fff}.page{zoom:1;margin:0}.page:last-child{break-after:auto}}
header{display:flex;align-items:flex-end;gap:8mm;padding-bottom:2.5mm;border-bottom:.6mm solid #111827}h1{margin:0;font-size:17pt;line-height:1.2}h1 small{display:block;font-size:10pt;font-weight:500;color:#44403c}header p{margin:0;flex:1;font-size:9.5pt;color:#44403c}
.sign{border-collapse:collapse}.sign td{width:19mm;border:.25mm solid #78716c;padding:0;text-align:center;font-size:8pt}.sign b{display:block;border-bottom:.25mm solid #78716c;font-weight:500}.sign i{display:block;height:10mm}
h2{margin:0 0 1.2mm;font-size:10pt}.grid{display:grid;grid-template-columns:166mm 106mm;gap:5mm;margin-top:3.5mm}figure{margin:0}figure svg,figure img{display:block;border:.25mm solid #a8a29e;background:#fff}
table.kv{width:100%;border-collapse:collapse;font-size:8.8pt}table.kv th,table.kv td{border:.2mm solid #a8a29e;padding:.9mm 1.8mm;text-align:left;vertical-align:top}table.kv th{width:23mm;white-space:nowrap;background:#f5f5f4;font-weight:600}
.checks{width:100%;border-collapse:collapse;font-size:8.8pt}.checks th,.checks td{border:.2mm solid #a8a29e;padding:.8mm 1.8mm;text-align:left}.checks td:first-child{white-space:nowrap}.checks small{color:#44403c}.checks thead th{background:#f5f5f4}.g{display:inline-block;min-width:13mm;padding:0 1.5mm;border-radius:1mm;color:#fff;font-weight:700;text-align:center}.g.ok{background:#15803d}.g.warn{background:#b45309}.g.no{background:#b91c1c}
.p2{display:grid;grid-template-columns:140mm 132mm;gap:5mm;margin-top:3.5mm}.p2 img{width:140mm;height:76mm;object-fit:cover}ol{margin:0;padding-left:5mm}ol li{margin-bottom:1.3mm}.load{border-collapse:collapse;font-size:8.6pt}.load th,.load td{border:.2mm solid #a8a29e;padding:.6mm 1.6mm;text-align:right;white-space:nowrap}.load th{background:#f5f5f4}.load .is{background:#fef08a;font-weight:700}
.lifts{width:100%;margin-top:4mm;border-collapse:collapse;font-size:8.6pt}.lifts th,.lifts td{border:.2mm solid #a8a29e;padding:1mm 1.6mm;text-align:right;white-space:nowrap}.lifts th{background:#f5f5f4;text-align:center}.lifts td:first-child{text-align:center;font-weight:700}.lifts .l{max-width:52mm;overflow:hidden;text-align:left;text-overflow:ellipsis}.lifts td:last-child{width:62mm;max-width:62mm;font-size:8pt;white-space:normal}.curves{display:flex;gap:11mm;margin-top:5mm}.lifts .is{background:#fef9c3}.tip{margin:2.5mm 0 0;font-size:8pt;color:#57534e}
.memo{min-height:12mm;border:.25mm solid #a8a29e;padding:1.5mm 2mm;white-space:pre-wrap}footer{position:absolute;left:10mm;right:10mm;bottom:5mm;display:flex;gap:8mm;color:#57534e;font-size:7.4pt}footer span:first-child{flex:1}footer span:last-child{white-space:nowrap}
</style></head><body>
<section class="page"><header><h1><small>${esc(d.site)}</small>중량물 취급 작업계획서</h1><p><b>${esc(d.title)}</b><br>${esc(date)}${d.author ? ` · 작성 ${esc(d.author)}` : ''}</p><table class="sign"><tr>${stamp('작성')}${stamp('검토')}${stamp('승인')}</tr></table></header>
<div class="grid"><figure><h2>장비 배치 평면도</h2>${planSvg(d, ...PLAN_MM)}</figure><div>
<figure><h2>장비 배치 입면도 — ${lifts ? `${no}번 ` : ''}부재 거치 시${two ? `(${heavy + 1}호기)` : ''}</h2>${sideSvg(d, heavy, ...SIDE_MM)}</figure>
<h2 style="margin-top:2.5mm">장비 제원 및 인양하중 검토${lifts ? ` <small>(${lifts.length}개 중 가장 불리한 ${no}번 부재)</small>` : ''}</h2><table class="kv">
${row('인양 부재', `${lifts ? `${no}번 ` : ''}${esc(d.member)} (L ${f1(plan.size[0])} × B ${f1(plan.size[1])} × H ${f1(d.depth)} m)`)}
${row('총 인양하중', `부재 ${f1(plan.load)} t${two ? ' × 55 %(1대 분담)' : ''} + 달기구 ${f1(plan.gear)} t = <b>${f1(need)} t</b>`)}
${row('투입 장비', `${esc(crane.name)}${two ? ' 2대' : ''}${crane.model ? ` (${esc(crane.model)})` : ''}`)}
${row('작업 조건', esc(crane.chart.setup.ko ?? crane.chart.source))}
${row('붐 길이·반경', `붐 길이 ${f1(crane.boom.lengths[stand.length])} m · 최대 부하 시 작업반경 ${route ? f1(route.load.radius) : '—'} m`)}
${row('정격총하중', `${can === null ? '정격 범위 밖' : `${f1(can)} t`} → 부하율 <b>${route?.load.use != null ? `${Math.round(route.load.use * 100)} %` : '—'}</b> (기준 ${Math.round(limits.use * 100)} % 이하)`)}
${row('설치 위치', `${plan.stands.map((s, i) => `${two ? `${i + 1}호기 ` : ''}X ${f1(s.at[0])}, Y ${f1(s.at[1])}, 지반고 ${f1(s.at[2])}`).join('<br>')} <small>(모델 좌표, m)</small>`)}
${row('검토 결과', `<span class="g ${g}">${GRADE_TEXT[g]}</span>${why ? ` <small>${esc(why)}${lifts ? ' (부재별 검토 3쪽)' : ''}</small>` : ''}${d.rough ? '<br><b style="color:#b91c1c">상세 모델 데이터 일부 미수신 — 재검토 필요</b>' : ''}`)}
</table>${rows.length ? `<h2 style="margin-top:2.5mm">정격총하중표 — 붐 길이 ${f1(crane.boom.lengths[stand.length])} m <small>(${esc(crane.chart.source)})</small></h2><table class="load"><tr><th>작업반경(m)</th>${rows.map((r) => `<td${r.used ? ' class="is"' : ''}>${r.radius}</td>`).join('')}</tr><tr><th>정격총하중(t)</th>${rows.map((r) => `<td${r.used ? ' class="is"' : ''}>${r.load}</td>`).join('')}</tr></table>` : ''}</div></div>${foot}</section>
<section class="page"><header><h1 style="font-size:13pt">${esc(d.title)}</h1><p>${esc(date)}</p></header><div class="p2"><div>
${d.view ? `<figure><h2>장비 배치 3D${lifts ? ' <small>(부재 색상 — 녹색 적합 · 황색 주의 · 적색 부적합, 청색 거치 중)</small>' : ''}</h2><img src="${esc(d.view)}" alt=""></figure>` : ''}
<h2 style="margin-top:3mm">위험요인별 안전대책 (초안 — 현장 여건에 맞게 수정)</h2><ol style="font-size:8.6pt">${safetyNotes(d).map((t) => `<li>${esc(t)}</li>`).join('')}</ol></div><div>
<h2>안전성 검토 결과${lifts ? ` — ${no}번 부재(가장 불리한 부재)` : ''}</h2><table class="checks"><thead><tr><th>검토 항목</th><th>검토 결과</th><th>판정</th></tr></thead><tbody>${checks.map((c) => `<tr><td>${CHECK_NAME[c.key]}${c.who ? ` (${c.who}호기)` : ''}</td><td><b>${esc(c.value)}</b>${c.note ? ` <small>${esc(c.note)}</small>` : ''}</td><td><span class="g ${c.grade}">${GRADE_TEXT[c.grade]}</span></td></tr>`).join('')}</tbody></table>
<h2 style="margin-top:3mm">작업 순서</h2><ol style="font-size:8.8pt"><li>크레인 설치 — 평면도 위치에 설치하고 아웃트리거를 최대폭으로 신장한다(붐 길이 ${lengths}).</li>
<li>인양 — 줄걸이를 체결하고(줄걸이 높이 ${f1(plan.sling)} m) 시험 인양 후${route ? ` ${f1(Math.max(0, route.travel - plan.pick.at[2]))} m` : ''} 인양한다.</li>
<li>선회·이동 — ${route ? `${two ? '2대를 동시에 조작해 거치 위치로 이동한다' : `${swing > 1 ? `${Math.round(swing)}° 선회, ` : ''}작업반경 ${f1(route.frames[0].radius)} → ${f1(route.frames[route.frames.length - 1].radius)} m`}. ${esc(key('room')?.note ?? '')}` : '거치 위치로 이동한다.'}</li><li>거치 — 거치 위치에 안착시키고 고정 상태를 확인한 뒤 줄걸이를 해체한다.</li>${lifts ? `<li>반복 — 크레인을 이동하지 않고 인양 순서(1~${lifts.length}번)대로 반복한다. 앞 순서 부재의 고정을 확인한 뒤 다음 부재를 인양한다.</li>` : ''}</ol>
<h2 style="margin-top:3mm">특기사항</h2><div class="memo">${esc(d.memo)}</div><p style="margin:2mm 0 0;font-size:8pt;color:#57534e">중량 산출 근거: ${esc(d.weightHow)}</p></div></div>${foot}</section>${lifts ? Array.from({ length: Math.ceil(lifts.length / ROWS) }, (_, i) => `
<section class="page"><header><h1 style="font-size:13pt">부재별 인양 검토표</h1><p><b>${esc(d.title)}</b><br>${esc(date)} · ${esc(crane.name)}${two ? ' 2대' : ''}, 붐 길이 ${lengths}</p></header>${liftTable(d, i * ROWS)}${foot}</section>`).join('') : ''}</body></html>`;
}
