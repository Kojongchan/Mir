// 수량산출서의 '교각 수량집계표'·'교대 총괄수량집계'를 개소(P1…P46 · A1·A2)별 수량표로 읽는다(수량분개, 사용자 12-29).
// 개소별 집계표(qtyTable.ts)는 '교각공(상선) 7,413㎥' 처럼 노선 합계만 준다 — 이 표에는 그 합계를 이루는 P1 223.6 · P3 198.3 … 이 그대로 있어
// 작업(개소)마다 실제 산출 수량으로 나눌 수 있다(말뚝 본수·작업 일수로 어림하지 않음). 쪽마다 개소 3~4곳씩, 항목 줄은 같은 순서로 되풀이된다.
// 순수 함수 — 쪽 조각: [x, y, 너비, 글](pt, 왼쪽 아래 원점).
import type { Cell } from './qtyTable';

export type PlaceLine = '상선' | '하선';
export interface PlaceRow {
  page: number;
  /** 말뚝공(기초 작업) / 구조물공(기둥·코핑·교대 구체). */
  part: 'pile' | 'body';
  name: string;
  spec: string;
  unit: string;
  /** 개소 → 수량(빈 칸·'-' 는 없음). */
  at: Record<string, number>;
}
/** 표 한 벌. line 은 열 제목에 노선이 적힌 표(교대)만 — 교각 표는 합계가 맞는 노선을 찾아 정한다(qtyPlace.ts). */
export interface PlaceTable { from: number; to: number; line: PlaceLine | null; rows: PlaceRow[] }

const NUM = /^-?[\d,]+(?:\.\d+)?$/;
const norm = (s: string) => s.replace(/\s+/g, '');
const center = (c: Cell) => c[0] + c[2] / 2;
const right = (c: Cell) => c[0] + c[2];
/** 이 표들이 든 쪽인지 고르는 글(두꺼운 산출서 훑기). */
export const PLACE_PAGE = /교각\s*수량집계표\s*\(|교대\s*총괄\s*수량\s*집계|토공\s*수량\s*집계/;
const TITLE = /수량집계표\s*\(\s*(\d+)\s*\)/;

/** 'm' 위에 작게 따로 적힌 2·3 을 단위에 붙인다(m² · m³). */
function joinPowers(cells: Cell[]): Cell[] {
  const powers = cells.filter(c => /^[23]$/.test(c[3].trim()));
  const used = new Set<Cell>();
  const out = cells.map(c => {
    if (c[3].trim() !== 'm') return c;
    const p = powers.find(q => !used.has(q) && Math.abs(q[0] - right(c)) < 2 && q[1] > c[1] && q[1] - c[1] < 7);
    if (!p) return c;
    used.add(p);
    return [c[0], c[1], c[2], `m${p[3].trim()}`] as Cell;
  });
  return out.filter(c => !used.has(c));
}

function lines(cells: Cell[]): Cell[][] {
  const out: Cell[][] = [];
  for (const c of [...cells].sort((a, b) => b[1] - a[1] || a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[0][1] - c[1]) <= 2.5) last.push(c); else out.push([c]);
  }
  for (const l of out) l.sort((a, b) => a[0] - b[0]);
  return out;
}

interface Column { key: string; line: PlaceLine | null; x: number }
interface Page { no: number | null; columns: Column[]; spec: number; unit: number; body: Cell[][] }

function readPage(cells: Cell[]): Page | null {
  const rows = lines(joinPowers(cells));
  const title = rows.slice(0, 6).flat().map(c => TITLE.exec(c[3])).find(Boolean);
  const isAbut = rows.slice(0, 6).flat().some(c => /교대\s*총괄\s*수량\s*집계|토공\s*수량\s*집계/.test(c[3]));
  if (!title && !isAbut) return null;
  const head = rows.findIndex(l => l.some(c => norm(c[3]) === '단위'));
  if (head < 0) return null;
  const spec = rows[head].find(c => norm(c[3]) === '규격'), unit = rows[head].find(c => norm(c[3]) === '단위')!;
  if (!spec) return null;
  const columns: Column[] = [];
  let last = head;
  for (let i = Math.max(0, head - 3); i <= Math.min(rows.length - 1, head + 3); i++) {
    for (const c of rows[i]) {
      const t = norm(c[3]), pier = /^([AP])(\d{1,3})$/.exec(t), abut = /^교대A(\d)\((상선|하선)\)$/.exec(t);
      if (pier && center(c) > center(unit)) columns.push({ key: `${pier[1]}${Number(pier[2])}`, line: null, x: center(c) });
      else if (abut) columns.push({ key: `A${abut[1]}`, line: abut[2] as PlaceLine, x: center(c) });
      // 소계·합계 열도 자리는 차지한다 — 그 열의 숫자가 옆 개소로 들어가지 않게
      else if (/^(소계|합계|계|합계\(교각공\)|받침)$/.test(t) && center(c) > center(unit)) columns.push({ key: '', line: null, x: center(c) });
      else continue;
      last = Math.max(last, i);
    }
  }
  columns.sort((a, b) => a.x - b.x);
  if (!columns.some(c => c.key)) return null;
  return { no: title ? Number(title[1]) : null, columns, spec: center(spec), unit: center(unit), body: rows.slice(last + 1) };
}

const value = (s: string) => Number(s.replace(/,/g, ''));

/** 숫자 줄의 값 → 열. 숫자는 칸 안에서 가운데(본수) 또는 오른쪽(수량)으로 붙는다 — 칸 경계(제목 가운데의 중간)로 가른다. */
function columnAt(columns: Column[], c: Cell, half: number): Column {
  const x = right(c) - half / 2;
  return columns.reduce((b, k) => (Math.abs(k.x - x) < Math.abs(b.x - x) ? k : b));
}

/**
 * 쪽들 → 표. 표 번호가 (1)로 돌아가면 새 표. 같은 항목 줄은 쪽(개소 묶음)마다 되풀이되므로 '쪽 첫 항목 + 항목 + 그 쪽에서 몇 번째' 로 잇는다.
 */
export function parsePlaceTables(pages: { page: number; cells: Cell[] }[]): PlaceTable[] {
  const out: PlaceTable[] = [];
  type Build = { table: PlaceTable; rows: Map<string, PlaceRow>; blocks: Map<string, PlaceRow['part']>; part: PlaceRow['part'] };
  let pier: Build | null = null;
  const abut = new Map<PlaceLine, Build>();
  const start = (page: number, line: PlaceLine | null): Build => {
    const table: PlaceTable = { from: page, to: page, line, rows: [] };
    out.push(table);
    return { table, rows: new Map(), blocks: new Map(), part: 'pile' };
  };
  for (const p of pages) {
    const pg = readPage(p.cells);
    if (!pg) continue;
    const isAbut = pg.columns.some(c => c.line);
    if (!isAbut && (pg.no === 1 || !pier)) pier = start(p.page, null);
    const xs = pg.columns.map(c => c.x), half = xs.length > 1 ? Math.min(...xs.slice(1).map((x, i) => x - xs[i])) / 2 : 40;
    const read: { name: string; spec: string; unit: string; values: [Column, number][]; heading: string }[] = [];
    let lastName = '';
    for (const l of pg.body) {
      const nums: [Column, number][] = [], name: string[] = [], spec: string[] = [], unit: string[] = [];
      for (const c of l) {
        const s = c[3].trim();
        if (center(c) > pg.unit + 14 || (NUM.test(s) && c[0] > pg.unit + 8)) {
          if (NUM.test(s)) nums.push([columnAt(pg.columns, c, half), value(s)]);
          continue;
        }
        const x = center(c);
        if (Math.abs(x - pg.unit) < Math.abs(x - pg.spec) && c[0] > pg.spec) unit.push(s);
        else if (c[0] > pg.spec - 75 && x > pg.spec - 60) spec.push(s);
        else name.push(s);
      }
      const text = name.join(' ').replace(/\s+/g, ' ').trim();
      const bare = text.replace(/^(?:[A-Z]\.|\d+(?:[.-]\d+)*\.?|\(\s*\d+\s*\)|[①-⑳]|\d+\))\s*/, '').trim();
      if (/[가-힣A-Za-z]/.test(bare)) lastName = bare;
      read.push({ name: /[가-힣A-Za-z]/.test(bare) ? bare : lastName, spec: spec.join(' '), unit: unit.join(''), values: nums, heading: text });
    }
    // 말뚝공 ↔ 구조물공: 쪽 첫머리는 앞 묶음이 끝난 상태에서 시작한다(같은 묶음의 다른 개소 쪽이 아니라)
    const firstRow = read.find(r => r.unit);
    if (!firstRow) continue;
    const block = `${norm(firstRow.name)}|${norm(firstRow.spec)}`;
    const builds: Build[] = isAbut
      ? [...new Set(pg.columns.map(c => c.line).filter((x): x is PlaceLine => !!x))].map(line => abut.get(line) ?? abut.set(line, start(p.page, line)).get(line)!)
      : [pier!];
    for (const b of builds) {
      b.table.to = p.page;
      let part = isAbut ? b.part : b.blocks.get(block) ?? b.part;
      if (!b.blocks.has(block)) b.blocks.set(block, part);
      const seen = new Map<string, number>();
      for (const r of read) {
        if (/구조물공$/.test(r.heading) || /^C\.\s*구/.test(r.heading)) part = 'body';
        else if (/^A\.\s*(토|말뚝)/.test(r.heading)) part = 'pile';
        if (!r.unit) continue;
        const k0 = `${block}|${norm(r.name)}|${norm(r.spec)}|${r.unit}`, n = seen.get(k0) ?? 0;
        seen.set(k0, n + 1);
        const own = r.values.filter(([c]) => c.key && (!isAbut || c.line === b.table.line));
        if (!own.length) continue;
        let row = b.rows.get(`${k0}|${n}`);
        if (!row) { row = { page: p.page, part, name: r.name, spec: r.spec, unit: r.unit, at: {} }; b.rows.set(`${k0}|${n}`, row); b.table.rows.push(row); }
        for (const [c, v] of own) if (v) row.at[c.key] = (row.at[c.key] ?? 0) + v;
      }
      b.part = part;
    }
  }
  for (const t of out) t.rows = t.rows.filter(r => Object.keys(r.at).length);
  return out.filter(t => t.rows.length);
}
