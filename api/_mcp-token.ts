// =====================================================================
// MIR — AI 연결(MCP) 개인 연결 주소의 토큰. 서명(HMAC-SHA256), 주소 자체는 저장하지 않는다(D61).
// 토큰 = base64url(JSON {u: 사용자, p: 프로젝트, exp: ms, r: 주소 번호}) + '.' + base64url(서명).
// 만료 없음 — 같은 사용자·현장·번호면 늘 같은 주소가 나온다. 끊기: 재발급(mcp_links.rev + 1) 또는 구성원에서 제외(요청마다 확인).
// 비밀값: MCP_TOKEN_SECRET, 없으면 SUPABASE_SERVICE_ROLE_KEY 에서 유도 — 비밀값을 바꾸면 모든 주소가 무효가 된다.
// 엣지(api/mcp-token)와 Node(api/mcp/[key]) 둘 다에서 돌도록 WebCrypto 만 쓴다.
// =====================================================================

export interface McpClaims {
  /** MIR 사용자 id. */
  u: string;
  /** MIR 프로젝트 id. */
  p: string;
  /** 만료(ms). 지금 주소는 만료가 없어 먼 날짜(NO_EXPIRY)가 들어간다. */
  exp: number;
  /** 주소 번호(mcp_links.rev). 없으면 2027-01-02 전에 받은 30일짜리 주소. */
  r?: number;
}

/** exp 를 보는 예전 서버 코드(되돌릴 때)도 받아들이도록 비워 두지 않고 먼 날짜를 넣는다. */
const NO_EXPIRY = Date.UTC(2100, 0, 1);
export const linkClaims = (u: string, p: string, r: number): McpClaims => ({ u, p, exp: NO_EXPIRY, r });

/** 지금 쓰는 주소인가. 재발급하면 번호가 올라가 기존 주소(번호 없는 30일짜리 포함)는 끊긴다. rev: mcp_links 의 번호, 줄이 없으면 null. */
export const isCurrentLink = (c: McpClaims, rev: number | null): boolean => (c.r === undefined ? (rev ?? 1) === 1 : c.r === rev);

export function mcpSecret(): string | null {
  const own = process.env.MCP_TOKEN_SECRET;
  if (own) return own;
  const role = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return role ? `mir-mcp-v1:${role}` : null;
}

/** 운영 사이트의 고정 주소. 회사 도메인은 DNS 가 연결된 뒤 그 주소로 접속한 사람에게 그 주소로 발급된다. */
const SITE_HOST = 'mir-smart.vercel.app';

/**
 * 연결 주소의 앞부분(https://<주소>) — 한 번 등록하면 계속 쓰는 주소라 없어지지 않는 주소여야 한다.
 *   운영 = 지금 접속한 주소(그 사람에게 열리는 것이 확실하다). VERCEL_PROJECT_PRODUCTION_URL 은 DNS 가 아직 없는 도메인일 수 있어 쓰지 않는다.
 *   미리보기·배포 하나짜리 주소 = 운영 주소. 그 배포가 지워지면 주소도 사라진다(2026-10 에 미리보기에서 받아 등록한 주소가 그렇게 끊겼다).
 *   로컬 = 요청 주소.
 */
export function stableOrigin(req: { url: string; headers: Headers }, env: Record<string, string | undefined>): string {
  if (!env.VERCEL_ENV) return new URL(req.url).origin;
  const asked = req.headers.get('x-forwarded-host') ?? new URL(req.url).host;
  return `https://${env.VERCEL_ENV === 'production' && asked !== env.VERCEL_URL ? asked : SITE_HOST}`;
}

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, c => c.charCodeAt(0));
}

const hmacKey = (secret: string) =>
  crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);

export async function signMcpToken(claims: McpClaims, secret: string): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify(claims)));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(body)));
  return `${body}.${b64url(sig)}`;
}

/** 서명·만료가 맞으면 내용, 아니면 null. */
export async function verifyMcpToken(token: string, secret: string, now = Date.now()): Promise<McpClaims | null> {
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return null;
  try {
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), fromB64url(sig) as BufferSource, enc.encode(body));
    if (!ok) return null;
    const c = JSON.parse(new TextDecoder().decode(fromB64url(body))) as McpClaims;
    if (typeof c.u !== 'string' || typeof c.p !== 'string' || typeof c.exp !== 'number' || c.exp < now) return null;
    if (c.r !== undefined && !(Number.isInteger(c.r) && c.r > 0)) return null;
    return c;
  } catch {
    return null;
  }
}
