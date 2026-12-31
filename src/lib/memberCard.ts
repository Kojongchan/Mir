/**
 * 부재 카드(방향 문서 1단계) — 3D 에서 고른 부재 하나가 모든 정보의 입구: 공정·공사비·일보·TBM·이슈·기준 자료를 한 창에.
 * 순수 계산. 부재 ↔ 작업은 6단계 BIM 연결(없으면 모델 코드)을 거꾸로 쓴다 — 새로 입력하는 것은 없다(CDE: 정보는 한 곳에, D46).
 */
import type { P6Activity, P6Schedule } from './p6/schedule';
import { baseCode } from './sim45d/spans';
import { actWhere, mergeActual, progressText, type DailyActual, type DayProgress } from './sim45d/today';

/** plan-*: 실적 기록이 없어 계획 날짜로만 본 상태 — 실제로 끝났다고 말하지 않는다. */
export type MemberState = 'future' | 'active' | 'late' | 'done' | 'plan-active' | 'plan-done';
export const MEMBER_STATE_LABEL: Record<MemberState, string> = {
  future: '예정', active: '진행', late: '지연', done: '완료', 'plan-active': '기록 없음', 'plan-done': '기록 없음',
};

export interface Actual { start: string; finish: string | null }
/** 실적이 어디에 적혀 있는가 — 4D 도 같은 순서·같은 규칙(P6 에 있으면 그것, 아니면 모델 속성 + 일보). */
export type ActualSource = 'p6' | 'model' | 'log';
export const ACTUAL_SOURCE_LABEL: Record<ActualSource, string> = { p6: 'P6 공정표', model: '모델 속성', log: '공사일보' };

/** 공정 설정(대상) 하나에서 카드가 쓰는 것. */
export interface MemberSetup {
  id: string;
  name: string;
  /** 확정 공정표가 무엇인지(채택안·올린 P6). */
  source: string;
  /** 계획 그대로의 공정표(실적을 넣기 전). */
  schedule: P6Schedule;
  /** 일보에 적힌 실적: 작업 코드 → 시작·완료. */
  actuals: ReadonlyMap<string, Pick<DailyActual, 'start' | 'finish' | 'marks'>>;
  /** 모델 속성의 실적(A5 실시공정)도 쓰는 대상인가(자료에 모델을 고른 대상 — 4D 와 같게). */
  modelDates: boolean;
  /** 작업 코드 → 공사비(계약 기준). */
  cost: ReadonlyMap<string, number>;
  /** 6단계 BIM 연결을 저장한 날. */
  linkedAt: string | null;
}

export interface MemberAct {
  key: string;
  setup: string;
  setupName: string;
  code: string;
  name: string;
  where: string;
  planStart: string;
  planFinish: string;
  /** 합친 실적(상태 판단용)과 적힌 곳별 실적. */
  actual: Actual | null;
  sources: (Actual & { from: ActualSource })[];
  /** 공사일보에 마지막으로 적은 진도율(누계 %). */
  pct: number | null;
  state: MemberState;
  cost: number | null;
  /** 이 작업에 연결된 부재 수와 그중 지금 고른 것. */
  members: number;
  picked: number;
}

export interface MemberEvent {
  kind: 'log' | 'tbm' | 'issue';
  date: string;
  title: string;
  note: string;
  id: string;
}

export const actKey = (setup: string, code: string) => `${setup}|${code}`;
const d10 = (s: string | null | undefined) => (s ?? '').slice(0, 10);

/** 실적이 있으면 실적으로(시작했는데 계획 끝이 지났으면 「늦음」), 없으면 plan-*(화면에는 「기록 없음」, D55) — 실적을 안 적는 현장을 모두 늦음이나 완료로 보이지 않게. */
export function memberState(planStart: string, planFinish: string, actual: { start: string | null; finish: string | null }, today: string): MemberState {
  if (actual.finish && actual.finish <= today) return 'done';
  if (actual.start && actual.start <= today) return planFinish && planFinish < today ? 'late' : 'active';
  if (planFinish && planFinish < today) return 'plan-done';
  return planStart && planStart <= today ? 'plan-active' : 'future';
}

/** 작업 → 부재(요소 노드) 연결을 뒤집어, 부재 아래 형상까지 포함한 「노드 → 작업들」. */
export function nodesToActs(byAct: ReadonlyMap<string, readonly number[]>, subtree: (id: number) => readonly number[]): Map<number, string[]> {
  const out = new Map<number, string[]>();
  for (const [key, ids] of byAct) for (const id of ids) for (const n of subtree(id)) {
    const l = out.get(n);
    if (l) { if (!l.includes(key)) l.push(key); } else out.set(n, [key]);
  }
  return out;
}

/** 고른 객체들에 걸린 작업(객체 자신 → 아래 부재들). 진행·늦음 먼저, 그다음 계획 시작순. */
export function memberActs(
  selection: readonly number[], byAct: ReadonlyMap<string, readonly number[]>, nodeActs: ReadonlyMap<number, readonly string[]>,
  subtree: (id: number) => readonly number[], setups: readonly MemberSetup[], today: string,
  modelActuals: ReadonlyMap<string, Actual> = new Map(),
): MemberAct[] {
  const keys = new Set<string>();
  const inside = new Set<number>();
  for (const id of selection) for (const n of subtree(id)) { inside.add(n); for (const k of nodeActs.get(n) ?? []) keys.add(k); }
  const byId = new Map(setups.map((s) => [s.id, s]));
  const out: MemberAct[] = [];
  for (const key of keys) {
    const at = key.indexOf('|'), setup = byId.get(key.slice(0, at)), code = key.slice(at + 1);
    const a = setup?.schedule.activities.find((x) => x.code === code);
    if (!setup || !a) continue;
    out.push(toMemberAct(setup, a, byAct.get(key) ?? [], inside, nodeActs, key, today, modelActuals.get(key)));
  }
  const rank: Record<MemberState, number> = { late: 0, active: 1, 'plan-active': 2, future: 3, 'plan-done': 4, done: 5 };
  return out.sort((a, b) => rank[a.state] - rank[b.state] || a.planStart.localeCompare(b.planStart) || a.code.localeCompare(b.code));
}

function toMemberAct(setup: MemberSetup, a: P6Activity, ids: readonly number[], inside: ReadonlySet<number>,
  nodeActs: ReadonlyMap<number, readonly string[]>, key: string, today: string, model?: Actual): MemberAct {
  const log = setup.actuals.get(a.code);
  const sources: MemberAct['sources'] = a.actualStart ? [{ from: 'p6', start: d10(a.actualStart), finish: d10(a.actualFinish) || null }]
    : [...(model ? [{ from: 'model' as const, start: model.start, finish: model.finish }] : []), ...(log ? [{ from: 'log' as const, start: log.start, finish: log.finish }] : [])];
  const actual = sources.length > 1 ? mergeActual<Actual>(sources[0], sources[1]) : sources[0] ? { start: sources[0].start, finish: sources[0].finish } : null;
  const planStart = d10(a.plannedStart ?? a.start), planFinish = d10(a.plannedFinish ?? a.finish);
  // 고른 것이 부재의 형상(아래 노드)이면 그 부재 하나를 고른 것으로 센다.
  const picked = ids.filter((id) => inside.has(id)).length || ([...inside].some((n) => nodeActs.get(n)?.includes(key)) ? 1 : 0);
  return {
    key, setup: setup.id, setupName: setup.name, code: a.code, name: a.name, where: actWhere(setup.schedule, a.wbsId),
    planStart, planFinish, actual, sources, pct: log?.marks?.at(-1)?.pct ?? null,
    state: memberState(planStart, planFinish, actual ?? { start: null, finish: null }, today),
    cost: setup.cost.get(a.code) ?? null, members: ids.length, picked,
  };
}

/** 이력: 이 작업이 적힌 일보·TBM, 이 부재를 가리키는 TBM(작업 위치)·이슈. 최근 것부터. */
export function memberEvents(input: {
  acts: readonly MemberAct[];
  /** 고른 부재를 가리키는 외부 ID 인가(TBM 작업 위치·이슈 앵커). */
  touches: (externalIds: readonly string[]) => boolean;
  logs: readonly { id: string; log_date: string; progress: readonly DayProgress[] }[];
  tbms: readonly { id: string; work_date: string; title: string; crew: string | null; objects: readonly string[]; acts: readonly { setup: string; code: string }[] }[];
  issues: readonly { id: string; title: string; created_at: string; status: string; objects: readonly string[] }[];
}): MemberEvent[] {
  const keys = new Set(input.acts.flatMap((a) => [a.key, actKey(a.setup, baseCode(a.code))])); // 경간으로 나누기 전에 작업 전체로 적은 것도
  const out: MemberEvent[] = [];
  for (const l of input.logs) {
    const hits = l.progress.filter((p) => keys.has(actKey(p.setup, p.code)));
    if (hits.length) out.push({ kind: 'log', date: l.log_date, id: l.id, title: '공사일보', note: hits.map((p) => `${p.name.split(' ').slice(-2).join(' ')} ${progressText(p)}`).join(' · ') });
  }
  for (const t of input.tbms) {
    if (t.acts.some((a) => keys.has(actKey(a.setup, a.code))) || (t.objects.length > 0 && input.touches(t.objects))) {
      out.push({ kind: 'tbm', date: t.work_date, id: t.id, title: t.title, note: t.crew ?? '' });
    }
  }
  for (const i of input.issues) if (i.objects.length > 0 && input.touches(i.objects)) out.push({ kind: 'issue', date: d10(i.created_at), id: i.id, title: i.title, note: i.status });
  return out.sort((a, b) => b.date.localeCompare(a.date) || a.kind.localeCompare(b.kind));
}

/** 계획 날짜 기준으로 남은·지난 날(진척이 아니라 날짜). 끝난 작업은 빈 글. */
export function planNote(a: Pick<MemberAct, 'state' | 'planStart' | 'planFinish'>, today: string): string {
  const days = (iso: string) => Math.round((Date.parse(iso) - Date.parse(today)) / 86_400_000);
  if (a.state === 'future') return a.planStart ? `착수 ${days(a.planStart)}일 전` : '';
  if (a.state === 'late') return `계획 종료일 ${-days(a.planFinish)}일 경과`;
  if (a.state !== 'active' && a.state !== 'plan-active') return '';
  const left = days(a.planFinish);
  return left > 0 ? `잔여 ${left}일` : left === 0 ? '금일 종료' : '';
}
