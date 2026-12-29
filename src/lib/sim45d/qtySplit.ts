// 수량분개(5번, 10-27 사용자 "당연히 너가 수량분개를 해야지"): 산출내역서(구조물 묶음 — 연제교는 상·하선 합계) 항목마다
//   1) 수량산출서 개소별 집계표의 같은 항목 행을 찾고(qtyTable.ts, 위치로 읽은 열 값)
//   2) 이 대상(예 상선)의 몫 = 대상 열(교각공(상선)) 전부 + 함께 쓰는 열(교대공·상부공·공동구…) × 몫 비율(근거와 함께, 없으면 가정)
//   3) 작업(개소·부위)으로 배분: 열·절(토공및기초공/교대공/교각공/상부공)·항목 이름으로 부위를 정하고, 같은 부위 작업끼리는
//      수량산출서의 개소별 수량(qtyPlace.ts)으로. 없으면 말뚝 본수(기초)·작업 일수(교각·코핑)·경간 수(거치·공동구)에 비례
//   4) 금액 = 배분 수량 × 내역 단가(코드 계산) → 작업별 공사비(5D, S-curve)
// AI 는 집계표 쪽을 찾고 함께 쓰는 열의 몫(예 교대 3곳 중 상선 1곳)을 근거와 함께 정한다. 숫자는 문서·엔진에서만. 순수 함수.
import { placeOf, spansOfName } from './autolink.js';
import { rowKey, type SheetRow } from './qtyTable.js';
import { wbsScope } from './wbsScope.js';
import type { BridgeSite } from '../p6/bridgePlan';
import type { P6Schedule } from '../p6/schedule';

export interface BoqItem { id: string; name: string; spec: string; unit: string; qty: number; amount: number }

/** 함께 쓰는 열의 이 대상 몫. */
export interface ColumnShare { share: number; source: string; assumed?: boolean }

/** 저장하는 분개 원자료(SetupData.qtySplit): 내역 항목과 맞춘 집계표 행 값, 열 몫, 항목별 고침. 배분은 저장하지 않고 엔진이 다시 한다. */
export interface QtySplitData {
  /** 내역서 구간(예 '2-1. 연제교')과 집계표 위치(파일·쪽). */
  section: string;
  sheet: string;
  at: string;
  /** note: 집계표 표기가 내역서와 다를 때 그 표기(맞춤 근거 · 품명 오기 확인용). */
  /** at·by: 노선마다 개소별 수량(qtyPlace.ts) — place = 산출서 개소 줄 그대로, like = 같은 개소의 철근·콘크리트에 비례, count = 말뚝 본수. */
  lines: (BoqItem & { page?: number; path?: string[]; cols?: Record<string, number>; note?: string;
    at?: Partial<Record<LineKey, Record<string, number>>>; by?: Partial<Record<LineKey, 'place' | 'like' | 'count'>> })[];
  shares: Record<string, ColumnShare>;
  /**
   * 항목별 고침(사람·AI): 이 대상 몫 — 열별(cols, 예 { 교대공: 0.315 }) 또는 모든 열(share) — 또는 부위. 세부 산출서(교대 개소별·상하선별
   * 총괄표)처럼 항목마다 몫이 다를 때 쓴다. 열별 값이 우선.
   */
  overrides?: Record<string, { share?: number; cols?: Record<string, number>; group?: Group; source: string }>;
  /** 몫(shares·overrides)을 적은 노선. 대상이 반대 노선이면 나머지(1 − 몫)를 쓴다 — 한 근거로 두 노선의 합이 내역 합계와 맞는다. */
  base?: '상선' | '하선';
  /** 내역서에 적힌 구간 합계(항목을 빠뜨리지 않았는지 검산). */
  total?: number;
  /** 개소별 수량의 출처 · 노선마다 야간 개소와 기둥이 구체 콘크리트에서 차지하는 비율(나머지는 코핑). */
  place?: { source: string; lines: Partial<Record<LineKey, { night?: string[]; column?: Record<string, number>; columnFrom?: 'form' | 'model' }>> };
}
/** 노선. '' = 상·하선으로 나뉘지 않은 구조물. */
export type LineKey = '상선' | '하선' | '';

export type Group = 'abut' | 'pierFoundation' | 'pierBody' | 'girder' | 'deck' | 'special' | 'extra';
export const GROUP_LABEL: Record<Group, string> = {
  abut: '교대', pierFoundation: '교각 기초', pierBody: '교각·코핑', girder: '거더 거치·받침', deck: '상판·공동구', special: '특수 경간', extra: '부대공',
};

/** 작업끼리 무엇으로 나눴나 — 앞의 것일수록 정확하다. */
export type SplitHow = 'place' | 'like' | 'one' | 'count' | 'days' | 'span' | 'even';
export const HOW_LABEL: Record<SplitHow, string> = {
  place: '산출서의 개소별 수량(교각·경간)', like: '같은 개소의 철근·콘크리트 비례', one: '작업이 하나(나눌 것 없음)',
  count: '말뚝 본수 비례(어림)', days: '작업 일수 비례(어림)', span: '경간 길이·수 비례(어림)', even: '똑같이 나눔(어림)',
};
/** 어림이 아닌 것. */
export const HOW_EXACT: ReadonlySet<SplitHow> = new Set(['place', 'one']);

/** 집계표(본 구조물)에 없고 내역서에만 있는 부대공 항목(방음벽·배수시설·계측…)의 몫을 적는 이름. */
export const EXTRA = '부대공';
const EXTRA_SECTION = /부대공|부대시설/;

const TOTAL = /^(계|합계)$/;
const LINE = /\((상선|하선)\)/;

const nameKey = (s: string) => s.replace(/\s+/g, '').replace(/\((자재비|풀림방지너트|표준시장|대피할증)\)/g, '').replace(/거더|이내/g, '').toLowerCase();
/** 글자 두 개씩 묶은 것의 겹침(0~1). */
function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a.includes(b) || b.includes(a)) return 1;
  const grams = (s: string) => { const m = new Map<string, number>(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) ?? 0) + 1); } return m; };
  const x = grams(a), y = grams(b);
  let common = 0;
  for (const [g, n] of x) common += Math.min(n, y.get(g) ?? 0);
  return (2 * common) / Math.max(1, a.length - 1 + b.length - 1);
}

export interface SheetMatch { row: SheetRow; note?: string }

/**
 * 내역 항목 ↔ 집계표 행. 같은 항목이 여러 절에 나오므로(예 합판거푸집) 내역서와 집계표의 순서가 같다는 점을 쓴다.
 * 1) 이름·규격·단위가 같고 수량이 맞는(반올림 차) 행 — 앞에서부터 차례로, 없으면 전체에서 아직 안 쓴 행
 * 2) 표기가 다른 것(내역서 'WPC거더 제작 및 가설' ↔ 집계표 'WPC 제작 및 가설', 'L=12.0km이내' ↔ 'L=12.0km', '선단' ↔ '선단고정액'):
 *    단위·수량이 맞고 이름이 비슷하면(글자 겹침 0.5 이상, 순서상 가까우면 0.25) — 다른 표기는 note 로 남긴다(내역서 품명 오기 확인용).
 */
export function matchSheet(boq: BoqItem[], rows: SheetRow[]): Map<string, SheetMatch> {
  const out = new Map<string, SheetMatch>();
  const used = new Set<number>();
  const keys = rows.map(r => rowKey(r.name, r.spec, r.unit));
  const total = (r: SheetRow) => r.cols['합계'] ?? r.cols['계'] ?? Object.entries(r.cols).filter(([k]) => !TOTAL.test(k)).reduce((s, [, v]) => s + v, 0);
  const fits = (r: SheetRow, q: number) => Math.abs(total(r) - q) <= Math.max(1, Math.abs(q) * 0.01);
  const unitKey = (u: string) => rowKey('', '', u);
  let at = 0;
  const take = (b: BoqItem, i: number, note?: string) => { used.add(i); at = i + 1; out.set(b.id, note ? { row: rows[i], note } : { row: rows[i] }); };
  const later: BoqItem[] = [];
  for (const b of boq) {
    const key = rowKey(b.name, b.spec, b.unit);
    let hit = -1;
    for (let i = at; i < rows.length; i++) if (!used.has(i) && keys[i] === key && fits(rows[i], b.qty)) { hit = i; break; }
    if (hit < 0) for (let i = 0; i < rows.length; i++) if (!used.has(i) && keys[i] === key && fits(rows[i], b.qty)) { hit = i; break; }
    if (hit < 0) { later.push(b); continue; }
    take(b, hit);
  }
  // 2) 표기 다른 것: 정확히 맞춘 뒤 남은 행에서
  for (const b of later) {
    const pos = boq.indexOf(b);
    let best = -1, bestScore = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (used.has(i) || unitKey(r.unit) !== unitKey(b.unit) || !fits(r, b.qty)) continue;
      const s = Math.max(similarity(nameKey(b.name), nameKey(r.name)), similarity(nameKey(b.name + b.spec), nameKey(r.name + r.spec)) * 0.9);
      // 순서상 위치(내역서 항목 순번 ↔ 집계표 행 순번 비율)가 가까우면 문턱을 낮춘다
      const near = Math.abs(i - pos) <= 2 || Math.abs(i / Math.max(1, rows.length) - pos / Math.max(1, boq.length)) < 0.08;
      if ((s >= 0.5 || (near && s >= 0.25)) && s > bestScore) { best = i; bestScore = s; }
    }
    if (best >= 0) {
      const r = rows[best];
      const diff = rowKey(b.name, b.spec, b.unit) !== rowKey(r.name, r.spec, r.unit);
      take(b, best, diff ? `집계표 표기: ${r.name}${r.spec ? ` ${r.spec}` : ''}` : undefined);
    }
  }
  return out;
}

/** 열 값이 합계뿐인 행(예 'WPC 제작 및 가설 … 138')의 열: 절 이름에서. */
function columnOfSection(path: string[]): string {
  const sec = path.join(' ');
  if (/사재교|하로교/.test(sec)) return '사재교·하로교';
  if (/교대공/.test(sec)) return '교대공';
  if (/상부공|공동구/.test(sec)) return '상부공';
  if (/교각공/.test(sec)) return '교각공';
  return '(합계만)';
}

/** 대상 이름의 노선(상선·하선). 없으면 null(한 덩어리 대상). */
export const lineOf = (target: string): '상선' | '하선' | null => (/상선|상행/.test(target) ? '상선' : /하선|하행/.test(target) ? '하선' : null);

/** 몫을 적은 노선(base)과 이 대상의 노선이 반대인가 — 그러면 나머지를 쓴다. */
const isFlip = (target: string, base?: string) => { const line = lineOf(target); return !!base && !!line && line !== base; };

/**
 * 열마다 이 대상 몫: 노선이 붙은 열(교각공(상선))은 같은 노선이면 1·아니면 0, 함께 쓰는 열은 저장된 몫 → 없으면 교각공 상선/하선 비율(가정).
 */
export function columnShares(rows: SheetRow[], target: string, saved: Record<string, ColumnShare> = {}, base?: string): Record<string, ColumnShare> {
  const line = lineOf(target), flip = isFlip(target, base);
  const cols = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r.cols)) if (!TOTAL.test(k)) cols.add(k);
  let mine = 0, both = 0;
  for (const r of rows) {
    for (const [k, v] of Object.entries(r.cols)) {
      const m = LINE.exec(k);
      if (!m || r.unit !== 'm3') continue;
      both += v;
      if (m[1] === line) mine += v;
    }
  }
  const ratio = line && both > 0 ? mine / both : 1;
  const out: Record<string, ColumnShare> = {};
  for (const c of cols) {
    const m = LINE.exec(c);
    if (m) out[c] = { share: line ? (m[1] === line ? 1 : 0) : 1, source: `열 이름(${m[1]})` };
    else if (saved[c]) out[c] = flip ? { ...saved[c], share: 1 - saved[c].share, source: `${base} 몫의 나머지 — ${saved[c].source}` } : saved[c];
    else out[c] = { share: Math.round(ratio * 1000) / 1000, source: line ? `가정 — 교각공 콘크리트 ${line} 비율(${(ratio * 100).toFixed(1)}%)` : '대상 전체', assumed: !!line };
  }
  return out;
}

/** 열·절·항목 이름 → 부위. */
export function groupOf(column: string, path: string[], name: string, spec: string): Group | null {
  const sec = path.join(' '), text = `${name} ${spec}`;
  if (column.startsWith(EXTRA)) return 'extra';
  if (/사재교|하로교/.test(column)) return 'special';
  if (/교대/.test(column)) return 'abut';
  if (/교각/.test(column)) {
    if (/교좌|Sole\s*Plate|무수축/i.test(text)) return 'girder';
    return /토공|기초/.test(sec) && !/교각공/.test(sec) ? 'pierFoundation' : 'pierBody';
  }
  if (/상부|공동구|전철주|방음벽/.test(column)) return /WPC|거더|고무받침|교좌/.test(text) ? 'girder' : 'deck';
  return null;
}

/** length: 경간 작업(spans.ts)의 경간 길이(m). */
export interface SplitActivity { code: string; name: string; path: string[]; days: number; length?: number }

/**
 * 배분할 작업: 대상 구조물 WBS 아래(6단계 연결에 저장한 WBS 이름, 없으면 공정표 맨 위) — 올린 실제 IPS 처럼 여러 구조물이 든 공정표에서
 * 다른 구조물 작업으로 새지 않게.
 */
export function splitActivities(s: P6Schedule, wbsRoot?: string): SplitActivity[] {
  const { nodes, under } = wbsScope(s);
  const node = wbsRoot ? nodes.find(n => n.name === wbsRoot || n.name.split(' — ')[0] === wbsRoot) : undefined;
  const rootId = node?.id ?? s.wbs.find(w => !w.parentId)?.id;
  if (!rootId) return [];
  const by = new Map(s.activities.map(a => [a.code, a]));
  return under(rootId).map(a => { const x = by.get(a.code); return { ...a, days: x?.durationDays ?? 0, ...(x?.span ? { length: x.span.length } : {}) }; });
}

const PILE_ITEM = /말뚝|파일|PHC|강관|천공|두부|이음|재하|그라우팅|고정액|케이싱|R\.?C\.?D|굴착|사토|건전도|연직도|플랫바|오름방지|스페이서제작|섬유거푸집|커플러/i;

type Weights = { list: { code: string; w: number }[]; how: SplitHow };
const weigh = (list: { code: string; w: number }[], how: SplitHow): Weights => ({ list: list.filter(x => x.w > 0), how: list.length === 1 ? 'one' : how });
const placeOfAct = (a: SplitActivity) => a.path.map(p => placeOf(p)).find(Boolean) ?? null;

/**
 * 부위의 작업들과 비중. at(개소별 산출 수량)이 있으면 그것으로 나눈다. 없으면 기초는 말뚝 본수(말뚝 종류가 맞는 개소 — PHC·강관 = 기성,
 * D3,000·R.C.D·케이싱 = 현장타설), 교각·코핑은 작업 일수, 거치·공동구는 경간 수. 교대 열은 토공및기초공 절이면 기초, 교대공 절이면
 * 벽체(바닥·기초 콘크리트는 기초).
 */
function targetsOf(group: Group, path: string[], item: string, acts: SplitActivity[], site: BridgeSite | undefined, at?: Record<string, number>, by?: SplitHow, column?: Record<string, number>): Weights {
  const support = (id: string | null) => site?.supports.find(s => s.id === id);
  const pileItem = PILE_ITEM.test(item);
  if (group === 'abut' || group === 'pierFoundation') {
    const kind = group === 'abut' ? 'A' : 'P';
    const sec = path.join(' ');
    const isFoundation = group === 'pierFoundation' || /토공|기초|말뚝/.test(sec) || /바닥콘크리트|기초콘크리트/.test(item);
    let cands = acts.filter(a => placeOfAct(a)?.startsWith(kind) && (isFoundation ? /기초|말뚝|가시설|토공/.test(a.name) : /벽체|교대/.test(a.name)));
    if (!cands.length) cands = acts.filter(a => placeOfAct(a)?.startsWith(kind));
    const byPlace = new Map<string, SplitActivity[]>();
    for (const a of cands) { const p = placeOfAct(a)!; (byPlace.get(p) ?? byPlace.set(p, []).get(p)!).push(a); }
    const want = /PHC|강관|D6\d\d/i.test(item) ? 'driven' : /D3,?000|R\.?C\.?D|현장타설|케이싱|수중|말뚝조성/i.test(item) ? 'cast' : null;
    // 나뉜 기초(말뚝 / 확대기초, 교대 말뚝·가시설·토공 / 기초): 말뚝 항목은 앞, 나머지는 뒤
    const inPlace = (list: SplitActivity[], w: number) => {
      const split = list.length > 1 ? list.filter(a => /말뚝|가시설|토공/.test(a.name) === pileItem) : list, use = split.length ? split : list;
      return use.map(a => ({ code: a.code, w: w / use.length }));
    };
    const known = at ? [...byPlace].flatMap(([p, list]) => (at[p] ? inPlace(list, at[p]) : [])) : [];
    if (known.length) return { list: known, how: by ?? 'place' };
    const pick = (filter: boolean) => [...byPlace].flatMap(([p, list]) => {
      const s = support(p);
      if (filter && want && s && s.pileType !== want && group === 'pierFoundation') return [];
      return inPlace(list, group === 'pierFoundation' ? Math.max(1, s?.pileCount ?? 1) : 1);
    });
    const filtered = pick(true);
    return weigh(filtered.length ? filtered : pick(false), group === 'pierFoundation' ? 'count' : 'even');
  }
  if (group === 'pierBody') {
    // 동바리는 코핑을 받친다
    const coping = /코핑|COPING|동바리/i.test(item), pier = /교각부|PIER/i.test(item);
    const isK = (a: SplitActivity) => /코핑/.test(a.name), isC = (a: SplitActivity) => /교각|기둥/.test(a.name);
    const cands = acts.filter(a => placeOfAct(a)?.startsWith('P') && (coping ? isK(a) : pier ? isC(a) : isK(a) || isC(a)));
    if (at) {
      const byPlace = new Map<string, SplitActivity[]>();
      for (const a of cands) { const p = placeOfAct(a)!; (byPlace.get(p) ?? byPlace.set(p, []).get(p)!).push(a); }
      const known = [...byPlace].flatMap(([p, list]) => {
        if (!at[p]) return [];
        const share = column?.[p], both = list.some(isK) && list.some(isC);
        const w = (a: SplitActivity) => (both && share != null ? (isC(a) ? share : 1 - share) / list.filter(x => isC(x) === isC(a)).length : Math.max(1, a.days));
        const sum = list.reduce((n, a) => n + w(a), 0);
        return list.map(a => ({ code: a.code, w: at[p] * w(a) / sum }));
      });
      if (known.length) return { list: known, how: by ?? 'place' };
    }
    return weigh(cands.map(a => ({ code: a.code, w: Math.max(1, a.days) })), 'days');
  }
  const spanCount = (a: SplitActivity) => { const s = spansOfName(a.name); return s ? s.hi - s.lo + 1 : 1; };
  if (group === 'girder') {
    // 거더 값은 거치할 때 잡는다(사용자 12-29) — 제작 작업에는 나누지 않는다. 거치 작업이 없는 공정표만 거더 작업 전부에.
    const set = acts.filter(a => /거치/.test(a.name) && !/제작장/.test(a.name));
    // 경간 작업이면 'WPC거더 … L=40.0m' 은 그 길이의 경간에만(본수 그대로)
    const len = /L\s*=\s*(\d+(?:\.\d+)?)\s*m/i.exec(item), own = len ? set.filter(a => a.length && Math.abs(a.length - Number(len[1])) <= 1) : [];
    if (own.length) return { list: own.map(a => ({ code: a.code, w: 1 })), how: 'place' };
    return weigh((set.length ? set : acts.filter(a => /거더/.test(a.name))).map(a => ({ code: a.code, w: spanCount(a) })), 'span');
  }
  if (group === 'deck') return weigh(acts.filter(a => /공동구|슬래브|상판/.test(a.name)).map(a => ({ code: a.code, w: a.length ?? spanCount(a) })), 'span');
  if (group === 'extra') {
    const yard = /제작장/.test(`${path.join(' ')} ${item}`) ? acts.filter(a => /제작장/.test(a.name)) : [];
    return weigh((yard.length ? yard : acts.filter(a => /부대/.test(a.name))).map(a => ({ code: a.code, w: Math.max(1, a.days) })), 'days');
  }
  return weigh(acts.filter(a => /하로교|사재교|특수/.test(a.name)).map(a => ({ code: a.code, w: Math.max(1, a.days) })), 'days');
}

export interface SplitLine extends BoqItem {
  /** 집계표 표기가 내역서와 다를 때 그 표기(단위·수량으로 맞춤 — 검토 대상). */
  note?: string;
  unitPrice: number;
  row: { page?: number; path?: string[]; cols?: Record<string, number> } | null;
  /** 이 대상 몫 수량·금액과 그 근거. */
  targetQty: number;
  targetAmount: number;
  basis: string;
  groups: Group[];
  alloc: { code: string; qty: number; amount: number; group: Group; how: SplitHow }[];
  status: 'allocated' | 'not-target' | 'no-activity' | 'unmatched';
}

export interface SplitResult {
  lines: SplitLine[];
  /** 작업 → 공사비(계약 기준, 원). */
  byCode: Map<string, number>;
  totals: { boq: number; target: number; allocated: number; unmatched: number; noActivity: number };
  shares: Record<string, ColumnShare>;
  /** 나눈 방법 → 금액. */
  how: Partial<Record<SplitHow, number>>;
  /** 몫의 근거가 가정인 금액(이 대상 몫 가운데). */
  assumed: number;
  /** 내역서 구간 합계 − 항목 합계(0 이 아니면 빠뜨린 항목이 있다). 합계를 모르면 null. */
  missing: number | null;
}

/**
 * 항목의 열 값. 집계표에 없는 항목은: 규격에 노선이 적혀 있으면(토압분리형 접속부 '상선 A1') 그 노선 것, 부대공 절이면 '부대공' 한 열
 * (몫은 shares['부대공'] 또는 항목별 고침). 어느 쪽도 아니면 null(못 맞춤).
 */
function colsOf(l: QtySplitData['lines'][number]): Record<string, number> | null {
  if (l.cols) return l.cols;
  const sec = (l.path ?? []).slice(1).join(' '), text = `${l.name} ${l.spec}`;
  const kind = EXTRA_SECTION.test(sec) ? EXTRA : /교대공/.test(sec) ? '교대공' : /교각공/.test(sec) ? '교각공' : null;
  if (!kind) return null;
  const up = /상선/.test(text), down = /하선/.test(text), both = /상\s*[,·]?\s*하선/.test(text);
  if (up !== down && !both) return { [`${kind}(${up ? '상선' : '하선'})`]: l.qty };
  return kind === EXTRA ? { [EXTRA]: l.qty } : null;
}

/** 낱개(거더 본수 …)는 몫(비율)의 끝수 때문에 68.01본이 되지 않게 — 정수에서 0.02 안이면 정수로. 반대 노선은 나머지라 함께 정수가 되어 합이 그대로다. */
function wholeCount(all: number, q: number, unit: string): number {
  return /^(본|개|개소|ea|set|조|매)$/i.test(unit.trim()) && Math.abs(all - Math.round(all)) < 1e-6 && Math.abs(q - Math.round(q)) < 0.02 ? Math.round(q) : q;
}

/** 분개 원자료 + 공정표 작업 + 설계현황 → 항목별 이 대상 몫·작업 배분·작업별 공사비. */
/** 행의 배분 열: 열 값 그대로, 합계만 있는 행(예 WPC 제작 및 가설)은 절 이름의 열로. */
function partsOf(cols: Record<string, number>, path: string[]): [string, number][] {
  const own = Object.entries(cols).filter(([k]) => !TOTAL.test(k));
  const sum = cols['합계'] ?? cols['계'] ?? 0;
  return own.length ? own : sum ? [[columnOfSection(path), sum]] : [];
}

export function splitQuantities(data: QtySplitData, target: string, acts: SplitActivity[], site?: BridgeSite): SplitResult {
  const rows = data.lines.flatMap(l => { const c = colsOf(l); return c ? [{ page: l.page ?? 0, path: l.path ?? [], name: l.name, spec: l.spec, unit: l.unit,
    cols: { ...c, ...Object.fromEntries(partsOf(c, l.path ?? [])) } }] : []; });
  const shares = columnShares(rows, target, data.shares, data.base);
  const line = lineOf(target) ?? '', flip = isFlip(target, data.base), mine = (v: number | undefined) => (v == null ? undefined : flip ? 1 - v : v);
  const byCode = new Map<string, number>(), hows: Partial<Record<SplitHow, number>> = {};
  let assumed = 0;
  const totals = { boq: 0, target: 0, allocated: 0, unmatched: 0, noActivity: 0 };
  const lines: SplitLine[] = data.lines.map(l => {
    const unitPrice = l.qty ? l.amount / l.qty : 0;
    totals.boq += l.amount;
    const cols = colsOf(l);
    const base = { ...l, unitPrice, row: cols ? { page: l.page, path: l.path, cols } : null };
    if (!cols) { totals.unmatched += l.amount; return { ...base, targetQty: 0, targetAmount: 0, basis: '집계표에서 같은 항목을 못 찾음', groups: [], alloc: [], status: 'unmatched' as const }; }
    const over = data.overrides?.[l.id];
    const parts = partsOf(cols, l.path ?? []);
    const sheetSum = parts.reduce((s, [, v]) => s + v, 0);
    const scale = sheetSum > 0 ? l.qty / sheetSum : 0; // 집계표 소수 → 내역 반올림 수량
    const alloc = new Map<string, { code: string; group: Group; qty: number; how: SplitHow }>();
    const groups = new Set<Group>();
    const basis: string[] = [];
    let targetQty = 0, missing = 0, guess = 0;
    for (const [col, v] of parts) {
      const fixed = mine(over?.cols?.[col] ?? over?.share);
      const share = fixed ?? shares[col]?.share ?? 0;
      const q = wholeCount(v * scale, v * scale * share, l.unit);
      if (q <= 0) continue;
      targetQty += q;
      if (fixed == null && shares[col]?.assumed) guess += q;
      basis.push(`${col} ${v.toLocaleString('ko-KR')} × ${share === 1 ? '1' : share.toFixed(3)}${fixed != null ? '(고침)' : shares[col]?.assumed ? '(가정)' : ''}`);
      const g = over?.group ?? groupOf(col, l.path ?? [], l.name, l.spec);
      if (!g) { missing += q; continue; }
      groups.add(g);
      // 규격에 개소가 적힌 항목('하선 A2')은 그 개소로
      const own = l.at?.[line] ? null : placeOf(`${l.name} ${l.spec}`);
      const { list: t, how } = targetsOf(g, l.path ?? [], `${l.name} ${l.spec}`, acts, site, l.at?.[line] ?? (own ? { [own]: 1 } : undefined), l.by?.[line], data.place?.lines[line]?.column);
      const w = t.reduce((s, x) => s + x.w, 0);
      if (!w) { missing += q; continue; }
      hows[how] = (hows[how] ?? 0) + q * unitPrice;
      for (const x of t) {
        const k = `${x.code}|${g}`, cur = alloc.get(k);
        if (cur) cur.qty += q * x.w / w; else alloc.set(k, { code: x.code, group: g, qty: q * x.w / w, how });
      }
    }
    const targetAmount = targetQty * unitPrice;
    totals.target += targetAmount;
    assumed += guess * unitPrice;
    totals.noActivity += missing * unitPrice;
    const list = [...alloc.values()].map(a => ({ ...a, amount: a.qty * unitPrice }));
    for (const a of list) { byCode.set(a.code, (byCode.get(a.code) ?? 0) + a.amount); totals.allocated += a.amount; }
    const status = targetQty <= 0 ? 'not-target' : list.length ? 'allocated' : 'no-activity';
    const where = `${l.path?.slice(-1)[0] ?? ''} ${l.page ? `${l.page}쪽` : ''}`.trim();
    const why = over && (over.share != null || over.cols) ? ` · 고침 근거: ${over.source}` : '';
    return { ...base, targetQty, targetAmount, basis: `${where}: ${basis.join(' + ') || '이 대상 열 없음'}${l.note ? ` · ${l.note}` : ''}${why}`, groups: [...groups], alloc: list, status };
  });
  return { lines, byCode, totals, shares, how: hows, assumed, missing: data.total == null ? null : Math.round(data.total - totals.boq) };
}

/** 분개 원자료 만들기: 내역 항목 + 집계표 행(맞춘 것만 값, 표기가 다르면 note). */
export function buildSplitData(section: string, sheet: string, boq: (BoqItem & { path?: string[] })[], rows: SheetRow[], prev?: QtySplitData | null, total?: number | null): QtySplitData {
  const m = matchSheet(boq, rows), old = new Map((prev?.lines ?? []).map(l => [l.id, l]));
  return {
    section, sheet, at: new Date().toISOString(), ...(total ? { total } : {}), ...(prev?.base ? { base: prev.base } : {}),
    lines: boq.map(b => {
      const r = m.get(b.id), o = old.get(b.id), own = o?.at && o.name === b.name ? { at: o.at, by: o.by } : {};
      return r ? { ...b, page: r.row.page, path: r.row.path, cols: r.row.cols, ...(r.note ? { note: r.note } : {}), ...own } : { ...b, ...own };
    }),
    ...(prev?.place ? { place: prev.place } : {}),
    shares: prev?.shares ?? {},
    ...(prev?.overrides ? { overrides: prev.overrides } : {}),
  };
}

/** 검토가 필요한 항목(사용자 11-02): 집계표와 품명·규격이 다른데 단위·수량으로 맞춘 것, 어디에도 못 넣은 것(이 대상 몫 0). 부대공으로 나눈 것은 뺀다. 금액 큰 것부터. */
export interface ReviewItem { id: string; name: string; spec: string; unit: string; qty: number; amount: number; reason: 'renamed' | 'unmatched'; detail: string }
export function reviewItems(data: Pick<QtySplitData, 'lines'>): ReviewItem[] {
  return data.lines.filter(l => l.note || !colsOf(l)).map(l => ({
    id: l.id, name: l.name, spec: l.spec, unit: l.unit, qty: l.qty, amount: l.amount, reason: l.cols ? 'renamed' as const : 'unmatched' as const,
    detail: l.cols ? l.note! : '집계표에서 못 찾음 — 이 대상 몫 0(집계표 밖 항목인지, 품명이 크게 다른지 확인)',
  })).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
}

/** 내역서를 다시 읽어 맞춘다(집계표와 맞춘 값·개소 수량은 항목 번호로 이어받음). 예전에 빠졌던 '1식' 항목과 구간 합계가 들어온다. */
export function refreshBoq(data: QtySplitData, boq: (BoqItem & { path?: string[] })[], total: number | null): QtySplitData {
  const old = new Map(data.lines.map(l => [l.id, l]));
  return {
    ...data, ...(total ? { total } : {}),
    lines: boq.map(b => {
      const o = old.get(b.id);
      return o && o.name === b.name && o.unit === b.unit ? { ...o, ...b, path: o.cols ? o.path : b.path } : { ...b };
    }),
  };
}

/** 반대 노선 대상의 분개를 이 대상에 그대로 쓴다: 근거(몫·고침·개소 수량)는 같은 것을 두고, 적은 노선(base)만 분명히 한다. */
export const shareSplit = (data: QtySplitData, from: string): QtySplitData => {
  const base = data.base ?? lineOf(from) ?? undefined;
  return base ? { ...data, base } : data;
};
/** 노선 표기를 뺀 구조물 이름(연제교 상선 · 연제교(하선) → 연제교). */
export const bridgeKey = (name: string) => name.replace(/\(.*?\)|상선|하선|상행|하행|\s/g, '');

/** 내역의 거더 길이 → 이 대상 본수(경간 표를 고를 때 맞춰 본다). */
export function girderNeed(data: QtySplitData, target: string): Map<number, number> {
  const out = new Map<number, number>();
  for (const l of splitQuantities(data, target, []).lines) {
    const len = l.unit === '본' && /거더/.test(l.name) ? /L\s*=\s*(\d+(?:\.\d+)?)\s*m/i.exec(l.spec) : null;
    if (len && l.targetQty > 0) out.set(Number(len[1]), (out.get(Number(len[1])) ?? 0) + l.targetQty);
  }
  return out;
}
