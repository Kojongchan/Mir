// 산출서 ↔ 모델 수량을 개소마다 맞대고 사람이 판정(사용자 12-29). 숫자는 만든 값.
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
const L = compile('src/lib/sim45d/autolink.ts'), S = compile('src/lib/sim45d/spans.ts', { './autolink.js': L });
const Q = compile('src/lib/sim45d/qtySplit.ts', { './autolink.js': L, './qtyTable.js': compile('src/lib/sim45d/qtyTable.ts'), './wbsScope.js': compile('src/lib/sim45d/wbsScope.ts') });
const C = compile('src/lib/sim45d/qtyCompare.ts', { './qtySplit.js': Q, './types.js': compile('src/lib/sim45d/types.ts') });
const K = compile('src/lib/sim45d/qtyCheck.ts', { './autolink.js': L, './qtyCompare.js': C, './spans.js': S });

const acts = [
  ...['P1', 'P2'].flatMap(p => [{ code: `${p}F`, name: '기초', path: ['하부공', p], days: 5 }, { code: `${p}C`, name: '교각시공', path: ['하부공', p], days: 5 }]),
  { code: 'G#S1', name: '거더 거치 S1', path: ['상부공'], days: 5, length: 40 }, { code: 'G#S2', name: '거더 거치 S2', path: ['상부공'], days: 5, length: 40 },
];
const line = (name, unit, spec, alloc, page) => ({ id: name + spec, name, spec, unit, qty: 0, amount: 0, targetQty: 0, targetAmount: 0, alloc: alloc.map(([code, group, qty]) => ({ code, group, qty, amount: 0 })), ...(page ? { row: { page } } : {}) });
const split = { lines: [
  line('일반콘크리트타설', 'm3', 'fck=35', [['P1F', 'pierFoundation', 100], ['P2F', 'pierFoundation', 200]], 12),
  line('구체콘크리트타설', 'm3', '철근', [['P1C', 'pierBody', 50], ['P2C', 'pierBody', 60]]),
  line('기성말뚝 두부보강', '본', 'D508', [['P1F', 'pierFoundation', 8]]),
  line('WPC거더 제작 및 가설', '본', 'L=40m', [['G#S1', 'girder', 2], ['G#S2', 'girder', 2]]),
] };
let n = 0;
const o = (code, label, volume, extra = {}) => ({ id: ++n, ext: `e${n}`, ifcGuid: '', label, name: '', type: '', volume, code, ...extra });
const objects = [
  o('P1F', '하선_기초_P1', 101), o('P2F', '하선_기초_P2', 230),
  o('P2C', '하선_교각_P2', 60), // P1 기둥은 모델에 없음
  ...Array.from({ length: 8 }, () => o('P2F', '하선_기초_P2', 1, { name: '강관말뚝' })), // P1 말뚝이 P2 로 이름 붙음
  o('G#S1', '거더_S01', 30, { name: 'WPC_40m' }), o('G#S1', '거더_S01', 30, { name: 'WPC_40m' }), o('G#S2', '거더_S02', 30, { name: 'WPC_35m' }), o('G#S2', '거더_S02', 30, { name: 'WPC_35m' }),
];
const links = objects.map(x => ({ ext: x.ext, ifcGuid: '', code: x.code }));
const rows = K.checkRows(split, acts, objects, links), by = k => rows.find(r => r.key === k);

test('개소마다: 콘크리트 · 말뚝 본수 · 경간 거더(길이가 다르면 표시)', () => {
  assert.deepEqual([by('P1|found|구조 콘크리트').design, by('P1|found|구조 콘크리트').model, by('P1|found|구조 콘크리트').page], [100, 101, 12]);
  assert.equal(by('P2|found|구조 콘크리트').diff, 0.15);
  assert.deepEqual([by('P1|found|구조 콘크리트').sheetParts, by('P1|found|구조 콘크리트').modelParts], [[{ name: '일반콘크리트타설 fck=35', qty: 100 }], [{ name: '하선_기초_P1', qty: 101, count: 1 }]]);
  assert.equal(by('P1|body|구조 콘크리트').model, null); assert.match(by('P1|body|구조 콘크리트').note, /연결된 부재 없음/);
  assert.deepEqual([by('P1|found|기성말뚝 본수').design, by('P1|found|기성말뚝 본수').model], [8, 0]);
  assert.deepEqual([by('P2|found|기성말뚝 본수').design, by('P2|found|기성말뚝 본수').model], [0, 8]);
  assert.deepEqual([by('S1|girder|거더 본수').diff, K.isOff(by('S1|girder|거더 본수'), 0.03)], [0, false]);
  assert.match(by('S2|girder|거더 본수').note, /모델 길이 35m — 불일치/); assert.equal(K.isOff(by('S2|girder|거더 본수'), 0.03), true);
  assert.deepEqual(rows.map(r => r.place).filter((p, i, a) => a.indexOf(p) === i), ['P1', 'P2', 'S1', 'S2']);
});

test('판정: 허용 오차를 넘은 곳만 확인 대상, 판정하면 빠지고, 값이 바뀌면 다시 확인', () => {
  const r = by('P2|found|구조 콘크리트'), saved = { verdict: 'sheet', note: '', by: 'x', at: '', design: 200, model: 230 };
  assert.equal(K.stateOf(r, undefined, 0.03), 'open'); assert.equal(K.stateOf(r, undefined, 0.2), 'same');
  assert.equal(K.stateOf(r, saved, 0.03), 'checked'); assert.equal(K.stateOf(r, { ...saved, verdict: 'scope' }, 0.03), 'checked'); assert.equal(K.stateOf(r, { ...saved, verdict: 'hold' }, 0.03), 'hold');
  assert.equal(K.stateOf(r, { ...saved, model: 250 }, 0.03), 'stale');
  assert.equal(K.stateOf(by('P1|body|구조 콘크리트'), undefined, 0.03), 'nomodel');
  const before = K.checkSummary(rows, undefined, 0.03), after = K.checkSummary(rows, { [r.key]: saved }, 0.03);
  assert.deepEqual([before.off, before.todo, before.nomodel], [4, 4, 1]); // P2 기초 · 말뚝 두 줄 · S2 길이
  assert.deepEqual([after.off, after.todo, after.checked], [4, 3, 1]);
});
