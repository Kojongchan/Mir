-- =====================================================================
-- 통합모델(3D) 자체 엔진의 홈뷰·관측점을 현장 공유로(지금까지는 각자 브라우저에만 저장).
-- 0017 viewpoints 표를 그대로 쓰고 칸만 더한다(추가형·멱등). 권한은 0023 그대로: 멤버 읽기, 실무자 이상 쓰기.
--   engine : null = 이전 IFC 뷰어(S37) 저장분, 'mir' = 자체 엔진.
--   scope  : 자체 엔진에서 어느 화면의 시점인지('model' 통합모델(3D) · 'clash' 간섭검토 — 여는 모델이 다를 수 있음).
--   kind   : 'view' 관측점 · 'home' 홈뷰(화면을 열면 처음 보이는 시점, 현장·화면마다 하나).
--   author_name : 만든 사람 이름(목록 표시).
-- camera(자체 엔진) = { position:[x,y,z], target:[x,y,z] }.
-- =====================================================================

alter table public.viewpoints add column if not exists engine text;
alter table public.viewpoints add column if not exists scope text;
alter table public.viewpoints add column if not exists kind text not null default 'view';
alter table public.viewpoints add column if not exists author_name text;

do $$ begin
  alter table public.viewpoints add constraint viewpoints_kind_check check (kind in ('view', 'home'));
exception when duplicate_object then null; end $$;

-- 홈뷰는 현장·엔진·화면마다 하나.
create unique index if not exists viewpoints_home_uniq
  on public.viewpoints (project_id, coalesce(engine, ''), coalesce(scope, ''))
  where kind = 'home';

create index if not exists viewpoints_engine_idx
  on public.viewpoints (project_id, engine, scope, kind, created_at desc);

notify pgrst, 'reload schema';
