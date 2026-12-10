import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ModelTreePanel } from '../components/model/ModelTreePanel';
import { PropertyPanel } from '../components/model/PropertyPanel';
import { LabEngine, type LabStats } from '../lab/LabEngine';
import type { LabIndex } from '../lab/format';
import { reportNoWebgpu, trackLabPerf } from '../lab/labPerf';
import { errMessage } from '../lib/errors';
import { supabase } from '../lib/supabase';
import { useModelIndex, type MetaInfo } from '../viewer/useModelIndex';

/**
 * 3D 시험(신엔진) — 결정 D41. 통합모델(3D)과 같은 모델(가벼운 타일의 원본 단계 + 같은 지형)을 새 그리기 엔진
 * (WebGPU · 덩어리 단계 · 화면 크기 기준 1px)으로 띄워 내장 그래픽 PC 에서 나란히 비교한다.
 * 기존 통합모델(3D)과 엔진·상태·화면 데이터가 따로다(src/lab/*, /api/lab-model, R2 <model>/lab-clusters/). 모델 트리·속성은 같은 모델의
 * 같은 색인을 읽고(부재 번호가 그대로라), 그 창(ModelTreePanel·PropertyPanel)을 같이 쓴다 — 상태는 이 화면 안에만.
 */
type Phase = 'starting' | 'loading' | 'ready' | 'nogpu' | 'error';

const LAB_STATS_KEY = 'mir.lab.stats';
const LAB_TAU_KEY = 'mir.lab.tau';
/** 단계 기준(허용 화면 오차 px): 작을수록 곱게. 1 = 기본(가장 고움). */
const TAUS = [1, 2, 3] as const;
/** 되돌리기 단계 수(기존 화면과 같게). */
const UNDO_STEPS = 30;
type Visibility = { hidden: ReadonlySet<number>; past: ReadonlySet<number>[] };
const NO_HIDDEN: Visibility = { hidden: new Set(), past: [] };

function choose(prev: readonly number[], id: number | null, additive: boolean): readonly number[] {
  if (!additive) return id ? [id] : [];
  if (!id) return prev;
  return prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
}

export function LabModel() {
  const { projectId = '' } = useParams();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<LabEngine | null>(null);
  const [phase, setPhase] = useState<Phase>('starting');
  const [message, setMessage] = useState('');
  const [warning, setWarning] = useState('');
  const [stats, setStats] = useState<LabStats | null>(null);
  const [terrainOn, setTerrainOn] = useState(true);
  const [statsOn, setStatsOn] = useState(() => { try { return localStorage.getItem(LAB_STATS_KEY) !== '0'; } catch { return true; } });
  const [built, setBuilt] = useState<string | null>(null);
  const [tau, setTau] = useState<number>(() => { try { const v = Number(localStorage.getItem(LAB_TAU_KEY)); return (TAUS as readonly number[]).includes(v) ? v : 1; } catch { return 1; } });
  const tauRef = useRef(tau);
  // 모델 트리·속성(기존 화면과 같은 색인·같은 창)
  const index = useModelIndex();
  const tree = index.tree;
  const [treeOpen, setTreeOpen] = useState(false);
  const [propsOpen, setPropsOpen] = useState(false);
  const [selection, setSelection] = useState<readonly number[]>([]);
  const [visibility, setVisibility] = useState<Visibility>(NO_HIDDEN);
  const [highlightIds, setHighlightIds] = useState<number[] | null>(null);
  const [revealDb, setRevealDb] = useState<number | null>(null);
  const [status, setStatus] = useState('');
  const boxesUrl = useRef<string | null>(null);
  const boxesRef = useRef<Promise<Float32Array> | null>(null);
  const hiddenNodes = visibility.hidden;
  const primary = selection.length ? selection[selection.length - 1] : null;
  const chosen = useMemo(() => new Set(selection), [selection]);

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
        const body = (await res.json().catch(() => ({}))) as {
          error?: string; urls?: Record<string, string>; run?: string; builtAt?: string | null; hash?: Record<string, string | null> | null;
          urn?: string; meta?: MetaInfo | null; objects?: string | null;
        };
        if (!res.ok || !body.urls) throw new Error(body.error ?? `시험 데이터를 열지 못했습니다(HTTP ${res.status}).`);
        const urls = body.urls;
        const labIndex = (await (await fetch(urls['index.json'])).json()) as LabIndex;
        if (!alive) return;
        setBuilt(body.builtAt ?? null);
        boxesUrl.current = body.objects ?? null;
        // 모델 트리·속성 색인(같은 모델의 것)
        if (body.urn) void index.open(body.urn, body.meta ?? undefined);
        // 3) 열기
        await engine.open(labIndex, {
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
  }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  // 속성 조각은 화면이 안정된 뒤 미리 받아 둔다(클릭이 기다리지 않게 — 기존 화면과 같게).
  const prefetched = useRef(false);
  useEffect(() => {
    if (prefetched.current || !tree || !stats || stats.settledMs === null || stats.requests > 0) return;
    prefetched.current = true;
    void index.prefetch();
  }, [tree, stats, index]);

  // 트리 노드 → 형상 부재(dbId)
  const expand = useCallback((ids: Iterable<number>) => {
    const out: number[] = [];
    for (const id of ids) { if (tree) for (const d of tree.subtree(id)) out.push(d); else out.push(id); }
    return out;
  }, [tree]);
  const selectedIds = useMemo(() => expand(selection), [selection, expand]);
  const highlighted = useMemo(() => expand(highlightIds ?? []), [highlightIds, expand]);
  const hidden = useMemo(() => {
    const out = expand(hiddenNodes);
    if (tree) for (const id of tree.excludedIds()) out.push(id);
    return out;
  }, [hiddenNodes, expand, tree]);
  useEffect(() => { engineRef.current?.setStates(selectedIds, highlighted, hidden); }, [selectedIds, highlighted, hidden, phase]);

  const loadBoxes = useCallback((): Promise<Float32Array> | null => {
    const url = boxesUrl.current;
    if (!url) return null;
    boxesRef.current ??= fetch(url).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); }).then((b) => new Float32Array(b));
    return boxesRef.current;
  }, []);
  const zoomTo = useCallback(async (ids: number[], animate = true) => {
    const loading = loadBoxes();
    if (!loading || !ids.length) return;
    try {
      const boxes = await loading;
      const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (const id of expand(ids)) {
        if (id * 6 + 5 >= boxes.length || Number.isNaN(boxes[id * 6])) continue;
        for (let a = 0; a < 3; a++) { box[a] = Math.min(box[a], boxes[id * 6 + a]); box[a + 3] = Math.max(box[a + 3], boxes[id * 6 + 3 + a]); }
      }
      if (box.every(Number.isFinite)) engineRef.current?.frameBox(box, animate);
      else setStatus('선택한 객체의 위치 정보가 없습니다.');
    } catch (e) { boxesRef.current = null; setStatus(`위치 정보를 불러오지 못했습니다: ${errMessage(e)}`); }
  }, [expand, loadBoxes]);

  // 보이기·숨기기(되돌리기 기록 포함 — 기존 화면과 같은 규칙)
  const changeHidden = useCallback((next: (prev: ReadonlySet<number>) => ReadonlySet<number>) => setVisibility((v) => {
    const h = next(v.hidden);
    return h === v.hidden ? v : { hidden: h, past: [...v.past.slice(-(UNDO_STEPS - 1)), v.hidden] };
  }), []);
  const toggleNode = useCallback((id: number, visible: boolean) => changeHidden((prev) => {
    const next = new Set(prev);
    if (visible) { next.delete(id); if (tree) for (const d of tree.subtree(id)) next.delete(d); } else next.add(id);
    return next;
  }), [tree, changeHidden]);
  const hideSelection = useCallback(() => {
    if (!selection.length) return;
    changeHidden((prev) => new Set([...prev, ...selection]));
    setSelection([]);
  }, [selection, changeHidden]);
  const isolateSelection = useCallback(() => {
    if (tree && selection.length) changeHidden(() => new Set(tree.hideAllBut(selection)));
  }, [tree, selection, changeHidden]);
  const showAll = useCallback(() => changeHidden((prev) => (prev.size ? new Set() : prev)), [changeHidden]);
  const undoVisibility = useCallback(() => setVisibility((v) => (v.past.length ? { hidden: v.past[v.past.length - 1], past: v.past.slice(0, -1) } : v)), []);
  const selectNode = useCallback((id: number, zoom: boolean, additive = false) => {
    setSelection((prev) => choose(prev, id, additive));
    if (zoom) void zoomTo([id]);
  }, [zoomTo]);
  const selectMany = useCallback((ids: number[], additive: boolean) => {
    setSelection((prev) => (additive ? [...new Set([...prev, ...ids])] : ids));
  }, []);

  // 클릭(끌지 않은 클릭)으로 부재 선택(Ctrl·Shift 는 더하기) · 빈 곳 클릭은 해제 · 누른 곳을 회전 중심으로
  const treeRef = useRef(tree);
  treeRef.current = tree;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      down = { x: e.clientX, y: e.clientY };
      engineRef.current?.orbitAt(e.clientX, e.clientY);
    };
    const onUp = (e: PointerEvent) => {
      const d = down; down = null;
      const engine = engineRef.current;
      if (!d || !engine || e.button !== 0 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return;
      const additive = e.ctrlKey || e.metaKey || e.shiftKey;
      void engine.pick(e.clientX, e.clientY).then((id) => {
        // 가장자리 화소는 이웃 번호가 섞일 수 있어 모델에 있는 번호만(없으면 빈 곳).
        const t = treeRef.current;
        const ok = id > 0 && (!t || id < t.n);
        setRevealDb(ok ? id : null);
        setSelection((prev) => choose(prev, ok ? id : null, additive));
      });
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerup', onUp);
    return () => { canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointerup', onUp); };
  }, []);

  // 단축키(기존 화면과 같게): H 숨기기 · I 선택만 보기 · Shift+H 모두 보이기 · Esc 선택 해제 · Ctrl+Z 되돌리기
  const keys = useRef({ hideSelection, isolateSelection, showAll, undoVisibility });
  keys.current = { hideSelection, isolateSelection, showAll, undoVisibility };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      const k = keys.current;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); k.undoVisibility(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') setSelection([]);
      else if (e.key.toLowerCase() === 'h' && e.shiftKey) k.showAll();
      else if (e.key.toLowerCase() === 'h') k.hideSelection();
      else if (e.key.toLowerCase() === 'i') k.isolateSelection();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const pickTau = (v: number) => {
    tauRef.current = v;
    setTau(v);
    engineRef.current?.setTau(v);
    try { localStorage.setItem(LAB_TAU_KEY, String(v)); } catch { /* storage off */ }
  };
  const toggleStats = () => setStatsOn((v) => { try { localStorage.setItem(LAB_STATS_KEY, v ? '0' : '1'); } catch { /* storage off */ } return !v; });
  const s = stats;
  const hiddenCount = hidden.length - (tree ? tree.excludedIds().length : 0);

  return (
    <div className="threed-test threed-test--v2 threed-test--project lab-model">
      <div className="threed-test__viewer">
        <div className="viewer-bar threed-test__bar">
          <strong className="lab-model__title">3D 시험 (신엔진)</strong>
          <button className="btn btn--sm" disabled={phase !== 'ready'} onClick={() => engineRef.current?.frameAll()}>전체 보기</button>
          <button className={`btn btn--sm${treeOpen ? ' btn--primary' : ''}`} disabled={!tree} onClick={() => setTreeOpen((o) => !o)}>모델 트리</button>
          <button className={`btn btn--sm${propsOpen ? ' btn--primary' : ''}`} disabled={!tree} onClick={() => setPropsOpen((o) => !o)}>속성</button>
          <button className={`btn btn--sm${terrainOn ? ' btn--primary' : ''}`} aria-pressed={terrainOn} disabled={phase !== 'ready'}
            onClick={() => { const on = !terrainOn; setTerrainOn(on); engineRef.current?.setTerrainShown(on); }}>지형</button>
          <label className="threed-test2__tier" title="허용 화면 오차: 작을수록 멀리 있는 부분도 곱게 그립니다(1px 가 가장 고움)">
            단계 기준
            <select value={tau} onChange={(e) => pickTau(Number(e.target.value))}>
              {TAUS.map((v) => <option key={v} value={v}>{v}px{v === 1 ? ' (가장 고움)' : ''}</option>)}
            </select>
          </label>
          <button className={`btn btn--sm${statsOn ? ' btn--primary' : ''}`} aria-pressed={statsOn} onClick={toggleStats}>성능 표시</button>
          {index.note && <span className="muted threed-test__model">{index.note}</span>}
          <div className="spacer" />
          <span className="muted threed-test2__status">
            {status || (phase === 'ready' && '같은 모델을 새 엔진(WebGPU)으로')}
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
          {tree && treeOpen && (
            <aside className="threed-test__panel threed-test__panel--left" aria-label="모델 트리">
              <div className="threed-test__panel-h">
                <strong>모델 트리</strong>
                <span className="muted">{(tree.n - 1).toLocaleString()}개 객체</span>
                <div className="spacer" />
                {hiddenNodes.size > 0 && (
                  <button type="button" className="btn btn--sm" onClick={showAll} title="숨긴 객체를 모두 다시 보이기 (Shift+H)">모두 보이기</button>
                )}
                <button type="button" className="ic-only" onClick={() => setTreeOpen(false)} aria-label="모델 트리 닫기">✕</button>
              </div>
              <ModelTreePanel tree={tree} hiddenNodes={hiddenNodes} selected={primary} selection={chosen} reveal={revealDb}
                onToggle={toggleNode} onSelect={(id, additive) => { setRevealDb(null); selectNode(id, false, additive); }} />
            </aside>
          )}
          {tree && propsOpen && (
            <aside className="threed-test__panel threed-test__panel--right" aria-label="속성">
              <div className="threed-test__panel-h">
                <strong>속성</strong>
                <div className="spacer" />
                <button type="button" className="ic-only" onClick={() => setPropsOpen(false)} aria-label="속성 닫기">✕</button>
              </div>
              <PropertyPanel tree={tree} selected={selection.length === 1 ? selection[0] : null} selection={selection}
                loadProps={index.loadProps} searchValues={index.searchValues}
                onSelect={(id, zoom, additive) => { setRevealDb(id); selectNode(id, zoom, !!additive); }} onSelectMany={selectMany}
                onZoom={(ids) => void zoomTo(ids)} onHighlight={setHighlightIds} />
            </aside>
          )}
          {tree && (selection.length > 0 || hiddenNodes.size > 0) && (
            <div className="threed-test2__selbar" role="toolbar" aria-label="선택과 보이기">
              {selection.length > 0 && (
                <>
                  <strong>선택 {selection.length.toLocaleString()}개</strong>
                  <button type="button" className="btn btn--sm" onClick={() => void zoomTo([...selection])} title="선택한 객체로 확대">확대</button>
                  <button type="button" className="btn btn--sm" onClick={hideSelection} title="선택한 객체 숨기기 (H)">숨기기</button>
                  <button type="button" className="btn btn--sm" onClick={isolateSelection} title="선택한 객체만 보기 — 나머지는 숨김 (I)">선택만 보기</button>
                  <button type="button" className="btn btn--sm" onClick={() => setSelection([])} title="선택 해제 (Esc)">해제</button>
                  {!propsOpen && <button type="button" className="btn btn--sm" onClick={() => setPropsOpen(true)} title="선택한 객체의 속성 보기">속성</button>}
                </>
              )}
              {hiddenNodes.size > 0 && (
                <>
                  <span className="muted">숨김 {hiddenCount.toLocaleString()}개</span>
                  <button type="button" className="btn btn--sm" onClick={showAll} title="숨긴 객체를 모두 다시 보이기 (Shift+H)">모두 보이기</button>
                </>
              )}
              {visibility.past.length > 0 && hiddenNodes.size > 0 && (
                <button type="button" className="btn btn--sm" onClick={undoVisibility} title="숨기기·보이기를 한 단계 되돌리기 (Ctrl+Z)">↶ 되돌리기</button>
              )}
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
