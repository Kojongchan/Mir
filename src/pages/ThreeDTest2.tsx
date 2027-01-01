import { Vector3, type Box3 } from 'three';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { listIssues, createIssue, logIssueEvent, type Issue } from '../lib/issues';
import { listIssueCategories, type IssueCategory } from '../lib/issueCategories';
import { addIssueViewpoint } from '../lib/issueViewpoints';
import { MirIssueForm, MirIssuePins, MirIssuePopup, isMirView, type MirViewState } from '../components/model/MirIssueLayer';
import { MirClashPanel, type ClashViewMode } from '../components/model/MirClashPanel';
import { BimPickBar } from '../components/model/BimPickBar';
import { restoreBimView, useBimLocate } from '../components/model/useBimLocate';
import { useGroupPaint } from '../components/model/useGroupPaint';
import { stripPicture } from '../components/model/stripPicture';
import { planStrips, principalAxis } from '../lib/bimStrips';
import { codesIn, compactCodes } from '../lib/bimLocate';
import type { BimMark, BimPaint, BimPick } from '../lib/bimView';
import { MirLevelPanel, MirMarkupEditor, MirMeasureLayer, MirMinimap, MirViewpointPanel, loadHomeView, type Measure, type MeasureAxis, type MeasureKind } from '../components/model/MirViewTools';
import type { SnapKind } from '../viewer2/snap';
import { AccFilePicker, type PickedAccFile } from '../components/AccFilePicker';
import { useProjectRole } from '../auth/useProjectRole';
import { supabase } from '../lib/supabase';
import { accFetch, isAccModel } from '../lib/aps';
import { getProjectAcc } from '../lib/api';
import { openOrder, type OpenCandidate } from '../lib/accVersions';
import { errMessage, readApiJson } from '../lib/errors';
import { dialogOpen } from '../lib/useEscapeKey';
import { toast } from '../lib/dialogs';
import { UiIcon } from '../components/icons/UiIcon';
import { ModelTreePanel } from '../components/model/ModelTreePanel';
import { PropertyPanel } from '../components/model/PropertyPanel';
import { ViewBench, type BenchFacts } from '../components/model/ViewBench';
import { isMenuOn, useProjectMenus } from '../lib/projectMenus';
import { todayISO } from '../lib/dashboard';
import { currentDevice } from '../lib/device';
import { MemberCard } from '../components/model/MemberCard';
import { useMemberCard } from '../components/model/useMemberCard';
import { useStructureTree } from '../components/model/useStructureTree';
import { ObjectSetsPanel } from '../components/model/ObjectSetsPanel';
import { useObjectSets } from '../components/model/useObjectSets';
import { partsOfSelection, resolveParts, type ObjectSet } from '../lib/objectSets';
import { useModelIndex, type MetaInfo } from '../viewer/useModelIndex';
import { TilesViewer, type ViewerStats, type WalkInfo } from '../viewer2/TilesViewer';
import { PROFILES, QUALITIES, type DeviceTier, type Quality } from '../viewer2/deviceProfile';
import { COLOR_MODES, paintFor, type ColorMode } from '../viewer2/colorModes';
import { trackViewerPerf } from '../viewer2/perfReport';
import { pendingSignedTiles, readSignedTiles, saveSignedTiles, svfTilesChoice, type SignedTiles } from '../viewer2/signedTiles';
import { Sim45dDock } from '../components/sim45d/Sim45dDock';
import { Sim45dSetup } from '../components/sim45d/Sim45dSetup';
import { useSim45d } from '../components/sim45d/useSim45d';
import { fourDState, phaseAt } from '../lib/sim45d/timeline';
import { statusAt, statusPaint } from '../lib/sim45d/workStatus';
import { bridgeStrip } from '../lib/sim45d/bridgeStrip';
import { targetView } from '../lib/sim45d/targetView';
import { SimHud } from '../components/sim45d/SimHud';
import { SimTimeBar } from '../components/sim45d/SimTimeBar';
import { SimWorkPanel } from '../components/sim45d/SimWorkPanel';
import { BridgeStrip, useBridgeStrip } from '../components/sim45d/BridgeStrip';
import { fmtDay } from '../components/sim45d/ProgressChart';
import { VIEW_MODES, useViewLayout } from '../components/model/useViewLayout';
import { IssueListPanel, ModelRail, type RailKey } from '../components/model/ModelRail';
import { MemberPanel, type MemberTab } from '../components/model/MemberPanel';
import { StatusToast } from '../components/model/StatusToast';
import { loadPage } from '../components/loadPage';
import { BillingExport } from '../components/sim45d/BillingExport';
import type { ModelQtySource } from '../components/sim45d/ModelQty';
import { keepQuantities } from '../lib/sim45d/modelQty';
import { linkEntries, resolveLinks } from '../lib/sim45d/viewerLinks';
import { partOf, placeOf as spotOf } from '../lib/sim45d/autolink';
import { spansTitle } from '../lib/sim45d/spans';

const authHeaders = async () => {
  const { data } = await supabase.auth.getSession();
  return { authorization: `Bearer ${data.session?.access_token ?? ''}` };
};

/**
 * 3D뷰 (신규 테스트 2차) — second viewer engine prototype (decision D23, docs/3D뷰_2차_엔진.md): the model's 3D Tiles
 * (built by Actions diag_only=tiles3d, startable here by project admins) on three.js + 3DTilesRendererJS, next to the
 * xeokit page for comparison. variant "svf" is 3D뷰 (신규 테스트 3차): the same viewer on the trial tileset whose
 * original level comes from the SVF's exact coordinates (diag_options svf=1, built from Actions only).
 */
const narrowScreen = () => window.matchMedia('(max-width: 900px)').matches;
/** The viewer's picture quality is remembered in this browser. */
const QUALITY_KEY = 'mir.viewer2.quality';
const storedQuality = (): Quality => {
  try { const q = localStorage.getItem(QUALITY_KEY); return q && q in QUALITIES ? (q as Quality) : 'standard'; } catch { return 'standard'; }
};

/**
 * The device tier chosen in 보기 설정, remembered in this browser (auto when none): a fast development or test PC set to
 * 「현장 PC」 sees and measures what the site PCs get (user 12-09: 개발 PC 가 아니라 현장 PC 기준).
 */
const TIER_KEY = 'mir.viewer2.tier';
const storedTier = (): DeviceTier | 'auto' => {
  try { const t = localStorage.getItem(TIER_KEY); return t === 'high' || t === 'pc' || t === 'mobile' ? t : 'auto'; } catch { return 'auto'; }
};

/** Outlines between objects (on unless turned off) and the colour mode, remembered in this browser. */
const FOLD_KEY = 'mir.view.memberFolded', STRIP_KEY = 'mir.view.strip';
const OUTLINE_KEY = 'mir.viewer2.outlines', COLOR_KEY = 'mir.viewer2.colorMode', STATS_KEY = 'mir.viewer2.stats', TREE_KEY = 'mir.viewer2.tree';
const storedOutlines = () => { try { return localStorage.getItem(OUTLINE_KEY) !== '0'; } catch { return true; } };
const storedColorMode = (): ColorMode => {
  try { const m = localStorage.getItem(COLOR_KEY); return m && m in COLOR_MODES ? (m as ColorMode) : 'model'; } catch { return 'model'; }
};
const noHighlight = () => {};
/** 이보다 길면(m) 옆에서 본다. */
const LONG_M = 150;
/** 부재 창(폭 336px)이 뜰 때 부재를 화면 가운데보다 이만큼 왼쪽에. */
const CARD_SHIFT = 190;
const remember = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* private mode */ } };

/** A click on one object (null: empty space): it alone, or with Ctrl/Shift/⌘ toggled in the current selection. */
function choose(prev: readonly number[], id: number | null, additive: boolean): readonly number[] {
  if (!additive) return id ? [id] : [];
  if (!id) return prev;
  return prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id];
}
/** Visibility changes kept for 되돌리기 (Ctrl+Z). */
const UNDO_STEPS = 30;
type Visibility = { hidden: ReadonlySet<number>; past: ReadonlySet<number>[] };
const NO_HIDDEN: Visibility = { hidden: new Set(), past: [] };

/** Why the project's model cannot be shown in this engine (통합모델(3D) then opens the Autodesk viewer instead). */
export type ViewerUnavailable = 'no-mapping' | 'no-model' | 'no-tiles';

/** 통합모델(3D) status line: which version opened, and why not the newest when its tiles are not built yet. */
function versionNote(opened: OpenCandidate, latest: OpenCandidate | undefined): string {
  const v = (n: number | null) => (n ? `V${n}` : '지정한 버전');
  if (!latest || latest.urn === opened.urn) return opened.versionNumber ? `최신 버전(${v(opened.versionNumber)})` : '';
  return `최신 버전(${v(latest.versionNumber)})은 자체 엔진 타일 준비 전이라 ${v(opened.versionNumber)}을 표시합니다`;
}

/** 장비 운용(D57) — 그 메뉴에서만 받는다. */
const EquipMode = lazy(() => loadPage(import('../components/equip/EquipMode'), 'default'));

/**
 * `project`: the project's 통합모델(3D) page — opens the model the admin designated (its newest version that has
 * tiles), without the test notes; `onUnavailable` when there is nothing to show here.
 */
/**
 * 정밀(svf) 화면의 타일: 기본은 가벼운 타일(tiles3d-lite — 형상 그대로 삼각형만 줄임, 없는 모델은 서버가 지금 타일로 대신).
 * 비교용으로 주소 ?tiles=svf 면 이 브라우저는 지금 타일을 계속 보고, ?tiles=lite 면 기본으로 돌아간다.
 */
function svfTiles(): 'lite' | 'svf' {
  try {
    const q = new URLSearchParams(window.location.search).get('tiles');
    if (q === 'svf') localStorage.setItem('mir.viewer2.tiles', 'svf');
    else if (q === 'lite') localStorage.removeItem('mir.viewer2.tiles');
  } catch { /* storage off */ }
  return svfTilesChoice();
}

export function ThreeDTest2({ variant, project = false, purpose = 'model', onUnavailable, sim = false }: {
  variant?: 'svf'; project?: boolean;
  /** 공정·공사비(4D/5D) 화면: 단계 시트 + 하단 도크(공정표·차트·5D 내역·물량·연결). 이 화면의 상태는 이 화면 안에만 있다. */
  sim?: boolean;
  /** Which designated model a project page opens: 통합모델(3D) (acc_default) or 간섭검토 (acc_clash, with the clash panel); 장비 운용 opens the 통합모델. */
  purpose?: 'model' | 'clash' | 'equip';
  onUnavailable?: (why: ViewerUnavailable) => void;
} = {}) {
  const { projectId = '' } = useParams();
  /** 장비 운용(D57): 통합모델 그대로 위에 장비 창 — 홈뷰·관측점·지난번 연 버전은 통합모델 것을 함께 쓴다. */
  const equip = project && purpose === 'equip', scope = purpose === 'clash' ? 'clash' : 'model';
  const [tilesVariant] = useState(() => (variant === 'svf' ? svfTiles() : variant));
  const tilesQuery = tilesVariant ? `tiles3d=1&variant=${tilesVariant}` : 'tiles3d=1';
  const tilesName = project ? '자체 엔진용 타일' : variant ? '3차 화면용(SVF 정밀) 타일' : '2차 화면용 타일';
  const { canEdit, canManage } = useProjectRole(projectId);
  const { profile } = useAuth();
  const authorName = profile?.full_name ?? profile?.username ?? null;
  const [params] = useSearchParams();
  const location = useLocation();
  // Links from 협업·이슈: an object to show (?focusGlobalId=) or a viewpoint saved in this engine.
  const focusGlobalId = project ? params.get('focusGlobalId') ?? '' : '';
  // 간섭 이슈의 「위치 보기」: 두 부재(?focusClashA=&focusClashB=).
  const focusClashA = project ? params.get('focusClashA') ?? '' : '', focusClashB = project ? params.get('focusClashB') ?? '' : '';
  const clashIssue = project ? params.get('clashIssue') : null;
  const clashFocus = useMemo(() => (focusClashA && focusClashB ? { issueId: clashIssue, a: focusClashA, b: focusClashB } : null), [focusClashA, focusClashB, clashIssue]);
  const [clashOpen, setClashOpen] = useState(project && purpose === 'clash');
  // 간섭 결과 보기: A 초록·B 빨강, ghost = 나머지 반투명(아니면 그대로 표시).
  const [clashView, setClashView] = useState<{ a: number; b: number; mode: ClashViewMode } | null>(null);
  const linkedView = project ? (location.state as { applyApsState?: unknown } | null)?.applyApsState : undefined;
  // BIM 연계(D44): 다른 메뉴가 화면을 붙이려고 넘어옴(state.bimPick — 아래 막대) · 「3D에서 보기」의 부재(state.bimShow — 열리면 선택)
  const bimPick = project ? (location.state as { bimPick?: BimPick } | null)?.bimPick ?? null : null;
  const bimPicksParts = useRef(!!bimPick && !bimPick.locate && !bimPick.paint);
  const bimShow = project ? (location.state as { bimShow?: { objects?: string[]; clip?: number[]; terrain?: boolean; marks?: BimMark[]; place?: string; paint?: BimPaint[] } } | null)?.bimShow ?? null : null;
  const bimShowIds = bimShow?.objects ?? null;
  const linkedViewRef = useRef<MirViewState | null>(isMirView(linkedView) ? linkedView : null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewerRef = useRef<TilesViewer | null>(null);
  const urlsRef = useRef<Record<string, string> | null>(null);
  const boxesRef = useRef<Promise<Float32Array> | null>(null);
  const renewAt = useRef<{ urn: string; at: number } | null>(null);
  const index = useModelIndex();
  const tree = index.tree;
  // 중복 파일(같은 이름의 .rvt·.nwc 가 함께 붙은 통합모델): .rvt 쪽은 트리(ModelTree)에서 빠지고, 화면에서 늘 숨기며,
  // 외부 ID(이슈·간섭 위치)·4D 연결·물량은 보이는 쪽(.nwc)만 쓴다.
  const excludedIds = useMemo(() => tree?.excludedIds() ?? [], [tree]);
  const findExternalKept = useCallback((ids: string[]) => index.findExternal(ids, id => !tree?.isExcluded(id)), [index, tree]);
  const searchValuesKept = useCallback(async (query: string, onProgress: (done: number, total: number) => void) =>
    (await index.searchValues(query, onProgress)).filter(id => !tree?.isExcluded(id)), [index, tree]);
  useEffect(() => {
    if (tree?.excludedFiles.length) setStatus(`중복 연결된 파일 ${tree.excludedFiles.length}개(${tree.excludedFiles.join(', ')})는 동일 명칭의 .nwc를 사용하고 화면·목록에서 제외했습니다.`);
  }, [tree]);
  // 성능 진단(localStorage mir.viewer2.bench 가 있을 때만): 모델 트리를 window.__mirTree 로(객체 이름 확인용).
  useEffect(() => {
    try { if (tree && localStorage.getItem('mir.viewer2.bench')) (window as unknown as { __mirTree?: unknown }).__mirTree = tree; } catch { /* private mode */ }
  }, [tree]);
  // 공정·공사비(4D/5D) 메뉴: 같은 3차 뷰어 + 하단 도크(공정표·차트·5D 내역·물량·연결). docs/IPS_4D5D.md
  const sim45 = useSim45d(projectId, !!sim);
  const [initError, setInitError] = useState('');
  const [viewerReady, setViewerReady] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [modelName, setModelName] = useState('');
  const [stats, setStats] = useState<ViewerStats | null>(null);
  // Property shards download in the background once the view has first settled (tiles first), per opened model.
  const prefetchedFor = useRef<object | null>(null);
  useEffect(() => {
    if (!tree || prefetchedFor.current === tree || !stats || stats.settledMs === null || stats.downloading > 0) return;
    prefetchedFor.current = tree;
    void index.prefetch();
  }, [tree, stats, index]);
  // A model without tiles: whether it is converted at all (tiles come from the converted model) and a build job.
  const [missing, setMissing] = useState<{ file: PickedAccFile; converted: boolean } | null>(null);
  const [job, setJob] = useState<{ since: string; note: string } | null>(null);
  const [terrainOn, setTerrainOn] = useState(true);
  const [capturing, setCapturing] = useState(false);
  const [tier, setTier] = useState<DeviceTier | 'auto'>(storedTier);
  const [quality, setQuality] = useState<Quality>(storedQuality);
  const [outlines, setOutlines] = useState(storedOutlines);
  // Walk mode (3차): on with its speed, gravity and collision, or null; `placing`: waiting for the click on where to start.
  const [walk, setWalk] = useState<WalkInfo | null>(null);
  const [placing, setPlacing] = useState(false);
  // The height (cm) as typed: "1" and "18" on the way to 180 are out of range and were put back to the height at once.
  const [heightDraft, setHeightDraft] = useState<string | null>(null);
  const heightCancelled = useRef(false), heightBefore = useRef(0);
  const placingRef = useRef(false);
  useEffect(() => { placingRef.current = placing; }, [placing]);
  // 통합모델(3D) 도구: 홈뷰·관측점 창, 거리 측정(두 점 클릭), 단면(축 평면 / 선택 상자), 마크업(지금 화면에 그리기).
  const [vpOpen, setVpOpen] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const measuringRef = useRef(false);
  useEffect(() => { measuringRef.current = measuring; }, [measuring]);
  const [measures, setMeasures] = useState<Measure[]>([]);
  // 측정 중인 점들(거리 2 · 각도 3 · 면적 여러 개)과 측정 종류.
  const [measureKind, setMeasureKind] = useState<MeasureKind>('distance');
  const measureKindRef = useRef<MeasureKind>('distance');
  useEffect(() => { measureKindRef.current = measureKind; }, [measureKind]);
  const [measurePts, setMeasurePts] = useState<{ p: [number, number, number]; z: number; id: number }[]>([]);
  const measurePtsRef = useRef<{ p: [number, number, number]; z: number; id: number }[]>([]);
  useEffect(() => { measurePtsRef.current = measurePts; }, [measurePts]);
  // 스냅(점·선 — CAD 끝점·선 스냅처럼, 끌 수 있음)과 거리의 방향 제한(자유·수평·수직: 첫 점에서 그 방향으로 처음 닿는 객체까지).
  const [snapOn, setSnapOn] = useState(true);
  const snapRef = useRef(true);
  useEffect(() => { snapRef.current = snapOn; }, [snapOn]);
  const [measureAxis, setMeasureAxis] = useState<MeasureAxis>('free');
  const axisRef = useRef<MeasureAxis>('free');
  useEffect(() => { axisRef.current = measureAxis; }, [measureAxis]);
  /** 마우스 아래 스냅 미리보기(점 위치·종류). */
  const [measureHover, setMeasureHover] = useState<{ p: [number, number, number]; kind: SnapKind } | null>(null);
  /** 화면 점 (x, y) → 측정 점: 스냅, 그리고 거리 두 번째 점이면 방향 제한. */
  const measurePoint = useCallback((x: number, y: number): { p: [number, number, number]; id: number; kind: SnapKind; axis?: 'h' | 'v' } | null => {
    const viewer = viewerRef.current;
    if (!viewer) return null;
    const on = snapRef.current, s = viewer.snapPick(x, y, { vertex: on, edge: on });
    if (!s) return null;
    const pts = measurePtsRef.current, axis = axisRef.current;
    if (measureKindRef.current === 'distance' && pts.length === 1 && axis !== 'free') {
      const p0 = new Vector3(...pts[0].p);
      // 장면은 y 가 위. 수직: 누른 점이 위면 위로, 아니면 아래로. 수평: 누른 쪽으로(높이는 첫 점 그대로).
      const dir = axis === 'v' ? new Vector3(0, s.point.y >= p0.y ? 1 : -1, 0) : new Vector3(s.point.x - p0.x, 0, s.point.z - p0.z);
      const fallback = axis === 'v' ? new Vector3(p0.x, s.point.y, p0.z) : new Vector3(s.point.x, p0.y, s.point.z);
      const hit = dir.lengthSq() > 1e-8 ? viewer.castRay(p0, dir, pts[0].id) : null;
      const q = hit ? hit.point : fallback;
      return { p: [q.x, q.y, q.z], id: hit?.dbId ?? s.dbId, kind: hit ? 'face' : s.kind, axis };
    }
    return { p: [s.point.x, s.point.y, s.point.z], id: s.dbId, kind: s.kind };
  }, []);
  /** 면적: 지금까지의 점으로 닫는다(3점 이상). */
  const closeArea = useCallback(() => {
    const pts = measurePtsRef.current;
    if (measureKindRef.current !== 'area' || pts.length < 3) return;
    setMeasures(m => [...m, { kind: 'area', pts: pts.map(x => x.p), zs: pts.map(x => x.z) }]);
    setMeasurePts([]);
  }, []);
  // 단면: 평면(축 + 손잡이로 이동·회전) 또는 상자(선택 객체·전체에 맞춰 + 이동·회전·크기). 모양은 뷰어가 들고 있다.
  type Section = { mode: 'plane' | 'box'; axis: 0 | 1 | 2; gizmo: 'translate' | 'rotate' | 'scale' | null };
  const [section, setSection] = useState<Section | null>(null);
  const [markupImage, setMarkupImage] = useState<string | null>(null);
  // 영역 줌(끌어서 그린 사각형으로 확대), 분해(객체 벌려 보기, 0~100), 층 필터, 미니맵.
  const [zoomBox, setZoomBox] = useState(false);
  const [zoomRect, setZoomRect] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [explode, setExplode] = useState<number | null>(null);
  const explodeCentre = useRef<[number, number, number] | null>(null);
  const [levelsOpen, setLevelsOpen] = useState(false);
  const [minimap, setMinimap] = useState<{ boxes: Float32Array } | null>(null);
  const toolsRef = useRef<HTMLDetailsElement>(null);
  /**
   * 클릭으로 점을 찍는 도구(측정·영역 줌·보행 시작 위치)는 한 번에 하나: 하나를 켜면 나머지는 끄고 알린다.
   * 단면·분해·간섭 표시는 상태라 어느 도구와도 함께 쓴다(마크업은 그 상태의 화면을 찍는다).
   */
  const takeClicks = (who: 'measure' | 'zoom' | 'walk') => {
    const off: string[] = [];
    if (who !== 'measure' && measuringRef.current) { setMeasuring(false); setMeasurePts([]); off.push('측정'); }
    if (who !== 'zoom' && zoomBox) { setZoomBox(false); setZoomRect(null); off.push('영역 줌'); }
    if (who !== 'walk' && placingRef.current) { setPlacing(false); off.push('보행 시작 위치 선택'); }
    if (off.length) toast(`${off.join('·')}을(를) 끄고 ${who === 'measure' ? '측정' : who === 'zoom' ? '영역 줌' : '보행'}을 켰습니다.`, 'info');
  };
  // The view the designated model starts from (a linked viewpoint, else this browser's home view).
  const startViewRef = useRef<{ position: [number, number, number]; target: [number, number, number] } | null>(null);
  const [colorMode, setColorMode] = useState<ColorMode>(storedColorMode);
  // Selected objects in the order picked; the last one is shown in the tree and (alone) in the property panel.
  const [selection, setSelection] = useState<readonly number[]>([]);
  const primary = selection.length ? selection[selection.length - 1] : null;
  const chosen = useMemo(() => new Set(selection), [selection]);
  const [revealDb, setRevealDb] = useState<number | null>(null);
  // Hidden tree branches (the checkboxes, 숨기기, 선택만 보기) and the earlier states for 되돌리기.
  const [visibility, setVisibility] = useState<Visibility>(NO_HIDDEN);
  const hiddenNodes = visibility.hidden;
  const [highlightIds, setHighlightIds] = useState<number[] | null>(null);
  const [statsOpen, setStatsOpen] = useState(false); // narrow screens: one summary line until tapped
  // The performance line: on in the test pages, off in 통합모델(3D)·공정·공사비(4D/5D) unless turned on (보기 설정 > 성능 표시).
  const statsDefault = !project && !sim;
  const [statsShown, setStatsShown] = useState(() => { try { const v = localStorage.getItem(STATS_KEY); return v === null ? statsDefault : v === '1'; } catch { return statsDefault; } });
  const settingsRef = useRef<HTMLDetailsElement>(null);
  // The settings drop-down closes on a click elsewhere.
  useEffect(() => {
    const close = (e: PointerEvent) => { const d = settingsRef.current; if (d?.open && !d.contains(e.target as Node)) d.open = false; };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, []);
  // 부재 카드(1단계 시험 — TBM 시험 메뉴를 켠 현장만): 오른쪽 창의 첫 탭. 「속성」은 옆 탭에 그대로.
  const { enabled: menusOn } = useProjectMenus(projectId);
  // 새 배치(D55 — 시험 메뉴 현장의 PC, 통합모델·4D/5D): 막대 한 줄, 왼쪽 떠 있는 단추, 부재를 고를 때만 오른쪽 창, 시간 막대와 공정표 자리 고르기.
  const layout = useViewLayout((project || sim) && purpose !== 'clash' && (equip || isMenuOn(menusOn, 'tbm'))), slim = layout.on;
  /** 측정·단면·이슈 같은 모델 도구를 쓰는 화면(예전 배치의 4D/5D 에는 없었다). */
  const full = project || slim;
  const cardOn = (project || (sim && slim)) && purpose === 'model' && isMenuOn(menusOn, 'tbm');
  // 기성 회차(3단계 시험)를 쓰는 현장: 4D/5D 의 기성 버튼은 회차 화면으로.
  const roundsOn = isMenuOn(menusOn, 'tbm'), navigate = useNavigate();
  const [sideTab, setSideTab] = useState<'card' | 'props'>('card');
  // 구조물 순 트리(같은 시험): 파일 이름 대신 구조물 › 부위 › 구간 › 부재. 고른 방식은 이 브라우저에 남는다.
  const structOn = (project || sim) && purpose !== 'clash' && isMenuOn(menusOn, 'tbm');
  // 저장 묶음(4단계 시험, D50): 왼쪽 창의 셋째 순서이자 간섭검토의 대상 고르기.
  const setsOn = (project || sim) && isMenuOn(menusOn, 'tbm');
  const objectSets = useObjectSets(projectId, setsOn);
  const [naming, setNaming] = useState(false);
  const [treeMode, setTreeMode] = useState<'structure' | 'file' | 'sets'>(() => { try { return localStorage.getItem(TREE_KEY) === 'file' ? 'file' : 'structure'; } catch { return 'structure'; } });
  // Phones and narrow tablets: panels start closed and one at a time (side by side they cover the view).
  // 간섭검토 starts with its own window only (the tree and properties stay one click away).
  // 태블릿(D45)도 3D 가 화면을 쓰게: 트리는 닫고, 4D/5D 에서는 오른쪽 창도 닫고 시작.
  const [treeOpen, setTreeOpen] = useState(() => !narrowScreen() && purpose !== 'clash' && currentDevice() === 'pc');
  const [propsOpen, setPropsOpen] = useState(() => !narrowScreen() && purpose === 'model' && !(sim && currentDevice() !== 'pc'));
  // 새 배치의 창들: 왼쪽은 하나만(트리·묶음은 treeOpen, 찾기·이슈는 leftExtra), 오른쪽 부재 창은 고른 것이 있을 때만.
  const [leftExtra, setLeftExtra] = useState<'find' | 'issues' | null>(null);
  const [memberTab, setMemberTab] = useState<MemberTab>('work');
  const [folded, setFolded] = useState(() => { try { return localStorage.getItem(FOLD_KEY) === '1'; } catch { return false; } });
  const [stripOn, setStripOn] = useState(() => { try { return localStorage.getItem(STRIP_KEY) !== '0'; } catch { return true; } });
  const railOpen: RailKey | null = treeOpen ? (treeMode === 'sets' ? 'sets' : 'tree') : leftExtra;
  const toggleRail = (k: RailKey) => {
    const on = railOpen !== k;
    setTreeOpen(on && (k === 'tree' || k === 'sets'));
    setLeftExtra(on && (k === 'find' || k === 'issues') ? k : null);
    if (on && k === 'sets') setTreeMode('sets');
    else if (on && k === 'tree' && treeMode === 'sets') setTreeMode('structure');
  };
  // 새 배치로 처음 들어오면 창을 모두 닫고 시작한다(부재 위치를 고르러 온 화면은 트리를 연다 — 아래 bimPicking).
  const slimStarted = useRef(false);
  useEffect(() => { if (slim && !slimStarted.current) { slimStarted.current = true; setTreeOpen(bimPicksParts.current); } }, [slim]);

  /** Where this screen is, for the performance record (read once when the viewer starts). */
  const perfWhere = useRef({ projectId, screen: sim ? '4d5d' : project ? purpose : 'test' });

  useEffect(() => {
    if (!canvasRef.current) return;
    let viewer: TilesViewer;
    const chosenTier = storedTier();
    try { viewer = new TilesViewer(canvasRef.current, chosenTier === 'auto' ? undefined : chosenTier); }
    catch (e) { setInitError(errMessage(e)); return; }
    viewer.setQuality(storedQuality());
    viewer.setOutlines(storedOutlines());
    viewer.onStats = next => setStats(prev => prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next);
    viewer.onWalk = info => { setWalk(info.on ? info : null); if (info.on) setPlacing(false); };
    viewerRef.current = viewer;
    setViewerReady(true);
    // 기기별 성능 기록(내장 그래픽 사무용·현장 PC를 가 보지 않고 재기 위해): 화면이 안정된 뒤 한 번.
    const stopPerf = trackViewerPerf(viewer, perfWhere.current.projectId, perfWhere.current.screen);
    return () => { stopPerf(); viewer.dispose(); viewerRef.current = null; setViewerReady(false); };
  }, []);

  // Narrow screens: the open panel is a bottom sheet; keep the model centred above it.
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const update = () => {
      const sheet = narrowScreen() ? document.querySelector<HTMLElement>('.threed-test--v2 .threed-test__panel') : null;
      // 넓은 화면의 BIM 지정 막대(화면 아래)도 가리지 않게.
      const bar = !sheet && !narrowScreen() ? document.querySelector<HTMLElement>('.bim-pick') : null;
      const strip = !sheet && !bar ? document.querySelector<HTMLElement>('.sim-strip') : null;
      viewer.setBottomInset(sheet ? sheet.offsetHeight + 8 : bar ? bar.offsetHeight + 24 : strip?.offsetHeight ?? 0);
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [tree, treeOpen, propsOpen]);

  // Object states → the viewer's state texture (a branch acts on everything under it).
  const expand = useCallback((ids: Iterable<number>) => {
    const out: number[] = [];
    // One push per id: spreading a file's subtree (hundreds of thousands) as arguments overflows the call stack.
    for (const id of ids) { if (tree) for (const d of tree.subtree(id)) out.push(d); else out.push(id); }
    return out;
  }, [tree]);
  const selected = useMemo(() => expand(selection), [selection, expand]);
  const highlighted = useMemo(() => expand(highlightIds ?? []), [highlightIds, expand]);
  // 4D(공정·공사비 메뉴): 기준일의 시공 상태 — 연결된 객체만 칠하고, 미시공은 숨기거나 회색으로. 색 구분보다 우선.
  const { acts: simActs, links: simLinks, time: simTime, fourD: simFourD, hideFuture: simHideFuture, savedLinks: simSaved, setLinks: simSetLinks, viewing } = sim45;
  // 작업 → 이 모델의 객체: 6단계 연결(다른 파일 — 요소 IfcGUID·UniqueId 로) + 모델 코드(A3)가 작업 코드와 같은 객체. 속성 색인에서 찾는다.
  const { lookupValues } = index;
  useEffect(() => {
    if (!sim || !tree) return;
    const codes = simActs.filter(a => !a.summary).map(a => a.code);
    if (!codes.length) { simSetLinks(null); return; }
    let alive = true;
    lookupValues(linkEntries(simSaved, codes))
      .then(found => {
        if (!alive) return;
        // 중복 파일(.rvt) 쪽 객체는 빼고(같은 부재가 두 번 칠해지거나 물량이 두 번 잡히지 않게)
        const kept = tree.excludedCount ? Object.fromEntries(Object.entries(found).map(([k, ids]) => [k, ids.filter(id => !tree.isExcluded(id))])) : found;
        simSetLinks(resolveLinks(simSaved, codes, kept));
      })
      .catch(e => { if (alive) setStatus(`4D 연결 객체를 찾지 못했습니다: ${errMessage(e)}`); });
    return () => { alive = false; };
  }, [sim, tree, simActs, simSaved, lookupValues, simSetLinks]);
  // 칠하기·3D 선택 → 작업은 요소 아래 형상 노드까지
  const paintLinks = useMemo(() => {
    const out = new Map<string, number[]>();
    for (const [code, ids] of simLinks) { const all: number[] = []; for (const id of ids) { if (tree) for (const d of tree.subtree(id)) all.push(d); else all.push(id); } out.set(code, all); }
    return out;
  }, [simLinks, tree]);
  // 새 배치는 상태 다섯(완료·진행·늦음·기록 없음·예정, D55)으로, 예전 배치는 하던 대로.
  const { book: simBook } = sim45;
  const fourD = useMemo(() => {
    if (!sim || !tree || !simFourD || !paintLinks.size) return null;
    return slim && simBook ? statusPaint(simBook, paintLinks, simTime, tree.n, simHideFuture) : fourDState(simActs, paintLinks, simTime, tree.n, { hideFuture: simHideFuture });
  }, [sim, tree, simFourD, paintLinks, simActs, simTime, simHideFuture, slim, simBook]);
  /** 장비 운용이 「아직 없는 것」으로 보는 부재와, 장비 창이 3D 의 다음 클릭을 가져가는 길. */
  const [equipHidden, setEquipHidden] = useState<number[]>([]);
  const equipClicks = useRef<((x: number, y: number) => boolean) | null>(null);
  /** 장비 운용(장비 기준)이 부재마다 칠하는 판정 색 — 다른 색보다 우선. */
  const [equipPaint, setEquipPaint] = useState<Uint8Array | null>(null);
  const hidden = useMemo(() => {
    const out = expand(hiddenNodes);
    if (fourD) for (const id of fourD.hidden) out.push(id);
    for (const id of equipHidden) out.push(id);
    for (const id of excludedIds) out.push(id);
    return out;
  }, [hiddenNodes, expand, fourD, excludedIds, equipHidden]);
  useEffect(() => { viewerRef.current?.setStates(selected, highlighted, hidden); }, [selected, highlighted, hidden]);
  // Colour mode → per-object paint under the states (again for each opened model: its tree arrives after the tiles).
  const painted = useMemo(() => (tree ? paintFor(tree, colorMode) : null), [tree, colorMode]);
  // 다른 메뉴가 넘긴 부재 묶음 색(기성 현황도 — 이번 회차·지난 회차까지·아직). 「색 지우기」로 끈다.
  const [groupsOff, setGroupsOff] = useState(false);
  const groupPaint = useGroupPaint({ groups: groupsOff ? null : bimPick?.paint ?? bimShow?.paint ?? null, tree, ready: !!project, lookup: lookupValues, onError: (m) => setStatus(`기성 부재를 찾지 못했습니다: ${m}`) });
  const paintWithClash = useMemo(() => {
    const base = equipPaint ?? fourD?.paint ?? groupPaint?.paint ?? painted?.paint ?? null;
    if (!clashView) return base;
    const size = Math.max(base?.length ?? 0, (Math.max(clashView.a, clashView.b) + 1) * 4);
    const out = new Uint8Array(size);
    if (base) out.set(base);
    out.set([22, 163, 74, 255], clashView.a * 4); // A 초록
    out.set([220, 38, 38, 255], clashView.b * 4); // B 빨강
    return out;
  }, [painted, clashView, fourD, groupPaint, equipPaint]);
  useEffect(() => { viewerRef.current?.setPaint(paintWithClash); }, [paintWithClash]);
  useEffect(() => { viewerRef.current?.setGhost(clashView && clashView.mode !== 'all' ? [clashView.a, clashView.b] : null, clashView && clashView.mode !== 'all' ? clashView.mode : 'ghost'); }, [clashView]);
  useEffect(() => { setClashView(null); setExplode(null); setMinimap(null); setLevelsOpen(false); }, [tree]);
  // 작업 선택 ↔ 3D 선택: 작업을 누르면 그 객체가 선택되고, 3D 에서 고른 객체는 그 객체가 걸린 작업을 선택한다.
  const fromDock = useRef(false);
  const { selectActivity: simSelectActivity, setSelected: simSetSelected } = sim45;
  const selectActivity = useCallback((code: string, additive: boolean) => {
    simSelectActivity(code, additive);
    const ids = simLinks.get(code);
    if (!ids?.length) return;
    fromDock.current = true;
    setSelection(prev => (additive ? [...new Set([...prev, ...ids])] : [...ids]));
  }, [simSelectActivity, simLinks]);
  const activitiesOf = useMemo(() => {
    const m = new Map<number, string[]>();
    for (const [code, ids] of paintLinks) for (const id of ids) { const l = m.get(id); if (l) l.push(code); else m.set(id, [code]); }
    return m;
  }, [paintLinks]);
  useEffect(() => {
    if (!sim || !activitiesOf.size) return;
    if (fromDock.current) { fromDock.current = false; return; }
    const codes = new Set<string>();
    for (const id of selection) for (const c of activitiesOf.get(id) ?? []) codes.add(c);
    simSetSelected(codes);
  }, [sim, selection, activitiesOf, simSetSelected]);

  /** Per-object boxes (objects.bin, tileset frame) for zooming and issue pins; loaded on first use. */
  const loadBoxes = useCallback((): Promise<Float32Array> | null => {
    const url = urlsRef.current?.['objects.bin'];
    if (!url) return null;
    boxesRef.current ??= fetch(url).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); }).then(b => new Float32Array(b));
    return boxesRef.current;
  }, []);
  // 성능 재기(신엔진 시험 메뉴를 켠 현장의 통합모델만) — 3D 시험(신엔진)과 같은 길로 재서 견준다.
  const benchOn = project && purpose === 'model' && isMenuOn(menusOn, 'lab');
  const [benchOpen, setBenchOpen] = useState(false);
  const benchReady = useCallback(() => { const s = viewerRef.current?.stats(); return !!s && s.downloading + s.parsing === 0; }, []);
  const benchFacts = useCallback((): BenchFacts => {
    const s = viewerRef.current!.stats();
    return { gpu: s.gpu, tier: s.tier, drawW: s.drawWidth, drawH: s.drawHeight, triangles: s.triangles, extra: { errorTarget: s.errorTarget, navStep: s.navStep, cacheMB: s.cacheMB } };
  }, []);
  /** 4D/5D 대상(다리)이 뻗은 방향과 첫 교대·교각의 부재 — 새 배치에서 부재를 옆에서, 다리 전체를 첫 교대 쪽에서 보게. */
  const targetAxis = useRef<[number, number] | null>(null), targetStart = useRef<readonly number[]>([]);
  const zoomTo = useCallback(async (ids: number[], animate = true, card = selectionNow.current.length > 0) => {
    const loading = loadBoxes();
    if (!loading || !ids.length) return;
    try {
      const boxes = await loading;
      const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], each: Float32Array[] = [];
      for (const id of expand(ids)) {
        if (id * 6 + 5 >= boxes.length || Number.isNaN(boxes[id * 6])) continue;
        each.push(boxes.subarray(id * 6, id * 6 + 6));
        for (let a = 0; a < 3; a++) { box[a] = Math.min(box[a], boxes[id * 6 + a]); box[a + 3] = Math.max(box[a + 3], boxes[id * 6 + 3 + a]); }
      }
      const viewer = viewerRef.current, found = box.every(Number.isFinite);
      // 새 배치의 4D/5D: 길게 이어진 것(다리 전체·거더 전부)은 첫 교대 쪽에서 다리를 따라, 부재 하나는 다리 옆에서(따라 보면 앞 부재에 가린다). 나머지는 보던 방향 그대로.
      const at = targetStart.current.find(id => id * 6 + 5 < boxes.length && !Number.isNaN(boxes[id * 6]));
      const view = sim && slim && each.length > 5 && Math.hypot(box[3] - box[0], box[4] - box[1]) > LONG_M ? targetView(each, at === undefined ? null : boxes.subarray(at * 6, at * 6 + 6)) : null;
      if (viewer && found && view) viewer.lookAt(viewer.modelToScene(...view.eye), viewer.modelToScene(...view.target), animate);
      else if (viewer && found && sim && slim && targetAxis.current) {
        const pad = Math.max(1.5, Math.hypot(box[3] - box[0], box[4] - box[1], box[5] - box[2]) * 0.2);
        viewer.frameSide(box.map((v, i) => (i < 3 ? v - pad : v + pad)), targetAxis.current, 22, null, animate, card ? CARD_SHIFT : 0);
      }
      else if (found) viewer?.frameBox(box, animate);
      else setStatus('선택한 객체의 위치 정보가 없습니다.');
    } catch (e) { boxesRef.current = null; setStatus(`위치 정보를 불러오지 못했습니다: ${errMessage(e)}`); }
  }, [expand, loadBoxes, slim, sim]);
  // 물량 탭(모델 물량): 이 모델 속성의 체적·면적·길이 + 3D 선택 + 객체의 기준일 상태(4D 연결 객체만).
  const qtySeq = useRef(0);
  const qtyKey = useMemo(() => (tree ? `${modelName}#${++qtySeq.current}` : null), [tree]); // eslint-disable-line react-hooks/exhaustive-deps
  const { quantities: loadQuantities } = index;
  const { actsByCode: simActsByCode } = sim45;
  const monthBounds = useMemo(() => {
    const d = new Date(simTime);
    return { start: new Date(d.getFullYear(), d.getMonth(), 1).getTime(), end: new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999).getTime(), label: `${d.getMonth() + 1}월` };
  }, [simTime]);
  const phaseOf = useCallback((id: number) => {
    const codes = activitiesOf.get(id);
    if (!codes) return null;
    if (slim && simBook) {
      // 물량도 색과 같은 뜻으로: 기록이 없으면 남은 것으로 센다(D47).
      const b = simBook.byCode.get(codes[0]), s = b ? statusAt(simBook, b, simTime) : null;
      return s === null ? null : s === 'done' ? 'done' : s === 'active' || s === 'late' ? 'active' : 'future';
    }
    const a = simActsByCode.get(codes[0]);
    return a ? phaseAt(a, simTime) : null;
  }, [activitiesOf, simActsByCode, simTime, slim, simBook]);
  const inMonth = useCallback((id: number) => {
    const codes = activitiesOf.get(id);
    const a = codes ? simActsByCode.get(codes[0]) : undefined;
    return !!a && a.end >= monthBounds.start && a.end <= monthBounds.end;
  }, [activitiesOf, simActsByCode, monthBounds]);
  const qtySource = useMemo<ModelQtySource>(() => ({
    modelKey: qtyKey,
    load: async onProgress => {
      const q = await loadQuantities(onProgress);
      return q && tree?.excludedCount ? keepQuantities(q, id => !tree.isExcluded(id)) : q;
    },
    selection: selected,
    onSelect: ids => { setSelection(ids); if (ids.length) { setRevealDb(ids[ids.length - 1]); void zoomTo(ids); } },
    phaseOf: activitiesOf.size ? phaseOf : undefined,
    inMonth: activitiesOf.size ? inMonth : undefined,
    dayLabel: new Date(simTime).toLocaleDateString('ko-KR'),
    monthLabel: monthBounds.label,
  }), [qtyKey, loadQuantities, tree, selected, activitiesOf, phaseOf, inMonth, simTime, monthBounds, zoomTo]);
  const [billingOpen, setBillingOpen] = useState(false);
  const { target: simTarget, setTime: simSetTime, schedule: simSchedule } = sim45;
  const simActName = (code: string) => simBook?.byCode.get(code)?.name;
  /** 새 배치: 공정표·다리 띠·날짜 창에서 고른 작업 → 3D 의 그 자리로. `pick` 이면 부재도 고른다(같은 것을 다시 누르면 해제). */
  /** 대상 전체로(처음 열 때 · 「대상 맞춤」). */
  const frameTarget = useCallback(async () => {
    const ids = [...paintLinks.values()].flat(), s = simSchedule ? bridgeStrip(simSchedule) : null, first = s?.supports.find(Boolean);
    targetStart.current = first ? ['found', 'pier', 'coping'].flatMap(p => s!.cells.get(`${first}|${p}`) ?? []).flatMap(c => paintLinks.get(c) ?? []) : [];
    const boxes = await loadBoxes()?.catch(() => null);
    targetAxis.current = boxes ? principalAxis(ids.filter(id => id * 6 + 5 < boxes.length && !Number.isNaN(boxes[id * 6])).map(id => [(boxes[id * 6] + boxes[id * 6 + 3]) / 2, (boxes[id * 6 + 1] + boxes[id * 6 + 4]) / 2])) : null;
    await zoomTo(ids);
  }, [paintLinks, simSchedule, loadBoxes, zoomTo]);
  // 「대상만」: 다른 구조물과 지형을 빼고 이 대상만(기초·말뚝까지 보인다).
  const [onlyTarget, setOnlyTarget] = useState(false);
  const targetIds = useMemo(() => (onlyTarget ? [...paintLinks.values()].flat() : null), [onlyTarget, paintLinks]);
  const onlyAuto = useRef(false);
  const showOnly = (on: boolean) => { onlyAuto.current = false; setOnlyTarget(on); setTerrainOn(!on); viewerRef.current?.setTerrainVisible(!on); };
  /** 땅속 부재(기초·말뚝)를 고르느라 잠깐 「대상만」을 켰는가 — 고른 것을 풀거나 땅 위 부재로 가면 돌아간다. */
  const buriedView = (buried: boolean) => {
    if (buried ? onlyTarget : !onlyAuto.current) return;
    showOnly(buried);
    onlyAuto.current = buried;
    if (buried) setStatus('지중 부재이므로 지형과 다른 구조물을 일시적으로 숨겼습니다. 선택을 해제하면 다시 표시됩니다.');
  };
  const nothingPicked = !selection.length;
  useEffect(() => { if (nothingPicked && onlyAuto.current) { onlyAuto.current = false; setOnlyTarget(false); setTerrainOn(true); viewerRef.current?.setTerrainVisible(true); } }, [nothingPicked]);
  const showWork = (codes: string[], pick: boolean) => {
    const same = pick && sim45.selected.size === codes.length && codes.every(c => sim45.selected.has(c));
    const ids = same ? [] : [...new Set(codes.flatMap(c => [...(simLinks.get(c) ?? [])]))];
    if (pick) { fromDock.current = true; simSetSelected(new Set(same ? [] : codes)); setSelection(ids); }
    if (ids.length) { buriedView(pick && codes.every(c => partOf(simActName(c)) === 'foundation')); void zoomTo(ids, true, pick); }
    else if (!same) setStatus('이 작업에 연결된 부재가 모델에 없습니다. 「준비」의 BIM 연결 단계에서 연결하세요.');
  };
  // 다른 화면이 「산출서와 비교」를 열어 달라고 하면 공정표 창을 연다.
  const { checkAsk } = sim45, { mode: viewMode, setMode: setViewMode } = layout;
  const askedFor = useRef(0);
  useEffect(() => { if (slim && checkAsk && askedFor.current !== checkAsk) { askedFor.current = checkAsk; if (viewMode === 'view') setViewMode('gantt'); } }, [slim, checkAsk, viewMode, setViewMode]);
  const dockDrag = useRef<{ x: number; y: number; size: number } | null>(null);
  const dockSize = (d: { x: number; y: number; size: number }, e: { clientX: number; clientY: number }) => (layout.mode === 'side'
    ? Math.min(window.innerWidth * 0.65, Math.max(360, d.size + e.clientX - d.x)) : Math.min(window.innerHeight - 300, Math.max(150, d.size + d.y - e.clientY)));
  const strip = useBridgeStrip(slim && sim ? sim45.schedule : null);
  const showStrip = (on: boolean) => { setStripOn(on); remember(STRIP_KEY, on ? '1' : '0'); };
  // 간섭 보기와 같은 길(그리지 않고 고르지도 않는다). 대상이 바뀌면 그 대상으로.
  useEffect(() => { if (sim) viewerRef.current?.setGhost(targetIds, 'only'); }, [sim, targetIds, viewerReady, tree]);
  const stripShown = !!strip && stripOn && !!sim && viewing && (layout.mode === 'view' || layout.mode === 'side') && !!tree;
  // 다리 띠가 3D 아래쪽을 덮는 만큼 화면 가운데를 위로.
  useEffect(() => { if (slim && sim) viewerRef.current?.setBottomInset(stripShown ? document.querySelector<HTMLElement>('.sim-strip')?.offsetHeight ?? 0 : 0); }, [slim, sim, stripShown, viewerReady]);
  // 4D/5D 를 열면 대상 구조물로 맞춘다(통합모델 전체가 아니라 — D44): 부재 카드에서 온 작업이면 그 작업의 부재로 하고 골라 둔다.
  // 대상마다 한 번, 그 사이 사람이 화면을 움직였으면 두지 않는다.
  const framedFor = useRef<string | null>(null);
  const viewTouched = useRef(false);
  useEffect(() => { viewTouched.current = false; }, [simTarget?.key]);
  useEffect(() => {
    if (!sim || !simTarget || !simLinks.size || !viewing || framedFor.current === simTarget.key) return;
    framedFor.current = simTarget.key;
    const code = simTarget.focusCode, ids = code ? simLinks.get(code) : undefined;
    if (code && ids?.length) {
      // 아직 시작 전인 작업이면 그 부재가 숨어 있으므로 기준일을 작업 시작일로.
      const a = simActsByCode.get(code);
      if (a && phaseAt(a, simTime) === 'future') simSetTime(a.start);
      selectActivity(code, false);
      void zoomTo([...ids]);
    } else if (!viewTouched.current) void frameTarget();
  }, [frameTarget, sim, simTarget, simLinks, viewing, simActsByCode, simTime, simSetTime, selectActivity, zoomTo]);

  // Click (not drag) selects the object under the pointer — or, choosing where a walk starts, puts the person there;
  // double-click flies toward the clicked point.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let down: { x: number; y: number; t: number } | null = null;
    const onDown = (e: PointerEvent) => { if (e.button === 0) down = { x: e.clientX, y: e.clientY, t: performance.now() }; };
    const onUp = (e: PointerEvent) => {
      const start = down; down = null;
      if (viewerRef.current?.gizmoHeld) return; // the section gizmo was dragged or clicked
      if (!start || e.button !== 0 || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4 || performance.now() - start.t > 500) return;
      const rect = canvas.getBoundingClientRect();
      if (measuringRef.current) {
        const viewer = viewerRef.current;
        const hit = measurePoint(e.clientX - rect.left, e.clientY - rect.top);
        if (!viewer || !hit) { setStatus('측정: 모델 위를 클릭하세요.'); return; }
        const p = hit.p, z = viewer.sceneToModel(p[0], p[1], p[2])[2];
        const kind = measureKindRef.current, pts = measurePtsRef.current;
        // 면적: 첫 점 가까이(12px) 다시 누르면 닫는다.
        if (kind === 'area' && pts.length >= 3) {
          const first = viewer.sceneToScreen(pts[0].p[0], pts[0].p[1], pts[0].p[2]);
          if (first && Math.hypot(first.x - (e.clientX - rect.left), first.y - (e.clientY - rect.top)) < 12) { closeArea(); return; }
        }
        const next = [...pts, { p, z, id: hit.id }];
        const need = kind === 'distance' ? 2 : kind === 'angle' ? 3 : Infinity;
        if (next.length >= need) { setMeasures(m => [...m, { kind, pts: next.map(x => x.p), zs: next.map(x => x.z), axis: hit.axis }]); setMeasurePts([]); setMeasureHover(null); }
        else setMeasurePts(next);
        return;
      }
      if (placingRef.current) {
        if (!viewerRef.current?.startWalkAt(e.clientX - rect.left, e.clientY - rect.top)) setStatus('해당 위치에 보행 가능한 바닥면이 없습니다 — 모델 위를 클릭하세요.');
        return;
      }
      if (equipClicks.current?.(e.clientX - rect.left, e.clientY - rect.top)) return;
      const hit = viewerRef.current?.pick(e.clientX - rect.left, e.clientY - rect.top);
      const id = hit?.dbId || null, additive = e.ctrlKey || e.metaKey || e.shiftKey;
      setSelection(prev => choose(prev, id, additive));
      if (id || !additive) setRevealDb(id);
    };
    const onDouble = (e: MouseEvent) => {
      const viewer = viewerRef.current, rect = canvas.getBoundingClientRect();
      if (!viewer || viewer.walking || placingRef.current) return; // walking: the person stays where it stands
      const hit = viewer.pick(e.clientX - rect.left, e.clientY - rect.top);
      if (!hit) return;
      const eye = viewer.camera.position.clone().lerp(hit.point, 0.6);
      viewer.lookAt(eye, hit.point);
    };
    // 측정 중 마우스 아래 스냅 미리보기(80ms 마다, 끄는 중·버튼 누른 채로는 안 함).
    let hoverAt = 0, hoverTimer = 0;
    const onMove = (e: PointerEvent) => {
      if (!measuringRef.current || e.buttons) return;
      const run = () => {
        hoverAt = performance.now();
        const rect = canvas.getBoundingClientRect(), h = measurePoint(e.clientX - rect.left, e.clientY - rect.top);
        setMeasureHover(h ? { p: h.p, kind: h.kind } : null);
      };
      window.clearTimeout(hoverTimer);
      const wait = 80 - (performance.now() - hoverAt);
      if (wait <= 0) run(); else hoverTimer = window.setTimeout(run, wait);
    };
    const onLeave = () => { window.clearTimeout(hoverTimer); setMeasureHover(null); };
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
  }, [measurePoint]);

  // Keys, unless a dialog or a text field takes them (the search box clears itself on Escape): Escape stops choosing
  // where a walk starts, else clears the selection (up close there may be no empty spot left to click), H hides it, I shows only it, Shift+H shows
  // everything, Ctrl+Z undoes the last visibility change. Physical keys, so a Korean keyboard layout works too.
  const keyActions = useRef<{ hide: () => void; isolate: () => void; showAll: () => void; undo: () => void } | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented || e.repeat || dialogOpen()) return;
      const el = document.activeElement;
      const typing = el instanceof HTMLElement && (el.isContentEditable || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
        || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button'].includes(el.type)));
      const actions = keyActions.current;
      if (typing || !actions) return;
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === 'Enter' && measuringRef.current) { closeArea(); return; }
      if (e.key === 'Escape') {
        if (placingRef.current) setPlacing(false);
        else if (measurePtsRef.current.length) setMeasurePts([]);
        else if (measuringRef.current) setMeasuring(false);
        else setSelection(prev => (prev.length ? [] : prev));
      }
      else if (e.code === 'KeyZ' && mod && !e.shiftKey && !e.altKey) { e.preventDefault(); actions.undo(); }
      else if (mod || e.altKey) return;
      else if (e.code === 'KeyH') { if (e.shiftKey) actions.showAll(); else actions.hide(); }
      else if (e.code === 'KeyI' && !e.shiftKey) actions.isolate();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /**
   * The model's signed tile list from the server (the tree comes along; an older API answer without it is completed
   * from the model state), kept in this browser for opening again; null with the reason shown when there is none.
   */
  const fetchTiles = useCallback(async (f: PickedAccFile, scope: string, quiet = false): Promise<SignedTiles | null> => {
    const headers = await authHeaders();
    const urn = encodeURIComponent(f.accUrn ?? '');
    // The ACC project lets the server recognise the same file uploaded elsewhere and share its tiles.
    const project = f.accProjectId ? `&project=${encodeURIComponent(f.accProjectId)}` : '';
    const r = await fetch(`/api/aps-convert?urn=${urn}&${tilesQuery}${project}`, { headers });
    const tiles = await readApiJson<{ run?: string; urls?: Record<string, string>; builtAt?: string; expiresIn?: number; meta?: MetaInfo; error?: string; missing?: boolean }>(r);
    const ok = r.ok && !!tiles.urls?.['tileset.json'];
    if (!ok && quiet && tiles.missing) return null;
    let meta = tiles.meta, converted = false;
    if ((!ok && tiles.missing) || (ok && !meta)) {
      const state = await readApiJson<{ meta?: MetaInfo; tiles?: unknown[] }>(await fetch(`/api/aps-convert?urn=${urn}`, { headers }));
      meta ??= state.meta;
      converted = Array.isArray(state.tiles) && state.tiles.length > 0;
    }
    if (!ok || !tiles.urls) {
      if (tiles.missing) {
        setMissing({ file: f, converted });
        setStatus(converted ? `${f.name} · ${tilesName}이 아직 없습니다.` : `${f.name} · 아직 변환되지 않은 모델입니다.`);
      } else setStatus(tiles.error ?? `${tilesName}을 불러오지 못했습니다.`);
      return null;
    }
    const kept: SignedTiles = { run: tiles.run, builtAt: tiles.builtAt, urls: tiles.urls, meta, expiresAt: Date.now() + (tiles.expiresIn ?? 14400) * 1000, fetchedAt: Date.now() };
    // Kept only with the tree signed alongside (valid as long as the tiles); the model state's tree URL lasts 1 h.
    if (tiles.meta) void saveSignedTiles(scope, kept);
    return kept;
  }, [tilesQuery, tilesName]);

  /** Bumped per opened model: a list that arrives for an earlier one is dropped. */
  const openSeq = useRef(0);
  /** Opens a model; true once its tiles are shown. `quiet`: a model without tiles leaves the page as it was. */
  const openModel = useCallback(async (f: PickedAccFile, quiet = false): Promise<boolean> => {
    const viewer = viewerRef.current;
    if (!viewer) return false;
    if (!f.accUrn) { setStatus('이 파일은 아직 APS 파생(URN)이 없습니다.'); return false; }
    const seq = ++openSeq.current;
    const show = (t: SignedTiles) => {
      setSelection([]); setRevealDb(null); setVisibility(NO_HIDDEN); setHighlightIds(null);
      index.reset(); boxesRef.current = null;
      urlsRef.current = { ...t.urls };
      // Renewed 15 min before the URLs expire, so a long session keeps loading tiles.
      renewAt.current = { urn: f.accUrn!, at: Math.max(Date.now() + 60_000, t.expiresAt - 15 * 60_000) };
      if (startViewRef.current) { viewer.startView = startViewRef.current; startViewRef.current = null; }
      viewer.open(t.urls, (t.meta?.objects ?? 0) + 1);
      void index.open(f.accUrn!, t.meta);
      setStatus(project ? f.name : `${f.name} · 3D Tiles ${Object.keys(t.urls).length.toLocaleString()}개 파일${t.builtAt ? ` · 생성 ${t.builtAt.slice(0, 10)}` : ''}`);
    };
    setBusy(true); setStatus(`불러오는 중… ${f.name}`); if (!quiet) { setModelName(f.name); setMissing(null); }
    try {
      const { data } = await supabase.auth.getSession();
      const scope = `${data.session?.user.id ?? ''}|${tilesQuery}|${f.accUrn}`;
      // A list the project page's warm-up is fetching right now (warmModel.ts) is waited for, not signed again.
      const kept = (await pendingSignedTiles(scope)) ?? await readSignedTiles(scope);
      if (kept && kept.expiresAt - Date.now() > 30 * 60_000) {
        // Opened before in this browser: at once from the kept list, a fresh one behind it (a newer build replaces
        // the view; the same build only renews the URLs).
        setModelName(f.name); setMissing(null);
        show(kept);
        setBusy(false);
        // Signed moments ago (the warm-up's answer): nothing newer to ask for.
        if (kept.fetchedAt && Date.now() - kept.fetchedAt < 5 * 60_000) return true;
        void fetchTiles(f, scope, true).catch(() => null).then(fresh => {
          if (!fresh || seq !== openSeq.current) return;
          if (fresh.run !== kept.run) { show(fresh); setStatus(s => `${s} · 새로 생성된 타일로 변경했습니다`); return; }
          Object.assign(urlsRef.current ?? {}, fresh.urls);
          viewer.updateUrls(fresh.urls);
          renewAt.current = { urn: f.accUrn!, at: fresh.expiresAt - 15 * 60_000 };
        });
        return true;
      }
      const fresh = await fetchTiles(f, scope, quiet);
      if (!fresh || seq !== openSeq.current) return false;
      setSelection([]); setRevealDb(null); setVisibility(NO_HIDDEN); setHighlightIds(null);
      index.reset(); boxesRef.current = null; urlsRef.current = null;
      setModelName(f.name); setMissing(null);
      show(fresh);
      return true;
    } catch (e) { setStatus(`열기 실패: ${errMessage(e)}`); return false; }
    finally { if (seq === openSeq.current) setBusy(false); }
  }, [index, tilesQuery, fetchTiles, project]);

  // 통합모델(3D): the designated model opens by itself — the newest version that has tiles (a new version is shown
  // once its tiles are built), else the version the admin designated. Nothing to open here: onUnavailable.
  const unavailable = useRef(onUnavailable);
  unavailable.current = onUnavailable;
  const [pinnedNote, setPinnedNote] = useState('');
  useEffect(() => {
    if (!project || initError) return;
    let cancelled = false;
    void (async () => {
      // 현장 공유 홈뷰는 ACC 지정 조회와 함께 받아 둔다(열 때 시작 시점).
      const homeP = linkedViewRef.current ? Promise.resolve(null) : loadHomeView(projectId, scope);
      const acc = await getProjectAcc(projectId);
      if (cancelled) return;
      const clash = purpose === 'clash';
      const pinnedUrn = clash ? acc.acc_clash_urn : acc.acc_default_urn;
      const pinnedItem = clash ? acc.acc_clash_item_id : acc.acc_default_item_id;
      const pinnedName = clash ? acc.acc_clash_name : acc.acc_default_name;
      if (!acc.acc_project_id || !pinnedUrn) { unavailable.current?.(acc.acc_project_id ? 'no-model' : 'no-mapping'); return; }
      // ACC 버전 확인(≈4초)과 타일 열기(≈3초)를 차례로 하던 것을 함께: 지난번에 연 버전(처음이면 지정 버전)을 바로 열고,
      // 버전 목록이 오면 그보다 새 버전에 타일이 있을 때만 바꿔 연다(로딩 측정 12-08: 첫 화면 ≈12초 중 7초가 이 둘).
      const lastKey = `mir.viewer2.lastOpened:${projectId}:${scope}`;
      let last: string | null = null;
      try { last = localStorage.getItem(lastKey); } catch { /* private mode */ }
      const pinnedOnly: OpenCandidate[] = [{ urn: pinnedUrn, versionNumber: null }];
      const ordering: Promise<OpenCandidate[]> = pinnedItem
        ? accFetch({ action: 'versions', project: acc.acc_project_id, item: pinnedItem })
          .then(r => openOrder(pinnedUrn, r.versions ?? [], 5)).catch(() => pinnedOnly)
        : Promise.resolve(pinnedOnly);
      const file: PickedAccFile = { accProjectId: acc.acc_project_id, accItemId: pinnedItem ?? '', accUrn: null,
        name: pinnedName || (clash ? '간섭 모델' : '통합모델'), size: null, folderId: null, folderIds: [], folderNames: [] };
      startViewRef.current = linkedViewRef.current ?? await homeP;
      if (cancelled) return;
      linkedViewRef.current = null;
      const guess = last || pinnedUrn;
      let opened: string | null = (await openModel({ ...file, accUrn: guess }, true)) ? guess : null;
      if (cancelled) return;
      const order = await ordering;
      if (cancelled) return;
      // 이미 연 것보다 앞(새 버전)인 후보만, 아직 아무것도 못 열었으면 전부. 열린 것이 목록에 없으면(지정 바뀜) 전부.
      const at = opened ? order.findIndex(c => c.urn === opened) : -1;
      for (const c of at >= 0 ? order.slice(0, at) : order) {
        if (cancelled) return;
        if (await openModel({ ...file, accUrn: c.urn }, true)) { opened = c.urn; break; }
      }
      if (cancelled) return;
      if (opened) {
        const c = order.find(x => x.urn === opened) ?? { urn: opened, versionNumber: null };
        setPinnedNote(versionNote(c, order[0]));
        try { localStorage.setItem(lastKey, opened); } catch { /* private mode */ }
        return;
      }
      setStatus(''); unavailable.current?.('no-tiles');
    })().catch(e => { if (!cancelled) setStatus(`열기 실패: ${errMessage(e)}`); });
    return () => { cancelled = true; };
    // openModel changes with the model index; the designated model is opened once per page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, projectId, initError, purpose]);

  // Signed tile URLs last 9 h: renew them 15 min early so a long session keeps loading tiles (kept for reopening too).
  useEffect(() => {
    const timer = setInterval(async () => {
      const due = renewAt.current;
      if (!due || Date.now() < due.at) return;
      renewAt.current = null;
      try {
        const { data } = await supabase.auth.getSession();
        const r = await fetch(`/api/aps-convert?urn=${encodeURIComponent(due.urn)}&${tilesQuery}`, { headers: await authHeaders() });
        const next = await readApiJson<{ run?: string; urls?: Record<string, string>; builtAt?: string; expiresIn?: number; meta?: MetaInfo }>(r);
        if (!r.ok || !next.urls) throw new Error('renew');
        Object.assign(urlsRef.current ?? {}, next.urls);
        viewerRef.current?.updateUrls(next.urls);
        const expiresAt = Date.now() + (next.expiresIn ?? 14400) * 1000;
        renewAt.current = { urn: due.urn, at: expiresAt - 15 * 60_000 };
        if (next.meta) void saveSignedTiles(`${data.session?.user.id ?? ''}|${tilesQuery}|${due.urn}`, { run: next.run, builtAt: next.builtAt, urls: next.urls, meta: next.meta, expiresAt });
      } catch { renewAt.current = { urn: due.urn, at: Date.now() + 60_000 }; }
    }, 30_000);
    return () => clearInterval(timer);
  }, [tilesQuery]);

  // ── 이슈(통합모델(3D)): 핀·선택 객체에 이슈 만들기·위치 보기·뷰포인트 — 기존 뷰어와 같은 이슈 데이터 ──────────────
  const [issues, setIssues] = useState<Issue[]>([]);
  const [issueCats, setIssueCats] = useState<IssueCategory[]>([]);
  // global_id → dbId of the open model, and its object boxes (for the pins), resolved once the view has settled.
  const [anchors, setAnchors] = useState<ReadonlyMap<string, number>>(new Map());
  const [pinBoxes, setPinBoxes] = useState<Float32Array | null>(null);
  const [pinsOn, setPinsOn] = useState(!sim && !equip); // 4D 색·장비 위에서는 핀을 켤 때만
  const [popIssue, setPopIssue] = useState<Issue | null>(null);
  const [issueFormOpen, setIssueFormOpen] = useState(false);
  const reloadIssues = useCallback(() => { listIssues(projectId).then(setIssues).catch(() => {}); }, [projectId]);
  useEffect(() => {
    if (!full) return;
    reloadIssues();
    listIssueCategories(projectId).then(setIssueCats).catch(() => setIssueCats([]));
  }, [full, projectId, reloadIssues]);
  useEffect(() => { setAnchors(new Map()); setPinBoxes(null); setPopIssue(null); }, [tree]);
  const settled = !!stats && stats.settledMs !== null;
  const openIssues = useMemo(() => issues.filter(x => (x.status === 'open' || x.status === 'in_progress') && !!x.global_id && anchors.has(x.global_id)).length, [issues, anchors]);
  // 속성 조각은 첫 화면이 다 뜬 뒤에(느린 PC 에서는 길어도 6초 뒤) 읽는다. 미리 만든 작은 색인이 있으면 바로.
  const [treeWaited, setTreeWaited] = useState<object | null>(null);
  useEffect(() => { if (!tree) return; const t = setTimeout(() => setTreeWaited(tree), 6000); return () => clearTimeout(t); }, [tree]);
  const struct = useStructureTree({ start: structOn && (!!bimPick?.paint || (treeMode === 'structure' && treeOpen) || (slim && selection.length > 0)) && (index.fast || settled || treeWaited === tree), tree, load: index.quantities });
  const structure = structOn && treeMode === 'structure' ? struct.structure : null;
  const structHidden = useMemo(() => structure?.hiddenCounts(hiddenNodes) ?? null, [structure, hiddenNodes]);
  /** 트리에서 고른 묶음(그 선택이 그대로일 때만). */
  const [pickedGroups, setPickedGroups] = useState<{ of: readonly number[]; ids: readonly number[] } | null>(null);
  const groups = structure && pickedGroups?.of === selection ? pickedGroups.ids : null;
  /** 「속성」 검색의 「모두 선택」으로 고른 것(그 선택이 그대로일 때만). */
  const [pickedFind, setPickedFind] = useState<{ of: readonly number[]; find: { q: string; value: boolean } } | null>(null);
  const { ready: structureReady } = struct;
  const resolveSet = useCallback(async (s: ObjectSet) => {
    if (!tree) throw new Error('모델이 아직 열리지 않았습니다.');
    return resolveParts(s.parts, { tree, structure: structureReady, search: (q) => searchValuesKept(q, () => {}), findExternal: findExternalKept });
  }, [tree, structureReady, searchValuesKept, findExternalKept]);
  const setParts = async () => {
    const places = struct.structure && pickedGroups?.of === selection ? pickedGroups.ids.map(g => struct.structure!.path(g).map(x => struct.structure!.name(x))) : [];
    return tree ? partsOfSelection(selection, { places, find: pickedFind?.of === selection ? pickedFind.find : null }, tree, index.externalOf) : [];
  };
  const wantedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const it of issues) { if (it.global_id) ids.add(it.global_id); if (it.global_id_b) ids.add(it.global_id_b); }
    for (const x of [focusGlobalId, focusClashA, focusClashB]) if (x) ids.add(x);
    return [...ids].sort();
  }, [issues, focusGlobalId, focusClashA, focusClashB]);
  useEffect(() => {
    if (!full || !tree || !settled) return;
    const missingIds = wantedIds.filter(x => !anchors.has(x));
    if (!missingIds.length) return;
    let cancelled = false;
    void findExternalKept(missingIds).then(found => {
      if (cancelled || !found.size) return;
      setAnchors(prev => { const next = new Map(prev); for (const [x, id] of found) next.set(x, id); return next; });
    }).catch(() => {});
    void loadBoxes()?.then(b => { if (!cancelled) setPinBoxes(b); }).catch(() => {});
    return () => { cancelled = true; };
    // anchors only grows here; a model change clears it (above)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [full, tree, settled, wantedIds, index, loadBoxes]);

  // BIM 화면 지정 중에는 속성 창을 접어 화면을 넓힌다(모델 트리는 부재 고르기에 쓰므로 그대로)
  const bimPicking = !!bimPick;
  const bimLocating = !!bimPick?.locate;
  useEffect(() => { if (bimPicking) setPropsOpen(false); }, [bimPicking]);
  // 글에서 위치를 찾을 때는 모델 트리도 접어 그 구간을 넓게 본다(트리는 「모델 트리」로 다시 연다).
  // 이슈 핀(번호 붙은 빨간 핀)도 끈다 — 위험 번호(①②)와 헷갈리지 않게(「이슈 핀」으로 다시 켠다).
  useEffect(() => { if (bimLocating) { setTreeOpen(false); setPinsOn(false); } }, [bimLocating]);
  // 단면 상자(장면 좌표)를 켜고 단면 버튼도 켠 상태로 · 지형 켜고 끄기 — 위치 찾기·「3D에서 보기」가 쓴다.
  const showClip = useCallback((box: Box3) => {
    viewerRef.current?.sectionBox(box);
    setSection({ mode: 'box', axis: 2, gizmo: null });
  }, []);
  const setTerrain = useCallback((on: boolean) => { setTerrainOn(on); viewerRef.current?.setTerrainVisible(on); }, []);
  // 글에 적힌 작업 위치(state.bimPick.locate): 속성으로 그 구간을 찾아 고르고, 옆에서 맞추고, 위험 표시를 그린다(D44).
  const bimLocate = useBimLocate({
    locate: bimPick?.locate ?? null,
    ready: !!project && !!tree && settled && viewerReady,
    getViewer: () => viewerRef.current,
    loadColumns: (onProgress) => loadQuantities(onProgress),
    loadBoxes, expand,
    isExcluded: (id) => !!tree?.isExcluded(id),
    // 묶음 색으로 보여 줄 때는 선택 강조(파랑)가 색을 덮지 않게 고르지 않는다.
    select: (ids) => setSelection(bimPick?.paint ? [] : ids),
    setStatus, showClip, setTerrain,
    // 4D 작업 연결 부재(중복 파일 쪽은 뺀다)
    lookup: async (entries) => {
      const found = await lookupValues(entries);
      return tree?.excludedCount ? Object.fromEntries(Object.entries(found).map(([k, ids]) => [k, ids.filter((id) => !tree.isExcluded(id))])) : found;
    },
  });
  // 지정 막대(화면 아래)에 그 구간이 가리지 않게 막대 위쪽 가운데에 맞춘다(넓은 화면 — 좁은 화면은 아래 판 처리를 따른다).
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !bimPicking || narrowScreen()) return;
    const bar = document.querySelector<HTMLElement>('.bim-pick');
    viewer.setBottomInset(bar ? bar.offsetHeight + 24 : 0);
  }, [bimPicking, viewerReady, bimLocate.located, bimLocate.busy]);
  // 「3D에서 보기」: 저장된 부재(GlobalId)를 찾으면 한 번 선택(시점은 applyApsState 로 이미 맞춤) + 단면·지형·위험 표시
  const bimShown = useRef(false);
  useEffect(() => {
    if (!project || !tree || !settled || !bimShow || bimShown.current) return;
    bimShown.current = true;
    const viewer = viewerRef.current;
    if (viewer) restoreBimView(viewer, bimShow, showClip, setTerrain);
    if (!bimShowIds?.length) return;
    void findExternalKept(bimShowIds).then(found => {
      const ids = [...found.values()];
      if (ids.length) {
        setSelection(ids);
        setStatus(bimShow.place ? `작업 위치: ${bimShow.place} — 부재 ${ids.length}개${bimShow.marks?.length ? ` · 위험 표시 ${bimShow.marks.length}개` : ''}` : `연결된 부재 ${ids.length}개를 선택했습니다.`);
      }
    }).catch(() => {});
  }, [project, tree, settled, bimShow, bimShowIds, findExternalKept, showClip, setTerrain]);

  /** 위치 보기: the issue's object (both, for a clash issue) selected and in view. */
  const today = sim && simTime ? fmtDay(simTime) : todayISO(); // 4D 에서는 기준일의 상태(색과 같게)
  const cardShown = slim && !!tree && selection.length > 0 && !bimPick && !vpOpen && !equip;
  // 구조물 하나를 통째로 고르면 부재가 수만 개 — 카드 계산에는 같은 뜻의 적은 가지로.
  const cardSelection = useMemo(() => (tree && selection.length > 500 ? tree.compress(selection) : selection), [tree, selection]);
  const member = useMemberCard({ on: cardOn && (slim ? cardShown && !folded && memberTab !== 'props' : propsOpen && sideTab === 'card'), projectId, tree, selection: cardSelection, issues, today, lookupValues, findExternal: findExternalKept });
  // 카드 제목: 고른 것의 BIM 위치(구조물 › 부위 › 구간) — 묶음을 골랐으면 그 묶음까지.
  const places = slim ? struct.structure : structure;
  const placeOf = !places || !selection.length ? '' : groups ? groups.map(g => places.path(g).map(x => places.name(x)).join(' › ')).join(', ')
    : selection.length === 1 ? places.place(selection[0]) : '';
  // 새 배치의 부재 창 제목: 무엇인지 먼저(작업 이름이 하나면 그것, 아니면 자리의 끝), 자리 전체는 아랫줄.
  const ownName = tree && selection.length === 1 ? tree.name(selection[0]) : '';
  const cardWork = !groups && member.acts.length === 1 && !member.loading ? member.acts[0] : null, cardAct = cardWork?.name ?? '', cardSpot = placeOf.split(' › ').at(-1) || spotOf(cardWork?.where) || '';
  const cardTitle = !cardShown ? '' : (cardAct && cardSpot && !cardAct.includes(cardSpot) ? `${cardSpot} ${cardAct}` : cardAct) || (groups ? '' : spansTitle(member.acts)) || cardSpot || ownName || `부재 ${selection.length.toLocaleString()}개`;
  const cardSub = [placeOf || cardWork?.where || '', ownName].filter(x => x && x !== cardTitle).join(' · ');
  const focusIssue = useCallback((issue: Issue) => {
    const ids = [issue.global_id, issue.global_id_b].map(x => (x ? anchors.get(x) : undefined)).filter((x): x is number => x !== undefined);
    if (!ids.length) { setStatus('이 이슈의 객체를 현재 모델에서 찾지 못했습니다.'); return; }
    setSelection(ids); setRevealDb(ids[ids.length - 1]);
    void zoomTo(ids);
  }, [anchors, zoomTo]);

  // ?focusGlobalId= (협업·이슈 「위치 보기」): the object once it is found.
  const focusedLink = useRef('');
  useEffect(() => {
    if (!focusGlobalId || focusedLink.current === focusGlobalId) return;
    const id = anchors.get(focusGlobalId);
    if (id === undefined) return;
    focusedLink.current = focusGlobalId;
    setSelection([id]); setRevealDb(id);
    void zoomTo([id]);
  }, [focusGlobalId, anchors, zoomTo]);
  // A viewpoint saved in this engine (협업·이슈 「3D에서 열기」) is the start view of the designated model (above).

  /** The view now (camera + snapshot) saved as a viewpoint of the issue — best effort, like the Autodesk viewer. */
  const saveViewFor = useCallback(async (issueId: string, title: string | null): Promise<boolean> => {
    const viewer = viewerRef.current;
    if (!viewer) return false;
    try {
      const blob = await viewer.snapshot(640);
      const snapshot = await new Promise<string | null>(resolve => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
      const cameraState: MirViewState = { engine: 'mir', ...viewer.getView() };
      await addIssueViewpoint({ issueId, projectId, title, cameraState, snapshot, authorName });
      await logIssueEvent(issueId, projectId, 'viewpoint_add', title, authorName);
      return true;
    } catch { return false; }
  }, [projectId, authorName]);

  const submitIssue = useCallback(async (form: { title: string; category_id: string; type: Issue['type'] }) => {
    const dbId = selection.length === 1 ? selection[0] : null;
    if (dbId === null) return;
    try {
      const ext = await index.externalOf(dbId);
      if (!ext) { setStatus('이 객체의 고유 ID(GlobalId)를 찾지 못해 이슈를 묶을 수 없습니다.'); setIssueFormOpen(false); return; }
      const issueId = await createIssue(projectId, { title: form.title, type: form.type, category_id: form.category_id || null, priority: 'normal', global_id: ext }, authorName);
      setAnchors(prev => new Map(prev).set(ext, dbId));
      void loadBoxes()?.then(setPinBoxes).catch(() => {});
      const saved = await saveViewFor(issueId, form.title);
      reloadIssues();
      setIssueFormOpen(false);
      setStatus(saved ? `이슈를 등록했습니다: ${form.title} (현재 뷰 저장)` : `이슈를 등록했습니다: ${form.title}`);
    } catch (e) { setStatus(`이슈 생성 실패: ${errMessage(e)}`); }
  }, [selection, index, projectId, authorName, loadBoxes, saveViewFor, reloadIssues]);

  // 단면 → the viewer (its section object and gizmo).
  const sectionRef = useRef<Section | null>(null);
  /** 단면 상자 안내 전의 상태 줄(파일 이름 등) — 상자를 끄거나 평면으로 바꾸면 되돌린다. */
  const statusBeforeBox = useRef('');
  const selectionNow = useRef<readonly number[]>([]);
  useEffect(() => { selectionNow.current = selection; }, [selection]);
  useEffect(() => {
    const viewer = viewerRef.current, prev = sectionRef.current;
    sectionRef.current = section;
    if (section?.mode !== 'box') setStatus(s => (s.startsWith('단면 상자') ? statusBeforeBox.current : s));
    if (!viewer) return;
    if (!section) { viewer.sectionClear(); return; }
    if (section.mode === 'plane' && !prev) {
      // 처음 켤 때: 지금 보는 곳(화면 가운데, 보는 거리에 맞춘 크기) — 선택한 객체가 있으면 그 가운데·그 크기에 맞춰.
      // 구조물 가운데·공구 전체 크기 면은 화면 밖이거나 손잡이가 아주 작게 보였다(12-10).
      const focus = viewer.viewFocus();
      viewer.sectionPlane(section.axis, focus.point, focus.reach * 1.5);
      if (selectionNow.current.length) {
        const ids = expand(selectionNow.current), loading = loadBoxes();
        void loading?.then(boxes => {
          const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
          for (const id of ids) {
            if (id * 6 + 5 >= boxes.length || Number.isNaN(boxes[id * 6])) continue;
            for (let a = 0; a < 3; a++) { b[a] = Math.min(b[a], boxes[id * 6 + a]); b[a + 3] = Math.max(b[a + 3], boxes[id * 6 + 3 + a]); }
          }
          if (!b.every(Number.isFinite) || sectionRef.current?.mode !== 'plane') return;
          const sel = viewer.sceneBoxOf(b), size = sel.getSize(new Vector3());
          viewer.sectionPlane(sectionRef.current.axis, sel.getCenter(new Vector3()), Math.max(size.x, size.y, size.z) * 2 + 10);
        });
      }
    } else if (section.mode === 'plane' && (!prev || prev.mode !== 'plane' || prev.axis !== section.axis)) viewer.sectionPlane(section.axis);
    viewer.sectionGizmo(section.gizmo);
  }, [section]);
  useEffect(() => { setSection(null); }, [tree]);
  /** 단면 상자: 선택한 객체 둘레(1 m 여유), 선택이 없으면 지금 보는 곳 둘레(보는 거리에 맞춤). */
  const sectionBoxFit = useCallback(async () => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    let fitted = false;
    if (selection.length) {
      const loading = loadBoxes();
      const boxes = loading ? await loading : null;
      const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      if (boxes) for (const id of expand(selection)) {
        if (id * 6 + 5 >= boxes.length || Number.isNaN(boxes[id * 6])) continue;
        for (let a = 0; a < 3; a++) { box[a] = Math.min(box[a], boxes[id * 6 + a]); box[a + 3] = Math.max(box[a + 3], boxes[id * 6 + 3 + a]); }
      }
      if (box.every(Number.isFinite)) { viewer.sectionBox(viewer.sceneBoxOf(box, 1)); fitted = true; }
    }
    if (!fitted) viewer.sectionBox();
    setSection(v => ({ mode: 'box', axis: v?.axis ?? 2, gizmo: v?.gizmo && v.gizmo !== 'rotate' ? v.gizmo : 'scale' }));
    const note = fitted ? '단면 상자: 선택한 객체 범위(여유 1 m) — 손잡이로 크기·위치·방향 조절' : '단면 상자: 현재 시야 중심 범위 — 손잡이로 크기·위치·방향 조절';
    setStatus(s => { if (!s.startsWith('단면 상자')) statusBeforeBox.current = s; return note; });
  }, [loadBoxes, selection, expand]);
  const openMarkup = useCallback(async () => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const blob = await viewer.snapshot(1920).catch(() => null);
    if (!blob) { setStatus('화면을 캡처하지 못했습니다.'); return; }
    const url = await new Promise<string | null>(resolve => { const r = new FileReader(); r.onload = () => resolve(typeof r.result === 'string' ? r.result : null); r.onerror = () => resolve(null); r.readAsDataURL(blob); });
    if (url) setMarkupImage(url);
  }, []);

  // 분해: 켤 때의 회전 중심(모델 좌표)에서 객체를 상자 중심 방향으로 벌린다(0~100 → 0~2배).
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    if (explode === null) { viewer.setExplode(null, null, 0); explodeCentre.current = null; return; }
    const loading = loadBoxes();
    if (!loading) return;
    if (!explodeCentre.current) { const t = viewer.target; explodeCentre.current = viewer.sceneToModel(t.x, t.y, t.z); }
    const centre = explodeCentre.current;
    void loading.then(boxes => viewer.setExplode(boxes, centre, explode / 50)).catch(() => {});
    // loadBoxes is stable per model
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [explode]);
  const openMinimap = useCallback(async () => {
    const viewer = viewerRef.current, loading = loadBoxes();
    if (!viewer || !loading) { setStatus('모델을 연 뒤 미니맵을 볼 수 있습니다.'); return; }
    setMinimap({ boxes: await loading });
  }, [loadBoxes]);
  /** 간섭 결과 한 건: 두 부재를 선택해 보여 준다. */
  const showClash = useCallback((a: number, b: number) => {
    setSelection([]); setRevealDb(b);
    setClashView(v => ({ a, b, mode: v ? v.mode : 'ghost' }));
    void zoomTo([a, b]);
  }, [zoomTo]);
  useEffect(() => {
    const key = `${focusClashA}|${focusClashB}`;
    if (!focusClashA || focusedLink.current === key) return;
    const ids = [anchors.get(focusClashA), anchors.get(focusClashB)].filter((x): x is number => x !== undefined);
    if (!ids.length) return;
    focusedLink.current = key;
    // 두 부재를 간섭 보기로(A 초록·B 빨강, 나머지 반투명). 간섭 창은 그 이슈를 만든 결과·항목을 찾아 연다(focus).
    if (ids.length === 2) showClash(ids[0], ids[1]);
    else { setSelection(ids); setRevealDb(ids[ids.length - 1]); void zoomTo(ids); }
  }, [focusClashA, focusClashB, anchors, zoomTo, showClash]);
  /** 보고서용: 한 건을 비추고(바로, 애니메이션 없이) 타일이 다 들어온 뒤 한 장. */
  const captureClash = useCallback(async (a: number, b: number): Promise<string | null> => {
    const viewer = viewerRef.current;
    if (!viewer) return null;
    setSelection([]);
    setClashView(v => ({ a, b, mode: v && v.mode !== 'all' ? v.mode : 'ghost' }));
    await zoomTo([a, b], false);
    await viewer.settle(8000);
    const blob = await viewer.snapshot(900).catch(() => null);
    if (!blob) return null;
    return await new Promise<string | null>(resolve => { const r = new FileReader(); r.onload = () => resolve(typeof r.result === 'string' ? r.result : null); r.onerror = () => resolve(null); r.readAsDataURL(blob); });
  }, [zoomTo]);
  /** The file (top-level node under the model root) an object belongs to — 보고서의 「분야」. */
  const fileOf = useCallback((id: number): string => {
    if (!tree) return '';
    const path = tree.path(id);
    // The model root (the integrated file) is not a 분야: the node below it is.
    const top = path.length > 1 && tree.roots.includes(path[0]) ? path[1] : path[0];
    return top === undefined ? '' : tree.name(top);
  }, [tree]);
  const snapshotUrl = useCallback(async (): Promise<string | null> => {
    const viewer = viewerRef.current;
    if (!viewer) return null;
    const blob = await viewer.snapshot(960);
    return await new Promise<string | null>(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  }, []);
  // 공정·공사비 8단계: 2단계 자료에서 고른 BIM 모델을 연다(여기서 다른 파일을 고르면 공정·연결과 어긋남 — 사용자 11-02).
  // 여러 개면 첫 모델, 도구줄에서 그 대상의 모델 중에서만 바꾼다. 단계 시트가 닫혀 3D 를 볼 때 연다.
  const { targetModels } = sim45;
  const [simModelId, setSimModelId] = useState<string | null>(null);
  const simModel = sim ? targetModels.find(m => m.accItemId === simModelId) ?? targetModels[0] ?? null : null;
  // 관측점·이슈의 시점은 통합모델의 좌표다 — 4D/5D 가 연 모델이 그 통합모델일 때만 보이고 만들 수 있다.
  const [siteModel, setSiteModel] = useState<{ item: string | null; name: string | null } | null>(null);
  useEffect(() => {
    if (!sim || !slim) return;
    let alive = true;
    getProjectAcc(projectId).then(a => { if (alive) setSiteModel({ item: a.acc_default_item_id ?? null, name: a.acc_default_name ?? null }); }).catch(() => {});
    return () => { alive = false; };
  }, [sim, slim, projectId]);
  // (자료관리에 같은 이름으로 한 번 더 올린 통합모델도 같은 모델로 본다)
  const sameModel = project || (!!siteModel && !!simModel && (simModel.accItemId === siteModel.item || simModel.name === siteModel.name));
  const openedUrn = useRef<string | null>(null);
  useEffect(() => {
    if (!sim || !viewing || !viewerReady || !simModel?.urn || openedUrn.current === simModel.urn) return;
    openedUrn.current = simModel.urn;
    void openModel({ accProjectId: simModel.accProjectId, accItemId: simModel.accItemId, accUrn: simModel.urn, name: simModel.name,
      size: simModel.size, folderId: null, folderIds: [], folderNames: simModel.folderNames });
  }, [sim, viewing, viewerReady, simModel, openModel]);

  /** Project admins: build this model's tiles (Actions job, ≈10–20 min), then open it when the job succeeds. */
  const buildTiles = useCallback(async () => {
    if (!missing?.converted || job) return;
    setJob({ since: new Date().toISOString(), note: `${tilesName} 생성 요청 중…` });
    try {
      const r = await fetch(`/api/r2-motion?job=tiles3d&projectId=${encodeURIComponent(projectId)}`, {
        method: 'POST', headers: { 'content-type': 'application/json', ...(await authHeaders()) }, body: JSON.stringify({ urn: missing.file.accUrn, ...(variant ? { variant } : {}) }),
      });
      const result = await readApiJson<{ requestedAt?: string; error?: string }>(r);
      if (!r.ok) throw new Error(result.error ?? '요청 실패');
      setJob({ since: result.requestedAt ?? new Date().toISOString(), note: `${tilesName} 생성 중 · 모델 크기에 따라 수 분~수십 분 걸리며, 완료되면 자동으로 엽니다.` });
    } catch (e) { setJob(null); setStatus(`타일 생성 요청 실패: ${errMessage(e)}`); }
  }, [job, missing, projectId, variant, tilesName]);
  useEffect(() => {
    if (!job || !missing) return;
    const timer = setInterval(async () => {
      try {
        const r = await fetch(`/api/r2-motion?job=tiles3d&projectId=${encodeURIComponent(projectId)}&since=${encodeURIComponent(job.since)}`, { headers: await authHeaders() });
        const result = await readApiJson<{ state?: string; error?: string }>(r);
        if (!r.ok) throw new Error(result.error ?? '상태 조회 실패');
        if (result.state === 'success') { setJob(null); void openModel(missing.file); }
        else if (result.state === 'failed') { setJob(null); setStatus('타일 생성 실패 · 기존 모델 파일은 그대로입니다.'); }
      } catch { /* keep polling: a transient error must not drop the job */ }
    }, 20_000);
    return () => clearInterval(timer);
  }, [job, missing, openModel, projectId]);

  /** High-quality still of the current view (2× resolution, finer levels loaded first) saved as a PNG. */
  const capture = useCallback(async () => {
    const viewer = viewerRef.current;
    if (!viewer || capturing) return;
    setCapturing(true);
    setStatus('고화질 캡처: 세밀한 단계를 불러오는 중…');
    try {
      const blob = await viewer.capture({ onProgress: p => setStatus(`고화질 캡처: 세밀한 단계를 불러오는 중 ${p.seconds}초 · 남은 타일 ${p.loading}개`) });
      const d = new Date(), two = (n: number) => String(n).padStart(2, '0');
      const name = `${(modelName || '3D').replace(/\.[^.]+$/, '')}_${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.png`;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url; link.download = name; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setStatus(`고화질 캡처 저장: ${name}`);
    } catch (e) { setStatus(`고화질 캡처 실패: ${errMessage(e)}`); }
    finally { setCapturing(false); }
  }, [capturing, modelName]);

  /** A visibility change, remembered for 되돌리기 (an unchanged set is not a step). */
  const changeHidden = useCallback((next: (prev: ReadonlySet<number>) => ReadonlySet<number>) => setVisibility(v => {
    const hidden = next(v.hidden);
    return hidden === v.hidden ? v : { hidden, past: [...v.past.slice(-(UNDO_STEPS - 1)), v.hidden] };
  }), []);
  const toggleNode = useCallback((id: number, visible: boolean) => changeHidden(prev => {
    const next = new Set(prev);
    if (visible) { next.delete(id); if (tree) for (const d of tree.subtree(id)) next.delete(d); } else next.add(id);
    return next;
  }), [tree, changeHidden]);
  /** 숨기기: the selected objects join the hidden ones (and are no longer selected). */
  const hideSelection = useCallback(() => {
    if (!selection.length) return;
    changeHidden(prev => new Set([...prev, ...selection]));
    setSelection([]);
  }, [selection, changeHidden]);
  /** 선택만 보기: everything else hidden, the selection shown even if it was hidden. */
  /** 구조물 순 트리의 줄(묶음·부재) 숨기기·보이기·고르기. 많은 부재는 같은 뜻의 적은 가지로 줄여 둔다. */
  const toggleStructure = (id: number, visible: boolean) => {
    if (!tree || !structure) return;
    const ids = structure.members(id);
    changeHidden(prev => new Set(tree.compress(visible ? tree.revealIn(prev, ids) : [...prev, ...ids])));
  };
  const selectStructure = (id: number, additive: boolean) => {
    if (!structure) return;
    setRevealDb(null);
    if (!structure.isGroup(id)) { selectNode(id, false, additive); return; }
    const ids = structure.members(id), was = additive ? groups ?? [] : [];
    const drop = was.includes(id) ? new Set(ids) : null;
    const next = !additive ? ids : drop ? selection.filter(x => !drop.has(x)) : [...new Set([...selection, ...ids])];
    setSelection(next);
    setPickedGroups({ of: next, ids: drop ? was.filter(x => x !== id) : [...was, id] });
  };
  // 기성 현황도를 만들 때는 공정에 이어진 부재만 남기고 지형을 끈다(색이 묻히지 않게). 되돌리기·지형 단추로 다시 켤 수 있다.
  const picking = !!bimPick?.paint;
  useEffect(() => {
    if (!picking || !groupPaint?.all.length || !tree) return;
    changeHidden(() => new Set(tree.hideAllBut(groupPaint.all)));
    setTerrain(false);
  }, [picking, groupPaint, tree, changeHidden, setTerrain]);
  const captureStrips = async (onStep: (text: string) => void) => {
    const viewer = viewerRef.current, boxes = await loadBoxes();
    if (!viewer || !boxes || !groupPaint || !tree) throw new Error('3D 화면이 아직 준비되지 않았습니다.');
    const boxOf = (id: number) => { // 부재 상자(아래 형상까지)
      const u = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (const n of tree.subtree(id)) for (let a = 0; a < 3 && n * 6 + 5 < boxes.length; a++) { const lo = boxes[n * 6 + a], hi = boxes[n * 6 + 3 + a]; if (lo < u[a]) u[a] = lo; if (hi > u[a + 3]) u[a + 3] = hi; }
      return u;
    };
    const strips = planStrips(groupPaint.all.map((id) => ({ id, box: boxOf(id) })));
    if (!strips.length) throw new Error('부재의 위치를 읽지 못했습니다.');
    // 구간 제목: 그 토막에 든 교각·교대 번호(모델 속성에서). 속성을 아직 못 읽었으면 순번만.
    const place = (ids: number[]) => compactCodes(ids.flatMap((id) => codesIn(struct.structure?.place(id) ?? '').filter((c) => /^[AP]/.test(c))));
    return stripPicture(viewer, strips, (s, n) => `${strips.length > 1 ? `구간 ${n + 1}/${strips.length}  ` : ''}${place(s.ids)}`.trim() || '전체', (n, all) => onStep(`캡처 중 ${n}/${all}…`));
  };
  const isolateSelection = useCallback(() => {
    if (tree && selection.length) changeHidden(() => new Set(tree.hideAllBut(selection)));
  }, [tree, selection, changeHidden]);
  const showAll = useCallback(() => changeHidden(prev => (prev.size ? new Set() : prev)), [changeHidden]);
  const undoVisibility = useCallback(() => setVisibility(v => (v.past.length ? { hidden: v.past[v.past.length - 1], past: v.past.slice(0, -1) } : v)), []);
  keyActions.current = { hide: hideSelection, isolate: isolateSelection, showAll, undo: undoVisibility };
  const selectNode = useCallback((id: number, zoom: boolean, additive = false) => {
    setSelection(prev => choose(prev, id, additive));
    if (zoom) void zoomTo([id]);
  }, [zoomTo]);
  const selectMany = useCallback((ids: number[], additive: boolean, find?: { q: string; value: boolean }) => {
    setSelection(prev => (additive ? [...new Set([...prev, ...ids])] : ids));
    setPickedFind(find && !additive ? { of: ids, find } : null);
  }, []);

  /** 층 하나만 보이기(나머지 숨김 — 되돌리기·모두 보이기로 복원). */
  const isolateLevel = useCallback(async (value: string) => {
    const ids = await index.levelObjects(value);
    if (tree && ids.length) changeHidden(() => new Set(tree.hideAllBut(ids)));
  }, [index, tree, changeHidden]);

  const statsText = stats && [
    `${PROFILES[stats.tier].label} · 오차 ${stats.errorTarget}px`,
    `${stats.fps}fps · 드로콜 ${stats.drawCalls} · 삼각형 ${stats.triangles.toLocaleString()}`,
    `타일 표시 ${stats.tilesVisible} · 로드 ${stats.tilesLoaded} · 다운로드 ${stats.downloading} · 해석 ${stats.parsing}${stats.failed ? ` · 실패 ${stats.failed}` : ''}`,
    `캐시 ${stats.cacheMB}MB (화면 ${stats.usedMB}MB)${stats.cacheHits ? ` · 저장본 ${stats.cacheHits}` : ''}${stats.prefetched ? ` · 미리 받음 ${stats.prefetched} (${stats.prefetchedMB}MB)` : ''}${stats.heapMB !== null ? ` · 힙 ${stats.heapMB}MB` : ''}`,
    stats.firstFrameMs !== null ? `첫 화면 ${(stats.firstFrameMs / 1000).toFixed(1)}s${stats.settledMs !== null ? ` · 안정 ${(stats.settledMs / 1000).toFixed(1)}s` : ''}` : '',
    // 다른 기기의 사진 한 장으로 원인을 가르려고: 그래픽 칩, 그리는 크기(실제 화소), 가장자리 다듬기(MSAA).
    `${stats.gpu || '그래픽 장치 미확인'} · ${stats.drawWidth}×${stats.drawHeight}${stats.msaa ? ' · MSAA' : ''}`,
  ].filter(Boolean).join(' · ');
  const statsShort = stats && `${PROFILES[stats.tier].label} · ${stats.errorTarget}px · ${stats.fps}fps · 삼각형 ${stats.triangles.toLocaleString()}`;

  // 도구 단추 — 예전 배치(여러 줄)와 새 배치(한 줄 + 더보기)가 같은 것을 쓴다.
  const tXer = (
    <button className="btn btn--sm" onClick={() => sim45.downloadXer(sim45.sourceEncoding ?? 'cp949')}
      title={`P6 에서 수정할 수 있게 XER 로 내려받기 (${sim45.sourceEncoding === 'utf-8' ? 'UTF-8' : 'CP949'} — 연 파일과 같은 인코딩)`}>
      <UiIcon name="download" size={14} /> XER{slim && ' 내려받기'}
    </button>
  );
  const tModel = (
    <label className="threed-test2__tier" title="2단계 자료에서 선택한 모델(4D 화면 모델·BIM 모델) 중에서 변경">
      모델
      <select value={simModel?.accItemId ?? ''} disabled={busy || !!initError} onChange={e => setSimModelId(e.target.value)}>
        {targetModels.map(m => <option key={m.accItemId} value={m.accItemId}>{m.name}</option>)}
      </select>
    </label>
  );
  const tOpen = (
    <button className="btn btn--sm btn--primary" onClick={() => setPickerOpen(true)} disabled={busy || !!initError} aria-label="ACC에서 열기">
      <UiIcon name="folder" size={14} /> <span className="threed-test__wide">ACC에서 </span>열기
    </button>
  );
  const tFit = (
    <button className="btn btn--sm" onClick={() => viewerRef.current?.frameAll()} disabled={!modelName}>전체 맞춤</button>
  );
  const tTerrain = (
    <button className={`btn btn--sm${terrainOn ? ' btn--primary' : ''}`} disabled={!modelName} title="지형(항공사진) 표시"
      onClick={() => { const next = !terrainOn; setTerrainOn(next); viewerRef.current?.setTerrainVisible(next); }}>지형</button>
  );
  const tWalk = (
    <button className={`btn btn--sm${walk || placing ? ' btn--primary' : ''}`} aria-pressed={!!walk || placing} disabled={!modelName}
      title="보행 모드: 시작 위치를 클릭한 뒤 눈높이로 보행 — W·A·S·D(방향키) 이동, Shift 달리기, Space 점프, 드래그로 둘러보기, 휠로 속도. 중력·충돌(보이는 객체에 막힘, 숨긴 객체는 통과)"
      onClick={() => { if (walk) viewerRef.current?.setWalk(false); else { if (!placing) takeClicks('walk'); setPlacing(p => !p); } }}>보행</button>
  );
  const tCapture = (
    <button className="btn btn--sm" disabled={!modelName || capturing} onClick={() => void capture()} aria-label="고화질 캡처"
      title="현재 화면을 2배 해상도로, 멀리 있는 부분까지 세밀한 단계를 불러온 뒤 PNG 로 저장">{capturing ? '캡처 중…' : slim ? '캡처' : '고화질 캡처'}</button>
  );
  const tSettings = (
    <>
      <label className="threed-test2__tier" title="기기 등급: 화면 오차(px)와 메모리 상한을 정합니다">
        기기
        <select value={tier} onChange={e => {
          const value = e.target.value as DeviceTier | 'auto';
          setTier(value);
          const viewer = viewerRef.current;
          viewer?.setTier(value === 'auto' ? viewer.detectedTier : value);
          try { if (value === 'auto') localStorage.removeItem(TIER_KEY); else localStorage.setItem(TIER_KEY, value); } catch { /* private mode */ }
        }}>
          <option value="auto">자동{stats ? ` (${PROFILES[stats.tier].label})` : ''}</option>
          <option value="high">{PROFILES.high.label}</option>
          <option value="pc">{PROFILES.pc.label}</option>
          <option value="mobile">{PROFILES.mobile.label}</option>
        </select>
      </label>
      <label className="threed-test2__tier" title="화질: 높을수록 멀리 있는 부분도 세밀한 단계로 그리고 메모리를 더 사용합니다">
        화질
        <select value={quality} onChange={e => {
          const value = e.target.value as Quality;
          setQuality(value);
          viewerRef.current?.setQuality(value);
          try { localStorage.setItem(QUALITY_KEY, value); } catch { /* private mode */ }
        }}>
          {(Object.keys(QUALITIES) as Quality[]).map(q => <option key={q} value={q}>{QUALITIES[q].label}</option>)}
        </select>
      </label>
      <button className={`btn btn--sm${outlines ? ' btn--primary' : ''}`} aria-pressed={outlines}
        title="객체 간 경계선: 인접하거나 겹친 동일 색상 구조물을 구분합니다"
        onClick={() => { const next = !outlines; setOutlines(next); viewerRef.current?.setOutlines(next); remember(OUTLINE_KEY, next ? '1' : '0'); }}>외곽선</button>
      <label className="threed-test2__tier" title="색 구분: 파일별 또는 분류(Revit 범주·도면층)별로 색상을 적용합니다">
        색
        <select value={colorMode} onChange={e => { const m = e.target.value as ColorMode; setColorMode(m); remember(COLOR_KEY, m); }}>
          {(Object.keys(COLOR_MODES) as ColorMode[]).map(m => <option key={m} value={m}>{COLOR_MODES[m]}</option>)}
        </select>
      </label>
      <label className="threed-test2__tier" title="화면 오른쪽 아래에 그리기 속도·타일 수를 표시합니다">
        <input type="checkbox" checked={statsShown} onChange={e => { setStatsShown(e.target.checked); remember(STATS_KEY, e.target.checked ? '1' : '0'); }} />
        성능 표시
      </label>
      {benchOn && (
        <button className="btn btn--sm" disabled={!modelName || !settled} title="지정 경로를 20초간 이동하며 이 PC 의 화면 표시 속도(fps)를 측정·기록합니다 — 3D 시험(신엔진)에서도 같은 경로로 측정하여 비교할 수 있습니다"
          onClick={() => { setBenchOpen(true); for (const d of [settingsRef.current, toolsRef.current]) if (d) d.open = false; }}>성능 측정</button>
      )}
    </>
  );
  const tViews = (
    <button className={`btn btn--sm${vpOpen ? ' btn--primary' : ''}`} aria-pressed={vpOpen} disabled={!modelName} onClick={() => setVpOpen(v => !v)}
      title="홈뷰(초기 시점)·관측점(저장 시점) 저장·이동">시점</button>
  );
  const tMeasure = (
    <button className={`btn btn--sm${measuring ? ' btn--primary' : ''}`} aria-pressed={measuring} disabled={!modelName}
      onClick={() => { if (!measuring) takeClicks('measure'); setMeasuring(v => !v); setMeasurePts([]); }} title="측정: 거리(두 점)·각도(세 점)·면적(여러 점) — 모델을 클릭 (Esc로 종료)">측정</button>
  );
  const tSection = (
    <button className={`btn btn--sm${section ? ' btn--primary' : ''}`} aria-pressed={!!section} disabled={!modelName}
      onClick={() => setSection(v => (v ? null : { mode: 'plane', axis: 2, gizmo: 'translate' }))}
      title="단면: 평면이나 상자로 잘라 안쪽 보기 — 손잡이로 이동·회전·크기 조절">단면</button>
  );
  const tMarkup = (
    <button className="btn btn--sm" disabled={!modelName} onClick={() => void openMarkup()} title="마크업: 현재 화면에 화살표·글자를 그려 PNG 로 저장">마크업</button>
  );
  const tMore = (
    <>
      <button type="button" className={`btn btn--sm${zoomBox ? ' btn--primary' : ''}`}
        onClick={() => { if (!zoomBox) takeClicks('zoom'); setZoomBox(v => !v); if (toolsRef.current) toolsRef.current.open = false; }} title="드래그한 사각형 영역으로 확대">영역 줌</button>
      <button type="button" className={`btn btn--sm${explode !== null ? ' btn--primary' : ''}`}
        onClick={() => { setExplode(v => (v === null ? 30 : null)); if (toolsRef.current) toolsRef.current.open = false; }} title="현재 회전 중심을 기준으로 객체를 분해해 표시">분해</button>
      <button type="button" className={`btn btn--sm${levelsOpen ? ' btn--primary' : ''}`}
        onClick={() => { setLevelsOpen(v => !v); if (toolsRef.current) toolsRef.current.open = false; }} title="층(레벨) 속성별로 해당 층만 표시">층 필터</button>
      <button type="button" className={`btn btn--sm${minimap ? ' btn--primary' : ''}`}
        onClick={() => { if (minimap) setMinimap(null); else void openMinimap(); if (toolsRef.current) toolsRef.current.open = false; }} title="평면 배치와 카메라 위치(클릭하면 이동)">미니맵</button>
    </>
  );
  /** 마크업은 찍어 둔 화면 위에 그리는 중이라, 그동안 다른 도구는 막고 알린다(닫으면 다시 쓸 수 있음). */
  const guardMarkup = (e: React.MouseEvent) => {
    if (!markupImage || !(e.target as HTMLElement).closest('button, summary')) return;
    e.preventDefault(); e.stopPropagation();
    toast('마크업 사용 중입니다. 「PNG 저장」 또는 「닫기」로 마크업을 완료한 뒤 다른 도구에서 입력하세요.', 'warning');
  };
  // 새 배치의 한 줄 막대: 배치 단추 · 자주 쓰는 도구 · 더보기.
  const slimTools = slim && (
    <div className="view-tools" onClickCapture={guardMarkup}>
      {sim && (
        <span className="mir-seg" role="group" aria-label="배치">
          {VIEW_MODES.filter(m => m.key !== 'side' || layout.canSide).map(m => (
            <button key={m.key} type="button" className={`btn btn--sm${layout.mode === m.key ? ' btn--primary' : ''}`} aria-pressed={layout.mode === m.key} title={m.title} onClick={() => layout.setMode(m.key)}>{m.label}</button>
          ))}
        </span>
      )}
      <div className="spacer" />
      {sim ? (
        <>
          <button className="btn btn--sm" disabled={!modelName || !simLinks.size} title="대상 구조물 전체를 한 화면에 맞춥니다 — A1 교대 측에서 종단 방향으로 표시" onClick={() => void frameTarget()}>대상 구조물 맞춤</button>
          <button className={`btn btn--sm${onlyTarget ? ' btn--primary' : ''}`} aria-pressed={onlyTarget} disabled={!modelName || !simLinks.size}
            title="다른 구조물과 지형을 숨기고 대상 구조물만 표시합니다 — 기초·말뚝 포함" onClick={() => showOnly(!onlyTarget)}>대상 구조물만</button>
        </>
      ) : tFit}
      {tSection}{tMeasure}{sameModel && tViews}{variant === 'svf' && tWalk}{tCapture}
      <details className="threed-test2__settings view-more" ref={toolsRef}>
        <summary className="btn btn--sm" title="마크업·분해·미니맵·지형, 화질·색, 파일">더보기</summary>
        <div className="threed-test2__settings-pop">
          <section aria-label="도구"><h4>도구</h4><div className="view-more__row">{sim && tFit}{tMarkup}{modelName && tMore}{tTerrain}</div></section>
          {sim && (
            <section aria-label="4D"><h4>4D</h4>
              <label className="threed-test2__tier" title="3D 객체를 기준일 시공 상태별 색상으로 표시합니다(연결된 객체만)"><input type="checkbox" checked={simFourD} onChange={e => sim45.setFourD(e.target.checked)} /> 시공 상태 색상 표시</label>
              <label className="threed-test2__tier" title="미착수 작업의 객체: 숨김 또는 회색"><input type="checkbox" checked={simHideFuture} disabled={!simFourD} onChange={e => sim45.setHideFuture(e.target.checked)} /> 미시공 숨김</label>
              {strip && <label className="threed-test2__tier" title="교량 전체의 시공 상태를 측면으로 표시한 현황도 — 색상은 3D와 같으며, 클릭하면 해당 부재로 이동합니다"><input type="checkbox" checked={stripOn} onChange={e => showStrip(e.target.checked)} /> 교량 시공현황도</label>}
            </section>
          )}
          <section aria-label="보기"><h4>보기</h4>{tSettings}</section>
          <section aria-label="파일"><h4>파일</h4><div className="view-more__row">{sim ? <>{targetModels.length > 1 && tModel}{sim45.schedule && tXer}</> : tOpen}</div></section>
        </div>
      </details>
    </div>
  );

  return (
    <div className={`threed-test threed-test--v2${project ? ' threed-test--project' : ''}${sim ? ' threed-test--sim' : ''}${slim ? ` threed-test--slim is-${sim ? layout.mode : 'view'}` : ''}`}>
      {!project && !sim && <div className="threed-test__note">
        <UiIcon name="cube" size={16} />
        <span>
          {variant === 'svf' ? (
            <>
              <strong>3D뷰 (신규 테스트 3차)</strong> — 2차 화면과 같은 엔진에서, 가장 세밀한(원본) 단계의 좌표를 모델의
              <strong> SVF 원본 좌표</strong>로 바꾼 시험판입니다(기존 2~20cm 격자 → 1mm 이하). 가까이서 울퉁불퉁하던 면을 2차 화면과 비교해 보세요.
            </>
          ) : (
            <>
              <strong>3D뷰 (신규 테스트 2차)</strong> — 엔진 <strong>three.js + 3D Tiles</strong>(표준 계층형 타일, 화면 크기 기반 단계 선택).
              기존 화면과 같은 모델을 비교하는 시제품입니다. 기기 등급에 따라 그리는 양을 자동으로 조절합니다.
            </>
          )}
        </span>
      </div>}
      <div className="threed-test__viewer">
        {/* 공정·공사비: 단계 바 + 단계 시트(D30). 시트는 3D 위에 펼쳐지고, 4D/5D 단계에서 접힌다. */}
        {sim && <Sim45dSetup projectId={projectId} canEdit={canEdit} sim={sim45} tools={slimTools || undefined} />}
        {slim && !sim && (
          <div className="viewer-bar view-bar">
            <strong className="view-bar__name" title={[modelName, pinnedNote].filter(Boolean).join('\n')}>{modelName || (busy ? '통합모델을 여는 중…' : '통합모델')}</strong>
            {pinnedNote && <span className="muted view-bar__note">{pinnedNote}</span>}
            {!modelName && !busy && tOpen}
            {slimTools}
          </div>
        )}
        {!slim && <div className="viewer-bar threed-test__bar">
          {/* The tools: in line on wide screens, one scrolling row on phones (status on its own line below). */}
          <div className="threed-test__tools" onClickCapture={guardMarkup}>
          {/* 공정표는 단계 시트가 확정 공정표를 자동으로 연다(다른 XER 열기·닫기 없음 — 사용자 11-02). */}
          {sim && sim45.schedule && (
            <span className="sim-toolbar" role="group" aria-label="공정표">
              {tXer}
              <span className="sim-toolbar__name" title={sim45.fileName}>{sim45.schedule.projectName}</span>
            </span>
          )}
          {sim ? targetModels.length > 1 && tModel : tOpen}
          {tFit}
          <button className="btn btn--sm" onClick={() => selection.length && void zoomTo([...selection])} disabled={!selection.length}
            title="선택한 객체로 확대 (Ctrl+클릭으로 여러 개 선택 · 해제: 빈 곳 클릭 또는 Esc)">선택 확대</button>
          {tTerrain}
          {variant === 'svf' && tWalk}
          {tCapture}
          {/* Picture settings in one drop-down (기기·화질·외곽선·색, 성능 표시). */}
          <details className="threed-test2__settings" ref={settingsRef}>
            <summary className="btn btn--sm" title="보기 설정: 기기 등급·화질·외곽선·색 구분·성능 표시">보기 설정</summary>
            <div className="threed-test2__settings-pop">
              {tSettings}
            </div>
          </details>
          {tree && (
            <>
              <button className={`btn btn--sm${treeOpen ? ' btn--primary' : ''}`} onClick={() => { setTreeOpen(o => !o); if (narrowScreen()) setPropsOpen(false); }}>모델 트리</button>
              <button className={`btn btn--sm${propsOpen ? ' btn--primary' : ''}`} onClick={() => { setPropsOpen(o => !o); if (narrowScreen()) setTreeOpen(false); }}>속성</button>
            </>
          )}
          {project && tree && purpose === 'clash' && (
            <button className={`btn btn--sm${clashOpen ? ' btn--primary' : ''}`} aria-pressed={clashOpen} onClick={() => setClashOpen(v => !v)}
              title="간섭검토 창 열기/닫기">간섭검토</button>
          )}
          {project && tree && (
            <>
              <button className={`btn btn--sm${pinsOn ? ' btn--primary' : ''}`} aria-pressed={pinsOn} onClick={() => setPinsOn(v => !v)}
                title="이슈 핀 표시/숨김 (객체에 묶인 이슈 — 빨강 미해결·초록 해결)">이슈 핀</button>
              {canEdit && (
                <button className="btn btn--sm" disabled={selection.length !== 1} onClick={() => setIssueFormOpen(true)}
                  title={selection.length === 1 ? '선택한 객체 위치에 이슈 등록 (현재 화면이 뷰포인트로 저장됨)' : '객체를 하나 선택하면 해당 위치에 이슈를 등록할 수 있습니다'}>＋ 이슈</button>
              )}
            </>
          )}
          {project && modelName && (
            <>
              {tViews}
              {tMeasure}
              {tSection}
              {tMarkup}
              <details className="threed-test2__settings" ref={toolsRef}>
                <summary className="btn btn--sm" title="영역 줌·분해·층 필터·미니맵">도구</summary>
                <div className="threed-test2__settings-pop">
                  {tMore}
                </div>
              </details>
            </>
          )}
          </div>
          {index.note && <span className="muted threed-test__model">{index.note}</span>}
          <div className="spacer" />
          {status && <span className="muted threed-test2__status" title={pinnedNote ? `${status} · ${pinnedNote}` : status}>{status}{pinnedNote && ` · ${pinnedNote}`}</span>}
        </div>}
        <div className={`threed-test__viewport${placing ? ' threed-test2__placing' : ''}`}>
          <canvas ref={canvasRef} className="threed-test__canvas" onPointerDownCapture={() => { viewTouched.current = true; }} onWheelCapture={() => { viewTouched.current = true; }} />
          {bimPick && (
            <BimPickBar pick={bimPick} getViewer={() => viewerRef.current} selection={groupPaint ? groupPaint.focus : selection} busy={!!bimPick.paint && !groupPaint} capture={groupPaint ? captureStrips : undefined}
              externalOf={index.externalOf} nameOf={(id) => tree?.name(id) ?? ''}
              located={bimLocate.located} locating={bimLocate.busy} missed={bimLocate.missed} onAlt={bimLocate.chooseAlt} />
          )}
          {missing && (
            <div className="threed-test__empty">
              <UiIcon name="cube" size={40} />
              {missing.converted ? (
                <>
                  <p><strong>{missing.file.name}</strong> 은(는) {tilesName}이 아직 없습니다.</p>
                  {variant && sim ? <>
                  <p className="threed-test__empty-sub">2단계에서 선택한 모델로 화면용 타일을 한 번 만들면 이후에는 바로 열립니다(모델 크기에 따라 수 분~수십 분).</p>
                  {job ? <p className="threed-test__empty-sub">{job.note}</p>
                    : canManage ? <button className="btn btn--primary btn--sm" onClick={() => void buildTiles()}>3D 타일 생성</button>
                      : <p className="threed-test__empty-sub">프로젝트 관리자가 이 화면에서 생성할 수 있습니다.</p>}
                  </> : variant ? <p className="threed-test__empty-sub">{project ? '자체 엔진용 타일은 관리자가 모델 변환 작업(GitHub Actions)으로 만듭니다.' : '3차 화면은 시험판이라 시험 타일을 만든 모델만 열립니다(GitHub Actions에서 생성).'}</p> : <>
                  <p className="threed-test__empty-sub">2차 화면은 시제품이라 타일을 만든 모델만 열립니다. 변환된 모델로부터 만들며 보통 10~20분 걸립니다.</p>
                  {job ? <p className="threed-test__empty-sub">{job.note}</p>
                    : canManage ? <button className="btn btn--primary btn--sm" onClick={() => void buildTiles()}>2차 타일 생성</button>
                      : <p className="threed-test__empty-sub">프로젝트 관리자가 이 화면에서 생성할 수 있습니다.</p>}
                  </>}
                </>
              ) : (
                <>
                  <p><strong>{missing.file.name}</strong> 은(는) 아직 3D 화면용으로 준비되지 않은 모델입니다.</p>
                  {sim
                    ? <p className="threed-test__empty-sub">준비(변환 → 속성 색인 → 화면용 타일)는 프로젝트 관리자가 요청합니다. 그 전에는 2단계 「자료」의 BIM 모델 항목에 3D 화면이 준비된 모델(예: 현장 통합 모델)을 함께 선택하면 여기서 그 모델로 볼 수 있습니다.</p>
                    : <p className="threed-test__empty-sub">먼저 「3D뷰 (신규 테스트)」에서 이 모델을 열어 변환한 뒤, 여기서 2차 타일을 만들 수 있습니다.</p>}
                </>
              )}
            </div>
          )}
          {initError && (
            <div className="threed-test__empty">
              <h3>3D 화면을 시작하지 못했습니다</h3>
              <p>{initError}</p>
            </div>
          )}
          {!modelName && !initError && (
            <div className="threed-test__empty">
              <UiIcon name="cube" size={40} />
              {sim ? (
                <>
                  <p>{targetModels.length ? '대상 모델을 여는 중…' : '2단계 「자료」의 BIM 모델 항목에서 모델을 선택하면 여기서 그 모델이 열립니다.'}</p>
                  <p className="threed-test__empty-sub">4D 는 확정 공정표의 작업 상태에 따라 모델에 색상을 표시합니다 — 객체는 6단계 연결과 모델의 IPS 코드로 검색합니다.</p>
                </>
              ) : project
                ? <p>{busy ? '통합모델을 여는 중…' : <>상단 <em>ACC에서 열기</em>로 모델을 여세요. (자체 엔진용 타일이 만들어진 모델만 열립니다)</>}</p>
                : <p>상단 <em>ACC에서 열기</em>로 모델을 여세요. ({variant ? '3차 화면 타일을 만든 모델만 열립니다' : '2차 엔진용 타일이 생성된 모델만 열립니다'})</p>}
            </div>
          )}
          {slim && tree && <ModelRail open={railOpen} show={['tree', ...(setsOn ? ['sets' as const] : []), 'find', ...(sameModel ? ['issues' as const] : [])]} issues={openIssues} onToggle={toggleRail} />}
          {slim && tree && leftExtra && (
            <aside className="threed-test__panel threed-test__panel--left" aria-label={leftExtra === 'find' ? '부재 찾기' : '이슈'}>
              <div className="threed-test__panel-h">
                <strong>{leftExtra === 'find' ? '부재 찾기' : '이슈'}</strong>
                <div className="spacer" />
                <button type="button" className="ic-only" onClick={() => setLeftExtra(null)} aria-label="창 닫기">✕</button>
              </div>
              {leftExtra === 'find' ? (
                <PropertyPanel part="search" tree={tree} selected={selection.length === 1 ? selection[0] : null} selection={selection}
                  loadProps={index.loadProps} searchValues={searchValuesKept}
                  onSelect={(id, zoom, additive) => { setRevealDb(id); selectNode(id, zoom, !!additive); }} onSelectMany={selectMany}
                  onZoom={ids => void zoomTo(ids)} onHighlight={setHighlightIds} />
              ) : (
                <IssueListPanel issues={issues} anchors={anchors} pinsOn={pinsOn} onPins={setPinsOn} onPick={it => { focusIssue(it); setPopIssue(it); }}
                  onNew={canEdit && selection.length === 1 ? () => setIssueFormOpen(true) : undefined}
                  newHint={!canEdit ? '보기 권한만 있어 이슈를 등록할 수 없습니다' : selection.length === 1 ? '선택한 부재 위치에 이슈 등록(현재 화면이 함께 저장됨)' : '부재를 하나 선택하면 해당 위치에 이슈를 등록할 수 있습니다'} />
              )}
            </aside>
          )}
          {tree && treeOpen && (
            <aside className="threed-test__panel threed-test__panel--left" aria-label="모델 트리">
              <div className="threed-test__panel-h">
                <strong>{slim && treeMode === 'sets' ? '선택세트' : '모델 트리'}</strong>
                {!(slim && treeMode === 'sets') && <span className="muted">{(tree.n - 1).toLocaleString()}개 객체</span>}
                <div className="spacer" />
                {hiddenNodes.size > 0 && (
                  <button type="button" className="btn btn--sm" onClick={showAll} title={`숨긴 ${hidden.length.toLocaleString()}개 모두 표시 (Shift+H)`}>
                    전체 표시
                  </button>
                )}
                <button type="button" className="ic-only" onClick={() => setTreeOpen(false)} aria-label="모델 트리 닫기">✕</button>
              </div>
              {(structOn || setsOn) && !(slim && treeMode === 'sets') && (
                <div className="model-tree__mode" role="group" aria-label="트리 분류">
                  {structOn && <button type="button" aria-pressed={treeMode === 'structure'} onClick={() => { setTreeMode('structure'); remember(TREE_KEY, 'structure'); }}>구조물별</button>}
                  <button type="button" aria-pressed={treeMode === 'file' || (!structOn && treeMode === 'structure')} onClick={() => { setTreeMode('file'); if (structOn) remember(TREE_KEY, 'file'); }}>파일별</button>
                  {setsOn && !slim && <button type="button" aria-pressed={treeMode === 'sets'} onClick={() => setTreeMode('sets')}>선택세트</button>}
                </div>
              )}
              {setsOn && treeMode === 'sets' ? (
                <ObjectSetsPanel api={objectSets} canEdit={canEdit} selected={selection.length} naming={naming} onNaming={setNaming} makeParts={setParts} author={authorName ?? ''}
                  resolve={resolveSet} onPick={ids => { setSelection(ids); void zoomTo(ids); }}
                  onOnly={ids => { setSelection(ids); changeHidden(() => new Set(tree.hideAllBut(ids))); void zoomTo(ids); }} />
              ) : structure ? (
                <ModelTreePanel key="structure" tree={structure} hiddenNodes={hiddenNodes} selected={groups ? null : primary} selection={groups ? new Set(groups) : chosen} reveal={revealDb}
                  stateOf={id => (structure.isGroup(id) ? structure.stateOf(id, structHidden) : hiddenNodes.size && tree.path(id).some(x => hiddenNodes.has(x)) ? 'hidden' : 'shown')}
                  onToggle={toggleStructure} onSelect={selectStructure} />
              ) : structOn && treeMode === 'structure' && !struct.none && !struct.error ? (
                <div className="model-tree__wait" aria-busy="true"><progress value={struct.progress} max={1} /><p className="muted">구조물 정보를 읽는 중… 기다리지 않으려면 「파일별」을 클릭하세요.</p></div>
              ) : (
                <>
                  {structOn && treeMode === 'structure' && <p className="muted model-tree__note">{struct.none ? '이 모델에는 구조물 속성(A3_Level5)이 없어 파일별로 표시합니다.' : `구조물 정보를 읽지 못해 파일별로 표시합니다: ${struct.error}`}</p>}
                  <ModelTreePanel key="file" tree={tree} hiddenNodes={hiddenNodes} selected={primary} selection={chosen} reveal={revealDb}
                    onToggle={toggleNode} onSelect={(id, additive) => { setRevealDb(null); selectNode(id, false, additive); }} />
                </>
              )}
            </aside>
          )}
          {cardShown && (
            <MemberPanel title={cardTitle} sub={cardSub} count={selection.length} tab={memberTab} onTab={setMemberTab} tabs={cardOn}
              folded={folded} onFold={v => { setFolded(v); remember(FOLD_KEY, v ? '1' : '0'); }} onClear={() => setSelection([])}
              actions={[
                { label: '확대', title: '선택 부재로 확대', run: () => void zoomTo([...selection]) },
                { label: '숨기기', title: '선택 부재 숨기기 (H)', run: hideSelection },
                { label: selection.length > 1 ? '이 부재만 표시' : '이 부재만', title: '선택한 부재만 표시하고 나머지는 숨김 (I)', run: isolateSelection },
                ...(setsOn && canEdit ? [{ label: '세트 저장', title: '선택한 부재를 세트로 저장 — 간섭검토·물량·TBM 에서 다시 사용합니다', run: () => { setLeftExtra(null); setTreeOpen(true); setTreeMode('sets'); setNaming(true); } }] : []),
                ...(canEdit && sameModel ? [{ label: '이슈', title: selection.length === 1 ? '이 부재에 이슈 등록(현재 화면이 함께 저장됨)' : '부재를 하나만 선택하면 이슈를 등록할 수 있습니다', run: selection.length === 1 ? () => setIssueFormOpen(true) : undefined }] : []),
              ]}>
              {cardOn && memberTab !== 'props' ? (
                <MemberCard info={member} tree={tree!} selection={cardSelection} count={selection.length} place={placeOf} projectId={projectId} today={today} part={memberTab}
                  modelNote={[modelName, pinnedNote].filter(Boolean).join(' · ')} onIssue={id => setPopIssue(issues.find(x => x.id === id) ?? null)} />
              ) : <PropertyPanel part="props" tree={tree!} selected={selection.length === 1 ? selection[0] : null} selection={selection}
                loadProps={index.loadProps} searchValues={searchValuesKept}
                onSelect={(id, zoom, additive) => { setRevealDb(id); selectNode(id, zoom, !!additive); }}
                onZoom={ids => void zoomTo(ids)} onHighlight={noHighlight} />}
            </MemberPanel>
          )}
          {slim && sim && viewing && sim45.schedule && <SimHud sim={sim45} onShow={codes => showWork(codes, false)} />}
          {stripShown && strip && <BridgeStrip strip={strip} sim={sim45} onPick={codes => showWork(codes, true)} onClose={() => showStrip(false)} />}
          {slim && <StatusToast text={status && status !== modelName ? status : index.note} hold={busy || capturing || !!job} />}
          {tree && propsOpen && !slim && (
            <aside className="threed-test__panel threed-test__panel--right" aria-label="속성">
              <div className="threed-test__panel-h">
                {cardOn ? (
                  <span className="threed-test__tabs" role="group" aria-label="오른쪽 창">
                    <button type="button" aria-pressed={sideTab === 'card'} onClick={() => setSideTab('card')}>부재 정보</button>
                    <button type="button" aria-pressed={sideTab === 'props'} onClick={() => setSideTab('props')}>속성</button>
                  </span>
                ) : <strong>속성</strong>}
                <div className="spacer" />
                <button type="button" className="ic-only" onClick={() => setPropsOpen(false)} aria-label="속성 닫기">✕</button>
              </div>
              {cardOn && sideTab === 'card' ? (
                <MemberCard info={member} tree={tree} selection={cardSelection} count={selection.length} place={placeOf} projectId={projectId} today={today}
                  modelNote={[modelName, pinnedNote].filter(Boolean).join(' · ')}
                  onIssue={id => setPopIssue(issues.find(x => x.id === id) ?? null)} />
              ) : <PropertyPanel tree={tree} selected={selection.length === 1 ? selection[0] : null} selection={selection}
                loadProps={index.loadProps} searchValues={searchValuesKept}
                onSelect={(id, zoom, additive) => { setRevealDb(id); selectNode(id, zoom, !!additive); }} onSelectMany={selectMany}
                onZoom={ids => void zoomTo(ids)} onHighlight={setHighlightIds} />}
            </aside>
          )}
          {(() => {
            const popup = popIssue && (
              <MirIssuePopup issue={popIssue} projectId={projectId} canEdit={canEdit} onClose={() => setPopIssue(null)} onFocus={focusIssue}
                onSaveView={it => void saveViewFor(it.id, it.title).then(ok => setStatus(ok ? '현재 뷰를 이슈 뷰포인트로 저장했습니다.' : '뷰포인트를 저장하지 못했습니다.'))} />
            );
            // 핀이 보이면 요약 창은 그 핀 옆에(MirIssuePins), 아니면 아래쪽 가운데.
            if (full && pinsOn && pinBoxes && anchors.size > 0 && viewerRef.current) {
              return <MirIssuePins viewer={viewerRef.current} issues={issues} anchors={anchors} boxes={pinBoxes} onPinClick={setPopIssue}
                openId={popIssue?.id ?? null} popup={popup} />;
            }
            return popup;
          })()}
          {issueFormOpen && <MirIssueForm categories={issueCats} onSubmit={submitIssue} onClose={() => setIssueFormOpen(false)} />}
          {full && viewerRef.current && (measures.length > 0 || measurePts.length > 0 || (measuring && measureHover)) && (
            <MirMeasureLayer viewer={viewerRef.current} measures={measures} pending={measurePts.map(x => x.p)} kind={measureKind} hover={measuring ? measureHover : null} />
          )}
          {full && vpOpen && viewerRef.current && (
            <MirViewpointPanel viewer={viewerRef.current} projectId={projectId} scope={scope} canEdit={canEdit} canSetHome={canEdit && project} authorName={authorName} onClose={() => setVpOpen(false)} onStatus={setStatus} />
          )}
          {zoomBox && (
            <div className="mir-zoombox" aria-label="영역 줌: 확대할 영역을 드래그하세요"
              onPointerDown={e => { const r = e.currentTarget.getBoundingClientRect(); e.currentTarget.setPointerCapture(e.pointerId); setZoomRect({ x0: e.clientX - r.left, y0: e.clientY - r.top, x1: e.clientX - r.left, y1: e.clientY - r.top }); }}
              onPointerMove={e => { if (!zoomRect) return; const r = e.currentTarget.getBoundingClientRect(); setZoomRect({ ...zoomRect, x1: e.clientX - r.left, y1: e.clientY - r.top }); }}
              onPointerUp={() => {
                const z = zoomRect; setZoomRect(null);
                if (z && Math.abs(z.x1 - z.x0) > 6 && Math.abs(z.y1 - z.y0) > 6) { viewerRef.current?.zoomToRect(z.x0, z.y0, z.x1, z.y1); setZoomBox(false); }
              }}>
              <span className="mir-zoombox__hint">확대할 영역을 드래그하세요 · <button type="button" className="btn btn--sm" onPointerDown={e => e.stopPropagation()} onClick={() => setZoomBox(false)}>취소</button></span>
              {zoomRect && <div className="mir-zoombox__rect" style={{ left: Math.min(zoomRect.x0, zoomRect.x1), top: Math.min(zoomRect.y0, zoomRect.y1), width: Math.abs(zoomRect.x1 - zoomRect.x0), height: Math.abs(zoomRect.y1 - zoomRect.y0) }} />}
            </div>
          )}
          {minimap && viewerRef.current && <MirMinimap viewer={viewerRef.current} boxes={minimap.boxes} onClose={() => setMinimap(null)} />}
          {levelsOpen && tree && <MirLevelPanel load={index.levels} onPick={v => void isolateLevel(v)} onShowAll={showAll} onClose={() => setLevelsOpen(false)} />}
          {markupImage && <MirMarkupEditor image={markupImage} fileName={`${(modelName || '3D').replace(/\.[^.]+$/, '')}_마크업.png`} onClose={() => setMarkupImage(null)} />}
          {project && clashOpen && tree && (
            <MirClashPanel tree={tree} projectId={projectId} canEdit={canEdit} focus={clashFocus} urls={() => urlsRef.current} boxes={loadBoxes}
              externalOf={index.externalOf} findExternal={findExternalKept} onShow={showClash} snapshot={snapshotUrl}
              view={clashView ? clashView.mode : null}
              onView={mode => setClashView(v => (mode === 'clear' || !v ? null : { ...v, mode }))}
              capture={captureClash} fileOf={fileOf} selection={selection}
              sets={setsOn ? objectSets.sets : null} resolveSet={resolveSet}
              onIssueCreated={reloadIssues} onClose={() => { setClashOpen(false); setClashView(null); }} />
          )}
          {equip && tree && viewerReady && viewerRef.current && (
            <Suspense fallback={null}>
              <EquipMode canEdit={canEdit} model={[modelName, pinnedNote].filter(Boolean).join(' · ')} host={{
                viewer: viewerRef.current, tree, projectId, author: authorName ?? '', selection, setSelection, boxes: loadBoxes, loadProps: index.loadProps, externalOf: index.externalOf,
                findExternal: findExternalKept, onHide: setEquipHidden, onMark: setHighlightIds, onPaint: setEquipPaint, hiddenKey: hiddenNodes, isHidden: (id: number) => tree.isExcluded(id) || tree.path(id).some((n) => hiddenNodes.has(n)), clicks: equipClicks }} />
            </Suspense>
          )}
          {/* Top centre: what is selected / hidden and what to do with it, then the colour legend. */}
          <div className={`threed-test2__top${tree && (treeOpen || leftExtra) ? ' has-left' : ''}${tree && (slim ? cardShown || vpOpen || equip : propsOpen) ? ' has-right' : ''}`}>
            {benchOpen && benchOn && viewerRef.current && (
              <ViewBench host={viewerRef.current} engine="model" projectId={projectId} boxes={loadBoxes} ready={benchReady} facts={benchFacts} onClose={() => setBenchOpen(false)} />
            )}
            {measuring && (
              <div className="threed-test2__selbar" role="toolbar" aria-label="측정">
                <strong>측정</strong>
                <span className="mir-seg">
                  {(['distance', 'angle', 'area'] as const).map(k => (
                    <button key={k} type="button" className={`btn btn--sm${measureKind === k ? ' btn--primary' : ''}`} aria-pressed={measureKind === k}
                      onClick={() => { setMeasureKind(k); setMeasurePts([]); }}>{k === 'distance' ? '거리' : k === 'angle' ? '각도' : '면적'}</button>
                  ))}
                </span>
                <button type="button" className={`btn btn--sm${snapOn ? ' btn--primary' : ''}`} onClick={() => setSnapOn(v => !v)}
                  title="스냅: 인접 꼭짓점(□)·모서리(◇)에 맞춥니다. 해제 시 클릭한 지점을 그대로 사용">스냅 {snapOn ? '켬' : '끔'}</button>
                {measureKind === 'distance' && <span className="mir-seg">{(['free', 'h', 'v'] as const).map(a => (
                  <button key={a} type="button" className={`btn btn--sm${measureAxis === a ? ' btn--primary' : ''}`} onClick={() => { setMeasureAxis(a); setMeasurePts([]); }}
                    title={a === 'free' ? '두 점 사이 거리' : a === 'h' ? '수평 거리: 첫 점에서 클릭한 방향으로 처음 만나는 객체까지(없으면 클릭 지점까지의 수평 거리)' : '수직 거리: 첫 점에서 위(또는 아래)로 처음 만나는 객체·지형까지(없으면 클릭 지점까지의 고저차)'}>
                    {a === 'free' ? '자유' : a === 'h' ? '수평' : '수직'}</button>
                ))}</span>}
                <span className="muted">{measureKind === 'distance' ? (measurePts.length ? '끝점을 클릭' : '시작점을 클릭')
                  : measureKind === 'angle' ? ['첫 점을 클릭', '꼭짓점을 클릭', '끝점을 클릭'][measurePts.length] ?? ''
                    : measurePts.length < 3 ? `점을 차례로 클릭 (${measurePts.length}점)` : '첫 점을 다시 클릭하거나 「닫기」'} · 측정 {measures.length}개</span>
                {measureKind === 'area' && measurePts.length >= 3 && <button type="button" className="btn btn--sm btn--primary" onClick={closeArea}>닫기</button>}
                {measures.length > 0 && <button type="button" className="btn btn--sm" onClick={() => setMeasures([])}>모두 삭제</button>}
                <button type="button" className="btn btn--sm" onClick={() => { setMeasuring(false); setMeasurePts([]); }}>종료</button>
              </div>
            )}
            {explode !== null && (
              <div className="threed-test2__selbar" role="toolbar" aria-label="분해">
                <strong>분해</strong>
                <input type="range" min={0} max={100} value={explode} aria-label="분해 정도" onChange={e => setExplode(Number(e.target.value))} />
                <span className="muted">{explode}%</span>
                <button type="button" className="btn btn--sm" onClick={() => setExplode(null)}>끄기</button>
              </div>
            )}
            {section && (
              <div className="threed-test2__selbar" role="toolbar" aria-label="단면">
                <strong>단면</strong>
                <span className="mir-seg">
                <button type="button" className={`btn btn--sm${section.mode === 'plane' ? ' btn--primary' : ''}`}
                  onClick={() => { viewerRef.current?.sectionPlane(section.axis); setSection({ ...section, mode: 'plane', gizmo: section.gizmo === 'scale' ? 'translate' : section.gizmo }); }}
                  title="단일 평면으로 절단">평면</button>
                <button type="button" className={`btn btn--sm${section.mode === 'box' ? ' btn--primary' : ''}`} onClick={() => void sectionBoxFit()}
                  title={selection.length ? '선택한 객체 범위(여유 1 m)만 표시하는 상자' : '현재 화면 중심 주변 범위의 상자 — 손잡이로 크기·위치 조절'}>
                  {selection.length ? '상자(선택)' : '상자(화면 중심)'}</button>
                </span>
                {section.mode === 'plane' && (
                  <>
                    <span className="mir-seg">
                      {(['X축', 'Y축', '높이'] as const).map((label, a) => (
                        <button key={label} type="button" className={`btn btn--sm${section.axis === a ? ' btn--primary' : ''}`}
                          onClick={() => setSection({ ...section, axis: a as 0 | 1 | 2 })} title={`${label} 방향 절단(현재 위치)`}>{label}</button>
                      ))}
                    </span>
                    <button type="button" className="btn btn--sm" onClick={() => viewerRef.current?.sectionFlip()} title="절단 방향 반전">뒤집기</button>
                  </>
                )}
                <span className="mir-seg" title="손잡이 종류">
                {([['translate', '이동'], ['rotate', '회전'], ...(section.mode === 'box' ? [['scale', '크기']] : [])] as ['translate' | 'rotate' | 'scale', string][]).map(([g, label]) => (
                  <button key={g} type="button" className={`btn btn--sm${section.gizmo === g ? ' btn--primary' : ''}`}
                    onClick={() => setSection({ ...section, gizmo: section.gizmo === g ? null : g })}
                    title={`손잡이: ${label} (화살표·고리·상자를 드래그, 다시 클릭하면 손잡이 숨김)`}>{label}</button>
                ))}
                </span>
                <button type="button" className="btn btn--sm" onClick={() => setSection(null)}>끄기</button>
              </div>
            )}
            {placing && !walk && (
              <div className="threed-test2__selbar" role="toolbar" aria-label="보행 시작 위치">
                <strong>보행</strong>
                <span className="muted">보행 시작 위치를 클릭하세요 (바닥·벽 앞·천장 아래) · 드래그·휠로 찾기 · Esc 취소</span>
                <button type="button" className="btn btn--sm" title="현재 카메라 하부 바닥에서 시작"
                  onClick={() => { setPlacing(false); viewerRef.current?.setWalk(true); }}>현재 위치에서</button>
                <button type="button" className="btn btn--sm" onClick={() => setPlacing(false)}>취소</button>
              </div>
            )}
            {walk && (
              <div className="threed-test2__selbar" role="toolbar" aria-label="보행 모드">
                <strong>보행</strong>
                <span className="muted">W·A·S·D 이동 · Shift 달리기 · {walk.gravity ? 'Space 점프' : 'Q/E 하강·상승'} · 드래그 둘러보기 · 휠 속도</span>
                <span title="보행 속도 (휠로 변경, Shift 를 누르면 3배)">{walk.speed < 10 ? walk.speed.toFixed(1) : Math.round(walk.speed)} m/s</span>
                <button type="button" className={`btn btn--sm${walk.gravity ? ' btn--primary' : ''}`} aria-pressed={walk.gravity}
                  title="중력: 바닥면을 따라 보행하며 45cm 이하 단차는 오르고, 그보다 높은 곳에서는 낙하합니다. 해제하면 Q/E 로 하강·상승"
                  onClick={() => viewerRef.current?.setWalkOptions({ gravity: !walk.gravity })}>중력</button>
                <button type="button" className={`btn btn--sm${walk.collide ? ' btn--primary' : ''}`} aria-pressed={walk.collide}
                  title="충돌: 표시된 객체는 통과할 수 없습니다(숨긴 객체는 통과)"
                  onClick={() => viewerRef.current?.setWalkOptions({ collide: !walk.collide })}>충돌</button>
                <button type="button" className={`btn btn--sm${walk.figure ? ' btn--primary' : ''}`} aria-pressed={walk.figure}
                  title="캐릭터: 작업자 모형을 후방에서 표시합니다(3인칭). 해제 시 눈높이 시점(1인칭)"
                  onClick={() => viewerRef.current?.setWalkOptions({ figure: !walk.figure })}>캐릭터</button>
                <label className="threed-test2__height" title="키 (140~200cm, 기본 172.5cm: 대한민국 성인 남성 평균) — 눈높이는 키의 93.6%">
                  키
                  <input type="number" min={140} max={200} step={0.5} value={heightDraft ?? Math.round(walk.height * 200) / 2}
                    onChange={e => {
                      setHeightDraft(e.target.value);
                      const cm = Number(e.target.value);
                      if (e.target.value !== '' && cm >= 140 && cm <= 200) viewerRef.current?.setWalkOptions({ height: cm / 100 });
                    }}
                    onFocus={() => { heightBefore.current = walk.height; }}
                    onBlur={() => {
                      // Out of range when left: the nearest allowed height; Esc: the height before typing.
                      const cm = Number(heightDraft);
                      if (heightCancelled.current) viewerRef.current?.setWalkOptions({ height: heightBefore.current });
                      else if (heightDraft && Number.isFinite(cm)) viewerRef.current?.setWalkOptions({ height: Math.min(200, Math.max(140, cm)) / 100 });
                      heightCancelled.current = false;
                      setHeightDraft(null);
                    }}
                    onKeyDown={e => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                      else if (e.key === 'Escape') { heightCancelled.current = true; e.currentTarget.blur(); }
                    }} />
                  cm
                </label>
                <button type="button" className="btn btn--sm" onClick={() => viewerRef.current?.setWalk(false)} title="보행 종료 (일반 조작으로)">종료</button>
              </div>
            )}
            {/* 선택이나 숨긴 객체가 있을 때만(다 다시 보이면 닫힘 — 되돌리기 기록만 남아 버튼이 떠 있던 것; Ctrl+Z 는 그대로). */}
            {tree && ((selection.length > 0 && !cardShown) || hiddenNodes.size > 0) && (
              <div className="threed-test2__selbar" role="toolbar" aria-label={cardShown ? '숨긴 부재' : '선택·표시'}>
                {selection.length > 0 && !cardShown && (
                  <>
                    <strong>선택 {selection.length.toLocaleString()}개</strong>
                    <button type="button" className="btn btn--sm" onClick={() => void zoomTo([...selection])} title="선택한 객체로 확대">확대</button>
                    <button type="button" className="btn btn--sm" onClick={hideSelection} title="선택한 객체 숨기기 (H)">숨기기</button>
                    <button type="button" className="btn btn--sm" onClick={isolateSelection} title="선택한 객체만 보기 — 나머지는 숨김 (I)">선택만 보기</button>
                    {setsOn && canEdit && !bimPick && <button type="button" className="btn btn--sm" onClick={() => { setTreeOpen(true); if (narrowScreen()) setPropsOpen(false); setTreeMode('sets'); setNaming(true); }} title="선택한 객체를 세트로 저장 — 간섭검토·물량·TBM 에서 다시 사용합니다">세트 저장</button>}
                    <button type="button" className="btn btn--sm" onClick={() => setSelection([])} title="선택 해제 (Esc)">해제</button>
                  </>
                )}
                {hiddenNodes.size > 0 && (
                  <>
                    <span className="muted">숨김 {(hidden.length - (fourD?.hidden.length ?? 0)).toLocaleString()}개</span>
                    <button type="button" className="btn btn--sm" onClick={showAll} title="숨긴 객체 모두 표시 (Shift+H)">전체 표시</button>
                  </>
                )}
                {visibility.past.length > 0 && hiddenNodes.size > 0 && (
                  <button type="button" className="btn btn--sm" onClick={undoVisibility} title="숨김·표시 한 단계 실행 취소 (Ctrl+Z)">↶ 실행 취소</button>
                )}
              </div>
            )}
            {groupPaint && (
              <div className="threed-test2__legend" aria-label="부재 색상 범례">
                {groupPaint.legend.map((g) => (
                  <span key={g.name} className="threed-test2__legend-item" title={`${g.name} · 부재 ${g.count.toLocaleString()}개`}><i style={{ background: `rgb(${g.rgb.join(',')})` }} />{g.name} {g.count.toLocaleString()}</span>
                ))}
                {!bimPick && <button type="button" className="btn btn--sm" onClick={() => setGroupsOff(true)}>색상 초기화</button>}
              </div>
            )}
            {painted && !groupPaint && (
              <div className="threed-test2__legend" aria-label={`색 구분: ${COLOR_MODES[colorMode]}`}>
                {painted.legend.map(g => (
                  <span key={g.name} className="threed-test2__legend-item" title={`${g.name} · 객체 ${g.count.toLocaleString()}개`}>
                    <i style={{ background: `rgb(${g.rgb.join(',')})` }} />{g.name}
                  </span>
                ))}
                {painted.others > 0 && <span className="threed-test2__legend-item muted"><i style={{ background: 'rgb(176,176,176)' }} />기타 {painted.others}개</span>}
              </div>
            )}
          </div>
          {statsText && statsShown && (
            <button type="button" className={`threed-test2__stats${statsOpen ? ' is-open' : ''}`} onClick={() => setStatsOpen(o => !o)}
              aria-expanded={statsOpen} title="성능 표시 (좁은 화면에서는 클릭해 펼침)">
              <span className="threed-test2__stats-full">{statsText}</span>
              <span className="threed-test2__stats-short">{statsShort}</span>
            </button>
          )}
        </div>
        {/* 공정·공사비: 3D 아래 도크(3D 영역이 줄어듦 — 패널·성능 표시는 3D 영역 안에 남음). */}
        {sim && slim && <SimTimeBar sim={sim45} />}
        {sim && slim && viewing && layout.mode !== 'view' && (
          <div className="view-dock" style={layout.mode === 'side' ? { width: layout.size } : { height: layout.size }}>
            <div className="view-dock__grip" role="separator" aria-orientation={layout.mode === 'side' ? 'vertical' : 'horizontal'} aria-label="공정표 크기 조절"
              onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); dockDrag.current = { x: e.clientX, y: e.clientY, size: layout.size }; }}
              onPointerMove={e => { const d = dockDrag.current; if (d) layout.setSize(dockSize(d, e), false); }}
              onPointerUp={e => { const d = dockDrag.current; dockDrag.current = null; if (d) layout.setSize(dockSize(d, e), true); }} />
            <SimWorkPanel sim={sim45} side={layout.mode === 'side'} objectCount={selection.length} qtySource={qtySource} onSelectActivity={(code, add) => (add ? selectActivity(code, true) : showWork([code], true))}
              onSelectCodes={codes => showWork(codes, true)} onClose={() => layout.setMode('view')}
              onBilling={roundsOn ? () => navigate(`/project/${projectId}/billing`) : canEdit ? () => setBillingOpen(true) : undefined} billingRounds={roundsOn} />
          </div>
        )}
        {sim && !slim && <Sim45dDock sim={sim45} objectCount={selection.length} onSelectActivity={selectActivity} qtySource={qtySource}
          onBilling={roundsOn ? () => navigate(`/project/${projectId}/billing`) : canEdit ? () => setBillingOpen(true) : undefined} billingRounds={roundsOn} />}
        {sim && billingOpen && sim45.schedule && (
          <BillingExport projectId={projectId} schedule={sim45.schedule} cost={sim45.cost} time={simTime} onClose={() => setBillingOpen(false)} />
        )}
      </div>
      {pickerOpen && (
        <AccFilePicker projectId={projectId} canEdit={canEdit} title="3D 모델 열기" actionLabel="열기" accept={isAccModel}
          onClose={() => setPickerOpen(false)} onPick={f => { setPickerOpen(false); setPinnedNote(''); void openModel(f); }} />
      )}
    </div>
  );
}

export default ThreeDTest2;
