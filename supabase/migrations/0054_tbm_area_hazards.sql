-- =====================================================================
-- 0054 — 안전·TBM 작업 위치(D44 깊은 연계, 추가만)
--  · 작업 구역(area_view)에 「글에서 찾은 위치 이름(place)」과 「위험 표시(marks — 번호·종류·이름·설명·해당 위험 줄)」가 들어간다
--    (jsonb 라 칸 추가 없음). 근로자 화면(tbm_public)이 번호 범례를 자기 언어로 보이도록 place·legend 를 더 돌려준다.
--  · 표시 모양(선·구역·원 좌표)은 사진에 이미 그려져 있어 근로자 화면에는 보내지 않는다.
-- =====================================================================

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
      else jsonb_build_object(
        'names', s.area_view -> 'names', 'count', s.area_view -> 'count', 'at', s.area_view -> 'at',
        'place', s.area_view -> 'place',
        'legend', (
          select coalesce(jsonb_agg(jsonb_build_object('n', m -> 'n', 'cat', m -> 'cat', 'label', m -> 'label', 'note', m -> 'note', 'refs', m -> 'refs')
            order by (m ->> 'n')::int), '[]'::jsonb)
          from jsonb_array_elements(case when jsonb_typeof(s.area_view -> 'marks') = 'array' then s.area_view -> 'marks' else '[]'::jsonb end) m
        )) end,
    'has_area_image', s.area_image is not null,
    'acks', (select count(*) from public.tbm_acks a where a.session_id = s.id))
  from public.tbm_sessions s
  join public.projects p on p.id = s.project_id
  where s.public_code = p_code
    and s.status = 'published'
    and s.work_date between ((now() at time zone 'Asia/Seoul')::date - 2) and ((now() at time zone 'Asia/Seoul')::date + 1)
$$;

revoke all on function public.tbm_public(text) from public;
grant execute on function public.tbm_public(text) to anon, authenticated;

notify pgrst, 'reload schema';
