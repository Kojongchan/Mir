// 공정·공사비(4D/5D) → 기성·공정현황(D40 8번): 확정 공정표 + 작업별 공사비로 월말 기준 계획·실적 공정률과 공종별 기성을 계산한다.
//
// 순수 계산(화면·DB 비의존). 진척은 기간 안에서 선형(timeline.ts 와 같은 가정).
//  - 계획: 계획(목표) 시작·종료(없으면 현재 일정).
//  - 실적: 실적 시작·종료가 있는 작업만 — 끝났으면 1, 시작만 했으면 실적 시작 ~ 현재 종료 사이 선형(끝나기 전엔 최대 0.99), 안 했으면 0.
//    공정표에 실적 날짜가 하나도 없으면(P6 내보내기에 실적이 빠진 경우가 많다) 「계획대로 진행」(현재 일정)으로 보고 그 사실을 알린다.
// 금액은 작업별 공사비(수량분개 배분, 계약 기준)를 가중치로 쓴다. 공사비가 없으면 기간 가중 공정률만.

import { parseXerDate, type P6Activity, type P6Schedule } from '../p6/schedule';

const DAY = 86_400_000;
const isWork = (a: P6Activity) => a.taskType !== 'TT_LOE' && a.taskType !== 'TT_WBS';

/** 'YYYY-MM' 의 말일 끝(로컬). */
export function monthEnd(ym: string): number {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m, 0, 23, 59, 59, 999).getTime();
}
/** 앞 달 'YYYY-MM'. */
export function prevMonth(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
export function ymOf(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

const linear = (s: number | null, e: number | null, t: number) => {
  if (s === null || e === null) return 0;
  if (t <= s) return 0;
  if (t >= e) return 1;
  return (t - s) / Math.max(e - s, 1);
};

export function hasActuals(s: P6Schedule): boolean {
  return s.activities.some(a => isWork(a) && (a.actualStart || a.actualFinish));
}

/** 작업 하나의 t 시점 진척(0~1). */
export function fractionOf(a: P6Activity, t: number, mode: 'plan' | 'actual', actualsKnown: boolean): number {
  if (mode === 'plan') return linear(parseXerDate(a.plannedStart ?? a.start), parseXerDate(a.plannedFinish ?? a.finish), t);
  if (!actualsKnown) return linear(parseXerDate(a.start), parseXerDate(a.finish), t);
  const af = parseXerDate(a.actualFinish), as = parseXerDate(a.actualStart);
  if (af !== null && af <= t) return 1;
  if (as === null || as > t) return 0;
  return Math.min(0.99, linear(as, parseXerDate(a.finish), t));
}

/** 작업 → 공종: 대상 WBS(맨 위가 하나면 그것) 바로 아래 단계 이름(예 '하부공'). 프로젝트 노드(path '')는 건너뛴다. */
export function groupOfActivity(s: P6Schedule): (a: P6Activity) => string {
  const byId = new Map(s.wbs.map(w => [w.id, w]));
  const real = s.wbs.filter(w => w.path !== '');
  const tops = real.filter(w => !w.parentId || !byId.has(w.parentId) || byId.get(w.parentId)!.path === '');
  const single = tops.length === 1 ? tops[0].id : null;
  return (a: P6Activity) => {
    const chain: string[] = [];
    for (let w = byId.get(a.wbsId), i = 0; w && i < 64; i++, w = w.parentId ? byId.get(w.parentId) : undefined) if (w.path !== '') chain.unshift(w.id);
    if (!chain.length) return '(WBS 없음)';
    const idx = single && chain[0] === single && chain.length > 1 ? 1 : 0;
    const g = byId.get(chain[idx])!;
    return g.name || g.code;
  };
}

export interface EarnedGroup {
  group: string;
  /** 공종 배분 공사비(계약 기준) 합. */
  contract: number;
  /** 전월 말까지 실적 누계. */
  prev: number;
  /** 이번 달 실적(금회). */
  current: number;
  /** 이번 달 말까지 계획 누계. */
  planned: number;
}

export interface EarnedMonth {
  ym: string;
  /** 계획·실적 공정률(0~1, 공사비 가중 — 공사비가 없으면 기간 가중). */
  plannedPct: number;
  actualPct: number;
  /** 이번 달 실적 공사비(금회 기성). */
  billing: number;
  groups: EarnedGroup[];
  total: number;
  actualsKnown: boolean;
  weighted: boolean;
}

/** 한 달(월말 기준)의 공정률·공종별 기성. cost: 작업(Activity ID) → 공사비. */
export function earnedMonth(s: P6Schedule, cost: ReadonlyMap<string, number>, ym: string): EarnedMonth {
  const t = monthEnd(ym), t0 = monthEnd(prevMonth(ym));
  const actualsKnown = hasActuals(s);
  const weighted = cost.size > 0;
  const groupOf = groupOfActivity(s);
  const groups = new Map<string, EarnedGroup>();
  let total = 0, plan = 0, act = 0, actPrev = 0;
  for (const a of s.activities) {
    if (!isWork(a)) continue;
    const w = weighted ? cost.get(a.code) ?? 0 : Math.max(0, a.durationDays) || (parseXerDate(a.finish)! - parseXerDate(a.start)!) / DAY || 0;
    if (!(w > 0)) continue;
    const fp = fractionOf(a, t, 'plan', actualsKnown), fa = fractionOf(a, t, 'actual', actualsKnown), fa0 = fractionOf(a, t0, 'actual', actualsKnown);
    total += w; plan += w * fp; act += w * fa; actPrev += w * fa0;
    if (!weighted) continue;
    const g = groupOf(a);
    const row = groups.get(g) ?? { group: g, contract: 0, prev: 0, current: 0, planned: 0 };
    row.contract += w; row.prev += w * fa0; row.current += w * (fa - fa0); row.planned += w * fp;
    groups.set(g, row);
  }
  return {
    ym,
    plannedPct: total ? plan / total : 0,
    actualPct: total ? act / total : 0,
    billing: weighted ? act - actPrev : 0,
    groups: [...groups.values()].map(g => ({ ...g, prev: Math.round(g.prev), current: Math.round(g.current), planned: Math.round(g.planned), contract: Math.round(g.contract) })),
    total: Math.round(total),
    actualsKnown,
    weighted,
  };
}

/** 공정표 기간의 달 목록('YYYY-MM'), 처음부터 끝까지. */
export function monthsOf(range: { start: number; end: number }): string[] {
  const out: string[] = [];
  const d = new Date(range.start); d.setDate(1); d.setHours(0, 0, 0, 0);
  for (let i = 0; d.getTime() <= range.end && i < 600; i++) { out.push(ymOf(d.getTime())); d.setMonth(d.getMonth() + 1); }
  return out;
}
