-- =====================================================================
-- 포털 기본기: 공사일보 공종·업체별 인원·장비, 게시판 댓글·공지 읽음, 하도급 지급 이력·계약서 첨부.
-- 추가형·멱등. 권한은 0023 규칙 그대로: 구성원 읽기, 실무자(editor) 이상 쓰기.
-- 예외: 공지 읽음(post_reads)은 읽은 본인이 남긴다(뷰어 포함 구성원).
-- =====================================================================

-- 공사일보: 공종·업체별 인원 [{trade, company, count}], 장비 [{name, spec, count}]. 합계는 manpower·equipment 에 그대로(대시보드).
alter table public.daily_logs add column if not exists crews jsonb not null default '[]'::jsonb;
alter table public.daily_logs add column if not exists equipments jsonb not null default '[]'::jsonb;
alter table public.daily_logs add column if not exists updated_at timestamptz;

-- 게시판: 고친 시각.
alter table public.posts add column if not exists updated_at timestamptz;

-- 게시판 댓글.
create table if not exists public.post_comments (
  id          uuid primary key default gen_random_uuid(),
  post_id     uuid not null references public.posts (id) on delete cascade,
  project_id  uuid not null references public.projects (id) on delete cascade,
  body        text not null,
  author_name text,
  created_by  uuid references auth.users (id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now()
);
create index if not exists post_comments_post_idx on public.post_comments (post_id, created_at);
alter table public.post_comments enable row level security;
drop policy if exists post_comments_select on public.post_comments;
create policy post_comments_select on public.post_comments for select using (public.is_admin() or public.is_member(project_id));
drop policy if exists post_comments_insert on public.post_comments;
create policy post_comments_insert on public.post_comments for insert with check (public.is_editor(project_id));
drop policy if exists post_comments_delete on public.post_comments;
create policy post_comments_delete on public.post_comments for delete using (public.is_editor(project_id));

-- 공지 읽음: 누가 언제 읽었는지(공지 글에 「읽음 n/m」).
create table if not exists public.post_reads (
  post_id    uuid not null references public.posts (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade default auth.uid(),
  read_at    timestamptz not null default now(),
  primary key (post_id, user_id)
);
alter table public.post_reads enable row level security;
drop policy if exists post_reads_select on public.post_reads;
create policy post_reads_select on public.post_reads for select using (public.is_admin() or public.is_member(project_id));
drop policy if exists post_reads_insert on public.post_reads;
create policy post_reads_insert on public.post_reads for insert
  with check (user_id = auth.uid() and (public.is_admin() or public.is_member(project_id)));

-- 하도급 지급 이력(지급액 합계 = subcontracts.paid_amount 는 화면이 맞춘다).
create table if not exists public.subcontract_payments (
  id             uuid primary key default gen_random_uuid(),
  subcontract_id uuid not null references public.subcontracts (id) on delete cascade,
  project_id     uuid not null references public.projects (id) on delete cascade,
  paid_on        date not null,
  amount         numeric not null default 0,
  note           text,
  created_by     uuid references auth.users (id) on delete set null default auth.uid(),
  created_at     timestamptz not null default now()
);
create index if not exists subcontract_payments_sub_idx on public.subcontract_payments (subcontract_id, paid_on);
alter table public.subcontract_payments enable row level security;
drop policy if exists subcontract_payments_select on public.subcontract_payments;
create policy subcontract_payments_select on public.subcontract_payments for select using (public.is_admin() or public.is_member(project_id));
drop policy if exists subcontract_payments_insert on public.subcontract_payments;
create policy subcontract_payments_insert on public.subcontract_payments for insert with check (public.is_editor(project_id));
drop policy if exists subcontract_payments_update on public.subcontract_payments;
create policy subcontract_payments_update on public.subcontract_payments for update using (public.is_editor(project_id));
drop policy if exists subcontract_payments_delete on public.subcontract_payments;
create policy subcontract_payments_delete on public.subcontract_payments for delete using (public.is_editor(project_id));

-- 첨부: 하도급 계약서.
alter table public.attachments drop constraint if exists attachments_target_type_check;
alter table public.attachments add constraint attachments_target_type_check
  check (target_type in ('daily_log', 'post', 'issue', 'rfi', 'meeting', 'punch', 'asset', 'remote', 'subcontract'));

notify pgrst, 'reload schema';
