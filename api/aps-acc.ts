// =====================================================================
// MIR_VDC — APS Data Management 프록시 (2-legged).
//
// ACC 허브→프로젝트→폴더→모델을 서버 측 2-legged 토큰으로 조회해 브라우저에
// 돌려준다(토큰은 노출 안 함). 3번(ACC 사용자 지정 통합)으로 우리 앱 Client ID가
// 허브 데이터 접근 권한을 받았기 때문에 2-legged 로 읽을 수 있다.
//
// 사용:
//   GET /api/aps-acc?action=hubs
//   GET /api/aps-acc?action=projects&hub=<hubId>
//   GET /api/aps-acc?action=topFolders&hub=<hubId>&project=<projectId>
//   GET /api/aps-acc?action=contents&project=<projectId>&folder=<folderId>
//
// Required env: APS_CLIENT_ID / APS_CLIENT_SECRET (+ Supabase 검증용).
// =====================================================================
import { createClient } from '@supabase/supabase-js';

export const config = { runtime: 'edge' };

const APS_CLIENT_ID = process.env.APS_CLIENT_ID;
const APS_CLIENT_SECRET = process.env.APS_CLIENT_SECRET;
const SUPABASE_URL = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const APS = 'https://developer.api.autodesk.com';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

// version urn(urn:adsk...) → 뷰어용 base64url URN.
function toBase64Url(s: string): string {
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// 자연 정렬: "1, 2, 3, … 10, 11" (사전식 "1,10,2" 방지).
function byName(a: { name?: string }, b: { name?: string }): number {
  return (a.name ?? '').localeCompare(b.name ?? '', undefined, { numeric: true, sensitivity: 'base' });
}

// 앱 토큰(2-legged, 1시간)은 살아 있는 함수 인스턴스 안에서 다시 쓴다(만료 5분 전까지) — 부를 때마다 발급하던 왕복을 줄임.
let tokenCache: { token: string; until: number } | null = null;
async function mintToken(): Promise<string> {
  if (tokenCache && tokenCache.until > Date.now()) return tokenCache.token;
  const basic = btoa(`${APS_CLIENT_ID}:${APS_CLIENT_SECRET}`);
  const res = await fetch(`${APS}/authentication/v2/token`, {
    method: 'POST',
    headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'data:read viewables:read' }),
  });
  const d = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!res.ok || !d.access_token) throw new Error('APS 토큰 발급 실패');
  tokenCache = { token: d.access_token, until: Date.now() + Math.max(60, (d.expires_in ?? 3600) - 300) * 1000 };
  return d.access_token;
}

async function dm(path: string, token: string): Promise<any> {
  const res = await fetch(`${APS}${path}`, { headers: { authorization: `Bearer ${token}` } });
  const d = await res.json();
  if (!res.ok) throw new Error(d?.errors?.[0]?.detail ?? d?.developerMessage ?? `DM ${res.status}`);
  return d;
}

export default async function handler(req: Request): Promise<Response> {
  if (!APS_CLIENT_ID || !APS_CLIENT_SECRET) return json({ error: 'APS 환경변수 미설정' }, 500);

  // 앱 토큰은 로그인 확인과 함께 받아 둔다(차례로 하던 두 왕복을 겹침). 로그인이 아니면 쓰지 않고 버린다.
  const tokenAhead = mintToken();
  tokenAhead.catch(() => {}); // 실패는 아래 await 에서 다룬다

  // 로그인한 MIR 사용자만.
  if (SUPABASE_URL && SERVICE_ROLE) {
    const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!bearer) return json({ error: 'missing bearer token' }, 401);
    const supa = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });
    const { data, error } = await supa.auth.getUser(bearer);
    if (error || !data?.user) return json({ error: 'invalid session' }, 401);
  }

  const url = new URL(req.url);
  const action = url.searchParams.get('action');
  const hub = url.searchParams.get('hub') ?? '';
  const project = url.searchParams.get('project') ?? '';
  const folder = url.searchParams.get('folder') ?? '';

  try {
    const token = await tokenAhead;

    if (action === 'hubs') {
      const d = await dm('/project/v1/hubs', token);
      return json({ hubs: (d.data ?? []).map((h: any) => ({ id: h.id, name: h.attributes?.name })) });
    }
    if (action === 'projects') {
      const d = await dm(`/project/v1/hubs/${encodeURIComponent(hub)}/projects`, token);
      return json({ projects: (d.data ?? []).map((p: any) => ({ id: p.id, name: p.attributes?.name })) });
    }
    if (action === 'topFolders') {
      const d = await dm(
        `/project/v1/hubs/${encodeURIComponent(hub)}/projects/${encodeURIComponent(project)}/topFolders`,
        token,
      );
      // ACC 화면처럼 사람이 쓰는 폴더만. 앱(2-legged) 권한으로 보면 사진·제출물·이슈·내부 ID 폴더까지
      // 모두 나와(ACC 에선 숨김), 시작 폴더를 고정하지 않은 현장의 자료관리에 그대로 보였다.
      // ① 'Project Files'·'Plans'(ACC 문서 화면에 보이는 폴더)가 있으면 그것만 → ② 없으면 ACC 가
      // 숨김(hidden)으로 표시한 폴더만 제외 → ③ 그래도 비면 전체(예전과 같음).
      // 사진·이슈·제출물 등 내부 폴더는 hidden 표시가 없어(11-23 남양주왕숙 확인) ①이 기본이다.
      const all = (d.data ?? []) as any[];
      const standard = all.filter((f) => /^(Project Files|Plans)$/i.test(f.attributes?.name ?? ''));
      const visible = all.filter((f) => f.attributes?.hidden !== true);
      const picked = standard.length ? standard : visible.length ? visible : all;
      const folders = picked
        .map((f: any) => ({ id: f.id, name: f.attributes?.displayName ?? f.attributes?.name }))
        .sort(byName);
      return json({ folders });
    }
    if (action === 'contents') {
      const d = await dm(
        `/data/v1/projects/${encodeURIComponent(project)}/folders/${encodeURIComponent(folder)}/contents`,
        token,
      );
      const folders = (d.data ?? [])
        .filter((x: any) => x.type === 'folders')
        .map((x: any) => ({ id: x.id, name: x.attributes?.displayName ?? x.attributes?.name }))
        .sort(byName);
      // 아이템의 tip 버전은 응답 included 에 들어오며 storageSize(바이트)를 가진다.
      const sizeByVer = new Map<string, number | null>();
      for (const v of (d.included ?? []) as any[]) {
        if (v?.id) sizeByVer.set(v.id, (v.attributes?.storageSize as number) ?? null);
      }
      const items = (d.data ?? [])
        .filter((x: any) => x.type === 'items')
        .map((x: any) => {
          const tip = x.relationships?.tip?.data?.id as string | undefined;
          return {
            id: x.id,
            name: x.attributes?.displayName ?? x.attributes?.name,
            urn: tip ? toBase64Url(tip) : null,
            lastModified: x.attributes?.lastModifiedTime ?? x.attributes?.createTime ?? null,
            size: tip ? (sizeByVer.get(tip) ?? null) : null,
          };
        })
        .sort(byName);
      return json({ folders, items });
    }
    if (action === 'versions') {
      const item = url.searchParams.get('item') ?? '';
      const d = await dm(
        `/data/v1/projects/${encodeURIComponent(project)}/items/${encodeURIComponent(item)}/versions`,
        token,
      );
      const versions = (d.data ?? [])
        .map((v: any) => ({
          id: v.id,
          versionNumber: v.attributes?.versionNumber ?? null,
          name: v.attributes?.displayName ?? v.attributes?.name ?? null,
          lastModified: v.attributes?.lastModifiedTime ?? v.attributes?.createTime ?? null,
          urn: v.id ? toBase64Url(v.id) : null,
        }))
        .sort((a: any, b: any) => (b.versionNumber ?? 0) - (a.versionNumber ?? 0));
      return json({ versions });
    }
    return json({ error: 'unknown action' }, 400);
  } catch (e) {
    return json({ error: (e as Error).message }, 502);
  }
}
