import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function compile(file, modules = {}) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function('exports', 'require', code)(exports, name => {
    if (name in modules) return modules[name];
    throw new Error(`unexpected require ${name}`);
  });
  return exports;
}
const VL = compile('src/lib/sim45d/viewerLinks.ts');
const T = compile('src/lib/sim45d/today.ts', { './viewerLinks': VL, './spans': compile('src/lib/sim45d/spans.ts', { './autolink.js': compile('src/lib/sim45d/autolink.ts') }) });

// 가상의 작은 공정표(실제 현장 이름 아님).
const sched = {
  wbs: [
    { id: '1', parentId: null, name: '가람교' }, { id: '2', parentId: '1', name: '가람교' },
    { id: '3', parentId: '2', name: '하부공' }, { id: '4', parentId: '3', name: 'P2' }, { id: '5', parentId: '2', name: '상부공' },
  ],
  activities: [
    { code: 'A-P2-C', name: '코핑시공', wbsId: '4', taskType: 'TT_Task', plannedStart: '2026-12-10 08:00', plannedFinish: '2026-12-16 17:00', actualStart: null, actualFinish: null },
    { code: 'A-G1', name: '거더 거치 S1~S2', wbsId: '5', taskType: 'TT_Task', plannedStart: '2026-12-01 08:00', plannedFinish: '2026-12-08 17:00', actualStart: null, actualFinish: null },
    { code: 'A-M', name: '상부 완료', wbsId: '5', taskType: 'TT_FinMile', plannedStart: '2026-12-14 08:00', plannedFinish: '2026-12-14 08:00', actualStart: null, actualFinish: null },
    { code: 'A-D', name: '방호벽', wbsId: '5', taskType: 'TT_Task', plannedStart: '2026-12-20 08:00', plannedFinish: '2026-12-28 17:00', actualStart: null, actualFinish: null },
  ],
};

test('WBS 이름 사슬 — 같은 이름은 한 번', () => {
  assert.equal(T.actWhere(sched, '4'), '가람교 하부공 P2');
  assert.equal(T.actWhere(sched, '5'), '가람교 상부공');
});

test('그날 작업 — 계획 기간 + 일보로 시작해 안 끝난 작업(늦음), 마일스톤·끝난 작업 제외', () => {
  const setup = { id: 'S', name: '가람교' };
  let on = T.activitiesOn(sched, '2026-12-14', setup);
  assert.deepEqual(on.map(a => a.code), ['A-P2-C']);
  assert.equal(on[0].text, '가람교 하부공 P2 코핑시공');
  // 거더: 일보로 12-05 시작, 아직 완료 안 됨 → 12-14 에도 「늦음」으로 나온다.
  const rows = [
    { log_date: '2026-12-05', progress: [{ setup: 'S', code: 'A-G1', name: 'x', state: 'work' }] },
    { log_date: '2026-12-11', progress: [{ setup: 'S', code: 'A-P2-C', name: 'x', state: 'work' }, { setup: 'OTHER', code: 'A-D', name: 'x', state: 'done' }] },
  ];
  const act = T.dailyActuals(rows, 'S');
  assert.deepEqual([...act.keys()].sort(), ['A-G1', 'A-P2-C']);
  on = T.activitiesOn(sched, '2026-12-14', setup, act);
  assert.deepEqual(on.map(a => [a.code, a.late, a.started]), [['A-G1', true, '2026-12-05'], ['A-P2-C', false, '2026-12-11']]);
  // 거더를 12-13 일보에 「완료」로 적으면 12-14 에는 빠진다.
  rows.push({ log_date: '2026-12-13', progress: [{ setup: 'S', code: 'A-G1', name: 'x', state: 'done' }] });
  on = T.activitiesOn(sched, '2026-12-14', setup, T.dailyActuals(rows, 'S'));
  assert.deepEqual(on.map(a => a.code), ['A-P2-C']);
});

test('일보 실적 → 4D 실적, 모델 실적과 합치기', () => {
  const rows = [
    { log_date: '2026-12-11', progress: [{ setup: 'S', code: 'A-P2-C', name: 'x', state: 'work' }] },
    { log_date: '2026-12-12', progress: [{ setup: 'S', code: 'A-P2-C', name: 'x', state: 'done' }, { setup: 'S', code: 'NOPE', name: 'x', state: 'work' }] },
  ];
  const d = T.dailyToActuals(T.dailyActuals(rows, 'S'), new Set(['A-P2-C', 'A-G1']));
  assert.equal(d.byCode.size, 1);
  assert.deepEqual(d.byCode.get('A-P2-C'), { start: '2026-12-11', finish: '2026-12-12', objects: 2, done: 2 });
  assert.equal(d.latest, '2026-12-12');
  const model = { byCode: new Map([['A-P2-C', { start: '2026-12-09', finish: null, objects: 3, done: 1 }], ['A-G1', { start: '2026-12-01', finish: '2026-12-08', objects: 1, done: 1 }]]), dated: 4, linked: 4, latest: '2026-12-08' };
  const m = T.mergeActuals(model, d);
  assert.deepEqual(m.byCode.get('A-P2-C'), { start: '2026-12-09', finish: '2026-12-12', objects: 5, done: 3 });
  assert.equal(m.byCode.get('A-G1').finish, '2026-12-08');
  assert.equal(m.latest, '2026-12-12');
  assert.equal(T.mergeActuals(null, d), d);
  assert.equal(T.dailyToActuals(new Map(), new Set(['x'])), null);
});

test('일보 실적 줄 합치기·다듬기, 연결 부재 찾기 항목', () => {
  const cur = [{ setup: 'S', code: 'A', name: 'a', state: 'work' }];
  const m = T.mergeProgress(cur, [{ setup: 'S', code: 'A', name: 'a', state: 'done' }, { setup: 'S', code: 'B', name: 'b', state: 'work' }]);
  assert.deepEqual(m.map(p => [p.code, p.state]), [['A', 'done'], ['B', 'work']]);
  assert.equal(cur[0].state, 'work'); // 원본은 그대로
  assert.deepEqual(T.cleanProgress([{ setup: 'S', code: 'A', state: 'x' }, null, { code: 'B' }]), [{ setup: 'S', code: 'A', name: 'A', state: 'work' }]);
  const links = [{ code: 'A', ext: 'e1', ifcGuid: 'g1' }, { code: 'B', ext: 'e2' }];
  const e = T.actEntries(links, ['A']);
  assert.ok(e.includes('IfcGUID g1') && e.includes('UniqueId e1') && e.includes('A3_WBS CODE (IPS) A'));
  assert.ok(!e.some(x => x.includes('e2')));
});

const L = compile('src/lib/bimLocate.ts');
test('연결 부재로 위치 결과 — 구조물·번호 이름, 땅속, 쌍둥이', () => {
  const index = { idf: new Map(), groups: [
    { lv5: '가람교(상선)', lv6: '하부공', lv7: 'P2', lv8: '코핑 P2', a1: '', base: '가람교', side: '상', codes: ['P2'], sta: null, sec: null, hay: '', tokens: [], ids: [10, 11] },
    { lv5: '가람교(하선)', lv6: '하부공', lv7: 'P2', lv8: '코핑 P2', a1: '', base: '가람교', side: '하', codes: ['P2'], sta: null, sec: null, hay: '', tokens: [], ids: [20] },
    { lv5: '솔내터널', lv6: '본선터널', lv7: '1구간', lv8: '', a1: '', base: '솔내터널', side: '', codes: [], sta: null, sec: 1, hay: '', tokens: [], ids: [30] },
  ] };
  const r = L.resolveObjects(index, [10, 11], '4D 공정: P2 코핑시공');
  assert.equal(r.place, '가람교(상선) · 하부공 · P2 — 4D 공정: P2 코핑시공');
  assert.deepEqual(r.twin, [20]);
  assert.equal(r.underground, false);
  assert.equal(L.resolveObjects(index, [30], '').underground, true);
  assert.equal(L.resolveObjects(index, [], 'x'), null);
});

test('작업 위치 글: 공정표 전체에 붙는 윗단은 구조물 이름이 나올 때까지 뺀다', () => {
  const w = (id, parentId, name) => ({ id, parentId, name });
  const one = [w('0', null, '가람~나루 복선화'), w('1', '0', '노반'), w('2', '1', '5공구'), w('3', '2', '가람교(상선)'), w('4', '3', '상부공'), w('5', '3', '하부공')];
  assert.equal(T.actWhere({ wbs: one }, '4'), '가람교(상선) 상부공');
  const two = [...one, w('6', '2', '나루터널')];
  assert.equal(T.actWhere({ wbs: two }, '4'), '가람교(상선) 상부공');
  assert.equal(T.actWhere({ wbs: [w('1', null, '하부공'), w('2', '1', '교각')] }, '2'), '하부공 교각');
});
