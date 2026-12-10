import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const code = ts.transpileModule(fs.readFileSync('src/viewer/ModelTree.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const mod = {};
new Function('exports', code)(mod);
const { ModelTree } = mod;

// 1 Model.nwd ─ 2 교량.nwc ─ 4 교각 P3, 5 교각 P4
//            └ 3 터널.nwc ─ 6 라이닝
const data = { v: 1, n: 7, parent: [0, 0, 1, 1, 2, 2, 3], name: ['', 'Model.nwd', '교량.nwc', '터널.nwc', '교각 P3', '교각 P4', '라이닝'],
  type: [0, 0, 0, 0, 1, 1, 2], types: ['', 'Structural Columns', 'Walls'] };

test('children, paths and subtrees follow the parent array', () => {
  const tree = new ModelTree(data);
  assert.deepEqual(tree.roots, [1]);
  assert.deepEqual(Array.from(tree.children(1)), [2, 3]);
  assert.equal(tree.childCount(2), 2);
  assert.deepEqual(tree.path(5), [1, 2, 5]);
  assert.deepEqual(tree.subtree(2), [2, 4, 5]);
  assert.equal(tree.type(4), 'Structural Columns');
});

test('search matches every term against name or type, case-insensitively', () => {
  const tree = new ModelTree(data);
  assert.deepEqual(tree.search('교각').ids, [4, 5]);
  assert.deepEqual(tree.search('교각 p4').ids, [5]);
  assert.deepEqual(tree.search('walls').ids, [6]);
  const limited = tree.search('nwc', 1);
  assert.equal(limited.total, 2);
  assert.deepEqual(limited.ids, [2]);
});

test('invalid parent links become roots instead of cycles', () => {
  const tree = new ModelTree({ ...data, parent: [0, 0, 1, 1, 2, 99, 6] });
  assert.ok(tree.roots.includes(5));
  assert.deepEqual(tree.path(6), [6]);
});

test('showing only some objects hides the fewest branches off their paths', () => {
  const tree = new ModelTree(data);
  assert.deepEqual(tree.hideAllBut([5]).sort(), [3, 4]); // the other pier and the whole tunnel file
  assert.deepEqual(tree.hideAllBut([2]), [3]); // a kept branch keeps everything under it
  assert.deepEqual(tree.hideAllBut([4, 5, 6]).sort(), []);
  assert.deepEqual(tree.hideAllBut([1, 4]), []); // an ancestor kept: its whole subtree shows
  assert.deepEqual(tree.hideAllBut([]), [1]);
  assert.deepEqual(tree.hideAllBut([0, 99]), [1]); // ids outside the tree are ignored
});

test('showing only one object of a file with 300 k objects does not overflow the stack', () => {
  const n = 300_002;
  const parent = new Array(n).fill(1); parent[0] = 0; parent[1] = 0;
  const tree = new ModelTree({ v: 1, n, parent, name: new Array(n).fill('x'), type: new Array(n).fill(0), types: [''] });
  const hidden = tree.hideAllBut([5]);
  assert.equal(hidden.length, n - 3); // every sibling of 5 under the one file
  assert.ok(!hidden.includes(5) && !hidden.includes(1));
});

// 1 Model.nwd ─ 2 전철주.rvt ─ 5 선 ─ 6 형상
//            ├ 3 전철주.nwc ─ 7 선
//            └ 4 교량.rvt(짝 없음) ─ 8 교각
test('a .rvt beside a .nwc of the same name is excluded; a lone .rvt is kept', () => {
  const dup = { v: 1, n: 9, parent: [0, 0, 1, 1, 1, 2, 5, 3, 4],
    name: ['', 'Model.nwd', '연제교 전철주.rvt', '연제교 전철주.NWC', '교량.rvt', '선', '형상', '선', '교각'], type: new Array(9).fill(0), types: [''] };
  const tree = new ModelTree(dup);
  assert.deepEqual(tree.excludedFiles, ['연제교 전철주.rvt']);
  assert.equal(tree.excludedCount, 3);
  assert.deepEqual(tree.excludedIds(), [2, 5, 6]);
  assert.ok(tree.isExcluded(6) && !tree.isExcluded(7) && !tree.isExcluded(8));
  assert.deepEqual(Array.from(tree.children(1)), [3, 4]);
  assert.deepEqual(tree.search('선').ids, [7]);
});

test('a tree without duplicate files excludes nothing', () => {
  const tree = new ModelTree(data);
  assert.equal(tree.excludedCount, 0);
  assert.deepEqual(tree.excludedIds(), []);
  assert.deepEqual(tree.excludedFiles, []);
});
