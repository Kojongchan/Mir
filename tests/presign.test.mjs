import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { AwsClient } from 'aws4fetch';

const code = ts.transpileModule(fs.readFileSync('api/_presign.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { presigner } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

const creds = { accessKeyId: 'AKIDEXAMPLE0123', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };
const datetime = '20261210T013045Z';
const urls = [
  'https://acct.r2.cloudflarestorage.com/bucket/abcDEF012/tiles3d-lite/files/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.glb',
  'https://bucket.acct.r2.cloudflarestorage.com/abcDEF012/tiles3d-lite/runs/1f2e-3d/tileset.json',
  'https://acct.r2.cloudflarestorage.com/bucket/abc/meta/7/p/12.json',
  "https://acct.r2.cloudflarestorage.com/bucket/odd name/(x)!'*.json",
];

test('the same signature aws4fetch gives, for every URL', async () => {
  const sign = await presigner({ ...creds, datetime });
  const client = new AwsClient({ ...creds, service: 's3', region: 'auto' });
  for (const url of urls) for (const expires of [600, 32400]) {
    const mine = new URL(await sign(url, expires));
    const theirs = new URL((await client.sign(`${url}?X-Amz-Expires=${expires}`, { method: 'GET', aws: { signQuery: true, datetime } })).url);
    for (const k of ['X-Amz-Algorithm', 'X-Amz-Credential', 'X-Amz-Date', 'X-Amz-Expires', 'X-Amz-SignedHeaders', 'X-Amz-Signature'])
      assert.equal(mine.searchParams.get(k), theirs.searchParams.get(k), `${k} of ${url}`);
    assert.equal(mine.origin + mine.pathname, theirs.origin + theirs.pathname);
  }
});

test('thousands of URLs sign quickly', async () => {
  const sign = await presigner(creds);
  const started = performance.now();
  await Promise.all(Array.from({ length: 3500 }, (_, i) => sign(`https://acct.r2.cloudflarestorage.com/bucket/m/files/${i}.glb`, 32400)));
  const ms = performance.now() - started;
  assert.ok(ms < 2000, `${Math.round(ms)} ms`);
  console.log(`3,500 URLs in ${Math.round(ms)} ms`);
});
