// 산출서 ↔ BIM 수량을 개소마다 맞대고 사람이 판정한다(사용자 12-29 「차이가 발생되는 건 사람이 체크할 수 있게」).
// qtyCompare.ts 는 부위 합계만 보여 준다 — 합계가 맞아도 개소끼리 엇갈릴 수 있어(말뚝이 옆 교각으로 이름 붙은 모델) 교각·교대·경간 하나씩 본다.
// 금액은 바꾸지 않는다: 공사비·기성의 근거는 늘 내역서·산출서이고, 판정은 누가 무엇을 고쳐야 하는지의 기록이다. 순수 함수.
import { placeOf } from './autolink.js';
import { compareWithModel, isStructureConcrete, objectCodes, type ModelQtyObject, type QtyCompareRow } from './qtyCompare.js';
import type { SplitResult } from './qtySplit';
import type { LinkSet } from './setup';
import { spanIdOf } from './spans.js';

/** scope = 틀린 것이 아니라 세는 범위가 다름(산출서는 공동구만, 모델은 슬래브까지). */
export type QtyVerdict = 'sheet' | 'model' | 'scope' | 'hold';
export const VERDICTS: readonly QtyVerdict[] = ['sheet', 'model', 'scope', 'hold'];
export const VERDICT_LABEL: Record<QtyVerdict, string> = { sheet: '산출서가 맞음', model: '모델이 맞음', scope: '세는 범위가 다름', hold: '확인 중' };
/** 판정하면 할 일(목록·엑셀에 함께 적는다). */
export const VERDICT_TODO: Record<QtyVerdict, string> = { sheet: '모델 고치기', model: '산출서·내역 확인(설계변경 검토)', scope: '고칠 것 없음', hold: '' };

/** 사람의 판정(SetupData.qtyChecks, 열쇠 = CheckRow.key). 그때 본 두 수량을 함께 남긴다 — 값이 바뀌면 다시 확인. */
export interface QtyCheck { verdict: QtyVerdict; note: string; by: string; at: string; design: number; model: number | null }

export type CheckState = 'same' | 'open' | 'checked' | 'hold' | 'stale' | 'nomodel';
export const STATE_LABEL: Record<CheckState, string> = { same: '맞음', open: '확인 필요', checked: '확인함', hold: '확인 중', stale: '값이 바뀜 — 다시 확인', nomodel: '모델 수량 없음' };

export interface CheckRow {
  key: string;
  /** 'P4' · 'A1' · 'S12'. */
  place: string;
  part: string;
  item: string;
  unit: string;
  design: number;
  /** null = 모델에서 셀 수 없음(부재가 없거나 체적이 없음). */
  model: number | null;
  /** 모델 − 산출서 ÷ 산출서. 산출서가 0 이면 null. */
  diff: number | null;
  /** 이 줄의 부재가 걸린 작업(3D 에서 보기). */
  codes: string[];
  objects: number;
  note: string;
  /** 산출서 쪽. */
  page?: number;
  /** 무엇을 더한 수량인가(큰 것부터) — 차이의 까닭을 찾을 때 본다. */
  sheetParts: QtyPart[];
  modelParts: QtyPart[];
}
export interface QtyPart { name: string; qty: number; count?: number }
const add = (m: Map<string, QtyPart>, name: string, qty: number, count?: number) => { const p = m.get(name) ?? m.set(name, { name, qty: 0, ...(count ? { count: 0 } : {}) }).get(name)!; p.qty += qty; if (count) p.count! += count; };
const parts = (m: Map<string, QtyPart>) => [...m.values()].sort((a, b) => b.qty - a.qty).slice(0, 8).map((p) => ({ ...p, qty: round(p.qty) }));
const partName = (l: { name: string; spec: string }) => `${l.name} ${l.spec}`.trim();

const PILE = /말뚝|파일|pile/i, BOUGHT = /강관|PHC|기성/i;
/** 모델 부재 이름 — 객체명칭 끝의 번호는 뗀다. */
const objName = (o: ModelQtyObject) => (o.name || o.label || o.type || '이름 없음').replace(/_\d+$/, '');
const words = (o: ModelQtyObject) => `${o.label ?? ''} ${o.name ?? ''} ${o.type ?? ''}`;
const round = (v: number) => Math.round(v * 1000) / 1000;
const lengthIn = (s: string) => { const m = /(\d+(?:\.\d+)?)\s*m\b/i.exec(s.replace(/_/g, ' ')) ?? /L\s?(\d+(?:\.\d+)?)/.exec(s); return m ? Number(m[1]) : null; };
type Part = 'found' | 'body' | 'abut' | 'girder';
const PART_LABEL: Record<Part, string> = { found: '기초', body: '교각·코핑', abut: '교대', girder: '거더' };

/** 개소마다: 구조 콘크리트(기초 · 교각+코핑 · 교대), 기성말뚝 본수, 경간마다 거더 본수. 작업이 개소로 나뉘지 않은 부위는 부위 합계(qtyCompare)로만 본다. */
export function checkRows(r: SplitResult, activities: readonly { code: string; name: string; path: readonly string[]; length?: number }[], objects: ModelQtyObject[], links: LinkSet['links']): CheckRow[] {
  const at = new Map(activities.map((a) => [a.code, a]));
  const placeOfCode = (code: string) => spanIdOf(code) ?? at.get(code)?.path.map((p) => placeOf(p)).find(Boolean) ?? null;
  const linked = objectCodes(objects, links, new Set(at.keys()));
  type Draft = Omit<CheckRow, 'sheetParts' | 'modelParts' | 'codes' | 'diff'> & { missing: number; codeSet: Set<string>; sheet: Map<string, QtyPart>; bim: Map<string, QtyPart> };
  const rows = new Map<string, Draft>();
  const row = (place: string, part: Part, item: string, unit: string) => {
    const key = `${place}|${part}|${item}`;
    return rows.get(key) ?? rows.set(key, { key, place, part: PART_LABEL[part], item, unit, design: 0, model: 0, objects: 0, note: '', missing: 0, codeSet: new Set(), sheet: new Map(), bim: new Map() }).get(key)!;
  };
  // 산출서 쪽: 작업에 배분된 수량
  const partOfGroup = (g: string): Part | null => (g === 'pierFoundation' ? 'found' : g === 'pierBody' ? 'body' : g === 'abut' ? 'abut' : g === 'girder' ? 'girder' : null);
  for (const l of r.lines) {
    const concrete = isStructureConcrete(l), pile = l.unit === '본' && /두부보강/.test(l.name), girder = l.unit === '본' && /거더/.test(l.name);
    if (!concrete && !pile && !girder) continue;
    for (const a of l.alloc) {
      const place = placeOfCode(a.code), part = partOfGroup(a.group);
      if (!place || !part || (part === 'girder') !== girder) continue;
      const x = girder ? row(place, part, '거더 본수', '본') : pile ? row(place, part === 'abut' ? 'abut' : 'found', '기성말뚝 본수', '본') : row(place, part, '구조 콘크리트', 'm3');
      x.design += a.qty; add(x.sheet, partName(l), a.qty); x.codeSet.add(a.code); x.page ??= l.row?.page;
      if (girder && at.get(a.code)?.length) x.note = `산출서 길이 ${at.get(a.code)!.length}m`;
    }
  }
  // 모델 쪽: 같은 작업에 걸린 부재
  const lengths = new Map<string, Set<number>>();
  for (const [o, code] of linked) {
    const place = placeOfCode(code), t = words(o);
    if (!place) continue;
    if (/^S\d/.test(place)) {
      if (!/WPC|PSC|거더/i.test(t) || /가로보/.test(t) || (o.ifcClass && !/Beam/i.test(o.ifcClass)) || /공동구|슬래브/.test(t)) continue;
      const x = row(place, 'girder', '거더 본수', '본');
      x.model! += 1; x.objects++; x.codeSet.add(code); add(x.bim, objName(o), 1, 1);
      const len = lengthIn(o.name ?? '') ?? lengthIn(o.type ?? '');
      if (len) (lengths.get(x.key) ?? lengths.set(x.key, new Set()).get(x.key)!).add(len);
      continue;
    }
    const part: Part = place[0] === 'A' ? 'abut' : /기초|말뚝/.test(at.get(code)?.name ?? '') ? 'found' : 'body';
    if (PILE.test(t) && BOUGHT.test(t)) { const x = row(place, part === 'abut' ? 'abut' : 'found', '기성말뚝 본수', '본'); x.model! += 1; x.objects++; x.codeSet.add(code); add(x.bim, objName(o), 1, 1); continue; }
    if (/버림|도상|받침|교좌/.test(t)) continue;
    const x = row(place, part, '구조 콘크리트', 'm3');
    x.objects++; x.codeSet.add(code); add(x.bim, objName(o), o.volume ?? 0, 1);
    if (o.volume == null) x.missing++; else x.model! += o.volume;
  }
  return [...rows.values()].map(({ missing, codeSet, sheet, bim, ...x }): CheckRow => {
    const model = x.objects === 0 ? (x.item === '구조 콘크리트' ? null : 0) : missing ? null : round(x.model!), design = round(x.design);
    const book = /길이 ([\d.]+)m/.exec(x.note), len = [...(lengths.get(x.key) ?? [])], off = book && len.some((v) => Math.abs(v - Number(book[1])) > 1);
    return { ...x, design, model, diff: model === null || !design ? null : (model - design) / design, codes: [...codeSet], sheetParts: parts(sheet), modelParts: parts(bim),
      note: [x.note, off ? `모델 길이 ${len.join('·')}m — 다름` : '', !x.objects ? '이 작업에 연결된 부재 없음' : missing ? `체적을 모르는 부재 ${missing}/${x.objects}` : ''].filter(Boolean).join(' · ') };
  }).sort((a, b) => order(a) - order(b) || a.part.localeCompare(b.part, 'ko') || a.item.localeCompare(b.item, 'ko'));
}
const order = (r: CheckRow) => ('APS'.indexOf(r.place[0]) + 1) * 1000 + Number(r.place.slice(1));

/** 눈여겨볼 차이인가: 오차가 허용보다 크거나, 한쪽에만 있거나, 길이가 다름. */
export const isOff = (r: CheckRow, tolerance: number) => r.model !== null && ((r.diff !== null && Math.abs(r.diff) > tolerance) || (!r.design && r.model > 0) || / — 다름/.test(r.note));
const moved = (a: number | null, b: number | null) => (a === null || b === null ? a !== b : Math.abs(a - b) > Math.max(0.01, Math.abs(b) * 0.005));

export function stateOf(r: CheckRow, c: QtyCheck | undefined, tolerance: number): CheckState {
  if (!isOff(r, tolerance)) return r.model === null ? (c && c.verdict !== 'hold' && !moved(r.design, c.design) ? 'checked' : 'nomodel') : 'same';
  if (!c) return 'open';
  if (moved(r.design, c.design) || moved(r.model, c.model)) return 'stale';
  return c.verdict === 'hold' ? 'hold' : 'checked';
}

export interface CheckSummary { total: number; off: number; todo: number; checked: number; nomodel: number }
/** todo = 아직 판정하지 않은 차이(확인 중·값이 바뀐 것 포함). */
export function checkSummary(rows: readonly CheckRow[], checks: Readonly<Record<string, QtyCheck>> | undefined, tolerance: number): CheckSummary {
  const n: CheckSummary = { total: rows.length, off: 0, todo: 0, checked: 0, nomodel: 0 };
  for (const r of rows) {
    const s = stateOf(r, checks?.[r.key], tolerance);
    if (isOff(r, tolerance)) n.off++;
    if (s === 'open' || s === 'hold' || s === 'stale') n.todo++;
    if (s === 'checked') n.checked++;
    if (s === 'nomodel') n.nomodel++;
  }
  return n;
}

/** 개소 줄 + 부위 합계 줄. */
export const allChecks = (r: SplitResult, activities: Parameters<typeof checkRows>[1], codes: ReadonlySet<string>, objects: ModelQtyObject[], links: LinkSet['links']): CheckRow[] =>
  [...checkRows(r, activities, objects, links), ...partCheckRows(compareWithModel(r, objects, links, codes), r)];

/** 개소로 나뉘지 않는 부위(상판·공동구·특수 경간)는 부위 합계 줄을 그대로 견준다. */
export function partCheckRows(rows: readonly QtyCompareRow[], r: SplitResult): CheckRow[] {
  return rows.filter((x) => /^concrete\|(deck|special)$/.test(x.key)).map((x): CheckRow => {
    const group = x.key.split('|')[1], design = x.sheetQty ?? 0;
    return { key: `전체|${group}|구조 콘크리트`, place: '전체', part: x.group, item: x.item, unit: x.unit, design, model: x.modelQty, diff: x.modelQty === null || !design ? null : (x.modelQty - design) / design,
      codes: [...new Set(r.lines.flatMap((l) => l.alloc.filter((a) => a.group === group).map((a) => a.code)))], objects: x.modelTypes?.reduce((n, t) => n + t.count, 0) ?? 0, note: x.note ?? '',
      sheetParts: (x.designLines ?? []).map((l) => ({ name: partName(l), qty: l.qty })), modelParts: (x.modelTypes ?? []).map((t) => ({ ...t, name: t.name.replace(/#/g, '○') })) };
  });
}
