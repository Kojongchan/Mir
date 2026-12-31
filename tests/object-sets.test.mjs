// 저장 묶음(D50): 「찾는 방법」으로 저장해 모델이 바뀌어도 다시 찾는다.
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
const { StructureTree } = compile('src/viewer/StructureTree.ts');
const O = compile('src/lib/objectSets.ts');

/** 가상의 모델: 이름·부모 + 구조물 속성. ext: 객체 → GlobalId. */
function model(nodes, props) {
  const n = Math.max(...nodes.map(x => x[0])) + 1, data = { v: 1, n, parent: Array(n).fill(0), name: Array(n).fill(''), type: Array(n).fill(0), types: [''] };
  for (const [id, p, name] of nodes) { data.parent[id] = p; data.name[id] = name; }
  const strings = [], at = s => { if (!s) return -1; let i = strings.indexOf(s); if (i < 0) i = strings.push(s) - 1; return i; };
  const tree = new ModelTree(data);
  const structure = new StructureTree(tree, { ids: Int32Array.from(props, p => p[0]), text: Object.fromEntries(['lv5', 'lv6', 'lv7', 'lv8', 'a1'].map((k, j) => [k, Int32Array.from(props, p => at(p[j + 1]))])), strings });
  const gid = new Map(nodes.filter(x => x[3]).map(x => [x[0], x[3]]));
  const ctx = {
    tree, structure: async () => structure, search: async q => (q === '30MPa' ? [4] : []),
    findExternal: async ids => new Map(ids.flatMap(x => { const hit = [...gid].find(([, g]) => g === x); return hit ? [[x, hit[0]]] : []; })),
  };
  return { tree, structure, ctx, ext: async id => gid.get(id) ?? null };
}
const v1 = model([
  [1, 0, '통합.nwd'], [2, 1, '교량.nwc'], [3, 2, '기둥'], [4, 3, '기둥_P1', 'G4'], [5, 3, '기둥_P2', 'G5'], [6, 2, '받침'], [7, 6, '받침', 'G7'], [8, 6, '받침', 'G8'],
  [9, 7, '판'], [10, 7, '고무'], [11, 8, '판'], [12, 8, '고무'],
], [[4, '가람교', '하부공', 'P1', '', '기둥'], [5, '가람교', '하부공', 'P2', '', '기둥'], [7, '가람교', '상부공', '', '', '받침'], [8, '가람교', '상부공', '', '', '받침']]);
// 새 버전: 번호가 모두 밀리고 P3 기둥이 늘고 받침 하나(G8)가 없어졌다
const v2 = model([
  [1, 0, '통합.nwd'], [2, 1, '지형.fbx'], [3, 1, '교량.nwc'], [4, 3, '기둥'], [5, 4, '기둥_P1', 'G4'], [6, 4, '기둥_P2', 'G5'], [7, 4, '기둥_P3', 'G99'], [8, 3, '받침'], [9, 8, '받침', 'G7'],
], [[5, '가람교', '하부공', 'P1', '', '기둥'], [6, '가람교', '하부 공', 'P2', '', '기둥'], [7, '가람교', '하부공', 'P3', '', '기둥'], [9, '가람교', '상부공', '', '', '받침']]);
const sorted = r => [...r.ids].sort((a, b) => a - b);

test('구조물 순에서 고른 묶음은 자리로 저장하고, 새 버전에서는 새로 생긴 부재까지 찾는다', async () => {
  const s = v1.structure, id = s.find(['가람교', '하부공']);
  const parts = await O.partsOfSelection(s.members(id), { places: [s.path(id).map(x => s.name(x))] }, v1.tree, v1.ext);
  assert.deepEqual(parts, [{ t: 'place', path: ['가람교', '하부공'] }]);
  assert.deepEqual(sorted(await O.resolveParts(parts, v1.ctx)), [4, 5]);
  assert.deepEqual(sorted(await O.resolveParts(parts, v2.ctx)), [5, 6, 7]);
  assert.equal(s.find(['가람교', '없는 부위']), null);
});

test('손으로 고른 부재는 GlobalId 로, 이름이 하나뿐인 가지는 길로 — 같은 이름의 다른 부재가 섞이지 않는다', async () => {
  // 7 은 자식이 둘인 부재지만 이름 길이 8 과 같다 → GlobalId
  assert.deepEqual(await O.partsOfSelection([7], {}, v1.tree, v1.ext), [{ t: 'ids', ids: ['G7'] }]);
  const parts = await O.partsOfSelection([3, 7, 8], {}, v1.tree, v1.ext);
  assert.deepEqual(parts, [{ t: 'node', path: ['통합.nwd', '교량.nwc', '기둥'] }, { t: 'ids', ids: ['G7', 'G8'] }]);
  const r = await O.resolveParts(parts, v2.ctx);
  assert.deepEqual(sorted(r), [4, 9]);
  assert.deepEqual(r.missed, ['선택한 부재 1개']); // 없어진 부재를 알린다
});

test('검색으로 모두 고른 것은 검색식으로, 못 찾으면 그 이름을 알린다', async () => {
  const parts = await O.partsOfSelection([4, 5], { find: { q: '30MPa', value: true } }, v1.tree, v1.ext);
  assert.deepEqual(parts, [{ t: 'find', q: '30MPa', value: true }]);
  assert.deepEqual(sorted(await O.resolveParts(parts, v1.ctx)), [4]);
  assert.deepEqual(sorted(await O.resolveParts([{ t: 'find', q: '기둥_', value: false }], v2.ctx)), [5, 6, 7]);
  assert.deepEqual(await O.resolveParts([{ t: 'place', path: ['나래터널'] }], v1.ctx), { ids: [], missed: ['나래터널'] });
});

test('너무 많이 고르면 저장하지 않고 방법을 알려 준다 · 저장값은 아는 모양만', async () => {
  const many = Array.from({ length: O.MAX_PICKED + 1 }, () => 9);
  await assert.rejects(O.partsOfSelection(many, {}, v1.tree, v1.ext), /구조물별/);
  await assert.rejects(O.partsOfSelection([4], {}, v1.tree, async () => null), /GlobalId/);
  assert.deepEqual(O.cleanParts([{ t: 'place', path: ['가', 3, ''] }, { t: 'x' }, null, { t: 'find', q: ' ' }, { t: 'ids', ids: [] }]), [{ t: 'place', path: ['가'] }]);
  assert.equal(O.partsText([{ t: 'place', path: ['가람교', '하부공', 'P1'] }, { t: 'find', q: '받침', value: true }]), '하부공 › P1, 검색 「받침」');
});
