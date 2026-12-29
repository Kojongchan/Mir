import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function compile(file) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function('exports', 'require', code)(exports, () => ({}));
  return exports;
}
const { ModelTree } = compile('src/viewer/ModelTree.ts');
const { StructureTree, NO_STRUCTURE, tidyLevel } = compile('src/viewer/StructureTree.ts');

// 가상의 통합모델(실제 현장 이름 아님). 1 통합 → 2 교량.nwc(범주 3 → 부재 4~8, 형상 9), 10 터널.nwc(부재 11~14 + 선 15), 16 지형.fbx(17), 18·20 교량2.rvt/.nwc(중복)
const nodes = [
  [1, 0, '통합.nwd'], [2, 1, '교량.nwc'], [3, 2, '구조 기둥'], [4, 3, '기둥_P1'], [5, 3, '기초_P1'], [6, 3, '기둥_P2'], [7, 3, '받침'], [8, 3, '받침'], [9, 4, '콘크리트'],
  [10, 1, '터널.nwc'], [11, 10, '부품'], [12, 10, '부품'], [13, 10, '부품'], [14, 10, '부품'], [15, 10, '선'], [16, 1, '지형.fbx'], [17, 16, '면'],
  [18, 1, '교량2.rvt'], [19, 18, '기둥_P9'], [20, 1, '교량2.nwc'], [21, 20, '기둥_P9'],
];
const n = 22, data = { v: 1, n, parent: Array(n).fill(0), name: Array(n).fill(''), type: Array(n).fill(0), types: [''] };
for (const [id, p, name] of nodes) { data.parent[id] = p; data.name[id] = name; }
const props = [ // id, lv5, lv6, lv7, lv8, a1
  [4, '가람교', '하부공', 'P1', '기둥 P1', '기둥 P1'], [5, '가람교', '하부공', 'P1', '기초 P1', '기초 P1'], [6, '가람교', '하부공', 'P10', '기둥 P10', '기둥 P10'],
  [7, '가람교', '상부공', '상부공', '교량받침', '교량받침'], [8, '가람교', '상부공', '상부공', '교량받침', '교량받침'],
  [11, '나래터널', '본선', '1구간(100m)', '굴착', '강지보'], [12, '나래터널', '본선', '1구간(100m)', '굴착', '강지보'], [13, '나래터널', '본선', '', '', '갱문'],
  [14, '나래터널', '환기구 #1\n환기구 #1', '', '', ''], [19, '가람교', '하부공', 'P9', '기둥 P9', '기둥 P9'], [21, '가람교', '하부공', 'P2', '기둥 P2', '기둥 P2'],
];
const strings = [], at = s => { if (!s) return -1; let i = strings.indexOf(s); if (i < 0) i = strings.push(s) - 1; return i; };
const columns = { ids: Int32Array.from(props, p => p[0]), text: Object.fromEntries(['lv5', 'lv6', 'lv7', 'lv8', 'a1'].map((k, j) => [k, Int32Array.from(props, p => at(p[j + 1]))])), strings };
const tree = new ModelTree(data), s = new StructureTree(tree, columns);
const names = ids => [...ids].map(id => s.name(id));
const find = (...path) => { let kids = s.roots, cur = 0; for (const x of path) { cur = [...kids].find(id => s.name(id) === x); assert.ok(cur, `${x} 없음: ${names(kids)}`); kids = s.children(cur); } return cur; };

test('구조물 › 부위 › 구간 › 부재: 같은 이름 단계는 줄이고, 하나뿐인 이름은 부재로, 번호는 숫자 순서', () => {
  assert.deepEqual(names(s.roots), ['가람교', '나래터널', NO_STRUCTURE]);
  assert.deepEqual(names(s.children(find('가람교', '하부공'))), ['P1', 'P2', 'P10']);
  assert.deepEqual([...s.children(find('가람교', '하부공', 'P1'))], [4, 5]); // 「기둥 P1」·「기초 P1」이 바로 부재
  assert.deepEqual(names(s.children(find('가람교', '하부공', 'P1'))), ['기둥 P1', '기초 P1']);
  assert.deepEqual([...s.children(find('가람교', '상부공', '교량받침'))], [7, 8]); // 상부공 › 상부공 은 한 번
  assert.equal(s.count(find('가람교')), 6);
  assert.equal(s.placed, 10); // 중복 파일(.rvt) 쪽 19 는 빠진다
});

test('구간이 없는 부재는 「구간 정보 없음」에, 두 줄로 겹친 값은 한 번만', () => {
  assert.deepEqual(names(s.children(find('나래터널', '본선'))).sort(), ['1구간(100m)', '구간 정보 없음'].sort());
  assert.equal(tidyLevel('환기구 #1\r\n환기구#1'), '환기구 #1');
  // 부위까지만 있는 부재 하나 → 그 부위 이름의 부재
  assert.equal(s.name(14), '환기구 #1');
});

test('속성이 없는 것도 빠지지 않는다: 파일 전체는 파일로, 일부면 「나머지」로 — 모든 객체가 꼭 한 번', () => {
  assert.deepEqual(names(s.children(find(NO_STRUCTURE))), ['터널.nwc — 나머지', '지형.fbx']);
  assert.deepEqual([...s.members(find(NO_STRUCTURE, '터널.nwc — 나머지'))], [15]);
  const seen = s.roots.flatMap(r => s.members(r)).flatMap(id => tree.subtree(id));
  assert.equal(new Set(seen).size, seen.length);
  for (let id = 1; id < n; id++) if (!tree.childCount(id) && !tree.isExcluded(id)) assert.ok(seen.includes(id), `${id} 빠짐`);
});

test('3D 에서 고른 형상 → 구조물부터 그 형상까지의 길과 위치 이름', () => {
  assert.deepEqual(names(s.path(9)), ['가람교', '하부공', 'P1', '기둥 P1', '콘크리트']);
  assert.equal(s.place(9), '가람교 › 하부공 › P1');
  assert.deepEqual(s.path(1), []);  // 통합모델 뿌리는 이 트리에 없다
  assert.deepEqual(s.path(3), []);  // 부재 위의 범주도 없다
});

test('묶음 숨기기: 적은 가지로 줄여도 같은 것을 숨기고, 일부·전부를 구분한다', () => {
  const bridge = s.members(find('가람교', '하부공')).concat(s.members(find('가람교', '상부공')));
  const small = tree.compress(bridge);
  assert.deepEqual(small.sort((a, b) => a - b), [2, 20]); // 두 파일 통째
  const counts = s.hiddenCounts(new Set(tree.compress(s.members(find('가람교', '하부공', 'P1')))));
  assert.equal(s.stateOf(find('가람교', '하부공', 'P1'), counts), 'hidden');
  assert.equal(s.stateOf(find('가람교'), counts), 'part');
  assert.equal(s.stateOf(find('나래터널'), counts), 'shown');
  assert.equal(s.hiddenCounts(new Set()), null);
});

test('통째로 숨긴 것에서 한 부재만 다시 보이기: 나머지는 숨긴 채로', () => {
  const next = tree.revealIn(new Set([2]), [5]);
  const gone = new Set([...next].flatMap(id => tree.subtree(id)));
  assert.deepEqual([4, 5, 6, 7, 8, 9].filter(id => gone.has(id)), [4, 6, 7, 8, 9]);
  assert.deepEqual([...tree.revealIn(new Set([5, 7]), [5])], [7]);
});

test('구조물 속성이 없는 모델은 구조물 순으로 볼 것이 없다', () => {
  const none = new StructureTree(tree, { ids: [4, 5], text: Object.fromEntries(['lv5', 'lv6', 'lv7', 'lv8', 'a1'].map(k => [k, [-1, -1]])), strings: [] });
  assert.equal(none.placed, 0);
  assert.deepEqual(none.roots, []);
});
