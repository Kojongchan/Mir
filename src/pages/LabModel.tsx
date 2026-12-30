import { Box3, Vector3 } from 'three';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { useProjectRole } from '../auth/useProjectRole';
import { MirIssueForm, MirIssuePins, MirIssuePopup, type MirViewState } from '../components/model/MirIssueLayer';
import { ModelTreePanel } from '../components/model/ModelTreePanel';
import { ViewBench, type BenchFacts } from '../components/model/ViewBench';
import { PropertyPanel } from '../components/model/PropertyPanel';
import {
  MirLevelPanel, MirMarkupEditor, MirMeasureLayer, MirMinimap, MirViewpointPanel, loadHomeView,
  type Measure, type MeasureAxis, type MeasureKind,
} from '../components/model/MirViewTools';
import { LabEngine, type LabStats } from '../lab/LabEngine';
import type { LabIndex } from '../lab/format';
import { reportNoWebgpu, trackLabPerf } from '../lab/labPerf';
import { LabOverlay } from '../lab/overlay';
import { dropOld } from '../lab/pageCache';
import { LabSection, type GizmoMode } from '../lab/section';
import { LabViewHost, modelOf, sceneOf } from '../lab/viewHost';
import { LabWalk, type LabWalkInfo } from '../lab/walk';
import { errMessage } from '../lib/errors';
import { listIssueCategories, type IssueCategory } from '../lib/issueCategories';
import { addIssueViewpoint } from '../lib/issueViewpoints';
import { createIssue, listIssues, logIssueEvent, type Issue } from '../lib/issues';
import { dialogOpen } from '../lib/useEscapeKey';
import { supabase } from '../lib/supabase';
import { COLOR_MODES, paintFor, type ColorMode } from '../viewer2/colorModes';
import { useModelIndex, type MetaInfo } from '../viewer/useModelIndex';

/**
 * 3D 시험(신엔진) — 결정 D41. 통합모델(3D)과 같은 모델(가벼운 타일의 원본 단계 + 같은 지형)을 새 그리기 엔진
 * (WebGPU · 덩어리 단계 · 화면 크기 기준 1px)으로 띄워 내장 그래픽 PC 에서 나란히 비교한다.
 * 기존 통합모델(3D)과 엔진·상태·화면 데이터가 따로다(src/lab/*, /api/lab-model, R2 <model>/lab-clusters/). 메뉴(모델 트리·속성·시점·
 * 측정·단면·마크업·영역 줌·분해·층 필터·미니맵·색 구분·이슈 핀)는 기존 화면의 창을 그대로 쓰고, 상태는 이 화면 안에만 둔다. 관측점은 같은 모델이라
 * 통합모델(3D)과 같은 목록을 쓴다(같은 시점을 두 메뉴에서 열어 비교) — 홈뷰(통합모델이 처음 여는 시점)는 여기서 바꾸지 않는다.
 */
type Phase = 'starting' | 'loading' | 'ready' | 'nogpu' | 'error';
type SnapKind = 'vertex' | 'edge' | 'face';
type MeasurePt = { p: [number, number, number]; z: number; id: number };
type Section = { mode: 'plane' | 'box'; axis: 0 | 1 | 2; gizmo: GizmoMode | null };

const LAB_STATS_KEY = 'mir.lab.stats';
const LAB_TAU_KEY = 'mir.lab.tau';
const LAB_OUTLINE_KEY = 'mir.lab.outlines';
const LAB_COLOR_KEY = 'mir.lab.colorMode';
/** 단계 기준(허용 화면 오차 px): 작을수록 곱게. 1 = 기본(가장 고움). */
const TAUS = [1, 2, 3] as const;
/** 되돌리기 단계 수(기존 화면과 같게). */
const UNDO_STEPS = 30;
type Visibility = { hidden: ReadonlySet<number>; past: ReadonlySet<number>[] };
const NO_HIDDEN: Visibility = { hidden: new Set(), past: [] };

const stored = (key: string, fallback: string) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
const remember = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* storage off */ } };

function choose(prev: readonly number[], id: number | null, additive: boolean): readonly number[] {
  if (!additive) return id ? [id] : [];
  if (!id) return prev;
  return prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
}

export function LabModel() {
  const { projectId = '' } = useParams();
  const [params] = useSearchParams();
  // 협업·이슈 「위치 보기」 링크(?focusGlobalId=)도 기존 화면처럼
  const focusGlobalId = params.get('focusGlobalId') ?? '';
  const { canEdit } = useProjectRole(projectId);
  const { profile } = useAuth();
  const authorName = profile?.full_name ?? profile?.username ?? null;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<LabEngine | null>(null);
  const [host, setHost] = useState<LabViewHost | null>(null);
  const sectionToolRef = useRef<LabSection | null>(null);
  const walkToolRef = useRef<LabWalk | null>(null);
  // 보행(기존 화면과 같은 조작): 켜져 있으면 그 상태, `placing` = 시작할 곳 클릭을 기다리는 중.
  const [walk, setWalk] = useState<LabWalkInfo | null>(null);
  const [placing, setPlacing] = useState(false);
  const placingRef = useRef(false);
  useEffect(() => { placingRef.current = placing; }, [placing]);
  const [heightDraft, setHeightDraft] = useState<string | null>(null);
  const heightCancelled = useRef(false), heightBefore = useRef(0);
  const [phase, setPhase] = useState<Phase>('starting');
  const [message, setMessage] = useState('');
  const [warning, setWarning] = useState('');
  const [benchOpen, setBenchOpen] = useState(false);
  const [stats, setStats] = useState<LabStats | null>(null);
  const [terrainOn, setTerrainOn] = useState(true);
  const [statsOn, setStatsOn] = useState(() => stored(LAB_STATS_KEY, '1') !== '0');
  const [outlines, setOutlines] = useState(() => stored(LAB_OUTLINE_KEY, '1') !== '0');
  const [colorMode, setColorMode] = useState<ColorMode>(() => { const m = stored(LAB_COLOR_KEY, 'model'); return m in COLOR_MODES ? (m as ColorMode) : 'model'; });
  const [built, setBuilt] = useState<string | null>(null);
  const [tau, setTau] = useState<number>(() => { const v = Number(stored(LAB_TAU_KEY, '1')); return (TAUS as readonly number[]).includes(v) ? v : 1; });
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
  // 시점·측정·단면·마크업·영역 줌·층 필터·미니맵(기존 화면과 같은 창)
  const [vpOpen, setVpOpen] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const measuringRef = useRef(false);
  useEffect(() => { measuringRef.current = measuring; }, [measuring]);
  const [measures, setMeasures] = useState<Measure[]>([]);
  const [measureKind, setMeasureKind] = useState<MeasureKind>('distance');
  const measureKindRef = useRef<MeasureKind>('distance');
  useEffect(() => { measureKindRef.current = measureKind; }, [measureKind]);
  const [measurePts, setMeasurePts] = useState<MeasurePt[]>([]);
  const measurePtsRef = useRef<MeasurePt[]>([]);
  useEffect(() => { measurePtsRef.current = measurePts; }, [measurePts]);
  const [snapOn, setSnapOn] = useState(true);
  const snapRef = useRef(true);
  useEffect(() => { snapRef.current = snapOn; }, [snapOn]);
  const [measureAxis, setMeasureAxis] = useState<MeasureAxis>('free');
  const axisRef = useRef<MeasureAxis>('free');
  useEffect(() => { axisRef.current = measureAxis; }, [measureAxis]);
  const [measureHover, setMeasureHover] = useState<{ p: [number, number, number]; kind: SnapKind } | null>(null);
  const [section, setSection] = useState<Section | null>(null);
  const [markupImage, setMarkupImage] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [zoomBox, setZoomBox] = useState(false);
  const [zoomRect, setZoomRect] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [levelsOpen, setLevelsOpen] = useState(false);
  const [minimap, setMinimap] = useState<{ boxes: Float32Array } | null>(null);
  const [explode, setExplode] = useState<number | null>(null);
  const explodeCentre = useRef<[number, number, number] | null>(null);
  const settingsRef = useRef<HTMLDetailsElement>(null);
  const toolsRef = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    let alive = true;
    let stopPerf: (() => void) | null = null;
    let overlayTool: LabOverlay | null = null;
    const canvas = canvasRef.current, overlay = overlayRef.current;
    if (!canvas || !overlay || !projectId) return;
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
      engine.setOutlines(stored(LAB_OUTLINE_KEY, '1') !== '0');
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
        const home = loadHomeView(projectId, 'model').catch(() => null);
        // 3) 열기
        const nameOf = (f: string) => (body.hash?.[f] ? `lab/h/${body.hash[f]}` : `lab/${body.run ?? 'run'}/${f}`);
        void dropOld(projectId, Object.keys(urls).map(nameOf));
        await engine.open(labIndex, {
          urlOf: (f) => urls[f] ?? '',
          key: `lab/${body.run ?? 'run'}`,
          cacheKeyOf: nameOf,
          onStats: (s) => { if (alive) setStats(s); },
          onError: (m) => { if (alive) setWarning(m); },
        });
        if (!alive) return;
        const viewHost = new LabViewHost(engine);
        // 겹친 그림(단면 손잡이·보행 캐릭터)은 한 캔버스에
        overlayTool = new LabOverlay(engine, overlay);
        sectionToolRef.current = new LabSection(engine, overlayTool);
        const walkTool = new LabWalk(engine, overlayTool);
        walkTool.onChange = (info) => { if (!alive) return; setWalk(info.on ? info : null); if (info.on) setPlacing(false); };
        walkToolRef.current = walkTool;
        setHost(viewHost);
        // 통합모델(3D)과 같은 시작 시점(현장 홈뷰)
        const start = await home;
        if (alive && start) viewHost.setView(start, false);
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
      walkToolRef.current?.dispose();
      walkToolRef.current = null;
      sectionToolRef.current?.dispose();
      sectionToolRef.current = null;
      overlayTool?.dispose();
      setWalk(null);
      setPlacing(false);
      engineRef.current?.dispose();
      engineRef.current = null;
      setHost(null);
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
  // 성능 재기: 재는 동안의 그림마다 GPU 시간(지원하는 기기만)
  const gpuTimes = useRef<number[]>([]);
  useEffect(() => {
    if (!benchOpen) return;
    return engineRef.current?.onGpuTime((g) => { gpuTimes.current.push(g.total); });
  }, [benchOpen]);
  const benchReady = useCallback(() => { const e = engineRef.current; return !!e && e.wholeReady && e.crisp; }, []);
  const benchFacts = useCallback((): BenchFacts => {
    const s = engineRef.current!.stats(), sorted = [...gpuTimes.current].sort((a, b) => a - b), at = (p: number) => sorted[Math.floor(sorted.length * p)];
    return { gpu: s.gpu, tier: 'lab', drawW: s.drawW, drawH: s.drawH, triangles: s.triangles + s.terrainTriangles,
      extra: { tau: s.tau, wholeError: s.wholeError, wholeMs: s.wholeMs, poolMB: s.poolMB, loadedMB: s.loadedMB, frameMs: s.frameMs, ...(sorted.length ? { gpuMs: at(0.5), gpuMs95: at(0.95), gpuSteps: s.gpuMs } : {}) } };
  }, []);
  // 숨긴 부재는 걸어서 통과(보이는 것에만 막힘) — 숨김·단면이 바뀌면 보행 충돌 색인을 다시.
  useEffect(() => { walkToolRef.current?.invalidate(); }, [hidden, section]);
  // 색 구분(파일별·분류별) — 상태 아래에 깔린다(기존 화면과 같은 색표).
  const painted = useMemo(() => (tree ? paintFor(tree, colorMode) : null), [tree, colorMode]);
  useEffect(() => { engineRef.current?.setPaint(painted?.paint ?? null); }, [painted, phase]);

  const loadBoxes = useCallback((): Promise<Float32Array> | null => {
    const url = boxesUrl.current;
    if (!url) return null;
    boxesRef.current ??= fetch(url).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); }).then((b) => new Float32Array(b));
    return boxesRef.current;
  }, []);
  /** 선택(트리 노드)의 상자(타일셋 좌표), 위치 정보가 없으면 null. */
  const boxOf = useCallback(async (ids: Iterable<number>): Promise<number[] | null> => {
    const loading = loadBoxes();
    if (!loading) return null;
    const boxes = await loading;
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const id of expand(ids)) {
      if (id * 6 + 5 >= boxes.length || Number.isNaN(boxes[id * 6])) continue;
      for (let a = 0; a < 3; a++) { box[a] = Math.min(box[a], boxes[id * 6 + a]); box[a + 3] = Math.max(box[a + 3], boxes[id * 6 + 3 + a]); }
    }
    return box.every(Number.isFinite) ? box : null;
  }, [expand, loadBoxes]);
  const zoomTo = useCallback(async (ids: number[], animate = true) => {
    if (!ids.length) return;
    try {
      const box = await boxOf(ids);
      if (box) engineRef.current?.frameBox(box, animate);
      else setStatus('선택한 객체의 위치 정보가 없습니다.');
    } catch (e) { boxesRef.current = null; setStatus(`위치 정보를 불러오지 못했습니다: ${errMessage(e)}`); }
  }, [boxOf]);

  // 고른 부재(이슈 창을 열었으면 그 이슈의 부재)는 가까이서 볼 모양을 미리 받아 둔다 — 「확대」·「위치 보기」를 누르면 바로 곱게.
  const soonIds = useRef<readonly number[]>([]);
  const prepareFor = useCallback((ids: readonly number[]) => {
    soonIds.current = ids;
    if (!ids.length) { engineRef.current?.prepare([]); return; }
    void boxOf(ids).then((b) => { if (soonIds.current === ids) engineRef.current?.prepare(b ? [b] : []); }).catch(() => {});
  }, [boxOf]);
  useEffect(() => { if (phase === 'ready') prepareFor(selection); }, [selection, phase, prepareFor]);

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
  /** 층 하나만 보이기(나머지 숨김 — 되돌리기·모두 보이기로 복원). */
  const isolateLevel = useCallback(async (value: string) => {
    const ids = await index.levelObjects(value);
    if (tree && ids.length) changeHidden(() => new Set(tree.hideAllBut(ids)));
  }, [index, tree, changeHidden]);

  // 분해: 켤 때의 회전 중심에서 부재를 상자 중심 방향으로 벌린다(0~100 → 0~2배, 기존 화면과 같게).
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (explode === null) { engine.setExplode(null, null, 0); explodeCentre.current = null; return; }
    const loading = loadBoxes();
    if (!loading) return;
    if (!explodeCentre.current) { const t = engine.viewFocus().point; explodeCentre.current = [t.x, t.y, t.z]; }
    const centre = explodeCentre.current;
    void loading.then((boxes) => engine.setExplode(boxes, centre, explode / 50)).catch(() => {});
  }, [explode, loadBoxes]);

  // ── 이슈(통합모델(3D)과 같은 이슈 데이터): 핀·선택 객체에 이슈 만들기·위치 보기·뷰포인트 ──
  const [issues, setIssues] = useState<Issue[]>([]);
  const [issueCats, setIssueCats] = useState<IssueCategory[]>([]);
  const [anchors, setAnchors] = useState<ReadonlyMap<string, number>>(new Map());
  const [pinBoxes, setPinBoxes] = useState<Float32Array | null>(null);
  const [pinsOn, setPinsOn] = useState(true);
  const [popIssue, setPopIssue] = useState<Issue | null>(null);
  const [issueFormOpen, setIssueFormOpen] = useState(false);
  const reloadIssues = useCallback(() => { listIssues(projectId).then(setIssues).catch(() => {}); }, [projectId]);
  useEffect(() => {
    if (!projectId) return;
    reloadIssues();
    listIssueCategories(projectId).then(setIssueCats).catch(() => setIssueCats([]));
  }, [projectId, reloadIssues]);
  const settled = !!stats && stats.settledMs !== null;
  const wantedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const it of issues) { if (it.global_id) ids.add(it.global_id); if (it.global_id_b) ids.add(it.global_id_b); }
    if (focusGlobalId) ids.add(focusGlobalId);
    return [...ids].sort();
  }, [issues, focusGlobalId]);
  const { findExternal } = index;
  useEffect(() => {
    if (!tree || !settled) return;
    const missing = wantedIds.filter((x) => !anchors.has(x));
    if (!missing.length) return;
    let cancelled = false;
    void findExternal(missing, (id) => !tree.isExcluded(id)).then((found) => {
      if (cancelled || !found.size) return;
      setAnchors((prev) => { const next = new Map(prev); for (const [x, id] of found) next.set(x, id); return next; });
    }).catch(() => {});
    void loadBoxes()?.then((b) => { if (!cancelled) setPinBoxes(b); }).catch(() => {});
    return () => { cancelled = true; };
    // anchors 는 여기서 늘기만 한다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree, settled, wantedIds, findExternal, loadBoxes]);
  useEffect(() => {
    if (!popIssue) return;
    const ids = [popIssue.global_id, popIssue.global_id_b].map((x) => (x ? anchors.get(x) : undefined)).filter((x): x is number => x !== undefined);
    if (ids.length) prepareFor(ids);
  }, [popIssue, anchors, prepareFor]);
  /** 위치 보기: 그 이슈의 객체(간섭 이슈면 둘)를 선택해 화면에. */
  const focusIssue = useCallback((issue: Issue) => {
    const ids = [issue.global_id, issue.global_id_b].map((x) => (x ? anchors.get(x) : undefined)).filter((x): x is number => x !== undefined);
    if (!ids.length) { setStatus('이 이슈의 객체를 지금 모델에서 찾지 못했습니다.'); return; }
    setSelection(ids); setRevealDb(ids[ids.length - 1]);
    void zoomTo(ids);
  }, [anchors, zoomTo]);
  const focusedLink = useRef('');
  useEffect(() => {
    if (!focusGlobalId || focusedLink.current === focusGlobalId) return;
    const id = anchors.get(focusGlobalId);
    if (id === undefined) return;
    focusedLink.current = focusGlobalId;
    setSelection([id]); setRevealDb(id);
    void zoomTo([id]);
  }, [focusGlobalId, anchors, zoomTo]);
  /** 지금 화면(카메라 + 그림)을 이슈 뷰포인트로 — 통합모델(3D)에서도 같은 자리로 열린다(장면 좌표). */
  const saveViewFor = useCallback(async (issueId: string, title: string | null): Promise<boolean> => {
    if (!host) return false;
    try {
      const blob = await host.snapshot(640);
      const snapshot = await new Promise<string | null>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
      const cameraState: MirViewState = { engine: 'mir', ...host.getView() };
      await addIssueViewpoint({ issueId, projectId, title, cameraState, snapshot, authorName });
      await logIssueEvent(issueId, projectId, 'viewpoint_add', title, authorName);
      return true;
    } catch { return false; }
  }, [host, projectId, authorName]);
  const submitIssue = useCallback(async (form: { title: string; category_id: string; type: Issue['type'] }) => {
    const dbId = selection.length === 1 ? selection[0] : null;
    if (dbId === null) return;
    try {
      const ext = await index.externalOf(dbId);
      if (!ext) { setStatus('이 객체의 고유 ID(GlobalId)를 찾지 못해 이슈를 묶을 수 없습니다.'); setIssueFormOpen(false); return; }
      const issueId = await createIssue(projectId, { title: form.title, type: form.type, category_id: form.category_id || null, priority: 'normal', global_id: ext }, authorName);
      setAnchors((prev) => new Map(prev).set(ext, dbId));
      void loadBoxes()?.then(setPinBoxes).catch(() => {});
      const saved = await saveViewFor(issueId, form.title);
      reloadIssues();
      setIssueFormOpen(false);
      setStatus(saved ? `이슈를 만들었습니다: ${form.title} (현재 뷰 저장)` : `이슈를 만들었습니다: ${form.title}`);
    } catch (e) { setStatus(`이슈 생성 실패: ${errMessage(e)}`); }
  }, [selection, index, projectId, authorName, loadBoxes, saveViewFor, reloadIssues]);

  /** 클릭으로 점을 찍는 도구(측정·영역 줌·보행 시작 위치)는 한 번에 하나. 단면은 상태라 어느 도구와도 함께 쓴다. */
  const takeClicks = (who: 'measure' | 'zoom' | 'walk') => {
    const off: string[] = [];
    if (who !== 'measure' && measuringRef.current) { setMeasuring(false); setMeasurePts([]); off.push('측정'); }
    if (who !== 'zoom' && zoomBox) { setZoomBox(false); setZoomRect(null); off.push('영역 줌'); }
    if (who !== 'walk' && placingRef.current) { setPlacing(false); off.push('보행 시작 위치 고르기'); }
    if (off.length) setStatus(`${off.join('·')}을(를) 끄고 ${who === 'measure' ? '측정' : who === 'zoom' ? '영역 줌' : '보행'}을 켰습니다.`);
  };

  /** 화면 점 → 측정 점(장면 좌표 — 기존 측정 창과 같게): 스냅, 그리고 거리 두 번째 점이면 방향 제한(수평·수직). */
  const measurePoint = useCallback(async (clientX: number, clientY: number): Promise<(MeasurePt & { kind: SnapKind; axis?: 'h' | 'v' }) | null> => {
    const engine = engineRef.current;
    if (!engine) return null;
    const on = snapRef.current, s = await engine.snapPick(clientX, clientY, { vertex: on, edge: on });
    if (!s) return null;
    const pts = measurePtsRef.current, axis = axisRef.current;
    const scene = (q: Vector3): [number, number, number] => { const v = sceneOf(q.x, q.y, q.z); return [v.x, v.y, v.z]; };
    if (measureKindRef.current === 'distance' && pts.length === 1 && axis !== 'free') {
      const p0 = new Vector3(...modelOf(...pts[0].p));
      // 타일셋은 z 가 위. 수직: 누른 점이 위면 위로, 아니면 아래로. 수평: 누른 쪽으로(높이는 첫 점 그대로).
      const dir = axis === 'v' ? new Vector3(0, 0, s.point.z >= p0.z ? 1 : -1) : new Vector3(s.point.x - p0.x, s.point.y - p0.y, 0);
      const fallback = axis === 'v' ? new Vector3(p0.x, p0.y, s.point.z) : new Vector3(s.point.x, s.point.y, p0.z);
      const hit = dir.lengthSq() > 1e-8 ? await engine.castRay(p0, dir, pts[0].id) : null;
      const q = hit ? hit.point : fallback;
      return { p: scene(q), z: q.z, id: hit?.id ?? s.id, kind: hit ? 'face' : s.kind, axis };
    }
    return { p: scene(s.point), z: s.point.z, id: s.id, kind: s.kind };
  }, []);
  /** 면적: 지금까지의 점으로 닫는다(3점 이상). */
  const closeArea = useCallback(() => {
    const pts = measurePtsRef.current;
    if (measureKindRef.current !== 'area' || pts.length < 3) return;
    setMeasures((m) => [...m, { kind: 'area', pts: pts.map((x) => x.p), zs: pts.map((x) => x.z) }]);
    setMeasurePts([]);
  }, []);

  // 클릭(끌지 않은 클릭): 측정 중이면 점, 아니면 부재 선택(Ctrl·Shift 는 더하기) · 빈 곳 클릭은 해제 · 누른 곳을 회전 중심으로 ·
  // 두 번 누르면 그곳으로 다가감 · 측정 중 마우스 아래 스냅 미리보기.
  const treeRef = useRef(tree);
  treeRef.current = tree;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let down: { x: number; y: number; t: number } | null = null;
    let hoverSeq = 0;
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || sectionToolRef.current?.gizmoHeld) return;
      down = { x: e.clientX, y: e.clientY, t: performance.now() };
      if (!walkToolRef.current?.walking) engineRef.current?.orbitAt(e.clientX, e.clientY); // 걷는 중: 끌기는 둘러보기
    };
    const onUp = (e: PointerEvent) => {
      const d = down; down = null;
      const engine = engineRef.current;
      if (sectionToolRef.current?.gizmoHeld) return; // 단면 손잡이를 끌었거나 눌렀다
      if (!d || !engine || e.button !== 0 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4 || performance.now() - d.t > 500) return;
      if (measuringRef.current) {
        hoverSeq++;
        void measurePoint(e.clientX, e.clientY).then((hit) => {
          if (!hit) { setStatus('측정: 모델 위를 클릭하세요.'); return; }
          const kind = measureKindRef.current, pts = measurePtsRef.current;
          // 면적: 첫 점 가까이(12px) 다시 누르면 닫는다.
          if (kind === 'area' && pts.length >= 3 && host) {
            const first = host.sceneToScreen(pts[0].p[0], pts[0].p[1], pts[0].p[2]), r = canvas.getBoundingClientRect();
            if (first && Math.hypot(first.x - (e.clientX - r.left), first.y - (e.clientY - r.top)) < 12) { closeArea(); return; }
          }
          const next = [...pts, { p: hit.p, z: hit.z, id: hit.id }];
          const need = kind === 'distance' ? 2 : kind === 'angle' ? 3 : Infinity;
          if (next.length >= need) { setMeasures((m) => [...m, { kind, pts: next.map((x) => x.p), zs: next.map((x) => x.z), axis: hit.axis }]); setMeasurePts([]); setMeasureHover(null); }
          else setMeasurePts(next);
        });
        return;
      }
      if (placingRef.current) {
        void walkToolRef.current?.startAt(e.clientX, e.clientY).then((ok) => { if (!ok) setStatus('그곳에는 설 곳이 없습니다 — 모델 위를 클릭하세요.'); });
        return;
      }
      const additive = e.ctrlKey || e.metaKey || e.shiftKey;
      void engine.pick(e.clientX, e.clientY).then((id) => {
        // 가장자리 화소는 이웃 번호가 섞일 수 있어 모델에 있는 번호만(없으면 빈 곳).
        const t = treeRef.current;
        const ok = id > 0 && (!t || id < t.n);
        setSelection((prev) => choose(prev, ok ? id : null, additive));
        if (ok || !additive) setRevealDb(ok ? id : null);
      });
    };
    const onDouble = (e: MouseEvent) => {
      const engine = engineRef.current;
      if (!engine || measuringRef.current || placingRef.current || walkToolRef.current?.walking) return; // 걷는 중: 사람은 그 자리에
      void engine.probePoint(e.clientX, e.clientY).then((p) => {
        if (!p) return;
        engine.lookAtV(engine.camera.position.clone().lerp(p, 0.6), p);
      });
    };
    let hoverAt = 0, hoverTimer = 0;
    const onMove = (e: PointerEvent) => {
      if (!measuringRef.current || e.buttons) return;
      const run = () => {
        hoverAt = performance.now();
        const seq = ++hoverSeq;
        void measurePoint(e.clientX, e.clientY).then((h) => { if (seq === hoverSeq && measuringRef.current) setMeasureHover(h ? { p: h.p, kind: h.kind } : null); });
      };
      window.clearTimeout(hoverTimer);
      const wait = 80 - (performance.now() - hoverAt);
      if (wait <= 0) run(); else hoverTimer = window.setTimeout(run, wait);
    };
    const onLeave = () => { window.clearTimeout(hoverTimer); hoverSeq++; setMeasureHover(null); };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('dblclick', onDouble);
    return () => {
      window.clearTimeout(hoverTimer);
      canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointerup', onUp); canvas.removeEventListener('dblclick', onDouble);
      canvas.removeEventListener('pointermove', onMove); canvas.removeEventListener('pointerleave', onLeave);
    };
  }, [measurePoint, closeArea, host]);

  // 단축키(기존 화면과 같게, 물리 키라 한글 자판에서도): Enter 면적 닫기 · Esc 측정 점 지우기 → 측정 끝 → 선택 해제 ·
  // H 숨기기 · Shift+H 모두 보이기 · I 선택만 보기 · Ctrl+Z 되돌리기
  const keys = useRef({ hideSelection, isolateSelection, showAll, undoVisibility, closeArea });
  keys.current = { hideSelection, isolateSelection, showAll, undoVisibility, closeArea };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented || e.repeat || dialogOpen()) return;
      const el = document.activeElement;
      const typing = el instanceof HTMLElement && (el.isContentEditable || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
        || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button'].includes(el.type)));
      if (typing) return;
      const k = keys.current, mod = e.ctrlKey || e.metaKey;
      if (e.key === 'Enter' && measuringRef.current) { k.closeArea(); return; }
      if (e.key === 'Escape') {
        if (placingRef.current) setPlacing(false);
        else if (measurePtsRef.current.length) setMeasurePts([]);
        else if (measuringRef.current) setMeasuring(false);
        else setSelection((prev) => (prev.length ? [] : prev));
      } else if (e.code === 'KeyZ' && mod && !e.shiftKey && !e.altKey) { e.preventDefault(); k.undoVisibility(); }
      else if (mod || e.altKey) return;
      else if (e.code === 'KeyH') { if (e.shiftKey) k.showAll(); else k.hideSelection(); }
      else if (e.code === 'KeyI' && !e.shiftKey) k.isolateSelection();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 단면 → 단면 도구(평면·상자와 손잡이)
  const sectionRef = useRef<Section | null>(null);
  const selectionNow = useRef<readonly number[]>([]);
  useEffect(() => { selectionNow.current = selection; }, [selection]);
  useEffect(() => {
    const tool = sectionToolRef.current, prev = sectionRef.current;
    sectionRef.current = section;
    if (!tool) return;
    if (!section) { tool.clear(); return; }
    if (section.mode === 'plane' && !prev) {
      // 처음 켤 때: 지금 보는 곳(보는 거리에 맞춘 크기) — 선택한 객체가 있으면 그 가운데·그 크기에 맞춰.
      const focus = engineRef.current?.viewFocus();
      if (focus) tool.plane(section.axis, focus.point, focus.reach * 1.5);
      if (selectionNow.current.length) {
        void boxOf(selectionNow.current).then((b) => {
          if (!b || sectionRef.current?.mode !== 'plane') return;
          const sel = new Box3(new Vector3(b[0], b[1], b[2]), new Vector3(b[3], b[4], b[5])), size = sel.getSize(new Vector3());
          tool.plane(sectionRef.current.axis, sel.getCenter(new Vector3()), Math.max(size.x, size.y, size.z) * 2 + 10);
        }).catch(() => {});
      }
    } else if (section.mode === 'plane' && (!prev || prev.mode !== 'plane' || prev.axis !== section.axis)) tool.plane(section.axis);
    tool.setGizmo(section.gizmo);
  }, [section, boxOf, host]);
  /** 단면 상자: 선택한 객체 둘레(1 m 여유), 선택이 없으면 지금 보는 곳 둘레(보는 거리에 맞춤). */
  const sectionBoxFit = useCallback(async () => {
    const tool = sectionToolRef.current;
    if (!tool) return;
    let fitted = false;
    if (selection.length) {
      const b = await boxOf(selection).catch(() => null);
      if (b) { tool.box(new Box3(new Vector3(b[0], b[1], b[2]), new Vector3(b[3], b[4], b[5])).expandByScalar(1)); fitted = true; }
    }
    if (!fitted) tool.box();
    setSection((v) => ({ mode: 'box', axis: v?.axis ?? 2, gizmo: v?.gizmo && v.gizmo !== 'rotate' ? v.gizmo : 'scale' }));
    setStatus(fitted ? '단면 상자: 선택한 객체 둘레(1 m 여유) — 손잡이로 크기·위치·방향 조절' : '단면 상자: 지금 보는 곳 둘레 — 손잡이로 크기·위치·방향 조절');
  }, [boxOf, selection]);

  /** 지금 화면(받는 중인 단계가 다 들어온 뒤)을 PNG 로 저장. */
  const capture = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine || capturing) return;
    setCapturing(true);
    setStatus('화면 저장: 세밀한 단계를 불러오는 중…');
    try {
      const blob = await engine.capture(8192, 'image/png', true, (p) => setStatus(`화면 저장: 세밀한 단계를 불러오는 중 ${p.seconds}초 · 받는 중 ${p.loading}개`));
      const d = new Date(), two = (n: number) => String(n).padStart(2, '0');
      const name = `3D시험_${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.png`;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url; link.download = name; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setStatus(`화면 저장: ${name}`);
    } catch (e) { setStatus(`화면 저장 실패: ${errMessage(e)}`); }
    finally { setCapturing(false); }
  }, [capturing]);
  const openMarkup = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine) return;
    const blob = await engine.capture(1920, 'image/png').catch(() => null);
    if (!blob) { setStatus('화면을 캡처하지 못했습니다.'); return; }
    const url = await new Promise<string | null>((resolve) => { const r = new FileReader(); r.onload = () => resolve(typeof r.result === 'string' ? r.result : null); r.onerror = () => resolve(null); r.readAsDataURL(blob); });
    if (url) setMarkupImage(url);
  }, []);
  const openMinimap = useCallback(async () => {
    const loading = loadBoxes();
    if (!loading) { setStatus('모델을 연 뒤 미니맵을 볼 수 있습니다.'); return; }
    try { setMinimap({ boxes: await loading }); } catch (e) { setStatus(`미니맵을 열지 못했습니다: ${errMessage(e)}`); }
  }, [loadBoxes]);

  const pickTau = (v: number) => {
    tauRef.current = v;
    setTau(v);
    engineRef.current?.setTau(v);
    remember(LAB_TAU_KEY, String(v));
  };
  const s = stats;
  const hiddenCount = hidden.length - (tree ? tree.excludedIds().length : 0);
  const ready = phase === 'ready';
  const closeTools = () => { if (toolsRef.current) toolsRef.current.open = false; };

  return (
    <div className="threed-test threed-test--v2 threed-test--project lab-model">
      <div className="threed-test__viewer">
        <div className="viewer-bar threed-test__bar">
          <div className="threed-test__tools">
            <strong className="lab-model__title">3D 시험 (신엔진)</strong>
            <button className="btn btn--sm" disabled={!ready} onClick={() => engineRef.current?.frameAll()}>전체 맞춤</button>
            <button className="btn btn--sm" onClick={() => selection.length && void zoomTo([...selection])} disabled={!selection.length}
              title="선택한 객체로 확대 (Ctrl+클릭으로 여러 개 선택 · 해제: 빈 곳 클릭 또는 Esc)">선택 확대</button>
            <button className={`btn btn--sm${terrainOn ? ' btn--primary' : ''}`} aria-pressed={terrainOn} disabled={!ready} title="지형(항공사진) 표시"
              onClick={() => { const on = !terrainOn; setTerrainOn(on); engineRef.current?.setTerrainShown(on); }}>지형</button>
            <button className="btn btn--sm" disabled={!ready || capturing} onClick={() => void capture()}
              title="지금 화면을 받는 중인 세밀한 단계까지 다 들어온 뒤 PNG 로 저장">{capturing ? '저장 중…' : '화면 저장'}</button>
            <details className="threed-test2__settings" ref={settingsRef}>
              <summary className="btn btn--sm" title="보기 설정: 단계 기준·외곽선·색 구분·성능 표시">보기 설정</summary>
              <div className="threed-test2__settings-pop">
                <label className="threed-test2__tier" title="허용 화면 오차: 작을수록 멀리 있는 부분도 곱게 그립니다(1px 가 가장 고움)">
                  단계 기준
                  <select value={tau} onChange={(e) => pickTau(Number(e.target.value))}>
                    {TAUS.map((v) => <option key={v} value={v}>{v}px{v === 1 ? ' (가장 고움)' : ''}</option>)}
                  </select>
                </label>
                <button className={`btn btn--sm${outlines ? ' btn--primary' : ''}`} aria-pressed={outlines}
                  title="객체 사이 경계선: 붙어 있거나 겹친 같은 색 구조물을 구분합니다"
                  onClick={() => { const next = !outlines; setOutlines(next); engineRef.current?.setOutlines(next); remember(LAB_OUTLINE_KEY, next ? '1' : '0'); }}>외곽선</button>
                <label className="threed-test2__tier" title="색 구분: 파일별 또는 분류(Revit 범주·도면층)별로 칠합니다">
                  색
                  <select value={colorMode} onChange={(e) => { const m = e.target.value as ColorMode; setColorMode(m); remember(LAB_COLOR_KEY, m); }}>
                    {(Object.keys(COLOR_MODES) as ColorMode[]).map((m) => <option key={m} value={m}>{COLOR_MODES[m]}</option>)}
                  </select>
                </label>
                <label className="threed-test2__tier" title="화면 오른쪽 아래에 그리기 속도·삼각형 수를 표시합니다">
                  <input type="checkbox" checked={statsOn} onChange={(e) => { setStatsOn(e.target.checked); remember(LAB_STATS_KEY, e.target.checked ? '1' : '0'); }} />
                  성능 표시
                </label>
                <button className="btn btn--sm" disabled={!ready} title="정해진 길을 20초 날아다니며 이 PC 가 1초에 몇 장을 그리는지 재고 기록합니다 — 통합모델(3D)에도 같은 단추가 있어 견줄 수 있습니다"
                  onClick={() => { setBenchOpen(true); if (settingsRef.current) settingsRef.current.open = false; }}>성능 재기</button>
              </div>
            </details>
            <button className={`btn btn--sm${treeOpen ? ' btn--primary' : ''}`} disabled={!tree} onClick={() => setTreeOpen((o) => !o)}>모델 트리</button>
            <button className={`btn btn--sm${propsOpen ? ' btn--primary' : ''}`} disabled={!tree} onClick={() => setPropsOpen((o) => !o)}>속성</button>
            <button className={`btn btn--sm${pinsOn ? ' btn--primary' : ''}`} aria-pressed={pinsOn} disabled={!tree} onClick={() => setPinsOn((v) => !v)}
              title="이슈 핀 표시/숨김 (객체에 묶인 이슈 — 빨강 미해결·초록 해결, 통합모델(3D)과 같은 이슈)">이슈 핀</button>
            {canEdit && (
              <button className="btn btn--sm" disabled={!tree || selection.length !== 1} onClick={() => setIssueFormOpen(true)}
                title={selection.length === 1 ? '선택한 객체 위치에 이슈 만들기 (지금 화면이 뷰포인트로 저장됨)' : '객체 하나를 선택하면 그 위치에 이슈를 만들 수 있습니다'}>＋ 이슈</button>
            )}
            <button className={`btn btn--sm${vpOpen ? ' btn--primary' : ''}`} aria-pressed={vpOpen} disabled={!host} onClick={() => setVpOpen((v) => !v)}
              title="관측점(이름 붙인 시점) 저장·이동 — 통합모델(3D)과 같은 목록">시점</button>
            <button className={`btn btn--sm${measuring ? ' btn--primary' : ''}`} aria-pressed={measuring} disabled={!ready}
              onClick={() => { if (!measuring) takeClicks('measure'); setMeasuring((v) => !v); setMeasurePts([]); setMeasureHover(null); }}
              title="측정: 거리(두 점)·각도(세 점)·면적(여러 점) — 모델 위를 클릭 (Esc 로 끝)">측정</button>
            <button className={`btn btn--sm${section ? ' btn--primary' : ''}`} aria-pressed={!!section} disabled={!ready}
              onClick={() => setSection((v) => (v ? null : { mode: 'plane', axis: 2, gizmo: 'translate' }))}
              title="단면: 평면이나 상자로 잘라 안쪽 보기 — 손잡이로 이동·회전·크기 조절">단면</button>
            <button className={`btn btn--sm${walk || placing ? ' btn--primary' : ''}`} aria-pressed={!!walk || placing} disabled={!ready}
              title="보행 모드: 시작할 곳을 클릭한 뒤 사람 눈높이로 걷기 — W·A·S·D(방향키) 이동, Shift 달리기, Space 점프, 드래그로 둘러보기, 휠로 속도. 중력·충돌(보이는 객체에 막힘, 숨긴 객체는 통과)"
              onClick={() => { if (walk) walkToolRef.current?.set(false); else { if (!placing) takeClicks('walk'); setPlacing((p) => !p); } }}>보행</button>
            <button className="btn btn--sm" disabled={!ready} onClick={() => void openMarkup()} title="마크업: 지금 화면에 화살표·글자를 그려 PNG 로 저장">마크업</button>
            <details className="threed-test2__settings" ref={toolsRef}>
              <summary className="btn btn--sm" title="영역 줌·분해·층 필터·미니맵">도구</summary>
              <div className="threed-test2__settings-pop">
                <button type="button" className={`btn btn--sm${zoomBox ? ' btn--primary' : ''}`} disabled={!ready}
                  onClick={() => { if (!zoomBox) takeClicks('zoom'); setZoomBox((v) => !v); closeTools(); }} title="끌어서 그린 사각형 부분으로 확대">영역 줌</button>
                <button type="button" className={`btn btn--sm${explode !== null ? ' btn--primary' : ''}`} disabled={!ready}
                  onClick={() => { setExplode((v) => (v === null ? 30 : null)); closeTools(); }} title="지금 회전 중심에서 객체를 벌려 보기">분해</button>
                <button type="button" className={`btn btn--sm${levelsOpen ? ' btn--primary' : ''}`} disabled={!tree}
                  onClick={() => { setLevelsOpen((v) => !v); closeTools(); }} title="층(레벨) 속성별로 그 층만 보기">층 필터</button>
                <button type="button" className={`btn btn--sm${minimap ? ' btn--primary' : ''}`} disabled={!ready}
                  onClick={() => { if (minimap) setMinimap(null); else void openMinimap(); closeTools(); }} title="평면 배치와 카메라 위치(누르면 그곳으로)">미니맵</button>
              </div>
            </details>
          </div>
          {index.note && <span className="muted threed-test__model">{index.note}</span>}
          <div className="spacer" />
          <span className="muted threed-test2__status">
            {status || (ready && '같은 모델을 새 엔진(WebGPU)으로')}
            {ready && s && s.wholeTotal > 0 && (s.wholeDone < s.wholeTotal ? ` · 모델 전체를 띄우는 중 ${Math.floor((s.wholeDone / s.wholeTotal) * 100)}%` : ' · 모델 전체를 띄움')}
            {phase === 'loading' && '시험 데이터를 여는 중…'}
            {phase === 'starting' && 'WebGPU 확인 중…'}
            {built && ready && ` · 데이터 ${new Date(built).toLocaleDateString('ko-KR')}`}
          </span>
        </div>
        <div className="threed-test__viewport">
          <canvas ref={canvasRef} className="threed-test__canvas" />
          <canvas ref={overlayRef} className="lab-model__overlay" aria-hidden="true" />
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
          {host && (measures.length > 0 || measurePts.length > 0 || (measuring && measureHover)) && (
            <MirMeasureLayer viewer={host} measures={measures} pending={measurePts.map((x) => x.p)} kind={measureKind} hover={measuring ? measureHover : null} />
          )}
          {(() => {
            const popup = popIssue && (
              <MirIssuePopup issue={popIssue} projectId={projectId} canEdit={canEdit} onClose={() => setPopIssue(null)} onFocus={focusIssue}
                onSaveView={(it) => void saveViewFor(it.id, it.title).then((ok) => setStatus(ok ? '현재 뷰를 이슈 뷰포인트로 저장했습니다.' : '뷰포인트를 저장하지 못했습니다.'))} />
            );
            // 핀이 보이면 요약 창은 그 핀 옆에, 아니면 아래쪽 가운데.
            if (pinsOn && pinBoxes && anchors.size > 0 && host) {
              return <MirIssuePins viewer={host} issues={issues} anchors={anchors} boxes={pinBoxes} onPinClick={setPopIssue}
                openId={popIssue?.id ?? null} popup={popup} />;
            }
            return popup;
          })()}
          {issueFormOpen && <MirIssueForm categories={issueCats} onSubmit={submitIssue} onClose={() => setIssueFormOpen(false)} />}
          {host && vpOpen && (
            <MirViewpointPanel viewer={host} projectId={projectId} scope="model" canEdit={canEdit} canSetHome={false} authorName={authorName}
              onClose={() => setVpOpen(false)} onStatus={setStatus} />
          )}
          {zoomBox && (
            <div className="mir-zoombox" aria-label="영역 줌: 확대할 부분을 끌어서 그리세요"
              onPointerDown={(e) => { const r = e.currentTarget.getBoundingClientRect(); e.currentTarget.setPointerCapture(e.pointerId); setZoomRect({ x0: e.clientX - r.left, y0: e.clientY - r.top, x1: e.clientX - r.left, y1: e.clientY - r.top }); }}
              onPointerMove={(e) => { if (!zoomRect) return; const r = e.currentTarget.getBoundingClientRect(); setZoomRect({ ...zoomRect, x1: e.clientX - r.left, y1: e.clientY - r.top }); }}
              onPointerUp={() => {
                const z = zoomRect; setZoomRect(null);
                if (z && Math.abs(z.x1 - z.x0) > 6 && Math.abs(z.y1 - z.y0) > 6) { void engineRef.current?.zoomToRect(z.x0, z.y0, z.x1, z.y1); setZoomBox(false); }
              }}>
              <span className="mir-zoombox__hint">확대할 부분을 끌어서 그리세요 · <button type="button" className="btn btn--sm" onPointerDown={(e) => e.stopPropagation()} onClick={() => setZoomBox(false)}>취소</button></span>
              {zoomRect && <div className="mir-zoombox__rect" style={{ left: Math.min(zoomRect.x0, zoomRect.x1), top: Math.min(zoomRect.y0, zoomRect.y1), width: Math.abs(zoomRect.x1 - zoomRect.x0), height: Math.abs(zoomRect.y1 - zoomRect.y0) }} />}
            </div>
          )}
          {minimap && host && <MirMinimap viewer={host} boxes={minimap.boxes} onClose={() => setMinimap(null)} />}
          {levelsOpen && tree && <MirLevelPanel load={index.levels} onPick={(v) => void isolateLevel(v)} onShowAll={showAll} onClose={() => setLevelsOpen(false)} />}
          {markupImage && <MirMarkupEditor image={markupImage} fileName="3D시험_마크업.png" onClose={() => setMarkupImage(null)} />}
          {/* 화면 위 가운데: 측정·단면 막대, 선택·보이기 막대, 색 구분 범례(기존 화면과 같은 자리) */}
          <div className="threed-test2__top">
            {benchOpen && host && (
              <ViewBench host={host} engine="lab" projectId={projectId} boxes={loadBoxes} ready={benchReady} facts={benchFacts}
                onRun={() => { gpuTimes.current = []; }} onClose={() => setBenchOpen(false)} />
            )}
            {measuring && (
              <div className="threed-test2__selbar" role="toolbar" aria-label="측정">
                <strong>측정</strong>
                <span className="mir-seg">
                  {(['distance', 'angle', 'area'] as const).map((k) => (
                    <button key={k} type="button" className={`btn btn--sm${measureKind === k ? ' btn--primary' : ''}`} aria-pressed={measureKind === k}
                      onClick={() => { setMeasureKind(k); setMeasurePts([]); }}>{k === 'distance' ? '거리' : k === 'angle' ? '각도' : '면적'}</button>
                  ))}
                </span>
                <button type="button" className={`btn btn--sm${snapOn ? ' btn--primary' : ''}`} onClick={() => setSnapOn((v) => !v)}
                  title="스냅: 가까운 꼭짓점(□)·모서리 선(◇)에 붙습니다(원본 형상). 끄면 누른 면 위의 점 그대로">스냅 {snapOn ? '켬' : '끔'}</button>
                {measureKind === 'distance' && <span className="mir-seg">{(['free', 'h', 'v'] as const).map((a) => (
                  <button key={a} type="button" className={`btn btn--sm${measureAxis === a ? ' btn--primary' : ''}`} onClick={() => { setMeasureAxis(a); setMeasurePts([]); }}
                    title={a === 'free' ? '두 점 사이 거리' : a === 'h' ? '수평 거리: 첫 점에서 누른 쪽으로 수평으로 나아가 처음 닿는 객체까지(닿지 않으면 누른 점까지의 수평 거리)' : '수직 거리: 첫 점에서 위(또는 아래)로 처음 닿는 객체까지(닿지 않으면 누른 점까지의 높이차)'}>
                    {a === 'free' ? '자유' : a === 'h' ? '수평' : '수직'}</button>
                ))}</span>}
                <span className="muted">{measureKind === 'distance' ? (measurePts.length ? '끝점을 클릭' : '시작점을 클릭')
                  : measureKind === 'angle' ? ['첫 점을 클릭', '꼭짓점을 클릭', '끝점을 클릭'][measurePts.length] ?? ''
                    : measurePts.length < 3 ? `점을 차례로 클릭 (${measurePts.length}점)` : '첫 점을 다시 누르거나 「닫기」'} · 측정 {measures.length}개</span>
                {measureKind === 'area' && measurePts.length >= 3 && <button type="button" className="btn btn--sm btn--primary" onClick={closeArea}>닫기</button>}
                {measures.length > 0 && <button type="button" className="btn btn--sm" onClick={() => setMeasures([])}>모두 지우기</button>}
                <button type="button" className="btn btn--sm" onClick={() => { setMeasuring(false); setMeasurePts([]); setMeasureHover(null); }}>끝내기</button>
              </div>
            )}
            {explode !== null && (
              <div className="threed-test2__selbar" role="toolbar" aria-label="분해">
                <strong>분해</strong>
                <input type="range" min={0} max={100} value={explode} aria-label="분해 정도" onChange={(e) => setExplode(Number(e.target.value))} />
                <span className="muted">{explode}%</span>
                <button type="button" className="btn btn--sm" onClick={() => setExplode(null)}>끄기</button>
              </div>
            )}
            {placing && !walk && (
              <div className="threed-test2__selbar" role="toolbar" aria-label="보행 시작 위치">
                <strong>보행</strong>
                <span className="muted">시작할 곳을 클릭하세요 (바닥·벽 앞·천장 아래) · 드래그·휠로 찾기 · Esc 취소</span>
                <button type="button" className="btn btn--sm" title="지금 카메라 아래 바닥에서 시작"
                  onClick={() => { setPlacing(false); walkToolRef.current?.set(true); }}>지금 위치에서</button>
                <button type="button" className="btn btn--sm" onClick={() => setPlacing(false)}>취소</button>
              </div>
            )}
            {walk && (
              <div className="threed-test2__selbar" role="toolbar" aria-label="보행 모드">
                <strong>보행</strong>
                <span className="muted">W·A·S·D 이동 · Shift 달리기 · {walk.gravity ? 'Space 점프' : 'Q/E 아래·위'} · 드래그 둘러보기 · 휠 속도</span>
                <span title="걷는 속도 (휠로 바꿈, Shift 를 누르면 3배)">{walk.speed < 10 ? walk.speed.toFixed(1) : Math.round(walk.speed)} m/s</span>
                <button type="button" className={`btn btn--sm${walk.gravity ? ' btn--primary' : ''}`} aria-pressed={walk.gravity}
                  title="중력: 바닥을 따라 걷고 45cm 이하 턱은 오르며, 더 높은 곳에서는 떨어집니다. 끄면 Q/E 로 아래·위"
                  onClick={() => walkToolRef.current?.options({ gravity: !walk.gravity })}>중력</button>
                <button type="button" className={`btn btn--sm${walk.collide ? ' btn--primary' : ''}`} aria-pressed={walk.collide}
                  title="충돌: 보이는 객체에 막혀 벽을 따라 미끄러집니다 (숨긴 객체는 통과)"
                  onClick={() => walkToolRef.current?.options({ collide: !walk.collide })}>충돌</button>
                <button type="button" className={`btn btn--sm${walk.figure ? ' btn--primary' : ''}`} aria-pressed={walk.figure}
                  title="캐릭터: 건설 작업자를 뒤에서 따라가며 봅니다(3인칭). 끄면 사람 눈높이에서 봅니다(1인칭)"
                  onClick={() => walkToolRef.current?.options({ figure: !walk.figure })}>캐릭터</button>
                <label className="threed-test2__height" title="키 (140~200cm, 기본 172.5cm: 대한민국 성인 남성 평균) — 눈높이는 키의 93.6%">
                  키
                  <input type="number" min={140} max={200} step={0.5} value={heightDraft ?? Math.round(walk.height * 200) / 2}
                    onChange={(e) => {
                      setHeightDraft(e.target.value);
                      const cm = Number(e.target.value);
                      if (e.target.value !== '' && cm >= 140 && cm <= 200) walkToolRef.current?.options({ height: cm / 100 });
                    }}
                    onFocus={() => { heightBefore.current = walk.height; }}
                    onBlur={() => {
                      // 범위 밖이면 가장 가까운 허용값, Esc 면 입력 전 키로.
                      const cm = Number(heightDraft);
                      if (heightCancelled.current) walkToolRef.current?.options({ height: heightBefore.current });
                      else if (heightDraft && Number.isFinite(cm)) walkToolRef.current?.options({ height: Math.min(200, Math.max(140, cm)) / 100 });
                      heightCancelled.current = false;
                      setHeightDraft(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                      else if (e.key === 'Escape') { heightCancelled.current = true; e.currentTarget.blur(); }
                    }} />
                  cm
                </label>
                <button type="button" className="btn btn--sm" onClick={() => walkToolRef.current?.set(false)} title="보행 끝내기 (일반 조작으로)">끝내기</button>
              </div>
            )}
            {section && (
              <div className="threed-test2__selbar" role="toolbar" aria-label="단면">
                <strong>단면</strong>
                <span className="mir-seg">
                  <button type="button" className={`btn btn--sm${section.mode === 'plane' ? ' btn--primary' : ''}`}
                    onClick={() => { sectionToolRef.current?.plane(section.axis); setSection({ ...section, mode: 'plane', gizmo: section.gizmo === 'scale' ? 'translate' : section.gizmo }); }}
                    title="평면 하나로 자르기">평면</button>
                  <button type="button" className={`btn btn--sm${section.mode === 'box' ? ' btn--primary' : ''}`} onClick={() => void sectionBoxFit()}
                    title={selection.length ? '선택한 객체 둘레(1 m 여유)만 남기는 상자' : '지금 화면 가운데 보는 곳 둘레의 상자 — 손잡이로 크기·위치 조절'}>
                    {selection.length ? '상자(선택)' : '상자(보는 곳)'}</button>
                </span>
                {section.mode === 'plane' && (
                  <>
                    <span className="mir-seg">
                      {(['X축', 'Y축', '높이'] as const).map((label, a) => (
                        <button key={label} type="button" className={`btn btn--sm${section.axis === a ? ' btn--primary' : ''}`}
                          onClick={() => setSection({ ...section, axis: a as 0 | 1 | 2 })} title={`${label} 방향으로 자르기(지금 위치에서)`}>{label}</button>
                      ))}
                    </span>
                    <button type="button" className="btn btn--sm" onClick={() => sectionToolRef.current?.flip()} title="잘라 내는 쪽 바꾸기">뒤집기</button>
                  </>
                )}
                <span className="mir-seg" title="손잡이 종류">
                  {([['translate', '이동'], ['rotate', '회전'], ...(section.mode === 'box' ? [['scale', '크기']] : [])] as [GizmoMode, string][]).map(([g, label]) => (
                    <button key={g} type="button" className={`btn btn--sm${section.gizmo === g ? ' btn--primary' : ''}`}
                      onClick={() => setSection({ ...section, gizmo: section.gizmo === g ? null : g })}
                      title={`손잡이: ${label} (화살표·고리·상자를 끌기, 다시 누르면 손잡이 숨김)`}>{label}</button>
                  ))}
                </span>
                <button type="button" className="btn btn--sm" onClick={() => setSection(null)}>끄기</button>
              </div>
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
            {painted && (
              <div className="threed-test2__legend" aria-label={`색 구분: ${COLOR_MODES[colorMode]}`}>
                {painted.legend.map((g) => (
                  <span key={g.name} className="threed-test2__legend-item" title={`${g.name} · 객체 ${g.count.toLocaleString()}개`}>
                    <i style={{ background: `rgb(${g.rgb.join(',')})` }} />{g.name}
                  </span>
                ))}
                {painted.others > 0 && <span className="threed-test2__legend-item muted"><i style={{ background: 'rgb(176,176,176)' }} />기타 {painted.others}개</span>}
              </div>
            )}
          </div>
          {warning && ready && <div className="lab-model__warning" role="status">{warning}</div>}
          {statsOn && s && (
            <div className="threed-test2__stats" aria-live="off">
              {s.fps} fps · 그래픽 {s.gpuMs ? `${s.gpuMs.total.toFixed(1)} ms` : '-'} · 화면 {s.frameMs} ms · 삼각형 {(s.triangles / 1e6).toFixed(2)}M(+지형 {(s.terrainTriangles / 1e6).toFixed(2)}M) · 덩어리 {s.clusters.toLocaleString()}
              {s.moveFrames > 0 && <> · 움직일 때 {s.moveFps} fps</>}
              <br />
              전체 띄움 {s.wholeTotal ? Math.floor((s.wholeDone / s.wholeTotal) * 100) : 0}%({(s.wholeError * 100).toFixed(0)} cm{s.wholeMs !== null && `, ${(s.wholeMs / 1000).toFixed(1)}초`}) · 받은 {s.loadedMB} MB · 메모리 {s.poolMB} MB · 받는 중 {s.requests} · 첫 그림 {s.firstMs ?? '-'} ms · 또렷 {s.settledMs ?? '-'} ms
              <br />
              {s.drawW}×{s.drawH} · 기준 {s.tau}px · {s.gpu || 'GPU'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
