-- =====================================================================
-- 0053 — 안전·TBM ↔ BIM 작업 구역(D43 시험 메뉴, 추가만)
--  · tbm_sessions.area_view: 통합모델(자체 엔진)에서 고른 작업 구역 — 카메라(position·target)·작업 부재(GlobalId 목록)·
--    부재 이름 몇 개·고른 시각. 장비 운용이 개발되면 같은 화면에 장비 배치를 얹는다(이 jsonb 에 이어 붙인다).
--  · tbm_sessions.area_image: 그 화면 사진(JPEG data URL, 작업 부재 강조) — 진행 모드·근로자 휴대폰·일지에 쓴다.
--    목록 조회가 무거워지지 않게 따로 읽는다.
--  · tbm_public: 작업 구역 이름·부재 수·사진 유무(사진은 tbm_public_image 로 한 번만)
--  · tbm_public_stamp: 근로자 화면이 15초마다 「바뀌었나」만 묻는 가벼운 함수(고친 시각)
-- =====================================================================

alter table public.tbm_sessions add column if not exists area_view jsonb;
alter table public.tbm_sessions add column if not exists area_image text;
alter table public.tbm_sessions drop constraint if exists tbm_sessions_area_image_chk;
alter table public.tbm_sessions add constraint tbm_sessions_area_image_chk
  check (area_image is null or (char_length(area_image) <= 400000 and area_image like 'data:image/jpeg;base64,%'));
alter table public.tbm_sessions drop constraint if exists tbm_sessions_area_view_chk;
alter table public.tbm_sessions add constraint tbm_sessions_area_view_chk
  check (area_view is null or (jsonb_typeof(area_view) = 'object' and char_length(area_view::text) <= 60000));

create or replace function public.tbm_public(p_code text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'title', s.title, 'area', s.area, 'work_date', s.work_date, 'lines', s.lines, 'weather', s.weather,
    'languages', s.languages, 'translations', s.translations, 'project', p.name,
    'leader', s.leader, 'crew', s.crew, 'updated_at', s.updated_at,
    'area_view', case when s.area_view is null then null
      else jsonb_build_object('names', s.area_view -> 'names', 'count', s.area_view -> 'count', 'at', s.area_view -> 'at') end,
    'has_area_image', s.area_image is not null,
    'acks', (select count(*) from public.tbm_acks a where a.session_id = s.id))
  from public.tbm_sessions s
  join public.projects p on p.id = s.project_id
  where s.public_code = p_code
    and s.status = 'published'
    and s.work_date between ((now() at time zone 'Asia/Seoul')::date - 2) and ((now() at time zone 'Asia/Seoul')::date + 1)
$$;

create or replace function public.tbm_public_image(p_code text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select s.area_image
  from public.tbm_sessions s
  where s.public_code = p_code
    and s.status = 'published'
    and s.work_date between ((now() at time zone 'Asia/Seoul')::date - 2) and ((now() at time zone 'Asia/Seoul')::date + 1)
$$;

create or replace function public.tbm_public_stamp(p_code text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select s.updated_at::text
  from public.tbm_sessions s
  where s.public_code = p_code
    and s.status = 'published'
    and s.work_date between ((now() at time zone 'Asia/Seoul')::date - 2) and ((now() at time zone 'Asia/Seoul')::date + 1)
$$;

revoke all on function public.tbm_public(text) from public;
revoke all on function public.tbm_public_image(text) from public;
revoke all on function public.tbm_public_stamp(text) from public;
grant execute on function public.tbm_public(text) to anon, authenticated;
grant execute on function public.tbm_public_image(text) to anon, authenticated;
grant execute on function public.tbm_public_stamp(text) to anon, authenticated;

notify pgrst, 'reload schema';
