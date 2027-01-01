import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function compile(file, modules = {}) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function('exports', 'require', code)(exports, name => modules[name] ?? {});
  return exports;
}
const P6 = { parseXerDate: s => { if (!s) return null; const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?/.exec(s); return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0)).getTime() : null; } };
const SPANS = compile('src/lib/sim45d/spans.ts', { './autolink.js': compile('src/lib/sim45d/autolink.ts') });
const T = compile('src/lib/sim45d/today.ts', { './viewerLinks': {}, './spans': SPANS });
const E = compile('src/lib/sim45d/earned.ts', { '../p6/schedule': P6 });
const A = compile('src/lib/sim45d/modelActuals.ts', { './autolink.js': { autoLink: () => [] }, './modelDates.js': { ymd: s => (s ? s.slice(0, 10) : null) } });
const S = compile('src/lib/sim45d/siteProgress.ts', { '../p6/schedule': P6, './earned': E, './today': T, './spans': SPANS });
const TODAY = '2026-12-29';

// 가상의 공정표(실제 현장 이름 아님): 기초·기둥은 지난달에 계획, 코핑은 이번 달, 도장은 다음 달.
const act = (code, name, s, f, wbsId, days = 10) => ({ code, name, wbsId, taskType: 'TT_Task', status: 'TK_NotStart', durationDays: days, remainingDays: days,
  start: `${s} 08:00`, finish: `${f} 17:00`, plannedStart: `${s} 08:00`, plannedFinish: `${f} 17:00`, actualStart: null, actualFinish: null });
const schedule = {
  dataDate: null, projectName: '가람교',
  wbs: [{ id: '1', parentId: null, name: '가람교', code: 'B', path: 'B' }, { id: '2', parentId: '1', name: '하부공', code: 'L', path: 'B.L' }, { id: '3', parentId: '1', name: '상부공', code: 'U', path: 'B.U' }],
  activities: [act('F', '기초', '2026-11-01', '2026-11-20', '2'), act('C', '기둥', '2026-11-21', '2026-11-30', '2'), act('K', '코핑', '2026-12-20', '2026-12-29', '2'), act('D', '도장', '2027-01-10', '2027-01-19', '3')],
};
const cost = new Map([['F', 400], ['C', 100], ['K', 300], ['D', 200]]);
const row = (code, pct, state = 'work') => ({ setup: 's', code, name: code, state, ...(pct === undefined ? {} : { pct }) });
const logs = [
  { log_date: '2026-11-19', progress: [row('F', undefined, 'done')] },
  { log_date: '2026-12-21', progress: [row('K', 10)] },
  { log_date: '2026-12-26', progress: [row('K', 50)] },
];
const withLogs = rows => A.applyActuals(schedule, T.dailyToActuals(T.dailyActuals(rows, 's'), new Set(schedule.activities.map(a => a.code)))).schedule;
const target = (s = withLogs(logs), c = cost) => ({ id: 's', name: '가람교', source: '채택안', schedule: s, cost: c });

test('일보 진도율: 100 % = 완료, 저장 값 다듬기, 마지막으로 적은 값이 기준', () => {
  assert.deepEqual(T.cleanProgress([{ setup: 's', code: 'K', name: 'x', state: 'work', pct: 40.4 }, { setup: 's', code: 'F', state: 'done' }, { setup: 's', code: 'C', state: 'work', pct: 130 }, { setup: 's', code: 'D', state: 'work', pct: 'x' }]).map(p => [p.code, p.state, p.pct]),
    [['K', 'work', 40], ['F', 'done', 100], ['C', 'done', 100], ['D', 'work', undefined]]);
  // 완료로 잘못 적은 뒤 90 % 로 고치면 완료가 풀린다. 진도율 없이 이어 적은 예전 방식은 완료를 유지한다.
  const fixed = T.dailyActuals([{ log_date: '2026-12-01', progress: [row('K', 100, 'done')] }, { log_date: '2026-12-02', progress: [row('K', 90)] }], 's').get('K');
  assert.equal(fixed.finish, null);
  assert.deepEqual(fixed.marks.at(-1), { date: '2026-12-02', pct: 90 });
  assert.equal(T.dailyActuals([{ log_date: '2026-12-01', progress: [row('K', undefined, 'done')] }, { log_date: '2026-12-02', progress: [row('K')] }], 's').get('K').finish, '2026-12-01');
});

test('오늘 값의 기준: 지난번 진도율(그날 전까지)과 계획대로면 몇 %', () => {
  const ref = { setup: 's', code: 'K' };
  assert.deepEqual(T.lastMark(logs, ref, '2026-12-26'), { date: '2026-12-21', pct: 10 });
  assert.equal(T.lastMark(logs, ref, '2026-12-27').pct, 50);
  assert.equal(T.lastMark(logs, ref, '2026-12-21'), null);
  const plan = { plannedStart: '2026-12-20', plannedFinish: '2026-12-29' };
  assert.equal(T.plannedPct(plan, '2026-12-24'), 50);
  assert.equal(T.plannedPct(plan, '2026-12-29'), 100);
  assert.equal(T.plannedPct(plan, '2026-12-19'), 0);
});

test('TBM 에서 다시 불러와도 적어 둔 진도율은 그대로', () => {
  assert.deepEqual(T.mergeProgress([row('K', 50)], [row('K')]), [row('K', 50)]);
  assert.deepEqual(T.mergeProgress([row('K', 50)], [row('K', undefined, 'done')]), [row('K', 100, 'done')]);
});

test('실적은 적은 만큼만 오르고, 나중 일보가 지난 값을 바꾸지 않는다', () => {
  const k = withLogs(logs).activities.find(a => a.code === 'K');
  const at = (a, d) => E.fractionOf(a, P6.parseXerDate(`${d} 23:59`), 'actual', true);
  assert.equal(at(k, '2026-12-20'), 0);
  assert.equal(at(k, '2026-12-23'), 0.1);
  assert.equal(at(k, '2026-12-26'), 0.5);
  assert.equal(at(k, '2027-03-01'), 0.5); // 적지 않으면 계획 끝이 지나도 저절로 오르지 않는다
  const more = withLogs([...logs, { log_date: '2026-12-28', progress: [row('K', 90)] }]).activities.find(a => a.code === 'K');
  assert.equal(at(more, '2026-12-26'), 0.5);
  // 4D 종료 예상: 데이터 기준일(12-26) + 계획 10일 × 남은 50 % = 5일
  assert.equal(k.finish.slice(0, 10), '2026-12-31');
  assert.equal(k.plannedFinish.slice(0, 10), '2026-12-29');
});

test('현장 공정률: 계획·실적·확인할 작업', () => {
  const p = S.siteProgress([target()], TODAY);
  assert.equal(p.weighted, true);
  assert.equal(p.planned, 80);            // F 400 + C 100 + K 300 / 1000
  assert.equal(p.actual, 55);             // F 400 + K 150 — 기둥은 기록이 없어 0
  assert.deepEqual(p.missing.map(g => g.code), ['C']);
  assert.deepEqual(p.overdue.map(g => g.code), []);
  assert.deepEqual(p.unmeasured, []);
  assert.equal(S.unmeasuredText(p), '');
  assert.equal(p.missing[0].where, '가람교 하부공');
  assert.deepEqual(p.targets[0].groups.map(g => [g.name, g.planned, g.actual]), [['하부공', 100, 68.8], ['상부공', 0, 0]]);
  const m = Object.fromEntries(p.months.map(x => [x.ym, x]));
  assert.deepEqual(Object.keys(m), ['2026-11', '2026-12', '2027-01']);
  assert.deepEqual([m['2026-11'].planned, m['2026-11'].actual, m['2026-11'].billing], [50, 40, 400]);
  assert.deepEqual([m['2026-12'].actual, m['2026-12'].billing, m['2026-12'].current], [55, 150, true]);
  assert.deepEqual([m['2027-01'].planned, m['2027-01'].actual, m['2027-01'].billing], [100, null, null]);
});

test('진도율 없이 시작만 적으면 0 으로 세고 알린다(기간으로 어림잡지 않는다), 계획 끝이 지났으면 「늦음」', () => {
  const p = S.siteProgress([target(withLogs([{ log_date: '2026-11-22', progress: [row('C')] }]))], TODAY);
  assert.equal(p.actual, 0);
  assert.deepEqual(p.unmeasured.map(g => g.code), ['C']);
  assert.equal(S.unmeasuredText(p), '진도율 없는 작업 1개(공사비의 10.0%)는 0%로 계산');
  assert.deepEqual(p.overdue.map(g => g.code), ['C']);
  assert.deepEqual(p.missing.map(g => g.code), ['F']);
});

test('실적 기록이 하나도 없으면 실적을 지어내지 않는다', () => {
  const p = S.siteProgress([target(schedule)], TODAY);
  assert.equal(p.known, false);
  assert.equal(p.actual, null);
  assert.ok(p.months.every(m => m.actual === null));
  assert.deepEqual(p.missing, []);
  assert.equal(S.siteProgress([], TODAY), null);
});

test('구조물 여럿: 모두 공사비가 있을 때만 공사비로 더하고, 하나라도 없으면 기간으로', () => {
  const both = S.siteProgress([target(), { ...target(schedule, new Map([['F', 1000]])), id: 't', name: '나래교' }], TODAY);
  assert.equal(both.total, 2000);
  assert.equal(both.actual, 27.5); // 550 / 2000 — 기록이 없는 구조물은 0
  assert.equal(both.targets[1].actual, null);
  const mixed = S.siteProgress([target(), { ...target(schedule, new Map()), id: 't', name: '나래교' }], TODAY);
  assert.equal(mixed.weighted, false);
  assert.equal(mixed.months[0].billing, null);
});

test('4D 화면(기준일)과 공정현황은 같은 값', () => {
  const s = withLogs(logs), p = S.siteProgress([target()], TODAY);
  const dock = E.progressOf(s, cost, P6.parseXerDate(TODAY) + 86_400_000 - 1);
  assert.equal(Math.round(dock.planned * 1000) / 10, p.planned);
  assert.equal(Math.round(dock.actual * 1000) / 10, p.actual);
  assert.equal(Math.round(E.earnedMonth(s, cost, '2026-11').actualPct * 1000) / 10, p.months[0].actual);
});

test('고친 달은 고친 값을 쓰고 자동 값을 곁에 남긴다', () => {
  const p = S.siteProgress([target()], TODAY);
  const lines = S.monthLines(p.months, [{ id: 'm1', ym: '2026-12', planned_pct: 80, actual_pct: 60, billing_amount: 200 }, { id: 'm0', ym: '2026-10', planned_pct: 1, actual_pct: 1, billing_amount: 0 }]);
  assert.deepEqual(lines.map(l => [l.ym, l.actual, l.editId]), [['2026-10', 1, 'm0'], ['2026-11', 40, null], ['2026-12', 60, 'm1'], ['2027-01', null, null]]);
  assert.equal(S.currentLine(lines).auto.actual, 55);
  assert.equal(S.currentLine(S.monthLines(p.months, [])).actual, 55);
});

test('4D: 완료 기록이 없으면 계획 끝이 지나도 다 된 것으로 보지 않는다', () => {
  const c = withLogs([{ log_date: '2026-11-22', progress: [row('C')] }, { log_date: '2026-12-26', progress: [row('K', 50)] }]).activities.find(a => a.code === 'C');
  assert.equal(c.plannedFinish.slice(0, 10), '2026-11-30');
  assert.equal(c.finish.slice(0, 10), '2027-01-05'); // 데이터 기준일 12-26 + 계획 10일
  // 계획 끝이 더 늦으면 계획대로
  const d = withLogs([{ log_date: '2026-12-26', progress: [row('D')] }]).activities.find(a => a.code === 'D');
  assert.equal(d.finish.slice(0, 10), '2027-01-19');
});

test('일보에 적을 작업: 그날 할 작업과, 계획일이 아니어도 안 끝난 다른 작업(완료한 것은 빠진다)', () => {
  const setup = { id: 's', name: '가람교' }, actual = T.dailyActuals(logs, 's');
  const open = T.openActivities(schedule, '2026-12-27', setup, actual);
  assert.deepEqual(open.filter(a => a.today).map(a => a.code), ['K']);
  assert.deepEqual(open.filter(a => !a.today).map(a => [a.code, a.late]), [['C', true], ['D', false]]);
  assert.deepEqual(T.activitiesOn(schedule, '2026-12-27', setup, actual).map(a => a.code), ['K']);
});

test('경간으로 나눈 작업: 확인할 작업에는 한 줄로 묶여 나온다', () => {
  const plan = { source: 'x', items: [{ id: 'S1', length: 30 }, { id: 'S2', length: 30 }, { id: 'S3', length: 40 }], acts: { C: ['S1', 'S2', 'S3'] } };
  const s = SPANS.expandSpans({ ...schedule, relations: [], activities: schedule.activities.map(a => ({ ...a, taskId: a.code, udfs: {} })) }, plan), codes = new Set(s.activities.map(a => a.code));
  const rows = [{ log_date: '2026-11-24', progress: [row('C#S1', undefined, 'done')] }];
  const spent = A.applyActuals(s, T.dailyToActuals(T.dailyActuals(rows, 's'), codes)).schedule;
  const r = S.siteProgress([target(spent, new Map([['F', 400], ['C#S1', 30], ['C#S2', 30], ['C#S3', 40], ['K', 300], ['D', 200]]))], TODAY);
  const gap = r.missing.filter(g => g.span);
  assert.equal(gap.length, 1); assert.equal(gap[0].span.of, 'C'); assert.match(gap[0].name, /기둥 S2~S3/); assert.equal(gap[0].weight, 70);
});
