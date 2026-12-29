/**
 * 기성 서류 한 벌(HTML, A4) — 화면 미리보기와 인쇄가 같은 글을 쓴다(순수).
 * 구성은 공공 공사에서 실제로 내는 서류(검사원·조서·집계표·명세서·현황도·정산·일보·청구서)를 따르고, 문안과 모양은 직접 만들었다.
 * 우리 현장 발주처 양식을 받으면 이 파일의 양식만 바꾼다(계산은 round.ts 그대로).
 */
import { DOCS, koreanWon, roundName, type DocKey } from './form';
import { groupRows, mergeLines, nowOf, phaseCumOf, rateOf, type Amt, type BillingForm, type RoundEdits, type RoundLog, type RoundResult } from './round';

export interface DocInput {
  result: RoundResult;
  form: BillingForm;
  edits: RoundEdits;
  keys: readonly DocKey[];
  logs: readonly RoundLog[];
  /** 도급액(전체). */
  contract: number;
  image: string | null;
  place?: string;
  /** 명세서에 실적이 있는 항목만. */
  movedOnly?: boolean;
  /** 아직 마감하지 않은 회차 — 모든 쪽에 「작성 중」을 찍는다. */
  draft?: boolean;
}

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const n0 = (v: number) => (v ? Math.round(v).toLocaleString('ko-KR') : '-');
/** 글 속 금액(0 도 0 으로 적는다). */
const sign = (v: number) => `₩${Math.round(v).toLocaleString('ko-KR')}`;
const nq = (v: number) => (v ? v.toLocaleString('ko-KR', { maximumFractionDigits: 4 }) : '-');
const pct = (v: number) => `${(v * 100).toFixed(2)}%`;
const kdate = (s: string | undefined) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s ?? ''); return m ? `${m[1]}년 ${m[2]}월 ${m[3]}일` : '&emsp;&emsp;&emsp;년&emsp;&emsp;월&emsp;&emsp;일'; };

/** 기성률의 분모: 차수가 여럿이면 그 차수 계약금액, 아니면 도급액(없으면 집계한 금액). */
export function rates(r: RoundResult, form: BillingForm, contract: number) {
  const phase = form.phases.find((p) => p.no === r.phase), multi = form.phases.length > 1;
  const whole = contract || r.grand.total, base = multi && phase?.amount ? phase.amount : whole;
  return { multi, phase, base, whole, now: base ? nowOf(r.grand) / base : 0, cum: base ? (multi ? phaseCumOf(r.grand) : r.grand.cum) / base : 0, all: whole ? r.grand.cum / whole : 0 };
}

const title = (d: DocKey, form: BillingForm, r: RoundResult) =>
  d === 'report' ? (r.kind === 'formal' ? '기성부분 검사조서' : form.confirmTitle) : DOCS.find((x) => x.key === d)!.name.replace(/\(.*\)$/, '');

function facts(i: DocInput, withClaims: boolean): string {
  const { result: r, form } = i, q = rates(r, form, i.contract);
  const work = `${esc(form.workName || '(공사명)')}${q.multi ? `(제${r.phase}차)` : ''}`;
  const rows: [string, string][] = [
    ['공사명', work],
    ['계약금액', `일금 ${koreanWon(q.base)} (${sign(q.base)})`],
    ['계약연월일', kdate(q.phase?.contractDate)], ['착공연월일', kdate(q.phase?.startDate)], ['준공예정일', kdate(q.phase?.endDate)],
    ['기성금액', `일금 ${koreanWon(nowOf(r.grand))} (${sign(nowOf(r.grand))})<br><span>누계 ${sign(q.multi ? phaseCumOf(r.grand) : r.grand.cum)}</span>`],
    ['기성률', `금회 ${pct(q.now)} · 누계 ${pct(q.cum)}${q.multi ? ` · 전체 공사 ${pct(q.all)}` : ''}`],
  ];
  if (withClaims) rows.push(['계약상대자', form.partners.filter((p) => p.company).map((p) => `${esc(p.company)} 대표 ${esc(p.ceo)}`).join('<br>') || '&nbsp;']);
  return `<ol class="facts">${rows.map(([k, v]) => `<li><b>${k}</b><span>${v}</span></li>`).join('')}</ol>`;
}
const attach = (names: readonly string[]) => (names.length ? `<div class="attach"><b>붙임</b><ol>${names.map((n) => `<li>${esc(n)} 1부</li>`).join('')}</ol></div>` : '');
const signers = (form: BillingForm) => `<table class="sign"><tbody>${(form.partners.length ? form.partners : [{ company: '', ceo: '' }]).map((p, k) => `<tr><td>${k ? '' : '계약상대자'}</td><td>${esc(p.company)}</td><td>대표자 ${esc(p.ceo)}</td><td>(인)</td></tr>`).join('')}</tbody></table>`;
const receiver = (form: BillingForm) => `<p class="to">${esc(form.client || '(발주처)')} 귀하</p>`;

const amtCells = (a: Amt, multi: boolean) => [a.total, ...(multi ? [a.prev - a.phasePrev, a.phasePrev, nowOf(a), phaseCumOf(a), a.cum] : [a.prev, nowOf(a), a.cum])].map((v) => `<td class="r">${n0(v)}</td>`).join('') + `<td class="r">${a.total ? pct(rateOf(a)) : '-'}</td>`;

function summary(i: DocInput): string {
  const { result: r, form } = i, multi = form.phases.length > 1, rows: string[] = [], cols = multi ? 7 : 5;
  const line = (name: string, a: Amt, note = '', cls = '') => rows.push(`<tr class="${cls}"><td>${esc(name)}</td>${amtCells(a, multi)}<td>${esc(note)}</td></tr>`);
  let section = '';
  for (const g of groupRows(r.lines)) {
    if (g.section !== section) { section = g.section; rows.push(`<tr class="head"><td colspan="${cols + 2}">${esc(section)}${sourceNames(r, section)}</td></tr>`); }
    line(g.group, g);
  }
  const part = (s: string) => r.items.filter((x) => x.section === s && (x.total || x.cum || x.prev));
  const note = (x: RoundResult['items'][number]) => [x.how === 'rate' ? '공정률' : x.section === 'direct' ? '' : '실정산', x.adj ? `단수조정 ${x.adj.toLocaleString('ko-KR')}` : ''].filter(Boolean).join(' · ');
  for (const x of part('direct')) line(x.name, x, note(x));
  line('직접공사비 계', r.direct, '', 'sum');
  for (const x of part('cost')) line(x.name, x, note(x));
  if (part('cost').length) line('순공사비 계', add(r.direct, r.cost), '', 'sum');
  for (const x of part('over')) line(x.name, x, note(x));
  line('공사비 계(공급가액)', r.supply, '', 'sum');
  line(`부가가치세(${form.vat}%)`, r.vat);
  line('도급액 계', r.grand, '', 'total');
  for (const x of part('supplied')) line(x.name, x, '지급자재');
  if (part('supplied').length) line('총공사비', add(r.grand, r.supplied), '', 'total');
  const head = multi
    ? `<tr><th rowspan="2">공종</th><th rowspan="2">도급액</th><th rowspan="2">이전 차수까지</th><th colspan="3">제${r.phase}차 기성</th><th rowspan="2">총누계</th><th rowspan="2">기성률</th><th rowspan="2">비고</th></tr><tr><th>전회</th><th>금회</th><th>누계</th></tr>`
    : '<tr><th>공종</th><th>도급액</th><th>전회까지</th><th>금회</th><th>누계</th><th>기성률</th><th>비고</th></tr>';
  return `<p class="unit">(단위: 원)</p><table class="grid"><thead>${head}</thead><tbody>${rows.join('')}</tbody></table>`;
}
const add = (a: Amt, b: Amt): Amt => ({ total: a.total + b.total, prev: a.prev + b.prev, phasePrev: a.phasePrev + b.phasePrev, cum: a.cum + b.cum });
/** 내역 구간에 든 구조물 이름(그 구간의 몫만 계산했다는 표시). */
const sourceNames = (r: RoundResult, section: string) => { const names = r.sources.filter((s) => s.section === section).map((s) => s.name); return names.length ? ` <span>${esc(names.join(' · '))} 몫</span>` : ''; };

function detail(i: DocInput): string {
  // 소계는 늘 전체 항목으로(집계표와 같은 금액), 줄만 실적 있는 것으로 줄인다.
  const all = mergeLines(i.result.lines), out: string[] = [];
  let section = '', group = '';
  const money = (l: (typeof all)[number]) => {
    const q: [number, number][] = [[l.qty, l.amt], [l.pq, l.pa], [l.cq - l.pq, l.ca - l.pa], [l.cq, l.ca], [l.qty - l.cq, l.amt - l.ca]];
    return q.map(([a, b]) => `<td class="r">${nq(Math.round(a * 1e4) / 1e4)}</td><td class="r">${n0(b)}</td>`).join('');
  };
  for (const g of groupRows(all)) {
    if (g.section !== section) { section = g.section; out.push(`<tr class="head"><td colspan="14">${esc(section)}${sourceNames(i.result, section)}</td></tr>`); }
    group = g.group;
    const own = all.filter((l) => l.section === section && l.group === group && (!i.movedOnly || l.cq || l.pq));
    out.push(`<tr class="sum"><td colspan="4">${esc(group)}</td>${[g.total, g.prev, nowOf(g), g.cum, g.total - g.cum].map((v) => `<td></td><td class="r">${n0(v)}</td>`).join('')}</tr>`);
    for (const l of own) out.push(`<tr><td>${esc(l.name)}</td><td>${esc(l.spec)}</td><td class="c">${esc(l.unit)}</td><td class="r">${n0(l.price)}</td>${money(l)}</tr>`);
  }
  const d = groupRows(all).reduce((s, g) => add(s, g), { total: 0, prev: 0, phasePrev: 0, cum: 0 } as Amt);
  out.push(`<tr class="total"><td colspan="4">계</td>${[d.total, d.prev, nowOf(d), d.cum, d.total - d.cum].map((v) => `<td></td><td class="r">${n0(v)}</td>`).join('')}</tr>`);
  return `<p class="unit">${i.movedOnly ? '실적이 있는 항목만 실었고, 소계와 계는 전체 항목의 금액입니다. ' : ''}(단위: 원)</p><table class="grid small"><thead><tr><th rowspan="2">공종명</th><th rowspan="2">규격</th><th rowspan="2">단위</th><th rowspan="2">단가</th>${['계약', '전회', '금회', '누계', '잔여'].map((h) => `<th colspan="2">${h}</th>`).join('')}</tr><tr>${'<th>수량</th><th>금액</th>'.repeat(5)}</tr></thead><tbody>${out.join('')}</tbody></table>`;
}

function status(i: DocInput): string {
  const rows = groupRows(i.result.lines);
  const bar = (g: Amt) => { const b = g.total ? (g.prev / g.total) * 100 : 0, n = g.total ? (nowOf(g) / g.total) * 100 : 0; return `<div class="bar"><i class="b" style="width:${Math.max(0, b).toFixed(2)}%"></i><i class="n" style="width:${Math.max(0, n).toFixed(2)}%"></i></div>`; };
  return `${i.image ? `<img class="bim" src="${esc(i.image)}" alt="기성 현황 3D">` : '<p class="blank">3D 화면을 아직 지정하지 않았습니다.</p>'}
    <p class="legend"><span><i class="n"></i>이번 회차</span><span><i class="b"></i>지난 회차까지</span><span><i class="z"></i>아직</span>${i.place ? `<em>${esc(i.place)}</em>` : ''}</p>
    <table class="grid"><thead><tr><th>공종</th><th style="width:38%">기성 현황</th><th>전회</th><th>금회</th><th>누계</th></tr></thead><tbody>${rows.map((g) => `<tr><td>${esc(g.section)} ${esc(g.group)}</td><td>${bar(g)}</td><td class="r">${g.total ? pct(g.prev / g.total) : '-'}</td><td class="r">${g.total ? pct(nowOf(g) / g.total) : '-'}</td><td class="r">${pct(rateOf(g))}</td></tr>`).join('')}</tbody></table>`;
}

function progress(i: DocInput): string {
  const { result: r } = i, moved = r.acts.filter((a) => a.pct !== a.prev).sort((a, b) => b.amount * (b.pct - b.prev) - a.amount * (a.pct - a.prev));
  const known = r.acts.reduce((s, a) => s + a.amount, 0), done = r.acts.reduce((s, a) => s + (a.amount * a.pct) / 100, 0);
  return `<table class="grid"><tbody><tr><th>공정표</th><td>${r.sources.map((s) => `${esc(s.name)}: ${esc(s.source)}`).join('<br>')}</td></tr><tr><th>계획(공정에 이어진 공사비 기준)</th><td>${pct(r.planned)}</td></tr><tr><th>실적(공정에 이어진 공사비 기준)</th><td>${known ? pct(done / known) : '-'}</td></tr></tbody></table>
    <h3>이번 회차에 진행한 작업 ${moved.length}개</h3>
    <table class="grid"><thead><tr><th>작업</th><th>배분 공사비</th><th>전회</th><th>금회</th><th>누계</th><th>근거</th></tr></thead><tbody>${moved.map((a) => `<tr><td>${esc(a.where)} ${esc(a.name)}</td><td class="r">${n0(a.amount)}</td><td class="r">${nq(a.prev) === '-' ? '0' : nq(a.prev)}%</td><td class="r">${nq(Math.round((a.pct - a.prev) * 100) / 100)}%</td><td class="r">${nq(a.pct)}%</td><td>${a.edited ? `정산${a.why ? `: ${esc(a.why)}` : ''}` : '실적 기록'}</td></tr>`).join('') || '<tr><td colspan="6" class="c">없음</td></tr>'}</tbody></table>`;
}

function settle(i: DocInput): string {
  const rows = i.result.items.filter((x) => x.how === 'hand' && x.section !== 'direct' && (x.total || x.cum));
  return `<p class="unit">(단위: 원)</p><table class="grid"><thead><tr><th>항목</th><th>도급 금액</th><th>전회까지</th><th>금회</th><th>누계</th><th>잔액</th><th>증빙</th></tr></thead><tbody>${rows.map((x) => `<tr><td>${esc(x.name)}</td><td class="r">${n0(x.total)}</td><td class="r">${n0(x.prev)}</td><td class="r">${n0(nowOf(x))}</td><td class="r">${n0(x.cum)}</td><td class="r">${n0(x.total - x.cum)}</td><td></td></tr>`).join('') || '<tr><td colspan="7" class="c">정산 항목이 없습니다.</td></tr>'}</tbody></table>`;
}

const logs = (i: DocInput) => `<p class="unit">${i.logs.length}건</p><table class="grid"><thead><tr><th style="width:22mm">날짜</th><th style="width:30mm">날씨</th><th style="width:12mm">인원</th><th style="width:12mm">장비</th><th>작업 내용</th></tr></thead><tbody>${i.logs.map((l) => `<tr><td class="c">${esc(l.date)}</td><td class="c">${esc(l.weather)}</td><td class="r">${l.people}</td><td class="r">${l.equipment}</td><td class="pre">${esc(l.content.split('\n').filter((s) => s.trim()).slice(0, 12).join('\n'))}</td></tr>`).join('') || '<tr><td colspan="5" class="c">이 기간의 공사일보가 없습니다.</td></tr>'}</tbody></table>`;

function claim(i: DocInput): string {
  const { result: r, form } = i, q = rates(r, form, i.contract), t = r.claims.reduce((s, c) => ({ amount: s.amount + c.amount, settled: s.settled + c.settled, claim: s.claim + c.claim, supply: s.supply + c.supply, vat: s.vat + c.vat, adv: s.adv + c.advance, before: s.before + c.settledBefore }), { amount: 0, settled: 0, claim: 0, supply: 0, vat: 0, adv: 0, before: 0 });
  const row = (name: string, share: string, c: { amount: number; advance: number; settledBefore: number; settled: number; claim: number; supply: number; vat: number }, cls = '') =>
    `<tr class="${cls}"><td>${esc(name)}</td><td class="r">${share}</td>${[c.amount, c.advance, c.settledBefore, c.settled, c.claim, c.supply, c.vat].map((v) => `<td class="r">${n0(v)}</td>`).join('')}</tr>`;
  return `<table class="grid"><tbody><tr><th>공사명</th><td colspan="3">${esc(form.workName || '(공사명)')}${q.multi ? `(제${r.phase}차)` : ''}</td></tr><tr><th>계약금액</th><td class="r">${n0(q.base)}</td><th>금회 기성금액</th><td class="r">${n0(nowOf(r.grand))}</td></tr></tbody></table>
    <p class="unit">(단위: 원)</p>
    <table class="grid"><thead><tr><th>계약상대자</th><th>지분</th><th>기성금액</th><th>받은 선금</th><th>전회까지 정산</th><th>금회 선금 정산</th><th>청구금액</th><th>공급가액</th><th>부가세</th></tr></thead><tbody>
    ${r.claims.map((c) => row(c.company, `${c.share}%`, c)).join('') || '<tr><td colspan="9" class="c">계약상대자를 넣으면 지분대로 나뉩니다.</td></tr>'}
    ${r.claims.length > 1 ? row('계', '', { amount: t.amount, advance: t.adv, settledBefore: t.before, settled: t.settled, claim: t.claim, supply: t.supply, vat: t.vat }, 'total') : ''}</tbody></table>
    <p class="body">위와 같이 ${esc(roundName(form, r))} 기성금을 청구합니다.</p><p class="date">${kdate(i.edits.requestDate)}</p>${signers(form)}${receiver(form)}`;
}

function request(i: DocInput, names: string[]): string {
  return `<table class="stamp"><tbody><tr><th colspan="2">확인</th></tr><tr><th>일자</th><td></td></tr><tr><th>감독</th><td></td></tr></tbody></table>${facts(i, false)}
    <p class="body">위 공사의 ${esc(roundName(i.form, i.result))} 기성부분 검사원을 제출하오니 검사하여 주시기 바랍니다.</p><p class="date">${kdate(i.edits.requestDate)}</p>${signers(i.form)}${attach(names)}${receiver(i.form)}`;
}
function report(i: DocInput, names: string[]): string {
  const { result: r, form } = i, q = rates(r, form, i.contract), day = kdate(i.edits.inspectDate), sums = `금회 ${pct(q.now)}, 누계 ${pct(q.cum)}`;
  const body = r.kind === 'formal'
    ? `위 공사의 기성부분 검사 명을 받아 ${day} 검사한 결과, 붙임 내역서와 같이 ${sums}의 기성이 있음을 확인하고 이 조서를 작성합니다.`
    : `위 공사를 감독한 결과, 붙임 내역서와 같이 ${sums}의 기성이 있음을 ${day} 확인합니다.`;
  const who: [string, string][] = r.kind === 'formal' ? [['검사자', form.inspector], ['입회자', form.witness]] : [['감독', form.inspector]];
  return `${facts(i, true)}<p class="body">${body}</p><p class="date">${day}</p><table class="sign"><tbody>${who.map(([k, v]) => `<tr><td></td><td>${k}</td><td>${esc(v)}</td><td>(인)</td></tr>`).join('')}</tbody></table>${attach(names)}${receiver(form)}`;
}

const LAND = new Set<DocKey>(['detail']);
/** 고른 서류를 차례대로 이어 붙인 문서 전체. */
export function roundHtml(i: DocInput): string {
  const name = roundName(i.form, i.result), body = i.keys.filter((k) => k !== 'cover');
  const names = body.map((k) => title(k, i.form, i.result)), attached = body.filter((k) => !['request', 'report', 'claim'].includes(k)).map((k) => title(k, i.form, i.result));
  const page = (k: DocKey, html: string) => `<section class="pg${LAND.has(k) ? ' land' : ''}" data-doc="${k}">${i.draft ? '<div class="mark">작성 중</div>' : ''}${html}</section>`;
  const content: Record<DocKey, () => string> = {
    cover: () => '', request: () => request(i, attached), report: () => report(i, attached), summary: () => summary(i), detail: () => detail(i), status: () => status(i),
    progress: () => progress(i), settle: () => settle(i), logs: () => logs(i), claim: () => claim(i),
  };
  const cover = i.keys.includes('cover') ? page('cover', `<div class="cover"><p>${esc(name)}</p><h1>기 성 검 사 원</h1><p class="day">${esc(i.result.basis.slice(0, 4))}년 ${esc(i.result.basis.slice(5, 7))}월</p><h2>${esc(i.form.workName || '(공사명)')}</h2></div>`)
    + page('cover', `<h1>목 차</h1><ol class="toc">${names.map((n) => `<li>${esc(n)}</li>`).join('')}</ol>`) : '';
  const formal = new Set<DocKey>(['request', 'report', 'claim']);
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${esc(name)} 기성 서류</title><style>${CSS}</style></head><body>${cover}${body.map((k, n) => page(k, `<h1${formal.has(k) ? ' class="serif"' : ''}>${k === 'request' || k === 'claim' ? `${esc(name)} ` : ''}${esc(names[n])}</h1>${content[k]()}<p class="foot">기준일 ${esc(i.result.basis)}</p>`)).join('')}</body></html>`;
}

const CSS = `
*{box-sizing:border-box}body{margin:0;background:#e7e9ee;color:#111;font:12px/1.55 "Malgun Gothic","맑은 고딕","Apple SD Gothic Neo","Noto Sans KR",sans-serif}
.pg{position:relative;width:210mm;min-height:297mm;margin:10px auto;padding:16mm 15mm;background:#fff;box-shadow:0 1px 6px rgba(0,0,0,.18)}.pg.land{width:297mm;min-height:210mm;padding:12mm}
/* 미리보기 창 폭에 맞춘 배율(DocsTab 이 넣는다). 인쇄는 늘 1. */
.pg{zoom:var(--z,1)}.pg.land{zoom:var(--zl,1)}
h1{margin:0 0 7mm;text-align:center;font-size:20px;letter-spacing:.12em}h1.serif{font-family:"Batang","바탕","Noto Serif KR",serif;font-size:24px;text-decoration:underline;text-underline-offset:6px;margin:6mm 0 12mm}h3{margin:6mm 0 2mm;font-size:13px}
table{border-collapse:collapse;width:100%}.grid th,.grid td{border:1px solid #555;padding:3px 5px;vertical-align:middle}.grid th{background:#eef1f6;font-weight:600;text-align:center}.grid thead{display:table-header-group}.grid tr{break-inside:avoid}
.grid.small{font-size:9px}.grid.small th,.grid.small td{padding:2px 3px}.r{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.c{text-align:center}.pre{white-space:pre-line}
.head td{background:#f7f8fa;font-weight:700}.head span{font-weight:400;color:#555}.sum td{background:#f2f5fb;font-weight:600}.total td{background:#e3eaf7;font-weight:700}
.unit{margin:0 0 1mm;text-align:right;color:#444;font-size:11px}.blank{padding:20mm;text-align:center;border:1px dashed #999;color:#666}
.facts{margin:0 0 8mm;padding:0;list-style:none;counter-reset:f;font-size:14px}.facts li{counter-increment:f;display:grid;grid-template-columns:34mm 1fr;padding:1.6mm 0}.facts b::before{content:counter(f) ". "}.facts b{font-weight:600}.facts span span{color:#444;font-size:12px}
.body{margin:8mm 0;font-size:14px;line-height:2;text-indent:1em}.date{margin:6mm 0;text-align:center;font-size:14px}.sign{font-size:14px;margin:4mm 0 8mm}.sign td{padding:2.2mm 2mm}.sign td:first-child{width:30mm}.sign td:last-child{width:18mm;color:#555}
.attach{font-size:13px;display:grid;grid-template-columns:16mm 1fr;margin:6mm 0}.attach ol{margin:0;padding-left:5mm}.to{margin:12mm 0 0;text-align:center;font-size:18px;font-weight:700;letter-spacing:.06em}
.stamp{width:42mm;margin:0 0 6mm auto;font-size:11px}.stamp th,.stamp td{border:1px solid #555;height:8mm}.stamp th{width:12mm;font-weight:500}
.cover{height:255mm;display:flex;flex-direction:column;align-items:center;justify-content:space-between;padding:30mm 0 20mm}.cover h1{font-size:40px;margin:0}.cover h2{font-size:22px;margin:0;text-align:center}.cover p{font-size:20px;margin:0}.toc{font-size:18px;line-height:2.6;margin:15mm 0 0 25mm}
.bim{display:block;width:100%;max-height:125mm;object-fit:contain;border:1px solid #999;background:#f4f6f8}.legend{display:flex;gap:5mm;align-items:center;margin:2mm 0 4mm}.legend i{display:inline-block;width:10px;height:10px;margin-right:4px;vertical-align:-1px}.legend em{margin-left:auto;font-style:normal;color:#555}
.n{background:#16a34a}.b{background:#64789b}.z{background:#d6dae1}.bar{display:flex;height:9px;background:#e4e7ec}.bar i{display:block;height:100%}
.foot{position:absolute;right:15mm;bottom:8mm;margin:0;font-size:10px;color:#777}.mark{position:absolute;inset:0;display:grid;place-items:center;font-size:96px;font-weight:800;color:rgba(200,60,60,.09);transform:rotate(-28deg);pointer-events:none}
@page{size:A4 portrait;margin:14mm 13mm}@page land{size:A4 landscape;margin:10mm}
@media print{*{-webkit-print-color-adjust:exact;print-color-adjust:exact}body{background:#fff}.pg,.pg.land{zoom:1;width:auto;min-height:0;margin:0;padding:0 1px;box-shadow:none;break-after:page}.pg:last-child{break-after:auto}.land{page:land}.foot{position:static;text-align:right;margin-top:3mm}.cover{height:250mm}}
`;
