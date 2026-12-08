-- =====================================================================
-- 도면(2D) 측정 축척: 도면·쪽마다 「실제 길이(m) / 도면 정규화 길이」(정규화 = 도면 폭을 1로 본 길이).
-- 예: {"1": {"k": 842.0, "how": "1:500"}} — 화면 해상도와 무관하게 같은 값. 추가형·멱등, 권한은 기존 drawings 그대로.
-- =====================================================================
alter table public.drawings add column if not exists calibration jsonb not null default '{}'::jsonb;
notify pgrst, 'reload schema';
