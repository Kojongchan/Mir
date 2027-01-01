/** 기성 서류 엑셀 — 집계표·명세서·작업별 실적·정산/청구. 금액 칸은 수식(수량 × 단가 버림, 합계)이라 그대로 검산할 수 있다. */
import type { CellObject, WorkSheet } from 'xlsx';
import { roundName } from './form';
import { groupRows, mergeLines, nowOf, phaseCumOf, rateOf, type Amt, type BillingForm, type RoundResult } from './round';

type Cell = string | number | null | { f: string; v: number };
const FMT = '#,##0;-#,##0;-', QTY = '#,##0.####;-#,##0.####;-', PCT = '0.00%';

export interface ExcelSheet { name: string; rows: Cell[][]; widths: number[]; /** 열 → 서식. */ formats: Record<number, string>; merges?: string[] }

/** 시트 내용(순수 — 시험할 수 있게 파일 만들기와 나눔). */
export function roundSheets(r: RoundResult, form: BillingForm): ExcelSheet[] {
  const name = roundName(form, r), multi = form.phases.length > 1;
  const amt = (a: Amt): Cell[] => [a.total, a.prev - a.phasePrev, a.phasePrev, nowOf(a), phaseCumOf(a), a.cum, a.total ? rateOf(a) : null];
  const sum: Cell[][] = [[`${name} 기성부분 집계표`], [`기준일 ${r.basis} · 단위 원`], ['공종', '도급액', '이전 차수까지', multi ? `제${r.phase}차 전회` : '전회', '금회', multi ? `제${r.phase}차 누계` : '누계', '총누계', '기성률', '비고']];
  const part = (s: string) => r.items.filter((x) => x.section === s && (x.total || x.cum || x.prev)).map((x): Cell[] => [x.name, ...amt(x), [x.how === 'rate' ? '공정률' : x.section === 'direct' ? '' : '실정산', x.adj ? `단수조정 ${x.adj}` : ''].filter(Boolean).join(' · ')]);
  const plus = (a: Amt, b: Amt): Amt => ({ total: a.total + b.total, prev: a.prev + b.prev, phasePrev: a.phasePrev + b.phasePrev, cum: a.cum + b.cum });
  for (const g of groupRows(r.lines)) sum.push([`${g.section} ${g.group}`, ...amt(g), '']);
  sum.push(...part('direct'), ['직접공사비 계', ...amt(r.direct), ''], ...part('cost'), ['순공사비 계', ...amt(plus(r.direct, r.cost)), ''], ...part('over'),
    ['공사비 계(공급가액)', ...amt(r.supply), ''], [`부가가치세(${form.vat}%)`, ...amt(r.vat), ''], ['도급액 계', ...amt(r.grand), ''], ...part('supplied'));

  const det: Cell[][] = [[`${name} 기성부분 명세서`], [`기준일 ${r.basis} · 단위 원`], ['구간', '공종', '공종명', '규격', '단위', '단가', '계약 수량', '계약 금액', '전회 수량', '전회 금액', '금회 수량', '금회 금액', '누계 수량', '누계 금액', '잔여 수량', '잔여 금액', '비고']];
  const lines = mergeLines(r.lines).sort((a, b) => a.section.localeCompare(b.section, 'ko', { numeric: true }) || a.group.localeCompare(b.group, 'ko', { numeric: true }));
  const first = det.length + 1;
  for (const l of lines) {
    const n = det.length + 1;
    // 다 끝난 항목은 계약 금액 그대로, 아니면 수량 × 단가 버림 — 화면과 같은 규칙.
    const done = l.cq >= l.qty && !l.gone, cum: Cell = l.gone || l.cq === 0 ? l.ca : done ? { f: `H${n}`, v: l.ca } : Math.trunc(l.cq * l.price + 1e-6) === l.ca ? { f: `TRUNC(M${n}*F${n}+0.000001)`, v: l.ca } : l.ca;
    det.push([l.section, l.group, l.name, l.spec, l.unit, l.price, l.qty, l.amt, l.pq, l.pa, { f: `M${n}-I${n}`, v: l.cq - l.pq }, { f: `N${n}-J${n}`, v: l.ca - l.pa }, l.cq, cum, { f: `G${n}-M${n}`, v: l.qty - l.cq }, { f: `H${n}-N${n}`, v: l.amt - l.ca }, l.gone ? '현재 내역서에 없음' : l.edited ? `정산${l.why ? `: ${l.why}` : ''}` : '']);
  }
  const last = det.length, col = (c: string, v: number): Cell => (lines.length ? { f: `SUM(${c}${first}:${c}${last})`, v } : 0);
  const t = lines.reduce((s, l) => ({ a: s.a + l.amt, p: s.p + l.pa, c: s.c + l.ca }), { a: 0, p: 0, c: 0 });
  det.push(['계', '', '', '', '', null, null, col('H', t.a), null, col('J', t.p), null, col('L', t.c - t.p), null, col('N', t.c), null, col('P', t.a - t.c), '']);

  const act: Cell[][] = [[`${name} 작업별 실적`], [`기준일 ${r.basis}`], ['구간', '작업', '작업 코드', '배분 공사비', '전회 %', '기록 %', '금회 %', '누계 %', '근거']];
  for (const a of r.acts) if (a.pct || a.prev) act.push([a.where, a.name, a.code, a.amount, a.prev / 100, a.rec === null ? null : a.rec / 100, (a.pct - a.prev) / 100, a.pct / 100, a.edited ? `정산${a.why ? `: ${a.why}` : ''}` : '실적 기록']);

  const claim: Cell[][] = [[`${name} 기성금 청구`], ['단위 원'], ['계약상대자', '지분(%)', '기성금액', '선금 수령액', '전회까지 정산', '금회 선금 정산', '청구금액', '공급가액', '부가세']];
  for (const c of r.claims) claim.push([c.company, c.share, c.amount, c.advance, c.settledBefore, c.settled, c.claim, c.supply, c.vat]);

  return [
    { name: '집계표', rows: sum, widths: [38, 18, 16, 16, 16, 16, 18, 10, 22], formats: { 1: FMT, 2: FMT, 3: FMT, 4: FMT, 5: FMT, 6: FMT, 7: PCT } },
    { name: '명세서', rows: det, widths: [14, 22, 30, 28, 7, 12, 12, 16, 12, 16, 12, 16, 12, 16, 12, 16, 18], formats: { 5: FMT, 6: QTY, 7: FMT, 8: QTY, 9: FMT, 10: QTY, 11: FMT, 12: QTY, 13: FMT, 14: QTY, 15: FMT } },
    { name: '작업별 실적', rows: act, widths: [36, 28, 20, 18, 9, 9, 9, 9, 26], formats: { 3: FMT, 4: PCT, 5: PCT, 6: PCT, 7: PCT } },
    { name: '청구', rows: claim, widths: [24, 9, 18, 18, 18, 18, 18, 18, 16], formats: { 2: FMT, 3: FMT, 4: FMT, 5: FMT, 6: FMT, 7: FMT, 8: FMT } },
  ];
}

export async function downloadExcel(r: RoundResult, form: BillingForm, fileName: string): Promise<void> {
  const XLSX = await import('xlsx');
  const book = XLSX.utils.book_new();
  for (const s of roundSheets(r, form)) {
    const sheet: WorkSheet = {};
    s.rows.forEach((row, y) => row.forEach((c, x) => {
      if (c === null || c === '') return;
      const cell: CellObject = typeof c === 'object' ? { t: 'n', v: c.v, f: c.f } : typeof c === 'number' ? { t: 'n', v: c } : { t: 's', v: c };
      if (cell.t === 'n' && y > 2 && s.formats[x]) cell.z = s.formats[x];
      sheet[XLSX.utils.encode_cell({ r: y, c: x })] = cell;
    }));
    sheet['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(0, s.rows.length - 1), c: s.widths.length - 1 } });
    sheet['!cols'] = s.widths.map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(book, sheet, s.name);
  }
  XLSX.writeFile(book, fileName);
}
