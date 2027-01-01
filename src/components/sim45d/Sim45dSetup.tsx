import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccFilePicker, type PickedAccFile } from '../AccFilePicker';
import { useLocation } from 'react-router-dom';
import { UiIcon } from '../icons/UiIcon';
import { errMessage } from '../../lib/errors';
import { useAuth } from '../../auth/AuthProvider';
import {
  NEED_LABEL, STEPS, STRUCTURE_KIND_LABEL, acceptsFile, addFile, appendLog, emptySetup, readyToView, removeFile, setSkipped, slotDef, stepDef, stepStatus,
  type SetupData, type SlotDef, type SlotKey, type StepKey, type StructureKind,
} from '../../lib/sim45d/setup';
import { createSetup, deleteSetup, listSetups, saveSetup, type SetupRecord, type SetupWhere } from '../../lib/sim45d/setupStore';
import type { Sim45d } from './useSim45d';
import { DesignStep } from './steps/DesignStep';
import { DraftStep } from './steps/DraftStep';
import { LinkStep } from './steps/LinkStep';
import { P6Step } from './steps/P6Step';
import { ReportStep } from './steps/ReportStep';
import { ExportStep } from './steps/ExportStep';
import type { StepProps } from './steps/common';
import { McpConnect } from './McpConnect';
import { ClaudeAssistant } from './ClaudeAssistant';
import { AiConnectContext, claudeAsk, type AiConnect } from './steps/aiConnect';
import { openClaude } from '../../lib/claudePopup';
import { adoptedPlan, confirmedSource, NO_CONFIRMED, planXerBytes, planXerName } from '../../lib/sim45d/confirmed';
import { buildXer, readSchedule, type P6Schedule } from '../../lib/p6/schedule';
import { uploadedSchedule } from '../../lib/sim45d/confirmedLoad';
import { fetchModelObjects, type ModelObject } from '../../lib/sim45d/modelObjects';
import { compareWithModel } from '../../lib/sim45d/qtyCompare';
import { allChecks, checkSummary, VERDICT_LABEL } from '../../lib/sim45d/qtyCheck';
import { QTY_TOLERANCE } from '../../lib/sim45d/types';
import type { QtyCheckSource } from './QtyCheckPanel';
import type { ModelActuals } from '../../lib/sim45d/modelActuals';
import { dailyActuals, dailyToActuals } from '../../lib/sim45d/today';
import { setupActuals } from '../../lib/sim45d/setupActuals';
import { listDailyProgress } from '../../lib/sim45d/todayData';
import { splitActivities, splitQuantities } from '../../lib/sim45d/qtySplit';
import { expandSpans } from '../../lib/sim45d/spans';
import { useDevice } from '../../lib/device';

/**
 * 「공정·공사비 (4D/5D)」 단계형 진행(D30): 위쪽 단계 바 + 3D 위에 펼치는 단계 시트.
 * 4D/5D 단계를 누르면 시트를 접고 3D(+하단 도크)를 본다 — 3D 는 내내 열려 있어 다시 불러오지 않는다.
 * 자료는 자료관리(ACC)에서 고르거나 그 자리에서 올린다(폴더 선택·새 폴더). 진행 상태는 대상별로 DB(0040)에.
 * 「보기」(4D/5D)와 「준비」(단계 1~9)를 나눈다: 준비가 끝난 대상은 바로 보기로 열리고, 휴대폰·태블릿은 보기만(D45).
 */
const UI_KEY = (projectId: string) => `mir.sim45d.setup-ui.${projectId}`;
type UiState = { setupId: string | null; step: StepKey };

function readUi(projectId: string): UiState | null {
  try {
    const v = JSON.parse(localStorage.getItem(UI_KEY(projectId)) ?? 'null');
    return v && STEPS.some(s => s.key === v.step) ? { setupId: typeof v.setupId === 'string' ? v.setupId : null, step: v.step } : null;
  } catch { return null; }
}
function writeUi(projectId: string, ui: UiState) {
  try { localStorage.setItem(UI_KEY(projectId), JSON.stringify(ui)); } catch { /* 비공개 창 */ }
}

const FILE_GROUPS: { title: string; slots: SlotKey[] }[] = [
  { title: '설계 보고서·도면', slots: ['overview', 'plan', 'bridgeDesign', 'drawings'] },
  { title: '수량·내역', slots: ['qto', 'qtoSummary', 'boq'] },
  { title: 'BIM 모델', slots: ['model', 'viewModel'] },
  { title: '기준 자료', slots: ['ipsStandard'] },
];

const fmtSize = (n: number | null) => (n == null ? '' : n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);

export function Sim45dSetup({ projectId, canEdit, sim, tools }: {
  projectId: string; canEdit: boolean; sim: Sim45d;
  /** 새 배치(D55): 보는 동안 이 막대 하나에 배치 단추와 3D 도구를 함께 둔다. */
  tools?: ReactNode;
}) {
  const { profile } = useAuth();
  const [records, setRecords] = useState<SetupRecord[]>([]);
  const [where, setWhere] = useState<SetupWhere>('db');
  const [loaded, setLoaded] = useState(false);
  const [ui, setUi] = useState<UiState>(() => readUi(projectId) ?? { setupId: null, step: 'target' });
  // 휴대폰·태블릿: 단계 시트 없이 보기만(D45).
  const field = useDevice() !== 'pc';
  const viewOnly = useRef(field);
  useEffect(() => { viewOnly.current = field; if (field) setUi(u => (u.step === 'sim' ? u : { ...u, step: 'sim' })); }, [field]);
  /** 통합모델(3D) 부재 카드에서 「이 작업 보기」로 들어왔으면 그 대상·작업. */
  const linked = (useLocation().state as { simFocus?: { setup: string; code: string } } | null)?.simFocus ?? null;
  const focus = useRef(linked);
  /** 보기에서 「준비」로 돌아갈 단계. */
  const lastPrep = useRef<StepKey>('target');
  const [status, setStatus] = useState('');
  const [picker, setPicker] = useState<{ slot: SlotKey; upload: boolean } | null>(null);
  const [newName, setNewName] = useState('');
  const [newKind, setNewKind] = useState<StructureKind>('bridge');
  const [busy, setBusy] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [assistOpen, setAssistOpen] = useState(false);
  /** 다른 곳(다른 창·AI 연결)에서 바뀐 것을 다시 불러오면 올려 단계 화면을 새로 그린다. */
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    listSetups(projectId)
      .then(r => {
        if (!alive) return;
        setRecords(r.records);
        setWhere(r.where);
        setUi(u => {
          const wanted = r.records.find(x => x.id === focus.current?.setup);
          if (wanted) return { setupId: wanted.id, step: 'sim' };
          const cur = r.records.find(x => x.id === u.setupId) ?? r.records.find(x => readyToView(x.data)) ?? r.records[0] ?? null;
          if (!cur) return { setupId: null, step: 'target' };
          // 준비 중이던 단계가 있으면 이어서, 아니면(처음·대상 고르기에서 나감) 준비가 끝난 대상은 보기로.
          const resume = cur.id === u.setupId && u.step !== 'target' && !viewOnly.current;
          return { setupId: cur.id, step: resume ? u.step : readyToView(cur.data) || viewOnly.current ? 'sim' : 'target' };
        });
      })
      .catch(e => alive && setStatus(errMessage(e)))
      .finally(() => alive && setLoaded(true));
    return () => { alive = false; };
  }, [projectId]);

  useEffect(() => { writeUi(projectId, ui); }, [projectId, ui]);

  // 창으로 돌아오거나 AI 도우미가 Claude 의 저장을 보면 다시 읽는다 — AI 연결(MCP)·다른 사람이 저장한 것이 보이게.
  // 내용이 같으면 그대로 둔다.
  const recordsRef = useRef(records);
  useEffect(() => { recordsRef.current = records; }, [records]);
  const refresh = useCallback(() => {
    listSetups(projectId).then(r => {
      const cur = recordsRef.current;
      const changed = r.records.length !== cur.length || r.records.some(x => cur.find(c => c.id === x.id)?.updatedAt !== x.updatedAt);
      if (!changed) return;
      setRecords(r.records);
      setReload(n => n + 1);
    }).catch(() => { /* 다음 기회에 */ });
  }, [projectId]);
  useEffect(() => {
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [refresh]);

  const rec = records.find(r => r.id === ui.setupId) ?? null;
  const data = rec?.data ?? emptySetup();
  const name = rec?.name ?? '';
  const sheetOpen = ui.step !== 'sim';
  useEffect(() => { if (ui.step !== 'sim') lastPrep.current = ui.step; }, [ui.step]);
  /** 확정 공정표를 연 대상(8단계 자동 열기가 한 번만). */
  const openedFor = useRef<string | null>(null);
  const go = (step: StepKey) => setUi(u => ({ ...u, step }));

  // 단계 화면의 AI 버튼 → 내 Claude 창(팝업) + AI 도우미 패널(D32). 보기 권한만 있으면 넘기지 않는다(저장 못 함).
  const aiConnect = useMemo<AiConnect | null>(() => (canEdit ? {
    askClaude: (task, extra) => { openClaude(claudeAsk(task, name, extra)); setAssistOpen(true); },
    openConnect: () => setMcpOpen(true),
  } : null), [canEdit, name]);

  const persist = useCallback(async (next: SetupData): Promise<boolean> => {
    if (!rec) return false;
    setRecords(rs => rs.map(r => (r.id === rec.id ? { ...r, data: next } : r)));
    try {
      const saved = await saveSetup(projectId, { ...rec, data: next }, where);
      setRecords(rs => rs.map(r => (r.id === saved.id ? saved : r)));
      return true;
    } catch (e) {
      setStatus(`저장 실패: ${errMessage(e)}`);
      return false;
    }
  }, [projectId, rec, where]);

  /** 고른(또는 한 번에 올린) 파일을 칸에 넣는다 — 한 번에 저장해야 여러 개가 서로를 덮어쓰지 않는다. */
  const onPick = (slot: SlotKey, files: PickedAccFile[]) => {
    setPicker(null);
    const def = slotDef(slot);
    const ok = files.filter(f => acceptsFile(slot, f.name));
    const wrong = files.filter(f => !acceptsFile(slot, f.name));
    if (!ok.length) { setStatus(`${def.label} 항목에 사용할 수 없는 형식입니다: ${wrong.map(f => f.name).join(', ')}`); return; }
    const take = def.multiple ? ok : ok.slice(-1);
    const pickedAt = new Date().toISOString();
    void persist(take.reduce((d, f) => addFile(d, slot, {
      accProjectId: f.accProjectId, accItemId: f.accItemId, name: f.name, folderNames: f.folderNames, size: f.size, pickedAt,
      ...(f.accUrn ? { urn: f.accUrn } : {}),
    }), data));
    setStatus([
      `${def.label}: ${take.map(f => f.name).join(', ')}`,
      ok.length > take.length ? `1개 파일만 등록하는 항목이므로 마지막 파일만 등록함(나머지는 자료관리에 보관)` : '',
      wrong.length ? `형식이 맞지 않는 ${wrong.length}개는 자료관리에만 등록됨` : '',
    ].filter(Boolean).join(' · '));
  };

  const create = async () => {
    const n = newName.trim();
    if (!n || busy) return;
    setBusy(true);
    try {
      const r = await createSetup(projectId, n, { ...emptySetup(), kind: newKind }, where);
      setRecords(rs => [r, ...rs]);
      setUi({ setupId: r.id, step: 'files' });
      setNewName('');
      setStatus(`대상 추가: ${r.name}`);
    } catch (e) {
      setStatus(errMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (r: SetupRecord) => {
    if (!window.confirm(`'${r.name}' 진행 상태를 삭제할까요? (자료관리의 파일은 그대로 둡니다)`)) return;
    try {
      await deleteSetup(projectId, r.id, where);
      setRecords(rs => rs.filter(x => x.id !== r.id));
      setUi(u => (u.setupId === r.id ? { setupId: null, step: 'target' } : u));
    } catch (e) {
      setStatus(errMessage(e));
    }
  };

  // 6단계 연결은 4D 색칠에 쓴다(3D 뷰어가 화면 모델 객체로 찾음).
  const { setSavedLinks, setModelActuals, setSplit, setQty, split, schedule: openSchedule, setTargetModels, setViewing } = sim;
  const allLinks = useMemo(() => (data.links ?? []).flatMap(l => l.links), [data.links]);
  useEffect(() => { setSavedLinks(allLinks); }, [allLinks, setSavedLinks]);
  // 8단계 3D 는 2단계 자료에서 고른 모델을 연다(그 화면에서 다른 파일을 고르지 않음 — 사용자 11-02): 4D 화면 모델(통합 모델)이 있으면 그것, 없으면 BIM 모델.
  const viewFiles = data.files.viewModel, modelFiles = data.files.model;
  useEffect(() => { setTargetModels([...(viewFiles ?? []), ...(modelFiles ?? [])].filter(f => f.urn)); }, [viewFiles, modelFiles, setTargetModels]);
  useEffect(() => { setViewing(!sheetOpen); }, [sheetOpen, setViewing]);
  // 저장된 수량분개 → 지금 연 공정표의 작업별 공사비·5D 내역(배분은 엔진이 다시 계산)
  const qtySplit = data.qtySplit, site = data.site, wbsRoot = data.links?.[0]?.wbsRoot;
  useEffect(() => {
    setSplit(qtySplit && openSchedule ? splitQuantities(qtySplit, name, splitActivities(openSchedule, wbsRoot), site) : null);
  }, [qtySplit, openSchedule, name, site, wbsRoot, setSplit]);
  // 기존(수량분개한 설계 수량) ↔ BIM(연결 객체의 체적·개수) — 모델 객체는 공정표를 열 때 실적과 함께 읽은 것
  const [modelObjects, setModelObjects] = useState<ModelObject[] | null>(null);
  useEffect(() => {
    setQty(split && modelObjects && openSchedule ? compareWithModel(split, modelObjects, allLinks, new Set(openSchedule.activities.map(a => a.code))) : []);
  }, [split, modelObjects, openSchedule, allLinks, setQty]);
  // 개소마다 산출서 ↔ 모델(사람이 판정 — 사용자 12-29)
  const checks = useMemo(() => (split && modelObjects && openSchedule
    ? allChecks(split, splitActivities(openSchedule, wbsRoot), new Set(openSchedule.activities.map(a => a.code)), modelObjects, allLinks) : null),
  [split, modelObjects, openSchedule, allLinks, wbsRoot]);
  const saveCheck = useRef<QtyCheckSource['save']>(async () => {});
  saveCheck.current = async (key, v) => {
    const row = checks?.find(r => r.key === key);
    if (!row) return;
    const { [key]: _old, ...rest } = data.qtyChecks ?? {};
    const at = new Date().toISOString(), by = profile?.full_name ?? profile?.username ?? '';
    const qtyChecks = v ? { ...rest, [key]: { ...v, by, at, design: row.design, model: row.model } } : rest;
    const left = checkSummary(checks!, qtyChecks, QTY_TOLERANCE);
    const ok = await persist(appendLog({ ...data, qtyChecks, qtyOpen: { at, off: left.off, todo: left.todo } }, by || '담당자', `수량 차이 ${row.place} ${row.part} ${row.item} — ${v ? VERDICT_LABEL[v.verdict] : '판정 삭제'}`));
    if (!ok) throw new Error('서버에 연결되지 않았거나 권한이 없습니다.');
  };
  const { setCheck, checkAsk } = sim, savedChecks = data.qtyChecks, mayEdit = canEdit && !!rec;
  useEffect(() => { setCheck(checks ? { target: name, rows: checks, saved: savedChecks ?? {}, canEdit: mayEdit, save: (k, v) => saveCheck.current(k, v) } : null); }, [checks, savedChecks, mayEdit, name, setCheck]);
  useEffect(() => { if (checkAsk) go('sim'); }, [checkAsk]);

  /**
   * 모델의 현장 실적(A5 실시)을 연 공정표에 넣는다(3번 결정) — 모델 속성을 읽어(1~2초) 6단계 연결 → 모델 코드 → (개략 IPS 면) 규칙 연결로
   * 작업에 잇는다. 실패해도 공정표는 그대로 쓴다.
   */
  const loadActuals = async (d: SetupData, s: P6Schedule) => {
    const codes = new Set(s.activities.map(a => a.code));
    // 메뉴 연계 ③: 공사일보에 적은 공정 실적(진행·완료) — 처음 적힌 날이 실적 시작, 「완료」로 적힌 날이 실적 완료.
    const setupId = rec?.id;
    let daily: ModelActuals | null = null;
    if (setupId) {
      try { daily = dailyToActuals(dailyActuals(await listDailyProgress(projectId), setupId), codes); } catch { daily = null; }
    }
    const dailyNote = daily ? ` · 공사일보 실적 ${daily.byCode.size}개 작업에 반영` : '';
    sim.setDailyInfo(daily ? { acts: daily.byCode.size, done: [...daily.byCode.values()].filter(a => a.finish).length, latest: daily.latest } : null);
    const models = (d.files.model ?? []).filter(m => m.urn);
    if (!models.length) {
      setModelActuals(daily);
      if (dailyNote) setStatus(st => `${st}${dailyNote}`);
      return;
    }
    try {
      const objects = (await Promise.all(models.map(m => fetchModelObjects(m.urn!, () => {})))).flat();
      setModelObjects(objects);
      const { model: m, merged } = setupActuals(d, s, objects, daily);
      setModelActuals(merged);
      if (m?.byCode.size) setStatus(st => `${st} · 모델 실적(A5 실시) ${m.byCode.size}개 작업에 반영(객체 ${m.linked}/${m.dated})`);
      if (dailyNote) setStatus(st => `${st}${dailyNote}`);
    } catch (e) {
      setModelActuals(daily);
      setStatus(st => `${st} · 모델 실적은 읽지 못함(${errMessage(e)})${dailyNote}`);
    }
  };

  /** 공정표를 연 뒤 3D 를 대상에 맞추게 한다. 부재 카드에서 온 작업은 실적까지 넣은 뒤에(실적이 기준일을 옮긴다). */
  const frameAround = async (actuals: () => Promise<void>) => {
    const id = rec?.id;
    const code = id && focus.current?.setup === id ? focus.current.code : null;
    if (id && !code) sim.setTarget({ key: id, focusCode: null });
    await actuals();
    if (id && code && openedFor.current === id) { sim.setTarget({ key: `${id}|${code}`, focusCode: code }); focus.current = null; }
  };

  // 대상을 읽는 중이거나 곧 열 공정표가 있으면 「여는 중」으로 둔다 — 끝나면 openP6 이 내린다.
  const { setOpening } = sim;
  const toOpen = !loaded || (!!rec && !!confirmedSource(data));
  useEffect(() => { setOpening(toOpen && !(loaded && openedFor.current === rec?.id)); }, [toOpen, loaded, rec?.id, setOpening]);

  // 확정 공정표 열기: P6 수정본을 올렸으면 그것, 아니면 채택한 개략 IPS 를 지금 입력으로 다시 만들어 연다(D34). `next`: 방금 저장한 상태.
  const openP6 = async (next?: SetupData) => {
    const d = next ?? data;
    openedFor.current = rec?.id ?? null;
    setOpening(true);
    try { await openConfirmed(d); } finally { setOpening(false); }
  };
  const openConfirmed = async (d: SetupData) => {
    const f = d.files.p6?.[0];
    if (!f) {
      try {
        const r = adoptedPlan(d);
        if (!r || !d.plan?.adopted) { sim.close(); setStatus(NO_CONFIRMED); return; }
        const xer = planXerBytes(r);
        await sim.openXer(new File([xer as BlobPart], planXerName(d.site?.code, d.plan.adopted.title)), d.spans);
        setStatus(`확정 공정표를 열었습니다: 채택한 개략 IPS(${d.plan.adopted.title}) — 아래 결과를 확인하세요. 3D 모델은 8단계 「4D/5D」에서 확인합니다.`);
        await frameAround(() => loadActuals(d, expandSpans(readSchedule(buildXer(r.draft)), d.spans)));
      } catch (e) {
        setStatus(`공정표 작성 실패: ${errMessage(e)}`);
      }
      return;
    }
    setBusy(true);
    setStatus(`공정표 여는 중: ${f.name}`);
    try {
      const read = (await uploadedSchedule(d))!; // 엑셀은 열 맞춤대로 읽어 XER 로 바꾼 것
      await sim.openXer(new File([read.xer as BlobPart], f.name), d.spans);
      // 시트를 접지 않는다 — 바로 아래에 검토 결과가 나온다(3D 는 '4D/5D' 단계에서).
      setStatus(`공정표를 열었습니다: ${f.name}${read.sheet ? ` (엑셀 — 작업 ${read.schedule.activities.length.toLocaleString()}개)` : ''} — 아래 검토 결과를 확인하세요. 3D 모델은 8단계 「4D/5D」에서 확인합니다.`);
      await frameAround(() => loadActuals(d, read.schedule));
    } catch (e) {
      setStatus(`공정표 열기 실패: ${errMessage(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const statuses = useMemo(() => new Map(STEPS.map(s => [s.key, stepStatus(data, s.key, name)])), [data, name]);
  const idx = STEPS.findIndex(s => s.key === ui.step);
  const step = stepDef(ui.step);
  const cur = statuses.get(ui.step);
  // 이전·다음은 건너뛴 단계를 넘어간다(단계 바에서는 언제든 열 수 있음).
  const nextStep = STEPS.slice(idx + 1).find(s => statuses.get(s.key)?.state !== 'skipped');
  const prevStep = [...STEPS.slice(0, Math.max(0, idx))].reverse().find(s => statuses.get(s.key)?.state !== 'skipped');
  const skip = (steps: StepKey[], on: boolean) => void persist(setSkipped(data, steps, on));
  /** 진행 방식: 새로 만들기(3·4단계 진행) / 이미 짠 공정표로(3·4단계 건너뛰고 5단계에 올려 검토). */
  const existingPath = !!data.skipped?.includes('design') && !!data.skipped?.includes('draft');
  const choosePath = (existing: boolean) => {
    void persist(setSkipped(data, ['design', 'draft'], existing));
    setStatus(existing
      ? '기작성 공정표로 진행 — 자료(모델 등)를 선택한 뒤 5단계 「공정표 검토」에서 공정표(XER · 엑셀)를 등록하면 AI 가 검토합니다. 3·4단계는 이후에도 진행할 수 있습니다.'
      : '신규 작성 — 자료 → 설계현황 → 개략 IPS(안 채택 = 확정 공정표) 순서로 진행합니다.');
    go('files');
  };
  const needRecord = !rec && ui.step !== 'target' && ui.step !== 'sim';
  const editable = canEdit && !!rec;

  const slotCard = (def: SlotDef) => {
    const files = data.files[def.key] ?? [];
    return (
      <div key={def.key} className={`sim-setup__slot${files.length ? ' is-filled' : ''}`}>
        <div className="sim-setup__slot-head">
          <strong>{def.label}</strong>
          <span className={`sim-setup__need is-${def.need}`}>{NEED_LABEL[def.need]}</span>
          {def.multiple && <span className="muted sim-setup__multi">여러 개</span>}
        </div>
        <div className="muted sim-setup__hint">{def.hint}</div>
        <div className="muted sim-setup__ext">형식: {def.accept.join(', ')}</div>
        {files.length > 0 && (
          <ul className="sim-setup__files">
            {files.map(f => (
              <li key={f.accItemId}>
                <span className="sim-setup__fmeta">
                  <span className="sim-setup__fname" title={f.name}>{f.name}</span>
                  <span className="muted sim-setup__fpath" title={f.folderNames.join(' / ')}>{f.folderNames.join(' / ')}{f.size != null ? ` · ${fmtSize(f.size)}` : ''}</span>
                </span>
                {editable && (
                  <button type="button" className="sim-setup__x" aria-label={`${f.name} 제외`} title="이 항목에서 제외(자료관리 파일은 유지)"
                    onClick={() => void persist(removeFile(data, def.key, f.accItemId))}>✕</button>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="sim-setup__slot-actions">
          <button className="btn btn--sm" disabled={!editable} title={editable ? '자료관리에 있는 파일 선택' : '실무자 이상만 변경할 수 있습니다'}
            onClick={() => setPicker({ slot: def.key, upload: false })}>
            <UiIcon name="folder" size={14} /> 자료관리에서 선택
          </button>
          <button className="btn btn--sm" disabled={!editable} title={editable ? '폴더를 선택하거나 새로 만들어 업로드' : '실무자 이상만 업로드할 수 있습니다'}
            onClick={() => setPicker({ slot: def.key, upload: true })}>
            ⬆ 지금 업로드
          </button>
          {!def.multiple && files.length > 0 && <span className="muted">다시 선택하면 변경됩니다</span>}
        </div>
      </div>
    );
  };

  const needsList = (key: StepKey) => {
    const def = stepDef(key);
    if (!def.needs.length) return null;
    return (
      <ul className="sim-setup__needs">
        {def.needs.map(k => {
          const d = slotDef(k), ok = (data.files[k]?.length ?? 0) > 0;
          if (k === 'p6') { // 확정 공정표 = 채택한 개략 IPS 또는 P6 수정본(D34)
            const c = confirmedSource(data);
            return (
              <li key={k} className={c ? 'is-ok' : 'is-missing'}>
                <span aria-hidden>{c ? '✓' : '○'}</span> 확정 공정표 <span className="muted">({c ? c.label : '4단계에서 안 채택 또는 5단계에서 공정표 등록'})</span>
              </li>
            );
          }
          return (
            <li key={k} className={ok ? 'is-ok' : d.need === 'required' ? 'is-missing' : ''}>
              <span aria-hidden>{ok ? '✓' : '○'}</span> {d.label} <span className="muted">({NEED_LABEL[d.need]}{ok ? ` · ${data.files[k]!.length}개` : ''})</span>
            </li>
          );
        })}
      </ul>
    );
  };

  // 8단계: 확정 공정표(4단계 채택안 또는 5단계에 올린 P6)를 자동으로 연다 — 그 화면에서 다른 XER 을 열지 않음(사용자 11-02). 대상이 바뀌면 다시.
  const openP6Ref = useRef(openP6);
  useEffect(() => { openP6Ref.current = openP6; });
  useEffect(() => {
    if (sheetOpen || !rec || busy || openedFor.current === rec.id) return;
    void openP6Ref.current();
  }, [sheetOpen, rec, busy]);

  const stepProps: StepProps = {
    projectId, canEdit: editable, data, name, persist, sim, setStatus,
    renderSlot: k => slotCard(slotDef(k)),
    openP6: () => void openP6(), reopenP6: next => void openP6(next), opening: busy,
  };

  const body = () => {
    if (!loaded) return <p className="muted">불러오는 중…</p>;
    if (needRecord) {
      return (
        <div className="sim-setup__empty">
          <p>먼저 대상(구조물)을 선택하거나 추가하세요.</p>
          <button className="btn btn--sm btn--primary" onClick={() => go('target')}>대상 선택으로</button>
        </div>
      );
    }
    switch (ui.step) {
      case 'target':
        return (
          <div className="sim-setup__target">
            {records.length > 0 && (
              <ul className="sim-setup__records" role="radiogroup" aria-label="대상">
                {records.map(r => (
                  <li key={r.id} className={r.id === ui.setupId ? 'is-current' : ''}>
                    <label>
                      <input type="radio" name="sim-setup-target" checked={r.id === ui.setupId} onChange={() => setUi(u => ({ ...u, setupId: r.id }))} />
                      <strong>{r.name}</strong>
                      <span className="muted">{STRUCTURE_KIND_LABEL[r.data.kind]} · 자료 {Object.values(r.data.files).reduce((n, l) => n + (l?.length ?? 0), 0)}개</span>
                    </label>
                    {canEdit && <button type="button" className="sim-setup__x" aria-label={`${r.name} 삭제`} title="진행 상태 삭제" onClick={() => void remove(r)}>✕</button>}
                  </li>
                ))}
              </ul>
            )}
            {canEdit ? (
              <form className="sim-setup__new" onSubmit={e => { e.preventDefault(); void create(); }}>
                <input value={newName} maxLength={80} placeholder="새 대상 이름 (예: 연제교 상선)" aria-label="새 대상 이름" onChange={e => setNewName(e.target.value)} />
                <select value={newKind} aria-label="구조물 종류" onChange={e => setNewKind(e.target.value as StructureKind)}>
                  <option value="bridge">교량</option>
                  <option value="tunnel" disabled>터널(준비 중)</option>
                  <option value="earthwork" disabled>토공(준비 중)</option>
                </select>
                <button type="submit" className="btn btn--sm btn--primary" disabled={!newName.trim() || busy}>＋ 대상 추가</button>
              </form>
            ) : (
              records.length === 0 && <p className="muted">등록된 대상이 없습니다. 실무자 이상이 추가할 수 있습니다.</p>
            )}
            {rec && (
              <section className="sim-setup__paths" aria-label="진행 방식">
                <h4>진행 방식 — {rec.name}</h4>
                <div className="sim-cards" role="radiogroup" aria-label="진행 방식">
                  <button type="button" role="radio" aria-checked={!existingPath} className={`sim-card${!existingPath ? ' is-chosen' : ''}`} disabled={!canEdit} onClick={() => choosePath(false)}>
                    <strong>공정표 신규 작성</strong>
                    <span className="muted">자료 → 설계현황 → 개략 IPS(안 채택 = 확정) → 공정표 검토 → BIM 연결</span>
                    <span className="muted">공정표가 없는 경우. 채택안을 P6 에서 수정한 경우에만 5단계에 등록합니다.</span>
                  </button>
                  <button type="button" role="radio" aria-checked={existingPath} className={`sim-card${existingPath ? ' is-chosen' : ''}`} disabled={!canEdit} onClick={() => choosePath(true)}>
                    <strong>기작성 공정표 사용</strong>
                    <span className="muted">자료 → 공정표(P6 · 엑셀) 등록·AI 검토 → BIM 연결 (설계현황·개략 IPS 생략)</span>
                    <span className="muted">별도로 작성한 P6(XER)가 있는 경우. 3·4단계는 이후에도 진행할 수 있습니다.</span>
                  </button>
                </div>
              </section>
            )}
          </div>
        );
      case 'files':
        return (
          <div className="sim-setup__groups">
            {FILE_GROUPS.map(g => (
              <section key={g.title}>
                <h4>{g.title}</h4>
                <div className="sim-setup__slots">{g.slots.map(k => slotCard(slotDef(k)))}</div>
              </section>
            ))}
          </div>
        );
      case 'design': return <DesignStep key={`${rec?.id}:${reload}`} {...stepProps} />;
      case 'draft': return <DraftStep key={`${rec?.id}:${reload}`} {...stepProps} />;
      case 'p6': return <P6Step key={`${rec?.id}:${reload}`} {...stepProps} />;
      case 'link': return <LinkStep key={`${rec?.id}:${reload}`} {...stepProps} />;
      case 'export': return <ExportStep key={`${rec?.id}:${reload}`} {...stepProps} />;
      case 'report': return <ReportStep key={`${rec?.id}:${reload}`} {...stepProps} />;
      default: {
        const st = statuses.get(ui.step)!;
        return (
          <div className="sim-setup__planned">
            <p className="sim-setup__soon">이 단계 기능은 준비 중입니다. 현재는 필요 자료의 구비 여부만 확인합니다.</p>
            {needsList(ui.step)}
            {st.missing.length > 0 && (
              <button className="btn btn--sm" onClick={() => go(st.missing.some(m => m.step === 'p6') && !st.missing.some(m => m.step === 'files') ? 'p6' : 'files')}>
                누락 자료 등록하기
              </button>
            )}
          </div>
        );
      }
    }
  };

  const pickerSlot = picker ? slotDef(picker.slot) : null;

  return (
    <>
      <nav className="sim-setup__bar" aria-label="공정·공사비 진행 단계">
        {sheetOpen ? (
          <button type="button" className="sim-setup__target-chip" onClick={() => go('target')} title="대상 변경">
            {name || (loaded ? '대상 없음' : '불러오는 중…')} <UiIcon name="chevron-down" size={12} />
          </button>
        ) : (
          <select className="sim-setup__target-chip" aria-label="대상" title={confirmedSource(data)?.label} value={ui.setupId ?? ''} disabled={!records.length}
            onChange={e => setUi(u => ({ ...u, setupId: e.target.value }))}>
            {!records.length && <option value="">{loaded ? '대상 없음' : '불러오는 중…'}</option>}
            {records.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        )}
        {tools && !sheetOpen && tools}
        {!field && (
          <span className={`sim-setup__mode${tools && !sheetOpen ? ' is-view' : ''}`} role="group" aria-label="화면">
            {(!tools || sheetOpen) && <button type="button" aria-pressed={!sheetOpen} onClick={() => go('sim')} title="3D 와 공정표·공사비 보기">보기</button>}
            <button type="button" aria-pressed={sheetOpen} onClick={() => go(lastPrep.current)} title="자료·공정표·BIM 연결을 단계별로 준비">준비</button>
          </span>
        )}
        {!sheetOpen && loaded && (!tools || !confirmedSource(data)) && (
          <span className="muted sim-setup__viewnote" aria-live="polite">
            {!rec ? '준비된 대상이 없습니다.' : confirmedSource(data)?.label ?? '확정 공정표가 없습니다 — 「준비」에서 작성합니다.'}
          </span>
        )}
        {sheetOpen && <ol className="sim-setup__steps">
          {STEPS.map((s, i) => {
            const st = statuses.get(s.key)!;
            return (
              <li key={s.key}>
                <button type="button" className={`sim-setup__step is-${st.state}${s.key === ui.step ? ' is-active' : ''}`}
                  aria-current={s.key === ui.step ? 'step' : undefined} onClick={() => go(s.key)}
                  title={`${i + 1}. ${s.title}${st.state === 'planned' ? ' (준비 중)' : st.state === 'done' ? ' (완료)' : st.state === 'skipped' ? ' (건너뜀)' : ''}`}>
                  <span className="sim-setup__num" aria-hidden>{st.state === 'done' ? '✓' : st.state === 'skipped' ? '–' : i + 1}</span>
                  <span className="sim-setup__label">{s.short}</span>
                </button>
              </li>
            );
          })}
        </ol>}
      </nav>

      {sheetOpen && (
        <section className="sim-setup__sheet" aria-label={`${idx + 1}. ${step.title}`}>
          <header className="sim-setup__head">
            <div>
              <h3>
                {idx + 1}. {step.title}{!step.built && <span className="sim-setup__badge">준비 중</span>}
                {cur?.state === 'skipped' && <span className="sim-setup__badge">건너뜀</span>}
              </h3>
              <p className="muted">{step.desc}</p>
              <p className="sim-setup__guide">
                {step.guide}
                {step.skippable && <span className="muted"> · 생략 가능한 경우: {step.skippable}.</span>}
              </p>
            </div>
            <span className="spacer" />
            {canEdit && (
              <button className={`btn btn--sm${assistOpen ? ' is-on' : ''}`} aria-pressed={assistOpen} onClick={() => setAssistOpen(o => !o)}
                title="내 Claude(각자 로그인·구독)로 이 단계 작업을 요청하고 진행 상황을 확인합니다">AI 도우미</button>
            )}
            <button className="btn btn--sm" onClick={() => go('sim')} title="시트를 접고 3D 보기"><UiIcon name="cube" size={14} /> 3D 보기</button>
          </header>
          {where === 'local' && (
            <div className="sim-setup__warn" role="status">
              DB 설정 전이라 진행 상태를 이 브라우저에만 저장합니다. 관리자가 Supabase 에서 <code>0040_sim45d_setup.sql</code> 을 실행하면 팀과 공유됩니다.
            </div>
          )}
          <div className="sim-setup__main">
            {assistOpen && canEdit && (
              <ClaudeAssistant mode="dock" projectId={projectId} target={name} step={ui.step} onSaved={refresh}
                onOpenConnect={() => setMcpOpen(true)} onClose={() => setAssistOpen(false)} />
            )}
            <AiConnectContext.Provider value={aiConnect}>
              <div className="sim-setup__body">{body()}</div>
            </AiConnectContext.Provider>
          </div>
          <footer className="sim-setup__foot">
            <button className="btn btn--sm" disabled={!prevStep} onClick={() => prevStep && go(prevStep.key)}>‹ 이전</button>
            <span className="muted sim-setup__status" aria-live="polite">{status}</span>
            {canEdit && rec && step.skippable && cur?.state !== 'done' && (cur?.state === 'skipped'
              ? <button className="btn btn--sm" onClick={() => skip([ui.step], false)} title="이 단계를 다시 진행할 단계로">건너뛰기 취소</button>
              : <button className="btn btn--sm" onClick={() => { skip([ui.step], true); if (nextStep) go(nextStep.key); }} title={`생략 가능한 경우: ${step.skippable}`}>건너뛰기 ›</button>)}
            <button className="btn btn--sm btn--primary" disabled={!nextStep} onClick={() => nextStep && go(nextStep.key)}>
              {nextStep ? `다음 · ${nextStep.short} ›` : '마지막 단계'}
            </button>
          </footer>
        </section>
      )}

      {assistOpen && canEdit && !sheetOpen && (
        <ClaudeAssistant mode="float" projectId={projectId} target={name} step={ui.step} onSaved={refresh}
          onOpenConnect={() => setMcpOpen(true)} onClose={() => setAssistOpen(false)} />
      )}
      {mcpOpen && <McpConnect projectId={projectId} onClose={() => setMcpOpen(false)} />}

      {picker && pickerSlot && (
        <AccFilePicker
          projectId={projectId}
          canEdit={canEdit}
          title={picker.upload ? `업로드 폴더 선택 — ${pickerSlot.label}` : `자료관리에서 선택 — ${pickerSlot.label}`}
          actionLabel="이 항목에 등록"
          accept={n => acceptsFile(pickerSlot.key, n)}
          pickUploaded
          allowNewFolder
          hint={picker.upload
            ? `폴더를 열거나 '＋ 새 폴더' 로 만든 뒤 '⬆ 이 폴더에 업로드'(여러 개 선택 가능) 또는 파일을 이 창으로 드래그 — 업로드한 파일이 이 항목에 바로 등록됩니다. 형식: ${pickerSlot.accept.join(', ')}`
            : `형식: ${pickerSlot.accept.join(', ')} · 없으면 이 창에서 바로 업로드할 수 있습니다(다중 선택·드래그).`}
          onPick={f => onPick(pickerSlot.key, [f])}
          onPickMany={fs => onPick(pickerSlot.key, fs)}
          onClose={() => setPicker(null)}
        />
      )}
    </>
  );
}

