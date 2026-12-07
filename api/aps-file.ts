// =====================================================================
// MIR_VDC — ACC 파일 바이트 프록시 (2-legged).
//
// ACC 아이템의 '원본 파일'(PDF/Word/Excel/이미지/영상 등)을 우리 뷰어로 열기
// 위해, 서버가 Data Management 로 다운로드 URL을 구해 바이트를 같은 출처로
// 전달한다(CORS 회피). 영상/오디오 등 큰 파일은 mode=redirect 로 서명 URL에
// 302 리다이렉트(ACC에서 직접 스트리밍).
//
//   GET /api/aps-file?project=<projectId>&item=<itemId>[&mode=redirect]
//
// Required env: APS_CLIENT_ID / APS_CLIENT_SECRET (+ Supabase 검증).
// =====================================================================
import { createClient } from '@supabase/supabase-js';

export const config = { runtime: 'edge' };

const APS_CLIENT_ID = process.env.APS_CLIENT_ID;
const APS_CLIENT_SECRET = process.env.APS_CLIENT_SECRET;
const SUPABASE_URL = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const APS = 'https://developer.api.autodesk.com';

const CT: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
};

// ---------------------------------------------------------------------
// Office Online 용 짧은 열람표(ticket). Autodesk 서명 URL 은 2026 하반기부터 임시 자격 토큰이 붙어 1,400자가 넘고
// 2분이면 끝나(X-Amz-Expires=119) Office Online 이 「알 수 없는 원인」으로 열지 못했다. 그래서 Office 에는 우리 주소
// (/api/aps-file?t=<열람표>)를 주고, 이 함수가 받은 열람표(프로젝트·아이템·만료, 서버 비밀로 서명)를 확인해 바이트를
// 그대로 전달한다. 세션 토큰은 Microsoft 로 가지 않는다. 한 파일, 30분만 유효.
const TICKET_TTL_S = 30 * 60;
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
async function ticketKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(`mir-office-ticket:${APS_CLIENT_SECRET}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
async function makeTicket(project: string, item: string): Promise<string> {
  const body = b64u(new TextEncoder().encode(JSON.stringify({ p: project, i: item, e: Math.floor(Date.now() / 1000) + TICKET_TTL_S })));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await ticketKey(), new TextEncoder().encode(body)));
  return `${body}.${b64u(sig)}`;
}
async function readTicket(t: string): Promise<{ p: string; i: string } | null> {
  const [body, sig] = t.split('.');
  if (!body || !sig) return null;
  try {
    const ok = await crypto.subtle.verify('HMAC', await ticketKey(), unb64u(sig), new TextEncoder().encode(body));
    if (!ok) return null;
    const v = JSON.parse(new TextDecoder().decode(unb64u(body))) as { p?: string; i?: string; e?: number };
    if (!v.p || !v.i || !v.e || v.e < Date.now() / 1000) return null;
    return { p: v.p, i: v.i };
  } catch {
    return null;
  }
}

function err(msg: string, status = 502): Response {
  return new Response(JSON.stringify({ error: msg }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function mintToken(): Promise<string> {
  const basic = btoa(`${APS_CLIENT_ID}:${APS_CLIENT_SECRET}`);
  const res = await fetch(`${APS}/authentication/v2/token`, {
    method: 'POST',
    headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'data:read' }),
  });
  const d = (await res.json()) as { access_token?: string };
  if (!res.ok || !d.access_token) throw new Error('APS 토큰 발급 실패');
  return d.access_token;
}

export default async function handler(req: Request): Promise<Response> {
  if (!APS_CLIENT_ID || !APS_CLIENT_SECRET) return err('APS 환경변수 미설정', 500);

  // Office Online 이 가져가는 열람표(로그인 대신 서버 서명 확인).
  const ticket = new URL(req.url).searchParams.get('t');
  const fromTicket = ticket ? await readTicket(ticket) : null;
  if (ticket && !fromTicket) return err('열람표가 만료되었거나 올바르지 않습니다.', 403);

  // 로그인한 MIR 사용자만.
  if (!fromTicket && SUPABASE_URL && SERVICE_ROLE) {
    const url = new URL(req.url);
    const bearer =
      (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') ||
      url.searchParams.get('token') || // 미디어 태그(src)는 헤더를 못 보내므로 쿼리 허용
      '';
    if (!bearer) return err('missing token', 401);
    const supa = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });
    const { data, error } = await supa.auth.getUser(bearer);
    if (error || !data?.user) return err('invalid session', 401);
  }

  const url = new URL(req.url);
  const project = fromTicket?.p ?? url.searchParams.get('project') ?? '';
  const item = fromTicket?.i ?? url.searchParams.get('item') ?? '';
  const mode = fromTicket ? 'proxy' : url.searchParams.get('mode') ?? 'proxy';
  if (!project || !item) return err('project/item 필요', 400);

  // Office Online(mode=signed): 우리 주소 + 짧은 열람표(위 설명). Autodesk 에 묻기 전에 바로 돌려준다.
  if (mode === 'signed') {
    const own = `${url.origin}/api/aps-file?t=${await makeTicket(project, item)}`;
    return new Response(JSON.stringify({ url: own }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  }

  try {
    const token = await mintToken();
    const auth = { authorization: `Bearer ${token}` };

    // 1) 아이템의 최신 버전(tip) → 스토리지 오브젝트 urn + 파일명.
    const tipRes = await fetch(
      `${APS}/data/v1/projects/${encodeURIComponent(project)}/items/${encodeURIComponent(item)}/tip`,
      { headers: auth },
    );
    const tip = await tipRes.json();
    if (!tipRes.ok) return err(tip?.errors?.[0]?.detail ?? 'tip 조회 실패');
    const storageUrn: string | undefined = tip?.data?.relationships?.storage?.data?.id;
    const name: string = tip?.data?.attributes?.name ?? 'file';
    if (!storageUrn) return err('스토리지 위치를 찾을 수 없습니다(변환 전이거나 권한).');

    // urn:adsk.objects:os.object:<bucket>/<object>
    const m = storageUrn.match(/^urn:adsk\.objects:os\.object:([^/]+)\/(.+)$/);
    if (!m) return err('스토리지 urn 형식 오류');
    const bucket = m[1];
    const object = m[2];

    // 2) S3 서명 다운로드 URL(공개 — Office Online·미디어가 직접 가져감).
    const signRes = await fetch(
      `${APS}/oss/v2/buckets/${encodeURIComponent(bucket)}/objects/${encodeURIComponent(object)}/signeds3download`,
      { headers: auth },
    );
    const sign = await signRes.json();
    if (!signRes.ok) return err(sign?.reason ?? '서명 URL 발급 실패');
    const dl: string | undefined = sign?.url ?? sign?.urls?.[0];
    if (!dl) return err('다운로드 URL 없음');

    // 영상/오디오 등 — 직접 스트리밍(서버 부담 회피).
    if (mode === 'redirect') {
      return new Response(null, { status: 302, headers: { location: dl } });
    }

    // 문서 — 바이트를 같은 출처로 프록시(CORS 회피).
    const fileRes = await fetch(dl);
    if (!fileRes.ok || !fileRes.body) return err('파일 다운로드 실패');
    const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
    // S3 는 octet-stream 을 주므로 확장자 형식을 먼저 쓴다(Office Online 이 형식을 알아보게).
    const s3ct = fileRes.headers.get('content-type');
    const ct = CT[ext] ?? (s3ct && s3ct !== 'application/octet-stream' ? s3ct : 'application/octet-stream');
    const headers: Record<string, string> = {
      'content-type': ct,
      'cache-control': 'private, max-age=300',
      'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
    };
    // 다운로드 진행률(0~100%)을 위해 S3 원본의 content-length 를 그대로 전달.
    const len = fileRes.headers.get('content-length');
    if (len) headers['content-length'] = len;
    return new Response(fileRes.body, { status: 200, headers });
  } catch (e) {
    return err((e as Error).message);
  }
}
