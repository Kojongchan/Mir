-- 0048: 3D 화면 성능 기록(기기별) — 사무용·현장 PC(내장 그래픽)에서 실제로 얼마나 걸리고 얼마나 부드러운지를
-- 직접 가 보지 않고 알기 위해. 3D 화면을 연 기기마다 한 번: 그래픽 칩, 그리는 크기, 첫 화면·안정 시간, 움직일 때 fps.
-- 쓰기는 로그인한 본인 줄만, 읽기는 관리자만. 추가형·멱등.

create table if not exists public.viewer_perf (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid default auth.uid() references auth.users(id) on delete set null,
  project_id uuid references public.projects(id) on delete cascade,
  screen text,            -- model | clash | 4d5d | test
  gpu text,               -- 그래픽 칩(짧게)
  tier text,              -- high | pc | mobile (적용된 기기 등급)
  draw_w int, draw_h int, -- 실제 그리는 화소
  screen_w int, screen_h int, dpr real,
  msaa boolean,
  first_ms int, settled_ms int,
  triangles int, draw_calls int,
  move_fps real,          -- 움직이는 동안 평균 fps
  move_frames int,
  nav_step int,           -- 빠른 이동 단계(0 = 그대로)
  cache_hits int,         -- 이 브라우저 저장본에서 읽은 타일 수(0 이면 처음 연 기기)
  cores int, memory_gb real,
  ua text
);

create index if not exists viewer_perf_created_idx on public.viewer_perf (created_at desc);

alter table public.viewer_perf enable row level security;

drop policy if exists viewer_perf_insert_own on public.viewer_perf;
create policy viewer_perf_insert_own on public.viewer_perf
  for insert to authenticated with check (user_id = auth.uid());

drop policy if exists viewer_perf_select_admin on public.viewer_perf;
create policy viewer_perf_select_admin on public.viewer_perf
  for select to authenticated using (public.is_admin());

notify pgrst, 'reload schema';
