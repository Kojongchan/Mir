-- =====================================================================
-- 0058 — 저장 묶음(4단계, D50) (추가만)
--  자주 쓰는 부재 묶음(하부공·매설물…)을 이름 붙여 현장이 같이 쓴다. 부재 목록이 아니라 「찾는 방법」을 남긴다 —
--  parts: [{t:'place',path[]} 구조물 순 자리 | {t:'node',path[]} 파일 순 가지 | {t:'find',q,value} 검색식 | {t:'ids',ids[]} GlobalId].
--  모델이 새 버전으로 바뀌어도 그때 모델에서 다시 찾는다.
-- =====================================================================

create table if not exists public.object_sets (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  note text not null default '' check (char_length(note) <= 300),
  parts jsonb not null check (jsonb_typeof(parts) = 'array' and jsonb_array_length(parts) between 1 and 200 and char_length(parts::text) <= 400000),
  count int not null default 0 check (count >= 0),              -- 저장할 때 찾은 부재 수(모델이 바뀌어 달라지면 알린다)
  author text not null default '' check (char_length(author) <= 80),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint object_sets_name_key unique (project_id, name)
);

alter table public.object_sets enable row level security;
drop policy if exists object_sets_select on public.object_sets;
create policy object_sets_select on public.object_sets for select using (public.is_admin() or public.is_member(project_id));
drop policy if exists object_sets_insert on public.object_sets;
create policy object_sets_insert on public.object_sets for insert with check (public.is_editor(project_id));
drop policy if exists object_sets_update on public.object_sets;
create policy object_sets_update on public.object_sets for update using (public.is_editor(project_id)) with check (public.is_editor(project_id));
drop policy if exists object_sets_delete on public.object_sets;
create policy object_sets_delete on public.object_sets for delete using (public.is_editor(project_id));
