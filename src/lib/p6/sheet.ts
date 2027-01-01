// 엑셀 공정표 읽기 — P6 엑셀 내보내기 · MS Project 엑셀 · 현장에서 손으로 만든 표를 P6 와 같은 공정표 모양으로(4단계).
//
// 순수 계산(파일 풀기는 sheetFile.ts). 시트의 제목 줄을 찾아 열의 뜻(작업명·시작·완료·실적·진도율·선행…)을 짐작하고, 사람이 고친
// 열 맞춤(SheetMap)이 있으면 그대로 따른다. 결과는 XER 로 만들어 readSchedule 로 다시 읽는다 — 화면·일보·기성·AI 가 XER 과 같은 길로 쓴다.
//
// 상위 공종(WBS)은 이 순서로 찾는다: 개요 수준 열 · 번호 매긴 WBS(1.2.3) · 작업명 들여쓰기 → 공종 열(대공종·중공종…) → 날짜 없는 제목 줄.
// 날짜는 표에 적힌 것만 쓴다(없는 날짜를 만들지 않는다). 못 읽은 줄은 세어서 알린다.
import { addDays, buildXer, daysBetween, readSchedule, type DraftActivity, type DraftRelation, type DraftWbs, type P6Schedule } from './schedule.js';
import type { RelType } from './cpm.js';
import type { XerDoc } from './xer.js';

export type Cell = string | number | null | undefined;
export interface SheetGrid { name: string; rows: Cell[][]; /** 1904 날짜 체계(예전 맥 엑셀). */ date1904?: boolean }

/** 열의 뜻. group(공종 열)은 여러 개라 SheetMap.groups 에 따로 둔다. */
export type SheetRole = 'code' | 'rowId' | 'name' | 'start' | 'finish' | 'period' | 'duration' | 'actualStart' | 'actualFinish' | 'pct' | 'pred' | 'level' | 'wbs' | 'wbsName' | 'status' | 'amount';

export const SHEET_ROLES: readonly { key: SheetRole; label: string; hint: string }[] = [
  { key: 'name', label: '작업명', hint: '필수' },
  { key: 'start', label: '계획 시작일', hint: '필수(또는 「시작 ~ 완료」가 한 셀인 열)' },
  { key: 'finish', label: '계획 완료일', hint: '없으면 시작일 + 기간' },
  { key: 'period', label: '기간(시작 ~ 완료 한 셀)', hint: '「2026.1.5 ~ 2026.2.10」처럼 기재된 열' },
  { key: 'duration', label: '일수', hint: '없으면 일자로 산정' },
  { key: 'actualStart', label: '실제 시작일', hint: '' },
  { key: 'actualFinish', label: '실제 완료일', hint: '' },
  { key: 'pct', label: '진도율(%)', hint: '기준일의 누계' },
  { key: 'amount', label: '계약금액', hint: '있으면 공정률을 금액 비중으로 계산' },
  { key: 'code', label: '작업 번호(ID)', hint: '없으면 작업명으로 생성' },
  { key: 'pred', label: '선행 작업', hint: '「A1010FS+3일」 형식' },
  { key: 'rowId', label: '행 번호', hint: '선행 작업이 행 번호로 기재된 표(MS Project)' },
  { key: 'level', label: '개요 수준', hint: '1·2·3처럼 수준을 표기한 열' },
  { key: 'wbs', label: 'WBS 코드', hint: '「1.2.3」 또는 「현장.교량.하부」' },
  { key: 'wbsName', label: 'WBS 이름', hint: '코드 대신 표시할 명칭(P6 의 WBS Name)' },
  { key: 'status', label: '상태(P6)', hint: 'Completed 면 기재된 시작·완료가 실적' },
];

/** 저장하는 열 맞춤 — 열은 번호가 아니라 제목으로 기억한다(다시 올린 표에 열이 늘어도 맞게). '' = 쓰지 않음. */
export interface SheetMap {
  sheet: string;
  /** 제목 줄(0부터)과 줄 수(1·2). */
  header: number;
  headerRows: 1 | 2;
  cols: Partial<Record<SheetRole, string>>;
  /** 공종 열 제목(큰 것부터). */
  groups: string[];
  /** 진도율 기준일(YYYY-MM-DD) — 표에 「기준일」이 적혀 있으면 그것이 먼저. */
  dataDate?: string;
}

export interface SheetResult {
  map: SheetMap;
  /** 제목 줄에서 읽은 열 제목(번호순). */
  columns: { label: string; sample: string }[];
  schedule: P6Schedule | null;
  xer: XerDoc | null;
  /** 읽으면서 알릴 것(사람 말). */
  notes: string[];
  /** 표에 적힌 기준일. */
  fileDate: string | null;
  /** 쓸 수 없는 까닭(있으면 schedule 은 null). */
  problem: string | null;
}

const DAY = 86_400_000;
const text = (v: Cell) => (v === null || v === undefined ? '' : String(v).replace(/[\s\u00a0\u3000]+/g, ' ').trim());
const norm = (v: Cell) => text(v).toLowerCase().replace(/[\s()[\]{}*_./\\:·,'"’-]/g, '');

// --- 칸 값 -------------------------------------------------------------------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ymd = (y: number, m: number, d: number): string | null => {
  const Y = y < 100 ? 2000 + y : y;
  if (Y < 1990 || Y > 2100 || m < 1 || m > 12 || d < 1) return null;
  const t = new Date(Date.UTC(Y, m - 1, d));
  return t.getUTCMonth() === m - 1 ? t.toISOString().slice(0, 10) : null;
};

/** 날짜 칸 → YYYY-MM-DD. 엑셀 날짜 값·한국식·영문식을 읽는다. 달만 적힌 칸은 시작이면 1일, 완료면 말일. actual: P6 의 「 A」(실적) 표시. */
export function sheetDate(v: Cell, edge: 'start' | 'finish' = 'start', date1904 = false): { date: string; actual: boolean } | null {
  if (typeof v === 'number') {
    if (Number.isInteger(v) && v > 19900000 && v < 21010000) { const d = ymd(Math.floor(v / 10000), Math.floor(v / 100) % 100, v % 100); return d ? { date: d, actual: false } : null; }
    if (!(v + (date1904 ? 1462 : 0) >= 36526 && v < 73050)) return null; // 2000~2099년 — 금액·수량을 날짜로 읽지 않게 좁힌다
    return { date: new Date(Date.UTC(1899, 11, 30) + Math.floor(v + 1e-6 + (date1904 ? 1462 : 0)) * DAY).toISOString().slice(0, 10), actual: false };
  }
  let s = text(v);
  if (!s) return null;
  const actual = /\sA\*?$/.test(s);
  s = s.replace(/\sA\*?$/, '').replace(/[*'’]/g, '').trim();
  const hit = (d: string | null) => (d ? { date: d, actual } : null);
  let m = /^(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})/.exec(s);
  if (m) return hit(ymd(+m[1], +m[2], +m[3]));
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) return hit(ymd(+m[1], +m[2], +m[3]));
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
  if (m) return hit(+m[1] > 12 ? ymd(+m[3], +m[2], +m[1]) : ymd(+m[3], +m[1], +m[2]));
  m = /^(\d{1,2})[-\s]([A-Za-z]{3})[A-Za-z]*[-\s,]+(\d{2,4})/.exec(s);
  if (m) return hit(ymd(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]));
  m = /^(\d{1,2})-(\d{1,2})월-(\d{2,4})/.exec(s); // 한글 윈도의 P6
  if (m) return hit(ymd(+m[3], +m[2], +m[1]));
  m = /^(\d{2})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})/.exec(s);
  if (m) return hit(+m[1] >= 20 || !(+m[3] >= 20) ? ymd(+m[1], +m[2], +m[3]) : ymd(+m[3], +m[1], +m[2]));
  m = /^(\d{4}|\d{2})\s*[-./년]\s*(\d{1,2})\s*월?$/.exec(s);
  if (m && (m[1].length === 4 || +m[1] >= 20)) {
    const first = ymd(+m[1], +m[2], 1);
    return hit(first && edge === 'finish' ? new Date(Date.UTC(+first.slice(0, 4), +first.slice(5, 7), 0)).toISOString().slice(0, 10) : first);
  }
  return null;
}

/** 일수 칸: 5 · 「5 일」 · 「5d」 · 「3주」 · 「2개월」. */
export function sheetDays(v: Cell): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 && v < 20000 ? v : null;
  const m = /^(\d[\d,]*(?:\.\d+)?)\s*\??\s*(일|d|days?|eday?s?|주|w|wks?|weeks?|개월|월|mons?|months?|h|hrs?|hours?|시간)?\s*\??$/i.exec(text(v));
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, '')), u = (m[2] ?? '').toLowerCase();
  return /^(주|w)/.test(u) ? n * 7 : /^(개월|월|mon)/.test(u) ? n * 30 : /^(h|시간)/.test(u) ? n / 8 : n;
}

// --- 열의 뜻 짐작 ------------------------------------------------------------

type Guess = SheetRole | 'group' | null;

/** 열 제목 → 뜻. 계획률·잔여기간·당초 일정처럼 비슷하지만 쓰지 않는 열은 null. */
export function guessRole(label: string): Guess {
  const t = norm(label.replace(/#\d+$/, ''));
  if (!t) return null;
  if (/^(taskcode|activityid|actid|activitycode|작업id|액티비티id|작업번호|작업코드|공정코드|공정번호|ipscode|ips코드|코드|고유번호|uniqueid)$/.test(t)) return 'code';
  if (/^(id|no|번호|순번|연번)$/.test(t)) return 'rowId';
  if (/^(outlinelevel|개요수준|수준|level|레벨|wbslevel|단계)$/.test(t)) return 'level';
  if (/^(wbs|wbsid|wbscode|wbs코드|wbs번호)$/.test(t)) return 'wbs';
  if (/^(wbsname|wbs명|wbs이름)$/.test(t)) return 'wbsName';
  if (/^(statuscode|activitystatus)$/.test(t)) return 'status';
  if (/^(predecessors?|predecessordetails|predlist|선행|선행작업|선행공정|선행액티비티)$/.test(t)) return 'pred';
  if (/^(계약금액|도급금액|도급액|공사금액|공사비|금액)(원|천원|백만원)?$/.test(t)) return 'amount';
  if (/후행|successor|잔여|remaining|여유|float|자원|resource|비고|remark|보할|여부|누계|금액|수량|단가|계획.*(률|율|%)|예정.*(률|율|%)/.test(t)) return null;
  if (/(진도|진척|공정|완료|달성|실적|시공)(률|율|%)|완료%|%완료|%?complete%?|completepct|percent|실적%|진도%/.test(t)) return 'pct';
  if (/당초|기준선|baseline|bl(start|finish)/.test(t)) return null;
  const actual = /실적|실제|실시|actual|^act(start|end)/.test(t);
  if (/기간|공기|일수|duration|drtn/.test(t) && !/시작|완료|종료/.test(t)) return actual ? null : 'duration';
  if (/시작|착수|착공|개시|start/.test(t)) return actual ? 'actualStart' : 'start';
  if (/완료|종료|준공|finish|end(date)?$|끝/.test(t)) return actual ? 'actualFinish' : 'finish';
  if (/^(taskname|activityname|작업이름|작업명|작업명칭|액티비티명|공정명|공정|작업내용|name|이름|task|activity|세부작업|세부공정|작업|내용)$/.test(t)) return 'name';
  if (/^(대공종|중공종|소공종|세부공종|공종|공종명|대분류|중분류|소분류|세분류|구분|분류|구간|구조물|부위|위치|공구|노선|lv\d|level\d)$/.test(t)) return 'group';
  return null;
}

const colName = (i: number): string => (i >= 26 ? colName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));

/** 제목 줄의 열 제목. 두 줄 제목은 위(계획·실적) + 아래(시작·완료)를 붙이고, 같은 제목은 #2 로 나눈다. */
function headerLabels(rows: Cell[][], header: number, headerRows: 1 | 2): string[] {
  const top = rows[header] ?? [], sub = headerRows === 2 ? rows[header + 1] ?? [] : [];
  const width = Math.max(top.length, sub.length);
  const out: string[] = [];
  const seen = new Map<string, number>();
  let carry = '';
  for (let c = 0; c < width; c++) {
    const a = text(top[c]), b = text(sub[c]);
    if (a) carry = b ? a : '';
    let label = headerRows === 2 ? [a || (b ? carry : ''), b].filter(Boolean).join(' ') : a;
    label = label.replace(/\s+/g, ' ') || `${colName(c)}열`;
    const n = (seen.get(label) ?? 0) + 1;
    seen.set(label, n);
    out.push(n > 1 ? `${label}#${n}` : label);
  }
  return out;
}

/** 같은 뜻의 열이 여럿일 때: 변경·계획 > 그냥 시작 > 조기·만기(P6 계산값). */
const rank = (l: string) => (/변경/.test(l) ? 3 : /계획|target|planned/i.test(l) ? 2 : /early|late|조기|만기|restart|reend/i.test(l) ? 0 : 1);

interface Guessed { cols: Partial<Record<SheetRole, string>>; groups: string[]; score: number }

function guessCols(labels: string[]): Guessed {
  const cols: Partial<Record<SheetRole, string>> = {};
  const groups: string[] = [];
  for (const l of labels) {
    const role = guessRole(l);
    if (role === 'group') groups.push(l);
    else if (role && (!cols[role] || rank(l) > rank(cols[role]!))) cols[role] = l;
  }
  // 작업명 열이 따로 없으면 가장 안쪽 공종 열이 작업명
  if (!cols.name && groups.length) cols.name = groups.pop();
  const score = (cols.name ? 3 : 0) + (cols.start || cols.period ? 3 : 0) + (cols.finish ? 2 : 0)
    + (['code', 'duration', 'actualStart', 'actualFinish', 'pct', 'pred', 'level', 'wbs'] as const).filter(k => cols[k]).length + Math.min(2, groups.length) * 0.5;
  return { cols, groups, score };
}

/** 제목 줄 찾기: 앞 40줄에서 뜻을 알 수 있는 열이 가장 많은 줄(한 줄 제목이 같은 점수면 한 줄). */
function findHeader(rows: Cell[][]): { header: number; headerRows: 1 | 2 } & Guessed {
  let best = { header: 0, headerRows: 1 as 1 | 2, ...guessCols(headerLabels(rows, 0, 1)) };
  for (let r = 0; r < Math.min(40, rows.length); r++) {
    if (!(rows[r] ?? []).some(c => text(c))) continue;
    for (const n of [1, 2] as const) {
      const g = guessCols(headerLabels(rows, r, n));
      if (g.score > best.score + (n === 2 ? 0.6 : 0)) best = { header: r, headerRows: n, ...g };
    }
  }
  // 「기간」 열에 「시작 ~ 완료」가 같이 적힌 표
  const labels = headerLabels(rows, best.header, best.headerRows);
  const at = labels.findIndex((l, i) => /기간|공기|일정/.test(l) && rows.slice(best.header + best.headerRows, best.header + 60).filter(x => splitPeriod(x?.[i])).length >= 2);
  if (at >= 0 && !best.cols.start) {
    best = { ...best, cols: { ...best.cols, period: labels[at] }, score: best.score + 5 };
    if (best.cols.duration === labels[at]) delete best.cols.duration;
  }
  return best;
}

const splitPeriod = (v: Cell, d1904 = false) => {
  const [a, b, more] = text(v).split(/\s*[~～∼]\s*/);
  if (!a || !b || more !== undefined) return null;
  const s = sheetDate(a, 'start', d1904), f = sheetDate(b, 'finish', d1904);
  return s && f ? { start: s.date, finish: f.date } : null;
};

/** 고른 시트의 열 맞춤을 새로 짐작한다(제목 줄을 주면 그 줄로). */
export function mapFor(g: SheetGrid, header?: number, headerRows: 1 | 2 = 1): SheetMap {
  const h = header === undefined ? findHeader(g.rows) : { header, headerRows, ...guessCols(headerLabels(g.rows, header, headerRows)) };
  return { sheet: g.name, header: h.header, headerRows: h.headerRows, cols: h.cols, groups: h.groups };
}

/** 어느 시트를 읽을까: P6 내보내기(TASK) → 제목 줄이 가장 잘 맞는 시트. */
export function guessMap(grids: readonly SheetGrid[]): SheetMap {
  const p6 = grids.find(g => g.name.toUpperCase() === 'TASK' && (g.rows[0] ?? []).some(c => text(c) === 'task_code'));
  let best: { g: SheetGrid; h: ReturnType<typeof findHeader> } | null = null;
  for (const g of p6 ? [p6] : grids) {
    const h = findHeader(g.rows);
    if (!best || h.score > best.h.score) best = { g, h };
  }
  if (!best) return { sheet: '', header: 0, headerRows: 1, cols: {}, groups: [] };
  return { sheet: best.g.name, header: best.h.header, headerRows: best.h.headerRows, cols: best.h.cols, groups: best.h.groups };
}

/** 제목 줄 위에 적힌 「기준일 2026-12-31」. */
function findDataDate(g: SheetGrid, header: number): string | null {
  for (const row of g.rows.slice(0, header)) {
    for (let c = 0; c < (row?.length ?? 0); c++) {
      const t = text(row[c]);
      if (!/기준일|data\s*date|현재일/i.test(t)) continue;
      const own = sheetDate(t.replace(/^.*?(기준일자?|data\s*date|현재일)\s*[:：)]?\s*/i, ''), 'finish');
      if (own) return own.date;
      for (const v of row.slice(c + 1, c + 4)) { const d = sheetDate(v, 'finish', g.date1904); if (d) return d.date; }
    }
  }
  return null;
}

// --- 읽기 --------------------------------------------------------------------

/** 이름으로 만드는 작업 번호(작업 번호 열이 없는 표) — 줄이 늘거나 순서가 바뀌어도 같은 이름이면 같은 번호. */
function hashCode(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `S${h.toString(36).toUpperCase().padStart(7, '0')}`;
}

interface Row {
  line: number; name: string; rawName: string; code: string; rowId: string;
  start: string | null; finish: string | null; days: number | null;
  actualStart: string | null; actualFinish: string | null; pct: number | null;
  pred: string; level: number | null; wbs: string; wbsName: string; groups: string[];
  amount: number | null;
  /** 시작·완료가 같은 시각(엑셀 날짜 값에 시각까지 있을 때) — P6 의 마일스톤. */
  instant: boolean;
}

const indentOf = (v: Cell) => (typeof v === 'string' ? /^[\s\u00a0\u3000]*/.exec(v)![0].length : 0);

function relations(cell: string, resolve: (ref: string) => string | null): { rels: { pred: string; type: RelType; lag: number }[]; missed: number } {
  const rels: { pred: string; type: RelType; lag: number }[] = [];
  let missed = 0;
  for (const raw of cell.split(/[,;\n]/)) {
    const t = raw.trim();
    if (!t) continue;
    const whole = resolve(t);
    if (whole) { rels.push({ pred: whole, type: 'FS', lag: 0 }); continue; }
    const m = /^(.+?)\s*:?\s*(FS|SS|FF|SF)\s*([+-]?\s*\d+(?:\.\d+)?)?\s*(\S*)$/i.exec(t) ?? /^(.+?)()\s*([+-]\s*\d+(?:\.\d+)?)\s*(\S*)$/.exec(t);
    const pred = m && resolve(m[1].trim());
    if (!m || !pred) { missed++; continue; }
    const n = m[3] ? Number(m[3].replace(/\s/g, '')) : 0, unit = m[4] ?? '';
    const days = /%/.test(unit) ? 0 : sheetDays(`${Math.abs(n)}${unit}`) ?? Math.abs(n);
    rels.push({ pred, type: (m[2] || 'FS').toUpperCase() as RelType, lag: Math.sign(n) * days });
  }
  return { rels, missed };
}

/** P6 엑셀 내보내기의 TASKPRED 시트. */
function p6Relations(grids: readonly SheetGrid[], codes: ReadonlySet<string>): DraftRelation[] {
  const g = grids.find(x => x.name.toUpperCase() === 'TASKPRED');
  const head = (g?.rows[0] ?? []).map(text);
  const col = (k: string) => head.indexOf(k);
  const p = col('pred_task_id'), s = col('task_id'), t = col('pred_type'), l = col('lag_hr_cnt');
  if (!g || p < 0 || s < 0) return [];
  const perDay = /\(h/i.test(text(g.rows[1]?.[l])) ? 8 : 1;
  return g.rows.slice(1).flatMap(r => {
    const pred = text(r?.[p]), succ = text(r?.[s]);
    if (!codes.has(pred) || !codes.has(succ) || pred === succ) return [];
    const type = text(r[t]).replace(/^PR_/, '').toUpperCase();
    return [{ pred, succ, type: (['SS', 'FF', 'SF'].includes(type) ? type : 'FS') as RelType, lagDays: (Number(r[l]) || 0) / perDay }];
  });
}

/** 시트 → 공정표. map 이 없으면 짐작한다. title 은 공정표 이름(파일 이름). */
export function readSheet(grids: readonly SheetGrid[], title: string, saved?: SheetMap | null): SheetResult {
  const guess = guessMap(grids);
  const grid = grids.find(g => g.name === saved?.sheet) ?? grids.find(g => g.name === guess.sheet);
  if (!grid) return { map: guess, columns: [], schedule: null, xer: null, notes: [], fileDate: null, problem: '시트가 없는 파일입니다.' };
  // 저장한 맞춤: 같은 시트의 같은 제목 줄이면 그대로, 표 모양이 달라졌으면 짐작한 것. 제목이 사라진 열은 다시 짐작한다.
  const fits = saved && grid.name === saved.sheet && headerLabels(grid.rows, saved.header, saved.headerRows).includes(saved.cols.name ?? '');
  const base = saved && (fits || !saved.cols.name) ? saved : guess;
  const labels = headerLabels(grid.rows, base.header, base.headerRows);
  const again = guessCols(labels);
  const cols: Partial<Record<SheetRole, string>> = {};
  for (const { key } of SHEET_ROLES) {
    const want = base.cols[key];
    if (want === '' || (want && labels.includes(want))) cols[key] = want;
    else if (want !== undefined && again.cols[key]) cols[key] = again.cols[key];
  }
  const fileDate = findDataDate(grid, base.header);
  const { dataDate: savedDate } = saved ?? base;
  const useDate = fileDate ?? savedDate;
  const map: SheetMap = { sheet: base.sheet, header: base.header, headerRows: base.headerRows, cols, groups: base.groups.filter(g => labels.includes(g)), ...(useDate ? { dataDate: useDate } : {}) };
  const idx = (k: SheetRole) => (cols[k] ? labels.indexOf(cols[k]!) : -1);
  const at = Object.fromEntries(SHEET_ROLES.map(r => [r.key, idx(r.key)])) as Record<SheetRole, number>;
  const gi = map.groups.map(g => labels.indexOf(g));
  const body = grid.rows.slice(map.header + map.headerRows);
  // P6 엑셀은 제목 다음 줄에 사람이 읽는 제목이 한 번 더 있다 — 첫 값 보기에서는 건너뛴다
  const values = at.name >= 0 && guessRole(text(body[0]?.[at.name])) === 'name' ? body.slice(1) : body;
  const columns = labels.map((label, i) => {
    const v = values.find(r => text(r?.[i]))?.[i];
    const d = /date|일$|시작|완료|종료|착수|착공|준공|start|finish/i.test(label) ? sheetDate(v, 'start', grid.date1904) : null;
    return { label, sample: d ? d.date : text(v).slice(0, 40) };
  });
  const out = (problem: string | null, notes: string[] = [], xer: XerDoc | null = null): SheetResult =>
    ({ map, columns, schedule: xer ? readSchedule(xer) : null, xer, notes, fileDate, problem });
  if (at.name < 0) return out('작업명 열을 찾지 못했습니다 — 아래에서 선택하세요.');
  if (at.start < 0 && at.period < 0 && at.finish < 0 && at.actualStart < 0) return out('시작일·완료일 열을 찾지 못했습니다 — 아래에서 선택하세요.');

  // 일수 단위: P6 엑셀은 둘째 줄에 「(h)」·「(d)」
  const perDay = at.duration >= 0 && /\((h|hr)/i.test(text(body[0]?.[at.duration])) ? 8 : 1;
  const d1904 = !!grid.date1904;
  const cell = (r: Cell[], i: number) => (i >= 0 ? r[i] : null);
  const pcts = at.pct >= 0 ? body.map(r => cell(r ?? [], at.pct)).filter((v): v is number => typeof v === 'number') : [];
  const pctScale = pcts.length && Math.max(...pcts) <= 1 ? 100 : 1;

  const won = /백만/.test(cols.amount ?? '') ? 1e6 : /천원/.test(cols.amount ?? '') ? 1e3 : 1;

  const fill: string[] = [];
  const rows: Row[] = [];
  body.forEach((r0, i) => {
    const r = r0 ?? [];
    const lead = r.find(c => text(c));
    if (lead === undefined || /^(합\s*계|총\s*계|소\s*계|누\s*계|계)$/.test(text(lead))) return; // 빈 줄·합계 줄
    const start = sheetDate(cell(r, at.start), 'start', d1904), finish = sheetDate(cell(r, at.finish), 'finish', d1904);
    const span = at.period >= 0 ? splitPeriod(cell(r, at.period), d1904) : null;
    const as = sheetDate(cell(r, at.actualStart), 'start', d1904), af = sheetDate(cell(r, at.actualFinish), 'finish', d1904);
    // P6 엑셀의 「Start·Finish」 는 끝난(시작한) 작업이면 실제 날짜다 — 상태 열이 그렇다고 할 때만 실적으로.
    const state = text(cell(r, at.status)).toLowerCase();
    const done = /^(completed|tk_complete|완료)$/.test(state), begun = done || /^(in progress|tk_active|진행|진행\s?중)$/.test(state);
    const s0 = cell(r, at.start), f0 = cell(r, at.finish);
    const rawPct = cell(r, at.pct);
    const pct = typeof rawPct === 'number' ? rawPct * pctScale : /^\d+(\.\d+)?\s*%?$/.test(text(rawPct)) ? parseFloat(text(rawPct)) : null;
    // 공종 열: 빈 칸은 위와 같은 공종(병합된 칸). 앞쪽 공종이 바뀌면 뒤쪽은 비운다.
    gi.forEach((c, k) => { const v = text(r[c]); if (v && v !== fill[k]) { fill[k] = v; fill.length = k + 1; } });
    const days = sheetDays(cell(r, at.duration));
    rows.push({
      line: map.header + map.headerRows + i + 1, name: text(cell(r, at.name)), rawName: String(cell(r, at.name) ?? ''), code: text(cell(r, at.code)), rowId: text(cell(r, at.rowId)),
      start: start?.date ?? span?.start ?? null, finish: finish?.date ?? span?.finish ?? null, days: days === null ? null : days / perDay,
      actualStart: as?.date ?? (start && (start.actual || begun) ? start.date : null), actualFinish: af?.date ?? (finish && (finish.actual || done) ? finish.date : null),
      pct: pct === null ? null : Math.min(100, Math.max(0, Math.round(pct * 10) / 10)),
      pred: text(cell(r, at.pred)), level: at.level >= 0 && Number.isInteger(Number(text(r[at.level]) || NaN)) ? Number(text(r[at.level])) : null, wbs: text(cell(r, at.wbs)), wbsName: text(cell(r, at.wbsName)),
      amount: ((v) => (Number.isFinite(v) && v > 0 ? v * won : null))(Number(text(cell(r, at.amount)).replace(/[,원₩\s]/g, '') || NaN)),
      instant: typeof s0 === 'number' && s0 === f0 && !Number.isInteger(s0),
      groups: gi.map((_, k) => fill[k] ?? '').filter(Boolean),
    });
  });
  // P6 엑셀의 둘째 줄(사람이 읽는 제목)은 뺀다
  const usable = rows.filter(r => !(r.name && guessRole(r.name) === 'name'));
  const dated = (r: Row) => !!(r.start || r.finish || r.actualStart || r.actualFinish);

  // 깊이: 개요 수준 열 · 번호 매긴 WBS · 들여쓰기 (P6 목록은 상위 공종 이름이 작업 번호 열에 온다)
  const numbered = usable.filter(r => /^\d+(\.\d+)*\.?$/.test(r.wbs));
  const byNumber = numbered.length > usable.length * 0.8 && new Set(numbered.map(r => r.wbs)).size > numbered.length * 0.9;
  const headInCode = at.code >= 0 && usable.some(r => !r.name && r.code);
  const rawHead = (r: Row) => (headInCode ? String(cell(grid.rows[r.line - 1] ?? [], at.code) ?? '') : r.rawName);
  // 들여쓰기는 실제로 깊이를 나타낼 때만(한두 칸 잘못 들어간 빈칸에 속지 않게): 들여 쓴 줄이 충분하고, 날짜가 있는 윗줄은 아랫줄 날짜를 품는다.
  const depth = usable.map(r => indentOf(rawHead(r)));
  const heads = usable.flatMap((r, i) => (i + 1 < usable.length && depth[i + 1] > depth[i] ? [[r, usable[i + 1]] as const] : []));
  const covers = heads.filter(([h, c]) => !dated(h) || !dated(c) || ((h.start ?? '') <= (c.start ?? '9') && (h.finish ?? '9') >= (c.finish ?? '')));
  const indented = headInCode || (depth.filter(d => d > Math.min(...depth)).length >= Math.max(2, usable.length * 0.3) && covers.length >= heads.length * 0.8);
  const levelOf: ((r: Row) => number) | null = at.level >= 0 && usable.some(r => r.level !== null) ? r => r.level ?? 99
    : byNumber ? r => (/^\d/.test(r.wbs) ? r.wbs.replace(/\.$/, '').split('.').length : 99)
    : indented ? r => indentOf(rawHead(r)) : null;

  // P6 의 WBS 코드는 프로젝트 코드로 시작한다(311.31.1.C5) — 모두 같으면 뗀다(XER 로 올렸을 때와 같은 경로가 되게).
  const heads0 = new Set(usable.filter(r => r.wbs).map(r => r.wbs.split('.')[0]));
  const dropHead = !byNumber && heads0.size === 1 && usable.some(r => r.wbs.split('.').length > 2);
  const codeSteps = (wbs: string) => { const c = wbs.split('.').filter(Boolean); return dropHead && c.length > 1 ? c.slice(1) : c; };

  const tasks: (Row & { path: string[] })[] = [];
  let undated = 0;
  if (levelOf) {
    const stack: { level: number; name: string }[] = [];
    usable.forEach((r, i) => {
      const lv = levelOf(r), next = usable[i + 1];
      const heading = (headInCode && !r.name && !!r.code) || (!!next && levelOf(next) > lv && !(headInCode && r.name));
      while (stack.length && stack[stack.length - 1].level >= lv) stack.pop();
      if (heading) { stack.push({ level: lv, name: r.name || r.code }); return; }
      if (!r.name) return;
      if (!dated(r)) { undated++; return; }
      tasks.push({ ...r, path: [...stack.map(x => x.name), ...r.groups] });
    });
  } else {
    // 날짜 없는 줄 = 제목 줄. 잇달아 나온 제목은 큰 것 → 작은 것, 새로 나온 제목은 같은 깊이의 것을 바꾼다.
    let stack: string[] = [], run: string[] = [];
    for (const [i, r] of usable.entries()) {
      // 작업명 없이 공종만 있고 아랫줄이 그 공종 안이면 묶음 줄(날짜가 있어도 작업이 아니다)
      const next = usable[i + 1];
      if (!r.name && r.groups.length && next && (next.name || next.groups.length > r.groups.length) && r.groups.every((g, k) => next.groups[k] === g)) continue;
      if (!dated(r)) {
        const name = r.name || (at.code >= 0 ? r.code : '');
        if (name && !r.groups.length) run.push(name); else if (r.name) undated++;
        continue;
      }
      if (run.length) { stack = [...stack.slice(0, Math.max(0, stack.length - run.length)), ...run]; run = []; }
      const groups = [...r.groups], name = r.name || groups.pop() || '';
      if (!name) { undated++; continue; }
      const wbs = r.wbs && !byNumber ? codeSteps(r.wbs) : [];
      tasks.push({ ...r, name, path: [...stack, ...wbs, ...groups] });
    }
  }
  if (!tasks.length) return out(rows.length ? '날짜가 기재된 작업을 1건도 찾지 못했습니다 — 제목 행과 날짜 열을 확인해 주세요.' : '제목 행 아래에 내용이 없습니다.');

  // 작업 번호
  const notes: string[] = [];
  const made = tasks.filter(r => !r.code).length;
  const used = new Set<string>();
  let dupes = 0;
  const codes = tasks.map(r => {
    const own = r.code || hashCode([...r.path, r.name].join('|').replace(/\s+/g, ' '));
    let c = own;
    for (let n = 2; used.has(c); n++) c = `${own}-${n}`;
    if (c !== own && r.code) dupes++;
    used.add(c);
    return c;
  });
  if (made) notes.push(`작업 번호가 없는 ${made.toLocaleString()}개는 공종·작업명으로 번호를 생성했습니다 — 공정표에서 작업명을 변경하면 다른 작업으로 인식하므로, 변경 후 BIM 연결을 다시 확인하세요.`);
  if (dupes) notes.push(`작업 번호가 중복된 ${dupes}개는 번호 뒤에 -2를 추가했습니다.`);

  // 날짜
  const dataDate = map.dataDate ?? null;
  let swapped = 0, assumedStart = 0, pctNoDate = 0;
  const allDays = tasks.every(r => r.days !== null);
  const activities: (DraftActivity & { dates: NonNullable<DraftActivity['dates']> })[] = tasks.map((r, i) => {
    let start = r.start ?? (r.finish && r.days ? addDays(r.finish, -Math.max(0, Math.ceil(r.days) - 1)) : null) ?? r.actualStart ?? r.finish ?? r.actualFinish!;
    let finish = r.finish ?? (r.days ? addDays(start, Math.max(0, Math.ceil(r.days) - 1)) : null) ?? (r.start ? null : r.actualFinish) ?? start;
    if (finish < start) { [start, finish] = [finish, start]; swapped++; }
    const single = r.days === 0 || (r.days === null && r.instant) || (r.days === null && at.period < 0 && at.finish >= 0 && !(r.start && r.finish) && !(r.actualStart && r.actualFinish));
    const milestone = single ? (r.start || !r.finish ? 'start' as const : 'finish' as const) : undefined;
    let { actualStart, actualFinish } = r;
    let pct = r.pct ?? undefined;
    if (pct && !dataDate && !actualFinish) { pctNoDate++; pct = undefined; }
    if (pct && dataDate) {
      if (pct >= 100 && !actualFinish) actualFinish = finish < dataDate ? finish : dataDate;
      if (!actualStart) { actualStart = start < dataDate ? start : dataDate; assumedStart++; }
    }
    if (actualFinish && !actualStart) { actualStart = start < actualFinish ? start : actualFinish; assumedStart++; }
    return {
      code: codes[i], name: r.name, wbs: '', durationDays: allDays ? r.days! : daysBetween(start, finish) + 1, ...(milestone ? { milestone } : {}), ...(r.amount ? { udfs: { 계약금액: r.amount } } : {}),
      dates: { start, finish, ...(actualStart ? { actualStart } : {}), ...(actualFinish ? { actualFinish } : {}), ...(pct ? { pct } : {}) },
    };
  });
  if (undated) notes.push(`일자가 없어 제외한 행 ${undated.toLocaleString()}개.`);
  if (swapped) notes.push(`완료일이 시작일보다 빠른 ${swapped}개는 시작일과 완료일을 바꿔 읽었습니다 — 공정표를 확인해 주세요.`);
  if (assumedStart) notes.push(`실적 착수일이 없는 ${assumedStart.toLocaleString()}개는 계획 착수일에 착수한 것으로 처리했습니다.`);
  if (pctNoDate) notes.push(`진도율이 있는 작업 ${pctNoDate.toLocaleString()}개 — 기준일을 입력해야 실적으로 집계됩니다.`);

  // 선행 작업
  const byCode = new Set(codes), byLine = new Map(tasks.map((r, i) => [r.rowId, codes[i]]));
  let rels = p6Relations(grids, byCode), missed = 0;
  if (!rels.length && at.pred >= 0) {
    const resolve = (ref: string) => (byCode.has(ref) ? ref : byLine.get(ref) ?? null);
    rels = tasks.flatMap((r, i) => {
      const p = relations(r.pred, resolve);
      missed += p.missed;
      return p.rels.filter(x => x.pred !== codes[i]).map(x => ({ pred: x.pred, succ: codes[i], type: x.type, lagDays: x.lag }));
    });
  }
  if (missed) notes.push(`선행 작업 ${missed.toLocaleString()}개는 해당 작업을 찾지 못했습니다(상위 공종에 지정된 관계 등).`);

  // WBS
  const wbs: DraftWbs[] = [];
  // WBS 가 코드로만 적힌 표: 이름 열이 있으면 그 이름으로(그 WBS 에 바로 든 작업이 있는 단계만 알 수 있다)
  const coded = !levelOf && at.wbs >= 0 && !byNumber;
  const nameOf = new Map(coded ? tasks.filter(r => r.wbs && r.wbsName).map(r => [codeSteps(r.wbs).join('.'), r.wbsName]) : []);
  if (coded && !nameOf.size && tasks.some(r => r.wbs)) notes.push('상위 공종이 이름 없이 코드(예: ' + tasks.find(r => r.wbs)!.wbs + ')로만 기재되어 있습니다 — P6 에서 내보낼 때 「WBS Name」 열을 추가하거나 XER 로 등록하면 명칭으로 표시됩니다.');
  if (!rels.length && tasks.length > 20) notes.push('선후행 관계가 없는 공정표입니다 — 선후행 검토는 할 수 없습니다. 관계까지 검토하려면 XER 로 등록하세요.');
  const nodes = new Map<string, string>(), kids = new Map<string, number>(), shorts = new Map<string, Set<string>>();
  tasks.forEach((r, i) => {
    let parent = '', key = '';
    const own = coded ? codeSteps(r.wbs) : [], codesAt = own.every((c, k) => r.path[k] === c) ? own : [];
    for (const [depth, step] of (r.path.length ? r.path : ['공정']).entries()) {
      const name = (depth < codesAt.length && nameOf.get(codesAt.slice(0, depth + 1).join('.'))) || step;
      const k = `${key}\u0000${step}`;
      let code = nodes.get(k);
      if (!code) {
        const n = (kids.get(parent) ?? 0) + 1;
        kids.set(parent, n);
        code = parent ? `${parent}-${n}` : String(n);
        nodes.set(k, code);
        // 경로(범위 고르기의 열쇠)는 줄이 늘어도 그대로: WBS 코드가 있으면 그 코드, 없으면 이름에서 만든 짧은 코드
        let short = depth < codesAt.length ? step : `W${hashCode(step).slice(-5)}`;
        const taken = shorts.get(parent) ?? new Set<string>();
        for (let n = 2, own0 = short; taken.has(short); n++) short = `${own0}-${n}`;
        shorts.set(parent, taken.add(short));
        wbs.push({ code, short, name, ...(parent ? { parent } : {}) });
      }
      parent = code; key = k;
    }
    activities[i].wbs = parent;
  });
  const start = activities.reduce((m, a) => (a.dates.start < m ? a.dates.start : m), activities[0].dates.start);
  const name = title.replace(/\.[a-z0-9]+$/i, '');
  const xer = buildXer({ project: { code: name.slice(0, 40) || '공정표', name: name || '공정표', start, ...(dataDate ? { dataDate } : {}) }, wbs, activities, relations: rels });
  return out(null, notes, xer);
}
