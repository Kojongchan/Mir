// 이미 있는 속성 색인(<prefix>/meta/runs/<gen>)에 작은 색인 두 파일을 더한다(scripts/meta-quick.mjs). 모델 변환·APS 를 다시 하지 않는다.
//   MODEL_CACHE_PREFIX=<모델> 또는 'all'(색인이 있는 모델 모두). 쓰는 것: cols.json · find.json 추가, meta/current.json 에 quick:1.
// 이미 있으면 건너뛴다(FORCE=1 이면 다시).
import { S3Client, GetObjectCommand, PutObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { gunzipSync } from 'node:zlib';
import { checkStorageBudget } from './storage-budget.mjs';
import { quickFiles } from './meta-quick.mjs';

const env = process.env, want = env.MODEL_CACHE_PREFIX || '';
if (want !== 'all' && !/^[A-Za-z0-9]{1,40}$/.test(want)) throw new Error('Invalid cache identifier');
const client = new S3Client({ region: 'auto', endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY } }), Bucket = env.R2_BUCKET;
const missing = (e) => e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404;
const getJson = async (Key) => {
  for (let attempt = 1; ; attempt++) {
    try {
      const b = Buffer.from(await (await client.send(new GetObjectCommand({ Bucket, Key }))).Body.transformToByteArray());
      return JSON.parse((b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b).toString()); // 조각은 gzip 으로 들어 있다
    } catch (e) {
      if (missing(e)) return null;
      if (attempt === 4) throw e;
      await new Promise((r) => setTimeout(r, attempt * 1000));
    }
  }
};
const usable = (m) => m?.v === 1 && /^runs\/[a-zA-Z0-9-]+$/.test(m.gen) && Number.isSafeInteger(m.shardCount) && m.shardCount > 0;

async function add(prefix) {
  const pointer = await getJson(`${prefix}/meta/current.json`);
  if (!usable(pointer)) return '속성 색인 없음';
  if (pointer.quick === 1 && env.FORCE !== '1') return '이미 있음';
  const dir = `${prefix}/meta/${pointer.gen}`, tree = await getJson(`${dir}/tree.json`);
  if (!Array.isArray(tree?.parent)) return '모델 트리 없음';
  const shards = new Array(pointer.shardCount).fill(null);
  let k = 0;
  await Promise.all(Array.from({ length: 16 }, async () => { for (let i = k++; i < shards.length; i = k++) shards[i] = await getJson(`${dir}/p/${i}.json`) ?? {}; }));
  const files = quickFiles(shards, tree.parent);
  if (!files.length) return '만들지 못함';
  await checkStorageBudget((tok) => client.send(new ListObjectsV2Command({ Bucket, MaxKeys: 1000, ...(tok ? { ContinuationToken: tok } : {}) })), files.reduce((n, [, b]) => n + b.length, 0));
  for (const [name, Body] of files) await client.send(new PutObjectCommand({ Bucket, Key: `${dir}/${name}`, Body, ContentType: 'application/json', ContentEncoding: 'gzip' }));
  // 그 사이 색인이 새로 만들어졌으면 건드리지 않는다(새 색인은 스스로 작은 색인을 만든다).
  const now = await getJson(`${prefix}/meta/current.json`);
  if (now?.gen !== pointer.gen) return '그 사이 색인이 바뀜';
  await client.send(new PutObjectCommand({ Bucket, Key: `${prefix}/meta/current.json`, ContentType: 'application/json', Body: JSON.stringify({ ...now, quick: 1 }) }));
  return '더함';
}

let list = [want];
if (want === 'all') {
  list = [];
  let tok;
  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket, Delimiter: '/', MaxKeys: 1000, ...(tok ? { ContinuationToken: tok } : {}) }));
    for (const p of page.CommonPrefixes ?? []) if (/^[A-Za-z0-9]{1,40}\/$/.test(p.Prefix)) list.push(p.Prefix.slice(0, -1));
    tok = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (tok);
}
let failed = 0;
for (const prefix of list) { try { console.log(`${prefix.slice(0, 8)}…: ${await add(prefix)}`); } catch (e) { failed++; console.error(`${prefix.slice(0, 8)}…: 실패 ${e.message}`); } }
if (failed) process.exitCode = 1;
