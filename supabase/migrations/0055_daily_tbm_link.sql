-- =====================================================================
-- 0055 — 메뉴 연계 ② TBM → 공사일보 · ④ 공사일보 → 다음 날 TBM (추가만)
--  · daily_logs.safety: 그날 TBM 에서 불러온 안전 기록(TBM 별 서명·몸 상태 나쁨·작업 위치, 서명 인원 합,
--    근로자 질문·위험 제보, 폭염 단계). 작업 위치 사진은 TBM 것을 보여 준다(두 번 저장하지 않음).
--  · daily_logs.tomorrow: 내일 작업 예정 — 다음 날 TBM 의 작업 줄 초안이 된다.
-- 기존 일보·화면에는 영향 없음(빈 칸).
-- =====================================================================

alter table public.daily_logs add column if not exists safety jsonb;
alter table public.daily_logs add column if not exists tomorrow text;
alter table public.daily_logs drop constraint if exists daily_logs_safety_chk;
alter table public.daily_logs add constraint daily_logs_safety_chk
  check (safety is null or (jsonb_typeof(safety) = 'object' and char_length(safety::text) <= 30000));
alter table public.daily_logs drop constraint if exists daily_logs_tomorrow_chk;
alter table public.daily_logs add constraint daily_logs_tomorrow_chk check (tomorrow is null or char_length(tomorrow) <= 3000);

notify pgrst, 'reload schema';
