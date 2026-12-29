import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
const code = ts.transpileModule(fs.readFileSync('src/lib/bimStrips.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const S = {}; new Function('exports', code)(S);

// 30도로 놓인 1,400 m 다리: 50 m 마다 교각(가로세로 3 m, 높이 12 m)
const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
const pier = (id, d) => { const x = 1000 + d * c, y = 2000 + d * s; return { id, box: [x - 1.5, y - 1.5, 10, x + 1.5, y + 1.5, 22] }; };
const bridge = Array.from({ length: 29 }, (_, k) => pier(k + 1, k * 50));

test('긴 다리는 뻗은 방향으로 네 토막, 부재는 빠지거나 겹치지 않는다', () => {
  const strips = S.planStrips(bridge);
  assert.equal(strips.length, 4);
  assert.deepEqual(strips.flatMap(x => x.ids).sort((a, b) => a - b), bridge.map(x => x.id));
  const [ax, ay] = strips[0].axis;
  assert.ok(Math.abs(Math.abs(ax) - c) < 1e-6 && Math.abs(Math.abs(ay) - s) < 1e-6);
  for (const x of strips) {
    assert.ok(x.u[1] - x.u[0] <= 350 * 1.2, `토막 길이 ${x.u[1] - x.u[0]}`);
    assert.ok(x.v[1] - x.v[0] < 5, '비스듬한 다리도 폭은 교각 폭 만큼만');
    assert.deepEqual(x.z, [10, 22]);
  }
});

test('짧은 구조물은 한 장, 전체를 가로지르는 긴 부재가 토막을 넓히지 않는다', () => {
  assert.equal(S.planStrips(bridge.slice(0, 5)).length, 1);
  assert.equal(S.planStrips([pier(1, 0)]).length, 1);
  const flat = Array.from({ length: 21 }, (_, k) => ({ id: k + 1, box: [k * 50, 0, 0, k * 50 + 2, 3, 9] }));
  const strips = S.planStrips([...flat, { id: 99, box: [0, 0, 9, 1000, 3, 10] }]);
  assert.equal(strips.length, 3);
  assert.ok(strips.every(x => x.u[1] - x.u[0] < 1002 / 3 * 1.2));
});

test('형상이 없는 부재는 건너뛰고, 아무것도 없으면 빈 계획', () => {
  assert.deepEqual(S.planStrips([]), []);
  assert.deepEqual(S.planStrips([{ id: 1, box: [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity] }, { id: 2, box: [NaN, 0, 0, 1, 1, 1] }]), []);
});
