import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function compile(file, modules = {}) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function('exports', 'require', code)(exports, name => modules[name] ?? {});
  return exports;
}
const D = compile('src/lib/device.ts');
const P = compile('src/lib/projectMenus.ts');
const S = compile('src/lib/sim45d/setup.ts');

test('기기 구분(D45): 휴대폰은 가로로 돌려도 휴대폰, 마우스 노트북은 창이 작아도 PC', () => {
  assert.equal(D.deviceOf(390, 844, true), 'phone');
  assert.equal(D.deviceOf(844, 390, true), 'phone');
  assert.equal(D.deviceOf(820, 1180, true), 'tablet');
  assert.equal(D.deviceOf(1180, 820, true), 'tablet');
  assert.equal(D.deviceOf(1024, 700, false), 'pc');
  assert.equal(D.deviceOf(1440, 900, false), 'pc');
});

test('메뉴 나누기: 휴대폰 = 3D, 태블릿 = 3D + 공정 시뮬레이션, 나머지는 PC 화면으로 남는다', () => {
  const all = P.visibleMenus(null, true);
  const keys = d => P.splitMenus(all, d).main.map(m => m.key);
  assert.deepEqual(keys('phone'), ['model']);
  assert.deepEqual(keys('tablet'), ['model', 'viewer']);
  for (const d of ['phone', 'tablet', 'pc']) {
    const s = P.splitMenus(all, d);
    assert.equal(s.main.length + s.rest.length, all.length);
  }
  assert.equal(P.splitMenus(all, 'pc').rest.length, 0);
});

test('첫 화면: 휴대폰·태블릿은 통합모델, 꺼 둔 현장과 PC 는 그대로', () => {
  assert.equal(P.landingPath(null, 'phone'), 'model');
  assert.equal(P.landingPath(null, 'pc'), null);
  assert.equal(P.landingPath(['dashboard', 'logs'], 'tablet'), null);
});

test('바로 「보기」: 확정 공정표와 BIM 연결이 있을 때만, 엑셀 공정표는 아직 못 읽으므로 준비로', () => {
  const base = S.emptySetup();
  const links = [{ links: [{ rule: 'x' }] }];
  const p6 = name => ({ ...base, links, files: { ...base.files, p6: [{ name }] } });
  assert.equal(S.readyToView(base), false);
  assert.equal(S.readyToView(p6('a.xer')), true);
  assert.equal(S.readyToView(p6('a.xlsx')), false);
  assert.equal(S.readyToView({ ...p6('a.xer'), links: [] }), false);
});

test('메뉴 묶음(D50): 모든 메뉴가 묶음 하나에만 들어가고, 시험 메뉴를 켠 현장만 묶는다', () => {
  const keys = P.MENU_GROUPS.flatMap(g => g.menus);
  assert.deepEqual([...keys].sort(), P.PROJECT_MENUS.map(m => m.key).sort());
  const g = P.groupMenus(P.visibleMenus(null, false));
  assert.deepEqual(g.map(x => x.label), ['오늘', '모델', '공무', '자료·관리']);
  assert.deepEqual(g[0].items.map(m => m.key), ['dashboard', 'logs', 'issues']);
  assert.deepEqual(P.groupMenus(P.visibleMenus(['model', 'board'], false)).map(x => x.key), ['model', 'files']);
  assert.equal(P.menusGrouped(null), false);
  assert.equal(P.menusGrouped(['model', 'tbm']), true);
});
