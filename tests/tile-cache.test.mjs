// 타일 캐시: 같은 파일을 동시에 찾으면 한 번만 내려받는다(미리 받기 ↔ 화면, 12-10 측정: 6.6 MB 첫 타일이 두 번).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const load = () => {
  const code = ts.transpileModule(fs.readFileSync(new URL('../src/viewer2/tileCache.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = {};
  new Function('exports', code)(mod);
  return mod;
};

/** Cache Storage 흉내: 이름별 Map, 키는 URL 문자열. */
function fakeCaches() {
  const stores = new Map();
  return {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const m = stores.get(name);
      return {
        async match(key) { const r = m.get(String(key)); return r ? r.clone() : undefined; },
        async put(key, res) { const body = await res.arrayBuffer(); m.set(String(key), new Response(body)); },
        async keys() { return [...m.keys()].map(url => ({ url })); },
        async delete(key) { return m.delete(String(key.url ?? key)); },
      };
    },
  };
}

const URL_OF = (h) => `https://r2.example/mir-models/m/tiles3d-lite/files/${h}.glb?X-Amz-Signature=abc`;
const HASH = 'a'.repeat(64);

test('화면과 미리 받기가 같은 타일을 동시에 찾으면 한 번만 내려받는다', async () => {
  const calls = [];
  globalThis.caches = fakeCaches();
  globalThis.fetch = async (url) => {
    calls.push(url);
    await new Promise(r => setTimeout(r, 30));
    return new Response(new Uint8Array(1000));
  };
  const { tileCachePlugin } = load();
  const urls = { 'tileset.json': 'https://r2.example/mir-models/m/tiles3d-lite/runs/r1/tileset.json', 't/a.glb': URL_OF(HASH) };
  const warm = tileCachePlugin('m', 'r1', urls, u => (u === urls['t/a.glb'] ? 't/a.glb' : null));
  const viewer = tileCachePlugin('m', 'r1', urls, u => (u === urls['t/a.glb'] ? 't/a.glb' : null));
  const [stored, res] = await Promise.all([warm.store('t/a.glb', urls['t/a.glb']), viewer.fetchData(urls['t/a.glb'])]);
  assert.equal(calls.length, 1, '한 번만 내려받음');
  assert.equal((await res.arrayBuffer()).byteLength, 1000, '화면은 내용을 받음');
  assert.ok(stored === 1000 || stored === 0);
  // 다음 요청은 저장본에서
  const again = await viewer.fetchData(urls['t/a.glb']);
  assert.equal((await again.arrayBuffer()).byteLength, 1000);
  assert.equal(calls.length, 1);
});

test('먼저 시작한 다운로드가 실패하면 기다리던 쪽이 다시 받는다', async () => {
  let n = 0;
  globalThis.caches = fakeCaches();
  globalThis.fetch = async () => {
    n++;
    await new Promise(r => setTimeout(r, 20));
    if (n === 1) throw new Error('network');
    return new Response(new Uint8Array(10));
  };
  const { tileCachePlugin } = load();
  const urls = { 't/b.glb': URL_OF('b'.repeat(64)) };
  const p = tileCachePlugin('m', 'r1', urls, () => 't/b.glb');
  const first = p.fetchData(urls['t/b.glb']).catch(e => e);
  const second = p.fetchData(urls['t/b.glb']);
  assert.ok((await first) instanceof Error);
  assert.equal((await (await second).arrayBuffer()).byteLength, 10);
  assert.equal(n, 2);
});
