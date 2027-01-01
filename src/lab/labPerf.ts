import { supabase } from '../lib/supabase';
import type { LabEngine, LabStats } from './LabEngine';

/**
 * 신엔진 시험(D41) 성능 기록 — 「3D 시험(신엔진)」 메뉴만(screen = 'lab', viewer_perf 0048 + 0049 webgpu·extra).
 * 기존 3D 화면의 기록(src/viewer2/perfReport.ts)과 따로. 화면을 연 기기마다 한 번: 안정 45초 뒤, 탭을 숨길 때, 화면을 닫을 때 중 먼저.
 * 보내기 실패(오프라인 등)는 버린다.
 */
export function trackLabPerf(engine: LabEngine, projectId: string, run: string): () => void {
  // 자동 점검(자동화 브라우저)은 실기기가 아니라 기록하지 않는다.
  if (navigator.webdriver) return () => {};
  let sent = false, timer = 0;
  let last: LabStats | null = null;
  const look = (): LabStats | null => {
    try { const s = engine.stats(); if (s.drawW > 1 && s.drawH > 1) last = s; return s; } catch { return last; }
  };
  const send = () => {
    if (sent) return;
    const s = look() ?? last;
    if (!s || s.settledMs === null) return;
    sent = true;
    const nav = navigator as Navigator & { deviceMemory?: number };
    void supabase.from('viewer_perf').insert({
      project_id: projectId || null, screen: 'lab', webgpu: 'ok',
      gpu: (s.gpu || '').slice(0, 80), tier: 'lab',
      draw_w: s.drawW, draw_h: s.drawH,
      screen_w: window.screen?.width ?? null, screen_h: window.screen?.height ?? null, dpr: window.devicePixelRatio || 1,
      msaa: true, first_ms: s.firstMs, settled_ms: s.settledMs,
      triangles: s.triangles + s.terrainTriangles, draw_calls: null,
      move_fps: s.moveFrames > 0 ? s.moveFps : null, move_frames: s.moveFrames,
      nav_step: 0, cache_hits: null,
      cores: nav.hardwareConcurrency ?? null, memory_gb: nav.deviceMemory ?? null,
      ua: nav.userAgent.slice(0, 200),
      extra: {
        // fps: 'drawn' = 실제로 그린 장수(12-30 전 기록은 화면 갱신 횟수라 견주지 않는다)
        run, fps: 'drawn', wholeError: s.wholeError, wholeMs: s.wholeMs, wholeDone: s.wholeDone, wholeTotal: s.wholeTotal, poolMB: s.poolMB, gpuMs: s.gpuMs,
        tau: s.tau, clusters: s.clusters, structureTriangles: s.triangles, terrainTriangles: s.terrainTriangles,
        terrainTiles: s.terrainTiles, resident: s.resident, loadedMB: s.loadedMB, poolPct: s.poolPct, frameMs: s.frameMs,
      },
    }).then(() => undefined, () => undefined);
  };
  const poll = window.setInterval(() => {
    const s = look();
    if (s && s.settledMs !== null && !timer) timer = window.setTimeout(send, 45_000);
    if (sent) window.clearInterval(poll);
  }, 2000);
  const onHide = () => { if (document.visibilityState === 'hidden') send(); };
  document.addEventListener('visibilitychange', onHide);
  return () => {
    send();
    window.clearInterval(poll); window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', onHide);
  };
}

/** WebGPU 를 쓸 수 없는 기기 기록(한 번) — 어떤 PC·브라우저가 안 되는지 모으려고. */
export function reportNoWebgpu(projectId: string, reason: 'no-api' | 'no-adapter' | 'error', detail: string): void {
  if (navigator.webdriver) return; // 자동 점검은 기록하지 않음
  const nav = navigator as Navigator & { deviceMemory?: number };
  void supabase.from('viewer_perf').insert({
    project_id: projectId || null, screen: 'lab', webgpu: reason, tier: 'lab',
    screen_w: window.screen?.width ?? null, screen_h: window.screen?.height ?? null, dpr: window.devicePixelRatio || 1,
    cores: nav.hardwareConcurrency ?? null, memory_gb: nav.deviceMemory ?? null, ua: nav.userAgent.slice(0, 200),
    extra: { detail: detail.slice(0, 300) },
  }).then(() => undefined, () => undefined);
}
