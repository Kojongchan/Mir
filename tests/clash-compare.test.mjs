import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const code = ts.transpileModule(fs.readFileSync('src/lib/clash.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const mod = {};
new Function('exports', 'require', code)(mod, () => ({}));
const c = (id, a, b, depth = 0.1, status = 'new') => ({ id, global_id_a: a, global_id_b: b, name_a: a, name_b: b, category_a: null, category_b: null, depth, status });

test('compare: same pair either way round = remaining; only now = added; only before = resolved', () => {
  const prev = [c('p1', 'X', 'Y', 0.2), c('p2', 'X', 'Z'), c('p3', 'K', 'L')];
  const cur = [c('c1', 'Y', 'X', 0.3), c('c2', 'M', 'N'), c('c3', 'K', 'L', 0.05)];
  const r = mod.compareClashResults(cur, prev);
  assert.deepEqual(r.added.map(x => x.id), ['c2']);
  assert.deepEqual(r.resolved.map(x => x.id), ['p2']);
  assert.deepEqual(r.remaining.map(x => [x.cur.id, x.prev.id]), [['c1', 'p1'], ['c3', 'p3']]);
});
