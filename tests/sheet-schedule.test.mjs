// 엑셀 공정표(4단계): P6 엑셀 · MS Project 엑셀 · 손으로 만든 표를 XER 과 같은 공정표로 읽는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import * as XLSX from 'xlsx';

function compile(file, modules = {}) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const exports = {};
  new Function('exports', 'require', code)(exports, name => { if (name in modules) return modules[name]; throw new Error(`unexpected import ${name}`); });
  return exports;
}
const xer = compile('src/lib/p6/xer.ts');
const cpm = compile('src/lib/p6/cpm.ts');
const p6 = compile('src/lib/p6/schedule.ts', { './xer.js': xer, './cpm.js': cpm });
const S = compile('src/lib/p6/sheet.ts', { './schedule.js': p6, './cpm.js': cpm, './xer.js': xer });
const E = { guard: compile('src/lib/excel/guard.ts'), parse: compile('src/lib/excel/parse.ts'), csv: compile('src/lib/excel/csv.ts') };
E.read = compile('src/lib/excel/readSheets.ts', { './guard.js': E.guard, './parse.js': E.parse, xlsx: XLSX });
const F = compile('src/lib/p6/sheetFile.ts', { './schedule.js': p6, './sheet.js': S, './xer.js': xer, '../excel/csv.js': E.csv, '../excel/readSheets.js': E.read });

const serial = ymd => Date.parse(`${ymd}T00:00:00Z`) / 86400000 + 25569;
const book = sheets => {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
};
const wbsNames = s => { const by = new Map(s.wbs.map(w => [w.id, w])); return id => { const o = []; for (let w = by.get(id); w?.parentId; w = by.get(w.parentId)) o.unshift(w.name); return o; }; };
const row = (s, name) => { const a = s.activities.find(x => x.name === name); assert.ok(a, name); return a; };

test('날짜 칸: 엑셀 값·한국식·영문식·달만 적힌 칸', () => {
  const d = (v, e) => S.sheetDate(v, e)?.date ?? null;
  assert.equal(d(serial('2026-01-05')), '2026-01-05');
  assert.equal(d(serial('2026-01-05') + 0.70833), '2026-01-05');
  assert.equal(d(20260105), '2026-01-05');
  assert.equal(d('2026년 1월 5일 월요일 오전 8:00'), '2026-01-05');
  assert.equal(d("'26. 1. 5(월)"), '2026-01-05');
  assert.equal(d('26-01-05'), '2026-01-05');
  assert.equal(d('1/5/2026'), '2026-01-05');
  assert.deepEqual(S.sheetDate('05-Jan-26 A'), { date: '2026-01-05', actual: true });
  assert.equal(d('05-1월-26'), '2026-01-05');
  assert.equal(d('2026.2', 'start'), '2026-02-01');
  assert.equal(d('2026년 2월', 'finish'), '2026-02-28');
  assert.equal(S.sheetDate(serial('2026-01-05') - 1462, 'start', true).date, '2026-01-05');
  for (const v of ['', null, 12, 30816, '착수 후', '2026-13-01', '2026-02-30', 5000.5]) assert.equal(d(v), null, String(v));
  assert.equal(S.sheetDays('5 일'), 5); assert.equal(S.sheetDays('3주'), 21); assert.equal(S.sheetDays('10 days?'), 10); assert.equal(S.sheetDays('미정'), null);
});

test('열의 뜻: 계획·실적을 가르고, 쓰면 안 되는 열은 비워 둔다', () => {
  const g = S.guessRole;
  assert.equal(g('계획 시작'), 'start'); assert.equal(g('실적 완료'), 'actualFinish'); assert.equal(g('act_start_date'), 'actualStart'); assert.equal(g('착공일'), 'start');
  assert.equal(g('공기(일)'), 'duration'); assert.equal(g('실적 공정률(%)'), 'pct'); assert.equal(g('선행 작업'), 'pred');
  for (const x of ['계획 공정률', '잔여기간', '총여유', '당초 시작', '비고', '자원 이름', '완료여부', '착공후 누계', '준공 금액', '단가', '2026년', '1']) assert.equal(g(x), null, x);
});

test('P6 엑셀 내보내기: TASK·TASKPRED 시트, 둘째 줄 제목은 건너뛰고 관계·실적을 읽는다', async () => {
  const bytes = book({
    USERDATA: [['user_data'], ['x']],
    TASKPRED: [['pred_task_id', 'task_id', 'pred_type', 'lag_hr_cnt'], ['Predecessor', 'Successor', 'Relationship Type', 'Lag(d)'], ['A1000', 'A1010', 'FS', 0], ['A1010', 'A1020', 'SS', 3]],
    TASK: [
      ['task_code', 'status_code', 'wbs_id', 'task_name', 'target_drtn_hr_cnt', 'start_date', 'end_date', 'act_start_date', 'act_end_date', 'total_float_hr_cnt'],
      ['Activity ID', 'Activity Status', 'WBS Code', 'Activity Name', 'Original Duration(d)', '(*)Start', '(*)Finish', 'Actual Start', 'Actual Finish', 'Total Float(d)'],
      ['A1000', 'Completed', 'P1.BR01.SUB', '말뚝', 10, serial('2026-01-05'), serial('2026-01-16'), serial('2026-01-05'), serial('2026-01-16'), 0],
      ['A1010', 'In Progress', 'P1.BR01.SUB', '기초', 8, serial('2026-01-19'), serial('2026-01-28'), serial('2026-01-19'), null, 0],
      ['A1020', 'Not Started', 'P1.BR01.SUP', '거더', 20, serial('2026-02-02'), serial('2026-02-27'), null, null, 5],
    ],
  });
  const { schedule: s, sheet, xer: out } = await F.readScheduleFile(bytes, '교량공정.xlsx');
  assert.equal(sheet.map.sheet, 'TASK');
  assert.deepEqual(s.activities.map(a => a.code), ['A1000', 'A1010', 'A1020']);
  assert.deepEqual(wbsNames(s)(row(s, '거더').wbsId), ['BR01', 'SUP']); // 앞의 프로젝트 코드(P1)는 뗀다
  assert.equal(row(s, '말뚝').actualFinish, '2026-01-16 17:00');
  assert.equal(row(s, '말뚝').status, 'TK_Complete');
  assert.equal(row(s, '기초').actualFinish, null);
  assert.equal(row(s, '기초').durationDays, 8);
  assert.deepEqual(s.relations, [{ pred: 'A1000', succ: 'A1010', type: 'FS', lagDays: 0 }, { pred: 'A1010', succ: 'A1020', type: 'SS', lagDays: 3 }]);
  // 만든 XER 을 다시 읽어도 같다(P6 로 넘길 파일)
  assert.deepEqual(p6.readSchedule(xer.parseXer(xer.decodeXer(out).text)).activities, s.activities);
});

test('MS Project 엑셀: 개요 수준으로 상위 공종, 줄 번호로 적힌 선행, 진도율은 기준일이 있어야 센다', async () => {
  const rows = [
    ['ID', '작업 이름', '기간', '시작 날짜', '완료 날짜', '선행 작업', '개요 수준', '완료율'],
    [1, '1공구', '40 일', '2026년 3월 2일 월요일', '2026년 4월 24일 금요일', null, 1, 0.3],
    [2, '하부공', '20 일', '2026년 3월 2일', '2026년 3월 27일', null, 2, 0.5],
    [3, '기초 타설', '10 일', '2026년 3월 2일', '2026년 3월 13일', null, 3, 1],
    [4, '기둥 타설', '10 일', '2026년 3월 16일', '2026년 3월 27일', '3FS+1 일', 3, 0.4],
    [5, '준공', '0 일', '2026년 4월 24일', '2026년 4월 24일', '4,2', 2, 0],
  ];
  const bytes = book({ 작업_표: rows });
  const a = await F.readScheduleFile(bytes, '공정표.xlsx');
  assert.deepEqual(a.schedule.activities.map(x => x.name), ['기초 타설', '기둥 타설', '준공']);
  assert.deepEqual(wbsNames(a.schedule)(row(a.schedule, '기둥 타설').wbsId), ['1공구', '하부공']);
  assert.equal(row(a.schedule, '기둥 타설').marks, undefined);
  assert.ok(a.sheet.notes.some(n => /기준일을 입력해야/.test(n)));
  assert.equal(row(a.schedule, '준공').taskType, 'TT_Mile');
  const c = n => row(a.schedule, n).code;
  assert.deepEqual(a.schedule.relations, [{ pred: c('기초 타설'), succ: c('기둥 타설'), type: 'FS', lagDays: 1 }, { pred: c('기둥 타설'), succ: c('준공'), type: 'FS', lagDays: 0 }]);
  assert.ok(a.sheet.notes.some(n => /선행 작업 1개/.test(n)));
  const b = await F.readScheduleFile(bytes, '공정표.xlsx', { ...a.sheet.map, dataDate: '2026-03-20' });
  assert.deepEqual(row(b.schedule, '기둥 타설').marks, [{ date: '2026-03-20', pct: 40, from: 'p6' }]);
  assert.equal(row(b.schedule, '기초 타설').actualFinish, '2026-03-13 17:00');
  assert.equal(b.schedule.dataDate, '2026-03-20 17:00');
});

test('손으로 만든 표: 위쪽 제목·기준일, 두 줄 제목(계획/실적), 병합된 공종 칸, 합계 줄', async () => {
  const bytes = book({
    표지: [['공사 예정공정표']],
    세부공정: [
      ['○○교 세부공정표'], [null, null, null, null, null, null, '기준일', '2026.4.30'], [],
      ['대공종', '중공종', '작업명', '공기', '계획', null, '실적', null, '진도율'],
      [null, null, null, null, '시작', '완료', '시작', '완료', null],
      ['하부공', '기초공', '말뚝\n시공', 20, serial('2026-04-01'), serial('2026-04-20'), serial('2026-04-02'), serial('2026-04-22'), '100%'],
      [null, null, '기초 콘크리트', 12, serial('2026-04-21'), serial('2026-05-02'), serial('2026-04-23'), null, '50%'],
      [null, '구체공', '기둥', 15, serial('2026-05-03'), serial('2026-05-17'), null, null, null],
      ['상부공', null, null, 10, serial('2026-06-01'), serial('2026-06-10'), null, null, null], // 묶음 줄
      [null, null, '거더 거치', 10, serial('2026-06-01'), serial('2026-06-10'), null, null, null],
      ['합계', null, null, 57, serial('2026-04-01'), serial('2026-06-10'), null, null, null],
    ],
  });
  const { schedule: s, sheet } = await F.readScheduleFile(bytes, '세부공정표.xlsx');
  assert.equal(sheet.map.sheet, '세부공정');
  assert.equal(sheet.map.headerRows, 2);
  assert.equal(sheet.fileDate, '2026-04-30');
  assert.deepEqual(sheet.map.groups, ['대공종', '중공종']);
  assert.deepEqual(s.activities.map(a => a.name), ['말뚝 시공', '기초 콘크리트', '기둥', '거더 거치']);
  assert.deepEqual(s.activities.map(a => wbsNames(s)(a.wbsId).join('/')), ['하부공/기초공', '하부공/기초공', '하부공/구체공', '상부공']);
  assert.equal(row(s, '말뚝 시공').actualStart, '2026-04-02 08:00');
  assert.deepEqual(row(s, '기초 콘크리트').marks, [{ date: '2026-04-30', pct: 50, from: 'p6' }]);
  assert.equal(row(s, '기둥').status, 'TK_NotStart');
  // 작업 번호가 없는 표: 줄이 늘어도 같은 작업은 같은 번호
  const codes = Object.fromEntries(s.activities.map(a => [a.name, a.code]));
  assert.equal(new Set(Object.values(codes)).size, 4);
  const wb = XLSX.read(bytes, { type: 'array' });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets['세부공정'], { header: 1, defval: null });
  rows.splice(7, 0, [null, null, '양생', 3, serial('2026-05-03'), serial('2026-05-05'), null, null, null]);
  const again = await F.readScheduleFile(book({ 세부공정: rows }), '세부공정표_v2.xlsx', sheet.map);
  for (const [n, c] of Object.entries(codes)) assert.equal(row(again.schedule, n).code, c, n);
});

test('날짜 없는 제목 줄·들여쓰기·「시작 ~ 완료」 한 칸·CP949 CSV', async () => {
  const run = async (rows, name = 'a.xlsx') => (await F.readScheduleFile(book({ 공정: rows }), name)).schedule;
  const h = await run([
    ['공정명', '착수일', '완료일'], ['1공구'], ['토공'], ['흙깎기', '26.03.01', '26.03.20'], ['흙쌓기', '26.03.21', '26.04.10'],
    ['배수공'], ['측구', '26.04.01', '26.04.15'], ['2공구'], ['토공'], ['발파', '26.05.01', '26.05.10'],
  ]);
  assert.deepEqual(h.activities.map(a => wbsNames(h)(a.wbsId).join('/')), ['1공구/토공', '1공구/토공', '1공구/배수공', '2공구/토공']);
  const ind = await run([
    ['작업명', '시작', '종료'], ['상부공', '2026-03-01', '2026-04-30'], ['  거더 제작', '2026-03-01', '2026-03-31'], ['  거더 거치', '2026-04-01', '2026-04-30'], ['포장', '2026-05-01', '2026-05-10'],
  ]);
  assert.deepEqual(ind.activities.map(a => [a.name, wbsNames(ind)(a.wbsId).join('/')]), [['거더 제작', '상부공'], ['거더 거치', '상부공'], ['포장', '공정']]);
  // 잘못 들어간 빈칸 하나에 속지 않는다
  const stray = await run([['작업명', '시작', '종료'], ['가', '2026-03-01', '2026-03-02'], [' 나', '2026-03-03', '2026-03-04'], ['다', '2026-03-05', '2026-03-06'], ['라', '2026-03-05', '2026-03-06'], ['마', '2026-03-05', '2026-03-06']]);
  assert.equal(stray.activities.length, 5);
  const per = await run([['구분', '세부공종', '공사기간'], ['가시설', '파일 항타', '2026.1.5 ~ 2026.2.10'], [null, '띠장', '2026.2.11 ~ 2026.2.20']]);
  assert.deepEqual(per.activities.map(a => [a.name, a.start.slice(0, 10), a.finish.slice(0, 10), a.durationDays]), [['파일 항타', '2026-01-05', '2026-02-10', 37], ['띠장', '2026-02-11', '2026-02-20', 10]]);
  const csv = xer.encodeCp949('작업ID,작업명,시작일,완료일\r\n001,"기초, 타설",2026-01-05,2026-01-09\r\n002,기둥,2026-01-10,2026-01-19\r\n');
  const c = (await F.readScheduleFile(csv, '공정.csv')).schedule;
  assert.deepEqual(c.activities.map(a => [a.code, a.name]), [['001', '기초, 타설'], ['002', '기둥']]);
});

test('못 읽는 표는 까닭을 말하고, 사람이 고친 열 맞춤을 따른다', async () => {
  await assert.rejects(F.readScheduleFile(book({ 내역: [['품명', '수량'], ['철근', 3]] }), '내역.xlsx'), /읽지 못했습니다/);
  await assert.rejects(F.readScheduleFile(new Uint8Array(), 'a.pdf'), /형식/);
  const grids = await F.sheetGrids(book({ 표: [['이름표', '첫날', '끝날', '기타'], ['가', '2026-01-01', '2026-01-03', ''], ['나', '2026-01-04', '2026-01-05', '']] }), 'a.xlsx');
  const bad = S.readSheet(grids, 'a');
  assert.match(bad.problem, /작업명/);
  const ok = S.readSheet(grids, 'a', { ...bad.map, cols: { name: '이름표', start: '첫날', finish: '끝날' } });
  assert.equal(ok.problem, null);
  assert.deepEqual(ok.schedule.activities.map(a => a.name), ['가', '나']);
});

test('P6 엑셀(노선 전체에서 내보낸 것): 완료 상태는 적힌 날짜가 실적, 같은 시각이면 마일스톤, WBS 이름 열이 있으면 이름으로', async () => {
  const s0 = serial('2026-03-02') + 8 / 24, f0 = serial('2026-03-10') + 17 / 24;
  const rows = names => [
    ['task_code', 'status_code', 'wbs_id', ...(names ? ['wbs_name'] : []), 'task_name', 'start_date', 'end_date'],
    ['Activity ID', 'Activity Status', 'WBS Code', ...(names ? ['WBS Name'] : []), 'Activity Name', '(*)Start', '(*)Finish'],
    ['A1', 'Completed', '700.31.C5.C', ...(names ? ['가람교'] : []), '용지 인수', s0, s0],
    ['A2', 'Completed', '700.31.C5.C', ...(names ? ['가람교'] : []), '기초', s0, f0],
    ['A3', 'Not Started', '700.31.C5.F', ...(names ? ['나래터널'] : []), '굴착', s0, f0],
    ['A4', 'Not Started', '700.31.C5.F', ...(names ? ['나래터널'] : []), '개통', null, f0],
  ];
  const { schedule: s, sheet } = await F.readScheduleFile(book({ TASK: rows(false) }), '전체.xlsx');
  assert.deepEqual([row(s, '용지 인수').taskType, row(s, '용지 인수').actualFinish], ['TT_Mile', '2026-03-02 17:00']);
  assert.deepEqual([row(s, '기초').actualStart, row(s, '기초').actualFinish], ['2026-03-02 08:00', '2026-03-10 17:00']);
  assert.deepEqual([row(s, '굴착').actualStart, row(s, '개통').taskType], [null, 'TT_FinMile']);
  assert.equal(row(s, '기초').wbsPath, '31.C5.C'); // 프로젝트 코드(700)를 떼어 XER 과 같은 경로
  assert.ok(sheet.notes.some(n => /WBS Name/.test(n)));
  const named = await F.readScheduleFile(book({ TASK: rows(true) }), '전체.xlsx');
  assert.deepEqual(wbsNames(named.schedule)(row(named.schedule, '굴착').wbsId), ['31', 'C5', '나래터널']);
  assert.ok(!named.sheet.notes.some(n => /WBS Name/.test(n)));
});

test('이 대상의 범위: 고른 WBS 아래 작업과 그 안의 관계만, 없는 범위면 전체로 대신하지 않고 까닭을 말한다', async () => {
  const draft = {
    project: { code: 'LINE', name: '노선 전체', start: '2026-01-01' },
    wbs: [{ code: 'L', short: '21', name: '용지' }, { code: 'L1', short: 'C', name: '가람교(상선)', parent: 'L' }, { code: 'N', short: '31', name: '노반' }, { code: 'N5', short: 'C5', name: '5공구', parent: 'N' },
      { code: 'N5C', short: 'C', name: '가람교(상선)', parent: 'N5' }, { code: 'N5F', short: 'F', name: '나래터널', parent: 'N5' }],
    activities: [['L1', '매수'], ['N5C', '기초'], ['N5C', '기둥'], ['N5C', '거더'], ['N5F', '굴착']].map(([wbs, name], i) => ({ code: `T${i}`, name, wbs, durationDays: 5, udfs: { 금액: i } })),
    relations: [{ pred: 'T0', succ: 'T1' }, { pred: 'T1', succ: 'T2' }, { pred: 'T3', succ: 'T4' }],
  };
  const bytes = xer.encodeXer(xer.serializeXer(p6.buildXer(draft)), 'cp949');
  const one = await F.readScheduleFile(bytes, '노선.xer', null, ['31.C5.C']);
  assert.deepEqual(one.schedule.activities.map(a => a.name), ['기초', '기둥', '거더']);
  assert.deepEqual(one.schedule.relations.map(r => `${r.pred}>${r.succ}`), ['T1>T2']);
  assert.deepEqual([one.total, one.missed], [5, []]);
  assert.equal(one.schedule.activities[2].udfs['금액'], 3);
  assert.deepEqual(wbsNames(one.schedule)(one.schedule.activities[0].wbsId), ['노반', '5공구', '가람교(상선)']);
  assert.deepEqual(p6.readSchedule(xer.parseXer(xer.decodeXer(one.xer).text)).activities, one.schedule.activities); // 4D 가 여는 파일도 같은 범위
  const two = await F.readScheduleFile(bytes, '노선.xer', null, ['31.C5.F', '없음']);
  assert.deepEqual([two.schedule.activities.length, two.missed], [1, ['없음']]);
  await assert.rejects(F.readScheduleFile(bytes, '노선.xer', null, ['없음']), /범위/);
  assert.equal((await F.readScheduleFile(bytes, '노선.xer')).xer, bytes); // 범위가 없으면 원본 그대로
  // 이름으로 추천·찾기
  const W = compile('src/lib/sim45d/wbsScope.ts');
  const nodes = W.scopeNodes((await F.readScheduleFile(bytes, '노선.xer')).schedule);
  assert.deepEqual(W.suggestScope(nodes, '가람교 상선').map(n => n.path), ['31.C5.C', '21.C']);
  assert.deepEqual(W.searchScope(nodes, '5공구 나래').map(n => n.names.join('>')), ['노반>5공구>나래터널']);
  assert.deepEqual(W.searchScope(nodes, '31.C5.F').map(n => n.path), ['31.C5.F']);
  assert.deepEqual(W.searchScope(nodes, ' '), []);
});
