// =====================================================================
// MIR — AI 연결(MCP) 개인 연결 주소. POST /api/mcp-token { mirProject, mode } (로그인 사용자, 프로젝트 멤버)
//   mode 'look'  : 발급한 주소가 있으면 그대로 보여 준다(없으면 url = null)
//   mode 'issue' : 없으면 발급, 있으면 같은 주소 (기본값)
//   mode 'renew' : 재발급 — 새 주소를 주고 기존 주소는 바로 중지
//   → { url, role, lastUsedAt }  — url 을 자기 Claude(사용자 지정 커넥터)·ChatGPT(개발자 모드)에 등록한다.
// 주소 자체가 열쇠다(남에게 주지 않는다). 만료 없음(D61) — 재발급하거나 멤버에서 빠지면 바로 막힘(서버가 요청마다 확인).
// Required env: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY (+ 선택 MCP_TOKEN_SECRET).
// =====================================================================
import { createClient } from '@supabase/supabase-js';
import { linkClaims, mcpSecret, signMcpToken, stableOrigin } from './_mcp-token';

export const config = { runtime: 'edge' };

const SUPABASE_URL = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  const secret = mcpSecret();
  if (!SUPABASE_URL || !SERVICE_ROLE || !secret) return json({ error: 'AI 연결이 설정되지 않았습니다(서버 환경변수).' }, 503);
  let body: any;
  try { body = await req.json(); } catch { return json({ error: 'invalid body' }, 400); }
  const project = String(body?.mirProject ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(project)) return json({ error: 'mirProject 필요' }, 400);
  const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!bearer) return json({ error: 'missing bearer token' }, 401);
  const supa = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });
  const { data, error } = await supa.auth.getUser(bearer);
  if (error || !data?.user) return json({ error: 'invalid session' }, 401);
  const { data: prof } = await supa.from('profiles').select('is_admin').eq('id', data.user.id).maybeSingle();
  const { data: mem } = await supa.from('project_members').select('role').eq('project_id', project).eq('user_id', data.user.id).maybeSingle();
  if (!prof?.is_admin && !mem) return json({ error: '이 프로젝트의 멤버가 아닙니다.' }, 403);
  const role = prof?.is_admin ? 'admin' : mem?.role ?? 'viewer';

  const mine = { user_id: data.user.id, project_id: project };
  const read = () => supa.from('mcp_links').select('rev, last_used_at').match(mine).maybeSingle();
  let { data: link, error: failed } = await read();
  if (!failed && !link && body.mode !== 'look') {
    await supa.from('mcp_links').upsert(mine, { onConflict: 'user_id,project_id', ignoreDuplicates: true });
    ({ data: link, error: failed } = await read());
  } else if (link && body.mode === 'renew') {
    // 번호가 그대로일 때만 올린다 — 두 번 눌러도 한 번만 바뀐다
    await supa.from('mcp_links').update({ rev: link.rev + 1, renewed_at: new Date().toISOString(), last_used_at: null }).match({ ...mine, rev: link.rev });
    ({ data: link, error: failed } = await read());
  }
  if (failed || (!link && body.mode !== 'look')) return json({ error: '연결 주소를 저장하지 못했습니다. 잠시 뒤 다시 시도하세요.' }, 502);
  if (!link) return json({ url: null, role, lastUsedAt: null });
  const claims = linkClaims(data.user.id, project, link.rev);
  // expiresAt 은 배포 직후 예전 화면이 읽는 값 — 지금 화면은 쓰지 않는다
  return json({ url: `${stableOrigin(req, process.env)}/api/mcp/${await signMcpToken(claims, secret)}`, role, lastUsedAt: link.last_used_at, expiresAt: new Date(claims.exp).toISOString() });
}
