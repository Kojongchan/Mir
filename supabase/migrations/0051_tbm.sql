-- 0051 다국어 TBM(D43 시험 메뉴 「안전·TBM (시험)」) — 표 추가만, 기존 표는 그대로.
-- 작업 전 안전 회의(TBM) 내용을 근로자 언어로 번역해 QR 로 보여 주고(읽어주기는 브라우저), 근로자가 「확인」을 남긴다.
-- 근로자 화면은 로그인 없이 공개 코드로만 읽고 쓰는 함수 2개(tbm_public·tbm_ack)를 쓴다 — 다른 자료는 보이지 않는다.

create table if not exists public.tbm_sessions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  work_date date not null default ((now() at time zone 'Asia/Seoul')::date),
  title text not null default '',
  area text,
  -- 줄: [{id, kind: 'work'|'rule'|'note', ko, phraseKey?, cat?}]
  lines jsonb not null default '[]'::jsonb,
  cats text[] not null default '{}',
  -- {temp, humidity, feels, wind, rain, source: 'manual'|'api'}
  weather jsonb not null default '{}'::jsonb,
  languages text[] not null default '{}',
  -- {lang: {lineId: {text, src: 'phrase'|'browser'|'claude'|'manual', ok?: bool}}}
  translations jsonb not null default '{}'::jsonb,
  public_code text unique,
  status text not null default 'draft' check (status in ('draft', 'published', 'closed')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists tbm_sessions_project_idx on public.tbm_sessions (project_id, work_date desc);
alter table public.tbm_sessions enable row level security;
drop policy if exists tbm_sessions_select on public.tbm_sessions;
create policy tbm_sessions_select on public.tbm_sessions for select using (public.is_admin() or public.is_member(project_id));
drop policy if exists tbm_sessions_insert on public.tbm_sessions;
create policy tbm_sessions_insert on public.tbm_sessions for insert with check (public.is_editor(project_id));
drop policy if exists tbm_sessions_update on public.tbm_sessions;
create policy tbm_sessions_update on public.tbm_sessions for update using (public.is_editor(project_id)) with check (public.is_editor(project_id));
drop policy if exists tbm_sessions_delete on public.tbm_sessions;
create policy tbm_sessions_delete on public.tbm_sessions for delete using (public.is_editor(project_id));

create table if not exists public.tbm_acks (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.tbm_sessions (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  lang text not null,
  worker_name text not null check (char_length(worker_name) between 1 and 40),
  team text check (team is null or char_length(team) <= 40),
  acked_at timestamptz not null default now()
);
create index if not exists tbm_acks_session_idx on public.tbm_acks (session_id, acked_at);
alter table public.tbm_acks enable row level security;
drop policy if exists tbm_acks_select on public.tbm_acks;
create policy tbm_acks_select on public.tbm_acks for select using (public.is_admin() or public.is_member(project_id));
drop policy if exists tbm_acks_delete on public.tbm_acks;
create policy tbm_acks_delete on public.tbm_acks for delete using (public.is_editor(project_id));
-- 넣기는 tbm_ack 함수로만(근로자는 로그인하지 않는다).

-- 현장이 고치거나 더한 표준 안전 문장(기본 문장은 앱 코드에, 같은 base_key 면 덮어씀)
create table if not exists public.safety_phrases (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  base_key text,
  category text not null,
  ko text not null,
  translations jsonb not null default '{}'::jsonb,
  reviewed jsonb not null default '{}'::jsonb,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
create unique index if not exists safety_phrases_base_key on public.safety_phrases (project_id, base_key) where base_key is not null;
alter table public.safety_phrases enable row level security;
drop policy if exists safety_phrases_select on public.safety_phrases;
create policy safety_phrases_select on public.safety_phrases for select using (public.is_admin() or public.is_member(project_id));
drop policy if exists safety_phrases_write on public.safety_phrases;
create policy safety_phrases_write on public.safety_phrases for all using (public.is_editor(project_id)) with check (public.is_editor(project_id));

-- 현장 은어 → 표준어(번역 전에 바꿈)
create table if not exists public.site_glossary (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  term text not null,
  standard text not null,
  note text,
  created_at timestamptz not null default now(),
  unique (project_id, term)
);
alter table public.site_glossary enable row level security;
drop policy if exists site_glossary_select on public.site_glossary;
create policy site_glossary_select on public.site_glossary for select using (public.is_admin() or public.is_member(project_id));
drop policy if exists site_glossary_write on public.site_glossary;
create policy site_glossary_write on public.site_glossary for all using (public.is_editor(project_id)) with check (public.is_editor(project_id));

-- 근로자 화면: 게시한 TBM 만, 작업일 기준 이틀 전 ~ 하루 뒤(작업일 3일)까지.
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
    'acks', (select count(*) from public.tbm_acks a where a.session_id = s.id))
  from public.tbm_sessions s
  join public.projects p on p.id = s.project_id
  where s.public_code = p_code
    and s.status = 'published'
    and s.work_date between ((now() at time zone 'Asia/Seoul')::date - 2) and ((now() at time zone 'Asia/Seoul')::date + 1)
$$;

create or replace function public.tbm_ack(p_code text, p_lang text, p_name text, p_team text)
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
begin
  select id, project_id into v_id, v_project
    from public.tbm_sessions
   where public_code = p_code
     and status = 'published'
     and work_date between ((now() at time zone 'Asia/Seoul')::date - 2) and ((now() at time zone 'Asia/Seoul')::date + 1);
  if v_id is null then raise exception 'tbm not open'; end if;
  if char_length(v_name) = 0 or char_length(v_name) > 40 then raise exception 'invalid name'; end if;
  select count(*) into v_n from public.tbm_acks where session_id = v_id;
  if v_n >= 500 then raise exception 'too many acks'; end if;
  insert into public.tbm_acks (session_id, project_id, lang, worker_name, team)
  values (v_id, v_project, left(coalesce(p_lang, ''), 12), v_name, nullif(left(trim(coalesce(p_team, '')), 40), ''));
  return v_n + 1;
end
$$;

revoke all on function public.tbm_public(text) from public;
revoke all on function public.tbm_ack(text, text, text, text) from public;
grant execute on function public.tbm_public(text) to anon, authenticated;
grant execute on function public.tbm_ack(text, text, text, text) to anon, authenticated;

notify pgrst, 'reload schema';
