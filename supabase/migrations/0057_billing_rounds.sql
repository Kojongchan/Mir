-- =====================================================================
-- 0057 — 기성 회차(3단계, D49) (추가만)
--  · billing_forms  : 현장마다 한 번 정하는 기성 서류 설정(공사명·발주처·차수 계약·계약상대자·간접비 항목…).
--  · billing_rounds : 회차. draft(작성 중)에는 사람이 고친 것(edits)만, 마감(closed)하면 계산 결과(result)를 통째로 남긴다.
--    - 마감한 회차는 고치거나 지울 수 없다(트리거). 다시 열 수 있는 것은 마지막 회차뿐이고, 마감·다시 열기는 history 에 남는다.
--    - 작성 중인 회차는 현장마다 하나. 기준일은 앞 회차보다 빠를 수 없다. 이월(opening)은 첫 회차로만.
--  승인 단계는 두지 않는다(D46). 예전 billing_items·monthly_records 는 그대로 둔다.
-- =====================================================================

create table if not exists public.billing_forms (
  project_id uuid primary key references public.projects on delete cascade,
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object' and char_length(data::text) <= 200000),
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now()
);

create table if not exists public.billing_rounds (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  seq int not null default 0,                                   -- 현장 전체 차례(트리거가 매김)
  phase int not null default 1 check (phase between 1 and 99),  -- 차수(장기계속공사)
  no int not null check (no between 1 and 999),                 -- 그 차수 안의 회차
  kind text not null default 'simple' check (kind in ('opening', 'simple', 'formal')),
  basis_date date not null,
  status text not null default 'draft' check (status in ('draft', 'closed')),
  edits jsonb not null default '{}'::jsonb check (jsonb_typeof(edits) = 'object' and char_length(edits::text) <= 1000000),
  result jsonb check (result is null or (jsonb_typeof(result) = 'object' and char_length(result::text) <= 8000000)),
  view jsonb,                                                   -- 기성 현황도의 3D 시점·부재
  image text check (image is null or char_length(image) <= 600000),
  history jsonb not null default '[]'::jsonb,                   -- [{at, by, name, action:'close'|'reopen', amount}]
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_by uuid,
  closed_at timestamptz,
  constraint billing_rounds_seq_key unique (project_id, seq)
);
create unique index if not exists billing_rounds_one_draft on public.billing_rounds (project_id) where status = 'draft';

alter table public.billing_forms enable row level security;
alter table public.billing_rounds enable row level security;
do $$
declare t text;
begin
  foreach t in array array['billing_forms', 'billing_rounds'] loop
    execute format('drop policy if exists %I_select on public.%I', t, t);
    execute format('create policy %I_select on public.%I for select using (public.is_admin() or public.is_member(project_id))', t, t);
    execute format('drop policy if exists %I_insert on public.%I', t, t);
    execute format('create policy %I_insert on public.%I for insert with check (public.is_editor(project_id))', t, t);
    execute format('drop policy if exists %I_update on public.%I', t, t);
    execute format('create policy %I_update on public.%I for update using (public.is_editor(project_id)) with check (public.is_editor(project_id))', t, t);
    execute format('drop policy if exists %I_delete on public.%I', t, t);
    execute format('create policy %I_delete on public.%I for delete using (public.is_editor(project_id))', t, t);
  end loop;
end $$;

create or replace function public.billing_rounds_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  last public.billing_rounds;
  who text := coalesce((select coalesce(nullif(full_name, ''), username) from public.profiles where id = auth.uid()), '');
begin
  if tg_op = 'DELETE' then
    -- 현장을 지울 때(cascade)는 막지 않는다.
    if old.status = 'closed' and exists (select 1 from public.projects where id = old.project_id) then
      raise exception '마감한 회차는 지울 수 없습니다.' using errcode = 'P0001';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    -- 이 함수는 표 전체를 보므로(definer) 권한부터 확인한다 — 구성원이 아닌 사람에게 회차가 있는지 알리지 않는다.
    if auth.uid() is not null and not public.is_editor(new.project_id) then raise exception '이 현장의 기성을 쓸 권한이 없습니다.' using errcode = '42501'; end if;
    perform pg_advisory_xact_lock(hashtext('billing_rounds'), hashtext(new.project_id::text));
    select * into last from public.billing_rounds where project_id = new.project_id order by seq desc limit 1;
    if last.status = 'draft' then raise exception '작성 중인 회차가 있습니다. 먼저 마감하거나 지워 주세요.' using errcode = 'P0001'; end if;
    if new.kind = 'opening' and last.id is not null then raise exception '이월은 첫 회차로만 만들 수 있습니다.' using errcode = 'P0001'; end if;
    if new.basis_date < last.basis_date then raise exception '기준일은 앞 회차(%)보다 빠를 수 없습니다.', last.basis_date using errcode = 'P0001'; end if;
    new.seq := coalesce(last.seq, 0) + 1;
    new.status := 'draft'; new.result := null; new.history := '[]'::jsonb; new.closed_at := null; new.closed_by := null;
    new.created_by := auth.uid(); new.created_at := now(); new.updated_at := now();
    return new;
  end if;

  new.id := old.id; new.project_id := old.project_id; new.seq := old.seq; new.created_by := old.created_by; new.created_at := old.created_at;
  new.history := old.history; new.updated_at := now();
  if old.status = 'closed' then
    if new.status <> 'draft' then raise exception '마감한 회차는 고칠 수 없습니다. 「다시 열기」를 먼저 해 주세요.' using errcode = 'P0001'; end if;
    if exists (select 1 from public.billing_rounds where project_id = old.project_id and seq > old.seq) then
      raise exception '뒤 회차가 있어 다시 열 수 없습니다. 마지막 회차만 다시 열 수 있습니다.' using errcode = 'P0001';
    end if;
    new.phase := old.phase; new.no := old.no; new.kind := old.kind; new.basis_date := old.basis_date; new.edits := old.edits; new.view := old.view; new.image := old.image;
    new.result := null; new.closed_at := null; new.closed_by := null;
    new.history := old.history || jsonb_build_object('at', now(), 'by', auth.uid(), 'name', who, 'action', 'reopen');
    return new;
  end if;
  select * into last from public.billing_rounds where project_id = old.project_id and seq < old.seq order by seq desc limit 1;
  if new.basis_date < last.basis_date then raise exception '기준일은 앞 회차(%)보다 빠를 수 없습니다.', last.basis_date using errcode = 'P0001'; end if;
  if (new.kind = 'opening') <> (old.kind = 'opening') and last.id is not null then raise exception '이월은 첫 회차로만 만들 수 있습니다.' using errcode = 'P0001'; end if;
  if new.status = 'closed' then
    if new.result is null then raise exception '계산 결과 없이 마감할 수 없습니다.' using errcode = 'P0001'; end if;
    new.closed_at := now(); new.closed_by := auth.uid();
    new.history := old.history || jsonb_build_object('at', now(), 'by', auth.uid(), 'name', who, 'action', 'close');
  else
    new.result := null; new.closed_at := null; new.closed_by := null;
  end if;
  return new;
end $$;
revoke execute on function public.billing_rounds_guard() from public, anon, authenticated;

drop trigger if exists billing_rounds_guard on public.billing_rounds;
create trigger billing_rounds_guard before insert or update or delete on public.billing_rounds
  for each row execute function public.billing_rounds_guard();

notify pgrst, 'reload schema';
