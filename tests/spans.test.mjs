// 경간별로 나누기(사용자 12-29): 작업 하나 → 경간 작업, 경간 길이 표 읽기, 모델 부재 → 경간. 숫자·이름은 만든 값.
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
const V = compile('src/lib/sim45d/viewerLinks.ts'), T = compile('src/lib/sim45d/today.ts', { './viewerLinks': V, './spans': S });

const act = (code, name, s, f, extra = {}) => ({ taskId: code, code, name, wbsId: '1', taskType: 'TT_Task', status: 'TK_NotStart', durationDays: 100, remainingDays: 100, start: `${s} 08:00`, finish: `${f} 08:00`, plannedStart: `${s} 08:00`, plannedFinish: `${f} 08:00`, actualStart: null, actualFinish: null, udfs: {}, ...extra });
const schedule = {
  dataDate: null, projectName: '가람교', wbs: [{ id: '1', parentId: null, name: '가람교 상부공', code: 'U', path: 'U' }],
  activities: [act('M', '거더 제작(1)', '2026-01-01', '2026-02-01'), act('G', '거더 거치', '2026-02-01', '2026-05-12', { udfs: { 계약금액: 1000, 메모: 'x' } }), act('D', '공동구 설치', '2026-05-12', '2026-08-20'), act('X', '사재교', '2026-05-12', '2026-08-20')],
  relations: [{ pred: 'M', succ: 'G', type: 'FS', lagDays: 2 }, { pred: 'G', succ: 'D', type: 'FS', lagDays: 0 }, { pred: 'G', succ: 'X', type: 'SS', lagDays: 5 }],
};
const plan = { source: 'x', items: [{ id: 'S1', length: 20 }, { id: 'S2', length: 50 }, { id: 'S3', length: 40 }, { id: 'S4', length: 10 }], acts: { G: ['S2', 'S3', 'S4'], D: ['S1', 'S2', 'S3', 'S4'] } };

test('작업 하나를 경간 작업으로: 날짜는 번호 순으로 길이만큼, 기간·금액 합은 그대로, 앞뒤 관계는 첫·끝 경간에', () => {
  const s = S.expandSpans(schedule, plan), g = s.activities.filter(a => a.span?.of === 'G');
  assert.deepEqual(g.map(a => [a.code, a.name, a.span.length]), [['G#S2', '거더 거치 S2', 50], ['G#S3', '거더 거치 S3', 40], ['G#S4', '거더 거치 S4', 10]]);
  assert.equal(g[0].plannedStart, '2026-02-01 08:00'); assert.equal(g[0].plannedFinish, '2026-03-23 08:00');
  assert.equal(g[1].plannedStart, g[0].plannedFinish); assert.equal(g[2].plannedFinish, '2026-05-12 08:00');
  assert.equal(g.reduce((n, a) => n + a.durationDays, 0), 100);
  assert.equal(Math.round(g.reduce((n, a) => n + a.udfs.계약금액, 0)), 1000); assert.equal(g[0].udfs.메모, 'x');
  const rel = s.relations.map(r => `${r.pred}>${r.succ}:${r.type}`);
  for (const want of ['M>G#S2:FS', 'G#S4>D#S1:FS', 'G#S2>X:SS', 'G#S2>G#S3:FS', 'G#S3>G#S4:FS']) assert.ok(rel.includes(want), want);
  assert.equal(new Set(s.activities.map(a => a.taskId)).size, s.activities.length);
  assert.equal(S.expandSpans(schedule, null), schedule);
  assert.equal(S.expandSpans(schedule, { ...plan, acts: { 없는작업: ['S1', 'S2'] } }), schedule);
  // P6·모델로 내보낼 때는 원래 작업 하나로
  assert.deepEqual(S.p6Activities(s).map(a => [a.code, a.name, a.start, a.finish]), S.p6Activities(schedule).map(a => [a.code, a.name, a.start, a.finish]));
});

test('경간 코드와 범위 글', () => {
  assert.deepEqual([S.baseCode('A-1#S12'), S.baseCode('A-1'), S.spanIdOf('A-1#S12'), S.spanIdOf('A#1')], ['A-1', 'A-1', 'S12', null]);
  assert.equal(S.spanRange(['S5', 'S3', 'S4', 'S10', 'S7', 'S8']), 'S3~S5 · S7~S8 · S10');
});

test('산출서의 경간 길이 표: 번호가 되돌아가면 새 표, 내역의 거더 본수와 맞는 표만 쓴다', () => {
  const pg = (page, rows) => ({ page, cells: rows.map((t, i) => [80, 700 - i * 20, 60, t]) });
  const tables = S.parseSpanLengths([pg(5, ['받침 집계표', 'S1 L= 20.0 m', 'S2 L= 50.0 m', 'S3 L= 50.0 m']), pg(6, ['S4 L= 35.0 m']), pg(9, ['S1 L= 20.0 m', 'S2 L= 50.0 m', 'S3 L= 34.6 m', 'S4 L= 35.0 m'])]);
  assert.deepEqual(tables.map(t => [t.from, t.to, t.items.length]), [[5, 6, 4], [9, 9, 4]]);
  // 50m 3본 · 35m 6본 → 경간마다 3본인 두 번째 표(S2 한 곳, S3·S4 두 곳). 20m 는 거더가 아니다
  const hit = S.pickSpans(tables, new Map([[50, 3], [35, 6]]));
  assert.deepEqual(hit, { index: 1, perSpan: 3, girders: ['S2', 'S3', 'S4'] });
  assert.equal(S.pickSpans(tables, new Map([[50, 5], [35, 6]])), null);
  const p = S.buildSpanPlan({ tables, file: '산출서.pdf', need: new Map([[50, 3], [35, 6]]), activities: schedule.activities });
  assert.deepEqual(p.acts, { G: ['S2', 'S3', 'S4'], D: ['S1', 'S2', 'S3', 'S4'] }); assert.match(p.source, /9~9쪽/);
  // 이미 경간으로 나뉜 공정표는 건드리지 않는다
  assert.equal(S.buildSpanPlan({ tables, file: 'x', need: new Map([[50, 3], [35, 6]]), activities: [{ code: 'a', name: '거더 거치 S1~S2' }, { code: 'b', name: '거더 거치 S3~S4' }] }), null);
});

// 남북으로 40m 간격 교각. 말뚝 이름의 교각 번호가 하나씩 틀려도(P2 라고 적힌 P1 말뚝) 기둥 위치를 믿는다.
const obj = (id, label, center, extra = {}) => ({ id, ext: `e${id}`, ifcGuid: '', label, name: '', type: '', center, ...extra });
const objects = [
  obj(1, '상선_교대_A1', [0, 0]), obj(2, '상선_교각_P1', [0, 20]), obj(3, '상선_교각_P2', [0, 70]), obj(4, '상선_교각_P3', [0, 110]),
  obj(5, '상선_기초_P2', [0, 20]), obj(6, '상선_기초_P1', [0, 20]),
  obj(11, '상선_거더_S03', [2, 90]), obj(12, '', [2, 45], { name: 'WPC_50m' }), obj(13, '', [1, 10], { name: '받침' }), obj(14, '', undefined, { name: 'WPC_50m' }),
];
test('부재 → 경간: 이름에 있으면 그것, 없으면 교각 사이 위치로', () => {
  const m = S.objectSpans(objects);
  assert.deepEqual([m.get('11'), m.get('12'), m.get('13'), m.get('14')], [{ id: 'S3', by: 'name' }, { id: 'S2', by: 'place' }, { id: 'S1', by: 'place' }, undefined]);
});

test('저장한 연결을 경간 작업으로 옮기고, 맡지 않는 경간은 특수 경간 작업으로, 모르는 부재는 원작업에 남긴다', () => {
  const links = [11, 12, 13, 14, 2].map(id => ({ ext: `e${id}`, ifcGuid: '', code: id === 2 ? 'C' : 'G' }));
  const r = S.spanLinks(links, objects, plan, 'X');
  assert.deepEqual(r.links.map(l => l.code), ['G#S3', 'G#S2', 'X', 'G', 'C']); assert.equal(r.unknown, 1);
  assert.deepEqual(S.spanLinks(r.links, objects, plan, 'X').links.map(l => l.code), ['G#S3', 'G#S2', 'X', 'G', 'C']); // 다시 해도 같다
  assert.deepEqual(S.spanLinks(r.links.slice(0, 2), objects, null).links.map(l => l.code), ['G', 'G']); // 계획을 없애면 원작업
});

test('일보: 경간마다 완료를 적고, 화면·인쇄에는 한 줄로 묶는다. 펼치기 전에 원작업에 적은 실적도 이어진다', () => {
  const s = S.expandSpans(schedule, plan), done = code => ({ setup: 's', code, name: `상부공 거더 거치 ${S.spanIdOf(code) ?? ''}`.trim(), state: 'done', pct: 100 });
  const logs = [{ log_date: '2026-02-10', progress: [done('G#S2')] }, { log_date: '2026-02-20', progress: [done('G#S3'), { ...done('G#S4'), state: 'work', pct: 30 }] }];
  const actual = T.dailyActuals(logs, 's'), g = T.spanGroups(s, 's', actual).find(x => x.of === 'G');
  assert.equal(g.name, '가람교 상부공 거더 거치');
  assert.deepEqual(g.items.map(x => [x.id, x.done, x.pct]), [['S2', '2026-02-10', 100], ['S3', '2026-02-20', 100], ['S4', null, 30]]);
  assert.deepEqual(T.progressLines([done('G#S2'), done('G#S3'), logs[1].progress[1], { setup: 's', code: 'M', name: '제작', state: 'work', pct: 40 }]).map(x => [x.name, x.code, x.text]),
    [['상부공 거더 거치 S2~S3', 'G', '완료'], ['상부공 거더 거치 S4', 'G', '30%'], ['제작', 'M', '40%']]);
  const codes = new Set(s.activities.map(a => a.code));
  const old = T.dailyToActuals(T.dailyActuals([{ log_date: '2026-02-05', progress: [{ setup: 's', code: 'G', name: 'x', state: 'work', pct: 50 }] }, { log_date: '2026-02-10', progress: [done('G#S2')] }], 's'), codes);
  // 진도율 없이 시작만 적은 것은 경간으로 옮기지 않는다(어느 경간인지 모른다). 부재를 찾을 때는 원작업 코드 = 그 경간 모두
  assert.equal(T.dailyToActuals(T.dailyActuals([{ log_date: '2026-02-05', progress: [{ setup: 's', code: 'G', name: 'x', state: 'work' }] }], 's'), codes), null);
  assert.deepEqual(T.actEntries([{ ext: '', ifcGuid: 'a', code: 'G#S2' }, { ext: '', ifcGuid: 'b', code: 'G#S3' }, { ext: '', ifcGuid: 'c', code: 'M' }], ['G']).filter(e => e.startsWith('IfcGUID')), ['IfcGUID a', 'IfcGUID b']);
  assert.deepEqual([old.byCode.get('G#S2').finish, old.byCode.get('G#S3').marks[0].pct, old.byCode.has('G')], ['2026-02-10', 50, false]);
});
