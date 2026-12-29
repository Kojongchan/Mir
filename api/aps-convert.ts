// =====================================================================
// MIR_VDC — ACC(APS) 모델 → (신규 3D뷰: xeokit) 게이트웨이.
//
// 변환은 기존 검증된 파이프라인 재사용(GitHub Actions: convert-4d.yml →
// scripts/convert4d.mjs → SVF→GLB). 결과 GLB 는 **Cloudflare R2**(무료 10GB·
// egress 무료·파일당 50MB 제한 없음)에 저장한다(Supabase 무료 50MB 벽 회피).
//   저장 경로: R2  <bucket>/<urn40>/model.glb  (+ 실패 시 error.json)
// 변환은 모델당 1회(캐시 공유) — 이후 모든 사용자는 R2 presigned URL 로 즉시 로드.
//
// 이 함수(edge): 인증=Supabase 세션 / 저장소=R2(aws4fetch 서명).
//   GET  /api/aps-convert?urn=...  → {ready,url} | {failed,error} | {ready:false}
//   POST /api/aps-convert {urn,force} → 캐시 없으면 워크플로 dispatch → {status:'processing'}
//
// Required env: SUPABASE_URL(or VITE_) / SUPABASE_SERVICE_ROLE_KEY /
//   GH_REPO / GH_TOKEN / GH_REF /
//   R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_BUCKET
// =====================================================================
import { createClient } from '@supabase/supabase-js';
import { AwsClient } from 'aws4fetch';
import { presigner } from './_presign';

export const config = { runtime: 'edge' };

const SUPABASE_URL = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const GH_REPO = process.env.GH_REPO;
const GH_TOKEN = process.env.GH_TOKEN;
const GH_REF = process.env.GH_REF || process.env.VERCEL_GIT_COMMIT_REF;
// Cache browsing remains available. Workflow execution is disabled unless operations explicitly enable it.
const CONVERSION_ENABLED = process.env.ENABLE_MODEL_CONVERSION === 'true';
const WORKFLOW_FILE = 'convert-4d.yml';

const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID;
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID;
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY;
const R2_BUCKET = process.env.R2_BUCKET;
const R2_ENDPOINT = `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;

// scripts/cache-key.mjs 와 **동일한** 캐시 키 규약(반드시 일치): 전체 URN(버전 포함)의 SHA-256 앞 40자.
async function cacheKey(urn: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(urn));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('').slice(0, 40);
}
// 이전 규약: base64 URN 영숫자 앞 40자 = "urn:adsk.wipprod:fs.file:vf." + ID 2글자 → 버전·다른 파일이 충돌.
// 읽기 호환 전용(새 데이터는 쓰지 않음).
const legacyCacheKey = (urn: string) => urn.replace(/[^a-zA-Z0-9]/g, '').slice(0, 40);
// Files of a published 3D Tiles run that get a signed URL (names written by scripts/build-tiles3d.mjs: f/d/h/t/g<n>,
// in-between levels m<k>-<n>). ui-check signs by the same pattern, read from this line.
const TILES3D_FILE = /^(?:tileset\.json|objects\.bin|c\/[a-z]\d+(?:-\d+)?\.glb)$/;
// current.json v2: a tile file c/<name>.glb is stored once by its content, <tiles3d folder>/files/<SHA-256>.glb.
const TILES3D_HASH = /^[0-9a-f]{64}$/;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function supa() {
  return createClient(SUPABASE_URL as string, SERVICE_ROLE as string, {
    auth: { persistSession: false },
  });
}

// One client per instance: it keeps the day's signing key, so signing the 3,682 URLs of a tileset does not derive it
// again for each one (25 % of the signing time in a local measurement).
let r2Client: AwsClient | null = null;
function r2() {
  r2Client ??= new AwsClient({
    accessKeyId: R2_ACCESS_KEY_ID as string,
    secretAccessKey: R2_SECRET_ACCESS_KEY as string,
    service: 's3',
    region: 'auto',
  });
  return r2Client;
}
const objUrl = (key: string) => `${R2_ENDPOINT}/${R2_BUCKET}/${key}`;
// The same object under the bucket's own host name. Browsers open at most 6 HTTP/1.1 connections per host, and 3D
// Tiles loading is bound by request latency (many small files): two hosts double the downloads in flight.
const altObjUrl = (key: string) => (/^[a-z0-9-]+$/.test(R2_BUCKET ?? '') ? `https://${R2_BUCKET}.${R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${key}` : objUrl(key));

async function r2Head(key: string): Promise<boolean> {
  const res = await r2().fetch(objUrl(key), { method: 'HEAD' });
  return res.ok;
}
async function r2PresignGet(key: string, expires = 3600, altHost = false): Promise<string> {
  const signed = await r2().sign(`${altHost ? altObjUrl(key) : objUrl(key)}?X-Amz-Expires=${expires}`, {
    method: 'GET',
    aws: { signQuery: true },
  });
  return signed.url;
}
async function r2PutJson(key: string, value: unknown, onlyIfAbsent = false): Promise<boolean> {
  const res = await r2().fetch(objUrl(key), { method: 'PUT', body: JSON.stringify(value),
    headers: { 'content-type': 'application/json', ...(onlyIfAbsent ? { 'if-none-match': '*' } : {}) } });
  return res.ok;
}
/**
 * Cache directory for this exact URN. A legacy directory (shared key) is used only by the URN that
 * owns it: the first URN to open it after this change claims it (claim.json, write-if-absent) and gets
 * an alias; any other version/file sharing the legacy key is treated as uncached under its own key.
 * Nothing is copied or deleted.
 */
async function resolveCacheDir(urn: string): Promise<string>;
async function resolveCacheDir(urn: string, readOnly: true): Promise<string | null>;
/** `readOnly`: null where finding it would write (the first claim of a legacy folder) — answered after the session check. */
async function resolveCacheDir(urn: string, readOnly = false): Promise<string | null> {
  const key = await cacheKey(urn);
  // 세 확인과 별칭 읽기를 함께(차례로 하면 R2 왕복 네 번).
  const [found, aliasText] = await Promise.all([
    Promise.all([r2Head(`${key}/xkt/manifest.json`), r2Head(`${key}/model.glb`), r2Head(`${key}/error.json`)]).then(r => r.some(Boolean)),
    r2GetText(`${key}/alias.json`),
  ]);
  if (found) return key;
  const owns = (text: string | null) => {
    try { return text ? (JSON.parse(text) as { urn?: string }).urn === urn : false; } catch { return false; }
  };
  const legacy = legacyCacheKey(urn);
  if (!/^[A-Za-z0-9]{1,40}$/.test(legacy)) return key;
  // A legacy claim ({ urn, prefix: legacy }) or the same file uploaded elsewhere ({ urn, prefix: <that model>, sameFile }).
  if (owns(aliasText)) return aliasPrefix(aliasText) ?? legacy;
  if (!(await r2Head(`${legacy}/xkt/manifest.json`) || await r2Head(`${legacy}/model.glb`))) return key;
  let claimText = await r2GetText(`${legacy}/claim.json`);
  if (readOnly) return null; // taking it writes claim.json and alias.json: after the session check
  if (!claimText) {
    await r2PutJson(`${legacy}/claim.json`, { urn, claimedAt: new Date().toISOString() }, true);
    claimText = await r2GetText(`${legacy}/claim.json`);
  }
  if (!owns(claimText)) return key;
  await r2PutJson(`${key}/alias.json`, { urn, prefix: legacy });
  return legacy;
}
function aliasPrefix(text: string | null): string | null {
  try {
    const prefix = text ? (JSON.parse(text) as { prefix?: unknown }).prefix : null;
    return typeof prefix === 'string' && /^[A-Za-z0-9]{1,64}$/.test(prefix) ? prefix : null;
  } catch { return null; }
}

// ── 같은 파일의 다른 업로드본(예: 다른 ACC 프로젝트에 복사한 같은 모델)은 이미 만든 자체 엔진 타일을 함께 쓴다 ──
// 파일 정체 = ACC 버전의 이름 + 바이트 수(APS Data Management, 2-legged). 타일을 연 모델은 files/<sha256(이름|크기)>.json 에
// 등록되고, 타일이 없는 버전이 같은 이름·크기면 그 모델 폴더로 별칭(alias.json)을 단다. 복사·삭제 없음(저장 공간 그대로).
const APS_CLIENT_ID = process.env.APS_CLIENT_ID;
const APS_CLIENT_SECRET = process.env.APS_CLIENT_SECRET;
type FileIdentity = { name: string; size: number };
async function fileIdentity(project: string | null, urn: string): Promise<FileIdentity | null> {
  if (!project || !/^b\.[0-9a-f-]{36}$/i.test(project) || !APS_CLIENT_ID || !APS_CLIENT_SECRET) return null;
  try {
    const version = atob(urn.replace(/-/g, '+').replace(/_/g, '/'));
    if (!/^urn:adsk\.wipprod:fs\.file:vf\.[\w-]+\?version=\d+$/.test(version)) return null;
    const t = await fetch('https://developer.api.autodesk.com/authentication/v2/token', {
      method: 'POST',
      headers: { authorization: `Basic ${btoa(`${APS_CLIENT_ID}:${APS_CLIENT_SECRET}`)}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'data:read' }),
    });
    const token = ((await t.json()) as { access_token?: string }).access_token;
    if (!t.ok || !token) return null;
    const r = await fetch(`https://developer.api.autodesk.com/data/v1/projects/${encodeURIComponent(project)}/versions/${encodeURIComponent(version)}`,
      { headers: { authorization: `Bearer ${token}` } });
    if (!r.ok) return null;
    const a = ((await r.json()) as { data?: { attributes?: { displayName?: string; name?: string; storageSize?: number } } }).data?.attributes;
    const name = a?.displayName ?? a?.name, size = a?.storageSize;
    return name && typeof size === 'number' && size > 0 ? { name, size } : null;
  } catch { return null; }
}
async function identityKey(id: FileIdentity): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${id.name}|${id.size}`));
  return `files/${Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')}.json`;
}
/** A model whose tiles were opened: registered under its file identity (once). */
async function registerFile(project: string | null, urn: string): Promise<void> {
  const id = await fileIdentity(project, urn);
  if (!id) return;
  const key = await identityKey(id);
  if (!(await r2Head(key))) await r2PutJson(key, { urn, ...id, registeredAt: new Date().toISOString() }, true);
}
/** No tiles for this version: the folder of the same file uploaded elsewhere (now aliased to it), or null. */
async function shareSameFile(project: string | null, urn: string, folder: string): Promise<string | null> {
  const id = await fileIdentity(project, urn);
  if (!id) return null;
  let entry: { urn?: string } | null;
  try { entry = JSON.parse((await r2GetText(await identityKey(id))) ?? 'null'); } catch { entry = null; }
  if (!entry?.urn || entry.urn === urn) return null;
  const dir = await resolveCacheDir(entry.urn);
  if (!(await r2Head(`${dir}/${folder}/current.json`))) return null;
  await r2PutJson(`${await cacheKey(urn)}/alias.json`, { urn, prefix: dir, sameFile: { ...id, from: entry.urn }, sharedAt: new Date().toISOString() });
  return dir;
}

async function r2GetText(key: string): Promise<string | null> {
  const res = await r2().fetch(objUrl(key));
  return res.ok ? await res.text() : null;
}
// R2 무료 한도(10GB)에 임박하면 변환 전 경고하기 위해 총 사용량을 잰다.
const FREE_BYTES = 10e9;
const WARN_BYTES = 9e9; // 9GB 부터 경고
async function r2TotalSize(): Promise<number> {
  const client = r2();
  let total = 0;
  let token = '';
  for (let i = 0; i < 50; i++) {
    const u =
      `${R2_ENDPOINT}/${R2_BUCKET}?list-type=2&max-keys=1000` +
      (token ? `&continuation-token=${encodeURIComponent(token)}` : '');
    const res = await client.fetch(u);
    if (!res.ok) throw new Error('저장소 사용량을 확인하지 못했습니다.');
    const xml = await res.text();
    for (const m of xml.matchAll(/<Size>(\d+)<\/Size>/g)) total += Number(m[1]);
    if (!/<IsTruncated>true<\/IsTruncated>/.test(xml)) return total;
    const nt = xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/);
    if (!nt) throw new Error('저장소 사용량 페이지 정보가 없습니다.');
    token = nt[1];
  }
  throw new Error('저장소 사용량 조회 한도를 넘었습니다.');
}

type Focus = { center: [number, number, number]; half: [number, number, number] };
type MotionTile = { url: string; byteLength: number; policy: string; members?: number };
type Tile = { url: string; aabb: number[]; byteLength?: number; motion?: MotionTile; far?: MotionTile };
/** Model tree + property shards (scripts/build-meta-index.mjs), when built for this model. */
type MetaIndex = { tree: string; shardSize: number; shardCount: number; objects: number; alias?: string; quick?: { cols: string; find: string } };
type MetaPointer = { v: number; gen: string; shardSize: number; shardCount: number; objects?: number; alias?: string; quick?: number };
/** 미리 만든 작은 색인(src/viewer/QuickIndex.ts) — 구조물 순 트리·물량·4D 연결용. */
async function quickFiles(dir: string, m: MetaPointer, expires: number): Promise<{ quick?: { cols: string; find: string } }> {
  if (m.quick !== 1) return {};
  const [cols, find] = await Promise.all([r2PresignGet(`${dir}/meta/${m.gen}/cols.json`, expires), r2PresignGet(`${dir}/meta/${m.gen}/find.json`, expires)]);
  return { quick: { cols, find } };
}
async function readMetaPointer(dir: string): Promise<MetaPointer | null> {
  const text = await r2GetText(`${dir}/meta/current.json`);
  if (!text) return null;
  try {
    const m = JSON.parse(text) as MetaPointer;
    return m.v === 1 && /^runs\/[a-zA-Z0-9-]+$/.test(m.gen) && Number.isSafeInteger(m.shardSize) && m.shardSize > 0 &&
      Number.isSafeInteger(m.shardCount) && m.shardCount >= 0 ? m : null;
  } catch { return null; }
}
async function metaIndex(dir: string, expires = 3600, pointer?: MetaPointer | null): Promise<MetaIndex | undefined> {
  const m = pointer === undefined ? await readMetaPointer(dir) : pointer;
  if (!m) return undefined;
  // Owners of fragments the converter renamed `entity-N` (scripts/build-entity-alias.mjs), when built.
  const alias = typeof m.alias === 'string' && /^alias\/[a-zA-Z0-9-]+\.json$/.test(m.alias)
    ? { alias: await r2PresignGet(`${dir}/meta/${m.alias}`, expires) } : {};
  return { tree: await r2PresignGet(`${dir}/meta/${m.gen}/tree.json`, expires), shardSize: m.shardSize, shardCount: m.shardCount, objects: m.objects ?? 0, ...alias, ...await quickFiles(dir, m, expires) };
}
/** A tileset's signed file list kept beside it in R2 (`<model>/<tiles3d folder>/signed.json`), see the tiles3d answer. */
type SignedTileset = { v: 1; run: string; metaKey: string; expiresAt: number; urls: Record<string, string>; meta?: MetaIndex };
const SIGNED_FOR_S = 9 * 3600;
const SIGNED_REUSE_S = 6 * 3600;
type CacheState =
  | { ready: true; xkt: true; urls: string[]; navUrls?: string[]; tiles?: Tile[]; baseUrls?: string[]; instUrls?: string[]; lod1Url?: string; focus?: Focus; meta?: MetaIndex }
  | { ready: true; url: string; focus?: Focus }
  | { failed: true; error: string }
  | { ready: false };

async function readFocus(dir: string): Promise<Focus | undefined> {
  const focusText = await r2GetText(`${dir}/focus.json`);
  if (!focusText) return undefined;
  try {
    return JSON.parse(focusText) as Focus;
  } catch {
    return undefined;
  }
}

/**
 * R2 캐시 상태 조회. 우선순위:
 *  1) xkt/manifest.json → XKT 파이프라인(분할 XKT). 각 파일 presigned URL 배열 반환.
 *  2) model.glb → 구 단일 GLB 경로(DWG 등).
 *  3) error.json → 실패. 없으면 처리중.
 */
async function cacheState(urn: string): Promise<CacheState> {
  const dir = await resolveCacheDir(urn);
  const manifestText = await r2GetText(`${dir}/xkt/manifest.json`);
  if (manifestText) {
    try {
      const { xktFiles, navFiles, lod1, tiles, base, inst, focus: manifestFocus } = JSON.parse(manifestText) as { xktFiles: string[]; navFiles?: string[]; lod1?: string | null; tiles?: { n: string; aabb: number[]; byteLength?: number; motion?: { n: string; byteLength: number; policy: string; members?: number }; far?: { n: string; byteLength: number; policy: string; members?: number } }[]; base?: string[]; inst?: string[]; focus?: Focus | null };
      if (Array.isArray(xktFiles) && xktFiles.length > 0) {
        const urls = await Promise.all(xktFiles.map((f) => r2PresignGet(`${dir}/xkt/${f}`)));
        const navUrls = Array.isArray(navFiles) && navFiles.length > 0
          ? await Promise.all(navFiles.map((f) => r2PresignGet(`${dir}/xkt/${f}`)))
          : undefined;
        // 타일(뷰 종속 스트리밍): 각 타일 presigned URL + AABB(뷰어 컬링용).
        const tileList = Array.isArray(tiles) && tiles.length > 0
          ? await Promise.all(tiles.map(async (t) => ({ url: await r2PresignGet(`${dir}/xkt/${t.n}`), aabb: t.aabb, byteLength: t.byteLength,
            ...((t.motion?.policy === 'component-border-v1' || t.motion?.policy === 'merged-light-v2') && /^runs\/[a-zA-Z0-9-]+\/(?:motion|light)?\d+\.xkt$/.test(t.motion.n) && Number.isFinite(t.motion.byteLength) && t.motion.byteLength > 0
              ? { motion: { url: await r2PresignGet(`${dir}/xkt/${t.motion.n}`), byteLength: t.motion.byteLength, policy: t.motion.policy, members: t.motion.members } } : {}),
            // Whole-site level: one merged file per tile, always resident in the viewer.
            ...(/^merged-far-v[45]$/.test(t.far?.policy ?? '') && !!t.far && /^runs\/[a-zA-Z0-9-]+\/far\d+\.xkt$/.test(t.far.n) && Number.isFinite(t.far.byteLength) && t.far.byteLength > 0
              ? { far: { url: await r2PresignGet(`${dir}/xkt/${t.far.n}`), byteLength: t.far.byteLength, policy: t.far.policy, members: t.far.members } } : {}) })))
          : undefined;
        // 지형 항상로드 베이스.
        const baseUrls = Array.isArray(base) && base.length > 0
          ? await Promise.all(base.map((f) => r2PresignGet(`${dir}/xkt/${f}`)))
          : undefined;
        // 인스턴스 레이어(반복 구조물 뼈대, 항상 로드).
        const instUrls = Array.isArray(inst) && inst.length > 0
          ? await Promise.all(inst.map((f) => r2PresignGet(`${dir}/xkt/${f}`)))
          : undefined;
        const lod1Url = lod1 ? await r2PresignGet(`${dir}/xkt/${lod1}`) : undefined;
        return { ready: true, xkt: true, urls, navUrls, tiles: tileList, baseUrls, instUrls, lod1Url, focus: manifestFocus ?? await readFocus(dir),
          meta: await metaIndex(dir) };
      }
    } catch {
      /* 매니페스트 파손 — GLB/실패 경로로 폴백 */
    }
  }
  if (await r2Head(`${dir}/model.glb`)) {
    const url = await r2PresignGet(`${dir}/model.glb`);
    let focus: Focus | undefined;
    const focusText = await r2GetText(`${dir}/focus.json`);
    if (focusText) {
      try {
        focus = JSON.parse(focusText) as Focus;
      } catch {
        /* 무시 */
      }
    }
    return { ready: true, url, focus };
  }
  const errText = await r2GetText(`${dir}/error.json`);
  if (errText) {
    let error = '변환 실패';
    try {
      error = (JSON.parse(errText) as { error?: string }).error ?? error;
    } catch {
      /* 무시 */
    }
    return { failed: true, error };
  }
  return { ready: false };
}

// DWG 는 솔리드 + 선/점을 모두 보여줘야 하므로 선 유지('1'), 그 외(IFC/RVT/NWD)는
// 엣지선 잡음을 제외('0'). 파일명 확장자로 판단한다.
function includeLinesFor(name: string): '0' | '1' {
  const ext = (name.split('.').pop() || '').toLowerCase();
  return ext === 'dwg' ? '1' : '0';
}

async function dispatchConvert(
  inputs: Record<string, string>,
): Promise<{ ok: boolean; status: number; body: string }> {
  const res = await fetch(
    `https://api.github.com/repos/${GH_REPO}/actions/workflows/${WORKFLOW_FILE}/dispatches`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${GH_TOKEN}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'mir-vdc',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ref: GH_REF, inputs }),
    },
  );
  const body = res.ok ? '' : await res.text().catch(() => '');
  return { ok: res.ok, status: res.status, body };
}

/** Tileset folders to look in, first found wins (variant=lite falls back to the svf one); null for an unknown variant. */
function tileFolders(variant: string | null): string[] | null {
  if (variant === 'lite') return ['tiles3d-lite', 'tiles3d-svf'];
  if (variant === 'svf') return ['tiles3d-svf'];
  return variant === null ? ['tiles3d'] : null;
}
/**
 * Everything the tile list answer reads, in one round of R2 requests: the model folder, then for each tileset folder
 * its current.json and kept signed list, and the model index pointer. `readOnly`: nothing written (before the session
 * check) — null where finding the folder would write.
 */
async function readTileLists(urn: string, folders: string[] | null, readOnly = true) {
  if (!folders) return null;
  const dir = readOnly ? await resolveCacheDir(urn, true) : await resolveCacheDir(urn);
  if (!dir) return null;
  const [texts, pointer] = await Promise.all([
    Promise.all(folders.map(f => Promise.all([r2GetText(`${dir}/${f}/current.json`), r2GetText(`${dir}/${f}/signed.json`)]))),
    readMetaPointer(dir),
  ]);
  const at = texts.findIndex(([current]) => current);
  return { dir, folder: folders[Math.max(0, at)], text: at >= 0 ? texts[at][0] : null, keptText: at >= 0 ? texts[at][1] : null, pointer };
}

export default async function handler(req: Request): Promise<Response> {
  if (!SUPABASE_URL || !SERVICE_ROLE) return json({ error: 'Supabase 환경변수 미설정' }, 500);
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET) {
    return json({ error: 'R2 환경변수 미설정(R2_ACCOUNT_ID/ACCESS_KEY_ID/SECRET_ACCESS_KEY/BUCKET)' }, 500);
  }

  // 로그인한 MIR 사용자만.
  const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!bearer) return json({ error: 'missing token' }, 401);
  const url = new URL(req.url);
  const signedIn = supa().auth.getUser(bearer).then(({ data, error }) => !error && !!data?.user, () => false);
  // The tile list (3D 화면 열기) reads R2 while the session is checked — it writes and answers only after: R2 round trips
  // one after another made the answer ≈2 s even with the signed list kept (12-10 measurement).
  const tilesRead = req.method === 'GET' && url.searchParams.get('tiles3d') === '1' && url.searchParams.get('urn')
    ? readTileLists(url.searchParams.get('urn') as string, tileFolders(url.searchParams.get('variant'))).catch(() => null) : null;
  if (!(await signedIn)) return json({ error: 'invalid session' }, 401);

  // ── GET: 캐시/실패 상태 조회 ──────────────────────────────────────
  if (req.method === 'GET') {
    const urn = url.searchParams.get('urn') ?? '';
    if (!urn) return json({ error: 'urn 필요' }, 400);
    // One property shard (objects [k*size, (k+1)*size)) of the model index: a short-lived signed URL.
    // Every property shard at once (property-value search, and page 2 signs them once an hour instead of one call per
    // shard per click).
    if (url.searchParams.get('metaShards') === 'all') {
      const dir = await resolveCacheDir(urn);
      const m = await readMetaPointer(dir);
      if (!m) return json({ error: '이 모델의 속성 색인이 아직 없습니다.' }, 404);
      const urls = await Promise.all(Array.from({ length: m.shardCount }, (_, k) => r2PresignGet(`${dir}/meta/${m.gen}/p/${k}.json`, 3600)));
      return json({ urls });
    }
    // Second viewer engine (D23): the published 3D Tiles run's files, each with a signed URL. The tileset refers to
    // its files by relative path; the viewer maps those paths to these URLs. variant=svf: the third viewer's trial
    // tileset (original level from the SVF's exact coordinates), published apart under tiles3d-svf/.
    if (url.searchParams.get('tiles3d') === '1') {
      // variant=lite: the lightened svf tileset (same shape, fewer triangles; docs/3D엔진_진단.md 6) under tiles3d-lite/, and
      // where a model has none yet, its svf tileset as it is.
      const variant = url.searchParams.get('variant');
      const folders = tileFolders(variant);
      if (!folders) return json({ error: 'variant 오류' }, 400);
      const project = url.searchParams.get('project');
      // Read with the session check (above); a legacy folder's first claim is found here, after it.
      const read = (await tilesRead) ?? await readTileLists(urn, folders, false);
      if (!read) return json({ error: 'variant 오류' }, 400);
      let { dir, folder, text } = read;
      let { pointer, keptText } = read;
      // 같은 파일 색인 등록(자기 타일이 있는 모델만)은 서명 목록을 새로 만들 때만(아래) — 열 때마다 Autodesk 에 파일 정보를
      // 묻던 왕복(≈1~2초)을 뺌.
      const register = text && project ? () => registerFile(project, urn).catch(() => {}) : null;
      // 같은 파일을 다른 곳에 올린 것이면 그 타일을 함께 쓴다(저장 공간 그대로).
      for (const f of text ? [] : folders) {
        const shared = await shareSameFile(project, urn, f);
        if (shared) {
          dir = shared; folder = f;
          [text, keptText, pointer] = await Promise.all([r2GetText(`${dir}/${f}/current.json`), r2GetText(`${dir}/${f}/signed.json`), readMetaPointer(dir)]);
          break;
        }
      }
      if (!text) return json({ error: variant === 'svf' ? '이 모델은 3차 화면용(SVF 정밀) 타일이 아직 없습니다.' : variant === 'lite' ? '이 모델은 가벼운 시험 타일이 아직 없습니다.' : '이 모델은 2차 화면용 타일이 아직 없습니다.', missing: true }, 404);
      let current: { v?: number; run?: string; files?: unknown; hash?: Record<string, unknown>; builtAt?: string };
      try { current = JSON.parse(text); } catch { return json({ error: '3D Tiles 기록이 손상되었습니다.' }, 500); }
      if (!(current.v === 1 || (current.v === 2 && current.hash && typeof current.hash === 'object')) || !/^runs\/[a-zA-Z0-9-]+$/.test(current.run ?? '')
        || !Array.isArray(current.files))
        return json({ error: '3D Tiles 기록이 손상되었습니다.' }, 500);
      // The key each file is stored under (v1: every file in the run's folder; v2: tile files by their hash).
      const keyOf = (p: string): string | null => {
        if (current.v !== 2 || !p.startsWith('c/')) return `${dir}/${folder}/${current.run}/${p}`;
        const hash = current.hash?.[p];
        return typeof hash === 'string' && TILES3D_HASH.test(hash) ? `${dir}/${folder}/files/${hash}.glb` : null;
      };
      const paths = current.files.filter((p): p is string => typeof p === 'string' && TILES3D_FILE.test(p) && keyOf(p) !== null);
      // URLs for a working day (user decision): the page keeps this answer and opens the model again from it
      // (src/viewer2/signedTiles.ts); the model tree comes along, so the page needs no other call. Signing the 3,682
      // files took about 6 s of a first visit, so the signed list is kept beside the tileset and handed out again
      // while it is good for 6 h more (signed anew about every 3 h), for this run and this model tree.
      const keptKey = `${dir}/${folder}/signed.json`, now = Date.now();
      const metaKey = pointer ? JSON.stringify([pointer.gen, pointer.alias ?? '', pointer.shardCount, pointer.objects ?? 0]) : '';
      let kept: SignedTileset | null;
      try { kept = JSON.parse(keptText ?? 'null') as SignedTileset | null; } catch { kept = null; }
      if (kept?.v === 1 && kept.run === current.run && kept.metaKey === metaKey && kept.expiresAt - now > SIGNED_REUSE_S * 1000 && kept.urls)
        // 보관한 목록에는 작은 색인이 없을 수 있다(그 뒤에 만든 색인) — 두 주소만 새로 서명한다.
        return json({ run: current.run, builtAt: current.builtAt, expiresIn: Math.floor((kept.expiresAt - now) / 1000), urls: kept.urls,
          meta: kept.meta && pointer ? { ...kept.meta, ...await quickFiles(dir, pointer, SIGNED_FOR_S) } : kept.meta });
      // Every other tile file on the second host name (tileset.json and objects.bin stay on the first). One signer for
      // the whole list (api/_presign.ts: the day's key imported once — aws4fetch imported it again for each file).
      const sign = await presigner({ accessKeyId: R2_ACCESS_KEY_ID as string, secretAccessKey: R2_SECRET_ACCESS_KEY as string });
      const [urls, meta] = await Promise.all([
        Promise.all(paths.map(async (p, i) => {
          const key = keyOf(p) as string;
          return [p, await sign(p.endsWith('.glb') && i % 2 === 1 ? altObjUrl(key) : objUrl(key), SIGNED_FOR_S)] as const;
        })).then(Object.fromEntries),
        metaIndex(dir, SIGNED_FOR_S, pointer),
      ]);
      const fresh: SignedTileset = { v: 1, run: current.run as string, metaKey, expiresAt: now + SIGNED_FOR_S * 1000, urls, meta };
      await Promise.all([
        r2PutJson(keptKey, fresh).catch(() => false), // next visitors reuse it; a failed write only costs them the signing
        register?.(),
      ]);
      return json({ run: current.run, builtAt: current.builtAt, expiresIn: SIGNED_FOR_S, urls, meta });
    }
    const shard = url.searchParams.get('metaShard');
    if (shard !== null) {
      const dir = await resolveCacheDir(urn);
      const m = await readMetaPointer(dir);
      const k = Number(shard);
      if (!m) return json({ error: '이 모델의 속성 색인이 아직 없습니다.' }, 404);
      if (!Number.isSafeInteger(k) || k < 0 || k >= m.shardCount) return json({ error: 'shard 범위 오류' }, 400);
      return json({ url: await r2PresignGet(`${dir}/meta/${m.gen}/p/${k}.json`, 600) });
    }
    return json(await cacheState(urn));
  }

  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  // ── POST: 캐시 확인 후 없으면 변환 워크플로 dispatch ───────────────
  let body: { urn?: string; name?: string; project?: string; item?: string; force?: boolean; ackOverage?: boolean; dxf?: boolean };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return json({ error: 'JSON 본문 필요' }, 400);
  }
  const urn = body.urn ?? '';
  if (!urn) return json({ error: 'urn 필요' }, 400);
  if (!CONVERSION_ENABLED) {
    if (!body.force) {
      const cached = await cacheState(urn);
      if ('ready' in cached && cached.ready) return json(cached);
    }
    return json({ error: '추가 비용 방지를 위해 새 변환은 비활성화되어 있습니다. 이미 준비된 모델은 열 수 있습니다.', code: 'CONVERSION_DISABLED' }, 403);
  }
  if (!GH_REPO || !GH_TOKEN || !GH_REF) {
    return json({ error: '변환 저장소·인증·브랜치를 명시해야 합니다(GH_REPO/GH_TOKEN/GH_REF).' }, 503);
  }
  const isDwg = (body.name ?? '').split('.').pop()?.toLowerCase() === 'dwg';
  // DWG 3D: 자체 DXF 경로(깔끔한 벡터 선형·문자)를 기본으로 쓴다. 이 DWG 의 지표면은 계산식
  // Civil3D 객체라 오토데스크 3D 변환(SVF)에도 음영면으로 안 나온다(ACC 3D 뷰에서도 동일 확인).
  // SVF 는 지표면 이득 없이 무지개색 선·평면 시트만 더해 더 지저분해져서 DWG 엔 안 쓴다.
  // 진짜 음영 지표면은 NWD(Navisworks — 지표면이 메시로 구워짐) → 자동 SVF 경로로 얻는다.
  const useDxf = isDwg && !!body.project && !!body.item;
  const includeLines = includeLinesFor(body.name ?? '');

  if (!body.force) {
    const st = await cacheState(urn);
    if ('ready' in st && st.ready) return json(st);
    // Converter clears its failure marker; old cached chunks remain available.
  }

  // No client-side override for storage limits. This is not a complete billing quota system.
  try {
    const used = await r2TotalSize();
    if (used >= WARN_BYTES) return json({ error: '저장소 여유 공간이 부족하여 변환을 중단했습니다.', usedGB: used / 1e9, freeGB: Math.max(0, (FREE_BYTES - used) / 1e9) }, 409);
  } catch {
    return json({ error: '저장소 사용량을 확인할 수 없어 변환을 중단했습니다.' }, 503);
  }

  const inputs: Record<string, string> = useDxf
    ? { urn, region: 'US', dxf_test: '1', project: body.project as string, item: body.item as string }
    : { urn, region: 'US', include_lines: includeLines, tiles: '1', tile_m: '200', tile_cap: '300000', instance: '0' };
  const d = await dispatchConvert(inputs);
  if (!d.ok) {
    return json({ error: `워크플로 dispatch 실패(${d.status}): ${d.body.slice(0, 200)}` }, 502);
  }
  return json({ status: 'processing' });
}
