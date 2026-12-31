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
const T = compile('src/lib/sim45d/today.ts', { './viewerLinks': compile('src/lib/sim45d/viewerLinks.ts'), './spans': compile('src/lib/sim45d/spans.ts', { './autolink.js': compile('src/lib/sim45d/autolink.ts') }) });
const M = compile('src/lib/memberCard.ts', { './sim45d/today': T, './sim45d/spans': compile('src/lib/sim45d/spans.ts', { './autolink.js': compile('src/lib/sim45d/autolink.ts') }) });
const TODAY = '2026-12-29';

// 가상의 공정표·모델(실제 현장 이름 아님). 모델: 1 파일 → 10 기둥(형상 11·12), 20 코핑(형상 21), 30 난간(연결 없음).
const act = (code, name, s, f, extra = {}) => ({ code, name, wbsId: '3', taskType: 'TT_Task', plannedStart: `${s} 08:00`, plannedFinish: `${f} 17:00`, start: `${s} 08:00`, finish: `${f} 17:00`, actualStart: null, actualFinish: null, ...extra });
const schedule = {
  wbs: [{ id: '1', parentId: null, name: '가람교' }, { id: '2', parentId: '1', name: '하부공' }, { id: '3', parentId: '2', name: 'P2' }],
  activities: [act('A-COL', '기둥', '2026-12-01', '2026-12-10'), act('A-CAP', '코핑', '2026-12-15', '2026-12-24'), act('A-PAINT', '도장', '2027-01-10', '2027-01-20')],
};
const kids = { 1: [10, 20, 30], 10: [11, 12], 20: [21] };
const subtree = id => [id, ...(kids[id] ?? []).flatMap(subtree)];
const setup = { id: 's1', name: '가람교', source: '채택안', schedule, linkedAt: null, modelDates: true,
  actuals: new Map([['A-COL', { start: '2026-12-01', finish: '2026-12-11' }], ['A-CAP', { start: '2026-12-16', finish: null }]]),
  cost: new Map([['A-CAP', 12_000_000]]) };
const byAct = new Map([['s1|A-COL', [10]], ['s1|A-CAP', [20]], ['s1|A-PAINT', [10, 20]]]);
const nodeActs = M.nodesToActs(byAct, subtree);
const acts = ids => M.memberActs(ids, byAct, nodeActs, subtree, [setup], TODAY);

test('상태: 실적이 있으면 실적으로, 없으면 「계획상」 — 기록 없이 완료라 하지 않는다', () => {
  const s = (a, f, start = null, finish = null) => M.memberState(a, f, { start, finish }, TODAY);
  assert.equal(s('2026-12-01', '2026-12-10', '2026-12-01', '2026-12-11'), 'done');
  assert.equal(s('2026-12-15', '2026-12-24', '2026-12-16'), 'late');
  assert.equal(s('2026-12-15', '2027-01-05', '2026-12-16'), 'active');
  assert.equal(s('2026-12-01', '2026-12-10'), 'plan-done');
  assert.equal(s('2026-12-20', '2027-01-05'), 'plan-active');
  assert.equal(s('2027-01-10', '2027-01-20'), 'future');
});

test('부재의 형상을 골라도 그 부재의 작업이 나온다(늦은 것 먼저)', () => {
  const list = acts([21]);
  assert.deepEqual(list.map(a => [a.code, a.state]), [['A-CAP', 'late'], ['A-PAINT', 'future']]);
  assert.equal(list[0].cost, 12_000_000);
  assert.equal(list[0].picked, 1);
  assert.equal(list[1].members, 2);
  assert.match(list[0].where, /P2/);
});

test('파일을 통째로 고르면 아래 부재의 작업을 겹치지 않게 모은다, 연결 없는 부재는 비어 있다', () => {
  assert.deepEqual(acts([1]).map(a => a.code), ['A-CAP', 'A-PAINT', 'A-COL']);
  assert.deepEqual(acts([30]), []);
});

test('실적은 적힌 곳을 나눠 보여 주고, 상태는 4D 와 같은 규칙으로 합친다(P6 에 있으면 P6 만)', () => {
  const model = new Map([['s1|A-CAP', { start: '2026-12-15', finish: '2026-12-23' }], ['s1|A-COL', { start: '2026-12-02', finish: null }]]);
  const cap = M.memberActs([20], byAct, nodeActs, subtree, [setup], TODAY, model).find(a => a.code === 'A-CAP');
  assert.deepEqual(cap.sources.map(s => [s.from, s.start, s.finish]), [['model', '2026-12-15', '2026-12-23'], ['log', '2026-12-16', null]]);
  assert.deepEqual(cap.actual, { start: '2026-12-15', finish: '2026-12-23' });
  assert.equal(cap.state, 'done');
  const p6 = { ...setup, schedule: { ...schedule, activities: [{ ...schedule.activities[1], actualStart: '2026-12-17 08:00' }] } };
  const one = M.memberActs([20], byAct, nodeActs, subtree, [p6], TODAY, model)[0];
  assert.deepEqual(one.sources.map(s => s.from), ['p6']);
  assert.equal(one.state, 'late');
});

test('이력: 작업이 적힌 일보, 작업·위치로 이어진 TBM, 부재의 이슈 — 최근 것부터', () => {
  const events = M.memberEvents({
    acts: acts([20]), touches: ids => ids.includes('ext-cap'),
    logs: [
      { id: 'l1', log_date: '2026-12-16', progress: [{ setup: 's1', code: 'A-CAP', name: '가람교 P2 코핑', state: 'active' }] },
      { id: 'l2', log_date: '2026-12-11', progress: [{ setup: 's1', code: 'A-COL', name: '가람교 P2 기둥', state: 'done' }] },
    ],
    tbms: [
      { id: 't1', work_date: '2026-12-17', title: '코핑 타설', crew: '철콘팀', objects: [], acts: [{ setup: 's1', code: 'A-CAP' }] },
      { id: 't2', work_date: '2026-12-18', title: '난간', crew: null, objects: ['ext-rail'], acts: [] },
      { id: 't3', work_date: '2026-12-20', title: '코핑 양생', crew: null, objects: ['ext-cap'], acts: [] },
    ],
    issues: [{ id: 'i1', title: '코핑 균열', created_at: '2026-12-22T01:00:00Z', status: 'open', objects: ['ext-cap'] }, { id: 'i2', title: '일반', created_at: '2026-12-23T01:00:00Z', status: 'open', objects: [] }],
  });
  assert.deepEqual(events.map(e => e.id), ['i1', 't3', 't1', 'l1']);
  assert.equal(events[3].note, 'P2 코핑 진행');
});

test('계획 날짜 안내: 진척이 아니라 남은·지난 날', () => {
  const n = (state, planStart, planFinish) => M.planNote({ state, planStart, planFinish }, TODAY);
  assert.equal(n('active', '2026-12-19', '2027-01-08'), '잔여 10일');
  assert.equal(n('late', '2026-12-15', '2026-12-24'), '계획 종료일 5일 경과');
  assert.equal(n('future', '2027-01-10', '2027-01-20'), '착수 12일 전');
  assert.equal(n('plan-done', '2026-12-01', '2026-12-10'), '');
});
