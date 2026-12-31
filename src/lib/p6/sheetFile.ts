/** 공정표 파일 → 공정표. XER 은 그대로, 엑셀(xls·xlsx)·CSV 는 시트를 풀어 sheet.ts 로 읽는다. 브라우저와 서버(AI 연결)가 같이 쓴다. */
import { readSchedule, scopeXer, type P6Schedule } from './schedule.js';
import { readSheet, type Cell, type SheetGrid, type SheetMap, type SheetResult } from './sheet.js';
import { decodeXer, encodeXer, parseXer, serializeXer, type XerDoc } from './xer.js';

export const isXer = (name: string) => /\.xer$/i.test(name);
export const isSheet = (name: string) => /\.(xlsx?|xlsm|csv)$/i.test(name);

/** 쉼표·탭으로 나눈 글(CSV). 한글 윈도 엑셀은 CP949 로 저장한다. */
function csvRows(bytes: Uint8Array): Cell[][] {
  let s: string;
  try { s = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { s = new TextDecoder('euc-kr').decode(bytes); }
  s = s.replace(/^\ufeff/, '');
  const sep = (s.split('\n', 1)[0].match(/\t/g)?.length ?? 0) > 1 ? '\t' : ',';
  const rows: Cell[][] = [];
  let row: Cell[] = [], cur = '', quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) { if (ch !== '"') cur += ch; else if (s[i + 1] === '"') { cur += '"'; i++; } else quoted = false; }
    else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (ch !== '\r') cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.map(r => r.map(c => (typeof c === 'string' && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(c.trim()) ? Number(c) : c)));
}

/** 엑셀·CSV 의 시트들(날짜는 엑셀 값 그대로 — 시간대에 흔들리지 않게). */
export async function sheetGrids(bytes: Uint8Array, name: string): Promise<SheetGrid[]> {
  if (/\.csv$/i.test(name)) return [{ name: 'CSV', rows: csvRows(bytes) }];
  const XLSX = await import('xlsx');
  const wb = XLSX.read(bytes, { type: 'array', cellDates: false });
  const date1904 = !!wb.Workbook?.WBProps?.date1904;
  const hidden = new Set((wb.Workbook?.Sheets ?? []).filter(s => s.Hidden).map(s => s.name));
  return wb.SheetNames.filter(n => !hidden.has(n) && wb.Sheets[n]?.['!ref']).map(n => ({
    // 빈 줄도 그대로 둔다(제목 줄 번호가 엑셀 줄 번호와 맞게)
    name: n, rows: XLSX.utils.sheet_to_json<Cell[]>({ ...wb.Sheets[n], '!ref': fromTop(wb.Sheets[n]['!ref']!) }, { header: 1, raw: true, defval: null, blankrows: true }), date1904,
  }));
}
/** 'B3:K90' → 'A1:K90' (줄·열 번호가 엑셀과 같게). */
const fromTop = (ref: string) => `A1:${ref.split(':')[1] ?? ref}`;

export interface ReadFile { schedule: P6Schedule; /** 범위로 줄이기 전 작업 수 · 이 파일에 없는 범위. */ total: number; missed: string[]; /** 엑셀이면 읽은 결과(열 맞춤·알림). */ sheet: SheetResult | null; /** 4D 화면·P6 로 넘길 XER(엑셀이면 만든 것). */ xer: Uint8Array }

/** 공정표 파일 하나를 읽는다(scope = 이 대상의 WBS 코드 경로, 비면 전체). 못 읽으면 까닭을 담아 던진다. */
export async function readScheduleFile(bytes: Uint8Array, name: string, map?: SheetMap | null, scope: readonly string[] = []): Promise<ReadFile> {
  const finish = (full: XerDoc, sheet: SheetResult | null, whole: () => Uint8Array): ReadFile => {
    const all = readSchedule(full), scoped = scopeXer(full, scope);
    if (!scoped) throw new Error('선택한 범위(WBS)가 이 공정표에 없습니다 — 5단계 「공정표 검토」에서 이 대상의 범위를 다시 선택하세요.');
    const { doc, missed } = scoped;
    return doc === full ? { schedule: all, sheet, xer: whole(), total: all.activities.length, missed }
      : { schedule: readSchedule(doc), sheet, xer: encodeXer(serializeXer(doc), 'utf-8'), total: all.activities.length, missed };
  };
  if (isXer(name)) return finish(parseXer(decodeXer(bytes).text), null, () => bytes);
  if (!isSheet(name)) throw new Error(`공정표로 읽을 수 없는 형식입니다(${name}) — XER·엑셀·CSV 형식으로 등록하세요.`);
  const sheet = readSheet(await sheetGrids(bytes, name), name, map);
  if (!sheet.schedule || !sheet.xer) throw new Error(`엑셀 공정표를 읽지 못했습니다 — ${sheet.problem}`);
  const made = sheet.xer;
  return finish(made, sheet, () => encodeXer(serializeXer(made), 'utf-8'));
}
