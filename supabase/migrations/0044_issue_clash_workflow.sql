-- =====================================================================
-- MIR SMART — 간섭 이슈 흐름(신규 → 검토중 → 검토완료 → 수정중 → 완료, 보류) — 2026-12-08.
-- 간섭검토 결과와 그 결과로 만든 이슈가 같은 상태를 함께 쓴다(1:1). 이슈 상태에 검토완료(reviewed)·수정중(fixing)을
-- 더한다. 간섭(clashes.status)은 제약이 없어 그대로. 추가형·멱등 — 기존 값(open·in_progress·resolved·closed·on_hold) 유지.
-- =====================================================================

alter table public.issues drop constraint if exists issues_status_check;
alter table public.issues
  add constraint issues_status_check
  check (status = any (array['open', 'in_progress', 'reviewed', 'fixing', 'resolved', 'closed', 'on_hold']));
