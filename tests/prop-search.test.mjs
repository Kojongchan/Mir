import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const code = ts.transpileModule(fs.readFileSync('src/viewer/PropSearchIndex.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const mod = {};
new Function('exports', code)(mod);
const { PropSearchIndex } = mod;

test('every term must match some "label value" of the object, across shards', () => {
  const idx = new PropSearchIndex();
  idx.addShard({ 5: { p: [['Item', '재료', '콘크리트 C30'], ['Dimensions', '높이', 12.5, 'm']], x: 'abc-1' }, 6: { p: [['Item', '재료', '강재 SM490']] } });
  idx.addShard({ 1030: { p: [['Element', '공정', '교각 기초'], ['Item', '재료', '콘크리트 C24']] } });
  assert.deepEqual(idx.search('콘크리트'), [5, 1030]);
  assert.deepEqual(idx.search('재료 c30'), [5]);
  assert.deepEqual(idx.search('12.5'), [5]);
  assert.deepEqual(idx.search('공정 기초'), [1030]);
  assert.deepEqual(idx.search('abc-1'), [5]);
  assert.deepEqual(idx.search('없는값'), []);
  assert.equal(idx.size, 3);
});

test('a sealed index answers the same and takes no more shards', () => {
  const idx = new PropSearchIndex();
  idx.addShard({ 5: { p: [['Item', '재료', '콘크리트 C30']] }, 9: { p: [['사용자', 'A1_객체재료', '콘크리트']] } });
  const before = idx.search('콘크리트');
  idx.seal();
  assert.deepEqual(idx.search('콘크리트'), before);
  assert.deepEqual(idx.search('a1_객체재료'), [9]);
  assert.throws(() => idx.addShard({ 10: { p: [] } }), /sealed/);
});

test('quantities: element objects only, SI units, rail attributes and Revit material', () => {
  const idx = new PropSearchIndex();
  idx.addShard({
    // 패밀리 묶음 노드: 범주가 패밀리 이름 — 물량 대상 아님
    10: { p: [['패밀리', '이름', '강관말뚝'], ['패밀리', '범주', '강관말뚝']] },
    11: { p: [['요소', '범주', '일반 모델'], ['요소', '패밀리', '강관말뚝'], ['요소', '유형', '24800 A1'], ['요소', '체적', 7.253009, 'm^3'],
      ['사용자', 'A3_Level5', '연제교(상선)'], ['사용자', 'A3_Level6', '하부공'], ['사용자', 'A3_Level7', '말뚝'], ['사용자', 'A3_WBS CODE (IPS)', '311311C5C20010042'],
      ['사용자', 'A1_객체재료', '콘크리트 fck=45 Mpa'], ['보강 철근 피복', '길이', 25, 'mm']] },
    12: { p: [['요소', '범주', '구조 기초'], ['요소', '패밀리', '코핑_상선_P03,P05~P42'], ['요소', '면적', '120 ft^2'],
      ['사용자', 'A3_Level5', '연제교(상선)'], ['Revit 유형', '구조 재료', 'Material "콘크리트 35MPa", #195232'], ['사용자', 'A5_실시공정시작일', 'YYYY-MM-DD']] },
  });
  const q = idx.quantities();
  assert.deepEqual([...q.ids], [11, 12]);
  assert.ok(Math.abs(q.vol[0] - 7.253009) < 1e-9);
  assert.ok(Number.isNaN(q.vol[1]), '체적 없는 객체는 NaN');
  assert.ok(Number.isNaN(q.len[0]), '요소 칸이 아닌 「길이」(철근 피복)는 쓰지 않음');
  assert.ok(Math.abs(q.area[1] - 120 * 0.09290304) < 1e-9, 'ft² → m²');
  const s = (f, i) => (q.text[f][i] >= 0 ? q.strings[q.text[f][i]] : null);
  assert.equal(s('cat', 0), '일반 모델');
  assert.equal(s('lv6', 0), '하부공');
  assert.equal(s('code', 0), '311311C5C20010042');
  assert.equal(s('mat', 0), '콘크리트 fck=45 Mpa');
  assert.equal(s('mat', 1), '콘크리트 35MPa');
  assert.equal(s('fam', 1), '코핑_상선_P03,P05~P42');
});

test('siValue parses numbers with units', () => {
  assert.equal(mod.siValue('1,234.5 m^3'), 1234.5);
  assert.equal(mod.siValue(2, 'mm'), 0.002);
  assert.ok(Number.isNaN(mod.siValue('YYYY-MM-DD')));
});
