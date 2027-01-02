import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function compile(file) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function('exports', 'require', 'process', code)(exports, name => { throw new Error(`unexpected import ${name}`); }, process);
  return exports;
}
const T = compile('api/_mcp-token.ts');

test('MCP connection token: signed, scoped to user+project, expires, tamper-proof', async () => {
  const exp = Date.now() + 60_000;
  const tok = await T.signMcpToken({ u: 'user-1', p: 'proj-1', exp }, 's1');
  assert.match(tok, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, 'URL 경로에 그대로 들어가는 글자만');
  assert.deepEqual(await T.verifyMcpToken(tok, 's1'), { u: 'user-1', p: 'proj-1', exp });
  assert.equal(await T.verifyMcpToken(tok, 's2'), null, '다른 비밀값');
  assert.equal(await T.verifyMcpToken(tok, 's1', exp + 1), null, '만료');
  const [body, sig] = tok.split('.');
  const forged = Buffer.from(JSON.stringify({ u: 'admin', p: 'proj-1', exp })).toString('base64url');
  assert.equal(await T.verifyMcpToken(`${forged}.${sig}`, 's1'), null, '내용 바꿔치기');
  assert.equal(await T.verifyMcpToken(`${body}.${sig}.x`, 's1'), null);
  assert.equal(await T.verifyMcpToken('garbage', 's1'), null);
});

test('MCP token secret: own secret first, else derived from the service role key, else none', () => {
  const saved = { a: process.env.MCP_TOKEN_SECRET, b: process.env.SUPABASE_SERVICE_ROLE_KEY };
  try {
    delete process.env.MCP_TOKEN_SECRET; delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    assert.equal(T.mcpSecret(), null);
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'role';
    assert.equal(T.mcpSecret(), 'mir-mcp-v1:role');
    process.env.MCP_TOKEN_SECRET = 'own';
    assert.equal(T.mcpSecret(), 'own');
  } finally {
    if (saved.a === undefined) delete process.env.MCP_TOKEN_SECRET; else process.env.MCP_TOKEN_SECRET = saved.a;
    if (saved.b === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = saved.b;
  }
});

test('연결 주소는 만료가 없고 늘 같다 — 재발급하면 기존 주소만 끊긴다', async () => {
  const sign = (r) => T.signMcpToken(T.linkClaims('user-1', 'proj-1', r), 's1');
  const first = await sign(1);
  assert.equal(await sign(1), first, '다시 열어도 같은 주소');
  assert.notEqual(await sign(2), first, '재발급하면 다른 주소');
  const inFiveYears = Date.now() + 5 * 365 * 86_400_000;
  const c = await T.verifyMcpToken(first, 's1', inFiveYears);
  assert.equal(c.r, 1, '5년 뒤에도 통한다');
  assert.equal(T.isCurrentLink(c, 1), true);
  assert.equal(T.isCurrentLink(c, 2), false, '재발급 뒤 기존 주소');
  assert.equal(T.isCurrentLink(c, null), false, '발급 기록이 없는 번호 주소');
  // 2027-01-02 전에 받은 30일짜리 주소: 남은 기간은 그대로, 재발급하면 같이 끊긴다
  const old = { u: 'user-1', p: 'proj-1', exp: Date.now() + 86_400_000 };
  const tok = await T.signMcpToken(old, 's1');
  assert.deepEqual(await T.verifyMcpToken(tok, 's1'), old);
  assert.equal(await T.verifyMcpToken(tok, 's1', inFiveYears), null);
  assert.deepEqual([null, 1, 2].map((rev) => T.isCurrentLink(old, rev)), [true, true, false]);
  for (const r of [0, 1.5, '1']) assert.equal(await T.verifyMcpToken(await T.signMcpToken({ ...old, r }, 's1'), 's1'), null, `잘못된 번호 ${r}`);
});

test('연결 주소의 사이트: 운영은 접속한 주소, 없어질 수 있는 배포·미리보기에서는 운영 고정 주소', () => {
  const at = (host, env, url = 'https://inner.example/api/mcp-token') => T.stableOrigin({ url, headers: new Headers(host ? { 'x-forwarded-host': host } : {}) }, env);
  const prod = { VERCEL_ENV: 'production', VERCEL_URL: 'app-hash1-team.example', VERCEL_PROJECT_PRODUCTION_URL: 'not-ready.example', VERCEL_BRANCH_URL: 'app-git-main.example' };
  const site = 'https://mir-smart.vercel.app';
  assert.equal(at('mir-smart.vercel.app', prod), site);
  assert.equal(at('company.example', prod), 'https://company.example', '회사 도메인으로 접속한 사람에게는 그 주소');
  assert.equal(at('app-hash1-team.example', prod), site, '배포 하나짜리 주소');
  assert.equal(at(null, prod, 'https://mir-smart.vercel.app/api/mcp-token'), site);
  const preview = { VERCEL_ENV: 'preview', VERCEL_URL: 'app-hash2-team.example', VERCEL_BRANCH_URL: 'app-git-work.example', VERCEL_PROJECT_PRODUCTION_URL: 'not-ready.example' };
  for (const host of ['app-hash2-team.example', 'app-git-work.example']) assert.equal(at(host, preview), site, '미리보기에서 받아도 운영 주소');
  assert.equal(at('localhost:3000', {}, 'http://localhost:3000/api/mcp-token'), 'http://localhost:3000');
});

test('연결 주소 발급: 보기만 하면 만들지 않고, 발급은 늘 같은 주소, 재발급은 새 주소', async () => {
  const links = [];
  const row = (m) => links.find((l) => l.user_id === m.user_id && l.project_id === m.project_id && (m.rev === undefined || l.rev === m.rev));
  const from = (table) => {
    let where = {}, patch = null;
    const q = {
      select: () => q, eq: (k, v) => { where[k] = v; return q; },
      match: (m) => { where = { ...where, ...m }; if (patch) { const l = row(where); if (l) Object.assign(l, patch); return Promise.resolve({ error: null }); } return q; },
      update: (p) => { patch = p; return q; },
      upsert: async (m, o) => { assert.equal(o.ignoreDuplicates, true); if (!row(m)) links.push({ ...m, rev: 1, last_used_at: null }); return { error: null }; },
      maybeSingle: async () => ({ data: table === 'mcp_links' ? structuredClone(row(where) ?? null) : table === 'project_members' && where.user_id === 'u1' ? { role: 'editor' } : null, error: null }),
    };
    return q;
  };
  const code = ts.transpileModule(fs.readFileSync('api/mcp-token.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const env = { SUPABASE_URL: 'https://db.example', SUPABASE_SERVICE_ROLE_KEY: 'role', VERCEL_ENV: 'preview' };
  const own = compile('api/_mcp-token.ts'), H = {};
  new Function('exports', 'require', 'process', code)(H, (n) => (n === './_mcp-token' ? { ...own, mcpSecret: () => 's1' } : { createClient: () => ({ auth: { getUser: async (t) => ({ data: { user: t === 'none' ? null : { id: t } }, error: null }) }, from }) }), { env });
  const call = async (mode, who = 'u1') => { const r = await H.default(new Request('https://x.example/api/mcp-token', { method: 'POST', headers: { authorization: `Bearer ${who}` }, body: JSON.stringify({ mirProject: '00000000-0000-4000-8000-000000000001', mode }) })); return { status: r.status, ...(await r.json()) }; };
  const live = async (url) => { const c = await own.verifyMcpToken(url.split('/').pop(), 's1'); return own.isCurrentLink(c, links[0]?.rev ?? null); };

  assert.deepEqual(await call('look'), { status: 200, url: null, role: 'editor', lastUsedAt: null });
  assert.equal(links.length, 0, '보기만 해서는 만들지 않는다');
  const a = await call('issue');
  assert.match(a.url, /^https:\/\/mir-smart\.vercel\.app\/api\/mcp\/[\w-]+\.[\w-]+$/);
  assert.equal((await call(undefined)).url, a.url, '예전 화면(mode 없음)도 같은 주소');
  assert.equal((await call('look')).url, a.url);
  assert.equal(await live(a.url), true);
  const b = await call('renew');
  assert.notEqual(b.url, a.url);
  assert.deepEqual([await live(a.url), await live(b.url)], [false, true], '기존 주소는 바로 중지');
  assert.equal((await call('look')).url, b.url);
  assert.equal((await call('issue', 'stranger')).status, 403);
  assert.equal((await call('issue', 'none')).status, 401);
});

test('case store: latest judgement per target and kind replaces the old one, lessons accumulate', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  const setup = (() => {
    const code = ts.transpileModule(fs.readFileSync('src/lib/sim45d/setup.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const ex = {}; new Function('exports', 'require', code)(ex, () => ({})); return ex;
  })();
  const code = ts.transpileModule(fs.readFileSync('api/_mcp-store.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const S = {};
  new Function('exports', 'require', 'process', code)(S, n => ({ 'node:fs': { default: fs }, '@supabase/supabase-js': {}, '../src/lib/sim45d/setup.js': setup })[n], process);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-')), 'db.json');
  fs.writeFileSync(file, JSON.stringify({ projects: { p: { name: '5공구' } }, members: [{ user: 'u', project: 'p', role: 'editor' }] }));
  const st = S.fileStore(file);
  const c = (kind, title) => ({ projectId: 'p', setupId: 's1', structureKind: 'bridge', structure: '연제교 상선', kind, title, body: {}, source: 'x', tags: [], createdBy: 'u' });
  await st.addCase(c('rates', '단위공기 1'));
  await st.addCase(c('rates', '단위공기 2'));
  await st.addCase(c('lesson', '배운 점 1'));
  await st.addCase(c('lesson', '배운 점 2'));
  const all = await st.findCases({ limit: 10 });
  assert.deepEqual(all.map(x => x.title).sort(), ['단위공기 2', '배운 점 1', '배운 점 2']);
  assert.equal(all[0].projectName, '5공구');
  assert.deepEqual((await st.findCases({ kind: 'lesson', text: '연제교', limit: 10 })).length, 2);
  assert.equal(await st.role('u', 'p'), 'editor');
  assert.equal(await st.role('x', 'p'), null);
  assert.equal(await st.link('u', 'p'), null);
  const db = JSON.parse(fs.readFileSync(file, 'utf8')); db.links = [{ user: 'u', project: 'p', rev: 3, lastUsedAt: null }]; fs.writeFileSync(file, JSON.stringify(db));
  await st.touchLink('u', 'p');
  const l = await st.link('u', 'p');
  assert.equal(l.rev, 3);
  assert.ok(Date.now() - Date.parse(l.lastUsedAt) < 5000, '마지막 사용 시각');
});
