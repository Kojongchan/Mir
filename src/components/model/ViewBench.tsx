import { useCallback, useEffect, useRef, useState } from 'react';
import { errMessage } from '../../lib/errors';
import { supabase } from '../../lib/supabase';
import { BENCH_SECONDS, benchRoute, runBench, type BenchFrames } from '../../lib/viewBench';
import type { MirViewHost } from './viewHost';

/** 이 엔진의 지금 수치(기록에 함께 남길 것). */
export type BenchFacts = { gpu: string; tier: string; drawW: number; drawH: number; triangles: number; extra?: Record<string, unknown> };
type Saved = BenchFrames & { at: string; gpuMs?: number };

const ENGINES = { model: '지금 엔진', lab: '신엔진' } as const;
type Engine = keyof typeof ENGINES;
const KEY = (engine: Engine) => `mir.bench.${engine}`;
const load = (engine: Engine): Saved | null => { try { return JSON.parse(localStorage.getItem(KEY(engine)) ?? 'null') as Saved | null; } catch { return null; } };

/**
 * 성능 재기 창: 단추 한 번으로 정해진 길을 20초 날아다니며 실제로 그린 장수를 재고 기록한다. 통합모델(3D)과 3D 시험(신엔진)이 같은 창·
 * 같은 길을 쓴다. 이 PC 에서 잰 다른 엔진의 값이 있으면 나란히 보여 준다.
 */
export function ViewBench({ host, engine, projectId, boxes, ready, facts, onRun, onClose }: {
  host: MirViewHost; engine: Engine; projectId: string;
  boxes: () => Promise<Float32Array> | null; ready: () => boolean; facts: () => BenchFacts;
  /** 재기 시작(준비가 끝난 순간) — 그림마다의 GPU 시간을 여기서부터 모으려고. */
  onRun?: () => void; onClose: () => void;
}) {
  const [step, setStep] = useState('');
  const [result, setResult] = useState<Saved | null>(() => load(engine));
  const [error, setError] = useState('');
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const other: Engine = engine === 'lab' ? 'model' : 'lab';
  const versus = load(other);

  const start = useCallback(async () => {
    const control = new AbortController();
    abort.current = control;
    setError(''); setStep('준비하는 중…');
    const stop = () => { if (document.visibilityState === 'hidden') control.abort(); };
    document.addEventListener('visibilitychange', stop);
    try {
      const list = await boxes();
      const route = list ? benchRoute(list) : [];
      if (!route.length) throw new Error('부재 위치 정보를 읽지 못했습니다.');
      const frames = await runBench(host, route, { ready, signal: control.signal,
        onStep: (s, left) => { if (s === 'run' && left === BENCH_SECONDS) onRun?.(); setStep(s === 'prepare' ? `준비하는 중… 남은 곳 ${left}` : `재는 중… ${left}초 — 화면을 건드리지 마세요`); } });
      if (!frames) { setError('멈췄습니다. 이 탭을 켜 둔 채 다시 눌러 주세요.'); return; }
      const f = facts(), gpuMs = typeof f.extra?.gpuMs === 'number' ? f.extra.gpuMs : undefined;
      const saved: Saved = { ...frames, at: new Date().toISOString(), gpuMs };
      setResult(saved);
      try { localStorage.setItem(KEY(engine), JSON.stringify(saved)); } catch { /* storage off */ }
      if (navigator.webdriver) return; // 자동 점검은 실기기가 아니라 기록하지 않는다
      const nav = navigator as Navigator & { deviceMemory?: number };
      const { error: failed } = await supabase.from('viewer_perf').insert({
        project_id: projectId || null, screen: engine, gpu: f.gpu.slice(0, 80), tier: f.tier, draw_w: f.drawW, draw_h: f.drawH,
        screen_w: window.screen?.width ?? null, screen_h: window.screen?.height ?? null, dpr: window.devicePixelRatio || 1,
        triangles: f.triangles, move_fps: frames.fps, move_frames: frames.frames, webgpu: engine === 'lab' ? 'ok' : null,
        cores: nav.hardwareConcurrency ?? null, memory_gb: nav.deviceMemory ?? null, ua: nav.userAgent.slice(0, 200),
        extra: { ...f.extra, bench: frames },
      });
      if (failed) setError(`결과를 기록하지 못했습니다(${failed.message}). 숫자는 이 창에 그대로 있습니다.`);
    } catch (e) { setError(errMessage(e)); } finally {
      document.removeEventListener('visibilitychange', stop);
      setStep('');
      abort.current = null;
    }
  }, [boxes, engine, facts, host, onRun, projectId, ready]);

  const line = (name: string, r: Saved) => (
    <span><strong>{name}</strong> 1초에 {r.fps}장 <span className="muted">(느릴 때 {r.low}장 · 가장 길게 멈춤 {r.worstMs} ms)</span></span>
  );
  return (
    <div className="threed-test2__selbar view-bench" role="toolbar" aria-label="성능 재기">
      <strong>성능 재기</strong>
      {step ? <span aria-live="polite">{step}</span> : !result && <span className="muted">정해진 길을 20초 날아다니며 이 PC 가 1초에 몇 장을 그리는지 잽니다</span>}
      {!step && result && line(ENGINES[engine], result)}
      {!step && result && versus && line(ENGINES[other], versus)}
      {error && <span className="view-bench__error" role="alert">{error}</span>}
      {step
        ? <button type="button" className="btn btn--sm" onClick={() => abort.current?.abort()}>멈추기</button>
        : <button type="button" className="btn btn--sm btn--primary" onClick={() => void start()}>{result ? '다시 재기' : '재기'}</button>}
      <button type="button" className="btn btn--sm" onClick={onClose}>닫기</button>
    </div>
  );
}
