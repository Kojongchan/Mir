/** 기성 서류 설정(현장마다 한 번 정해 회차마다 다시 쓴다) — 기본값·읽은 값 다듬기·글 변환(순수). */
import type { BillingForm, CostItem, CostSection, Partner, Phase, RoundKind } from './round';

/** 흔히 쓰는 비용 항목. 금액은 현장이 넣는다. hand = 실제 쓴 만큼 정산. */
export const COMMON_ITEMS: readonly Omit<CostItem, 'id' | 'total'>[] = [
  ...([['간접노무비', 'rate'], ['산재보험료', 'rate'], ['고용보험료', 'rate'], ['산업안전보건관리비', 'hand'], ['퇴직공제부금비', 'hand'], ['국민건강보험료', 'hand'], ['국민연금보험료', 'hand'],
    ['노인장기요양보험료', 'hand'], ['건설기계대여대금 지급보증서 발급금액', 'hand'], ['하도급대금 지급보증서 발급수수료', 'hand'], ['공사이행보증수수료', 'hand'], ['환경보전비', 'hand'], ['기타경비', 'rate']] as const)
    .map(([name, how]) => ({ name, how, section: 'cost' as const })),
  { name: '일반관리비', how: 'rate', section: 'over' }, { name: '이윤', how: 'rate', section: 'over' },
  { name: '공사손해보험료', how: 'hand', section: 'over' }, { name: '물가변동', how: 'rate', section: 'over' },
];

export const DOCS = [
  { key: 'cover', name: '표지·목차' }, { key: 'request', name: '기성부분 검사원' }, { key: 'report', name: '검사조서(약식은 확인서)' }, { key: 'summary', name: '기성부분 집계표' },
  { key: 'detail', name: '기성부분 명세서' }, { key: 'status', name: '기성 현황도(BIM)' }, { key: 'progress', name: '공정 현황' }, { key: 'settle', name: '정산 경비 현황' },
  { key: 'logs', name: '공사일보 목록' }, { key: 'claim', name: '기성금 청구서' },
] as const;
export type DocKey = (typeof DOCS)[number]['key'];
/** 약식은 꼭 필요한 것만, 정식은 한 벌. 현장마다 바꿔 저장한다. */
export const DEFAULT_DOCS: Record<Exclude<RoundKind, 'opening'>, DocKey[]> = {
  simple: ['request', 'report', 'summary', 'detail', 'claim'],
  formal: ['cover', 'request', 'report', 'summary', 'detail', 'status', 'progress', 'settle', 'logs', 'claim'],
};
export const docsFor = (form: BillingForm, kind: RoundKind): DocKey[] => {
  if (kind === 'opening') return [];
  const saved = form.docs[kind];
  return saved ? DOCS.map((d) => d.key).filter((k) => saved.includes(k)) : DEFAULT_DOCS[kind];
};

export const emptyForm = (): BillingForm => ({ workName: '', client: '', phases: [{ no: 1, amount: 0, contractDate: '', startDate: '', endDate: '' }], partners: [], items: [], vat: 10, unit: 10000, absorb: '',
  confirmTitle: '감독조서', inspector: '', witness: '', agent: '', docs: {} });

const text = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const date = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '');
const SECTIONS: readonly CostSection[] = ['direct', 'cost', 'over', 'supplied'];
const list = (v: unknown) => (Array.isArray(v) ? v : []) as Record<string, unknown>[];

/** DB 에서 읽은 값 → 빠진 칸을 채운 설정. */
export function normalizeForm(raw: unknown): BillingForm {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>, d = emptyForm();
  const phases = list(r.phases).map((p): Phase => ({ no: Math.max(1, Math.round(num(p.no)) || 1), amount: num(p.amount), contractDate: date(p.contractDate), startDate: date(p.startDate), endDate: date(p.endDate) }));
  const seen = new Set<string>();
  const items = list(r.items).flatMap((x): CostItem[] => {
    const id = text(x.id, 40), name = text(x.name, 80).trim(), section = SECTIONS.find((s) => s === x.section) ?? 'cost';
    if (!id || !name || seen.has(id)) return [];
    seen.add(id);
    return [{ id, name, section, how: section === 'direct' || section === 'supplied' || x.how === 'hand' ? 'hand' : 'rate', total: num(x.total) }];
  });
  const docs = (r.docs && typeof r.docs === 'object' ? r.docs : {}) as Record<string, unknown>;
  const picked = (v: unknown) => (Array.isArray(v) ? v.filter((k): k is string => DOCS.some((x) => x.key === k)) : undefined);
  return {
    workName: text(r.workName), client: text(r.client), phases: phases.length ? phases.sort((a, b) => a.no - b.no) : d.phases,
    partners: list(r.partners).map((p): Partner => ({ company: text(p.company, 80), ceo: text(p.ceo, 40), share: num(p.share), advance: num(p.advance) })),
    items, vat: r.vat === undefined ? d.vat : num(r.vat), unit: r.unit === undefined ? d.unit : Math.max(0, num(r.unit)), absorb: text(r.absorb, 40),
    confirmTitle: text(r.confirmTitle, 40) || d.confirmTitle, inspector: text(r.inspector, 40), witness: text(r.witness, 40), agent: text(r.agent, 40),
    docs: { ...(picked(docs.simple) ? { simple: picked(docs.simple) } : {}), ...(picked(docs.formal) ? { formal: picked(docs.formal) } : {}) },
  };
}

/** 엑셀에서 복사한 「항목 · 금액」 줄 읽기: 마지막 숫자 칸이 금액, 그 앞 첫 글자 칸이 이름. */
export function parsePaste(raw: string): { name: string; total: number }[] {
  return raw.split(/\r?\n/).flatMap((line) => {
    const cells = line.split('\t').map((c) => c.trim()).filter(Boolean);
    const money = (c: string) => { const s = c.replace(/[,\s₩원]/g, ''); return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null; };
    const at = cells.map(money).reduce((n, v, i) => (v !== null ? i : n), -1);
    const name = cells.find((c, i) => i !== at && money(c) === null);
    return at >= 0 && name ? [{ name: name.replace(/^\(?\d+\)?[.)]?\s*/, '').replace(/\s+/g, ' ').trim(), total: Math.round(money(cells[at])!) }] : [];
  });
}

const DIGIT = ['', '일', '이', '삼', '사', '오', '육', '칠', '팔', '구'], SMALL = ['', '십', '백', '천'], BIG = ['', '만', '억', '조', '경'];
/** 금액을 한글로(서류 표기: 일천·일백·일십처럼 「일」을 붙인다). */
export function koreanWon(value: number): string {
  let v = Math.abs(Math.round(value));
  if (!v) return '영원정';
  const parts: string[] = [];
  for (let b = 0; v > 0; b++, v = Math.floor(v / 10000)) {
    let chunk = v % 10000, s = '';
    for (let i = 0; chunk > 0; i++, chunk = Math.floor(chunk / 10)) { const d = chunk % 10; if (d) s = DIGIT[d] + SMALL[i] + s; }
    if (s) parts.unshift(s + BIG[b]);
  }
  return `${value < 0 ? '마이너스 ' : ''}${parts.join('')}원정`;
}

/** 회차 이름: 차수가 여럿이면 「제4차 제1회」, 하나면 「제3회」. */
export const roundName = (form: Pick<BillingForm, 'phases'>, r: { phase: number; no: number; kind: RoundKind }) =>
  `${form.phases.length > 1 ? `제${r.phase}차 ` : ''}${r.kind === 'opening' ? `제${r.no}회까지(이월)` : `제${r.no}회`}`;
