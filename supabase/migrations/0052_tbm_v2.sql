-- =====================================================================
-- 0052 — 안전·TBM 2차(D43 시험 메뉴): 시중 TBM 서비스의 실제 흐름에 맞춘 칸 추가(추가만).
--  · tbm_sessions: 진행자(leader)·작업반(crew)·현장 사진(photos: docs 버킷 경로 목록)
--  · tbm_acks: 몸 상태(health)·확인 항목(checks: 보호구·이해)·손서명(signature, PNG data URL)·
--              질문/위험 제보(comment, 근로자 언어 그대로)·확인 방식(via: 각자 휴대폰 qr / 반장 기기 device)
--  · tbm_public: 진행자·작업반·고친 시각(근로자 화면이 새 내용을 알아챔)도 돌려준다
--  · tbm_ack: 위 칸을 받는 판으로 바꾼다(옛 4개 인자 판은 지운다 — 쓰는 곳은 아직 시험 화면뿐)
-- =====================================================================

alter table public.tbm_sessions add column if not exists leader text;
alter table public.tbm_sessions add column if not exists crew text;
alter table public.tbm_sessions add column if not exists photos jsonb not null default '[]'::jsonb;
alter table public.tbm_sessions drop constraint if exists tbm_sessions_leader_len;
alter table public.tbm_sessions add constraint tbm_sessions_leader_len check (leader is null or char_length(leader) <= 40);
alter table public.tbm_sessions drop constraint if exists tbm_sessions_crew_len;
alter table public.tbm_sessions add constraint tbm_sessions_crew_len check (crew is null or char_length(crew) <= 60);

alter table public.tbm_acks add column if not exists health text;
alter table public.tbm_acks add column if not exists checks jsonb not null default '{}'::jsonb;
alter table public.tbm_acks add column if not exists signature text;
alter table public.tbm_acks add column if not exists comment text;
alter table public.tbm_acks add column if not exists via text not null default 'qr';
alter table public.tbm_acks drop constraint if exists tbm_acks_health_chk;
alter table public.tbm_acks add constraint tbm_acks_health_chk check (health is null or health in ('good', 'bad'));
alter table public.tbm_acks drop constraint if exists tbm_acks_via_chk;
alter table public.tbm_acks add constraint tbm_acks_via_chk check (via in ('qr', 'device'));
alter table public.tbm_acks drop constraint if exists tbm_acks_sign_chk;
alter table public.tbm_acks add constraint tbm_acks_sign_chk check (signature is null or (char_length(signature) <= 60000 and signature like 'data:image/png;base64,%'));
alter table public.tbm_acks drop constraint if exists tbm_acks_comment_len;
alter table public.tbm_acks add constraint tbm_acks_comment_len check (comment is null or char_length(comment) <= 300);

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
    'acks', (select count(*) from public.tbm_acks a where a.session_id = s.id))
  from public.tbm_sessions s
  join public.projects p on p.id = s.project_id
  where s.public_code = p_code
    and s.status = 'published'
    and s.work_date between ((now() at time zone 'Asia/Seoul')::date - 2) and ((now() at time zone 'Asia/Seoul')::date + 1)
$$;

drop function if exists public.tbm_ack(text, text, text, text);

create or replace function public.tbm_ack(
  p_code text, p_lang text, p_name text, p_team text,
  p_health text default null, p_checks jsonb default '{}'::jsonb, p_signature text default null,
  p_comment text default null, p_via text default 'qr')
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_project uuid;
  v_n integer;
  v_name text := trim(coalesce(p_name, ''));
  v_checks jsonb := coalesce(p_checks, '{}'::jsonb);
begin
  select id, project_id into v_id, v_project
    from public.tbm_sessions
   where public_code = p_code
     and status = 'published'
     and work_date between ((now() at time zone 'Asia/Seoul')::date - 2) and ((now() at time zone 'Asia/Seoul')::date + 1);
  if v_id is null then raise exception 'tbm not open'; end if;
  if char_length(v_name) = 0 or char_length(v_name) > 40 then raise exception 'invalid name'; end if;
  if p_health is not null and p_health not in ('good', 'bad') then raise exception 'invalid health'; end if;
  if jsonb_typeof(v_checks) <> 'object' or char_length(v_checks::text) > 200 then raise exception 'invalid checks'; end if;
  if p_signature is not null and (char_length(p_signature) > 60000 or p_signature not like 'data:image/png;base64,%') then raise exception 'invalid signature'; end if;
  if coalesce(p_via, 'qr') not in ('qr', 'device') then raise exception 'invalid via'; end if;
  select count(*) into v_n from public.tbm_acks where session_id = v_id;
  if v_n >= 500 then raise exception 'too many acks'; end if;
  insert into public.tbm_acks (session_id, project_id, lang, worker_name, team, health, checks, signature, comment, via)
  values (v_id, v_project, left(coalesce(p_lang, ''), 12), v_name, nullif(left(trim(coalesce(p_team, '')), 40), ''),
          p_health, v_checks, p_signature, nullif(left(trim(coalesce(p_comment, '')), 300), ''), coalesce(p_via, 'qr'));
  return v_n + 1;
end
$$;

revoke all on function public.tbm_public(text) from public;
revoke all on function public.tbm_ack(text, text, text, text, text, jsonb, text, text, text) from public;
grant execute on function public.tbm_public(text) to anon, authenticated;
grant execute on function public.tbm_ack(text, text, text, text, text, jsonb, text, text, text) to anon, authenticated;

notify pgrst, 'reload schema';
