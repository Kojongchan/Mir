// =====================================================================
// MIR_VDC — 신엔진 시험(결정 D41) 데이터의 서명된 주소. 기존 3D 타일 API(aps-convert)와 별개.
//   GET /api/lab-model?project=<현장 id>   (Authorization: Bearer <세션>)
//   → { run, builtAt, totals, expiresIn, urls: { 'index.json', 'roots.bin', 'p<k>.bin', 'terrain/<g|t><k>.glb' → 서명 주소 },
//       urn, meta?: 모델 트리·속성 색인(기존 화면과 같은 것), objects?: 부재 상자(objects.bin, 가벼운 타일의 것) }
// 모델 트리·속성·부재 상자는 같은 모델의 기존 데이터를 읽기만 한다(속성 조각은 기존 /api/aps-convert?metaShards=all 로).
// 데이터: R2 <model>/lab-clusters/current.json 이 가리키는 실행분(scripts/lab/publish.mjs 가 만든다).
// 권한: 로그인 + 사용자 자신의 토큰으로 그 현장을 읽을 수 있어야(RLS = 구성원) + 그 현장에 「3D 시험(신엔진)」 메뉴가 켜져 있어야.
// Required env: SUPABASE_URL(or VITE_) / SUPABASE_ANON_KEY(or VITE_) / R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_BUCKET
// =====================================================================
import { createClient } from '@supabase/supabase-js';
import { presigner } from './_presign';

export const config = { runtime: 'edge' };

const SUPABASE_URL = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
const ANON_KEY = process.env.SUPABASE_ANON_KEY ?? process.env.VITE_SUPABASE_ANON_KEY;
const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID;
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID;
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY;
const R2_BUCKET = process.env.R2_BUCKET;
const objUrl = (key: string) => `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${R2_BUCKET}/${key}`;
// 같은 파일을 버킷 이름 주소로도(브라우저가 주소마다 연결 6개라 두 주소로 나누면 동시에 더 받는다).
const altObjUrl = (key: string) => (/^[a-z0-9-]+$/.test(R2_BUCKET ?? '') ? `https://${R2_BUCKET}.${R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${key}` : objUrl(key));
const LAB_FILE = /^(?:index\.json|roots\.bin|p\d{1,5}\.bin|terrain\/[a-z]\d{1,5}\.glb)$/;
const SIGNED_FOR_S = 9 * 3600;
/** 현장 메뉴 키(src/lib/projectMenus.ts 의 'lab'). */
const LAB_MENU = 'lab';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

// scripts/cache-key.mjs · api/aps-convert.ts 와 같은 모델 폴더 규칙: 전체 URN 의 SHA-256 앞 40자.
async function cacheKey(urn: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(urn));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('').slice(0, 40);
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== 'GET') return json({ error: 'GET 만' }, 405);
  if (!SUPABASE_URL || !ANON_KEY) return json({ error: 'Supabase 환경변수 미설정' }, 500);
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET) return json({ error: 'R2 환경변수 미설정' }, 500);
  const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!bearer) return json({ error: 'missing token' }, 401);
  const project = new URL(req.url).searchParams.get('project') ?? '';
  if (!/^[0-9a-f-]{36}$/i.test(project)) return json({ error: 'project 오류' }, 400);

  // 사용자 자신의 권한으로 현장을 읽는다(구성원이 아니면 RLS 가 막아 null).
  const db = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${bearer}` } } });
  const { data: user, error: userError } = await db.auth.getUser(bearer);
  if (userError || !user?.user) return json({ error: 'invalid session' }, 401);
  const { data: row } = await db.from('projects').select('acc_default_urn, enabled_menus').eq('id', project).maybeSingle();
  if (!row) return json({ error: '현장을 찾지 못했거나 권한이 없습니다.' }, 404);
  const menus = row.enabled_menus as string[] | null;
  if (!Array.isArray(menus) || !menus.includes(LAB_MENU)) return json({ error: '이 현장에는 3D 시험(신엔진) 메뉴가 켜져 있지 않습니다.' }, 403);
  const urn = row.acc_default_urn as string | null;
  if (!urn) return json({ error: '이 현장에 통합모델(3D) 모델이 지정되어 있지 않습니다.', missing: true }, 404);

  const sign = await presigner({ accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY });
  const getText = async (key: string): Promise<string | null> => {
    const r = await fetch(await sign(objUrl(key), 300));
    return r.ok ? r.text() : null;
  };
  // 모델 폴더: 새 열쇠, 그 별칭(alias.json)이 있으면 별칭 쪽(읽기만).
  let prefix = await cacheKey(urn);
  let text = await getText(`${prefix}/lab-clusters/current.json`);
  if (!text) {
    try {
      const alias = JSON.parse((await getText(`${prefix}/alias.json`)) ?? 'null') as { urn?: string; prefix?: string } | null;
      if (alias?.urn === urn && /^[A-Za-z0-9]{1,64}$/.test(alias.prefix ?? '')) {
        prefix = alias.prefix as string;
        text = await getText(`${prefix}/lab-clusters/current.json`);
      }
    } catch { /* 별칭 손상: 없음으로 */ }
  }
  if (!text) return json({ error: '이 모델의 시험 데이터가 아직 없습니다(시험 데이터 만들기 작업을 먼저 돌려야 합니다).', missing: true }, 404);
  let current: { v?: number; run?: string; files?: unknown; hash?: Record<string, unknown>; builtAt?: string; totals?: unknown };
  try { current = JSON.parse(text); } catch { return json({ error: '시험 데이터 기록이 손상되었습니다.' }, 500); }
  // v1: 실행분 폴더 runs/<id>/<파일> · v2: 내용 기준 files/<SHA-256>.<확장자>(다시 만들 때 바뀐 파일만 올림)
  const v2 = current.v === 2 && !!current.hash && typeof current.hash === 'object';
  if (!(current.v === 1 || v2) || !(v2 ? /^[0-9a-zA-Z-]{1,64}$/ : /^runs\/[0-9a-zA-Z-]+$/).test(current.run ?? '') || !Array.isArray(current.files))
    return json({ error: '시험 데이터 기록이 손상되었습니다.' }, 500);
  const ext = (f: string) => (f.endsWith('.json') ? '.json' : f.endsWith('.glb') ? '.glb' : '.bin');
  const hashOf = (f: string): string | null => { const h = current.hash?.[f]; return typeof h === 'string' && /^[0-9a-f]{64}$/.test(h) ? h : null; };
  const keyOf = (f: string): string | null => {
    if (!v2) return `${prefix}/lab-clusters/${current.run}/${f}`;
    const h = hashOf(f);
    return h ? `${prefix}/lab-clusters/files/${h}${ext(f)}` : null;
  };
  const files = current.files.filter((f): f is string => typeof f === 'string' && LAB_FILE.test(f) && keyOf(f) !== null);
  if (!files.includes('index.json') || !files.includes('roots.bin')) return json({ error: '시험 데이터 기록이 손상되었습니다.' }, 500);
  const urls = Object.fromEntries(await Promise.all(files.map(async (f, i) => {
    const key = keyOf(f) as string;
    return [f, await sign(f.endsWith('.bin') && i % 2 === 1 ? altObjUrl(key) : objUrl(key), SIGNED_FOR_S)] as const;
  })));
  // 내용 해시(v2): 브라우저 저장 열쇠로 — 다시 만들어도 안 바뀐 파일은 다시 받지 않는다.
  const hash = v2 ? Object.fromEntries(files.map((f) => [f, hashOf(f)])) : null;
  // 모델 트리·속성 색인(<model>/meta/current.json)과 부재 상자(가벼운 타일 objects.bin) — 읽기만.
  const [metaText, liteText] = await Promise.all([getText(`${prefix}/meta/current.json`), getText(`${prefix}/tiles3d-lite/current.json`)]);
  let meta: { tree: string; shardSize: number; shardCount: number; objects: number; alias?: string; quick?: { cols: string; find: string } } | null = null;
  try {
    const m = JSON.parse(metaText ?? 'null') as { v?: number; gen?: string; shardSize?: number; shardCount?: number; objects?: number; alias?: string; quick?: number } | null;
    if (m && m.v === 1 && /^runs\/[a-zA-Z0-9-]+$/.test(m.gen ?? '') && Number.isSafeInteger(m.shardSize) && Number.isSafeInteger(m.shardCount)) {
      meta = { tree: await sign(objUrl(`${prefix}/meta/${m.gen}/tree.json`), SIGNED_FOR_S), shardSize: m.shardSize as number, shardCount: m.shardCount as number, objects: m.objects ?? 0 };
      if (m.quick === 1) meta.quick = { cols: await sign(objUrl(`${prefix}/meta/${m.gen}/cols.json`), SIGNED_FOR_S), find: await sign(objUrl(`${prefix}/meta/${m.gen}/find.json`), SIGNED_FOR_S) };
      if (typeof m.alias === 'string' && /^alias\/[a-zA-Z0-9-]+\.json$/.test(m.alias)) meta.alias = await sign(objUrl(`${prefix}/meta/${m.alias}`), SIGNED_FOR_S);
    }
  } catch { meta = null; }
  let objects: string | null = null;
  try {
    const l = JSON.parse(liteText ?? 'null') as { run?: string; files?: unknown } | null;
    if (l && /^runs\/[a-zA-Z0-9-]+$/.test(l.run ?? '') && Array.isArray(l.files) && l.files.includes('objects.bin'))
      objects = await sign(objUrl(`${prefix}/tiles3d-lite/${l.run}/objects.bin`), SIGNED_FOR_S);
  } catch { objects = null; }
  return json({ run: current.run, builtAt: current.builtAt ?? null, totals: current.totals ?? null, expiresIn: SIGNED_FOR_S, urls, hash, urn, meta, objects });
}
