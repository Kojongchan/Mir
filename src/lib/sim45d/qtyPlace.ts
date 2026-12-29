// 수량분개를 개소별 산출 수량으로(사용자 12-29 「더 정확하게 할 수 있으면」): 내역 항목마다 교각 수량집계표(placeTable.ts)에서 같은 항목 줄을 찾아
// 개소(P1…P46 · A1·A2) 수량을 붙인다. 찾는 기준은 이름이 아니라 합계다 — 그 줄의 개소 합이 개소별 집계표의 노선 합계와 맞아야 붙인다(0.5% 안).
//   - 주간·야간으로 나뉜 항목: 두 합계가 맞는 이어진 개소 구간을 찾는다(예 야간 = P38~P46)
//   - 개소 줄이 없는 항목(자재·운반·커플러): 같은 개소의 철근 또는 콘크리트 수량에 비례(like)
//   - 현장타설말뚝 시험·장비처럼 개소가 안 적힌 항목: 말뚝 본수에 비례(count)
// 어느 것도 안 되면 붙이지 않는다 — 배분은 예전처럼 본수·일수로(qtySplit.ts). 한 번 읽어 두 노선 것을 모두 붙인다(반대 노선 대상이 그대로 쓴다). 순수 함수.
import type { PlaceRow, PlaceTable } from './placeTable';
import type { LineKey, QtySplitData } from './qtySplit';

type Line = QtySplitData['lines'][number];
type At = Record<string, number>;

const sumAt = (at: At) => Object.values(at).reduce((s, v) => s + v, 0);
const unitKey = (u: string) => u.replace(/\s/g, '').replace(/㎥|m³/g, 'm3').replace(/㎡|m²/g, 'm2').replace(/^tonf?$/i, 't')
  .replace(/^(EA|개|본|개소|회|매|대)$/i, 'ea').replace(/^공\/.*/, '공m3').toLowerCase();
const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.6, Math.abs(b) * 0.005);
const NIGHT = /\(야간[^)]*\)/;
const key = (s: string) => s.replace(NIGHT, '').replace(/\(표준시장\)|\s|[(),.·]/g, '').replace(/㎜/g, 'mm').replace(/[φΦ]/g, 'd').toLowerCase();
/** 글자 두 개씩 묶은 것의 겹침(0~1). */
function alike(a: string, b: string): number {
  const grams = (s: string) => { const m = new Map<string, number>(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) ?? 0) + 1); } return m; };
  const x = grams(a), y = grams(b);
  let n = 0;
  for (const [g, c] of x) n += Math.min(c, y.get(g) ?? 0);
  return (2 * n) / Math.max(1, a.length + b.length - 2);
}
const score = (l: Line, r: PlaceRow) => alike(key(l.name + l.spec), key(r.name + r.spec));
const placeNo = (p: string) => Number(p.slice(1));
const isPile = (l: Line) => /토공|기초/.test((l.path ?? []).join(' ')) && !/교각공/.test((l.path ?? []).join(' '));

const columnOf = (l: Line, line: LineKey) => l.cols?.[line ? `교각공(${line})` : '교각공'] ?? 0;

/** 줄의 개소 합이 v 와 맞는가(0.5% 안). 거의 같으면(0.05%) 표기가 달라도 받고, 아니면 이름도 닮아야 한다 — 정수(본·회)는 우연히 맞기 쉬워 늘 이름까지 본다. */
function rowFor(l: Line, v: number, rows: PlaceRow[]): PlaceRow | null {
  let best: PlaceRow | null = null, top = -1;
  for (const r of rows) {
    const sum = sumAt(r.at);
    if (unitKey(r.unit) !== unitKey(l.unit) || !close(sum, v)) continue;
    const same = score(l, r), sure = !Number.isInteger(v) && Math.abs(sum - v) <= v * 0.0005, flat = new Set(Object.values(r.at)).size === 1;
    if (same < 0.15 && !sure && !(flat && v >= 20)) continue;
    const s = same + ((r.part === 'pile') === isPile(l) ? 0.2 : 0) - Math.min(0.1, Math.abs(sum - v) / Math.max(1, v));
    if (s > top) { top = s; best = r; }
  }
  return best;
}

/** 이어진 개소 구간 가운데 합이 v 인 것들. */
function runsOf(at: At, places: string[], v: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < places.length; i++) {
    let s = 0;
    for (let j = i; j < places.length; j++) { s += at[places[j]] ?? 0; if (Math.abs(s - v) <= Math.max(0.05, v * 0.0005)) out.push(`${i}-${j}`); if (s > v * 1.01 + 1) break; }
  }
  return out;
}

const pick = (at: At, keep: (p: string) => boolean): At => Object.fromEntries(Object.entries(at).filter(([p]) => keep(p)));
const round = (at: At): At => Object.fromEntries(Object.entries(at).map(([p, v]) => [p, Math.round(v * 1000) / 1000]));

/** 교대 줄의 부분 합(주간·야간처럼 일부 교대만 든 항목) — 모두 든 것부터. 반대 노선 교대는 이름 뒤에 ' 를 붙인다. */
function subsets(r: PlaceRow, other?: PlaceRow): PlaceRow[] {
  const all = [...Object.entries(r.at), ...Object.entries(other?.at ?? {}).map(([p, v]) => [`${p}'`, v] as [string, number])];
  if (all.length > 6) return [{ ...r, at: Object.fromEntries(all) }];
  const out: PlaceRow[] = [];
  for (let m = (1 << all.length) - 1; m > 0; m--) out.push({ ...r, at: Object.fromEntries(all.filter((_, i) => m & (1 << i))) });
  return out.sort((x, y) => Object.keys(y.at).length - Object.keys(x.at).length);
}

export interface PlaceReport {
  line: LineKey;
  /** 개소 수량을 그대로 붙인 항목 수 / 같은 개소의 철근·콘크리트(또는 말뚝 본수)에 비례시킨 항목 수 / 못 붙인 항목(교각 열이 있는 것만). */
  exact: number; like: number; none: { id: string; name: string; spec: string; amount: number }[];
  night: string[];
  pages: string;
}

/** 이 노선의 교각 표: 집계표의 교각공(노선) 합계와 맞는 줄이 가장 많은 표. */
export function tableOf(data: Pick<QtySplitData, 'lines'>, tables: PlaceTable[], line: LineKey): PlaceTable | null {
  let best: PlaceTable | null = null, top = 0;
  for (const t of tables) {
    if (t.line) continue;
    const n = data.lines.filter(l => { const v = columnOf(l, line); return v > 1 && !Number.isInteger(v) && t.rows.some(r => unitKey(r.unit) === unitKey(l.unit) && close(sumAt(r.at), v)); }).length;
    if (n > top) { top = n; best = t; }
  }
  return top >= 3 ? best : null;
}

/** 내역 항목에 개소 수량을 붙인 새 분개 자료(상·하선이 있으면 둘 다). 맞는 표가 없으면 null. */
export function attachPlaces(data: QtySplitData, tables: PlaceTable[], source: string): { data: QtySplitData; reports: PlaceReport[] } | null {
  const keys: LineKey[] = data.lines.some(l => l.cols && Object.keys(l.cols).some(k => /\((상선|하선)\)/.test(k))) ? ['상선', '하선'] : [''];
  const bare = { ...data, lines: data.lines.map(({ at: _a, by: _b, ...l }): Line => l) };
  const got = keys.flatMap(k => { const r = attachLine(bare, tables, k); return r ? [{ key: k, ...r }] : []; });
  if (!got.length) return null;
  const lines = bare.lines.map((l, i): Line => {
    const own = got.filter(g => g.found[i]);
    return own.length ? { ...l, at: Object.fromEntries(own.map(g => [g.key, g.found[i]!.at])), by: Object.fromEntries(own.map(g => [g.key, g.found[i]!.by])) } : l;
  });
  return { data: { ...data, lines, place: { source: `${source} · ${got.map(g => g.report.pages).join(' · ')}`,
    lines: Object.fromEntries(got.map(g => [g.key, { ...(g.report.night.length ? { night: g.report.night } : {}), ...g.column }])) } }, reports: got.map(g => g.report) };
}

type By = 'place' | 'like' | 'count';
function attachLine(data: QtySplitData, tables: PlaceTable[], line: LineKey): { found: ({ at: At; by: By } | null)[]; column: { column?: At; columnFrom?: 'form' }; report: PlaceReport } | null {
  const pier = tableOf(data, tables, line);
  const mine = tables.find(t => t.line === line), other = tables.find(t => t.line && t.line !== line);
  if (!pier && !mine) return null;
  const rows = pier?.rows ?? [];
  const places = [...new Set(rows.flatMap(r => Object.keys(r.at)))].sort((a, b) => placeNo(a) - placeNo(b));

  // 주간·야간: 같은 이름의 짝이 있고 두 합계의 합이 한 줄의 합계와 맞으면, 야간 합계를 만드는 구간에 한 표씩
  const base = (l: Line) => `${key(l.name)}|${key(l.spec)}|${unitKey(l.unit)}|${isPile(l)}`;
  const nights = data.lines.filter(l => NIGHT.test(l.name) && columnOf(l, line));
  const votes = new Map<string, number>(), pairs = new Map<string, PlaceRow>();
  for (const n of nights) {
    for (const day of data.lines) {
      if (NIGHT.test(day.name) || base(day) !== base(n) || !columnOf(day, line)) continue;
      const row = rowFor(day, columnOf(day, line) + columnOf(n, line), rows);
      if (!row) continue;
      pairs.set(day.id, row); pairs.set(n.id, row);
      for (const run of runsOf(row.at, places, columnOf(n, line))) votes.set(run, (votes.get(run) ?? 0) + 1);
      break;
    }
  }
  // 표가 갈리면(같은 표수의 구간이 둘) 정하지 않는다
  const [first, second] = [...votes].sort((a, b) => b[1] - a[1]), run = first?.[0] ?? '';
  const [from, to] = run.split('-').map(Number);
  const night = first && first[1] > (second?.[1] ?? 0) ? places.slice(from, to + 1) : [];

  const find = (part: PlaceRow['part'], re: RegExp) => rows.filter(r => r.part === part && re.test(r.name)).sort((a, b) => sumAt(b.at) - sumAt(a.at))[0];
  /** 줄이 여럿으로 나뉜 것(거푸집 높이별)을 개소마다 더한다. */
  const total = (keep: (r: PlaceRow) => boolean): At | null => {
    const out: At = {};
    for (const r of rows) if (keep(r)) for (const [p, n] of Object.entries(r.at)) out[p] = (out[p] ?? 0) + n;
    return Object.keys(out).length ? out : null;
  };
  const driver = (l: Line): { at: At | null | undefined; by: By } => {
    const part = isPile(l) ? 'pile' as const : 'body' as const, text = `${l.name} ${l.spec}`;
    if (/철근|커플러|고철/.test(text)) return { at: find(part, /철근가공/)?.at, by: 'like' };
    if (/COPING|코핑/i.test(text)) return { at: total(r => r.part === 'body' && /거푸집/.test(r.name) && /코핑/.test(r.spec)), by: 'like' };
    if (/PIER|교각부/i.test(text)) return { at: total(r => r.part === 'body' && /거푸집/.test(r.name) && /원형/.test(r.spec)), by: 'like' };
    if (part === 'pile' && /현장타설말뚝|D3,?000|장비조립/.test(text)) return { at: find('pile', /말뚝조성/)?.at, by: 'count' };
    if (/시멘트|콘크리트|양생/.test(text)) return { at: find(part, /콘크리트\s*타설/)?.at, by: 'like' };
    return { at: null, by: 'like' };
  };
  const report: PlaceReport = { line, exact: 0, like: 0, none: [], night, pages: '' };
  const found = data.lines.map((l): { at: At; by: By } | null => {
    let at: At = {}, by: By | undefined;
    // 합계만 적힌 교각 항목(강재거푸집 제작 PIER FORM)도 개소에 붙인다
    const sumOnly = !!l.cols && /교각공/.test((l.path ?? []).join(' ')) && Object.keys(l.cols).every(k => /^(계|합계)$/.test(k));
    const v = columnOf(l, line) || (sumOnly ? l.qty : 0);
    if (v && pier) {
      const pair = pairs.get(l.id), whole = pair || sumOnly ? null : rowFor(l, v, rows);
      const isNight = NIGHT.test(l.name);
      if (whole) { at = whole.at; by = 'place'; }
      else if (pair && night.length) { at = pick(pair.at, p => night.includes(p) === isNight); by = 'place'; }
      else {
        const d = driver(l);
        if (d.at) { at = isNight && night.length ? pick(d.at, p => night.includes(p)) : d.at; by = d.by; }
      }
      if (by === 'place') report.exact++; else if (by) report.like++; else report.none.push({ id: l.id, name: l.name, spec: l.spec, amount: l.amount });
    }
    // 교대: 한 표에 두 노선 교대가 같이 있다(하선 A1 · 상선 A1 · 하선 A2). 교대공 합계를 만드는 교대들을 찾아 이 노선 것만 남긴다
    const a = l.cols?.['교대공'];
    if (a && mine) {
      const row = rowFor(l, a, mine.rows.flatMap(r => subsets(r, other?.rows.find(x => x.page === r.page && x.name === r.name && x.spec === r.spec && x.unit === r.unit))));
      const own = row ? pick(row.at, p => !p.endsWith("'")) : {};
      if (Object.keys(own).length) { at = { ...at, ...own }; by ??= 'place'; }
    }
    return Object.keys(at).length && by ? { at: round(at), by } : null;
  });
  report.pages = `${line ? `${line} ` : ''}${[pier && `교각 ${pier.from}~${pier.to}쪽`, mine && `교대 ${mine.from}~${mine.to}쪽`].filter(Boolean).join('·')}`;
  return { found, column: pier ? columnParts(rows) : {}, report };
}

/**
 * 기둥 ↔ 코핑: 산출서 구체 콘크리트는 둘을 합쳐 적는다. 기둥 몫 = 원형거푸집 면적 × 지름 ÷ 4(원기둥의 체적 ÷ 옆면적) ÷ 구체 콘크리트.
 * 모델 체적이 있으면 withModelColumns 로 바꾼다.
 */
function columnParts(rows: PlaceRow[]): { column?: At; columnFrom?: 'form' } {
  const conc = rows.filter(r => r.part === 'body' && /콘크리트\s*타설/.test(r.name) && /철근/.test(r.spec));
  const total: At = {}, column: At = {};
  for (const r of conc) for (const [p, v] of Object.entries(r.at)) total[p] = (total[p] ?? 0) + v;
  for (const r of rows) {
    const d = r.part === 'body' && /거푸집/.test(r.name) && /원형/.test(r.spec) ? /D\s?=?\s?(\d{3,5})\s?mm/i.exec(r.spec) : null;
    if (d) for (const [p, v] of Object.entries(r.at)) column[p] = (column[p] ?? 0) + v * Number(d[1]) / 4000;
  }
  const out: At = {};
  for (const [p, v] of Object.entries(column)) if (total[p] > 0) out[p] = Math.min(0.95, v / total[p]);
  return Object.keys(out).length ? { column: round(out), columnFrom: 'form' } : {};
}

/** 모델 체적으로 이 노선의 기둥·코핑 몫을 바꾼다(개소마다 둘 다 체적이 있을 때만). */
export function withModelColumns(data: QtySplitData, line: LineKey, vol: ReadonlyMap<string, { pier: number; coping: number }>): QtySplitData {
  const own = [...vol].filter(([, v]) => v.pier > 0 && v.coping > 0).map(([p, v]) => [p, v.pier / (v.pier + v.coping)] as const);
  const cur = data.place?.lines[line];
  if (!own.length || !cur || !data.place) return data;
  return { ...data, place: { ...data.place, lines: { ...data.place.lines, [line]: { ...cur, column: round({ ...cur.column, ...Object.fromEntries(own) }), columnFrom: 'model' } } } };
}
