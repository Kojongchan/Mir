import { supabase } from '../lib/supabase';
import type { TilesViewer } from './TilesViewer';

/**
 * One performance record per opened 3D screen (table viewer_perf, 0048): which graphics chip, how large the picture,
 * how long until the first picture and until it settled, and how smooth moving was — so office and site PCs with
 * integrated graphics can be measured without going to them (12-10). Sent once: 45 s after the view settled, when
 * the tab is hidden, or when the screen closes, whichever comes first. Nothing is sent before the view settles, and
 * a failed send (no table yet, offline) is dropped.
 */
export function trackViewerPerf(viewer: TilesViewer, projectId: string, screen: string): () => void {
  let sent = false, timer = 0;
  // The picture size as last seen in use: closing the screen shrinks the canvas to 1×1 before the record is sent.
  let size = { w: 0, h: 0 };
  const look = (): ReturnType<TilesViewer['stats']> | null => {
    try {
      const s = viewer.stats();
      if (s.drawWidth > 1 && s.drawHeight > 1) size = { w: s.drawWidth, h: s.drawHeight };
      return s;
    } catch { return null; } // closed
  };
  const send = () => {
    if (sent) return;
    const s = look();
    if (!s || s.settledMs === null) return;
    sent = true;
    const nav = navigator as Navigator & { deviceMemory?: number };
    const row = {
      project_id: projectId || null, screen,
      gpu: s.gpu.slice(0, 80), tier: s.tier,
      draw_w: size.w || s.drawWidth, draw_h: size.h || s.drawHeight,
      screen_w: window.screen?.width ?? null, screen_h: window.screen?.height ?? null, dpr: window.devicePixelRatio || 1,
      msaa: s.msaa, first_ms: s.firstFrameMs, settled_ms: s.settledMs,
      triangles: s.triangles, draw_calls: s.drawCalls,
      move_fps: s.moveMs > 0 ? Math.round((s.moveFrames / (s.moveMs / 1000)) * 10) / 10 : null, move_frames: s.moveFrames,
      nav_step: s.navStep, cache_hits: s.cacheHits,
      cores: nav.hardwareConcurrency ?? null, memory_gb: nav.deviceMemory ?? null,
      ua: nav.userAgent.slice(0, 200),
    };
    void supabase.from('viewer_perf').insert(row).then(() => undefined, () => undefined);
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
