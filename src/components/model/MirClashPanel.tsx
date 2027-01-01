import { useEffect, useMemo, useRef, useState } from 'react';
import {
  groupClashes, inheritStatuses, clashesToCsv, downloadCsv, compareClashResults,
  CLASH_STATUSES, CLASH_STATUS_LABEL, OPEN_CLASH_STATUSES, GROUP_BY_LABEL, SORT_BY_LABEL,
  type ClashRow, type ClashStatus, type ClashType, type ClashGroupBy, type ClashSortBy, type ClashComparison, type ClashPairRef,
} from '../../lib/clash';
import { clashCompareHtml } from '../../lib/clashCompareReport';
import {
  listClashTests, saveApsClashTest, loadApsClashes, loadedApsToRows, deleteClashTest, setClashStatus, linkClashIssue, findClashForIssue, syncIssueFromClash, linkedIssueStates, updateClashDepths,
  type ClashTestMeta, type LoadedApsClash,
} from '../../lib/clashApi';
import type { ApsMapping } from '../../lib/apsMapping';
import { estimateClash, runMirClashDetection } from '../../lib/mirClash';
import { confirmDialog } from '../../lib/dialogs';
import { useNavigate } from 'react-router-dom';
import { HelpTip } from '../common/HelpTip';
import { createIssue, issueStatusForClash, CLASH_FLOW_LABEL, ISSUE_PRIORITIES, PRIORITY_LABEL, STATUS_LABEL, type IssuePriority, type IssueStatus } from '../../lib/issues';
import { ISSUE_TYPES, TYPE_LABEL, type IssueType } from '../../lib/issueTypes';
import { listIssueCategories, type IssueCategory } from '../../lib/issueCategories';
import { listProjectMembers, memberLabel, type ProjectMember } from '../../lib/members';
import { uploadAttachment } from '../../lib/attachments';
import { clashReportHtml, dataUrlToFile, downloadReport } from '../../lib/apsReport';
import { useAuth } from '../../auth/AuthProvider';
import { errMessage } from '../../lib/errors';
import type { ModelTree } from '../../viewer/ModelTree';
import type { ObjectSet } from '../../lib/objectSets';

/** 간섭 결과 보기: all 전체 표시 · ghost 반투명 · glass 투명 · only 간섭 객체만(나머지 숨김). */
export type ClashViewMode = 'all' | 'ghost' | 'glass' | 'only';
const CLASH_VIEWS: [ClashViewMode, string, string][] = [
  ['all', '전체 표시', '모든 부재를 그대로 표시(A 초록·B 빨강 유지)'],
  ['ghost', '반투명', 'A·B만 표시하고 나머지는 반투명'],
  ['glass', '투명', 'A·B만 표시하고 나머지는 윤곽만 표시'],
  ['only', '간섭 객체만', 'A·B 두 부재만 표시하고 나머지는 숨김'],
];

/**
 * 간섭검토 — 자체 엔진판(기존 Autodesk 뷰어의 ApsClashPanel 과 같은 흐름·같은 저장 형식).
 * 대상 A·B 를 각 트리 칸에서 고르고(파일 → 부재), 원본 형상으로 검사(mirClash.ts), 결과를 누르면 두 부재를 보여 준다.
 * 저장은 객체 외부 ID(GlobalId)로 — 같은 모델이면 기존 뷰어에서 저장한 검토도 여기서 열리고 그 반대도 된다.
 */
export interface MirClashPanelProps {
  tree: ModelTree;
  projectId: string;
  canEdit: boolean;
  /** 열린 타일셋 파일(서명 URL) — 검사 때 원본 형상을 받는다. */
  urls: () => Record<string, string> | null;
  /** objects.bin(객체 상자). */
  boxes: () => Promise<Float32Array> | null;
  externalOf: (dbId: number) => Promise<string | null>;
  findExternal: (ids: string[]) => Promise<Map<string, number>>;
  /** 결과 한 건 보기: A·B 선택 + 확대. */
  onShow: (a: number, b: number) => void;
  /** 지금 화면(이슈 첨부 사진, 데이터 URL). */
  snapshot: () => Promise<string | null>;
  /** 결과 보기 방식: ghost = A·B 만 또렷이(나머지 반투명), all = 모두 그대로, null = 결과 표시 없음. */
  view: ClashViewMode | null;
  onView: (mode: ClashViewMode | 'clear') => void;
  /** 보고서: 한 건을 비춘 사진(데이터 URL). */
  capture: (a: number, b: number) => Promise<string | null>;
  /** 객체 → 분야(상위 파일 이름). */
  fileOf: (dbId: number) => string;
  projectName?: string;
  onIssueCreated?: () => void;
  onClose: () => void;
  /**
   * 협업·이슈의 「위치 보기」로 왔을 때: 그 이슈를 만든 간섭 결과(저장된 테스트)를 열고 그 항목을 골라 보여 준다
   * (이슈 id 로 연결된 행 → 없으면 같은 두 부재의 가장 최근 저장 결과).
   */
  focus?: { issueId: string | null; a: string; b: string } | null;
  /** 저장 묶음(있으면 대상 A·B 를 이름으로 고른다)과 지금 3D 에서 고른 부재. */
  sets?: ObjectSet[] | null;
  resolveSet?: (s: ObjectSet) => Promise<{ ids: number[]; missed: string[] }>;
  selection?: readonly number[];
}

/** 대상 하나: 트리 노드(id) 또는 저장 묶음·3D 에서 고른 부재(ids). */
interface Side { id: number; name: string; ids?: number[]; set?: string }

const SHOW_STEP = 300;

/** 한 모델 매핑(저장·불러오기용 — clashApi 는 APS 매핑 모양을 받는다). */
type Mapping = ApsMapping;
const emptyMapping = (): Mapping => ({ model: { id: 0 }, dbIdToGlobalId: new Map(), globalIdToDbId: new Map(), size: 0 });

export function MirClashPanel(props: MirClashPanelProps) {
  const { tree, projectId, canEdit, urls, boxes, externalOf, findExternal, onShow, snapshot, view, onView, capture, fileOf, projectName, onIssueCreated, onClose, focus, sets, resolveSet, selection } = props;
  const { profile } = useAuth();
  const authorName = profile?.full_name ?? profile?.username ?? null;
  const navigate = useNavigate();

  // 창 위치(머리줄을 끌어 옮김).
  const [pos, setPos] = useState({ x: 16, y: 56 });
  const drag = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  useEffect(() => {
    const move = (e: PointerEvent) => { const d = drag.current; if (d) setPos({ x: Math.max(0, d.ox + e.clientX - d.sx), y: Math.max(0, d.oy + e.clientY - d.sy) }); };
    const up = () => { drag.current = null; };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  }, []);

  // 대상 A·B (트리 노드 하나씩).
  const [expandA, setExpandA] = useState<Set<number>>(new Set());
  const [expandB, setExpandB] = useState<Set<number>>(new Set());
  const [aSel, setASel] = useState<Side | null>(null);
  const [bSel, setBSel] = useState<Side | null>(null);
  const [finding, setFinding] = useState<'A' | 'B' | null>(null);
  const [type, setType] = useState<ClashType>('hard');
  const [tolerance, setTolerance] = useState(0.01);
  const [skipSameFile, setSkipSameFile] = useState(true); // 기본: 파일 간 간섭만(사용자 12-08)
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ ratio: number; phase: string } | null>(null);
  const cancelRef = useRef(false);
  const [rows, setRows] = useState<ClashRow[]>([]);
  // 목록은 앞에서부터 SHOW_STEP 건씩 그린다(수만 건을 한꺼번에 그리면 화면이 멈춤).
  const [shown, setShown] = useState(SHOW_STEP);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [dbBacked, setDbBacked] = useState(false);
  // 지난 결과와 비교(새로 생김·남음·해결됨): 불러온 결과의 원자료(외부 ID)와 고른 지난 결과를 맞댄다.
  const loadedRef = useRef<LoadedApsClash[] | null>(null);
  const [cmpWith, setCmpWith] = useState('');
  const [cmp, setCmp] = useState<ClashComparison | null>(null);
  const [cmpFilter, setCmpFilter] = useState<'all' | 'added' | 'remaining' | 'deeper'>('all');
  const [showResolved, setShowResolved] = useState(false);
  const [status, setStatus] = useState('');
  const [groupBy, setGroupBy] = useState<ClashGroupBy>('none');
  const [sortBy, setSortBy] = useState<ClashSortBy>('index');
  const [statusFilter, setStatusFilter] = useState<Set<ClashStatus>>(new Set(CLASH_STATUSES));
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [tests, setTests] = useState<ClashTestMeta[]>([]);
  const [selTest, setSelTest] = useState('');
  const [saveName, setSaveName] = useState('');
  const [members, setMembers] = useState<ProjectMember[]>([]);
  const [cats, setCats] = useState<IssueCategory[]>([]);

  useEffect(() => {
    listClashTests(projectId).then(setTests).catch(() => {});
    listProjectMembers(projectId).then(setMembers).catch(() => {});
    listIssueCategories(projectId).then(setCats).catch(() => setCats([]));
  }, [projectId]);
  useEffect(() => {
    if (rows.length && !saveName) setSaveName(`간섭 ${new Date().toLocaleString('ko-KR')}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows.length]);

  /** 노드 아래의 실제 부재(자식 없는 노드). */
  const leavesOf = (id: number) => tree.subtree(id).filter((d) => tree.childCount(d) === 0);
  const sideLeaves = (s: Side) => (s.ids ? [...new Set(s.ids.flatMap(leavesOf))] : leavesOf(s.id));
  /** 저장 묶음(또는 지금 고른 부재)을 대상으로. */
  const takeSet = async (side: 'A' | 'B', key: string) => {
    const setSel = side === 'A' ? setASel : setBSel;
    if (!key) { setSel(null); return; }
    if (key === 'picked') { if (selection?.length) setSel({ id: -1, name: `선택한 부재 ${selection.length.toLocaleString()}개`, ids: [...selection], set: key }); return; }
    const s = sets?.find((x) => x.id === key);
    if (!s || !resolveSet) return;
    setFinding(side);
    try {
      const r = await resolveSet(s);
      if (!r.ids.length) { setStatus(`「${s.name}」의 부재를 현재 모델에서 찾지 못했습니다.`); return; }
      setSel({ id: -1, name: s.name, ids: r.ids, set: s.id });
      setStatus(r.missed.length ? `「${s.name}」에서 찾지 못한 객체: ${r.missed.join(', ')}` : '');
    } catch (e) { setStatus(`선택세트를 찾지 못했습니다: ${errMessage(e)}`); } finally { setFinding(null); }
  };
  const meta = (id: number) => {
    const parent = tree.parent[id];
    return { name: tree.name(id), category: parent >= 0 ? tree.name(parent) : '(그룹)' };
  };

  /**
   * 객체 → 그 객체가 든 파일(트리의 첫 갈림 단계 노드). 루트가 하나뿐이면 갈라질 때까지 내려간다(통합 모델 한 덩어리 아래 파일들).
   * 「같은 파일끼리 제외」: 한 파일 안의 쌍(보통 그 파일 작성자가 이미 맞춘 것)을 건너뛰어 전체 검사 규모를 줄인다.
   */
  const fileGroupOf = () => {
    let depth = 0, nodes: ArrayLike<number> = tree.roots;
    while (nodes.length === 1 && tree.childCount(nodes[0]) > 0) { nodes = tree.children(nodes[0]); depth++; }
    const memo = new Int32Array(tree.n).fill(-2);
    return (id: number) => {
      if (id < 0 || id >= tree.n) return -1;
      if (memo[id] === -2) memo[id] = tree.path(id)[depth] ?? -1;
      return memo[id];
    };
  };

  const run = async () => {
    if (running) return;
    if (!aSel || !bSel) { setStatus('대상 A·B 를 각각 선택하세요.'); return; }
    const u = urls(), b = boxes();
    if (!u || !b) { setStatus('모델이 아직 열리지 않았습니다.'); return; }
    setRunning(true);
    cancelRef.current = false;
    setProgress({ ratio: 0, phase: '준비' });
    try {
      const idsA = sideLeaves(aSel), idsB = sideLeaves(bSel);
      if (!idsA.length || !idsB.length) { setStatus('대상에 부재가 없습니다.'); return; }
      const allBoxes = await b;
      const groupOf = skipSameFile ? fileGroupOf() : undefined;
      // 큰 검사(예: 모델 전체 대 전체)는 규모를 먼저 알리고 묻는다.
      if (idsA.length + idsB.length > 4000) {
        setProgress({ ratio: 0, phase: '규모 확인 중' });
        const est = await estimateClash(u, allBoxes, idsA, idsB, tolerance, groupOf);
        if (est.truncated) { setStatus(`후보 조합이 ${est.pairs.toLocaleString()}개를 넘습니다. 대상을 파일·분류 단위로 구분하거나 「같은 파일끼리 제외」를 켜세요.`); return; }
        if (!est.pairs) { setStatus(skipSameFile ? '다른 파일끼리 겹치는 후보가 없습니다.' : '겹치는 후보가 없습니다.'); setRows([]); return; }
        const heavy = est.tiles > 300 || est.pairs > 200_000;
        const ok = await confirmDialog(
          `대상 A ${idsA.length.toLocaleString()}개 · B ${idsB.length.toLocaleString()}개 부재\n`
          + `후보 조합 ${est.pairs.toLocaleString()}개 · 관련 부재 ${est.objects.toLocaleString()}개 · 원본 타일 ${est.tiles.toLocaleString()}개를 검사합니다.\n`
          + (skipSameFile ? '같은 파일 내부 조합은 제외했습니다.\n' : '')
          + (heavy ? '규모가 커서 수 분 이상 걸릴 수 있습니다(진행 중 「중지」 가능, 남은 시간 표시, 받은 타일은 이 브라우저에 남아 다음 검사가 빨라짐). ' : '')
          + '계속할까요?',
          { title: '간섭 검사 규모', confirmLabel: '검사 시작' });
        if (!ok) { setStatus('검사를 시작하지 않았습니다.'); return; }
      }
      const hits = await runMirClashDetection({
        urls: u, boxes: allBoxes, idsA, idsB, type, tolerance, meta, groupOf,
        onProgress: (ratio, phase) => setProgress({ ratio, phase }),
        shouldCancel: () => cancelRef.current,
      });
      const next = inheritStatuses(hits, rows);
      const inherited = next.filter((r) => r.status !== 'new').length;
      setRows(next); setDbBacked(false); setSelTest(''); setActiveId(null);
      loadedRef.current = null; setCmp(null); setCmpWith(''); setCmpFilter('all');
      setShown(SHOW_STEP);
      setStatus(cancelRef.current ? `중지됨 · 중지 시점까지 ${next.length}건`
        : `간섭 ${next.length.toLocaleString()}건${next.length >= 20000 ? ' (2만 건에서 중단 — 대상을 구분해 검사하세요)' : ''}${inherited ? ` (상태 승계 ${inherited}건)` : ''}`);
    } catch (e) {
      setStatus(`검사 실패: ${errMessage(e)}`);
    } finally {
      setRunning(false); setProgress(null);
    }
  };

  const show = (r: ClashRow) => {
    setActiveId(r.id);
    if (r.a.expressID >= 0 && r.b.expressID >= 0) onShow(r.a.expressID, r.b.expressID);
    else setStatus('이 결과의 부재를 현재 모델에서 찾지 못했습니다.');
  };

  /** 결과 행들의 객체 외부 ID(저장용). */
  const mappingFor = async (list: ClashRow[]): Promise<Mapping> => {
    const m = emptyMapping();
    const ids = [...new Set(list.flatMap((r) => [r.a.expressID, r.b.expressID]).filter((x) => x >= 0))];
    let k = 0;
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let i = k++; i < ids.length; i = k++) {
        const x = await externalOf(ids[i]).catch(() => null);
        if (x) { m.dbIdToGlobalId.set(ids[i], x); m.globalIdToDbId.set(x, ids[i]); }
      }
    }));
    return { ...m, size: m.dbIdToGlobalId.size };
  };

  const loadTest = async (testId: string): Promise<ClashRow[] | null> => {
    setSelTest(testId);
    if (!testId) return null;
    setStatus('불러오는 중…');
    try {
      const loaded = await loadApsClashes(testId);
      const gids = [...new Set(loaded.flatMap((c) => [c.global_id_a, c.global_id_b]).filter((x): x is string => !!x))];
      const found = await findExternal(gids);
      const m = emptyMapping();
      for (const [x, id] of found) { m.globalIdToDbId.set(x, id); m.dbIdToGlobalId.set(id, x); }
      const list = loadedApsToRows(loaded, [{ ...m, size: found.size }]);
      loadedRef.current = loaded;
      setCmp(null); setCmpWith(''); setCmpFilter('all'); setShowResolved(false);
      setRows(list);
      setDbBacked(true); setActiveId(null);
      const missing = loaded.filter((c) => !found.has(c.global_id_a ?? '') || !found.has(c.global_id_b ?? '')).length;
      setStatus(`불러옴 ${loaded.length}건${missing ? ` · 이 모델에 없는 부재 ${missing}건(표시만)` : ''}`);
      return list;
    } catch (e) {
      setStatus(`불러오기 실패: ${errMessage(e)}`);
      return null;
    }
  };

  // 이슈에서 왔을 때: 그 간섭 결과를 열고 그 항목을 골라 비춘다(목록에서 보이게 스크롤).
  const focusDone = useRef('');
  const [scrollTo, setScrollTo] = useState<string | null>(null);
  useEffect(() => {
    if (!focus?.a || !focus.b) return;
    const key = `${focus.issueId}|${focus.a}|${focus.b}`;
    if (focusDone.current === key) return;
    focusDone.current = key;
    void (async () => {
      setStatus('이 이슈를 만든 간섭 결과를 찾는 중…');
      const hit = await findClashForIssue(projectId, focus.issueId, focus.a, focus.b).catch(() => null);
      if (!hit) {
        setStatus('저장된 간섭 결과에서 이 이슈의 항목을 찾지 못했습니다(결과를 저장하지 않은 검사에서 등록한 이슈) — 두 부재만 표시합니다.');
        return;
      }
      const list = await loadTest(hit.testId);
      const index = list?.findIndex((x) => x.id === hit.clashId) ?? -1;
      if (!list || index < 0) return;
      setGroupBy('none'); setSortBy('index'); setStatusFilter(new Set(CLASH_STATUSES)); setCollapsed(new Set());
      setShown((v) => Math.max(v, index + 1));
      show(list[index]);
      setScrollTo(list[index].id);
      const test = (await listClashTests(projectId).catch(() => tests)).find((t) => t.id === hit.testId);
      setStatus(`이슈의 간섭 결과: 「${test?.name ?? '저장된 결과'}」 #${index + 1}`);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.issueId, focus?.a, focus?.b, projectId]);
  useEffect(() => {
    if (!scrollTo) return;
    const el = document.querySelector(`[data-clash-row="${scrollTo}"]`);
    if (el) { el.scrollIntoView({ block: 'center' }); setScrollTo(null); }
  }, [scrollTo, rows, shown]);

  const save = async () => {
    if (!rows.length) return;
    setStatus('저장 중…');
    try {
      const mapping = await mappingFor(rows);
      const id = await saveApsClashTest({
        projectId,
        name: saveName.trim() || `간섭 ${new Date().toLocaleString('ko-KR')}`,
        setA: aSel?.name ?? '', setB: bSel?.name ?? '', type, tolerance, rows,
        mappings: new Map([[0, mapping]]),
      });
      await listClashTests(projectId).then(setTests);
      await loadTest(id);
      setStatus('저장 완료');
    } catch (e) {
      setStatus(`저장 실패: ${errMessage(e)}`);
    }
  };

  /**
   * 간섭깊이 재계산: 불러온 저장 결과의 객체 쌍만 지금 계산 방식으로 관통깊이를 다시 잰다(전체 검사를 다시 돌리지 않음). 12-08 에
   * 안쪽 판정이 고쳐져(모서리 근처 바깥 점이 수 m 로 잡히던 것) 그 전에 저장한 값은 틀릴 수 있다. 실무자는 DB 값도 고친다.
   */
  const remeasure = async () => {
    if (running || !selTest) return;
    const u = urls(), b = boxes();
    if (!u || !b) { setStatus('모델이 아직 열리지 않았습니다.'); return; }
    const test = tests.find((t) => t.id === selTest);
    const testType: ClashType = test?.type === 'clearance' ? 'clearance' : 'hard';
    const testTol = Number(test?.tolerance ?? 0) || 0;
    const valid = rows.filter((r) => r.a.expressID >= 0 && r.b.expressID >= 0);
    if (!valid.length) { setStatus('이 모델에서 확인된 부재 조합이 없습니다.'); return; }
    const ok = await confirmDialog(
      `불러온 결과 ${valid.length.toLocaleString()}건의 ${testType === 'hard' ? '간섭깊이' : '거리'}를 현재 계산 방식으로 재계산합니다.\n`
      + (canEdit ? '재계산한 값은 저장된 결과에도 반영됩니다. ' : '(보기 권한: 화면에만 반영) ')
      + '계속할까요?',
      { title: '간섭깊이 재계산', confirmLabel: '재계산' });
    if (!ok) return;
    setRunning(true);
    cancelRef.current = false;
    setProgress({ ratio: 0, phase: '준비' });
    try {
      const allBoxes = await b;
      const hits = await runMirClashDetection({
        urls: u, boxes: allBoxes, idsA: [], idsB: [], type: testType,
        // 관통: 허용오차 미만도 재서 보여 준다(0). 이격: 저장 때 허용오차 안의 쌍만 의미가 있다.
        tolerance: testType === 'hard' ? 0 : testTol, meta,
        pairs: { a: Int32Array.from(valid.map((r) => r.a.expressID)), b: Int32Array.from(valid.map((r) => r.b.expressID)) },
        maxHits: valid.length + 10,
        onProgress: (ratio, phase) => setProgress({ ratio, phase: phase.replace('간섭 검사', '간섭깊이 재계산') }),
        shouldCancel: () => cancelRef.current,
      });
      if (cancelRef.current) { setStatus('간섭깊이 재계산을 중지했습니다(변경 없음).'); return; }
      const depthOf = new Map<string, number>();
      for (const h of hits) {
        const k = `${h.a.expressID}|${h.b.expressID}`;
        depthOf.set(k, Math.max(depthOf.get(k) ?? 0, h.depth));
      }
      let changed = 0, shallow = 0, apart = 0;
      const updates: { id: string; depth: number }[] = [];
      const next = rows.map((r) => {
        if (r.a.expressID < 0 || r.b.expressID < 0) return r;
        const d = depthOf.get(`${r.a.expressID}|${r.b.expressID}`);
        const depth = d ?? 0;
        if (d === undefined) apart++;
        else if (testType === 'hard' && depth < testTol) shallow++;
        if (Math.abs(depth - r.depth) > 0.0005) { changed++; updates.push({ id: r.id, depth }); }
        return { ...r, depth };
      });
      setRows(next);
      if (canEdit && dbBacked && updates.length) await updateClashDepths(selTest, updates);
      setStatus(`간섭깊이 재계산: ${valid.length.toLocaleString()}건 중 값 변경 ${changed.toLocaleString()}건`
        + (shallow ? ` · 허용오차(${testTol} m) 미만 ${shallow.toLocaleString()}건` : '')
        + (apart ? ` · 현재 비접촉 ${apart.toLocaleString()}건(0 m)` : '')
        + (canEdit && updates.length ? ' · 저장된 결과에 반영' : ''));
    } catch (e) {
      setStatus(`간섭깊이 재계산 실패: ${errMessage(e)}`);
    } finally {
      setRunning(false); setProgress(null);
    }
  };

  const removeTest = async (testId: string) => {
    if (!confirm('이 간섭 테스트를 삭제할까요?')) return;
    try {
      await deleteClashTest(testId);
      await listClashTests(projectId).then(setTests);
      if (selTest === testId) { setSelTest(''); setRows([]); setDbBacked(false); }
    } catch (e) {
      setStatus(`삭제 실패: ${errMessage(e)}`);
    }
  };

  // 연결된 이슈의 상태(행에 「이슈: 진행」) — 간섭 상태와 이슈 상태는 함께 움직인다(issues.ts 연동 규칙).
  const [issueStates, setIssueStates] = useState<Map<string, { status: IssueStatus; type: string }>>(new Map());
  useEffect(() => {
    const ids = [...new Set(rows.map((r) => r.issueId).filter((x): x is string => !!x))];
    if (!ids.length) return;
    let alive = true;
    void linkedIssueStates(ids).then((m) => { if (alive) setIssueStates(m); }).catch(() => {});
    return () => { alive = false; };
  }, [rows]);
  const issueLabel = (id: string) => {
    const st = issueStates.get(id);
    return st ? CLASH_FLOW_LABEL[st.status] ?? STATUS_LABEL[st.status] : '';
  };

  const changeStatus = async (r: ClashRow, s: ClashStatus) => {
    setRows((rs) => rs.map((x) => (x.id === r.id ? { ...x, status: s } : x)));
    if (!dbBacked) return;
    try {
      await setClashStatus(r.id, s);
      if (r.issueId) {
        const next = await syncIssueFromClash(r.issueId, s, authorName);
        if (next) {
          const type = (issueStates.get(r.issueId)?.type ?? 'general') as IssueType;
          setIssueStates((m) => { const n = new Map(m); n.set(r.issueId!, { status: next, type }); return n; });
          setStatus(`간섭 상태 → ${CLASH_STATUS_LABEL[s]} · 연결된 이슈도 같은 단계로 변경했습니다`);
        }
      }
    } catch (e) { setStatus(`상태 저장 실패: ${errMessage(e)}`); }
  };

  // 간섭 → 이슈.
  const [issueFor, setIssueFor] = useState<ClashRow | null>(null);
  const [form, setForm] = useState({ title: '', desc: '', type: 'general' as IssueType, category: '', priority: 'high' as IssuePriority, assignee: '', due: '' });
  const [shot, setShot] = useState<string | null>(null);
  const [attach, setAttach] = useState(true);
  const [saving, setSaving] = useState(false);
  const openIssue = async (r: ClashRow) => {
    show(r);
    setIssueFor(r);
    setForm({
      title: `간섭: ${r.a.name || r.a.category} ↔ ${r.b.name || r.b.category}`,
      desc: `간섭 검출 (간섭깊이 ${r.depth.toFixed(3)}m)\nA: ${r.a.name || r.a.category}\nB: ${r.b.name || r.b.category}`,
      type: 'general', category: '', priority: 'high', assignee: '', due: '',
    });
    setShot(null); setAttach(true);
    // 두 부재로 화면이 옮겨 간 뒤 한 장.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    setShot(await snapshot().catch(() => null));
  };
  const submitIssue = async () => {
    const r = issueFor;
    if (!r || saving || !form.title.trim()) return;
    setSaving(true);
    try {
      const [ga, gb] = await Promise.all([externalOf(r.a.expressID).catch(() => null), externalOf(r.b.expressID).catch(() => null)]);
      const assignee = members.find((m) => m.id === form.assignee);
      const issueId = await createIssue(projectId, {
        title: form.title.trim(), description: form.desc, type: form.type, category_id: form.category || null, priority: form.priority,
        assignee_id: form.assignee || null, assignee_name: assignee?.name, due_date: form.due || null, global_id: ga, global_id_b: gb,
        status: issueStatusForClash(r.status), // 간섭과 같은 단계에서 시작(1:1 흐름)
      }, authorName);
      if (shot && attach) {
        const file = dataUrlToFile(shot, `clash-${Date.now()}.jpg`);
        if (file) await uploadAttachment(projectId, 'issue', issueId, file).catch(() => {});
      }
      // 저장하지 않은 결과에서 처음 이슈를 만들면 결과를 함께 저장한다 — 이슈에서 「위치 보기」로 이 결과·항목을 다시 열 수 있게.
      let autoSaved = '';
      if (!dbBacked && rows.length && (rows.length <= 5000 || confirm(`이슈와 연결하려면 이 검사 결과(${rows.length.toLocaleString()}건)를 저장해야 합니다. 저장할까요?`))) {
        const name = saveName.trim() || `간섭 ${new Date().toLocaleString('ko-KR')}`;
        const mapping = await mappingFor(rows);
        const testId = await saveApsClashTest({ projectId, name, setA: aSel?.name ?? '', setB: bSel?.name ?? '', type, tolerance, rows, mappings: new Map([[0, mapping]]) });
        await listClashTests(projectId).then(setTests).catch(() => {});
        const list = await loadTest(testId);
        const saved = list?.find((x) => x.a.expressID === r.a.expressID && x.b.expressID === r.b.expressID);
        if (saved) {
          await linkClashIssue(saved.id, issueId);
          setRows((rs) => rs.map((x) => (x.id === saved.id ? { ...x, issueId } : x)));
          setActiveId(saved.id);
          autoSaved = ` · 결과 「${name}」 자동 저장·연결`;
        }
      } else if (dbBacked) {
        await linkClashIssue(r.id, issueId);
        setRows((rs) => rs.map((x) => (x.id === r.id ? { ...x, issueId } : x)));
      }
      setIssueFor(null);
      onIssueCreated?.();
      setStatus(`이슈 생성됨${shot && attach ? ' · 사진 1장 첨부' : ''}${autoSaved}`);
    } catch (e) {
      setStatus(`이슈 생성 실패: ${errMessage(e)}`);
    } finally {
      setSaving(false);
    }
  };

  // 이미지 보고서(.html): 보이는 결과 순서대로 최대 60건을 비춰 찍는다(기존 뷰어 보고서와 같은 양식).
  const [reportBusy, setReportBusy] = useState(false);
  const reportCancel = useRef(false);
  const exportReport = async (list: ClashRow[]) => {
    if (!list.length || reportBusy) return;
    setReportBusy(true);
    reportCancel.current = false;
    const shots: Record<string, string> = {};
    const targets = list.filter((r) => r.a.expressID >= 0 && r.b.expressID >= 0).slice(0, 60);
    try {
      for (let i = 0; i < targets.length && !reportCancel.current; i++) {
        setStatus(`보고서 이미지 ${i + 1}/${targets.length} (화면이 자동으로 이동합니다)…`);
        const shot = await capture(targets[i].a.expressID, targets[i].b.expressID).catch(() => null);
        if (shot) shots[targets[i].id] = shot;
      }
      const html = clashReportHtml(list, shots, fileOf, { projectName, setA: aSel?.name, setB: bSel?.name, maxShots: 60 });
      downloadReport(`간섭보고서-${new Date().toISOString().slice(0, 10)}.html`, html);
      setStatus(`보고서 저장 완료(.html, 사진 ${Object.keys(shots).length}장 — 브라우저에서 인쇄 → PDF 가능)`);
    } catch (e) {
      setStatus(`보고서 실패: ${errMessage(e)}`);
    } finally {
      setReportBusy(false);
    }
  };

  const compareWith = async (prevId: string) => {
    setCmpWith(prevId); setCmpFilter('all'); setShowResolved(false);
    if (!prevId || !loadedRef.current) { setCmp(null); return; }
    setStatus('이전 결과 불러와 비교하는 중…');
    try {
      const prev = await loadApsClashes(prevId);
      const c = compareClashResults(loadedRef.current, prev);
      setCmp(c);
      const deeper = c.remaining.filter((x) => (x.cur.depth ?? 0) > (x.prev.depth ?? 0) + 0.005).length;
      setStatus(`비교: 신규 ${c.added.length.toLocaleString()} · 잔존 ${c.remaining.length.toLocaleString()}(깊이 증가 ${deeper}) · 해결됨 ${c.resolved.length.toLocaleString()}`);
    } catch (e) { setStatus(`비교 실패: ${errMessage(e)}`); setCmp(null); }
  };
  const cmpIds = useMemo(() => {
    if (!cmp || cmpFilter === 'all') return null;
    const list: ClashPairRef[] = cmpFilter === 'added' ? cmp.added
      : cmp.remaining.filter((x) => cmpFilter === 'remaining' || (x.cur.depth ?? 0) > (x.prev.depth ?? 0) + 0.005).map((x) => x.cur);
    return new Set(list.map((c) => c.id));
  }, [cmp, cmpFilter]);
  const downloadCompare = () => {
    if (!cmp) return;
    const cur = tests.find((t) => t.id === selTest), prev = tests.find((t) => t.id === cmpWith);
    const html = clashCompareHtml(cmp, { current: cur ? `${cur.name} (${new Date(cur.created_at).toLocaleString('ko-KR')})` : '현재 결과',
      previous: prev ? `${prev.name} (${new Date(prev.created_at).toLocaleString('ko-KR')})` : '이전 결과', project: projectName ?? '' });
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = `간섭_비교_${new Date().toISOString().slice(0, 10)}.html`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };
  const visibleRows = useMemo(() => rows.filter((r) => statusFilter.has(r.status) && (!cmpIds || cmpIds.has(r.id))), [rows, statusFilter, cmpIds]);
  const grouped = useMemo(() => groupClashes(visibleRows, groupBy, sortBy), [visibleRows, groupBy, sortBy]);
  const openCount = rows.filter((r) => OPEN_CLASH_STATUSES.includes(r.status)).length;
  const toggleIn = <T,>(set: (f: (p: Set<T>) => Set<T>) => void, v: T) =>
    set((prev) => { const next = new Set(prev); if (next.has(v)) next.delete(v); else next.add(v); return next; });

  const renderTree = (side: 'A' | 'B') => {
    const expand = side === 'A' ? expandA : expandB;
    const setExpand = side === 'A' ? setExpandA : setExpandB;
    const sel = side === 'A' ? aSel : bSel;
    const setSel = side === 'A' ? setASel : setBSel;
    const node = (id: number, depth: number): React.ReactNode => {
      const hasKids = tree.childCount(id) > 0;
      const open = expand.has(id);
      const selected = sel?.id === id && !sel.ids;
      return (
        <div key={id}>
          <div className={`mir-clash__node${selected ? ` is-sel is-${side.toLowerCase()}` : ''}`} style={{ paddingLeft: 4 + depth * 12 }}>
            <button type="button" className="mir-clash__twisty" style={{ visibility: hasKids ? 'visible' : 'hidden' }}
              onClick={() => toggleIn(setExpand, id)} aria-label={open ? '접기' : '펼치기'}>{open ? '▾' : '▸'}</button>
            <span className="mir-clash__name" title={tree.name(id)} onClick={() => setSel(selected ? null : { id, name: tree.name(id) })}>
              {tree.name(id) || `#${id}`}
            </span>
          </div>
          {open && Array.from(tree.children(id)).slice(0, 2000).map((c) => node(c, depth + 1))}
        </div>
      );
    };
    return (
      <div className="mir-clash__side">
        <div className={`mir-clash__side-h is-${side.toLowerCase()}`}>대상 {side}{sel ? ` · ${sel.name}` : ''}
          <HelpTip label={`대상 ${side} 도움말`}>검사할 두 범위 중 {side === 'A' ? '첫째' : '둘째'}. 트리에서 파일·분류·객체 하나를 선택하세요(▸ 로 펼침). A 범위와 B 범위의 객체 간 간섭을 검사합니다. A·B에 같은 범위를 선택하면 해당 범위 내부의 간섭을 검사합니다.</HelpTip>
        </div>
        {sets && (sets.length > 0 || !!selection?.length) && (
          <select className="mir-clash__set" value={sel?.set ?? ''} disabled={!!finding || running} aria-label={`대상 ${side} 선택세트`} onChange={(e) => void takeSet(side, e.target.value)}>
            <option value="">{finding === side ? '찾는 중…' : '선택세트에서 선택'}</option>
            {!!selection?.length && <option value="picked">3D에서 현재 선택한 부재 ({selection.length.toLocaleString()}개)</option>}
            {sel?.set === 'picked' && !selection?.length && <option value="picked">{sel.name}</option>}
            {sets.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.count.toLocaleString()}개)</option>)}
          </select>
        )}
        <div className="mir-clash__tree">{tree.roots.map((r) => node(r, 0))}</div>
      </div>
    );
  };

  let n = 0;
  return (
    <div className="mir-clash" style={{ left: pos.x, top: pos.y }} role="dialog" aria-label="간섭검토">
      <div className="mir-clash__head" onPointerDown={(e) => { if ((e.target as HTMLElement).closest('button')) return; drag.current = { sx: e.clientX, sy: e.clientY, ox: pos.x, oy: pos.y }; }}>
        <strong>간섭검토</strong>
        <span className="muted">{rows.length ? `총 ${rows.length} · 미해결 ${openCount}` : ''}</span>
        <span className="spacer" />
        <button type="button" className="ic-only" onClick={onClose} aria-label="간섭검토 닫기">✕</button>
      </div>
      {view && (
        <div className="mir-clash__views" role="toolbar" aria-label="간섭 보기">
          <span className="muted">보기</span>
          <HelpTip label="보기 도움말">선택한 간섭(A 초록·B 빨강)의 화면 표시 방법.<br /><b>전체 표시</b>: 모든 객체 그대로 · <b>반투명</b>·<b>투명</b>: 나머지 객체를 반투명 처리(「투명」이 투명도가 더 높음) · <b>간섭 객체만</b>: 두 객체만 표시. <b>표시 해제</b>: 색상·반투명 표시를 해제합니다.</HelpTip>
          <span className="mir-seg">
            {CLASH_VIEWS.map(([m, label, title]) => (
              <button key={m} type="button" className={`btn btn--sm${view === m ? ' btn--primary' : ''}`} aria-pressed={view === m} onClick={() => onView(m)} title={title}>{label}</button>
            ))}
          </span>
          <span className="spacer" />
          <button type="button" className="btn btn--sm" onClick={() => onView('clear')} title="간섭 표시 해제">표시 해제</button>
        </div>
      )}
      <div className="mir-clash__body">
        <div className="mir-clash__sec">검사 설정 <span className="muted">— A·B 에서 검사할 범위를 하나씩 선택하세요</span></div>
        <div className="mir-clash__sides">{renderTree('A')}{renderTree('B')}</div>
        <div className="mir-clash__opts">
          <label><span>유형 <HelpTip label="유형 도움말"><b>Hard(하드 간섭)</b>: 두 객체가 실제로 겹친 하드 간섭만 검출합니다.<br /><b>Clearance(이격 간섭)</b>: 접촉하지 않아도 이격거리가 허용오차 미만인 곳까지 검출합니다(안전 이격·시공 여유 검토).</HelpTip></span>
            <select value={type} onChange={(e) => setType(e.target.value as ClashType)}>
              <option value="hard">Hard(하드 간섭)</option>
              <option value="clearance">Clearance(이격 간섭)</option>
            </select>
          </label>
          <label><span>허용오차(m) <HelpTip label="허용오차 도움말"><b>Hard</b>: 간섭깊이가 이 값 미만이면 간섭에서 제외합니다(접촉·모델링 오차 제외, 통상 0.01 m).<br /><b>Clearance</b>: 두 객체의 이격거리가 이 값 미만이면 간섭으로 판정합니다.</HelpTip></span>
            <input type="number" step="0.001" min={0} value={tolerance} onChange={(e) => setTolerance(Math.max(0, Number(e.target.value)))} />
          </label>
          <label className="mir-clash__check" title="동일 파일 내부 부재 간 검사를 제외합니다(파일 간 간섭만 검사). 검사량이 크게 줄어듭니다.">
            <input type="checkbox" checked={skipSameFile} onChange={(e) => setSkipSameFile(e.target.checked)} disabled={running} />같은 파일끼리 제외
            <HelpTip label="같은 파일끼리 제외 도움말">사용 시(기본) 동일 파일 내부 객체 간 검사를 제외하고 <b>파일과 파일 사이</b> 간섭만 검출합니다. 분야별 모델 내부 간섭을 제외해 검사 결과와 시간을 크게 줄입니다. 동일 파일 내부 간섭도 검토하려면 해제하세요.</HelpTip>
          </label>
          <button type="button" className="btn btn--sm btn--primary" onClick={() => void run()} disabled={running || !aSel || !bSel}>
            {running ? '검사 중…' : '간섭 검사 실행'}
          </button>
          {running && <button type="button" className="btn btn--sm" onClick={() => { cancelRef.current = true; }}>중지</button>}
        </div>
        {progress && <div className="muted mir-clash__progress">{progress.phase} · {Math.round(progress.ratio * 100)}%</div>}
        {rows.length > 0 && canEdit && (
          <input className="mir-clash__savename" value={saveName} onChange={(e) => setSaveName(e.target.value)} placeholder="저장 제목(예: 교각 vs 거푸집 간섭 검토)" />
        )}
        <div className="mir-clash__sec">결과{rows.length > 0 && <span className="muted"> — {rows.length.toLocaleString()}건</span>}
          <HelpTip label="결과 도움말">
            <b>저장</b>: 결과를 저장하면 다시 불러올 수 있고, 이슈와 연결해 조치 상태를 함께 관리합니다(이슈로 등록하면 자동 저장).<br />
            <b>각 행 오른쪽 숫자(m)</b>: Hard 는 <b>간섭깊이</b> — 한 객체가 다른 객체 내부로 들어간 최대 깊이(표면 표본점 기준 추정값), Clearance는 두 객체의 이격거리.<br />
            <b>CSV·보고서</b>: 현재 표시된 결과(필터·정렬 적용)를 엑셀용 표·사진 보고서로 다운로드합니다.
          </HelpTip>
        </div>
        <div className="mir-clash__row">
          <select value={selTest} onChange={(e) => void loadTest(e.target.value)} aria-label="저장된 결과 불러오기">
            <option value="">저장된 결과 불러오기…</option>
            {tests.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          {canEdit && selTest && <button type="button" className="btn btn--sm mir-clash__danger" onClick={() => void removeTest(selTest)} title="불러온 결과 삭제">삭제</button>}
          {canEdit && <button type="button" className="btn btn--sm" onClick={() => void save()} disabled={!rows.length} title="결과 저장">저장</button>}
          <button type="button" className="btn btn--sm" onClick={() => downloadCsv('clash.csv', clashesToCsv(rows))} disabled={!rows.length}>CSV</button>
          <button type="button" className="btn btn--sm" onClick={() => void exportReport(grouped.flatMap((g) => g.rows))} disabled={!rows.length || reportBusy}
            title="표시된 결과(필터·정렬 적용) 최대 60건을 사진과 함께 .html 보고서로 저장">{reportBusy ? '보고서 작성 중…' : '보고서'}</button>
          {reportBusy && <button type="button" className="btn btn--sm" onClick={() => { reportCancel.current = true; }}>이미지 캡처 중지</button>}
          {dbBacked && rows.length > 0 && (
            <button type="button" className="btn btn--sm" onClick={() => void remeasure()} disabled={running}
              title="불러온 결과의 간섭깊이를 현재 계산 방식으로 재계산합니다(12-08 계산 방식 수정 전에 저장한 결과는 값이 부정확할 수 있음)">간섭깊이 재계산</button>
          )}
        </div>
        {dbBacked && selTest && tests.length > 1 && (
          <div className="mir-clash__row mir-clash__cmp">
            <select value={cmpWith} onChange={(e) => void compareWith(e.target.value)} aria-label="이전 결과와 비교">
              <option value="">이전 결과와 비교…</option>
              {tests.filter((t) => t.id !== selTest).map((t) => <option key={t.id} value={t.id}>{t.name} · {new Date(t.created_at).toLocaleDateString('ko-KR')}</option>)}
            </select>
            <HelpTip label="비교 도움말">
              불러온 결과와 선택한 이전 결과를 <b>동일 부재 조합</b>(부재 고유 ID, 순서 무관)으로 비교합니다.<br />
              <b>신규</b>: 현재 결과에만 있음 · <b>잔존</b>: 두 결과 모두에 있음(<b>깊이 증가</b> = 간섭깊이가 커짐) · <b>해결됨</b>: 이전 결과에만 있음(모델 수정으로 해소).
            </HelpTip>
            {cmp && (<>
              <span className="mir-seg" role="group" aria-label="비교 결과 필터">
                {([['all', `전체 ${rows.length.toLocaleString()}`], ['added', `신규 ${cmp.added.length.toLocaleString()}`],
                  ['remaining', `남음 ${cmp.remaining.length.toLocaleString()}`],
                  ['deeper', `깊이 증가 ${cmp.remaining.filter((x) => (x.cur.depth ?? 0) > (x.prev.depth ?? 0) + 0.005).length.toLocaleString()}`]] as const).map(([k, label]) => (
                  <button key={k} type="button" className={`btn btn--sm${cmpFilter === k ? ' btn--primary' : ''}`} aria-pressed={cmpFilter === k} onClick={() => setCmpFilter(k)}>{label}</button>
                ))}
              </span>
              <button type="button" className={`btn btn--sm${showResolved ? ' btn--primary' : ''}`} aria-pressed={showResolved} onClick={() => setShowResolved((v) => !v)}
                title="이전 결과에만 있는 간섭(해결됨) 목록">해결됨 {cmp.resolved.length.toLocaleString()}</button>
              <button type="button" className="btn btn--sm" onClick={downloadCompare} title="신규·잔존·해결됨을 표로 정리한 .html 보고서">비교 보고서</button>
            </>)}
          </div>
        )}
        {cmp && showResolved && (
          <ul className="mir-clash__resolved" aria-label="해결된 간섭">
            {cmp.resolved.slice(0, 300).map((c) => (
              <li key={c.id}><span className="mir-clash__ok">해결</span> {c.name_a || c.global_id_a} ↔ {c.name_b || c.global_id_b}
                <span className="muted"> · 이전 깊이 {(c.depth ?? 0).toFixed(3)} m · {CLASH_STATUS_LABEL[c.status]}</span></li>
            ))}
            {cmp.resolved.length > 300 && <li className="muted">외 {(cmp.resolved.length - 300).toLocaleString()}건 — 비교 보고서에 모두 있습니다.</li>}
            {!cmp.resolved.length && <li className="muted">해결된 간섭이 없습니다.</li>}
          </ul>
        )}
        {rows.length > 0 && (
          <div className="mir-clash__row">
            <HelpTip label="그룹·정렬 도움말"><b>그룹</b>: 결과를 카테고리(분류 조합)·모델(A 객체)·상태별로 묶어 봅니다.<br /><b>정렬</b>: 검출 순서, 간섭깊이 큰/작은 순, 상태 순.</HelpTip>
            <select value={groupBy} onChange={(e) => setGroupBy(e.target.value as ClashGroupBy)}>
              {(Object.keys(GROUP_BY_LABEL) as ClashGroupBy[]).map((k) => <option key={k} value={k}>그룹: {GROUP_BY_LABEL[k]}</option>)}
            </select>
            <select value={sortBy} onChange={(e) => setSortBy(e.target.value as ClashSortBy)}>
              {(Object.keys(SORT_BY_LABEL) as ClashSortBy[]).map((k) => <option key={k} value={k}>정렬: {SORT_BY_LABEL[k]}</option>)}
            </select>
            <span className="mir-clash__chips" role="group" aria-label="상태별 필터 (클릭하여 표시/숨김)">
              <span className="muted">상태</span>
              <HelpTip label="상태 도움말">간섭 처리 단계: <b>신규 → 검토중 → 검토완료 → 수정중 → 완료</b>, 그리고 <b>보류</b>. 상태를 클릭하면 해당 단계 결과를 표시하거나 숨깁니다. 이슈로 등록한 간섭은 협업·이슈의 상태와 함께 변경됩니다.</HelpTip>
              {CLASH_STATUSES.map((s) => (
                <button key={s} type="button" aria-pressed={statusFilter.has(s)} className={`mir-clash__chip is-${s}${statusFilter.has(s) ? ' is-on' : ''}`} onClick={() => toggleIn(setStatusFilter, s)}
                  title={`${CLASH_STATUS_LABEL[s]} 결과 ${statusFilter.has(s) ? '숨기기' : '표시'}`}>
                  <i aria-hidden />{CLASH_STATUS_LABEL[s]} <b>{rows.filter((r) => r.status === s).length.toLocaleString()}</b>
                </button>
              ))}
            </span>
          </div>
        )}
        <div className="mir-clash__list">
          {grouped.map((g) => (
            <div key={g.key}>
              {groupBy !== 'none' && (
                <button type="button" className="mir-clash__group" onClick={() => toggleIn(setCollapsed, g.key)}>
                  {collapsed.has(g.key) ? '▸' : '▾'} {g.label} · 미해결 {g.open}/{g.rows.length}
                </button>
              )}
              {!collapsed.has(g.key) && g.rows.map((r) => {
                n += 1;
                if (n > shown) return null;
                return (
                  <div key={r.id} data-clash-row={r.id} className={`mir-clash__item${r.id === activeId ? ' is-active' : ''}`}>
                    <div className="mir-clash__item-h" onClick={() => show(r)}>
                      <span className="muted">#{n}</span>
                      <span className="mir-clash__pair"><b className="is-a">A</b> {r.a.name || r.a.category} ↔ <b className="is-b">B</b> {r.b.name || r.b.category}</span>
                      <span className="muted">{r.depth.toFixed(3)}m</span>
                    </div>
                    <div className="mir-clash__row">
                      <select value={r.status} disabled={!canEdit} onChange={(e) => void changeStatus(r, e.target.value as ClashStatus)}>
                        {CLASH_STATUSES.map((s) => <option key={s} value={s}>{CLASH_STATUS_LABEL[s]}</option>)}
                      </select>
                      {r.issueId
                        ? <button type="button" className="mir-clash__linked" title="협업·이슈에서 이 이슈 열기 (간섭 상태와 이슈 상태는 함께 변경됩니다)"
                            onClick={() => navigate(`/project/${projectId}/issues`, { state: { focusIssueId: r.issueId } })}>
                            이슈{issueLabel(r.issueId) ? `: ${issueLabel(r.issueId)}` : ' 등록됨'} ↗</button>
                        : canEdit && <button type="button" className="btn btn--sm btn--primary" onClick={() => void openIssue(r)}>이슈로 등록</button>}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
          {visibleRows.length > shown && (
            <button type="button" className="btn btn--sm mir-clash__more" onClick={() => setShown((v) => v + SHOW_STEP)}>
              더 보기 ({shown.toLocaleString()} / {visibleRows.length.toLocaleString()}건 표시 중)
            </button>
          )}
        </div>
        {status && <div className="muted mir-clash__status">{status}</div>}
      </div>

      {issueFor && (
        <div className="mir-clash__modal">
          <div className="mir-clash__modal-box">
            <strong>간섭 → 이슈</strong>
            <label>제목<input value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} /></label>
            <label>내용<textarea value={form.desc} rows={4} onChange={(e) => setForm((f) => ({ ...f, desc: e.target.value }))} /></label>
            <div className="mir-clash__row">
              <label>항목
                <select value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}>
                  <option value="">미지정</option>
                  {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
              <label>유형
                <select value={form.type} onChange={(e) => setForm((f) => ({ ...f, type: e.target.value as IssueType }))}>
                  {ISSUE_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
                </select>
              </label>
            </div>
            <div className="mir-clash__row">
              <label>우선순위
                <select value={form.priority} onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value as IssuePriority }))}>
                  {ISSUE_PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
                </select>
              </label>
              <label>마감일<input type="date" value={form.due} onChange={(e) => setForm((f) => ({ ...f, due: e.target.value }))} /></label>
            </div>
            <label>담당자
              <select value={form.assignee} onChange={(e) => setForm((f) => ({ ...f, assignee: e.target.value }))}>
                <option value="">미지정</option>
                {members.map((m) => <option key={m.id} value={m.id}>{memberLabel(m)}</option>)}
              </select>
            </label>
            <label className="mir-clash__attach">
              <input type="checkbox" checked={attach} disabled={!shot} onChange={(e) => setAttach(e.target.checked)} />
              현재 화면 사진 첨부 {shot ? '' : '(캡처 중…)'}
            </label>
            {shot && <img src={shot} alt="간섭 화면" className="mir-clash__shot" />}
            <div className="mir-clash__acts">
              <button type="button" className="btn btn--sm" onClick={() => setIssueFor(null)}>취소</button>
              <button type="button" className="btn btn--sm btn--primary" onClick={() => void submitIssue()} disabled={!form.title.trim() || saving}>
                {saving ? '생성 중…' : '생성'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
