// 공정률의 무게(사용자 12-29 「계약금액으로 공정률」): 수량분개가 없으면 공정표에 적힌 계약금액, 그것도 없으면 작업 기간.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function compile(file, modules = {}) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const exports = {};
  new Function('exports', 'require', code)(exports, name => modules[name] ?? {});
  return exports;
}
const xer = compile('src/lib/p6/xer.ts'), cpm = compile('src/lib/p6/cpm.ts');
const p6 = compile('src/lib/p6/schedule.ts', { './xer.js': xer, './cpm.js': cpm });
const C = compile('src/lib/sim45d/p6Cost.ts');
const E = compile('src/lib/sim45d/earned.ts', { '../p6/schedule': p6 });
const P = compile('src/lib/sim45d/siteProgress.ts', { '../p6/schedule': p6, './earned': E, './today': { actWhere: () => '' } });
const S = compile('src/lib/p6/sheet.ts', { './schedule.js': p6, './cpm.js': cpm, './xer.js': xer });

/** [이름, 시작, 완료, 금액, 실제 완료] */
const schedule = (rows, label = '계약금액') => p6.readSchedule(p6.buildXer({
  project: { code: 'T', name: '시험', start: '2026-01-01' }, wbs: [{ code: 'W', name: '가람교' }], relations: [],
  activities: rows.map(([name, start, finish, amount, done], i) => ({ code: `A${i}`, name, wbs: 'W', durationDays: p6.daysBetween(start, finish) + 1, ...(amount !== undefined ? { udfs: { [label]: amount } } : {}),
    dates: { start, finish, ...(done ? { actualStart: start, actualFinish: done } : {}) } })),
}));
const rows = [['기초', '2026-01-01', '2026-01-10', 900, '2026-01-10'], ['기둥', '2026-01-11', '2026-01-30', 90], ['거더 제작(1)', '2026-01-11', '2026-01-30', 0], ['거치', '2026-02-01', '2026-02-10', 10]];

test('계약금액을 작업의 무게로: 짧아도 비싼 작업이 크게 잡힌다', () => {
  const s = schedule(rows), c = C.p6Cost(s);
  assert.deepEqual([...c.byCode], [['A0', 900], ['A1', 90], ['A3', 10]]);
  assert.deepEqual(c.unpriced.map(a => a.name), ['거더 제작(1)']);
  const target = (cost, basis, unpriced = []) => ({ id: 't', name: '가람교', source: '', schedule: s, cost, basis, unpriced });
  const byMoney = P.siteProgress([target(c.byCode, 'p6', c.unpriced)], '2026-01-10');
  assert.deepEqual([byMoney.weighted, byMoney.planned, byMoney.actual, byMoney.total], [true, 90, 90, 1000]);
  assert.deepEqual([byMoney.targets[0].basis, byMoney.unpriced.length], ['p6', 1]);
  const byDays = P.siteProgress([target(new Map(), null)], '2026-01-10');
  assert.deepEqual([byDays.weighted, byDays.planned, byDays.unpriced.length], [false, 16.7, 0]);
  // 공사비가 있는 구조물과 없는 구조물은 더하지 않는다 — 모두 기간으로
  assert.equal(P.siteProgress([target(c.byCode, 'p6', c.unpriced), target(new Map(), null)], '2026-01-10').weighted, false);
});

test('절반도 안 적힌 금액·없는 칸은 쓰지 않는다, 비슷한 이름의 칸은 읽는다', () => {
  assert.equal(C.p6Cost(schedule(rows.map((r, i) => (i ? [r[0], r[1], r[2]] : r)))), null); // 넷 중 하나만
  assert.equal(C.p6Cost(schedule(rows, '공정률')), null); // 뜻이 다른 칸
  assert.equal(C.p6Cost(schedule(rows.map(r => r.slice(0, 3)))), null);
  assert.equal(C.p6Cost(schedule(rows, '도급액')).byCode.size, 3);
});

test('금액 없는 작업은 괄호 안 번호를 떼고 묶어 알린다', () => {
  const l = n => ({ name: n });
  assert.equal(C.unpricedText([l('거더 제작(1)'), l('거더 제작(2)'), l('측량'), l('인허가'), l('진입로')]), '거더 제작 2개, 측량 1개 외 2개');
  assert.equal(C.unpricedText([l('(가칭)')]), '(가칭) 1개');
});

test('엑셀 공정표의 금액 열: 천원·쉼표를 읽어 같은 계산으로', () => {
  const r = S.readSheet([{ name: '표', rows: [['작업명', '시작', '완료', '금액(천원)'], ['기초', '2026-01-01', '2026-01-10', '1,200'], ['기둥', '2026-01-11', '2026-01-20', 300], ['정리', '2026-01-21', '2026-01-22', null]] }], '표');
  assert.equal(r.map.cols.amount, '금액(천원)');
  const c = C.p6Cost(r.schedule);
  assert.deepEqual([...c.byCode.values()], [1_200_000, 300_000]);
  assert.equal(c.unpriced[0].name, '정리');
});
