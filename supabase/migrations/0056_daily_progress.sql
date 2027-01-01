-- =====================================================================
-- 0056 — 메뉴 연계 ③ 공사일보 → 4D 실적 (추가만)
--  · daily_logs.progress: 그날 진행·완료한 공정 작업 [{setup, code, name, state:'work'|'done'}].
--    4D(공정·공사비) 화면이 일보 실적으로 작업의 실적 시작(처음 적힌 날)·완료(완료로 적힌 날)를 채운다
--    → 4D 색칠·공정률·기성. TBM 에서 4D 작업을 불러왔으면 일보 「TBM에서 불러오기」로 함께 들어온다.
-- 기존 일보·화면에는 영향 없음(빈 칸).
-- =====================================================================

alter table public.daily_logs add column if not exists progress jsonb;
alter table public.daily_logs drop constraint if exists daily_logs_progress_chk;
alter table public.daily_logs add constraint daily_logs_progress_chk
  check (progress is null or (jsonb_typeof(progress) = 'array' and char_length(progress::text) <= 20000));

notify pgrst, 'reload schema';
