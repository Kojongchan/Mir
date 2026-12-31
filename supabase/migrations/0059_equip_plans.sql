-- =====================================================================
-- 0059 — 장비 운용(양중) 계획(D57) (추가만)
--  어떤 부재를 어떤 크레인으로 어디에 세워 드는지와 그때의 검토 결과. 부재는 GlobalId 로 남겨 모델이 바뀌어도 다시 찾는다.
--  plan   : {member:{guids[],name,…}, job:{무게·크기·들 자리·놓을 자리…}, machine, stands[{at,turn,length}], limits, …} (lib/equip/plans.ts)
--  result : {checks:[{key,grade,value,note}], use, at} — 저장할 때의 검토 결과(다시 열면 새로 계산한다)
--  image  : 3D 화면 사진(TBM·계획서에 다시 쓴다)
-- =====================================================================

create table if not exists public.equip_plans (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 120),
  work_date date,
  plan jsonb not null check (jsonb_typeof(plan) = 'object' and char_length(plan::text) <= 200000),
  result jsonb check (result is null or (jsonb_typeof(result) = 'object' and char_length(result::text) <= 60000)),
  view jsonb check (view is null or (jsonb_typeof(view) = 'object' and char_length(view::text) <= 60000)),
  image text check (image is null or char_length(image) <= 600000),
  author text not null default '' check (char_length(author) <= 80),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists equip_plans_day on public.equip_plans (project_id, work_date desc nulls last, updated_at desc);

alter table public.equip_plans enable row level security;
drop policy if exists equip_plans_select on public.equip_plans;
create policy equip_plans_select on public.equip_plans for select using (public.is_admin() or public.is_member(project_id));
drop policy if exists equip_plans_insert on public.equip_plans;
create policy equip_plans_insert on public.equip_plans for insert with check (public.is_editor(project_id));
drop policy if exists equip_plans_update on public.equip_plans;
create policy equip_plans_update on public.equip_plans for update using (public.is_editor(project_id)) with check (public.is_editor(project_id));
drop policy if exists equip_plans_delete on public.equip_plans;
create policy equip_plans_delete on public.equip_plans for delete using (public.is_editor(project_id));
