/**
 * 엑셀(xls·xlsx) 바이트 → 시트 행. 순수 함수 — 부르는 쪽이 xlsx 라이브러리를 넘긴다.
 * 직접 부르지 말고 readSheets(readSheets.ts)를 쓴다: 올린 파일은 화면·서버와 떼어 낸 곳에서 읽어야 한다.
 */
import type * as Lib from 'xlsx';

export interface SheetWant {
  /** 'boq': 산출내역서의 「내역서」 시트 하나(없으면 이름에 「내역」이 든 시트, 그것도 없으면 첫 시트). */
  pick?: 'boq';
  /** 셀 값 대신 엑셀에 보이는 글자(서식 적용). */
  text?: boolean;
  /** 빈 칸에 넣을 값(기본: 비워 둔다). */
  blank?: null | '';
  /** 빈 줄을 뺀다. */
  skipBlankRows?: boolean;
  /** 숨긴 시트·빈 시트를 빼고, A1 부터 빈 줄까지 그대로(줄·열 번호가 엑셀과 같게). */
  grid?: boolean;
}
export interface SheetRows { name: string; rows: unknown[][]; date1904: boolean }

/** 'B3:K90' → 'A1:K90'. */
const fromTop = (ref: string) => `A1:${ref.split(':')[1] ?? ref}`;

export function parseSheets(XLSX: typeof Lib, bytes: Uint8Array, want: SheetWant = {}): SheetRows[] {
  const wb = XLSX.read(bytes, { type: 'array', cellDates: false }); // 날짜는 엑셀 값 그대로 — 시간대에 흔들리지 않게
  const date1904 = !!wb.Workbook?.WBProps?.date1904;
  const hidden = new Set((wb.Workbook?.Sheets ?? []).filter((s) => s.Hidden).map((s) => s.name));
  const names = want.pick === 'boq'
    ? [wb.Sheets['내역서'] ? '내역서' : wb.SheetNames.find((n) => /내역/.test(n)) ?? wb.SheetNames[0]]
    : want.grid ? wb.SheetNames.filter((n) => !hidden.has(n) && wb.Sheets[n]?.['!ref']) : wb.SheetNames;
  return names.filter((n) => n !== undefined && wb.Sheets[n]).map((name) => {
    const ws = wb.Sheets[name], ref = ws['!ref'];
    const rows = XLSX.utils.sheet_to_json<unknown[]>(want.grid && ref ? { ...ws, '!ref': fromTop(ref) } : ws, {
      header: 1, raw: !want.text,
      ...(want.blank !== undefined ? { defval: want.blank } : {}),
      ...(want.skipBlankRows ? { blankrows: false } : want.grid ? { blankrows: true } : {}),
    });
    return { name, rows, date1904 };
  });
}
