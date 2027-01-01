// 미리 만든 작은 색인 = 속성 조각 전체 색인과 같은 답(사용자 12-30 「구조물 순 리스트가 너무 늦게 뜬다」). 값은 만든 것.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PropSearchIndex } from '../src/viewer/PropSearchIndex.ts';
import { buildFind, packCols, QuickFind, quickHash, quickText, unpackCols } from '../src/viewer/QuickIndex.ts';
import { quickFiles } from '../scripts/meta-quick.mjs';
import { gunzipSync } from 'node:zlib';

// 뿌리 1 › 파일 2·3 › 부재
const parent = [0, 0, 1, 1, 2, 2, 2, 3, 3];
const el = (x, guid, code, vol, lv5, extra = []) => ({ x, p: [['요소', 'IfcGUID', guid], ['요소 특성', 'UniqueId', `u-${guid}`], ['사용자', 'A3_WBS CODE (IPS)', code], ['사용자', 'A3_Level5', lv5], ['요소', '체적', vol, 'm^3'], ...extra] });
const shards = [
  { 1: { p: [['Item', 'Name', '통합']], x: 'root' }, 2: { p: [], x: '0' }, 3: { p: [['Item', 'GUID', 'g']], x: '1' }, 4: el('0/0', 'AbCdJB', 'C-01', 3.5, '가람교') },
  { 5: el('0/1', 'AbCdJb', 'C-01', 1.25, '가람교', [['레벨', 'IfcGUID', 'LEVEL1']]), 6: el('0/2', 'ZZ', 'C-02', '', '나루터널', [['레벨', 'IfcGUID', 'LEVEL1']]), 7: el('1/0', 'AbCdJB', 'YYYY', 2, '') , 8: { p: [['Item', 'Name', '선']], x: '1/1' } },
];
const full = () => { const ix = new PropSearchIndex(); for (const s of shards) ix.addShard(s); ix.seal(); return ix; };
const sorted = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, [...v].sort((a, b) => a - b)]));

test('열쇠 찾기: 전체 색인과 같은 답, GUID 는 대소문자가 다르면 다른 부재', () => {
  const f = new QuickFind(JSON.parse(JSON.stringify(buildFind(shards, parent))), parent), ix = full();
  const ask = ['IfcGUID AbCdJB', 'IfcGUID AbCdJb', 'ifcguid LEVEL1', 'UniqueId u-ZZ', 'A3_WBS CODE (IPS) c-01', 'A3_WBS CODE (IPS) C-01', 'IfcGUID 없음'];
  assert.deepEqual(f.lookup(ask), { 'IfcGUID AbCdJB': [4, 7], 'IfcGUID AbCdJb': [5], 'ifcguid LEVEL1': [5, 6], 'UniqueId u-ZZ': [6], 'A3_WBS CODE (IPS) c-01': [4, 5], 'A3_WBS CODE (IPS) C-01': [4, 5], 'IfcGUID 없음': [] });
  assert.deepEqual(sorted(ix.lookup(ask)), f.lookup(ask));
  assert.equal(f.lookup(['IfcGUID ZZ', 'A3_Level5 가람교']), null); // 다른 항목이 섞이면 전체 색인으로
  assert.equal(quickText('A3_Level5 x'), null);
});

test('외부 ID: 모델 트리의 자리와 같으면 파일 없이 답하고, 아니면 전체 색인으로', () => {
  const f = new QuickFind(buildFind(shards, parent), parent), ids = ['root', '0', '1', '0/1', '1/1', '0/9', '00', '', '2'];
  assert.deepEqual(f.external(ids), full().findExternal(ids));
  assert.deepEqual([1, 2, 5, 8, 0, 99].map((id) => f.externalOf(id)), ['root', '0', '0/1', '1/1', null, null]);
  const rvt = shards.map((s) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, { ...v, x: `uid-${k}` }])));
  const many = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [i + 1, { p: [], x: `uid-${i}` }]));
  assert.equal(new QuickFind(buildFind([many], new Array(151).fill(0)), new Array(151).fill(0)).external(['uid-1']), null);
  assert.deepEqual(new QuickFind(buildFind(rvt, parent), parent).external(['uid-5']), { 'uid-5': [5] }); // 작은 모델은 예외 목록으로
});

test('물량 칸: 묶었다 풀어도 같다(없는 값 포함), 스크립트가 만드는 두 파일', () => {
  const q = full().quantities(), u = unpackCols(JSON.parse(JSON.stringify(packCols(q))));
  assert.deepEqual([...u.ids], [...q.ids].sort((a, b) => a - b));
  for (const [i, id] of [...u.ids].entries()) {
    const j = q.ids.indexOf(id);
    for (const k of ['vol', 'area', 'len']) assert.ok(Object.is(u[k][i], q[k][j]), `${id} ${k}`);
    for (const k of Object.keys(q.text)) assert.equal(u.text[k][i], q.text[k][j]);
  }
  const files = quickFiles(shards, parent);
  assert.deepEqual(files.map(([n]) => n), ['cols.json', 'find.json']);
  assert.equal(JSON.parse(gunzipSync(files[1][1]).toString()).v, 1);
  assert.throws(() => unpackCols({ v: 2 }));
});

test('해시: 48비트 안, 한 글자 차이도 갈린다', () => {
  const h = new Set(Array.from({ length: 20000 }, (_, i) => quickHash(`ifcguid 3PnQswXDH9mRKqasYNix${i.toString(36)}`)));
  assert.equal(h.size, 20000);
  for (const x of h) assert.ok(Number.isSafeInteger(x) && x >= 0 && x < 2 ** 48);
});
