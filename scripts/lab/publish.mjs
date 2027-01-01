// 신엔진 시험(D41) 데이터 만들기 — GitHub Actions(.github/workflows/lab-clusters.yml)에서 돈다.
//   현장 이름 → 그 현장 통합모델(3D)의 모델(acc_default_urn) → 가벼운 타일(R2 <model>/tiles3d-lite, 읽기만) 받기
//   → 덩어리 단계 빌드(build.mjs) → R2 <model>/lab-clusters/files/<SHA-256>.<확장자> 에 없는 것만 올리기(내용 기준 저장)
//   → <model>/lab-clusters/current.json(v2: 파일 이름 → 내용 해시) → 새 목록에 없는 예전 것 지우기(lab-clusters 안에서만).
// 기존 타일·폴더는 읽기만 하고 쓰지 않는다. 로그에 현장·모델 식별자를 남기지 않는다(공개 저장소).
//   env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET
//   node scripts/lab/publish.mjs --project "<현장 이름>" [--jobs 4] [--work <폴더>] [--dry 1]
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { cacheKey } from '../cache-key.mjs';
import { checkStorageBudget } from '../storage-budget.mjs';

const env = process.env;
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const here = path.dirname(fileURLToPath(import.meta.url));
let projectName = arg('project', '');
if (!projectName) {
  try { projectName = JSON.parse(fs.readFileSync(path.resolve(here, '../../.github/lab-request.json'), 'utf8')).project ?? ''; } catch { /* 없음 */ }
}
if (!projectName) throw new Error('현장 이름(--project)이 없습니다.');
const jobs = Number(arg('jobs', Math.max(1, os.cpus().length)));
const work = path.resolve(arg('work', path.join(os.tmpdir(), 'mir-lab')));
const dry = arg('dry', '') === '1';
for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'])
  if (!env[k]) throw new Error(`환경변수 ${k} 가 없습니다.`);

// 1) 현장 → 통합모델(3D) 모델
const q = `${env.SUPABASE_URL}/rest/v1/projects?select=id,acc_default_urn&name=eq.${encodeURIComponent(projectName)}`;
const rows = await (await fetch(q, { headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` } })).json();
if (!Array.isArray(rows) || rows.length !== 1) throw new Error(`이름이 「${projectName}」인 현장을 하나로 찾지 못했습니다(${Array.isArray(rows) ? rows.length : '오류'}).`);
const urn = rows[0].acc_default_urn;
if (!urn) throw new Error('이 현장에 통합모델(3D) 모델이 지정되어 있지 않습니다.');

// 2) R2
const { S3Client, GetObjectCommand, PutObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } = await import('@aws-sdk/client-s3');
const client = new S3Client({ region: 'auto', endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY } });
const Bucket = env.R2_BUCKET;
const missing = (e) => e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404;
async function getBytes(Key) {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await client.send(new GetObjectCommand({ Bucket, Key }));
      const b = Buffer.from(await r.Body.transformToByteArray());
      return b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b, { maxOutputLength: 1024 * 1048576 }) : b;
    } catch (e) {
      if (missing(e)) return null;
      if (attempt >= 4) throw e;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
}
const getJson = async (Key) => { const b = await getBytes(Key); return b ? JSON.parse(b.toString()) : null; };
async function put(Key, Body, ContentType) {
  for (let attempt = 0; ; attempt++) {
    try { await client.send(new PutObjectCommand({ Bucket, Key, Body, ContentType, ContentLength: Body.length })); return; }
    catch (e) { if (attempt >= 4) throw e; await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt)); }
  }
}
async function listAll(Prefix) {
  const out = [];
  let token;
  do {
    const r = await client.send(new ListObjectsV2Command({ Bucket, Prefix, ContinuationToken: token }));
    for (const o of r.Contents ?? []) out.push({ key: o.Key, size: o.Size });
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return out;
}
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

// 모델 폴더(api/aps-convert.ts·build-tiles3d.mjs 와 같은 규칙, 읽기만): 새 열쇠, 그 별칭(alias.json)이 있으면 별칭 쪽.
let prefix = cacheKey(urn);
let lite = await getJson(`${prefix}/tiles3d-lite/current.json`);
if (!lite) {
  const alias = await getJson(`${prefix}/alias.json`);
  if (alias && alias.urn === urn && /^[A-Za-z0-9]{1,64}$/.test(alias.prefix ?? '')) {
    prefix = alias.prefix;
    lite = await getJson(`${prefix}/tiles3d-lite/current.json`);
  }
}
if (!lite || !/^runs\/[a-zA-Z0-9-]+$/.test(lite.run ?? '') || !Array.isArray(lite.files)) throw new Error('이 모델의 가벼운 타일(tiles3d-lite)이 없습니다.');
console.log(`가벼운 타일: 기록 v${lite.v} · 파일 ${lite.files.length}개 · 만든 때 ${lite.builtAt ?? '?'}`);

// 3) 받기
const src = path.join(work, 'src'), out = path.join(work, 'out');
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(path.join(src, 'c'), { recursive: true });
const keyOf = (p) => {
  if (lite.v === 2 && p.startsWith('c/')) { const h = lite.hash?.[p]; return /^[0-9a-f]{64}$/.test(h ?? '') ? `${prefix}/tiles3d-lite/files/${h}.glb` : null; }
  return `${prefix}/tiles3d-lite/${lite.run}/${p}`;
};
const wanted = lite.files.filter((p) => typeof p === 'string' && (p === 'tileset.json' || /^c\/[a-z]\d+(?:-\d+)?\.glb$/.test(p)));
let got = 0, gotBytes = 0;
const t0 = Date.now();
await pool(wanted, 24, async (p) => {
  const k = keyOf(p);
  if (!k) throw new Error(`파일 열쇠 없음: ${p}`);
  const b = await getBytes(k);
  if (!b) throw new Error(`파일 없음: ${p}`);
  fs.writeFileSync(path.join(src, p), b);
  got++; gotBytes += b.length;
  if (got % 500 === 0) console.log(`받기 ${got}/${wanted.length} · ${(gotBytes / 1048576).toFixed(0)} MB`);
});
console.log(`받기 끝: ${got}개 · ${(gotBytes / 1048576).toFixed(0)} MB · ${Math.round((Date.now() - t0) / 1000)} s`);

// 4) 덩어리 빌드 — 기본 v1(build.mjs: 변환본 타일마다). 요청 builder: "blocks" = v2(blocks.mjs: 공간 블록 · 합치며 줄이기),
//    builder: "dag" = v3(dag.mjs: 모델 전체 단계 그래프 · 엇갈린 창 · 같은 부재 안 이음).
let request = {};
try { request = JSON.parse(fs.readFileSync(path.resolve(here, '../../.github/lab-request.json'), 'utf8')) ?? {}; } catch { /* 없음 */ }
const builder = arg('builder', '') || request.builder || '';
const blocks = builder === 'blocks', dag = builder === 'dag';
const buildArgs = [path.join(here, dag ? 'dag.mjs' : blocks ? 'blocks.mjs' : 'build.mjs'), '--in', src, '--out', out, '--jobs', String(jobs)];
if (blocks || dag) {
  buildArgs.push('--work', path.resolve(arg('blocks-work', path.join(work, 'blocks'))));
  // 잎 블록 삼각형 상한(시험에서 쓴 값 10만이 기본)
  const leaf = Number(arg('leaf', '') || request.leaf || 100000);
  if (Number.isFinite(leaf) && leaf >= 10000) buildArgs.push('--leaf', String(Math.round(leaf)));
}
if (dag) {
  // 창(한 번에 줄이는 덩어리 수): 클수록 창 경계 잠금이 적다(시험 8192)
  const win = Number(arg('window', '') || request.window || 8192);
  if (Number.isFinite(win) && win >= 512) buildArgs.push('--window', String(Math.round(win)));
  // 주 스레드는 전체 덩어리 요약을 들고 있어 큰 힙, 작업자는 2 GB(작게 두어야 자주 비운다 — 4 GB 에선 16 GB 기계가 메모리 부족)
  // GitHub 빌드 컴퓨터(4코어·16 GB)에서 주 6 GB + 작업자 4 × 2 GB 로 메모리가 바닥나 빌드 컴퓨터 연결이 끊겼다(12-11) →
  // 주 4 GB + 작업자 3 × 2 GB(최대 약 10 GB).
  buildArgs.unshift('--max-old-space-size=4096');
  process.env.LAB_WORKER_MB = process.env.LAB_WORKER_MB || '2048';
  const j = buildArgs.indexOf('--jobs');
  if (j > 0 && Number(buildArgs[j + 1]) > 3) buildArgs[j + 1] = '3';
}
console.log(`빌더: ${dag ? 'v3 전역 단계 그래프(dag.mjs)' : blocks ? 'v2 공간 블록(blocks.mjs)' : 'v1 타일마다(build.mjs)'}`);
const r = spawnSync(process.execPath, buildArgs, { stdio: 'inherit' });
if (r.status !== 0) throw new Error(`빌드 실패(${r.status})`);
const index = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8'));
const files = fs.readdirSync(out, { recursive: true }).map(String).filter((f) => fs.statSync(path.join(out, f)).isFile()).map((f) => f.split(path.sep).join('/'));
const bytes = files.reduce((a, f) => a + fs.statSync(path.join(out, f)).size, 0);
console.log(`빌드 끝: 파일 ${files.length}개 · ${(bytes / 1048576).toFixed(0)} MB · 타일 ${index.tiles.length} · 지형 ${index.terrain?.length ?? 0}`);
if (dry) { console.log('시험 실행(--dry 1): 올리지 않음'); process.exit(0); }

// 5) 내용 기준 저장: 파일은 <model>/lab-clusters/files/<SHA-256>.<확장자> 에 한 번만 — 다시 만들 때 바뀐 파일만 올린다.
const base = `${prefix}/lab-clusters`;
const ext = (f) => (f.endsWith('.json') ? '.json' : f.endsWith('.glb') ? '.glb' : '.bin');
const hash = {}, size = {};
for (const f of files) {
  const b = fs.readFileSync(path.join(out, f));
  hash[f] = createHash('sha256').update(b).digest('hex');
  size[f] = b.length;
}
const labKey = (f) => `${base}/files/${hash[f]}${ext(f)}`;
let existing = await listAll(`${base}/`);
const present = new Set(existing.map((o) => o.key));
const toSend = files.filter((f) => !present.has(labKey(f)));
const sendBytes = toSend.reduce((a, f) => a + size[f], 0);
console.log(`올릴 파일: ${toSend.length}/${files.length}개 · ${(sendBytes / 1048576).toFixed(0)} MB (이미 있는 같은 내용 ${files.length - toSend.length}개)`);

// 6) 용량 확인(무료 10 GB 안: 9.8 GB 상한). 모자라면 이 시험 데이터 폴더 안의, 새 목록에 없는 예전 것부터 지운다(시험 메뉴는 그동안 비어 있을 수 있음).
const listPage = async (token) => client.send(new ListObjectsV2Command({ Bucket, ContinuationToken: token }));
const keep = new Set(files.map(labKey));
const removeStale = async () => {
  const stale = existing.filter((o) => !keep.has(o.key) && o.key !== `${base}/current.json`);
  for (let i = 0; i < stale.length; i += 1000) {
    const batch = stale.slice(i, i + 1000);
    await client.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: batch.map((o) => ({ Key: o.key })), Quiet: true } }));
  }
  existing = existing.filter((o) => keep.has(o.key) || o.key === `${base}/current.json`);
  return stale;
};
let budget;
try { budget = await checkStorageBudget(listPage, sendBytes); }
catch (e) {
  const staleBytes = existing.filter((o) => !keep.has(o.key) && o.key !== `${base}/current.json`).reduce((a, o) => a + o.size, 0);
  if (!staleBytes) throw e;
  console.log(`용량이 모자라 이 시험 데이터 폴더의 예전 것(${(staleBytes / 1048576).toFixed(0)} MB)을 먼저 지웁니다 — 기존 3D 타일·다른 폴더는 그대로.`);
  await removeStale();
  budget = await checkStorageBudget(listPage, sendBytes);
}
console.log(`저장소: 지금 ${(budget.bytes / 1e9).toFixed(2)} GB + 올림 ${(sendBytes / 1e9).toFixed(2)} GB = ${(budget.projectedBytes / 1e9).toFixed(2)} GB (상한 ${(budget.limit / 1e9).toFixed(1)} GB)`);

// 7) 올리기(없는 것만)
let sent = 0, sentBytes = 0;
const t1 = Date.now();
await pool(toSend, 16, async (f) => {
  const body = fs.readFileSync(path.join(out, f));
  await put(labKey(f), body, f.endsWith('.json') ? 'application/json' : f.endsWith('.glb') ? 'model/gltf-binary' : 'application/octet-stream');
  sent++; sentBytes += body.length;
  if (sent % 200 === 0) console.log(`올리기 ${sent}/${toSend.length} · ${(sentBytes / 1048576).toFixed(0)} MB`);
});
console.log(`올리기 끝: ${sent}개 · ${(sentBytes / 1048576).toFixed(0)} MB · ${Math.round((Date.now() - t1) / 1000)} s`);
const run = `${new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)}-${randomUUID().slice(0, 8)}`;
const current = { v: 2, kind: 'mir-lab-clusters', run, files, hash, bytes, builtAt: new Date().toISOString(), source: { liteRun: lite.run, liteBuiltAt: lite.builtAt ?? null }, totals: index.totals };
await put(`${base}/current.json`, Buffer.from(JSON.stringify(current)), 'application/json');
console.log(`공개: ${run}`);

// 8) 새 목록에 없는 예전 것 정리(이 시험 데이터 폴더 안에서만)
const removed = await removeStale();
console.log(`예전 것 정리: ${removed.length}개 · ${(removed.reduce((a, o) => a + o.size, 0) / 1048576).toFixed(0)} MB`);
