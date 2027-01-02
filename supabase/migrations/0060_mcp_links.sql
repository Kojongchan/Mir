-- =====================================================================
-- 0060 — AI 연결(MCP) 개인 연결 주소(D61) (추가만)
--  주소는 만료 없이 계속 쓴다. 끊기는 때는 셋: 본인이 재발급(rev + 1 → 기존 주소 중지) · 구성원에서 제외(요청마다 확인) · 계정/현장 삭제.
--  주소(열쇠) 자체는 저장하지 않는다 — 서버 비밀값으로 (사용자 · 현장 · rev)에 서명한 것이라 언제든 같은 주소를 다시 만들 수 있다.
--  쓰기 정책이 없다: 서버(service role, api/mcp-token · api/mcp)만 쓴다.
-- =====================================================================

create table if not exists public.mcp_links (
  user_id uuid not null references auth.users on delete cascade,
  project_id uuid not null references public.projects on delete cascade,
  rev integer not null default 1 check (rev > 0),
  created_at timestamptz not null default now(),
  renewed_at timestamptz,
  last_used_at timestamptz,
  primary key (user_id, project_id)
);
create index if not exists mcp_links_project on public.mcp_links (project_id);

alter table public.mcp_links enable row level security;
drop policy if exists mcp_links_select on public.mcp_links;
create policy mcp_links_select on public.mcp_links for select using (user_id = (select auth.uid()) or public.is_admin());
