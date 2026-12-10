import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { duplicateFileObjects } from '../scripts/duplicate-files.mjs';

const code = ts.transpileModule(fs.readFileSync('src/viewer/ModelTree.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const mod = {};
new Function('exports', code)(mod);
const { ModelTree } = mod;

// 1 Model.nwd ─ 2 전철주.rvt ─ 5 선 ─ 6 형상
//            ├ 3 전철주.NWC ─ 7 선
//            ├ 4 교량.rvt(짝 없음) ─ 8 교각
//            └ 9 터널 ─ 10 a.rvt, 11 a.nwc (아래 단계에서도)
const tree = { v: 1, n: 12, parent: [0, 0, 1, 1, 1, 2, 5, 3, 4, 1, 9, 9],
  name: ['', 'Model.nwd', '연제교 전철주.rvt', '연제교 전철주.NWC', '교량.rvt', '선', '형상', '선', '교각', '터널', 'a.rvt', 'a.nwc'],
  type: new Array(12).fill(0), types: [''] };

test('the .rvt beside a .nwc of the same name goes, with everything under it', () => {
  const r = duplicateFileObjects(tree);
  assert.deepEqual(r.files.sort(), ['a.rvt', '연제교 전철주.rvt']);
  assert.deepEqual([...r.ids].sort((a, b) => a - b), [2, 5, 6, 10]);
});

test('the tile build and the viewer leave out the same objects', () => {
  const viewer = new ModelTree(tree), build = duplicateFileObjects(tree);
  assert.deepEqual(viewer.excludedIds(), [...build.ids].sort((a, b) => a - b));
  assert.deepEqual([...viewer.excludedFiles].sort(), [...build.files].sort());
});

test('a tree without such pairs, or no tree, leaves out nothing', () => {
  assert.equal(duplicateFileObjects({ n: 3, parent: [0, 0, 1], name: ['', 'a.rvt', 'b'] }).ids.size, 0);
  assert.equal(duplicateFileObjects(null).ids.size, 0);
});
