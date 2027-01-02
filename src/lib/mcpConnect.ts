import { supabase } from './supabase';

export interface McpLink { url: string; role: string; /** AI 가 이 주소로 마지막에 들어온 시각. 아직 없으면 null. */ lastUsedAt: string | null }

/**
 * AI 연결(MCP) 개인 연결 주소 — 주소 자체가 열쇠, 만료 없음(D61). api/mcp-token.
 * look: 발급한 주소가 있으면 그대로(없으면 null) · issue: 발급(있으면 같은 주소) · renew: 재발급(기존 주소는 바로 중지).
 */
export async function requestMcpLink(mirProject: string, mode: 'look' | 'issue' | 'renew'): Promise<McpLink | null> {
  const { data } = await supabase.auth.getSession();
  const res = await fetch('/api/mcp-token', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(data.session ? { authorization: `Bearer ${data.session.access_token}` } : {}) },
    body: JSON.stringify({ mirProject, mode }),
  });
  const body = await res.json().catch(() => ({}));
  if (res.ok && body.url === null) return null;
  if (!res.ok || !body.url) throw new Error(body.error ?? `연결 주소를 받지 못했습니다(${res.status})`);
  return { url: body.url, role: body.role, lastUsedAt: body.lastUsedAt ?? null };
}
