/**
 * 현장 공정률 자동 계산(방향 문서 2단계): 확정 공정표(계획) + 실적(P6 · 모델 속성 A5 · 공사일보 진도율) + 작업별 공사비 → 월별 계획·실적.
 * 순수 계산. 공정현황·사업개요가 같은 값을 쓴다 — 저장하지 않고 볼 때마다 계산한다(원본은 한 곳, D46).
 * 실적은 기록된 만큼만(D47): 기록이 없는 작업, 시작만 있고 진도율이 없는 작업은 0 으로 두고 「확인할 작업」으로 알린다.
 */
import { parseXerDate, type P6Activity, type P6Schedule } from '../p6/schedule';
import { fractionOf, groupOfActivity, hasActuals, isUnmeasured, monthEnd, monthsOf, prevMonth, progressOf, weightOf, ymOf } from './earned';
import { spanRange } from './spans';
import { actWhere } from './today';

/** 공정표가 확정된 구조물 하나. schedule 은 실적을 넣은 것(applyActuals). */
export interface ProgressTarget {
  id: string;
  name: string;
  source: string;
  schedule: P6Schedule;
  cost: ReadonlyMap<string, number>;
  /** 공사비가 어디서 왔나(confirmedLoad.ts CostBasis)와 금액이 적히지 않아 무게가 0 인 작업. */
  basis?: 'split' | 'p6' | null;
  unpriced?: readonly P6Activity[];
}
export interface ProgressMonth {
  ym: string;
  /** 월말(이번 달은 오늘) 계획·실적 누계 %. 앞으로의 달은 실적이 null. */
  planned: number;
  actual: number | null;
  /** 그 달에 늘어난 실적의 공사비(원). 공사비가 없으면 null. */
  billing: number | null;
  /** 오늘이 든 달. */
  current: boolean;
}
/** 손봐야 할 작업 한 줄. */
export interface ProgressGap { setup: string; code: string; name: string; where: string; plannedStart: string; plannedFinish: string; weight: number; /** 경간 작업이면 원작업과 경간(목록에서는 한 줄로 묶는다). */ span?: { id: string; of: string } }
export interface ProgressRow { name: string; total: number; planned: number; actual: number | null }
export interface SiteProgress {
  /** 공사비로 잰 값인가(아니면 작업 기간). */
  weighted: boolean;
  /** 실적 기록이 하나라도 있는가. */
  known: boolean;
  /** 오늘까지 계획·실적 누계 %. */
  planned: number;
  actual: number | null;
  /** 잰 공사비 합(원) — weighted 일 때. */
  total: number;
  months: ProgressMonth[];
  targets: (ProgressRow & { id: string; source: string; basis: 'split' | 'p6' | null; groups: ProgressRow[] })[];
  /** 공사비로 재는데 금액이 없어 공정률에 안 잡히는 작업(P6 계약금액 기준일 때). */
  unpriced: P6Activity[];
  /** 계획상 끝났는데 실적 기록이 없는 작업(무거운 것 먼저). */
  missing: ProgressGap[];
  /** 시작했고 계획 끝이 지났는데 안 끝난 작업. */
  overdue: ProgressGap[];
  /** 시작만 적히고 진도율이 없어 0 으로 센 작업과, 그 작업들이 전체에서 차지하는 무게(%) — 실적이 이만큼까지 낮게 보일 수 있다. */
  unmeasured: ProgressGap[];
  unmeasuredPct: number;
}

const pct1 = (f: number) => Math.round(f * 1000) / 10;
const d10 = (s: string | null | undefined) => (s ?? '').slice(0, 10);
const dayEnd = (date: string) => parseXerDate(`${date} 23:59`)!;
const isMile = (a: P6Activity) => a.taskType === 'TT_Mile' || a.taskType === 'TT_FinMile';

export function siteProgress(targets: readonly ProgressTarget[], today: string): SiteProgress | null {
  if (!targets.length) return null;
  // 구조물마다 단위가 다르면 더할 수 없다: 모두 공사비가 있을 때만 공사비로, 아니면 모두 기간으로.
  const weighted = targets.every((t) => t.cost.size > 0);
  const none: ReadonlyMap<string, number> = new Map();
  const costOf = (t: ProgressTarget) => (weighted ? t.cost : none);
  const now = dayEnd(today);
  const known = targets.some((t) => hasActuals(t.schedule));
  const at = (t: number) => {
    let total = 0, plan = 0, act = 0;
    for (const x of targets) { const p = progressOf(x.schedule, costOf(x), t); total += p.total; plan += p.planned * p.total; act += (p.actual ?? 0) * p.total; }
    return { total, plan: total ? plan / total : 0, act: total ? act / total : 0 };
  };

  const dates = targets.flatMap((t) => t.schedule.activities.flatMap((a) => [a.plannedStart, a.plannedFinish, a.actualStart, a.actualFinish].map(parseXerDate).filter((x): x is number => x !== null)));
  const range = dates.length ? { start: dates.reduce((m, x) => Math.min(m, x), Infinity), end: dates.reduce((m, x) => Math.max(m, x), -Infinity) } : null;
  const thisYm = ymOf(now);
  const months: ProgressMonth[] = (range ? monthsOf({ start: range.start, end: Math.max(range.end, now) }) : []).map((ym) => {
    const current = ym === thisYm, past = ym <= thisYm;
    const p = at(current ? now : monthEnd(ym)), before = past && known ? at(monthEnd(prevMonth(ym))) : null;
    return { ym, planned: pct1(p.plan), actual: before ? pct1(p.act) : null, billing: before && weighted ? Math.round((p.act - before.act) * p.total) : null, current };
  });

  const missing: ProgressGap[] = [], overdue: ProgressGap[] = [], unmeasured: ProgressGap[] = [];
  const rows = targets.map((t) => {
    const cost = costOf(t), by = cost.size ? cost : null, p = progressOf(t.schedule, cost, now);
    const groupOf = groupOfActivity(t.schedule), groups = new Map<string, { total: number; plan: number; act: number }>();
    const tKnown = hasActuals(t.schedule);
    for (const a of t.schedule.activities) {
      const w = weightOf(a, by), ps = d10(a.plannedStart ?? a.start), pf = d10(a.plannedFinish ?? a.finish);
      if (w > 0) {
        const g = groupOf(a), row = groups.get(g) ?? { total: 0, plan: 0, act: 0 };
        row.total += w; row.plan += w * fractionOf(a, now, 'plan', tKnown); if (tKnown) row.act += w * fractionOf(a, now, 'actual', tKnown);
        groups.set(g, row);
      }
      if (isMile(a) || a.taskType === 'TT_LOE' || a.taskType === 'TT_WBS' || !known) continue;
      const gap = (): ProgressGap => ({ setup: t.id, code: a.code, name: a.name, where: actWhere(t.schedule, a.wbsId), plannedStart: ps, plannedFinish: pf, weight: w, ...(a.span ? { span: { id: a.span.id, of: a.span.of } } : {}) });
      if (a.actualFinish) continue;
      if (!a.actualStart) { if (pf && pf < today) missing.push(gap()); continue; }
      if (pf && pf < today) overdue.push(gap());
      if (isUnmeasured(a, now) && w > 0) unmeasured.push(gap());
    }
    return { id: t.id, name: t.name, source: t.source, basis: t.basis ?? null, total: Math.round(p.total), planned: pct1(p.planned), actual: p.actual === null ? null : pct1(p.actual),
      groups: [...groups].map(([name, g]): ProgressRow => ({ name, total: Math.round(g.total), planned: pct1(g.plan / g.total), actual: tKnown ? pct1(g.act / g.total) : null })) };
  });
  const heavy = (a: ProgressGap, b: ProgressGap) => b.weight - a.weight || a.plannedFinish.localeCompare(b.plannedFinish);
  const p = at(now);
  return { weighted, known, unpriced: weighted ? targets.flatMap((t) => t.unpriced ?? []) : [], planned: pct1(p.plan), actual: known ? pct1(p.act) : null, total: Math.round(p.total), months, targets: rows,
    missing: bySpan(missing).sort(heavy), overdue: bySpan(overdue).sort(heavy), unmeasured: bySpan(unmeasured).sort(heavy), unmeasuredPct: p.total ? pct1(unmeasured.reduce((n, g) => n + g.weight, 0) / p.total) : 0 };
}

/** 같은 작업의 경간들을 한 줄로: 「WPC거더 거치 S3~S47」. */
function bySpan(list: readonly ProgressGap[]): ProgressGap[] {
  const out: ProgressGap[] = [], groups = new Map<string, { row: ProgressGap; ids: string[]; base: string }>();
  for (const g of list) {
    if (!g.span) { out.push(g); continue; }
    const key = `${g.setup}|${g.span.of}`, cur = groups.get(key);
    if (!cur) { const row = { ...g }; groups.set(key, { row, ids: [g.span.id], base: g.name.slice(0, -g.span.id.length).trim() }); out.push(row); continue; }
    cur.ids.push(g.span.id); cur.row.weight += g.weight;
    if (g.plannedStart < cur.row.plannedStart) cur.row.plannedStart = g.plannedStart;
    if (g.plannedFinish > cur.row.plannedFinish) cur.row.plannedFinish = g.plannedFinish;
  }
  for (const { row, ids, base } of groups.values()) row.name = `${base} ${spanRange(ids)}`;
  return out;
}

/** 공정현황 표 한 줄: 자동 값, 사람이 고친 달은 고친 값(자동 값은 곁에 남긴다). */
export interface MonthLine {
  ym: string;
  planned: number;
  actual: number | null;
  billing: number | null;
  current: boolean;
  /** 고친 기록(monthly_records) id — 지우면 자동 값으로 돌아간다. */
  editId: string | null;
  auto: ProgressMonth | null;
}
export function monthLines(auto: readonly ProgressMonth[], manual: readonly { id: string; ym: string; planned_pct: number; actual_pct: number; billing_amount: number }[]): MonthLine[] {
  const out = new Map<string, MonthLine>(auto.map((m) => [m.ym, { ym: m.ym, planned: m.planned, actual: m.actual, billing: m.billing, current: m.current, editId: null, auto: m }]));
  for (const r of manual) {
    const base = out.get(r.ym);
    out.set(r.ym, { ym: r.ym, planned: Number(r.planned_pct), actual: Number(r.actual_pct), billing: Number(r.billing_amount), current: base?.current ?? false, editId: r.id, auto: base?.auto ?? null });
  }
  return [...out.values()].sort((a, b) => a.ym.localeCompare(b.ym));
}

/** 진도율이 없어 0 으로 센 작업이 있으면 한 줄로(없으면 빈 글) — 큰 숫자 곁에 늘 붙인다. */
export function unmeasuredText(p: Pick<SiteProgress, 'unmeasured' | 'unmeasuredPct' | 'weighted'>): string {
  return p.unmeasured.length ? `진도율 없는 작업 ${p.unmeasured.length}개(${p.weighted ? '공사비' : '기간'}의 ${p.unmeasuredPct.toFixed(1)}%)는 0%로 계산` : '';
}

/** 지금 공정률: 이번 달을 고쳤으면 고친 값, 아니면 자동 값. */
export function currentLine(lines: readonly MonthLine[]): MonthLine | null {
  return lines.find((l) => l.current) ?? null;
}
