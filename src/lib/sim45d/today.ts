/**
 * 메뉴 연계(상세기획안 0-6) — 공정(4D)의 「오늘 할 작업」과 공사일보의 「공정 실적」을 잇는 순수 계산.
 *  ① 4D → TBM: 그날 계획(또는 일보에 시작이 적혀 아직 안 끝난) 작업 → TBM 「오늘 작업」 줄. 작업에 6단계로 연결한 부재가
 *     그대로 작업 위치(BIM)가 된다(글로 찾지 않아 정확).
 *  ③ 공사일보 → 4D: 일보에 적은 공정 실적(진행·완료) → 작업의 실적 시작·완료일 → 4D 색칠·공정률·기성.
 * 공통 열쇠는 날짜 + 작업 코드(공정 설정 id 포함) + 위치(BIM 부재).
 */
import type { P6Schedule, ProgressMark } from '../p6/schedule';
import type { ActivityActual, ModelActuals } from './modelActuals';
import type { LinkSet } from './setup';
import { baseCode, spanIdOf, spanRange, spreadBase } from './spans';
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
  /** 그날까지의 누계 진도율(%, 0~100). 완료는 100. 안 적었으면 없음 — 지난번 값(처음이면 0)이 그대로 쓰인다. */
  pct?: number;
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

const STRUCTURE = /교(?=[\s(]|$)|터널|정거장|옹벽|환기구|경사갱|박스|BOX/i;
const tops = new WeakMap<P6Schedule['wbs'], ReadonlySet<string>>();
/** 공정표 전체에 걸린 윗단(현장 이름 › 노반 › 공사 › 공구)은 구조물 이름이 나올 때까지 뺀다 — 모든 줄에 똑같이 붙어 글만 길어진다. */
function commonTop(wbs: P6Schedule['wbs']): ReadonlySet<string> {
  const hit = tops.get(wbs);
  if (hit) return hit;
  const kids = new Map<string | null, P6Schedule['wbs'][number][]>(), ids = new Set(wbs.map((w) => w.id)), skip = new Set<string>();
  for (const w of wbs) { const p = w.parentId && ids.has(w.parentId) ? w.parentId : null; (kids.get(p) ?? kids.set(p, []).get(p)!).push(w); }
  let found = false;
  for (let c = kids.get(null) ?? []; c.length; c = kids.get(c[0].id) ?? []) {
    if (c.some((w) => STRUCTURE.test(w.name.trim()))) { found = true; break; }
    if (c.length > 1) break;
    skip.add(c[0].id);
  }
  const out = found ? skip : new Set<string>();
  tops.set(wbs, out);
  return out;
}

/** WBS 이름 사슬 — 위에서 아래로, 바로 위와 같은 이름은 한 번만. */
export function actWhere(s: Pick<P6Schedule, 'wbs'>, wbsId: string): string {
  const byId = new Map(s.wbs.map((w) => [w.id, w])), top = commonTop(s.wbs);
  const chain: string[] = [];
  for (let w = byId.get(wbsId), guard = 0; w && guard < 20; w = w.parentId ? byId.get(w.parentId) : undefined, guard++) if (!top.has(w.id)) chain.unshift(w.name.trim());
  return chain.filter((n, i) => n && n !== chain[i - 1]).join(' ');
}

/** 일보에 적힌 한 작업의 실적. marks = 진도율을 적은 날들(누계 %). */
export interface DailyActual { start: string; finish: string | null; days: number; marks?: ProgressMark[] }

/**
 * 일보 실적(여러 날) → 작업별 시작·완료일과 진도율 기록. 시작 = 처음 적힌 날, 완료 = 「완료」로 적힌 날.
 * 마지막으로 적은 값이 기준이다: 완료로 적은 뒤에 100 % 미만으로 다시 적으면(잘못 적은 것을 고침) 완료가 풀린다.
 */
export function dailyActuals(rows: readonly { log_date: string; progress?: readonly DayProgress[] | null }[], setup: string): Map<string, DailyActual> {
  const out = new Map<string, DailyActual>();
  for (const r of [...rows].sort((a, b) => a.log_date.localeCompare(b.log_date))) {
    for (const p of r.progress ?? []) {
      if (p.setup !== setup || !p.code) continue;
      const cur: DailyActual = out.get(p.code) ?? { start: r.log_date, finish: null, days: 0 };
      cur.days += 1;
      if (p.state === 'done') cur.finish ??= r.log_date;
      else if (p.pct !== undefined) cur.finish = null;
      if (p.pct !== undefined) cur.marks = [...(cur.marks ?? []).filter((m) => m.date !== r.log_date), { date: r.log_date, pct: p.pct }];
      out.set(p.code, cur);
    }
  }
  return out;
}

/** 그날 전까지 마지막으로 적은 진도율(없으면 null) — 일보에 오늘 값을 적을 때의 기준. */
export function lastMark(rows: readonly { log_date: string; progress?: readonly DayProgress[] | null }[], ref: ActRef, before: string): ProgressMark | null {
  let out: ProgressMark | null = null;
  for (const r of rows) for (const p of r.progress ?? []) {
    if (p.setup === ref.setup && p.code === ref.code && p.pct !== undefined && r.log_date < before && (!out || r.log_date >= out.date)) out = { date: r.log_date, pct: p.pct };
  }
  return out;
}

/** 계획대로면 그날 끝에 몇 % 인가(기간 비례, 날짜 단위). */
export function plannedPct(a: Pick<TodayAct, 'plannedStart' | 'plannedFinish'>, date: string): number {
  const day = (s: string) => Math.round(Date.parse(s) / 86_400_000);
  const s = day(a.plannedStart), f = day(a.plannedFinish), t = day(date);
  if (!Number.isFinite(s) || !Number.isFinite(f)) return 0;
  return Math.round(Math.min(1, Math.max(0, (t - s + 1) / (f - s + 1))) * 100);
}

/** 그날 할 작업: 계획 기간에 그날이 들고 아직 안 끝난 작업 + 일보로 시작했고 아직 안 끝난 작업(계획보다 늦음). */
export function activitiesOn(...args: Parameters<typeof openActivities>): TodayAct[] {
  return openActivities(...args).filter((a) => a.today);
}

/** 그날까지 안 끝난 작업 전부 — today 는 그날 할 작업. 나머지는 계획일이 아닌데 한(또는 기록을 빠뜨린) 작업을 일보에 적을 때 찾는다. */
export function openActivities(s: P6Schedule, date: string, setup: { id: string; name: string }, actual: ReadonlyMap<string, { start: string; finish: string | null }> = new Map()): (TodayAct & { today: boolean })[] {
  const out: (TodayAct & { today: boolean })[] = [];
  for (const a of s.activities) {
    if (NOT_WORK.has(a.taskType)) continue;
    const ps = d10(a.plannedStart ?? a.start), pf = d10(a.plannedFinish ?? a.finish);
    if (!ps || !pf) continue;
    const act = actual.get(a.code);
    // 경간으로 펼치기 전에 원작업에 적은 완료는 경간에도 완료다(시작은 어느 경간인지 모른다)
    const finished = act?.finish ?? actual.get(baseCode(a.code))?.finish ?? (d10(a.actualFinish) || null);
    if (finished && finished < date) continue;
    const started = act?.start ?? (d10(a.actualStart) || null);
    const planned = ps <= date && date <= pf;
    const running = !!started && started <= date && !finished;
    const where = actWhere(s, a.wbsId);
    out.push({
      setup: setup.id, setupName: setup.name, code: a.code, name: a.name, where,
      text: `${where} ${a.name}`.trim(), plannedStart: ps, plannedFinish: pf,
      started, late: pf < date && !finished, today: planned || running,
    });
  }
  return out.sort((a, b) => Number(b.late) - Number(a.late) || a.plannedStart.localeCompare(b.plannedStart) || a.code.localeCompare(b.code));
}

/** 일보 실적 → 4D 실적 형식(모델 실적과 같은 모양 — applyActuals 가 그대로 쓴다). */
export function dailyToActuals(map: ReadonlyMap<string, DailyActual>, codes: ReadonlySet<string>): ModelActuals | null {
  const byCode = new Map<string, ActivityActual>();
  let latest: string | null = null;
  for (const [code, v] of spreadBase(map, codes)) {
    if (!codes.has(code)) continue;
    byCode.set(code, { start: v.start, finish: v.finish, objects: v.days, done: v.finish ? v.days : 0, ...(v.marks?.length ? { marks: v.marks } : {}) });
    for (const d of [v.start, v.finish]) if (d && (!latest || d > latest)) latest = d;
  }
  return byCode.size ? { byCode, dated: byCode.size, linked: byCode.size, latest } : null;
}

/** 경간으로 펼친 작업 하나(거더 거치 …)와 그날 전까지 끝낸 경간 — 일보에서 경간을 눌러 적는다. */
export interface SpanGroup { setup: string; of: string; name: string; items: { id: string; code: string; /** 끝낸 날(그날 전). */ done: string | null; pct: number | null }[] }
export function spanGroups(s: P6Schedule, setup: string, actual: ReadonlyMap<string, DailyActual>): SpanGroup[] {
  const out = new Map<string, SpanGroup>();
  for (const a of s.activities) {
    if (!a.span) continue;
    const old = actual.get(a.span.of), act = actual.get(a.code) ?? (old && (old.finish || old.marks?.length) ? old : undefined);
    const g = out.get(a.span.of) ?? out.set(a.span.of, { setup, of: a.span.of, name: `${actWhere(s, a.wbsId)} ${a.name.slice(0, -a.span.id.length)}`.trim(), items: [] }).get(a.span.of)!;
    g.items.push({ id: a.span.id, code: a.code, done: act?.finish ?? (d10(a.actualFinish) || null), pct: act?.marks?.at(-1)?.pct ?? null });
  }
  return [...out.values()];
}

/** 보여 주기용 줄: 같은 작업·같은 상태의 경간은 한 줄로(「WPC거더 거치 S3~S12 · 완료」). */
export function progressLines(rows: readonly DayProgress[]): { key: string; name: string; code: string; text: string; done: boolean }[] {
  const out: { key: string; name: string; code: string; text: string; done: boolean; ids?: string[]; base?: string }[] = [];
  for (const p of rows) {
    const id = spanIdOf(p.code), text = progressText(p), of = baseCode(p.code);
    const cur = id ? out.find((x) => x.ids && x.key === `${p.setup}|${of}|${text}`) : undefined;
    if (cur) { cur.ids!.push(id!); cur.name = `${cur.base} ${spanRange(cur.ids!)}`; continue; }
    out.push(id ? { key: `${p.setup}|${of}|${text}`, name: p.name, code: of, text, done: p.state === 'done', ids: [id], base: p.name.replace(new RegExp(`\\s*${id}$`), '') } : { key: `${p.setup}|${p.code}`, name: p.name, code: p.code, text, done: p.state === 'done' });
  }
  return out;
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
    byCode.set(code, { ...mergeActual(x, y), objects: y.objects + x.objects, done: y.done + x.done, ...(x.marks ?? y.marks ? { marks: x.marks ?? y.marks } : {}) });
  }
  const latest = [a.latest, b.latest].filter(Boolean).sort().at(-1) ?? null;
  return { byCode, dated: a.dated + b.dated, linked: a.linked + b.linked, latest };
}

/** 고른 작업들에 연결된 부재(경간으로 나눈 원작업 코드면 그 경간 모두)를 통합모델 속성 색인에서 찾을 항목(IfcGUID·UniqueId·모델 코드). */
export function actEntries(links: LinkSet['links'], codes: readonly string[]): string[] {
  const want = new Set(codes);
  return linkEntries(links.filter((l) => want.has(l.code) || want.has(baseCode(l.code))), codes);
}

/** 진도율 → 그 줄(100 이상이면 완료). */
export const withPct = (p: DayProgress, pct: number): DayProgress => {
  const v = Math.min(100, Math.max(0, Math.round(pct)));
  return { ...p, pct: v, state: v >= 100 ? 'done' : 'work' };
};

/** 실적 한 줄의 표시(「완료」·「60%」·「진행」). */
export const progressText = (p: DayProgress): string => (p.state === 'done' ? '완료' : p.pct !== undefined ? `${p.pct}%` : '진행');

/** 일보 실적 줄 합치기 — 같은 작업이면 상태만 바꾸고(적어 둔 진도율은 그대로), 없던 것은 더한다. */
export function mergeProgress(cur: readonly DayProgress[], add: readonly DayProgress[]): DayProgress[] {
  const out = cur.map((p) => ({ ...p }));
  for (const a of add) {
    const hit = out.find((p) => p.setup === a.setup && p.code === a.code);
    if (hit) { if (a.state === 'done') Object.assign(hit, withPct(hit, 100)); else hit.pct ??= a.pct; } else out.push({ ...a });
  }
  return out;
}

/** 저장 값 다듬기(이상한 줄 빼기). */
export function cleanProgress(v: unknown): DayProgress[] {
  if (!Array.isArray(v)) return [];
  return v.filter((p): p is DayProgress => !!p && typeof p === 'object' && typeof (p as DayProgress).setup === 'string' && typeof (p as DayProgress).code === 'string')
    .map((p): DayProgress => {
      const row: DayProgress = { setup: p.setup, code: p.code, name: String(p.name ?? p.code).slice(0, 200), state: 'work' };
      return p.state === 'done' ? withPct(row, 100) : typeof p.pct === 'number' && Number.isFinite(p.pct) ? withPct(row, p.pct) : row;
    })
    .slice(0, 300);
}
