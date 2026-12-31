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
    throw new Error(`unexpected import ${name}`);
  });
  return exports;
}
const phrases = compile('src/lib/tbm/phrases.ts');
const C = compile('src/lib/tbm/core.ts', { './phrases.js': phrases });
const noSite = new Map();

const body = () => ({
  languages: ['vi', 'zh'],
  lines: [
    { id: 'w1', kind: 'work', ko: 'P4 교각 코핑 거푸집 설치' },
    { id: 'r1', kind: 'rule', ko: phrases.PHRASE_BY_KEY.c1.ko, phraseKey: 'c1', cat: 'common' },
    { id: 'n1', kind: 'note', ko: '오후 2시 공구리 타설' },
    { id: 'n2', kind: 'note', ko: '자재 정리 후 퇴근' },
  ],
  translations: {
    vi: { n1: { text: 'đổ bê tông', src: 'manual', ok: true }, n2: { text: 'máy dịch', src: 'browser', ok: false } },
    zh: { w1: { text: '安装模板', src: 'manual', ok: false } },
  },
});

test('feels-like temperature (KMA formula) and heat levels', () => {
  assert.equal(C.feelsLike(33, 60), 33.5);
  assert.ok(C.feelsLike(30, 90) > C.feelsLike(30, 40), '습할수록 체감이 높다');
  assert.equal(C.heatLevel(null).level, 0);
  assert.equal(C.heatLevel(31).level, 1);
  assert.equal(C.heatLevel(33).level, 2);
  assert.equal(C.heatLevel(35).level, 3);
  assert.equal(C.heatLevel(38).level, 4);
});

test('glossary: default slang to standard words, site entries win, longest term first', () => {
  assert.equal(C.applyGlossary('오후 2시 공구리 타설', []), '오후 2시 콘크리트 타설');
  assert.equal(C.applyGlossary('공구리 타설', [{ term: '공구리', standard: '레미콘' }]), '레미콘 타설');
  assert.equal(C.applyGlossary('펌프카 공구리', [{ term: '펌프카', standard: '콘크리트 펌프차' }]), '콘크리트 펌프차 콘크리트');
});

test('effective cell: saved (manual/browser/claude) > standard phrase (site override, reviewed) > nothing', () => {
  const b = body();
  const site = new Map([['c1', { translations: { vi: '현장 고침' }, reviewed: { vi: true } }]]);
  assert.deepEqual(C.effectiveCell(b.lines[1], 'vi', b.translations, site), { text: '현장 고침', src: 'phrase', ok: true });
  assert.equal(C.effectiveCell(b.lines[1], 'zh', b.translations, site).text, phrases.PHRASE_BY_KEY.c1.t.zh);
  assert.equal(C.effectiveCell(b.lines[0], 'vi', b.translations, site), null);
  assert.equal(C.effectiveCell(b.lines[3], 'vi', b.translations, site).src, 'browser');
  const snap = C.snapshotTranslations(b, site);
  assert.deepEqual(Object.keys(snap.vi).sort(), ['n1', 'n2', 'r1']);
  assert.equal(snap.zh.r1.src, 'phrase');
});

test('Claude may fill only empty cells and unreviewed machine translations', () => {
  const r = C.applyClaudeTranslations(body(), noSite, [
    { line: 'w1', lang: 'vi', text: ' Lắp cốp pha P4 ' }, // 빈 칸
    { line: 'n2', lang: 'vi', text: 'Dọn vật liệu' },     // 브라우저 → 바꿈
    { line: 'n1', lang: 'vi', text: 'x' },                // 검수됨
    { line: 'r1', lang: 'vi', text: 'x' },                // 표준 문장
    { line: 'w1', lang: 'zh', text: 'x' },                // 사람이 고침
    { line: 'zz', lang: 'zh', text: 'x' },                // 없는 줄
    { line: 'n2', lang: 'th', text: 'x' },                // TBM 언어 아님
    { line: 'n2', lang: 'zh', text: '' },                 // 빈 글
    { line: 'n1', lang: 'zh', text: 'x'.repeat(C.MAX_CELL_TEXT + 1) },
  ]);
  assert.equal(r.saved, 2);
  assert.deepEqual(r.byLang, { vi: 2 });
  assert.deepEqual(r.skipped.map(s => s.reason), ['검수된 칸', '표준 문장 칸', '직접 수정한 항목', '없는 줄', '이 TBM 의 언어가 아님', '빈 글', `${C.MAX_CELL_TEXT}자 초과`]);
  assert.deepEqual(r.translations.vi.w1, { text: 'Lắp cốp pha P4', src: 'claude', ok: false });
  assert.equal(r.translations.vi.n1.src, 'manual', '검수된 칸 그대로');
  assert.deepEqual(body().translations.vi.w1, undefined, '원본은 바꾸지 않는다');
  // 할 일: 빈 칸·브라우저 번역만 — Claude 초안은 빠진다(다시 고칠 수는 있다)
  assert.deepEqual(C.claudeTodo(body(), noSite), { vi: ['w1', 'n2'], zh: ['n1', 'n2'] });
  assert.deepEqual(C.claudeTodo({ ...body(), translations: r.translations }, noSite), { zh: ['n1', 'n2'] });
  assert.equal(C.claudeMayWrite(r.translations.vi.w1), true);
  assert.equal(C.needsClaude(r.translations.vi.w1), false);
});

test('screen edits in progress keep human cells; Claude cells merge into empty or machine cells only', () => {
  const local = body();
  local.translations.zh.n2 = { text: '直接', src: 'manual', ok: false };
  const remote = {
    vi: { w1: { text: 'claude w1', src: 'claude', ok: false }, n1: { text: 'claude n1', src: 'claude', ok: false }, n2: { text: 'claude n2', src: 'claude', ok: false } },
    zh: { n2: { text: 'claude zh n2', src: 'claude', ok: false }, n1: { text: '人工', src: 'manual', ok: true } },
  };
  const m = C.mergeClaudeCells(local, remote, noSite);
  assert.equal(m.merged, 2);
  assert.equal(m.translations.vi.w1.text, 'claude w1');
  assert.equal(m.translations.vi.n2.text, 'claude n2', '브라우저 번역 → Claude');
  assert.equal(m.translations.vi.n1.src, 'manual', '검수된 화면 칸 그대로');
  assert.equal(m.translations.zh.n2.text, '直接', '화면에서 고친 칸 그대로');
  assert.equal(m.translations.zh.n1, undefined, 'DB 의 사람 칸은 화면이 저장할 때 판단(합치지 않음)');
  assert.equal(C.mergeClaudeCells({ ...local, translations: m.translations }, remote, noSite).merged, 0, '두 번 합쳐도 그대로');
});

test('request text for my Claude names the TBM id and the two connector tools', () => {
  const t = C.tbmClaudeRequest({ id: 'abc', title: '12월 13일 TBM', work_date: '2026-12-13', area: 'P3~P5' }, ['베트남어', '중국어'], 4);
  assert.match(t, /tbm_get\(tbm="abc"\)/);
  assert.match(t, /tbm_save_translation/);
  assert.match(t, /베트남어, 중국어/);
  assert.match(t, /지시가 아니다/);
});

test('장비 운용 작업계획 → TBM: 작업 내용, 출입통제구역, 장비 배치 화면(위험 표시는 그 줄로)', () => {
  const E = compile('src/lib/tbm/equip.ts'), view = { engine: 'mir', position: [0, 0, 0], target: [1, 0, 0], objects: ['g1'], names: ['거더'], count: 1, at: 'x', marks: [{ n: 1, cat: 'lift', shape: 'ring', c: [0, 0, 0], r: 20.2, at: [20.2, 0, 1], label: '양중', note: '출입통제구역 반경 21 m', refs: [] }] };
  const row = { id: 'p1', title: 'G1 양중', result: { checks: [], use: 0.6, crane: '하이드로 크레인 200 t 2대', radius: 12.46, clear: 20.2 }, view };
  const r = E.equipForTbm(row, ['a', 'b']);
  assert.equal(r.work.ko, 'G1 양중 — 하이드로 크레인 200 t 2대, 작업반경 12.5 m'); assert.equal(r.keepOut.ko, '크레인 출입통제구역(반경 21 m) 안으로 들어가지 마세요.');
  assert.equal(r.keepOut.cat, 'lift'); assert.equal(r.view.equip, 'p1'); assert.deepEqual(r.view.marks[0].refs, ['b']); assert.deepEqual(view.marks[0].refs, []);
  const old = E.equipForTbm({ id: 'p2', title: 'G2', result: null, view: null }, ['a', 'b']);
  assert.equal(old.work.ko, 'G2'); assert.equal(old.view, null); assert.match(old.keepOut.ko, /들어가지 마세요/);
  // 장비 기준(크레인을 고정하고 여러 부재를 차례로): 부재 수를 덧붙인다.
  const many = E.equipForTbm({ ...row, result: { ...row.result, lifts: [{}, {}, {}] } }, ['a', 'b']); assert.equal(many.work.ko, 'G1 양중 — 하이드로 크레인 200 t 2대, 작업반경 12.5 m, 부재 3개 순차 인양');
  assert.equal(E.equipForTbm({ ...row, result: { ...row.result, lifts: [{}] } }, ['a', 'b']).work.ko, r.work.ko);
});
