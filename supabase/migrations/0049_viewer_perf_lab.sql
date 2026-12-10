-- 0049: 신엔진 시험(결정 D41) 성능 기록 칸 — 「3D 시험(신엔진)」 메뉴(screen = 'lab')만 채운다. 기존 3D 화면 기록은 그대로.
--   webgpu: 이 기기·브라우저에서 WebGPU 를 쓸 수 있었는지(ok | no-api | no-adapter | error)
--   extra : 시험 엔진 수치(허용 화면 오차, 그린 덩어리·지형 삼각형, 올라온 페이지, 받은 MB, 한 그림 ms 등)
-- 추가형·멱등.

alter table public.viewer_perf add column if not exists webgpu text;
alter table public.viewer_perf add column if not exists extra jsonb;

notify pgrst, 'reload schema';
