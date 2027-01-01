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
    throw new Error(`unexpected import ${name}`);
  });
  return exports;
}
const xer = compile('src/lib/p6/xer.ts');
const cpm = compile('src/lib/p6/cpm.ts');
const p6 = compile('src/lib/p6/schedule.ts', { './xer.js': xer, './cpm.js': cpm });
const earned = compile('src/lib/sim45d/earned.ts', { '../p6/schedule': p6 });

// 2026-11-02 착수: 기초 A 30일(11/02~12/01), 교각 B 30일(12/02~12/31). 공종: 하부공(A·B).
const schedule = p6.readSchedule(p6.buildXer({
  project: { code: 'T', name: '시험', start: '2026-11-02' },
  wbs: [{ code: 'BR', name: '연제교' }, { code: 'SUB', name: '하부공', parent: 'BR' }, { code: 'SUP', name: '상부공', parent: 'BR' }],
  activities: [
    { code: 'A', name: '기초', wbs: 'SUB', durationDays: 30 },
    { code: 'B', name: '교각', wbs: 'SUB', durationDays: 30 },
    { code: 'C', name: '거더', wbs: 'SUP', durationDays: 30 },
  ],
  relations: [{ pred: 'A', succ: 'B' }, { pred: 'B', succ: 'C' }],
}));
const cost = new Map([['A', 100], ['B', 100], ['C', 200]]);

test('months, month end and previous month', () => {
  assert.equal(earned.prevMonth('2026-01'), '2025-12');
  assert.equal(new Date(earned.monthEnd('2026-02')).getDate(), 28);
  const r = { start: p6.parseXerDate('2026-11-02'), end: p6.parseXerDate('2027-01-30') };
  assert.deepEqual(earned.monthsOf(r), ['2026-11', '2026-12', '2027-01']);
});

test('no actual dates: progress follows the schedule (on-plan) and says so', () => {
  const m = earned.earnedMonth(schedule, cost, '2026-11');
  assert.equal(m.actualsKnown, false);
  assert.equal(m.weighted, true);
  assert.equal(m.total, 400);
  // 11월 말: A 29/30 쯤 → 계획 = 실적(계획대로 가정)
  assert.ok(m.plannedPct > 0.2 && m.plannedPct < 0.26, String(m.plannedPct));
  assert.ok(Math.abs(m.plannedPct - m.actualPct) < 1e-9);
  const sub = m.groups.find(g => g.group === '하부공');
  assert.equal(sub.contract, 200);
  assert.equal(sub.prev, 0);
  assert.ok(sub.current > 90 && sub.current <= 100);
  assert.equal(m.groups.find(g => g.group === '상부공').current, 0);
});

test('actual dates: only what is recorded counts — finished = 1, started = its recorded % (0 without one), not started = 0; billing = this month only', () => {
  const s = structuredClone(schedule);
  const a = s.activities.find(x => x.code === 'A'), b = s.activities.find(x => x.code === 'B');
  a.actualStart = '2026-11-02 08:00'; a.actualFinish = '2026-11-25 17:00';
  b.actualStart = '2026-12-10 08:00';
  const nov = earned.earnedMonth(s, cost, '2026-11');
  assert.equal(nov.actualsKnown, true);
  assert.equal(Math.round(nov.actualPct * 400), 100); // A 끝남
  // B 는 시작 기록만 있다: 얼마나 했는지 모르므로 0 (기간으로 어림잡지 않는다 — D47)
  assert.equal(earned.earnedMonth(s, cost, '2026-12').billing, 0);
  assert.equal(earned.isUnmeasured(b, earned.monthEnd('2026-12')), true);
  b.marks = [{ date: '2026-12-31', pct: 40 }];
  assert.equal(earned.isUnmeasured(b, earned.monthEnd('2026-12')), false);
  const dec = earned.earnedMonth(s, cost, '2026-12');
  assert.equal(Math.round(dec.billing), 40); // B 40 %
  assert.ok(dec.actualPct < dec.plannedPct, '늦게 시작한 B 때문에 실적 < 계획');
  const sub = dec.groups.find(g => g.group === '하부공');
  assert.equal(sub.prev, 100);
});

test('P6 in-progress activities carry the P6 % complete of the data date (duration or physical); a daily log goes on from it', () => {
  const doc = p6.buildXer({
    project: { code: 'T', name: '시험', start: '2026-11-02' }, wbs: [{ code: 'BR', name: '연제교' }],
    activities: [{ code: 'A', name: '기초', wbs: 'BR', durationDays: 10 }, { code: 'B', name: '교각', wbs: 'BR', durationDays: 10 }, { code: 'C', name: '코핑', wbs: 'BR', durationDays: 10 }],
    relations: [],
  });
  const text = xer.serializeXer(doc), again = xer.parseXer(text);
  const table = again.tables.find(t => t.name === 'TASK'), col = n => table.fields.indexOf(n);
  const set = (code, v) => { const r = table.rows.find(x => x[col('task_code')] === code); for (const [k, x] of Object.entries(v)) r[col(k)] = x; };
  const hours = table.rows[0][col('target_drtn_hr_cnt')];
  set('A', { act_start_date: '2026-11-02 08:00', remain_drtn_hr_cnt: String(Number(hours) * 0.3) });
  set('B', { act_start_date: '2026-11-02 08:00', complete_pct_type: 'CP_Phys', phys_complete_pct: '55' });
  set('C', { act_start_date: '2026-11-02 08:00' });
  const s = p6.readSchedule(again), day = s.dataDate.slice(0, 10), of = c => s.activities.find(a => a.code === c);
  assert.deepEqual(of('A').marks, [{ date: day, pct: 70, from: 'p6' }]);
  assert.equal(of('B').marks[0].pct, 55);
  assert.equal(of('C').marks, undefined);
  const acts = compile('src/lib/sim45d/modelActuals.ts', { './autolink.js': {}, './modelDates.js': {} });
  const r = acts.applyActuals(s, { byCode: new Map([['A', { start: '2026-11-02', finish: null, objects: 1, done: 0, marks: [{ date: '2099-01-01', pct: 90 }] }]]), dated: 1, linked: 1, latest: '2099-01-01' });
  assert.deepEqual(r.schedule.activities.find(a => a.code === 'A').marks.map(m => m.pct), [70, 90]);
});
