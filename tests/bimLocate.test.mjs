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
const L = compile('src/lib/bimLocate.ts');
const H = compile('src/lib/bimHazard.ts');

// 가상의 모델 속성(철도공단 분류 모양): 교량 상·하선(교각 P1~P6 — 기초·교각·코핑, 상부 S2~S6), 터널 구간, 환기구.
function columns() {
  const strings = [], sid = new Map();
  const S = v => { if (!v) return -1; let i = sid.get(v); if (i === undefined) { i = strings.length; strings.push(v); sid.set(v, i); } return i; };
  const F = ['lv5', 'lv6', 'lv7', 'lv8', 'a1', 'cat', 'fam', 'type'];
  const ids = [], text = Object.fromEntries(F.map(f => [f, []]));
  let id = 100;
  const add = (o) => { ids.push(id++); for (const f of F) text[f].push(S(o[f] ?? '')); };
  for (const side of ['상선', '하선']) {
    for (let p = 1; p <= 6; p++) for (const part of ['기초', '교각', '코핑'])
      add({ lv5: `가람교(${side})`, lv6: '하부공', lv7: `P${p}`, lv8: `${part} P${p}`, a1: `${part} P${p}`, cat: '구조 기초' });
    for (let sp = 2; sp <= 6; sp++) {
      add({ lv5: `가람교(${side})`, lv6: '상부공', lv7: '상부공', lv8: 'WPC거치', a1: `${side}_거더_S${String(sp).padStart(2, '0')}`, cat: '구조 프레임' });
      add({ lv5: `가람교(${side})`, lv6: '상부공', lv7: '상부공', lv8: '공동구', a1: `${side}_상부슬래브_S${String(sp).padStart(2, '0')}`, cat: '구조 프레임' });
    }
    add({ lv5: `가람교(${side})`, lv6: '하부공', lv7: 'A1', lv8: '교대 A1', a1: '교대 A1' });
    add({ lv5: `가람교(${side})`, lv6: '하부공', lv7: 'A1', lv8: '교대 A1 말뚝', a1: '교대 A1 말뚝' });
  }
  for (const [sec, sta] of [[1, '41km608~41km708'], [2, '41km708~41km845']]) for (const a1 of ['PS-2_록볼트', 'PS-3_라이닝'])
    add({ lv5: '솔내터널', lv6: '본선터널', lv7: `NATM 단선(상) ${sec}구간(${sta})(100m/267m)`, lv8: a1.includes('라이닝') ? '라이닝시공' : '굴착 및 보조공법', a1 });
  add({ lv5: '솔내터널', lv6: '환기구 #15', lv7: '환기구 #15 집수정굴착', lv8: '환기구 #15 집수정굴착', a1: '환기구#15' });
  add({ lv5: '솔내터널', lv6: '환기구 #15', lv7: '환기구 #15 굴착', lv8: '환기구 #15 굴착', a1: '환기구#15' });
  return { ids, text, strings };
}
const index = L.buildLocIndex(columns());

test('번호·측점 읽기', () => {
  assert.deepEqual(L.parseLocation('가람교 P3~P5 코핑').codes.sort(), ['P3', 'P4', 'P5']);
  assert.deepEqual(L.parseLocation('교각 7번 철근').codes, ['P7']);
  assert.deepEqual(L.parseLocation('3~4번 교각').codes.sort(), ['P3', 'P4']);
  assert.deepEqual(L.parseLocation('PT-4 강지보 PA1-1').codes, []);
  assert.deepEqual(L.stationsIn('41+600~700'), [[41600, 41700]]);
  assert.deepEqual(L.stationsIn('42+900~000'), [[42900, 43000]]);
  assert.deepEqual(L.stationsIn('STA.41+650'), [[41630, 41670]]);
  assert.deepEqual(L.stationsIn('600m/2,202m L=100m'), []);
  assert.equal(L.compactCodes(['P5', 'P3', 'P4', 'A1', '#15']), 'P3~P5·A1·#15');
});

test('교각 번호 + 상·하선 + 부재 낱말', () => {
  const r = L.resolveLocation(index, '가람교 상선 P3~P5 코핑 거푸집 설치');
  assert.equal(r.ids.length, 3);
  assert.match(r.place, /가람교\(상선\).*P3~P5.*코핑/);
  assert.ok(r.twin.length > 0, '하선 같은 번호가 쌍둥이');
  const both = L.resolveLocation(index, '가람교 P3~P5 코핑');
  assert.equal(both.ids.length, 6);
  assert.deepEqual(both.alts.map(a => a.label).sort(), ['상선만', '하선만']);
});

test('위험·수칙 글(extra)은 번호·측점에만 — 「안전난간」이 부재로 잡히지 않는다', () => {
  const r = L.resolveLocation(index, '가람교 상선 P3~P5 코핑 거푸집 설치', '코핑 단부 안전난간 설치 후 작업');
  assert.equal(r.ids.length, 3);
  assert.ok(!r.deck.want);
  const only = L.resolveLocation(index, '거푸집 조립', 'P4 교각 상부 개구부 덮개 확인');
  assert.equal(only.ids.length, 6, '수칙에만 적힌 교각 번호도 찾는다(상·하선)');
});

test('교대 말뚝: 낱말을 모두 가진 묶음 먼저', () => {
  const r = L.resolveLocation(index, '가람교 하선 A1 교대 말뚝 두부 정리');
  assert.equal(r.ids.length, 1);
});

test('상부 작업(거더)은 교각 사이를 화면에서 고르게 넘긴다', () => {
  const r = L.resolveLocation(index, '가람교 상선 P3~P5 거더 거치');
  assert.equal(r.ids.length, 0);
  assert.ok(r.deck && r.deck.want && r.deck.ids.length === 5, '상선 거더 후보 5');
  assert.equal(Object.keys(r.deck.piers).length, 3);
});

test('측점·이름 낱말·못 찾음', () => {
  const t = L.resolveLocation(index, '솔내터널 41+600~700 라이닝');
  assert.equal(t.ids.length, 1);
  assert.ok(t.underground);
  const v = L.resolveLocation(index, '환기구 #15 집수정 굴착');
  assert.equal(v.ids.length, 1);
  assert.equal(L.resolveLocation(index, '오늘 TBM 자재 정리만 합니다'), null);
  const broad = L.resolveLocation(index, '가람교');
  assert.ok(broad.broad);
});

test('위험 표시: 종류별 한 번호, 현장 전체 위험은 빠짐', () => {
  const marks = H.placeHazards([
    { cat: 'fall', refs: ['a'] }, { cat: 'heat', refs: ['b'] }, { cat: 'falling', refs: ['c'] }, { cat: 'fall', refs: ['d'] }, { cat: 'equip', refs: ['e'] },
  ], { clusters: [[0, 0, 0, 4, 4, 12], [30, 0, 0, 34, 4, 12]], ground: 2 });
  assert.deepEqual(marks.map(m => [m.n, m.cat, m.shape]), [[1, 'fall', 'edge'], [2, 'falling', 'zone'], [3, 'equip', 'ring']]);
  assert.deepEqual(marks[0].refs, ['a', 'd']);
  assert.equal(marks[0].polys.length, 2, '교각마다 윗면 테두리');
  assert.equal(marks[1].polys[0][2], 2.6, '낙하물 구역은 바닥 조금 위');
  const box = H.marksBox([0, 0, 0, 34, 4, 12], marks);
  assert.ok(box[0] < 0 && box[4] > 4);
});

test('땅속: 장비 반경 원 대신 안쪽 번호, 화기 원은 그대로', () => {
  const marks = H.placeHazards([{ cat: 'tunnel', refs: ['a'] }, { cat: 'equip', refs: ['b'] }, { cat: 'fire', refs: ['c'] }],
    { clusters: [[0, 0, 0, 100, 10, 9]], ground: 0.3, underground: true });
  assert.deepEqual(marks.map(m => m.shape), ['pin', 'pin', 'ring']);
  assert.ok(marks[0].at[2] > 0 && marks[0].at[2] < 9, '잘라 낸 안쪽 높이');
  assert.notDeepEqual(marks[0].at, marks[1].at);
});
