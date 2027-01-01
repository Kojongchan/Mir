// 올린 엑셀 읽기(src/lib/excel, api/_sheet-thread.ts): 조작한 파일이 다른 기능에 영향을 주지 못하고, 끝나지 않는 읽기는 멈춘다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import PizZip from 'pizzip';
import ts from 'typescript';
import * as XLSX from 'xlsx';

const js = (file, module) => ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
function compile(file, modules = {}) {
  const exports = {};
  new Function('exports', 'require', js(file, ts.ModuleKind.CommonJS))(exports, name => { if (name in modules) return modules[name]; throw new Error(`unexpected import ${name}`); });
  return exports;
}
const G = compile('src/lib/excel/guard.ts'), P = compile('src/lib/excel/parse.ts'), C = compile('src/lib/excel/csv.ts');
const R = compile('src/lib/excel/readSheets.ts', { './guard.js': G, './parse.js': P, xlsx: XLSX });
const T = compile('api/_sheet-thread.ts', { 'node:worker_threads': { Worker }, '../src/lib/excel/readSheets.js': R });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mir-excel-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const mod = (name, code) => { const f = path.join(dir, name); fs.writeFileSync(f, code); return pathToFileURL(f).href; };
const parseUrl = mod('parse.mjs', js('src/lib/excel/parse.ts', ts.ModuleKind.ESNext)), xlsxUrl = import.meta.resolve('xlsx');
const thread = T.threadReader({ parse: parseUrl, xlsx: xlsxUrl });

const book = (sheets, more = () => {}) => {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  more(wb);
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
};
/** 메모의 칸 이름을 `__proto__` 로 바꾼 파일 — xlsx 0.18.5 가 그대로 읽으면 모든 객체에 c 가 생긴다(GHSA-4r6h-8v6p-xvw6). */
const tampered = () => {
  const zip = new PizZip(book({ 내역서: [['품명', '수량'], ['철근', 3]] }, (wb) => { XLSX.utils.cell_add_comment(wb.Sheets['내역서'].A1, '메모', '시험'); }));
  const name = Object.keys(zip.files).find((f) => /comments\d*\.xml$/.test(f));
  zip.file(name, zip.file(name).asText().replace(/ref="A1"/g, 'ref="__proto__"'));
  return new Uint8Array(zip.generate({ type: 'uint8array' }));
};
const sheets = { 표지: [['공사명', '시험']], 내역서: [['품명', '수량'], [], ['철근', 3.5], ['콘크리트', 12]] };

test('읽은 값: 산출내역서 시트 고르기 · 빈 줄 · 보이는 글자 · 엑셀 줄 번호', async () => {
  const b = book(sheets);
  for (const read of [(w) => R.readSheets(b, w), (w) => thread(b, w)]) {
    const [boq, ...none] = await read({ pick: 'boq', skipBlankRows: true });
    assert.equal(none.length, 0);
    assert.equal(boq.name, '내역서');
    assert.deepEqual(boq.rows, [['품명', '수량'], ['철근', 3.5], ['콘크리트', 12]]);
    const grid = await read({ grid: true, blank: null });
    assert.deepEqual(grid.map((s) => s.name), ['표지', '내역서']);
    assert.deepEqual(grid[1].rows, [['품명', '수량'], [null, null], ['철근', 3.5], ['콘크리트', 12]]);
    assert.equal((await read({ text: true, blank: '' }))[1].rows[2][1], '3.5');
  }
  // 「내역서」가 없으면 이름에 「내역」이 든 시트, 그것도 없으면 첫 시트
  assert.equal((await R.readSheets(book({ 표지: [['가']], '공종별 내역': [['나']] }), { pick: 'boq' }))[0].name, '공종별 내역');
  assert.equal((await R.readSheets(book({ 표지: [['가']], 기타: [['나']] }), { pick: 'boq' }))[0].name, '표지');
});

test('위에서 시작하지 않는 표: 줄·열 번호가 엑셀과 같다', async () => {
  const b = book({ 표: [['']] }, (wb) => { wb.Sheets['표'] = XLSX.utils.aoa_to_sheet([['작업', '시작'], ['말뚝', 1]], { origin: 'B3' }); });
  assert.deepEqual((await R.readSheets(b, { grid: true, blank: null }))[0].rows, [[null, null, null], [null, null, null], [null, '작업', '시작'], [null, '말뚝', 1]]);
});

test('조작한 파일: 라이브러리만 쓰면 모든 객체가 오염되지만, 우리 읽기는 막는다', async () => {
  const bad = tampered();
  // 시험 파일이 실제로 그 결함을 일으키는지 먼저 확인(바로 되돌린다)
  try { XLSX.read(bad, { type: 'array' }); assert.ok('c' in {}, '시험 파일이 결함을 일으키지 않음 — 시험을 고쳐야 한다'); } finally { delete Object.prototype.c; }
  await assert.rejects(R.readSheets(bad, { pick: 'boq' }), /비정상/);
  assert.equal('c' in {}, false);
  await thread(bad, { pick: 'boq' }).catch(() => {}); // 읽히든 거절되든
  assert.equal('c' in {}, false); // 이쪽은 그대로
});

test('원형 검사: 읽기가 실패해도 되돌리고, 정상 읽기는 값을 그대로 준다', () => {
  assert.equal(G.withCleanPrototypes(() => 7), 7);
  assert.throws(() => G.withCleanPrototypes(() => { Object.prototype.seeded = 1; throw new Error('깨진 파일'); }), /깨진 파일/);
  assert.throws(() => G.withCleanPrototypes(() => { Array.prototype.seeded = 1; }), /비정상/);
  assert.equal('seeded' in {}, false);
  assert.equal('seeded' in [], false);
});

test('서버 스레드: 끝나지 않는 읽기는 멈추고, 엑셀이 아닌 파일은 까닭을 알리고, 모듈이 없으면 같은 곳에서 읽는다', async () => {
  const stuck = T.threadReader({ parse: mod('stuck.mjs', 'export const parseSheets = () => { for (;;); };'), xlsx: xlsxUrl }, 400);
  const t0 = Date.now();
  await assert.rejects(stuck(new Uint8Array(), {}), /넘어 중단/);
  assert.ok(Date.now() - t0 < 5000);
  await assert.rejects(thread(new TextEncoder().encode('PK\u0003\u0004 엑셀 아님'), {}));
  const warn = console.warn; console.warn = () => {};
  try { assert.equal((await T.threadReader({ parse: pathToFileURL(path.join(dir, '없음.mjs')).href, xlsx: xlsxUrl })(book(sheets), { pick: 'boq' }))[0].rows[0][0], '품명'); } finally { console.warn = warn; }
});

test('CSV: 따옴표·줄바꿈·탭·CP949', () => {
  const u = (s) => new TextEncoder().encode(s);
  assert.deepEqual(C.csvCells(u('\ufeff품명,수량\r\n"철근, SD400",3\r\n"두 줄\n글","따""옴"')), [['품명', '수량'], ['철근, SD400', '3'], ['두 줄\n글', '따"옴']]);
  assert.deepEqual(C.csvCells(u('a\tb\tc\n1\t2\t3\n')), [['a', 'b', 'c'], ['1', '2', '3']]);
  assert.deepEqual(C.csvCells(new Uint8Array([0xc3, 0xb6, 0xb1, 0xd9, 0x2c, 0x30, 0x31])), [['철근', '01']]); // 「철근,01」 CP949 — 앞의 0 도 그대로
});
