/**
 * 메뉴 연계(상세기획안 0-6) — 공정(4D)의 「오늘 할 작업」과 공사일보의 「공정 실적」을 잇는 순수 계산.
 *  ① 4D → TBM: 그날 계획(또는 일보에 시작이 적혀 아직 안 끝난) 작업 → TBM 「오늘 작업」 줄. 작업에 6단계로 연결한 부재가
 *     그대로 작업 위치(BIM)가 된다(글로 찾지 않아 정확).
 *  ③ 공사일보 → 4D: 일보에 적은 공정 실적(진행·완료) → 작업의 실적 시작·완료일 → 4D 색칠·공정률·기성.
 * 공통 열쇠는 날짜 + 작업 코드(공정 설정 id 포함) + 위치(BIM 부재).
 */
import type { P6Schedule } from '../p6/schedule';
import type { ActivityActual, ModelActuals } from './modelActuals';
import type { LinkSet } from './setup';
import { linkEntries } from './viewerLinks';

/** 일보에 적는 공정 실적 한 줄(daily_logs.progress, 0056). */
export interface DayProgress {
  /** 공정 설정(sim45d_setup) id. */
  setup: string;
  /** 작업 코드(Activity ID). */
  code: string;
  /** 사람이 읽는 이름(「연제교 상선 하부공 P21 코핑시공」). */
  name: string;
  /** work = 오늘 진행, done = 오늘 완료. */
  state: 'work' | 'done';
}

/** TBM 줄·이슈 등에 붙이는 공정 작업 참조. */
export interface ActRef { setup: string; code: string }

export interface TodayAct extends ActRef {
  setupName: string;
  name: string;
  /** WBS 이름 사슬(「연제교 상선 하부공 P21」). */
  where: string;
  /** TBM 작업 줄·일보에 쓸 글(where + 작업 이름). */
  text: string;
  plannedStart: string;
  plannedFinish: string;
  /** 일보 실적으로 시작한 날(없으면 null). */
  started: string | null;
  /** 계획 끝이 지났는데 아직 안 끝남. */
  late: boolean;
}

const d10 = (s: string | null | undefined) => (s ?? '').slice(0, 10);
const NOT_WORK = new Set(['TT_Mile', 'TT_FinMile', 'TT_LOE', 'TT_WBS']);

/** WBS 이름 사슬 — 위에서 아래로, 바로 위와 같은 이름은 한 번만. */
export function actWhere(s: Pick<P6Schedule, 'wbs'>, wbsId: string): string {
  const byId = new Map(s.wbs.map((w) => [w.id, w]));
  const chain: string[] = [];
  for (let w = byId.get(wbsId), guard = 0; w && guard < 20; w = w.parentId ? byId.get(w.parentId) : undefined, guard++) chain.unshift(w.name.trim());
  return chain.filter((n, i) => n && n !== chain[i - 1]).join(' ');
}

/** 일보 실적(여러 날) → 작업별 시작·완료일. 시작 = 처음 적힌 날, 완료 = 처음 「완료」로 적힌 날. */
export function dailyActuals(rows: readonly { log_date: string; progress?: readonly DayProgress[] | null }[], setup: string): Map<string, { start: string; finish: string | null; days: number }> {
  const out = new Map<string, { start: string; finish: string | null; days: number }>();
  for (const r of [...rows].sort((a, b) => a.log_date.localeCompare(b.log_date))) {
    for (const p of r.progress ?? []) {
      if (p.setup !== setup || !p.code) continue;
      const cur = out.get(p.code) ?? { start: r.log_date, finish: null, days: 0 };
      cur.days += 1;
      if (p.state === 'done' && !cur.finish) cur.finish = r.log_date;
      out.set(p.code, cur);
    }
  }
  return out;
}

/** 그날 할 작업: 계획 기간에 그날이 들고 아직 안 끝난 작업 + 일보로 시작했고 아직 안 끝난 작업(계획보다 늦음). */
export function activitiesOn(s: P6Schedule, date: string, setup: { id: string; name: string }, actual: ReadonlyMap<string, { start: string; finish: string | null }> = new Map()): TodayAct[] {
  const out: TodayAct[] = [];
  for (const a of s.activities) {
    if (NOT_WORK.has(a.taskType)) continue;
    const ps = d10(a.plannedStart ?? a.start), pf = d10(a.plannedFinish ?? a.finish);
    if (!ps || !pf) continue;
    const act = actual.get(a.code);
    const finished = act?.finish ?? (d10(a.actualFinish) || null);
    if (finished && finished < date) continue;
    const started = act?.start ?? (d10(a.actualStart) || null);
    const planned = ps <= date && date <= pf;
    const running = !!started && started <= date && !finished;
    if (!planned && !running) continue;
    const where = actWhere(s, a.wbsId);
    out.push({
      setup: setup.id, setupName: setup.name, code: a.code, name: a.name, where,
      text: `${where} ${a.name}`.trim(), plannedStart: ps, plannedFinish: pf,
      started, late: pf < date && !finished,
    });
  }
  return out.sort((a, b) => Number(b.late) - Number(a.late) || a.plannedStart.localeCompare(b.plannedStart) || a.code.localeCompare(b.code));
}

/** 일보 실적 → 4D 실적 형식(모델 실적과 같은 모양 — applyActuals 가 그대로 쓴다). */
export function dailyToActuals(map: ReadonlyMap<string, { start: string; finish: string | null; days: number }>, codes: ReadonlySet<string>): ModelActuals | null {
  const byCode = new Map<string, ActivityActual>();
  let latest: string | null = null;
  for (const [code, v] of map) {
    if (!codes.has(code)) continue;
    byCode.set(code, { start: v.start, finish: v.finish, objects: v.days, done: v.finish ? v.days : 0 });
    for (const d of [v.start, v.finish]) if (d && (!latest || d > latest)) latest = d;
  }
  return byCode.size ? { byCode, dated: byCode.size, linked: byCode.size, latest } : null;
}

/** 한 작업의 두 실적: 시작은 더 이른 날, 완료는 둘 중 있는 것(둘 다면 더 늦은 날 — 다 끝난 날). 4D 와 부재 카드가 같이 쓴다. */
export function mergeActual<T extends { start: string; finish: string | null }>(x: T, y: T): { start: string; finish: string | null } {
  return { start: x.start < y.start ? x.start : y.start, finish: x.finish && y.finish ? (x.finish > y.finish ? x.finish : y.finish) : x.finish ?? y.finish };
}

/** 모델 실적 + 일보 실적(작업마다 mergeActual). */
export function mergeActuals(a: ModelActuals | null, b: ModelActuals | null): ModelActuals | null {
  if (!a) return b; if (!b) return a;
  const byCode = new Map<string, ActivityActual>(a.byCode);
  for (const [code, x] of b.byCode) {
    const y = byCode.get(code);
    if (!y) { byCode.set(code, x); continue; }
    byCode.set(code, { ...mergeActual(x, y), objects: y.objects + x.objects, done: y.done + x.done });
  }
  const latest = [a.latest, b.latest].filter(Boolean).sort().at(-1) ?? null;
  return { byCode, dated: a.dated + b.dated, linked: a.linked + b.linked, latest };
}

/** 고른 작업들에 연결된 부재를 통합모델 속성 색인에서 찾을 항목(IfcGUID·UniqueId·모델 코드). */
export function actEntries(links: LinkSet['links'], codes: readonly string[]): string[] {
  const want = new Set(codes);
  return linkEntries(links.filter((l) => want.has(l.code)), codes);
}

/** 일보 실적 줄 합치기 — 같은 작업이면 상태만 바꾸고, 없던 것은 더한다. */
export function mergeProgress(cur: readonly DayProgress[], add: readonly DayProgress[]): DayProgress[] {
  const out = cur.map((p) => ({ ...p }));
  for (const a of add) {
    const hit = out.find((p) => p.setup === a.setup && p.code === a.code);
    if (hit) { if (a.state === 'done') hit.state = 'done'; } else out.push({ ...a });
  }
  return out;
}

/** 저장 값 다듬기(이상한 줄 빼기). */
export function cleanProgress(v: unknown): DayProgress[] {
  if (!Array.isArray(v)) return [];
  return v.filter((p): p is DayProgress => !!p && typeof p === 'object' && typeof (p as DayProgress).setup === 'string' && typeof (p as DayProgress).code === 'string')
    .map((p): DayProgress => ({ setup: p.setup, code: p.code, name: String(p.name ?? p.code).slice(0, 200), state: p.state === 'done' ? 'done' : 'work' }))
    .slice(0, 60);
}
