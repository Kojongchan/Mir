/**
 * 기성 회차 계산(순수). 공정 실적(기록된 것만, D47) → 내역 항목 수량 → 금액 → 간접비·부가세 → 금회 기성.
 *
 *  · 작업의 누계 %(공사일보·P6·모델 실적)를 수량분개(내역 항목 × 작업)에 곱해 항목별 누계 수량을 낸다.
 *  · 금액은 늘 수량 × 단가(원 미만 버림)라 명세서를 손으로 검산할 수 있다. 다 끝난 항목은 계약 금액 그대로.
 *  · 금회 = 누계 − 전회. 전회는 마지막으로 마감한 회차의 값이고, 마감 뒤에는 일보를 고쳐도 바뀌지 않는다.
 *  · 간접비는 직접공사비 기성률을 따르는 것(rate)과 실제 쓴 만큼 넣는 것(hand, 실정산)으로 나뉜다.
 *  · 장기계속공사는 차수마다 회차를 새로 센다. 그래서 전회 누계를 「이전 차수까지」와 「이번 차수」로 나눠 둔다.
 */
import { parseXerDate, type P6Schedule } from '../p6/schedule';
import { fractionOf, groupOfActivity, isUnmeasured } from '../sim45d/earned';
import type { SplitLine } from '../sim45d/qtySplit';
import { actWhere } from '../sim45d/today';

/** opening = MIR 을 쓰기 전까지 받은 기성(이월), simple = 약식, formal = 정식. */
export type RoundKind = 'opening' | 'simple' | 'formal';
export const KIND_LABEL: Record<RoundKind, string> = { opening: '이월', simple: '약식', formal: '정식' };

/** direct = 공정과 이어지지 않은 직접공사비, cost = 순공사비 안의 간접비, over = 일반관리비·이윤 등, supplied = 지급자재(도급액 밖). */
export type CostSection = 'direct' | 'cost' | 'over' | 'supplied';
export const SECTION_LABEL: Record<CostSection, string> = { direct: '직접공사비(직접 넣는 공종)', cost: '간접비·경비', over: '일반관리비·이윤 등', supplied: '지급자재' };
export interface CostItem {
  id: string;
  name: string;
  section: CostSection;
  /** rate = 직접공사비 기성률을 따름, hand = 누계 금액을 넣음(실정산). */
  how: 'rate' | 'hand';
  /** 도급 금액(원). */
  total: number;
}
/** 도급사(공동도급이면 여럿). advance = 이번 차수에 받은 선금. */
export interface Partner { company: string; ceo: string; share: number; advance: number }
/** 차수 계약(장기계속공사). 하나면 차수를 쓰지 않는 공사로 본다. */
export interface Phase { no: number; amount: number; contractDate: string; startDate: string; endDate: string }

export interface BillingForm {
  workName: string;
  /** 받는 곳(발주처). */
  client: string;
  phases: Phase[];
  partners: Partner[];
  items: CostItem[];
  /** 부가가치세율(%). */
  vat: number;
  /** 청구 금액 끝수를 버리는 단위(원). 0 = 맞추지 않음. */
  unit: number;
  /** 끝수 차이를 넣을 항목 id(없으면 자동). */
  absorb: string;
  /** 약식 회차의 확인 서류 이름(현장마다 다름). */
  confirmTitle: string;
  inspector: string;
  witness: string;
  agent: string;
  docs: Partial<Record<RoundKind, string[]>>;
}

/** 사람이 고친 것만 담는다 — 나머지는 볼 때마다 다시 계산한다(마감하면 결과를 통째로 남긴다). */
export interface RoundEdits {
  /** 작업(setup|code) → 이번 회차까지의 누계 %. */
  acts?: Record<string, { pct: number; why?: string }>;
  /** 내역 항목 → 누계 수량(정산 수량). */
  lines?: Record<string, { qty: number; why?: string }>;
  /** 비용 항목 id → 누계 금액. */
  items?: Record<string, number>;
  /** 도급사 순서 → 이번 회차 선금 정산액. */
  advance?: Record<string, number>;
  /** 서류 날짜(제출일·검사일). */
  requestDate?: string;
  inspectDate?: string;
  memo?: string;
}

/** 전회·누계 한 벌(원). prev = 이전까지 전부, phasePrev = 그중 이번 차수 몫, cum = 이번 회차까지 전부. */
export interface Amt { total: number; prev: number; phasePrev: number; cum: number }
export const nowOf = (a: Pick<Amt, 'cum' | 'prev'>) => a.cum - a.prev;
export const phaseCumOf = (a: Pick<Amt, 'cum' | 'prev' | 'phasePrev'>) => a.cum - a.prev + a.phasePrev;
export const rateOf = (a: Pick<Amt, 'cum' | 'total'>) => (a.total ? a.cum / a.total : 0);

export interface RoundAct {
  key: string; setup: string; code: string; name: string; where: string; group: string;
  /** 배분 공사비(원). */
  amount: number;
  /** 전회까지 % · 기록된 실적 %(없으면 null) · 이번 회차까지 %. */
  prev: number; rec: number | null; pct: number;
  edited?: boolean; why?: string;
  /** 시작만 적혀 있어 0 으로 센 작업. */
  unmeasured?: boolean;
  /** 기록이 전회보다 낮아 전회 값을 그대로 둔 작업. */
  held?: boolean;
}
export interface RoundLine {
  key: string; setup: string; item: string; section: string; group: string;
  name: string; spec: string; unit: string; price: number;
  qty: number; amt: number;
  /** 전회 수량·금액, 이번 차수 전회 금액, 이번 회차까지 수량·금액. */
  pq: number; pa: number; pp: number; cq: number; ca: number;
  /** 공정 작업에 이어진 몫(0~1). 1 보다 작으면 나머지는 자동으로 올라가지 않는다. */
  linked: number;
  edited?: boolean; why?: string; held?: boolean;
  /** 지금 내역에는 없고 지난 회차에만 있는 항목. */
  gone?: boolean;
}
export interface RoundItem extends Amt { id: string; name: string; section: CostSection; how: 'rate' | 'hand'; /** 끝수 맞춤으로 더한 금액. */ adj?: number }
export interface PartnerClaim { company: string; ceo: string; share: number; amount: number; supply: number; vat: number; advance: number; settled: number; settledBefore: number; claim: number }
export interface RoundSource { setup: string; name: string; source: string; section: string }

export interface RoundResult {
  v: 1;
  phase: number; no: number; kind: RoundKind; basis: string;
  /** 앞 회차 기준일(없으면 null). */
  from: string | null;
  sources: RoundSource[];
  acts: RoundAct[];
  lines: RoundLine[];
  items: RoundItem[];
  direct: Amt; cost: Amt; over: Amt; supply: Amt; vat: Amt; grand: Amt; supplied: Amt;
  /** 공정표 계획 누계(0~1, 이어진 공사비 기준). */
  planned: number;
  claims: PartnerClaim[];
  /** 마감할 때 함께 남기는 것: 그때의 서류 설정·공사일보·도급액(마감 뒤에는 이것으로 서류를 만든다). */
  form?: BillingForm;
  logs?: RoundLog[];
  contract?: number;
}
export interface RoundLog { id: string; date: string; weather: string; people: number; equipment: number; content: string }

export interface RoundTarget { id: string; name: string; source: string; section: string; schedule: P6Schedule; lines: readonly SplitLine[] }
export interface RoundInput {
  targets: readonly RoundTarget[];
  form: BillingForm;
  phase: number; no: number; kind: RoundKind; basis: string;
  prev: RoundResult | null;
  edits: RoundEdits;
}

const DAY_END = (date: string) => parseXerDate(`${date} 23:59`)!;
/** 원 미만 버림(부동소수 오차 보정). */
export const won = (v: number) => Math.trunc(v + (v < 0 ? -1e-6 : 1e-6));
const decimals = (v: number) => { const s = String(v), i = s.indexOf('.'); return i < 0 || s.includes('e') ? 0 : s.length - i - 1; };
const roundTo = (v: number, d: number) => { const k = 10 ** d; return Math.round((v + Number.EPSILON) * k) / k; };
/** 수량 자릿수: 1식처럼 쪼개기 어려운 단위는 4자리, 나머지는 2자리(내역이 더 잘게 적었으면 그대로). */
export const qtyDigits = (unit: string, qty: number) => Math.max(/^(식|LS|L\.S)$/i.test(unit.trim()) ? 4 : 2, Math.min(4, decimals(qty)));
/** 낱개로 세는 단위 — 0.48회·12.3본은 검측할 수 없으므로 다 된 개수만 올린다(나머지는 다 끝났을 때). */
const COUNTED = /^(회|본|개|개소|대|조|포|매|장|기|set|ea)$/i;
export const isCounted = (unit: string) => COUNTED.test(unit.trim());
const sum = (list: readonly Amt[]): Amt => list.reduce((s, a) => ({ total: s.total + a.total, prev: s.prev + a.prev, phasePrev: s.phasePrev + a.phasePrev, cum: s.cum + a.cum }), { total: 0, prev: 0, phasePrev: 0, cum: 0 });

export function buildRound(i: RoundInput): RoundResult {
  const t = DAY_END(i.basis), prev = i.prev;
  const same = prev?.phase === i.phase;
  /** 지난 회차 한 벌 → 이번 회차의 전회(차수가 바뀌면 이번 차수 몫은 0 부터). */
  const before = (a: Amt | undefined) => (a ? { prev: a.cum, phasePrev: same ? phaseCumOf(a) : 0 } : { prev: 0, phasePrev: 0 });
  const prevActs = new Map(prev?.acts.map((a) => [a.key, a]));
  const prevLines = new Map(prev?.lines.map((l) => [l.key, l]));
  const prevItems = new Map(prev?.items.map((x) => [x.id, x]));

  const acts: RoundAct[] = [], lines: RoundLine[] = [];
  let planW = 0, planE = 0;
  for (const target of i.targets) {
    const amounts = new Map<string, number>();
    for (const l of target.lines) for (const a of l.alloc) amounts.set(a.code, (amounts.get(a.code) ?? 0) + a.amount);
    const groupOf = groupOfActivity(target.schedule), pct = new Map<string, number>();
    for (const a of target.schedule.activities) {
      const amount = amounts.get(a.code);
      if (!amount) continue;
      const key = `${target.id}|${a.code}`, was = prevActs.get(key)?.pct ?? 0, edit = i.edits.acts?.[key];
      const started = parseXerDate(a.actualStart), rec = started !== null && started <= t ? roundTo(fractionOf(a, t, 'actual', true) * 100, 2) : null;
      const held = !edit && (rec ?? 0) < was;
      const value = edit ? Math.min(100, Math.max(0, edit.pct)) : Math.max(rec ?? 0, was);
      pct.set(a.code, value);
      acts.push({ key, setup: target.id, code: a.code, name: a.name, where: actWhere(target.schedule, a.wbsId), group: groupOf(a), amount: Math.round(amount), prev: was, rec, pct: value,
        ...(edit ? { edited: true, ...(edit.why ? { why: edit.why } : {}) } : {}), ...(isUnmeasured(a, t) ? { unmeasured: true } : {}), ...(held ? { held: true } : {}) });
      planW += amount; planE += amount * fractionOf(a, t, 'plan', true);
    }
    for (const l of target.lines) {
      if (!(l.targetQty > 0)) continue;
      const key = `${target.id}|${l.id}`, was = prevLines.get(key), edit = i.edits.lines?.[key], d = qtyDigits(l.unit, l.qty);
      const qty = roundTo(l.targetQty, d), whole = Math.abs(qty - l.qty) < 1e-9;
      const amt = whole ? Math.round(l.amount) : won(qty * l.unitPrice);
      const moneyOf = (q: number) => (q >= qty ? amt : won(q * l.unitPrice));
      const placed = l.alloc.reduce((s, a) => s + a.qty, 0), linked = Math.min(1, placed / l.targetQty);
      const done = linked > 1 - 1e-6 && l.alloc.every((a) => (pct.get(a.code) ?? 0) >= 100);
      const part = l.alloc.reduce((s, a) => s + (a.qty * (pct.get(a.code) ?? 0)) / 100, 0);
      const auto = done ? qty : Math.min(qty, isCounted(l.unit) ? Math.floor(part + 1e-6) : roundTo(part, d));
      // 기록이 전회보다 낮으면 전회 수량을 지킨다. 사람이 작업의 누계 %를 일부러 낮췄으면(감액) 그대로 내린다.
      const lowered = l.alloc.some((a) => { const e = i.edits.acts?.[`${target.id}|${a.code}`]; return e !== undefined && e.pct < (prevActs.get(`${target.id}|${a.code}`)?.pct ?? 0); });
      const pq = was?.cq ?? 0, held = !edit && !lowered && auto < pq;
      const cq = edit ? Math.min(qty, Math.max(0, roundTo(edit.qty, d))) : held ? Math.min(pq, qty) : auto;
      lines.push({ key, setup: target.id, item: l.id, section: target.section, group: l.row?.path?.[1] ?? '기타', name: l.name, spec: l.spec, unit: l.unit, price: l.unitPrice, qty, amt,
        pq, pa: was?.ca ?? 0, pp: was && same ? was.ca - was.pa + was.pp : 0, cq, ca: moneyOf(cq), linked: roundTo(linked, 4),
        ...(edit ? { edited: true, ...(edit.why ? { why: edit.why } : {}) } : {}), ...(held ? { held: true } : {}) });
    }
  }
  // 지난 회차에는 있었는데 지금 내역에 없는 항목(설계변경 등): 받은 금액은 그대로 이어 간다.
  const seen = new Set(lines.map((l) => l.key));
  for (const l of prev?.lines ?? []) {
    if (seen.has(l.key) || !l.ca) continue;
    lines.push({ ...l, qty: 0, amt: 0, pq: l.cq, pa: l.ca, pp: same ? l.ca - l.pa + l.pp : 0, linked: 0, edited: undefined, why: undefined, held: undefined, gone: true });
  }

  const lineAmt = (l: RoundLine): Amt => ({ total: l.amt, prev: l.pa, phasePrev: l.pp, cum: l.ca });
  const hand = (x: CostItem) => i.edits.items?.[x.id] ?? prevItems.get(x.id)?.cum ?? 0;
  const items: RoundItem[] = i.form.items.filter((x) => x.section === 'direct').map((x) => ({ id: x.id, name: x.name, section: x.section, how: 'hand', total: x.total, ...before(prevItems.get(x.id)), cum: hand(x) }));
  const direct = sum([...lines.map(lineAmt), ...items]);
  const ratio = direct.total > 0 ? direct.cum / direct.total : 0, full = direct.total > 0 && direct.cum >= direct.total;
  for (const x of i.form.items) {
    if (x.section === 'direct') continue;
    const was = before(prevItems.get(x.id));
    const cum = x.how === 'hand' || x.section === 'supplied' ? hand(x) : full ? x.total : Math.max(won(x.total * ratio), 0);
    items.push({ id: x.id, name: x.name, section: x.section, how: x.section === 'supplied' ? 'hand' : x.how, total: x.total, ...was, cum });
  }
  // 지워진 비용 항목에 받은 돈이 있으면 이어 간다(끝수 조정 줄은 이번에 다시 계산).
  for (const x of prev?.items ?? []) if (x.id !== ADJ && x.cum && !items.some((y) => y.id === x.id)) items.push({ ...x, total: 0, ...before(x), cum: x.cum, adj: undefined });

  const inSupply = () => sum([...lines.map(lineAmt), ...items.filter((x) => x.section !== 'supplied')]);
  const vatRate = i.form.vat / 100, vatTotal = won(inSupply().total * vatRate);
  const prevVat = before(prev?.vat), prevAdj = prevItems.get(ADJ);
  if (prevAdj?.cum) items.push({ id: ADJ, name: '단수 조정', section: 'over', how: 'hand', total: 0, ...before(prevAdj), cum: 0 });
  let raw = inSupply();
  const complete = raw.total > 0 && raw.cum >= raw.total;
  let vatNow = complete ? vatTotal - prevVat.prev : won(nowOf(raw) * vatRate);
  const unit = i.form.unit;
  if (unit > 0 && !complete && nowOf(raw) > 0) {
    const target = Math.floor((nowOf(raw) + vatNow) / unit) * unit;
    const supplyNow = Math.round(target / (1 + vatRate)), adj = supplyNow - nowOf(raw);
    if (adj) {
      // 끝수는 고른 항목 → 이윤 → 도급 금액이 있는 마지막 공정률 항목 순으로(금액이 0 인 줄에 끝수만 남지 않게).
      const rated = items.filter((x) => x.how === 'rate' && x.total > 0);
      let into = rated.find((x) => x.id === i.form.absorb) ?? rated.find((x) => x.name === '이윤') ?? rated.filter((x) => x.section === 'over').at(-1) ?? rated.at(-1) ?? items.find((x) => x.id === ADJ);
      if (!into) { into = { id: ADJ, name: '단수 조정', section: 'over', how: 'hand', total: 0, prev: 0, phasePrev: 0, cum: 0 }; items.push(into); }
      into.cum += adj; into.adj = adj;
    }
    vatNow = target - supplyNow;
    raw = inSupply();
  }
  const part = (s: CostSection) => sum(items.filter((x) => x.section === s));
  const vat: Amt = { total: vatTotal, ...prevVat, cum: prevVat.prev + vatNow };
  const grand = sum([raw, vat]);
  const result: RoundResult = {
    v: 1, phase: i.phase, no: i.no, kind: i.kind, basis: i.basis, from: prev?.basis ?? null,
    sources: i.targets.map((x) => ({ setup: x.id, name: x.name, source: x.source, section: x.section })),
    acts, lines, items, direct, cost: part('cost'), over: part('over'), supply: raw, vat, grand, supplied: part('supplied'),
    planned: planW ? planE / planW : 0, claims: [],
  };
  result.claims = partnerClaims(result, i.form, prev, i.edits);
  return result;
}
const ADJ = '_adj';

/** 도급사별 이번 회차 청구: 지분대로 나누고(끝자리는 대표사가 맡음), 선금은 기성 × 선금 ÷ 차수 계약금액만큼 정산한다(천원 미만 버림). */
export function partnerClaims(r: Pick<RoundResult, 'grand' | 'phase'>, form: BillingForm, prev: Pick<RoundResult, 'phase' | 'claims'> | null, edits: RoundEdits): PartnerClaim[] {
  const now = nowOf(r.grand), phase = form.phases.find((p) => p.no === r.phase), k = 1 + form.vat / 100;
  const shares = form.partners.map((p) => Math.floor((now * p.share) / 100));
  if (shares.length && Math.abs(form.partners.reduce((s, p) => s + p.share, 0) - 100) < 0.01) shares[0] += now - shares.reduce((s, v) => s + v, 0);
  return form.partners.map((p, n) => {
    const amount = shares[n], own = ((phase?.amount ?? 0) * p.share) / 100;
    const settledBefore = prev && prev.phase === r.phase ? prev.claims.filter((c) => c.company === p.company).reduce((s, c) => s + c.settledBefore + c.settled, 0) : 0;
    const left = Math.max(0, p.advance - settledBefore);
    const auto = own > 0 ? Math.floor((amount * p.advance) / own / 1000) * 1000 : 0;
    const settled = Math.min(left, Math.max(0, edits.advance?.[String(n)] ?? auto), Math.max(0, amount));
    const claim = amount - settled, supply = Math.round(claim / k);
    return { company: p.company, ceo: p.ceo, share: p.share, amount, advance: p.advance, settled, settledBefore, claim, supply, vat: claim - supply };
  });
}

/** 내역 묶음(2-1-1 토공및기초공 …) 한 줄. 같은 내역 구간을 쓰는 구조물이 여럿이면 합친다. */
export interface GroupRow extends Amt { section: string; group: string }
export function groupRows(lines: readonly RoundLine[]): GroupRow[] {
  const out = new Map<string, GroupRow>();
  for (const l of lines) {
    const k = `${l.section}|${l.group}`, row = out.get(k) ?? { section: l.section, group: l.group, total: 0, prev: 0, phasePrev: 0, cum: 0 };
    row.total += l.amt; row.prev += l.pa; row.phasePrev += l.pp; row.cum += l.ca;
    out.set(k, row);
  }
  return [...out.values()].sort((a, b) => a.section.localeCompare(b.section, 'ko', { numeric: true }) || a.group.localeCompare(b.group, 'ko', { numeric: true }));
}

/** 명세서 줄: 같은 내역 항목을 여러 구조물(상선·하선)이 나눠 가지면 한 줄로 합친다(단가가 같을 때만). */
export function mergeLines(lines: readonly RoundLine[]): RoundLine[] {
  const out = new Map<string, RoundLine>();
  for (const l of lines) {
    const k = `${l.section}|${l.item}|${l.price}`, cur = out.get(k);
    if (!cur) { out.set(k, { ...l }); continue; }
    const d = Math.max(qtyDigits(l.unit, l.qty), qtyDigits(cur.unit, cur.qty));
    cur.qty = roundTo(cur.qty + l.qty, d); cur.pq = roundTo(cur.pq + l.pq, d); cur.cq = roundTo(cur.cq + l.cq, d);
    cur.amt += l.amt; cur.pa += l.pa; cur.pp += l.pp; cur.ca += l.ca; cur.edited ||= l.edited;
  }
  return [...out.values()];
}

export interface RoundCheck { level: 'stop' | 'warn' | 'info'; text: string; tab: 'acts' | 'lines' | 'sum' | 'docs' }
/** 마감 전에 볼 것. stop 이 있으면 마감할 수 없다. */
export function roundChecks(r: RoundResult, x: { contract: number; today: string; logs: number; waiting: readonly string[]; modelFailed: readonly string[]; form: BillingForm; unmatched: { count: number; amount: number }; qtyTodo?: readonly { name: string; count: number }[] }): RoundCheck[] {
  const out: RoundCheck[] = [], add = (level: RoundCheck['level'], tab: RoundCheck['tab'], text: string) => out.push({ level, tab, text });
  const eok = (v: number) => `${(Math.abs(v) / 1e8).toLocaleString('ko-KR', { maximumFractionDigits: 1 })}억원`;
  if (!r.lines.length && !r.items.some((i) => i.section === 'direct')) add('stop', 'lines', '기성을 계산할 내역이 없습니다. 공정·공사비(4D/5D)에서 수량분개를 저장하거나, 집계에 공종을 직접 넣어 주세요.');
  if (r.basis > x.today) add('stop', 'acts', `기준일(${r.basis})이 아직 오지 않았습니다. 지난 날짜로 바꿔 주세요.`);
  if (x.modelFailed.length) add('stop', 'acts', `${x.modelFailed.join(' · ')}: 모델 속성의 실적을 읽지 못했습니다. 새로 고침한 뒤 마감해 주세요.`);
  if (nowOf(r.grand) < 0) add('warn', 'sum', '금회 기성이 마이너스입니다. 전회보다 줄인 작업이나 항목이 있는지 확인해 주세요.');
  else if (nowOf(r.grand) === 0) add('warn', 'acts', '금회 기성이 0원입니다. 기준일까지 새로 적힌 실적이 없습니다.');
  const un = r.acts.filter((a) => a.unmeasured && !a.edited && a.pct < 100);
  if (un.length) add('warn', 'acts', `시작만 적히고 진도율이 없는 작업 ${un.length}개는 늘어난 실적이 없는 것으로 셌습니다.`);
  const held = r.acts.filter((a) => a.held).length + r.lines.filter((l) => l.held && !r.acts.some((a) => a.held)).length;
  if (held) add('warn', 'acts', `기록이 전회보다 낮은 ${held}건은 전회 값을 그대로 두었습니다.`);
  const down = r.acts.filter((a) => a.edited && a.pct < a.prev).length + r.lines.filter((l) => l.edited && l.cq < l.pq).length;
  if (down) add('warn', 'acts', `전회보다 줄인 것이 ${down}건 있습니다(감액).`);
  const loose = r.lines.filter((l) => l.linked < 0.9999 && !l.edited && !l.gone), looseAmt = loose.reduce((s, l) => s + l.amt * (1 - l.linked), 0);
  if (loose.length) add('warn', 'lines', `공정 작업과 이어지지 않은 내역 ${loose.length}개(${eok(looseAmt)})는 자동으로 올라가지 않습니다. 수량을 직접 넣어 주세요.`);
  if (x.unmatched.count) add('warn', 'lines', `산출서에서 짝을 찾지 못한 내역 ${x.unmatched.count}개(${eok(x.unmatched.amount)})는 이 계산에 들어 있지 않습니다.`);
  if (x.qtyTodo?.length) add('warn', 'lines', `산출서와 모델 수량이 다른데 아직 확인하지 않은 곳이 있습니다: ${x.qtyTodo.map((q) => `${q.name} ${q.count}곳`).join(' · ')}. 공정·공사비(4D/5D)의 「산출서와 비교」에서 확인해 주세요.`);
  if (x.waiting.length) add('info', 'acts', `확정 공정표가 없어 빠진 대상: ${x.waiting.join(' · ')}`);
  const edited = r.acts.filter((a) => a.edited).length + r.lines.filter((l) => l.edited).length;
  if (edited) add('info', 'acts', `손으로 고친 것이 ${edited}건 있습니다.`);
  if (!x.contract) add('warn', 'sum', '도급액이 없어 전체 금액이 맞는지 확인할 수 없습니다.');
  else if (Math.abs(r.grand.total - x.contract) > Math.max(1000, x.contract * 0.0001)) {
    const d = x.contract - r.grand.total;
    add('warn', 'sum', `집계한 도급 금액이 도급액보다 ${eok(d)} ${d > 0 ? '적습니다' : '많습니다'}. ${d > 0 ? '아직 넣지 않은 공종이나 간접비가 있습니다.' : '항목 금액을 확인해 주세요.'}`);
  }
  if (!x.logs) add('info', 'docs', '이 기간에 쓴 공사일보가 없습니다.');
  if (r.kind !== 'opening') {
    const miss = [!x.form.workName && '공사명', !x.form.client && '발주처', !x.form.partners.some((p) => p.company) && '계약상대자'].filter(Boolean);
    if (miss.length) add('warn', 'docs', `서류에 들어갈 것을 아직 넣지 않았습니다: ${miss.join(', ')}`);
  }
  return out.sort((a, b) => 'swi'.indexOf(a.level[0]) - 'swi'.indexOf(b.level[0]));
}
