import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function compile(file, modules = {}) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function('exports', 'require', code)(exports, name => modules[name] ?? {});
  return exports;
}
const P6 = { parseXerDate: s => { if (!s) return null; const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?/.exec(s); return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0)).getTime() : null; } };
const E = compile('src/lib/sim45d/earned.ts', { '../p6/schedule': P6 });
const T = compile('src/lib/sim45d/today.ts', { './viewerLinks': {} });
const B = compile('src/lib/billing/round.ts', { '../p6/schedule': P6, '../sim45d/earned': E, '../sim45d/today': T });
const F = compile('src/lib/billing/form.ts');

// 가상의 현장: 기둥 2개(P1·P2)와 거더. 콘크리트는 두 기둥이 반씩, 거더는 1식.
const act = (code, name, actuals = {}) => ({ code, name, wbsId: '2', taskType: 'TT_Task', status: '', durationDays: 10, remainingDays: 0,
  start: '2026-11-01 08:00', finish: '2026-11-30 17:00', plannedStart: '2026-11-01 08:00', plannedFinish: '2026-11-30 17:00', actualStart: null, actualFinish: null, ...actuals });
const wbs = [{ id: '1', parentId: null, name: '가람교', code: 'B', path: 'B' }, { id: '2', parentId: '1', name: '하부공', code: 'L', path: 'B.L' }];
const line = (id, name, unit, qty, price, alloc, o = {}) => ({ id, name, spec: '', unit, qty, amount: Math.trunc(qty * price), unitPrice: price, targetQty: qty, targetAmount: qty * price, basis: '', groups: [], status: 'allocated', row: { path: ['1 가람교', '1-1 하부공'] },
  alloc: alloc.map(([code, q]) => ({ code, qty: q, amount: q * price, group: 'pierBody' })), ...o });
const target = acts => ({ id: 's', name: '가람교', source: '채택안', section: '1. 가람교', schedule: { projectName: '', dataDate: null, wbs, activities: acts },
  lines: [line('10', '콘크리트', 'm3', 100, 1001, [['A', 50], ['B', 50]]), line('20', '거더 거치', '식', 1, 10_000_000, [['G', 1]])] });
const done = (s, f) => ({ actualStart: `${s} 08:00`, actualFinish: `${f} 17:00` });
const partly = (s, marks) => ({ actualStart: `${s} 08:00`, marks: marks.map(([date, pct]) => ({ date, pct })) });
const NOV = [act('A', 'P1 기둥', done('2026-11-02', '2026-11-20')), act('B', 'P2 기둥', partly('2026-11-10', [['2026-11-28', 33]])), act('G', '거더 거치')];
const DEC = [NOV[0], act('B', 'P2 기둥', partly('2026-11-10', [['2026-11-28', 33], ['2026-12-20', 80]])), act('G', '거더 거치', partly('2026-12-05', [['2026-12-24', 25]]))];
const form = (o = {}) => ({ ...F.emptyForm(), unit: 0, ...o });
const build = (o = {}) => B.buildRound({ targets: [target(NOV)], form: form(), phase: 1, no: 1, kind: 'simple', basis: '2026-11-30', prev: null, edits: {}, ...o });
const item = (id, total, how = 'rate', section = 'cost') => ({ id, name: id, section, how, total });

test('기록된 진도율 → 수량 → 금액: 금액은 늘 수량 × 단가(원 미만 버림)', () => {
  const r = build();
  assert.deepEqual(r.acts.map(a => [a.code, a.rec, a.pct]), [['A', 100, 100], ['B', 33, 33], ['G', null, 0]]);
  const c = r.lines[0];
  assert.equal(c.cq, 66.5);                       // 50 + 50 × 33 %
  assert.equal(c.ca, Math.trunc(66.5 * 1001));    // 66,566.5 → 66,566
  assert.equal(r.lines[1].ca, 0);
  assert.equal(r.direct.cum, 66566);
  assert.equal(r.direct.total, 100 * 1001 + 10_000_000);
});

test('낱개로 세는 단위는 다 된 개수만, 다 끝나면 전부', () => {
  const t = (acts, unit) => { const x = target(acts); x.lines = [line('40', '말뚝재하시험', unit, 3, 1000, [['A', 1.5], ['B', 1.5]])]; return x; };
  assert.equal(build({ targets: [t(NOV, '회')] }).lines[0].cq, 1);      // 1.5 + 0.495 → 1회
  assert.equal(build({ targets: [t(NOV, 'EA')] }).lines[0].cq, 1);
  assert.equal(build({ targets: [t(NOV, 'm')] }).lines[0].cq, 2);        // 1.995 → 2.00 m (소수 둘째 자리)
  const all = ['A', 'B', 'G'].map(c => act(c, c, done('2026-11-02', '2026-11-20')));
  assert.equal(build({ targets: [t(all, '회')] }).lines[0].cq, 3);
});

test('금회 = 누계 − 마감한 전회, 마감 뒤 일보를 고쳐도 전회는 그대로', () => {
  const one = build();
  const two = build({ targets: [target(DEC)], no: 2, basis: '2026-12-31', prev: one });
  assert.deepEqual(two.acts.map(a => [a.code, a.prev, a.pct]), [['A', 100, 100], ['B', 33, 80], ['G', 0, 25]]);
  assert.equal(two.lines[0].pq, 66.5); assert.equal(two.lines[0].cq, 90);
  assert.equal(two.lines[1].cq, 0.25);           // 1식은 4자리까지 쪼갠다
  assert.equal(B.nowOf(two.direct), 90 * 1001 - 66566 + 2_500_000);
  assert.equal(two.direct.prev, one.direct.cum);
  // 11월 일보를 뒤늦게 10 %로 낮춰도: 전회 33 %를 그대로 두고 알린다(마이너스 기성이 저절로 생기지 않는다).
  const lower = [NOV[0], act('B', 'P2 기둥', partly('2026-11-10', [['2026-11-28', 10]])), NOV[2]];
  const held = build({ targets: [target(lower)], no: 2, basis: '2026-12-31', prev: one });
  assert.deepEqual([held.acts[1].rec, held.acts[1].pct, held.acts[1].held], [10, 33, true]);
  assert.equal(B.nowOf(held.grand), 0);
  // 사람이 일부러 낮추면 감액이 되고, 마감 전 확인에 나온다.
  const cut = build({ targets: [target(lower)], no: 2, basis: '2026-12-31', prev: one, edits: { acts: { 's|B': { pct: 10, why: '검측 수정' } } } });
  assert.ok(B.nowOf(cut.grand) < 0);
  assert.ok(B.roundChecks(cut, { contract: 0, today: '2026-12-31', logs: 1, waiting: [], modelFailed: [], form: form(), unmatched: { count: 0, amount: 0 } }).some(c => /감액/.test(c.text)));
});

test('다 끝나면 계약 금액과 정확히 같다(간접비·부가세까지)', () => {
  const all = ['A', 'B', 'G'].map(c => act(c, c, done('2026-11-02', '2026-12-20')));
  const items = [item('간접노무비', 1_234_567), item('이윤', 777_777, 'rate', 'over'), item('안전', 100_000, 'hand')];
  const one = build({ form: form({ items, unit: 10000 }), edits: { items: { 안전: 30_000 } } });
  const last = build({ targets: [target(all)], form: form({ items, unit: 10000 }), no: 2, basis: '2026-12-31', prev: one, edits: { items: { 안전: 100_000 } } });
  assert.equal(last.direct.cum, last.direct.total);
  assert.equal(last.supply.cum, last.supply.total);
  assert.equal(last.vat.cum, last.vat.total);
  assert.equal(last.grand.cum, last.grand.total);
  assert.equal(last.grand.total, last.supply.total + Math.trunc(last.supply.total * 0.1));
});

test('간접비: 공정률을 따르는 것과 실정산, 끝수는 이윤에서 맞춘다', () => {
  const items = [item('간접노무비', 1_000_000), item('안전', 500_000, 'hand'), item('이윤', 2_000_000, 'rate', 'over')];
  const free = build({ form: form({ items }) }), r = build({ form: form({ items, unit: 10000 }) });
  const ratio = free.direct.cum / free.direct.total, of = (x, id) => x.items.find(i => i.id === id);
  assert.equal(of(free, '간접노무비').cum, Math.trunc(1_000_000 * ratio));
  assert.equal(of(free, '안전').cum, 0);
  assert.equal(B.nowOf(r.grand) % 10000, 0);
  assert.ok(B.nowOf(r.grand) <= B.nowOf(free.grand) && B.nowOf(free.grand) - B.nowOf(r.grand) < 10000);
  assert.equal(of(r, '이윤').adj, of(r, '이윤').cum - of(free, '이윤').cum);
  assert.equal(of(r, '간접노무비').cum, of(free, '간접노무비').cum);
  assert.equal(B.nowOf(r.supply) + B.nowOf(r.vat), B.nowOf(r.grand));
  // 도급 금액이 0 인 줄(아직 안 정한 물가변동 등)에는 끝수를 넣지 않는다.
  const zero = build({ form: form({ items: [...items, item('물가변동', 0, 'rate', 'over')], unit: 10000 }) });
  assert.deepEqual([of(zero, '물가변동').cum, of(zero, '이윤').adj], [0, of(r, '이윤').adj]);
  // 공정률을 따르는 항목이 없으면 「단수 조정」 줄로 따로 보인다. 다음 회차에는 그 줄이 0 으로 돌아온다.
  const bare = build({ form: form({ unit: 10000 }) });
  assert.equal(bare.items.find(i => i.id === '_adj').cum, bare.items.find(i => i.id === '_adj').adj);
  const next = build({ targets: [target(DEC)], form: form({ unit: 0 }), no: 2, basis: '2026-12-31', prev: bare });
  assert.equal(next.items.find(i => i.id === '_adj').cum, 0);
  assert.equal(next.supply.cum, next.direct.cum);
});

test('차수가 바뀌면 이번 차수 전회는 0 부터, 총누계는 이어진다', () => {
  const phases = [{ no: 1, amount: 1_000_000, contractDate: '', startDate: '', endDate: '' }, { no: 2, amount: 5_000_000, contractDate: '', startDate: '', endDate: '' }];
  const one = build({ form: form({ phases }) });
  const two = build({ targets: [target(DEC)], form: form({ phases }), phase: 2, no: 1, basis: '2026-12-24', prev: one });
  assert.equal(two.grand.prev, one.grand.cum); assert.equal(two.grand.phasePrev, 0);
  assert.equal(B.phaseCumOf(two.grand), B.nowOf(two.grand));
  const three = build({ targets: [target(DEC)], form: form({ phases }), phase: 2, no: 2, basis: '2026-12-31', prev: two });
  assert.equal(three.grand.phasePrev, B.nowOf(two.grand));
  assert.equal(three.grand.prev - three.grand.phasePrev, one.grand.cum);
  const row = B.groupRows(three.lines)[0];
  assert.equal(row.prev - row.phasePrev, one.lines[0].ca);
  assert.equal(F.roundName(form({ phases }), { phase: 2, no: 1, kind: 'simple' }), '제2차 제1회');
  assert.equal(F.roundName(form(), { phase: 1, no: 3, kind: 'opening' }), '제3회까지(이월)');
});

test('정산 수량을 고치면 그 항목만 바뀌고, 다음 회차가 이어받는다', () => {
  const one = build({ edits: { lines: { 's|10': { qty: 70.123, why: '정산' } } } });
  assert.deepEqual([one.lines[0].cq, one.lines[0].ca, one.lines[0].edited, one.lines[0].why], [70.12, Math.trunc(70.12 * 1001), true, '정산']);
  const two = build({ no: 2, basis: '2026-12-31', prev: one });          // 기록으로는 66.5 지만 이미 70.12 를 받았다
  assert.deepEqual([two.lines[0].cq, two.lines[0].held], [70.12, true]);
  assert.equal(B.nowOf(two.direct), 0);
  assert.equal(build({ edits: { lines: { 's|10': { qty: 999 } } } }).lines[0].cq, 100); // 계약 수량을 넘지 않는다
});

test('내역에서 빠진 항목은 받은 금액을 이어 가고, 이어지지 않은 몫은 알린다', () => {
  const one = build();
  const t = target(NOV); t.lines = [t.lines[1], line('30', '난간', 'm', 10, 500, [])];
  const two = build({ targets: [t], no: 2, basis: '2026-12-31', prev: one });
  const gone = two.lines.find(l => l.gone);
  assert.deepEqual([gone.item, gone.amt, gone.pa, gone.ca], ['10', 0, 66566, 66566]);
  const checks = B.roundChecks(two, { contract: 11_000_000, today: '2026-12-31', logs: 0, waiting: [], modelFailed: ['가람교'], form: form(), unmatched: { count: 2, amount: 3e8 } });
  assert.equal(checks[0].level, 'stop');
  for (const re of [/모델 속성의 실적을 읽지 못했/, /이어지지 않은 내역 1개/, /짝을 찾지 못한 내역 2개\(3억원\)/, /금회 기성이 0원/, /공사일보가 없습니다/]) assert.ok(checks.some(c => re.test(c.text)), String(re));
});

test('도급사 분담과 선금 정산: 합계는 금회 기성, 선금은 남은 만큼만', () => {
  const phases = [{ no: 1, amount: 20_000_000, contractDate: '', startDate: '', endDate: '' }];
  const partners = [{ company: '가나건설', ceo: '홍길동', share: 70, advance: 7_000_000 }, { company: '다라건설', ceo: '성춘향', share: 30, advance: 0 }];
  const r = build({ targets: [target(DEC)], basis: '2026-12-31', form: form({ phases, partners }) }), now = B.nowOf(r.grand);
  assert.equal(r.claims.reduce((s, c) => s + c.amount, 0), now);
  const c = r.claims[0];
  assert.equal(c.settled, Math.floor((c.amount * 7_000_000) / 14_000_000 / 1000) * 1000);
  assert.equal(c.claim, c.amount - c.settled); assert.equal(c.supply + c.vat, c.claim);
  assert.equal(r.claims[1].settled, 0);
  const next = B.partnerClaims({ grand: { total: 0, prev: 0, phasePrev: 0, cum: 20_000_000 }, phase: 1 }, form({ phases, partners }), r, {});
  assert.equal(next[0].settled, 7_000_000 - c.settled);
  assert.equal(B.partnerClaims({ grand: { total: 0, prev: 0, phasePrev: 0, cum: 1_000_000 }, phase: 1 }, form({ phases, partners }), null, { advance: { 0: 5 } })[0].settled, 5);
});

test('여러 구조물이 나눠 가진 같은 내역 항목은 명세서에서 한 줄로', () => {
  const r = build(), twin = r.lines.map(l => ({ ...l, setup: 's2', key: `s2|${l.item}` }));
  const m = B.mergeLines([...r.lines, ...twin]);
  assert.equal(m.length, 2);
  assert.deepEqual([m[0].qty, m[0].cq, m[0].amt], [200, 133, 2 * r.lines[0].amt]);
});

test('서류 설정: 빠진 칸을 채우고, 금액을 한글로, 엑셀 붙여넣기', () => {
  assert.equal(F.koreanWon(4_217_400_000), '사십이억일천칠백사십만원정');
  assert.equal(F.koreanWon(12_500_000_000), '일백이십오억원정');
  assert.equal(F.koreanWon(10_010_001), '일천일만일원정');
  assert.equal(F.koreanWon(0), '영원정');
  const f = F.normalizeForm({ phases: [{ no: 2, amount: '300' }, { no: 1 }], items: [{ id: 'a', name: ' 이윤 ', section: 'over', how: 'rate', total: 5 }, { id: 'a', name: '겹침' }, { id: 'b', name: '토공', section: 'direct', how: 'rate' }], docs: { simple: ['request', 'x'] }, vat: 0 });
  assert.deepEqual(f.phases.map(p => [p.no, p.amount]), [[1, 0], [2, 300]]);
  assert.deepEqual(f.items.map(x => [x.id, x.name, x.how]), [['a', '이윤', 'rate'], ['b', '토공', 'hand']]);
  assert.deepEqual([f.vat, f.confirmTitle, F.docsFor(f, 'simple')], [0, '감독조서', ['request']]);
  assert.ok(F.docsFor(f, 'formal').includes('status'));
  assert.deepEqual(F.normalizeForm(null), F.emptyForm());
  assert.deepEqual(F.parsePaste('간접노무비\t1,234,567\n(2)일반관리비\t비고\t₩ 1000 \n제목만\n5) 이윤\t10\t20원'), [{ name: '간접노무비', total: 1234567 }, { name: '일반관리비', total: 1000 }, { name: '이윤', total: 20 }]);
});

const D = compile('src/lib/billing/docs.ts', { './form': F, './round': B });
const X = compile('src/lib/billing/excel.ts', { './form': F, './round': B });
const FORM = () => form({ workName: '가람교 <건설>공사', client: '○○공사 ○○사업단장', unit: 10000, phases: [{ no: 1, amount: 12_000_000, contractDate: '2026-01-05', startDate: '2026-01-10', endDate: '2027-12-31' }],
  partners: [{ company: '가나건설', ceo: '홍길동', share: 100, advance: 0 }], items: [item('간접노무비', 1_000_000), item('안전관리비', 300_000, 'hand'), item('이윤', 500_000, 'rate', 'over')], confirmTitle: '감독조서' });
const docInput = (r, o = {}) => ({ result: r, form: FORM(), edits: {}, keys: F.docsFor(FORM(), r.kind), logs: [{ id: 'l', date: '2026-11-28', weather: '맑음', people: 12, equipment: 3, content: '기둥 타설\n<script>alert(1)</script>' }], contract: 12_655_710, image: null, ...o });

test('서류 한 벌: 약식은 꼭 필요한 것만, 정식은 목차까지 — 글은 안전하게, 금액은 계산과 같다', () => {
  const simple = build({ form: FORM(), edits: { items: { 안전관리비: 50_000 } } }), html = D.roundHtml(docInput(simple, { draft: true }));
  assert.deepEqual([...html.matchAll(/data-doc="(\w+)"/g)].map(m => m[1]), ['request', 'report', 'summary', 'detail', 'claim']);
  assert.ok(html.includes('감독조서') && !html.includes('검사조서'));
  assert.equal((html.match(/class="mark"/g) ?? []).length, 5);
  assert.ok(html.includes('가람교 &lt;건설&gt;공사') && !html.includes('<건설>'));
  assert.ok(html.includes(`일금 ${F.koreanWon(B.nowOf(simple.grand))}`));
  assert.ok(html.includes('&emsp;&emsp;&emsp;년'));                      // 날짜를 비우면 손으로 적는 빈칸
  const formal = build({ form: FORM(), kind: 'formal' }), full = D.roundHtml(docInput(formal, { edits: { inspectDate: '2026-12-03' } }));
  assert.ok(full.includes('목 차') && full.includes('기성부분 검사조서') && full.includes('2026년 12월 03일') && !full.includes('class="mark"'));
  assert.ok(full.includes('&lt;script&gt;') && !full.includes('<script>'));
  // 명세서: 실적 있는 항목만 고르면 거더(0)는 빠진다.
  const cut = D.roundHtml(docInput(simple, { keys: ['detail'], movedOnly: true })), all = D.roundHtml(docInput(simple, { keys: ['detail'] }));
  assert.ok(!cut.includes('거더 거치') && all.includes('거더 거치'));
  // 줄을 줄여도 소계·계는 집계표와 같은 전체 금액.
  for (const h of [cut, all]) assert.ok(h.includes(simple.lines.reduce((s, l) => s + l.amt, 0).toLocaleString('ko-KR')));
});

test('기성률의 분모: 차수가 여럿이면 그 차수 계약금액, 하나면 도급액', () => {
  const r = build({ form: FORM() });
  const one = D.rates(r, FORM(), 20_000_000);
  assert.equal(one.cum, r.grand.cum / 20_000_000);
  const multi = { ...FORM(), phases: [...FORM().phases, { no: 2, amount: 5_000_000, contractDate: '', startDate: '', endDate: '' }] };
  assert.equal(D.rates(r, multi, 20_000_000).cum, B.phaseCumOf(r.grand) / 12_000_000);
  assert.equal(D.rates(r, multi, 20_000_000).all, r.grand.cum / 20_000_000);
});

test('엑셀: 수식이 화면 금액과 같은 값을 낸다', () => {
  const one = build({ form: FORM() }), two = build({ targets: [target(DEC)], form: FORM(), no: 2, basis: '2026-12-31', prev: one }), sheets = X.roundSheets(two, FORM());
  assert.deepEqual(sheets.map(s => s.name), ['집계표', '명세서', '작업별 실적', '청구']);
  const rows = sheets[1].rows, val = c => (c && typeof c === 'object' ? c.v : c);
  const at = (col, n) => rows[n - 1][col.charCodeAt(0) - 65];
  for (let n = 4; n < rows.length; n++) {
    for (const cell of rows[n - 1]) {
      if (!cell || typeof cell !== 'object') continue;
      const js = cell.f.replace(/TRUNC/g, 'Math.trunc').replace(/([A-Z])(\d+)/g, (_, c, k) => `(${val(at(c, Number(k))) ?? 0})`);
      assert.ok(Math.abs(new Function(`return ${js}`)() - cell.v) < 1e-6, `${cell.f} ≠ ${cell.v}`);
    }
  }
  assert.equal(val(rows.at(-1)[13]), two.lines.reduce((s, l) => s + l.ca, 0));
  assert.equal(sheets[0].rows.find(r => r[0] === '도급액 계')[6], two.grand.cum);
});
