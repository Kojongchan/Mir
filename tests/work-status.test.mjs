// 화면 배치 개편(D55): 기준일의 작업 상태 · 공정표 줄 접기 · 다리 띠 · 달마다 한 일. 이름·숫자는 만든 값.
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
const xer = compile('src/lib/p6/xer.ts'), cpm = compile('src/lib/p6/cpm.ts'), p6 = compile('src/lib/p6/schedule.ts', { './xer.js': xer, './cpm.js': cpm });
const L = compile('src/lib/sim45d/autolink.ts'), S = compile('src/lib/sim45d/spans.ts', { './autolink.js': L });
const E = compile('src/lib/sim45d/earned.ts', { '../p6/schedule': p6 });
const W = compile('src/lib/sim45d/workStatus.ts', { '../p6/schedule': p6, './earned': E, './spans': S, './autolink': L });
const B = compile('src/lib/sim45d/bridgeStrip.ts', { './autolink': L });

const V = compile('src/lib/sim45d/targetView.ts', { '../bimStrips': compile('src/lib/bimStrips.ts') });

const at = d => p6.parseXerDate(`${d} 00:00`);
const act = (code, name, s, f, extra = {}) => ({ taskId: code, code, name, wbsId: '1', wbsPath: '', taskType: 'TT_Task', status: '', durationDays: 30, remainingDays: 30, start: `${s} 08:00`, finish: `${f} 17:00`, plannedStart: `${s} 08:00`, plannedFinish: `${f} 17:00`, actualStart: null, actualFinish: null, totalFloatDays: 0, constraint: null, codes: {}, udfs: {}, ...extra });
const sched = (activities, wbs = [{ id: '1', parentId: null, code: 'U', name: '가람교', path: 'U' }], dataDate = null) => ({ projectId: '1', projectCode: '', projectName: '', dataDate, hoursPerDay: 8, wbs, activities, relations: [] });
const began = (s, f = null) => ({ actualStart: `${s} 08:00`, actualFinish: f && `${f} 17:00` });

test('상태는 기록으로: 끝 계획이 지났으면 일찍 시작했어도 늦음, 기록이 없으면 완료가 아니라 「기록 없음」', () => {
  const b = W.statusBook(sched([
    act('D', '끝난 것', '2026-01-01', '2026-01-31', began('2026-01-02', '2026-02-10')),
    act('L', '일찍 시작했지만 안 끝난 것', '2026-02-01', '2026-02-28', began('2026-01-20')),
    act('A', '늦게 시작했지만 기한 안', '2026-03-01', '2026-04-30', began('2026-03-10')),
    act('N', '기록이 없는 것', '2026-02-01', '2026-02-28'),
    act('F', '아직', '2026-06-01', '2026-06-30'),
    { ...act('M', '준공', '2026-06-30', '2026-06-30'), taskType: 'TT_FinMile' },
  ]), at('2026-04-01'));
  const s = d => Object.fromEntries(b.acts.map(a => [a.code, W.statusAt(b, a, at(d))]));
  assert.equal(b.acts.length, 5); // 이정표는 뺀다
  assert.deepEqual(s('2026-04-01'), { D: 'done', L: 'late', A: 'active', N: 'silent', F: 'future' });
  assert.equal(s('2026-02-28').L, 'active'); assert.equal(s('2026-03-01').L, 'late'); // 끝 계획 날까지는 진행
  assert.equal(s('2026-02-05').D, 'late'); assert.equal(s('2026-02-10').D, 'done'); // 그때는 아직 안 끝났다
  assert.equal(s('2026-03-05').A, 'future'); // 나중에 시작한 기록이 있으니 그날은 시작 전
  // 기록 뒤를 재생: 남은 작업은 계획대로, 기록이 빠진 작업은 그대로 「기록 없음」
  assert.deepEqual([s('2026-06-15').F, s('2026-07-15').F, s('2026-07-15').N], ['active', 'done', 'silent']);
  assert.deepEqual(W.statusCounts(b, at('2026-04-01')), { done: 1, active: 1, late: 1, silent: 1, future: 1 });
});

test('실적이 하나도 없는 공정표는 계획대로', () => {
  const b = W.statusBook(sched([act('A', '기초', '2026-01-01', '2026-01-31'), act('B', '교각', '2026-02-01', '2026-02-28')]), at('2026-12-01'));
  assert.equal(b.known, false);
  assert.deepEqual(b.acts.map(a => W.statusAt(b, a, at('2026-02-10'))), ['done', 'active']);
});

test('색: 급한 상태가 이기고, 완료는 진한 회색, 공정과 이어지지 않은 부재는 옅은 회색, 예정은 숨김', () => {
  const b = W.statusBook(sched([act('L', '늦음', '2026-02-01', '2026-02-28', began('2026-02-01')), act('D', '완료', '2026-01-01', '2026-01-31', began('2026-01-01', '2026-01-31')), act('F', '예정', '2026-06-01', '2026-06-30')]), at('2026-04-01'));
  const links = new Map([['L', [1]], ['D', [1, 2]], ['F', [2, 3]]]);
  const p = W.statusPaint(b, links, at('2026-04-01'), 6, true);
  assert.deepEqual([...p.paint.subarray(4, 8)], [...W.WORK_STATUS_RGB.late, 255]);
  assert.deepEqual(p.hidden, [2, 3]); // 2: 완료 + 예정 → 아직 끝난 부재가 아니다
  assert.deepEqual([...p.paint.subarray(20, 24)], [...W.MUTED_RGB, 255]);
  assert.deepEqual([...W.statusPaint(b, new Map([['D', [4]]]), at('2026-04-01'), 6, true).paint.subarray(16, 20)], [...W.WORK_STATUS_RGB.done, 255]);
});

test('지금·늦은 작업: 경간 작업은 상태가 같은 것끼리 한 줄, 늦음 먼저 · 다음 4주', () => {
  const plan = { source: 'x', items: ['S1', 'S2', 'S3', 'S4'].map(id => ({ id, length: 10 })), acts: { G: ['S1', 'S2', 'S3', 'S4'] } };
  const s = S.expandSpans(sched([act('G', '거더 거치', '2026-01-01', '2026-02-28'), act('A', '코핑', '2026-03-15', '2026-04-20', began('2026-03-16')), act('X', '슬래브', '2026-04-10', '2026-05-30'), act('Y', '난간', '2026-08-01', '2026-08-30')]), plan);
  s.activities = s.activities.map(a => (a.code === 'G#S1' ? { ...a, ...began('2026-01-02', '2026-01-20') } : /^G/.test(a.code) ? { ...a, ...began('2026-01-02') } : a));
  const b = W.statusBook(s, at('2026-04-01')), now = W.workRows(b, at('2026-04-01'), 'now');
  assert.deepEqual(now.map(r => [r.name, r.status, r.codes.length]), [['거더 거치 S2~S4', 'late', 3], ['코핑', 'active', 1]]);
  assert.deepEqual(now[0].parts, { done: 1, total: 4 });
  assert.deepEqual(W.workRows(b, at('2026-04-01'), 'soon').map(r => r.name), ['슬래브']);
  assert.equal(W.statusCounts(b, at('2026-04-01')).late, 1);
});

test('이름: 개소는 WBS 에서 가져와 앞에, 모두 함께 든 위 단계는 빼고 · 끝 괄호 숫자만 다른 작업은 한 줄', () => {
  const wbs = [{ id: '1', parentId: null, code: 'U', name: '가람교', path: 'U' }, { id: '2', parentId: '1', code: 'L', name: '하부공', path: 'U.L' }, { id: '3', parentId: '2', code: 'P2', name: 'P2', path: 'U.L.P2' }, { id: '4', parentId: '1', code: 'T', name: '상부공', path: 'U.T' }];
  const b = W.statusBook(sched([{ ...act('a', '기초', '2026-01-01', '2026-01-31', began('2026-01-01')), wbsId: '3' }, ...[1, 2, 3].map(i => ({ ...act(`g${i}`, `거더 제작(${i}/3)`, '2026-01-01', '2026-01-31'), wbsId: '4' }))], wbs), at('2026-04-01'));
  assert.deepEqual(W.workRows(b, at('2026-04-01'), 'now').map(r => [r.name, r.act.where, r.status]), [['P2 기초', '하부공 › P2', 'late'], ['거더 제작 3건', '상부공', 'silent']]);
});

test('다리 띠: 개소는 WBS·작업 이름에서, 경간은 이름의 범위까지, 빠진 교각도 자리를 둔다', () => {
  const wbs = [{ id: '1', parentId: null, code: 'U', name: '가람교', path: 'U' }, ...['A1', 'P1', 'P2', 'P4', 'A2'].map(p => ({ id: p, parentId: '1', code: p, name: p, path: `U.${p}` }))];
  const under = (p, code, name) => ({ ...act(code, name, '2026-01-01', '2026-01-31'), wbsId: p });
  const strip = B.bridgeStrip(sched([under('A1', 'a', '교대 A1 기초'), under('P1', 'b', 'P1 교각시공'), under('P1', 'c', 'P1 코핑시공'), under('P2', 'd', 'P2 기초'), under('P4', 'e', 'P4 교각시공'), under('A2', 'f', '교대 A2 벽체'),
    act('g', '거더 거치 S1~S3', '2026-02-01', '2026-02-20'), act('h', '하로교 S4,S5', '2026-02-01', '2026-02-20'), act('i', '공동구 S2', '2026-03-01', '2026-03-20'), act('j', '거더 제작', '2026-01-01', '2026-01-20')], wbs));
  assert.deepEqual(strip.supports, ['A1', 'P1', 'P2', 'P3', 'P4', 'A2']);
  assert.deepEqual(strip.spans, [1, 2, 3, 4, 5]);
  assert.deepEqual([strip.cells.get('P1|coping'), strip.cells.get('A1|found'), strip.cells.get('A2|pier'), strip.cells.get('S4|girder'), strip.cells.get('S2|deck'), strip.cells.get('P3|pier')], [['c'], ['a'], ['f'], ['h'], ['i'], undefined]);
  assert.deepEqual([1, 2, 5].map(n => B.spanSlot(strip, n)), [0, 1, 4]);
  const upper = B.bridgeStrip(sched([under('P1', 'b', 'P1 교각시공'), under('P2', 'c', 'P2 교각시공'), under('P4', 'd', 'P4 교각시공'), act('g', '거더 거치 S1~S5', '2026-02-01', '2026-02-20')], wbs));
  assert.deepEqual([upper.supports, upper.spans, B.spanSlot(upper, 5)], [['', 'P1', 'P2', 'P3', 'P4', ''], [1, 2, 3, 4, 5], 4]); // 교대가 없는 공정표
  assert.equal(B.bridgeStrip(sched([act('a', '터널 굴착', '2026-01-01', '2026-02-01')])), null);
});

test('달마다 한 일: 계획의 합은 전체, 실적은 기록된 만큼', () => {
  const s = sched([act('A', '기초', '2026-01-01', '2026-01-31', began('2026-01-05', '2026-02-10')), act('B', '교각', '2026-02-01', '2026-03-31', { ...began('2026-02-03'), marks: [{ date: '2026-03-10', pct: 40 }] })]);
  const range = { start: at('2026-01-01'), end: at('2026-03-31') + 86_399_999 }, m = E.monthlyWork(s, new Map([['A', 100], ['B', 200]]), range);
  assert.deepEqual(m.map(x => x.ym), ['2026-01', '2026-02', '2026-03']);
  assert.equal(Math.round(m.reduce((n, x) => n + x.plan, 0)), 300);
  assert.deepEqual(m.map(x => Math.round(x.actual)), [0, 100, 80]);
});

test('대상이 딱 잡히는 시점: 첫 교대 쪽 옆 위에서, 첫 교대가 화면 왼쪽 · 끝 교각까지 앞에', () => {
  // 북동으로 뻗은 1.2 km 다리(부재마다 30 m, 윗면 20 m). 첫 교대는 남서 끝.
  const box = (x, y) => [x - 5, y - 5, 0, x + 5, y + 5, 20], k = Math.SQRT1_2, along = d => box(1000 + d * k, 2000 + d * k);
  const boxes = Array.from({ length: 41 }, (_, i) => along(i * 30));
  for (const list of [boxes, [...boxes].reverse()]) {
    const v = V.targetView(list, along(0)), f = v.target.map((x, i) => x - v.eye[i]), right = [f[1], -f[0]], to = p => [(p[0] + p[3]) / 2 - v.eye[0], (p[1] + p[4]) / 2 - v.eye[1]];
    assert.ok(Math.abs(v.length - 1200) < 1); assert.ok(v.axis[0] > 0.7 && v.axis[1] > 0.7);
    const x = p => { const [a, b] = to(p); return (a * right[0] + b * right[1]) / (a * f[0] + b * f[1]); }; // 화면 가로(앞에 있으면 부호가 좌우)
    const ahead = p => { const [a, b] = to(p); return a * f[0] + b * f[1] > 0; };
    assert.ok(boxes.every(ahead)); assert.ok(x(along(0)) < 0 && x(along(1200)) > 0 && x(along(0)) < x(along(300)));
    assert.ok(v.eye[2] > 20 && v.eye[2] < 70);
  }
  assert.ok(V.targetView(boxes, along(1200)).axis[0] < 0); // 첫 교대가 반대 끝이면 거기서 본다
  assert.equal(V.targetView([box(0, 0)], null), null);
});
