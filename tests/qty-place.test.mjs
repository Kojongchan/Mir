// 수량분개를 개소별 산출 수량으로(사용자 12-29): 표 읽기 → 합계로 짝 찾기 → 두 노선 합 = 내역. 숫자는 만든 값(실제 현장 자료는 레포에 넣지 않음).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function compile(file, modules = {}) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function('exports', 'require', code)(exports, name => { if (name in modules) return modules[name]; throw new Error(`unexpected import ${name}`); });
  return exports;
}
const L = compile('src/lib/sim45d/autolink.ts'), T = compile('src/lib/sim45d/qtyTable.ts'), W = compile('src/lib/sim45d/wbsScope.ts');
const Q = compile('src/lib/sim45d/qtySplit.ts', { './autolink.js': L, './qtyTable.js': T, './wbsScope.js': W });
const P = compile('src/lib/sim45d/placeTable.ts'), A = compile('src/lib/sim45d/qtyPlace.ts'), B = compile('src/lib/sim45d/boq.ts');
const R = compile('src/lib/sim45d/splitReport.ts', { './autolink.js': L });

/** 교각 수량집계표 한 쪽: rows = [번호·이름, 규격, 단위, 개소 값…] (null = 빈 칸). m3 은 책처럼 'm' + 위에 작은 '3'. */
const page = (n, no, places, rows) => {
  const x = i => 400 + i * 55, cells = [[220, 790, 110, `교각 수량집계표(${no})`], [115, 750, 25, '공 종'], [268, 750, 20, '규격'], [352, 750, 20, '단위'], ...places.map((p, i) => [x(i) - 5, 750, 10, p])];
  rows.forEach(([name, spec, unit, ...v], r) => {
    const y = 725 - r * 18;
    cells.push([81, y, name.length * 8, name]);
    if (spec) cells.push([250, y, spec.length * 5, spec]);
    if (unit === 'm3') cells.push([358, y - 1, 5, 'm'], [363, y + 4, 3, '3']); else if (unit) cells.push([357, y, 10, unit]);
    v.forEach((q, i) => { if (q != null) { const s = typeof q === 'number' && q % 1 ? q.toFixed(3) : String(q); cells.push([x(i) + 22 - s.length * 4, y, s.length * 4, s]); } });
  });
  return { page: n, cells };
};
// 하선: P1~P4, 야간은 P3·P4. 상선: P1~P4 모두 한 항목
const down1 = (n, ps, a, c) => page(n, ps[0] === 'P1' ? 1 : 2, ps, [['A. 말뚝공', '', ''], ['말뚝굴착', '연암', 'm', ...a], ['말뚝콘크리트타설', '', '㎥', ...c], ['(1) 철근가공조립', '(매우복잡)', 'ton', 4.5, 5.5]]);
const down2 = (n, no, ps, b, f) => page(n, no, ps, [['C. 구조물공', '', ''], ['콘크리트 타설', '철근, H=15.0m 미만', 'm3', ...b], ['강재거푸집', '원형, 0~7m,D3000mm', 'm2', ...f], ['강재거푸집', '3회,코핑부,0~7m', 'm2', 30.25, 30.5]]);
const PAGES = [
  down1(11, ['P1', 'P2'], [3.25, 4.5], [100.75, 140.25]), down1(12, ['P3', 'P4'], [6.125, 8.25], [180.5, 220.75]),
  down2(13, 3, ['P1', 'P2'], [60.5, 80], [20, 40]), down2(14, 4, ['P3', 'P4'], [70, 90], [20, 40]),
  down1(21, ['P1', 'P2'], [2.5, 3.5], [90.5, 95.25]), down1(22, ['P3', 'P4'], [4.75, 5.125], [120.125, 130.5]),
  down2(23, 3, ['P1', 'P2'], [50.25, 61], [20, 40]), down2(24, 4, ['P3', 'P4'], [70.5, 80.5], [20, 40]),
];
const line = (id, name, spec, unit, qty, price, path, cols) => ({ id, name, spec, unit, qty, amount: qty * price, path: ['2-1. 시험교', ...path], ...(cols ? { cols } : {}) });
const PILE = ['2-1-1 토공및기초공', '현장타설말뚝'], BODY = ['2-1-3 교각공', '콘크리트타설'];
const data = () => ({
  section: '2-1. 시험교', sheet: 's', at: '', base: '상선', shares: { 상부공: { share: 0.4, source: '산출서 12쪽' } }, overrides: { yard: { share: 1, source: '제작장은 상선에만' } },
  lines: [
    line('d', 'R.C.D 굴착(연암)', 'D3,000mm', 'm', 7.75, 1000, PILE, { '교각공(하선)': 7.75 }),
    line('n', 'R.C.D 굴착(연암)(야간+작업시간제한)', 'D3,000mm', 'm', 30.25, 2000, PILE, { '교각공(하선)': 14.375, '교각공(상선)': 15.875 }),
    line('c', '일반콘크리트타설', 'fck=35', 'm3', 1078.625, 100, PILE, { '교각공(하선)': 642.25, '교각공(상선)': 436.375 }),
    line('b', '구체콘크리트타설', '철근,fck=35MPa', 'm3', 562.75, 100, BODY, { '교각공(하선)': 300.5, '교각공(상선)': 262.25 }),
    line('k', '강재거푸집(코핑부)', 'H=0∼7m이하', 'm2', 243, 10, BODY, { '교각공(하선)': 121.5, '교각공(상선)': 121.5 }),
    line('r', '이형철근', 'SD400', 'ton', 50, 1000, PILE, { '교각공(하선)': 25, '교각공(상선)': 25 }),
    line('g', 'WPC거더 제작 및 가설', 'L=40m', '본', 20, 100_000, ['2-1-4 상부공'], { 상부공: 20 }),
    line('yard', '흙쌓기', '토사', 'm3', 100, 10, ['2-1-7. 교량부대공', '2-1-7-2 WPC 제작장']),
    line('ex', '교량배수시설', '연제교 상,하선', '식', 1, 5000, ['2-1-7. 교량부대공']),
    line('own', '접속부', '하선 A2', '식', 1, 700, ['2-1-2. 교대공']),
    line('lost', '모르는 항목', '', 'm', 3, 10, ['2-1-1 토공및기초공']),
  ],
});
const acts = [
  ...['P1', 'P2', 'P3', 'P4'].flatMap(p => [['F', '기초'], ['C', '교각시공'], ['K', '코핑시공']].map(([k, name]) => ({ code: p + k, name, path: ['하부공', p], days: 10 }))),
  ...['A1', 'A2'].map(p => ({ code: `${p}W`, name: '벽체', path: ['하부공', p], days: 10 })),
  { code: 'M1', name: 'WPC거더 제작(1)', path: ['상부공'], days: 30 }, { code: 'YD', name: 'WPC거더 제작장 조성 및 원상복구', path: ['상부공'], days: 90 },
  { code: 'ER', name: 'WPC거더 거치', path: ['상부공'], days: 20 }, { code: 'EX', name: '교량 부대공', path: ['부대공'], days: 300 },
];

test('교각 수량집계표: 개소 열로 읽고, 쪽마다 되풀이되는 줄을 잇고, 말뚝공·구조물공을 가른다', () => {
  const [down, up] = P.parsePlaceTables(PAGES);
  assert.deepEqual([down.from, down.to, up.from, up.to], [11, 14, 21, 24]);
  const rock = down.rows.find(r => r.name === '말뚝굴착');
  assert.deepEqual([rock.part, rock.spec, rock.unit, rock.at], ['pile', '연암', 'm', { P1: 3.25, P2: 4.5, P3: 6.125, P4: 8.25 }]);
  const body = down.rows.find(r => r.name === '콘크리트 타설');
  assert.deepEqual([body.part, body.unit, body.at], ['body', 'm3', { P1: 60.5, P2: 80, P3: 70, P4: 90 }]);
  assert.equal(down.rows.filter(r => r.name === '강재거푸집').length, 2, '규격이 다른 줄은 따로');
});

test('합계로 짝을 찾는다: 두 노선 표를 스스로 가르고, 야간 구간을 알아내고, 없는 항목은 철근에 비례', () => {
  const { data: d, reports } = A.attachPlaces(data(), P.parsePlaceTables(PAGES), '산출서.pdf');
  const at = id => d.lines.find(l => l.id === id).at, by = id => d.lines.find(l => l.id === id).by;
  assert.deepEqual(at('n').상선, { P1: 2.5, P2: 3.5, P3: 4.75, P4: 5.125 });
  assert.deepEqual([at('d').하선, at('n').하선], [{ P1: 3.25, P2: 4.5 }, { P3: 6.125, P4: 8.25 }], '주간 P1·P2, 야간 P3·P4');
  assert.deepEqual(at('c').하선, { P1: 100.75, P2: 140.25, P3: 180.5, P4: 220.75 });
  assert.deepEqual([by('r').하선, by('c').하선], ['like', 'place']);
  assert.equal(at('lost'), undefined);
  assert.match(reports[1].pages, /하선 교각 11~14쪽/);
  // 표가 이 내역과 맞지 않으면 붙이지 않는다
  assert.equal(A.attachPlaces({ ...data(), lines: data().lines.map(l => (l.cols ? { ...l, cols: Object.fromEntries(Object.entries(l.cols).map(([k, v]) => [k, v * 1.7 + 0.123])) } : l)) }, P.parsePlaceTables(PAGES), 's'), null);
});

test('두 노선의 합 = 내역 합계, 거더는 거치 작업에만, 부대공·제작장·노선이 적힌 항목', () => {
  const placed = A.attachPlaces(data(), P.parsePlaceTables(PAGES), 's').data;
  const total = placed.lines.reduce((s, l) => s + l.amount, 0);
  const up = Q.splitQuantities({ ...placed, total }, '시험교 상선', acts), down = Q.splitQuantities({ ...placed, total }, '시험교 하선', acts);
  assert.ok(Math.abs(up.totals.target + down.totals.target + up.totals.unmatched - total) < 1e-6);
  assert.deepEqual([up.missing, Q.splitQuantities({ ...placed, total: total + 900 }, '시험교 상선', acts).missing], [0, 900], '빠뜨린 항목이 있으면 드러난다');
  const won = (r, code, id) => r.lines.find(l => l.id === id).alloc.find(a => a.code === code)?.amount ?? 0;
  // 개소마다 실제 수량 × 단가
  assert.ok(Math.abs(won(down, 'P4F', 'c') - 220.75 * 100) < 1e-6);
  assert.ok(Math.abs(won(down, 'P1F', 'd') - 3.25 * 1000) < 1e-6 && won(down, 'P3F', 'd') === 0);
  // 구체 콘크리트: 기둥 몫 = 원형거푸집 20㎡ × 3m ÷ 4 = 15㎥
  assert.ok(Math.abs(won(down, 'P1C', 'b') - 15 * 100) < 5 && Math.abs(won(down, 'P1K', 'b') - 45.5 * 100) < 5);
  // 거더: 상선 몫 40% · 하선은 나머지 60%, 제작 작업에는 없음
  assert.deepEqual([won(up, 'ER', 'g'), won(down, 'ER', 'g'), up.byCode.has('M1')], [800_000, 1_200_000, false]);
  assert.deepEqual([won(up, 'YD', 'yard'), down.lines.find(l => l.id === 'yard').status], [1000, 'not-target']);
  assert.ok(won(up, 'EX', 'ex') > 0 && up.assumed > 0, '근거 없는 부대공 몫은 가정으로 센다');
  assert.deepEqual([won(down, 'A2W', 'own'), won(down, 'A1W', 'own'), up.lines.find(l => l.id === 'own').status], [700, 0, 'not-target']);
  assert.ok(down.how.place > down.how.like);
});

test('모델 체적이 있으면 기둥·코핑은 그 비율로', () => {
  const vol = R.pierVolumes([{ label: '상선_교각_P01', volume: 30 }, { label: '상선_코핑_P01', volume: 10 }, { label: '상선_기초_P01', volume: 99 }, { label: '상선_교각_P02', volume: null }]);
  assert.deepEqual([...vol], [['P1', { pier: 30, coping: 10 }]]);
  const placed = A.withModelColumns(A.attachPlaces(data(), P.parsePlaceTables(PAGES), 's').data, '상선', vol);
  const r = Q.splitQuantities(placed, '시험교 상선', acts), b = r.lines.find(l => l.id === 'b').alloc;
  assert.ok(Math.abs(b.find(a => a.code === 'P1C').amount - 50.25 * 100 * 0.75) < 1e-6);
  const rows = R.workRows(r, { activities: acts }, new Map([['ER', 5], ['P1F', 1]]));
  assert.equal(rows[0].name, 'WPC거더 거치');
  assert.deepEqual(rows.find(x => x.name === '기초') && [rows.find(x => x.name === '기초').count, rows.find(x => x.name === '기초').p6], [4, 1]);
});

test('내역서: 1식 항목을 빠뜨리지 않고(묶음 제목은 빼고), 구간 합계와 맞는다', () => {
  const row = (name, spec, qty, unit, price, amount) => [name, spec, qty, unit, price, '', '', '', '', '', price, amount];
  const rows = [
    row('2-1. 시험교', '', 1, '식', 600, 600), row('2-2. 다른교', '', 1, '식', 50, 50),
    row('2-1. 시험교', '', 1, '식', '', 600), row('2-1-1. 기초공', '', 1, '식', 200, 200), row('2-1-2. 부대공', '', 1, '식', 400, 400),
    row('2-1-1. 기초공', '', 1, '식', '', 200), row('1) 말뚝', '', 0, '', '', 200), row('강관말뚝', 'D609', 20, 'm', 10, 200),
    row('2-1-2. 부대공', '', 1, '식', '', 400), row('2-1-2-1 계측비', '', 0, '', '', 100), row('교량계측', '', 1, '식', 100, 100), row('2-1-2-2 가교', '', 1, '식', 300, 300),
    row('2-2. 다른교', '', 1, '식', '', 50), row('잡석', '', 5, 'm3', 10, 50),
  ];
  const l = B.boqLines(rows, '2-1. 시험교');
  assert.deepEqual(l.map(x => [x.name, x.amount]), [['강관말뚝', 200], ['교량계측', 100], ['2-1-2-2 가교', 300]]);
  assert.deepEqual(l[1].path, ['2-1. 시험교', '2-1-2. 부대공', '2-1-2-1 계측비']);
  assert.equal(B.boqTotal(rows, '2-1. 시험교'), l.reduce((s, x) => s + x.amount, 0));
  const old = { section: '2-1. 시험교', sheet: 's', at: '', shares: {}, lines: [{ id: l[0].id, name: '강관말뚝', spec: 'D609', unit: 'm', qty: 20, amount: 200, cols: { 교대공: 20 }, path: ['책'] }] };
  const next = Q.refreshBoq(old, l, 600);
  assert.deepEqual([next.lines.length, next.lines[0].cols, next.lines[0].path, next.total], [3, { 교대공: 20 }, ['책'], 600], '맞춰 둔 값은 이어받음');
});

test('낱개는 몫의 끝수 때문에 소수가 되지 않는다(두 노선 합은 그대로)', () => {
  const d = data(); d.shares = { 상부공: { share: 0.4004, source: '산출서 12쪽' } };
  const g = t => Q.splitQuantities(d, t, acts).lines.find(l => l.id === 'g').targetQty;
  assert.deepEqual([g('시험교 상선'), g('시험교 하선')], [8, 12]);
  d.shares.상부공.share = 0.43; // 정수와 멀면 그대로 둔다 — 몫이 틀렸다는 뜻이라 감추지 않는다
  assert.equal(Math.round(g('시험교 상선') * 100) / 100, 8.6);
});
