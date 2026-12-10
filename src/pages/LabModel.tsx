import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { LabEngine, type LabStats } from '../lab/LabEngine';
import type { LabIndex } from '../lab/format';
import { reportNoWebgpu, trackLabPerf } from '../lab/labPerf';
import { supabase } from '../lib/supabase';

/**
 * 3D 시험(신엔진) — 결정 D41. 통합모델(3D)과 같은 모델(가벼운 타일의 원본 단계 + 같은 지형)을 새 그리기 엔진
 * (WebGPU · 덩어리 단계 · 화면 크기 기준 1px)으로 띄워 내장 그래픽 PC 에서 나란히 비교한다.
 * 기존 통합모델(3D)과 코드·상태·데이터가 따로다(src/lab/*, /api/lab-model, R2 <model>/lab-clusters/). 이 화면은 돌리기·이동·확대·
 * 클릭 선택만 한다(측정·단면 등은 기존 화면).
 */
type Phase = 'starting' | 'loading' | 'ready' | 'nogpu' | 'error';

const LAB_STATS_KEY = 'mir.lab.stats';
const LAB_TAU_KEY = 'mir.lab.tau';
/** 단계 기준(허용 화면 오차 px): 작을수록 곱게. 1 = 기본(가장 고움). */
const TAUS = [1, 2, 3] as const;

export function LabModel() {
  const { projectId = '' } = useParams();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<LabEngine | null>(null);
  const [phase, setPhase] = useState<Phase>('starting');
  const [message, setMessage] = useState('');
  const [warning, setWarning] = useState('');
  const [stats, setStats] = useState<LabStats | null>(null);
  const [selected, setSelected] = useState(0);
  const [terrainOn, setTerrainOn] = useState(true);
  const [statsOn, setStatsOn] = useState(() => { try { return localStorage.getItem(LAB_STATS_KEY) !== '0'; } catch { return true; } });
  const [built, setBuilt] = useState<string | null>(null);
  const [tau, setTau] = useState<number>(() => { try { const v = Number(localStorage.getItem(LAB_TAU_KEY)); return (TAUS as readonly number[]).includes(v) ? v : 1; } catch { return 1; } });
  const tauRef = useRef(tau);

  useEffect(() => {
    let alive = true;
    let stopPerf: (() => void) | null = null;
    const canvas = canvasRef.current;
    if (!canvas || !projectId) return;
    void (async () => {
      // 1) WebGPU
      let engine: LabEngine;
      // 자동 점검용(?offscreen=1): 화면 대신 메모리 그림에 그리고 엔진을 window.__mirLab 으로(헤드리스 크롬은 WebGPU 캔버스를 못 띄운다).
      const offscreen = new URLSearchParams(window.location.search).get('offscreen') === '1';
      try {
        engine = await LabEngine.create(canvas, { offscreen });
        if (offscreen) (window as unknown as { __mirLab?: LabEngine }).__mirLab = engine;
      } catch (e) {
        if (!alive) return;
        const reason = !('gpu' in navigator) ? 'no-api' : /쓸 수 없습니다/.test(String(e)) ? 'no-adapter' : 'error';
        reportNoWebgpu(projectId, reason, String(e));
        setMessage(String(e instanceof Error ? e.message : e));
        setPhase('nogpu');
        return;
      }
      if (!alive) { engine.dispose(); return; }
      engineRef.current = engine;
      engine.setTau(tauRef.current);
      setPhase('loading');
      try {
        // 2) 서명된 주소(이 메뉴 전용 API)
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        if (!token) throw new Error('로그인이 필요합니다.');
        const res = await fetch(`/api/lab-model?project=${encodeURIComponent(projectId)}`, { headers: { authorization: `Bearer ${token}` } });
        const body = (await res.json().catch(() => ({}))) as { error?: string; urls?: Record<string, string>; run?: string; builtAt?: string | null; hash?: Record<string, string | null> | null };
        if (!res.ok || !body.urls) throw new Error(body.error ?? `시험 데이터를 열지 못했습니다(HTTP ${res.status}).`);
        const urls = body.urls;
        const index = (await (await fetch(urls['index.json'])).json()) as LabIndex;
        if (!alive) return;
        setBuilt(body.builtAt ?? null);
        // 3) 열기
        await engine.open(index, {
          urlOf: (f) => urls[f] ?? '',
          key: `lab/${body.run ?? 'run'}`,
          cacheKeyOf: (f) => (body.hash?.[f] ? `lab/h/${body.hash[f]}` : `lab/${body.run ?? 'run'}/${f}`),
          onStats: (s) => { if (alive) setStats(s); },
          onError: (m) => { if (alive) setWarning(m); },
        });
        if (!alive) return;
        setPhase('ready');
        stopPerf = trackLabPerf(engine, projectId, body.run ?? '');
      } catch (e) {
        if (!alive) return;
        setMessage(String(e instanceof Error ? e.message : e));
        setPhase('error');
      }
    })();
    return () => {
      alive = false;
      stopPerf?.();
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, [projectId]);

  // 클릭(끌지 않은 클릭)으로 부재 선택 · 빈 곳 클릭은 해제
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      down = { x: e.clientX, y: e.clientY };
      // 누른 곳을 회전 중심으로(기존 통합모델 화면과 같은 느낌).
      engineRef.current?.orbitAt(e.clientX, e.clientY);
    };
    const onUp = (e: PointerEvent) => {
      const d = down; down = null;
      const engine = engineRef.current;
      if (!d || !engine || e.button !== 0 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return;
      void engine.pick(e.clientX, e.clientY).then((id) => { engine.select(id); setSelected(id); });
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerup', onUp);
    return () => { canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointerup', onUp); };
  }, []);

  const pickTau = (v: number) => {
    tauRef.current = v;
    setTau(v);
    engineRef.current?.setTau(v);
    try { localStorage.setItem(LAB_TAU_KEY, String(v)); } catch { /* storage off */ }
  };
  const toggleStats = () => setStatsOn((v) => { try { localStorage.setItem(LAB_STATS_KEY, v ? '0' : '1'); } catch { /* storage off */ } return !v; });
  const s = stats;

  return (
    <div className="threed-test threed-test--v2 threed-test--project lab-model">
      <div className="threed-test__viewer">
        <div className="viewer-bar threed-test__bar">
          <strong className="lab-model__title">3D 시험 (신엔진)</strong>
          <button className="btn btn--sm" disabled={phase !== 'ready'} onClick={() => engineRef.current?.frameAll()}>전체 보기</button>
          <button className={`btn btn--sm${terrainOn ? ' btn--primary' : ''}`} aria-pressed={terrainOn} disabled={phase !== 'ready'}
            onClick={() => { const on = !terrainOn; setTerrainOn(on); engineRef.current?.setTerrainShown(on); }}>지형</button>
          <label className="threed-test2__tier" title="허용 화면 오차: 작을수록 멀리 있는 부분도 곱게 그립니다(1px 가 가장 고움)">
            단계 기준
            <select value={tau} onChange={(e) => pickTau(Number(e.target.value))}>
              {TAUS.map((v) => <option key={v} value={v}>{v}px{v === 1 ? ' (가장 고움)' : ''}</option>)}
            </select>
          </label>
          <button className={`btn btn--sm${statsOn ? ' btn--primary' : ''}`} aria-pressed={statsOn} onClick={toggleStats}>성능 표시</button>
          <div className="spacer" />
          <span className="muted threed-test2__status">
            {phase === 'ready' && (selected ? `선택: 부재 #${selected}` : '같은 모델을 새 엔진(WebGPU)으로 — 돌리기·이동·확대·클릭 선택')}
            {phase === 'loading' && '시험 데이터를 여는 중…'}
            {phase === 'starting' && 'WebGPU 확인 중…'}
            {built && phase === 'ready' && ` · 데이터 ${new Date(built).toLocaleDateString('ko-KR')}`}
          </span>
        </div>
        <div className="threed-test__viewport">
          <canvas ref={canvasRef} className="threed-test__canvas" />
          {(phase === 'nogpu' || phase === 'error') && (
            <div className="threed-test__empty lab-model__empty">
              <strong>{phase === 'nogpu' ? '이 PC·브라우저에서는 WebGPU 를 쓸 수 없습니다' : '시험 화면을 열지 못했습니다'}</strong>
              <p>{message}</p>
              {phase === 'nogpu' && <p className="muted">크롬·엣지 최신 버전, 설정의 「하드웨어 가속」 켬을 확인하세요. 주소창에 chrome://gpu 를 열면 WebGPU 줄에서 상태를 볼 수 있습니다. 기존 「통합모델 (3D)」은 그대로 쓸 수 있습니다.</p>}
            </div>
          )}
          {warning && phase === 'ready' && <div className="lab-model__warning" role="status">{warning}</div>}
          {statsOn && s && (
            <div className="threed-test2__stats" aria-live="off">
              {s.fps} fps · 한 그림 {s.frameMs} ms · 삼각형 {(s.triangles / 1e6).toFixed(2)}M(+지형 {(s.terrainTriangles / 1e6).toFixed(2)}M) · 덩어리 {s.clusters.toLocaleString()}
              <br />
              페이지 {s.resident.toLocaleString()} · 받은 {s.loadedMB} MB · GPU 풀 {s.poolPct}% · 받는 중 {s.requests} · 첫 그림 {s.firstMs ?? '-'} ms · 안정 {s.settledMs ?? '-'} ms
              {s.moveFrames > 0 && <> · 움직일 때 {s.moveFps} fps</>}
              <br />
              {s.drawW}×{s.drawH} · 기준 {s.tau}px · {s.gpu || 'GPU'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
