// 기준일의 작업 상태(D55) — 3D 색·공정표·다리 띠·날짜 창이 모두 이것 하나를 쓴다. 색 하나에 뜻 하나.
//  완료      끝났다는 기록이 있다
//  진행      시작했고, 끝 계획이 아직 남았다
//  늦음      시작했는데 끝 계획이 지났다(시작이 일렀는지는 따지지 않는다)
//  기록 없음  시작 계획이 지났는데 아무 기록이 없다 — 했는지 안 했는지 모르므로 완료로도 늦음으로도 말하지 않는다(D47)
//  예정      시작 계획 전
// 기록은 「기록의 끝날」(공정표 데이터 기준일과 오늘 중 늦은 날)까지만 있다. 그 뒤를 재생하면 남은 작업은 계획대로 되는 것으로 본다.
// 공정표에 실적이 하나도 없으면(P6 내보내기에 실적이 빠진 경우) 계획대로 칠하고 그 사실을 알린다.
// 순수 함수.
import { parseXerDate, type P6Activity, type P6Schedule } from '../p6/schedule';
import { placeOf } from './autolink';
import { fractionOf, hasActuals } from './earned';
import { baseCode, spanIdOf, spansTitle } from './spans';

const DAY = 86_400_000;

export type WorkStatus = 'done' | 'active' | 'late' | 'silent' | 'future';
export const WORK_STATUS_LABEL: Record<WorkStatus, string> = { done: '완료', active: '진행', late: '지연', silent: '실적 미입력', future: '예정' };
/** 급한 순서. 한 부재에 여러 작업이 걸리면 앞의 것이 이긴다(예정이 남은 부재는 완료가 아니다). */
export const WORK_STATUS_ORDER: readonly WorkStatus[] = ['late', 'active', 'silent', 'future', 'done'];
/** 공정과 이어지지 않은 부재(다른 구조물·주변): 옅은 회색 — 모델이 원래 초록·빨강으로 칠한 것이 상태 색과 헷갈리지 않게. */
export const MUTED_RGB: readonly [number, number, number] = [170, 176, 184];
/** 색각 이상에서도 서로 갈리게 고른 세 색(초록·빨강·노랑)과 회색. */
export const WORK_STATUS_RGB: Record<WorkStatus, readonly [number, number, number]> = {
  done: [88, 94, 107], active: [16, 185, 129], late: [220, 38, 38], silent: [251, 191, 36], future: [205, 205, 210],
};

export interface StatusAct {
  code: string;
  /** 어디인지까지 적은 이름('P2 기초') — 공정표에는 개소가 WBS 에만 있는 경우가 많다. */
  name: string;
  /** 그 위의 WBS(모든 작업이 함께 든 위 단계는 뺀 것). */
  where: string;
  /** 현재 일정(실적·예상 포함)과 계획. */
  start: number;
  end: number;
  planStart: number;
  planEnd: number;
  actualStart: number | null;
  actualEnd: number | null;
  src: P6Activity;
}
export interface StatusBook {
  /** 착공·준공 같은 이정표와 요약 작업은 뺀다. */
  acts: readonly StatusAct[];
  byCode: ReadonlyMap<string, StatusAct>;
  /** 실적 기록이 하나라도 있는가(없으면 계획대로). */
  known: boolean;
  /** 기록의 끝날(그날 끝). */
  asOf: number;
}

const dayStart = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
/** 기준일은 그날 일을 마친 때로 본다(공정률과 같게). */
export const endOfDay = (t: number) => dayStart(t) + DAY - 1;

export function statusBook(s: P6Schedule, today: number): StatusBook {
  const acts: StatusAct[] = [], wbs = new Map(s.wbs.map((w) => [w.id, w]));
  const isWork = (a: P6Activity) => a.taskType !== 'TT_LOE' && a.taskType !== 'TT_WBS' && a.taskType !== 'TT_Mile' && a.taskType !== 'TT_FinMile';
  const chains = new Map<string, string[]>();
  for (const a of s.activities) {
    if (!isWork(a) || chains.has(a.wbsId)) continue;
    const c: string[] = [];
    for (let w = wbs.get(a.wbsId), i = 0; w && i < 64; i++, w = w.parentId ? wbs.get(w.parentId) : undefined) c.unshift(w.id);
    chains.set(a.wbsId, c);
  }
  const all = [...chains.values()];
  let common = 0;
  while (all.length && all.every((c) => c.length > common && c[common] === all[0][common])) common++;
  const at = new Map([...chains].map(([id, c]) => {
    const names = c.slice(common).map((x) => wbs.get(x)!.name.trim()), last = names.at(-1);
    return [id, { where: names.filter((n, i) => n && n !== names[i - 1]).join(' › '), place: placeOf(last) }];
  }));
  for (const a of s.activities) {
    if (!isWork(a)) continue;
    const start = parseXerDate(a.start), end = parseXerDate(a.finish);
    if (start === null || end === null) continue;
    acts.push({
      code: a.code, where: at.get(a.wbsId)?.where ?? '', name: at.get(a.wbsId)?.place && !placeOf(a.name) ? `${at.get(a.wbsId)!.place} ${a.name}` : a.name, start, end: Math.max(start, end), src: a,
      planStart: parseXerDate(a.plannedStart) ?? start, planEnd: parseXerDate(a.plannedFinish) ?? end,
      actualStart: parseXerDate(a.actualStart), actualEnd: parseXerDate(a.actualFinish),
    });
  }
  return { acts, byCode: new Map(acts.map((a) => [a.code, a])), known: hasActuals(s), asOf: endOfDay(Math.max(parseXerDate(s.dataDate) ?? -Infinity, today)) };
}

export function statusAt(b: Pick<StatusBook, 'known' | 'asOf'>, a: StatusAct, time: number): WorkStatus {
  const day = dayStart(time), t = day + DAY - 1;
  const planned = (): WorkStatus => (t < a.start ? 'future' : t < a.end ? 'active' : 'done');
  if (!b.known) return planned();
  if (a.actualEnd !== null && a.actualEnd <= t) return 'done';
  if (a.actualStart !== null && a.actualStart <= t) return t > b.asOf && t >= a.end ? 'done' : a.planEnd < day ? 'late' : 'active';
  // 나중에 시작한 기록이 있다: 그날은 아직 시작 전이었다.
  if (a.actualStart !== null) return a.planEnd < day ? 'late' : 'future';
  // 기록 뒤를 재생: 현재 일정이 기록 뒤인 작업은 계획대로 되는 것으로.
  if (t > b.asOf && a.start > b.asOf && t >= a.start) return planned();
  return a.planStart > t ? 'future' : 'silent';
}

/** 부재(dbId)별 색과 숨길 부재. 완료는 진한 회색(다리 띠와 같게), 공정과 이어지지 않은 부재는 옅은 회색. */
export function statusPaint(b: StatusBook, links: ReadonlyMap<string, readonly number[]>, time: number, capacity: number, hideFuture: boolean): { paint: Uint8Array; hidden: number[] } {
  const rank = new Uint8Array(capacity), n = WORK_STATUS_ORDER.length;
  for (const a of b.acts) {
    const ids = links.get(a.code);
    if (!ids?.length) continue;
    const r = n - WORK_STATUS_ORDER.indexOf(statusAt(b, a, time));
    for (const id of ids) if (id > 0 && id < capacity && rank[id] < r) rank[id] = r;
  }
  const paint = new Uint8Array(capacity * 4), hidden: number[] = [];
  for (let o = 0; o < paint.length; o += 4) { paint[o] = MUTED_RGB[0]; paint[o + 1] = MUTED_RGB[1]; paint[o + 2] = MUTED_RGB[2]; paint[o + 3] = 255; }
  for (let id = 1; id < capacity; id++) {
    if (!rank[id]) continue;
    const s = WORK_STATUS_ORDER[n - rank[id]];
    if (s === 'future' && hideFuture) { hidden.push(id); continue; }
    const [r, g, bl] = WORK_STATUS_RGB[s];
    paint.set([r, g, bl, 255], id * 4);
  }
  return { paint, hidden };
}

/**
 * 공정표 줄 하나. 한 작업을 잘게 나눈 것은 상태가 같은 것끼리 한 줄로 접는다 — 경간 작업(거더 거치 S3~S47),
 * 그리고 같은 WBS 에서 이름이 끝의 괄호 숫자만 다른 작업(거더 제작(1/5) · (2/5) …).
 */
export interface WorkRow {
  key: string;
  codes: string[];
  name: string;
  status: WorkStatus;
  planStart: number;
  planEnd: number;
  start: number;
  end: number;
  /** 나눈 작업: 끝난 것 / 전체. */
  parts: { done: number; total: number } | null;
  act: StatusAct;
}
export type WorkFilter = 'now' | 'soon' | 'all';
/** 「다음 4주」. */
export const SOON_DAYS = 28;

const NUMBERED = /\s*\(\s*\d[\d\s/.,~-]*\)\s*$/;
/** 나누기 전의 작업(접는 단위). 나눈 것이 아니면 null. */
const parentOf = (a: StatusAct): string | null => (spanIdOf(a.code) ? baseCode(a.code) : NUMBERED.test(a.name) ? `${a.src.wbsId}|${a.name.replace(NUMBERED, '')}` : null);
/** 이보다 적으면 접지 않는다. */
const FOLD_MIN = 3;

function fold(b: StatusBook, list: readonly { a: StatusAct; s: WorkStatus }[], time: number): WorkRow[] {
  const total = new Map<string, { done: number; total: number }>();
  for (const a of b.acts) {
    const k = parentOf(a);
    if (!k) continue;
    const t = total.get(k) ?? { done: 0, total: 0 };
    t.total++; if (statusAt(b, a, time) === 'done') t.done++;
    total.set(k, t);
  }
  const out = new Map<string, { row: WorkRow; acts: StatusAct[] }>();
  for (const { a, s } of list) {
    const parent = parentOf(a), parts = parent ? total.get(parent)! : null, folds = !!parts && parts.total >= FOLD_MIN, key = folds ? `${parent}|${s}` : a.code, hit = out.get(key);
    if (hit) {
      hit.row.codes.push(a.code); hit.acts.push(a);
      hit.row.planStart = Math.min(hit.row.planStart, a.planStart); hit.row.planEnd = Math.max(hit.row.planEnd, a.planEnd);
      hit.row.start = Math.min(hit.row.start, a.start); hit.row.end = Math.max(hit.row.end, a.end);
    } else out.set(key, { acts: [a], row: { key, codes: [a.code], name: a.name, status: s, planStart: a.planStart, planEnd: a.planEnd, start: a.start, end: a.end, parts: folds ? parts : null, act: a } });
  }
  return [...out.values()].map(({ row, acts }) => {
    if (acts.length < 2) return row;
    return { ...row, name: spansTitle(acts) || `${row.name.replace(NUMBERED, '')} ${acts.length}건` };
  });
}

/** 「지금·늦은 작업」(늦음 → 진행 → 기록 없음) 또는 「다음 4주」에 시작할 작업. */
export function workRows(b: StatusBook, time: number, filter: Exclude<WorkFilter, 'all'>): WorkRow[] {
  const until = endOfDay(time) + SOON_DAYS * DAY;
  const picked = b.acts.map((a) => ({ a, s: statusAt(b, a, time) }))
    .filter(({ a, s }) => (filter === 'soon' ? s === 'future' && Math.max(a.planStart, a.start) <= until : s === 'late' || s === 'active' || s === 'silent'));
  const rank = (s: WorkStatus) => WORK_STATUS_ORDER.indexOf(s);
  return fold(b, picked, time).sort((x, y) => rank(x.status) - rank(y.status) || x.planStart - y.planStart || x.key.localeCompare(y.key));
}

/** 상태별 작업 수 — 나눈 작업은 하나로 센다(공정표 줄 수와 같게). */
export function statusCounts(b: StatusBook, time: number): Record<WorkStatus, number> {
  const out: Record<WorkStatus, number> = { done: 0, active: 0, late: 0, silent: 0, future: 0 };
  for (const r of fold(b, b.acts.map((a) => ({ a, s: statusAt(b, a, time) })), time)) out[r.status]++;
  return out;
}

/** 그날까지의 실적(%). 시작 기록이 없으면 null. */
export function donePct(b: StatusBook, a: StatusAct, time: number): number | null {
  return b.known && a.src.actualStart ? Math.round(fractionOf(a.src, endOfDay(time), 'actual', true) * 100) : null;
}
