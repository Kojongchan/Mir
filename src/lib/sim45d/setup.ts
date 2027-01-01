// 공정·공사비(4D/5D) 단계형 진행(D30) — 단계·자료 칸 정의와 진행 상태 계산(순수 함수, 화면·DB 와 분리).
// 순서는 실제 업무 순서: 설계현황 → AI 개략 IPS → P6 보완 → 확정 IPS 로 BIM 속성 부여 → 4D/5D.
// 자료는 자료관리(ACC) 파일을 가리킨다(파일 자체는 ACC 에, 여기에는 어느 파일인지만).
import type { BridgeSite, CriticalPoint, Levers, RateKey, Support } from '../p6/bridgePlan';
import type { SheetMap } from '../p6/sheet';
import type { QtySplitData } from './qtySplit';
import type { QtyCheck } from './qtyCheck';
import type { SpanPlan } from './spans';

export type StepKey = 'target' | 'files' | 'design' | 'draft' | 'p6' | 'link' | 'export' | 'sim' | 'report';

export interface StepDef {
  key: StepKey;
  title: string;
  /** 단계 바에 쓰는 짧은 이름. */
  short: string;
  desc: string;
  /** 이 단계 기능이 화면에 있는가(false = 준비 중, 필요한 자료만 확인). */
  built: boolean;
  /** 이 단계가 쓰는 자료 칸. */
  needs: SlotKey[];
  /** 이 단계에서 하는 일과 끝나는 조건(화면 안내). */
  guide: string;
  /** 건너뛰어도 되는 경우(있으면 「건너뛰기」 버튼). */
  skippable?: string;
}

export type SlotKey = 'overview' | 'plan' | 'bridgeDesign' | 'drawings' | 'qto' | 'qtoSummary' | 'boq' | 'model' | 'viewModel' | 'ipsStandard' | 'p6';
export type SlotNeed = 'required' | 'recommended' | 'optional';

export interface SlotDef {
  key: SlotKey;
  /** 자료를 고르는 단계. */
  step: StepKey;
  label: string;
  hint: string;
  need: SlotNeed;
  /** 받을 수 있는 확장자(소문자, 점 없이). */
  accept: string[];
  multiple: boolean;
}

export const NEED_LABEL: Record<SlotNeed, string> = { required: '필수', recommended: '권장', optional: '선택' };

const DOCS = ['pdf', 'hwp', 'hwpx', 'doc', 'docx'];
const SHEETS = ['xls', 'xlsx', 'csv'];
const MODELS = ['rvt', 'nwd', 'nwc', 'ifc'];

export const SLOTS: SlotDef[] = [
  { key: 'overview', step: 'files', label: '과업의 개요', hint: '실시설계 보고서 — 사업 범위·구조물 목록', need: 'recommended', accept: DOCS, multiple: false },
  { key: 'plan', step: 'files', label: '시공계획', hint: '실시설계 보고서 — 공법·장비·순서(공기 근거)', need: 'required', accept: DOCS, multiple: false },
  { key: 'bridgeDesign', step: 'files', label: '교량설계', hint: '실시설계 보고서 — 형식·경간 구성', need: 'recommended', accept: DOCS, multiple: false },
  { key: 'drawings', step: 'files', label: '설계 도면', hint: '실시설계 도면 PDF(권별) — 교각 일반도의 기둥 높이·기초 형식. 큰 파일도 필요한 쪽만 읽음', need: 'recommended', accept: ['pdf'], multiple: true },
  { key: 'qto', step: 'files', label: '수량산출서', hint: '해당 구조물 장(예: 2편 1장 연제교)', need: 'required', accept: [...DOCS, ...SHEETS], multiple: true },
  { key: 'qtoSummary', step: 'files', label: '개소별·자재 집계표', hint: '수량산출서 안에 있으면 생략', need: 'optional', accept: [...DOCS, ...SHEETS], multiple: true },
  { key: 'boq', step: 'files', label: '산출내역서', hint: '5D 공사비(엑셀)', need: 'recommended', accept: SHEETS, multiple: false },
  { key: 'model', step: 'files', label: 'BIM 모델', hint: 'ACC 에 올린 모델(상선·하선처럼 여러 개 가능) — 6단계 연결·물량 대사', need: 'required', accept: MODELS, multiple: true },
  { key: 'viewModel', step: 'files', label: '4D 화면 모델', hint: '3D 화면이 준비된 현장 통합 모델(예: 5공구_통합모델.nwd) — 8단계 4D 에 이 모델을 사용. 미선택 시 BIM 모델 사용', need: 'optional', accept: MODELS, multiple: false },
  { key: 'ipsStandard', step: 'files', label: 'IPS 구성 표준·WBS 정의서', hint: '공단 표준(개략 IPS 의 틀)', need: 'recommended', accept: [...DOCS, ...SHEETS, 'pptx'], multiple: true },
  { key: 'p6', step: 'p6', label: '공정표 등록', hint: '기작성 공정표(P6 XER · 엑셀)가 있거나 P6 에서 수정한 경우 — 등록 시 확정 공정표로 사용, 미등록 시 4단계 채택안 사용', need: 'optional', accept: ['xer', ...SHEETS], multiple: false },
];

export const STEPS: StepDef[] = [
  { key: 'target', title: '대상 선택', short: '대상', desc: '공정·공사비를 산정할 구조물을 선택하고 진행 방식을 정합니다.', built: true, needs: [],
    guide: '대상(예: 연제교 상선)을 선택하거나 추가합니다. 공정표 신규 작성 또는 기작성 공정표 검토를 선택하면 불필요한 단계는 생략합니다.' },
  { key: 'files', title: '자료 준비', short: '자료', desc: '필요한 자료를 자료관리에서 선택하거나 업로드합니다.', built: true, needs: ['overview', 'plan', 'bridgeDesign', 'drawings', 'qto', 'qtoSummary', 'boq', 'model', 'viewModel', 'ipsStandard'],
    guide: '항목별로 자료관리(ACC) 파일을 선택합니다. 필수(시공계획·수량산출서·BIM 모델)를 선택하면 완료 — 권장 자료(도면·내역서 등)는 AI 가 근거를 찾는 데 사용합니다.' },
  { key: 'design', title: '설계현황', short: '설계현황', desc: '구조물·개소(A1, P1…, 경간)·말뚝·교각 높이를 표로 작성하고 확인합니다(수량산출서·도면에서 AI 로 작성 가능).', built: true, needs: ['qto', 'qtoSummary', 'drawings', 'bridgeDesign', 'overview'],
    guide: '개소 표를 작성하고(직접 또는 AI) 말뚝·기초·교각 기둥 높이를 근거와 함께 입력한 뒤 저장하면 완료. 개략 IPS 의 수량으로 사용합니다.',
    skippable: '기작성 공정표 검토만 진행하는 경우(개략 IPS 미작성)' },
  { key: 'draft', title: 'AI 개략 IPS', short: '개략 IPS', desc: '과업시작일 기준 3안 또는 종료일 맞춤. 공기 = 수량 × 단위공기(출처), 크리티컬 포인트는 제약으로.', built: true, needs: ['qto', 'plan', 'ipsStandard'],
    guide: '과업시작일을 입력하고 「공정표 작성」 → 안을 비교해 「이 안으로 확정」하면 완료. 확정한 안이 확정 공정표입니다(P6 업로드 불필요).',
    skippable: '기작성 공정표를 5단계에 등록하는 경우' },
  { key: 'p6', title: '공정표 검토', short: '공정표 검토', desc: '확정 공정표(4단계 채택안 또는 등록한 P6 · 엑셀 공정표)의 선후행·시공 순서 역전과 표준 위반을 검토합니다.', built: true, needs: ['p6'],
    guide: '기작성 공정표가 있거나 채택안을 P6 에서 수정한 경우 여기에 등록합니다(등록 시 확정 공정표로 사용). 미등록 시 채택안을 검토합니다. 「확정 공정표 열어서 검토」에서 결과와 AI 설명을 확인합니다.',
    skippable: '채택안을 그대로 사용하고 검토를 이후에 진행하는 경우' },
  { key: 'link', title: 'BIM 연결', short: 'BIM 연결', desc: '확정 IPS 의 Activity ID 를 객체에 연결합니다(규칙 → 미연결분 AI). 모델의 기존 코드와 비교합니다.', built: true, needs: ['model', 'p6'],
    guide: '모델과 대상 WBS 를 선택하면 규칙으로 자동 연결하고, 미연결 객체는 AI 또는 담당자가 지정합니다. 저장하면 완료(4D 표시·5D 배분에 사용).',
    skippable: '4D/5D 없이 공정표만 필요한 경우' },
  { key: 'export', title: '모델 반영', short: '모델 반영', desc: '확정 공정표의 코드·일자를 객체별 공단 BIM 속성(A3 코드·A5 계획일)으로 입력할 파일을 작성하고, 원본에 적용해 다시 업로드하면 반영 여부를 확인합니다.', built: true, needs: ['model', 'p6'],
    guide: '반영 CSV 와 Dynamo 스크립트를 다운로드해 Revit 원본(RVT)에 적용 → 저장 → 2단계에서 같은 파일명으로 업로드(새 버전) → 「반영 확인」에서 모두 일치하면 완료. 플랫폼은 모델을 직접 수정하지 않습니다.',
    skippable: '모델에 코드·일자를 반영하지 않고 플랫폼에서만 4D/5D 를 사용하는 경우' },
  { key: 'sim', title: '4D/5D', short: '4D/5D', desc: '3D 모델에서 기준일의 시공 상태와 공사비를 확인합니다.', built: true, needs: [],
    guide: '시트를 접고 3D 모델과 하단 공정 막대에서 기준일의 시공 상태를 확인합니다.' },
  { key: 'report', title: '검증·질의', short: '검증', desc: '검토·연결 요약, 작업일보 실적 제안, 내역 분류, 공정·공사비 질의.', built: true, needs: ['p6', 'boq'],
    guide: '검토·연결 요약과 저장 이력을 확인하고, 작업일보 실적 제안·내역 분류·질의를 진행합니다.' },
];

export const slotDef = (key: SlotKey): SlotDef => SLOTS.find(s => s.key === key)!;
export const stepDef = (key: StepKey): StepDef => STEPS.find(s => s.key === key)!;

export interface SetupFile {
  accProjectId: string;
  accItemId: string;
  name: string;
  /** 자료관리 폴더 경로(표시용). */
  folderNames: string[];
  size: number | null;
  pickedAt: string;
  /** 뷰어·속성용 base64 버전 URN(모델 파일). */
  urn?: string;
}

/** 4단계 개략 IPS 설정. */
export interface PlanSettings {
  start: string;
  /** 방식 2 의 과업종료예정일. */
  finish: string;
  mode: 'propose' | 'fit';
  criticalText: string;
  criticalPoints: CriticalPoint[];
  /** 단위공기 중 사용자가 바꾼 값. */
  rates: Partial<Record<RateKey, number>>;
  /** 바꾼 값의 근거(쪽·인용) — 없으면 '사용자 수정'. */
  rateNotes?: Partial<Record<RateKey, string>>;
  /**
   * 확정으로 채택한 개략 IPS 안(투입안). P6 수정본을 올리지 않으면 이 안을 지금 저장된 설계현황·단위공기·크리티컬 포인트로
   * 다시 계산한 공정표가 확정 공정표다(BIM 연결·검토·4D 가 씀). 날짜는 입력을 따라 바뀌고 투입안만 고정.
   */
  adopted?: AdoptedPlan;
}

export interface AdoptedPlan {
  /** 안 이름(예 'B안 · 병행 투입'). */
  title: string;
  levers: Levers;
  at: string;
}

/** 누가(사람·AI 연결) 무엇을 저장했나 — 최근 것만 남긴다. */
export interface SetupLogEntry {
  at: string;
  who: string;
  what: string;
}

/** 6단계 연결 결과(객체 키 = Revit UniqueId(externalId), 뷰어 다리용 IfcGUID 함께). */
export interface LinkSet {
  modelItemId: string;
  wbsRoot: string;
  at: string;
  links: { ext: string; ifcGuid: string; code: string; by: 'rule' | 'ai' | 'human' }[];
}

/**
 * 6단계에서 객체로 맞춘 엔진 코드(BR01-P3-F) → 모델에 이미 있는 실제 IPS Activity ID(lib/sim45d/codeMatch.ts). 채택안 공정표는 이 코드로
 * 나간다(P6·모델 반영·4D 가 같은 ID). 모델마다 하나.
 */
export interface CodeMapSet {
  modelItemId: string;
  at: string;
  map: Record<string, string>;
}

/** 모든 모델의 코드 맞춤을 하나로(먼저 저장한 모델이 우선). */
export function codeMapOf(data: SetupData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const set of data.codeMaps ?? []) for (const [k, v] of Object.entries(set.map)) if (!(k in out)) out[k] = v;
  return out;
}

export type StructureKind = 'bridge' | 'tunnel' | 'earthwork';
export const STRUCTURE_KIND_LABEL: Record<StructureKind, string> = { bridge: '교량', tunnel: '터널', earthwork: '토공' };

/** 대상 하나의 공유 상태(DB). 지금 보는 단계 같은 개인 화면 상태는 넣지 않는다. */
export interface SetupData {
  version: 1;
  kind: StructureKind;
  files: Partial<Record<SlotKey, SetupFile[]>>;
  /** 3단계 설계현황. */
  site?: BridgeSite;
  plan?: PlanSettings;
  links?: LinkSet[];
  /** 엔진 코드 → 모델의 실제 IPS 코드(6단계 연결과 함께 저장). */
  codeMaps?: CodeMapSet[];
  /** 수량분개 원자료(내역 항목 ↔ 집계표 행 값, 함께 쓰는 열의 몫) — 배분·공사비는 lib/sim45d/qtySplit.ts 가 다시 계산. */
  qtySplit?: QtySplitData;
  /** 저장 기록(AI 연결로 저장한 것 포함), 최근 50개. */
  log?: SetupLogEntry[];
  /** 사람이 건너뛴 단계(예: 이미 짠 공정표를 올려 3·4단계 생략). 끝낸 단계는 완료가 우선. */
  skipped?: StepKey[];
  /** 7단계 마지막 반영 확인(모델 현재 값 ↔ 반영할 값). */
  modelSync?: ModelSyncCheck;
  /** 올린 공정표가 엑셀일 때 사람이 확인한 열 맞춤(p6/sheet.ts). 없으면 짐작한 대로 읽는다. */
  p6Sheet?: SheetMap;
  /** 올린 공정표에서 이 대상이 쓰는 범위 — WBS 코드 경로(예 '31.1.C5.C'). 없으면 공정표 전체. */
  p6Scope?: string[];
  /** 노선에 하나뿐인 거더 거치·공동구 작업을 경간 작업으로 펼치는 계획(spans.ts). 없으면 공정표 그대로. */
  spans?: SpanPlan;
  /** 산출서 ↔ 모델 수량 차이에 대한 사람의 판정(qtyCheck.ts). */
  qtyChecks?: Record<string, QtyCheck>;
  /** 마지막으로 견줬을 때 남은 것(기성 마감 전에 알린다 — 모델을 다시 읽지 않고). */
  qtyOpen?: { at: string; off: number; todo: number };
}

export interface ModelSyncCheck {
  at: string;
  modelItemId: string;
  modelName: string;
  /** 반영할 객체 수 · 모델 값이 이미 같은 수 · 모델에서 못 찾은 수. */
  rows: number;
  same: number;
  missing: number;
  withDates: boolean;
}

/** 단계 건너뛰기(on) / 되돌리기. */
export function setSkipped(data: SetupData, steps: StepKey[], on: boolean): SetupData {
  const cur = new Set(data.skipped ?? []);
  for (const st of steps) if (on) cur.add(st); else cur.delete(st);
  const skipped = STEPS.map(x => x.key).filter(k => cur.has(k));
  const { skipped: _drop, ...rest } = data;
  return skipped.length ? { ...rest, skipped } : rest;
}

/** 저장 기록 한 줄을 더한다(최근 50개). */
export const appendLog = (data: SetupData, who: string, what: string, at = new Date().toISOString()): SetupData =>
  ({ ...data, log: [...(data.log ?? []), { at, who, what }].slice(-50) });

export const emptySetup = (): SetupData => ({ version: 1, kind: 'bridge', files: {} });

export const emptyPlan = (): PlanSettings => ({ start: '', finish: '', mode: 'propose', criticalText: '', criticalPoints: [], rates: {} });

const isSupport = (v: unknown): v is Support => {
  const o = v as Support;
  return !!o && typeof o.id === 'string' && (o.kind === 'abutment' || o.kind === 'pier') && (o.pileType === 'cast' || o.pileType === 'driven')
    && Number.isFinite(o.pileCount);
};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** DB/브라우저에서 읽은 값을 안전한 형태로(모르는 칸·깨진 항목은 버림). */
export function normalizeSetup(raw: unknown): SetupData {
  const out = emptySetup();
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  if (r.kind === 'bridge' || r.kind === 'tunnel' || r.kind === 'earthwork') out.kind = r.kind;
  const files = r.files && typeof r.files === 'object' ? (r.files as Record<string, unknown>) : {};
  for (const slot of SLOTS) {
    const list = Array.isArray(files[slot.key]) ? (files[slot.key] as unknown[]) : [];
    const ok: SetupFile[] = [];
    for (const f of list) {
      if (!f || typeof f !== 'object') continue;
      const o = f as Record<string, unknown>;
      if (!str(o.accProjectId) || !str(o.accItemId) || !str(o.name)) continue;
      if (ok.some(x => x.accItemId === o.accItemId)) continue;
      ok.push({
        accProjectId: str(o.accProjectId), accItemId: str(o.accItemId), name: str(o.name),
        folderNames: Array.isArray(o.folderNames) ? o.folderNames.filter((n): n is string => typeof n === 'string') : [],
        size: typeof o.size === 'number' ? o.size : null,
        pickedAt: str(o.pickedAt),
        ...(str(o.urn) ? { urn: str(o.urn) } : {}),
      });
    }
    if (ok.length) out.files[slot.key] = slot.multiple ? ok : ok.slice(-1);
  }
  const site = r.site as BridgeSite | undefined;
  if (site && typeof site.name === 'string' && typeof site.code === 'string' && Array.isArray(site.supports) && Array.isArray(site.spans)
    && site.supports.every(isSupport)) out.site = site;
  const plan = r.plan as PlanSettings | undefined;
  if (plan && typeof plan === 'object') {
    out.plan = {
      ...emptyPlan(), start: str(plan.start), finish: str(plan.finish), mode: plan.mode === 'fit' ? 'fit' : 'propose',
      criticalText: str(plan.criticalText), criticalPoints: Array.isArray(plan.criticalPoints) ? plan.criticalPoints : [],
      rates: plan.rates && typeof plan.rates === 'object' ? plan.rates : {},
      ...(plan.rateNotes && typeof plan.rateNotes === 'object' ? { rateNotes: plan.rateNotes } : {}),
      ...(isAdopted(plan.adopted) ? { adopted: plan.adopted } : {}),
    };
  }
  if (Array.isArray(r.links)) out.links = (r.links as LinkSet[]).filter(l => l && typeof l.modelItemId === 'string' && Array.isArray(l.links));
  if (Array.isArray(r.codeMaps)) {
    const ok = (r.codeMaps as CodeMapSet[]).filter(c => c && typeof c.modelItemId === 'string' && c.map && typeof c.map === 'object')
      .map(c => ({ modelItemId: c.modelItemId, at: str(c.at), map: Object.fromEntries(Object.entries(c.map).filter(([k, v]) => typeof v === 'string' && k && v)) }));
    if (ok.length) out.codeMaps = ok;
  }
  const qs = r.qtySplit as QtySplitData | undefined;
  if (qs && typeof qs.section === 'string' && Array.isArray(qs.lines)) {
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    out.qtySplit = {
      section: qs.section, sheet: str(qs.sheet), at: str(qs.at),
      lines: qs.lines.filter(l => l && typeof l.id === 'string' && typeof l.name === 'string').map(l => ({
        id: l.id, name: l.name, spec: str(l.spec), unit: str(l.unit), qty: num(l.qty), amount: num(l.amount),
        ...(l.cols && typeof l.cols === 'object' ? { cols: Object.fromEntries(Object.entries(l.cols).filter(([, v]) => typeof v === 'number' && Number.isFinite(v))) } : {}),
        ...(typeof l.page === 'number' ? { page: l.page } : {}), ...(Array.isArray(l.path) ? { path: l.path.filter(p => typeof p === 'string') } : {}),
        ...(typeof l.note === 'string' && l.note ? { note: l.note } : {}),
        ...(l.at && typeof l.at === 'object' ? { at: l.at, by: l.by && typeof l.by === 'object' ? l.by : {} } : {}),
      })),
      shares: qs.shares && typeof qs.shares === 'object' ? Object.fromEntries(Object.entries(qs.shares).filter(([, v]) => v && Number.isFinite(v.share) && v.share >= 0 && v.share <= 1)) : {},
      ...(qs.overrides && typeof qs.overrides === 'object' ? { overrides: qs.overrides } : {}),
      ...(qs.base === '상선' || qs.base === '하선' ? { base: qs.base } : {}),
      ...(num(qs.total) > 0 ? { total: qs.total } : {}),
      ...(qs.place && typeof qs.place.source === 'string' && qs.place.lines && typeof qs.place.lines === 'object' ? { place: qs.place } : {}),
    };
  }
  const sm = r.p6Sheet as SheetMap | undefined;
  if (sm && typeof sm.sheet === 'string' && Number.isInteger(sm.header) && sm.header >= 0 && sm.cols && typeof sm.cols === 'object') {
    out.p6Sheet = {
      sheet: sm.sheet, header: sm.header, headerRows: sm.headerRows === 2 ? 2 : 1,
      cols: Object.fromEntries(Object.entries(sm.cols).filter(([, v]) => typeof v === 'string')),
      groups: Array.isArray(sm.groups) ? sm.groups.filter(g => typeof g === 'string') : [],
      ...(/^\d{4}-\d{2}-\d{2}$/.test(sm.dataDate ?? '') ? { dataDate: sm.dataDate } : {}),
    };
  }
  if (Array.isArray(r.p6Scope)) {
    const ok = (r.p6Scope as unknown[]).filter((x): x is string => typeof x === 'string' && x !== '').slice(0, 50);
    if (ok.length) out.p6Scope = ok;
  }
  const sp = r.spans as SpanPlan | undefined;
  if (sp && Array.isArray(sp.items) && sp.acts && typeof sp.acts === 'object') {
    const items = sp.items.filter(x => x && typeof x.id === 'string' && /^S\d+$/.test(x.id) && Number(x.length) > 0).map(x => ({ id: x.id, length: Number(x.length) }));
    const acts = Object.fromEntries(Object.entries(sp.acts).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, v.filter(id => typeof id === 'string')]));
    if (items.length && Object.keys(acts).length) out.spans = { source: str(sp.source), items, acts };
  }
  if (r.qtyChecks && typeof r.qtyChecks === 'object') {
    const ok = Object.entries(r.qtyChecks as Record<string, QtyCheck>).filter(([, c]) => c && ['sheet', 'model', 'scope', 'hold'].includes(c.verdict) && Number.isFinite(c.design) && (c.model === null || Number.isFinite(c.model)))
      .map(([k, c]) => [k, { verdict: c.verdict, note: str(c.note).slice(0, 500), by: str(c.by), at: str(c.at), design: c.design, model: c.model }] as const);
    if (ok.length) out.qtyChecks = Object.fromEntries(ok);
  }
  const qo = r.qtyOpen as SetupData['qtyOpen'];
  if (qo && typeof qo.at === 'string' && Number.isFinite(qo.off) && Number.isFinite(qo.todo)) out.qtyOpen = { at: qo.at, off: qo.off, todo: qo.todo };
  const ms = r.modelSync as ModelSyncCheck | undefined;
  if (ms && typeof ms.at === 'string' && typeof ms.modelItemId === 'string' && [ms.rows, ms.same, ms.missing].every(Number.isFinite)) out.modelSync = ms;
  if (Array.isArray(r.skipped)) {
    const ok = (r.skipped as unknown[]).filter((k): k is StepKey => STEPS.some(x => x.key === k && !!x.skippable));
    if (ok.length) out.skipped = ok;
  }
  if (Array.isArray(r.log)) {
    out.log = (r.log as SetupLogEntry[]).filter(e => e && typeof e.at === 'string' && typeof e.who === 'string' && typeof e.what === 'string').slice(-50);
  }
  return out;
}

const extOf = (name: string) => (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();

/** 이 칸에 넣을 수 있는 파일인가(확장자). */
export const acceptsFile = (slot: SlotKey, name: string): boolean => slotDef(slot).accept.includes(extOf(name));

/** 파일을 칸에 넣는다: 한 개짜리 칸은 바꾸고, 여러 개 칸은 더한다(같은 파일은 한 번). */
export function addFile(data: SetupData, slot: SlotKey, file: SetupFile): SetupData {
  const def = slotDef(slot);
  const cur = data.files[slot] ?? [];
  const next = def.multiple ? [...cur.filter(f => f.accItemId !== file.accItemId), file] : [file];
  return { ...data, files: { ...data.files, [slot]: next } };
}

export function removeFile(data: SetupData, slot: SlotKey, accItemId: string): SetupData {
  const next = (data.files[slot] ?? []).filter(f => f.accItemId !== accItemId);
  const files = { ...data.files };
  if (next.length) files[slot] = next; else delete files[slot];
  return { ...data, files };
}

export type StepState = 'done' | 'todo' | 'planned' | 'skipped';

export interface StepStatus {
  state: StepState;
  /** 아직 고르지 않은 필수 자료. */
  missing: SlotDef[];
  /** 아직 고르지 않은 권장 자료. */
  suggested: SlotDef[];
}

const filled = (data: SetupData, key: SlotKey) => (data.files[key]?.length ?? 0) > 0;

const LEVER_KEYS: (keyof Levers)[] = ['rigs', 'pierCrews', 'copingSets', 'launchers', 'deckCrews', 'girderBatch'];
const isAdopted = (v: unknown): v is AdoptedPlan => {
  const o = v as AdoptedPlan;
  return !!o && typeof o.title === 'string' && typeof o.at === 'string' && !!o.levers
    && LEVER_KEYS.every(k => Number.isInteger(o.levers[k]) && o.levers[k] > 0);
};

/** 확정 공정표가 있나: P6 수정본을 올렸거나, 개략 IPS 안을 채택했다(설계현황·과업시작일과 함께). */
export const hasConfirmedSchedule = (data: SetupData): boolean =>
  filled(data, 'p6') || (!!data.site && !!data.plan?.start && !!data.plan.adopted);

/** 바로 「보기」(4D/5D)로 열 수 있는 대상: 확정 공정표(채택안 또는 올린 XER·엑셀)와 BIM 연결이 있다. */
export const readyToView = (data: SetupData): boolean => {
  return hasConfirmedSchedule(data) && !!data.links?.some(l => l.links.length > 0);
};

/**
 * 단계 상태: 기능이 없는 단계는 'planned'(필요 자료만 알려줌). 대상은 이름이 있으면, 자료·P6 단계는 필수 자료를
 * 다 고르면 'done'. 4D/5D 는 언제든 열 수 있어 'todo' 로 둔다.
 */
export function stepStatus(data: SetupData, step: StepKey, name: string): StepStatus {
  const st = rawStatus(data, step, name);
  return st.state !== 'done' && data.skipped?.includes(step) ? { ...st, state: 'skipped' } : st;
}

function rawStatus(data: SetupData, step: StepKey, name: string): StepStatus {
  const def = stepDef(step);
  const slots = def.needs.map(slotDef);
  const missing = slots.filter(s => s.need === 'required' && !filled(data, s.key));
  const suggested = slots.filter(s => s.need === 'recommended' && !filled(data, s.key));
  // 확정 공정표(채택안 또는 P6 수정본)가 없으면 공정표를 쓰는 단계는 그것부터 — P6 파일 업로드가 필수인 것은 아니다.
  if (def.needs.includes('p6') && !hasConfirmedSchedule(data)) missing.push(slotDef('p6'));
  if (!def.built) return { state: 'planned', missing, suggested };
  if (step === 'target') return { state: name.trim() ? 'done' : 'todo', missing, suggested };
  if (step === 'sim' || step === 'report') return { state: 'todo', missing, suggested };
  if (step === 'design') return { state: data.site ? 'done' : 'todo', missing: [], suggested };
  if (step === 'draft') return { state: data.site && data.plan?.start && data.plan.adopted ? 'done' : 'todo', missing, suggested };
  if (step === 'export') {
    const m = data.modelSync;
    return { state: m && m.rows > 0 && m.same === m.rows ? 'done' : 'todo', missing, suggested };
  }
  if (step === 'link') {
    const models = data.files.model ?? [];
    const done = models.length > 0 && models.every(m => data.links?.some(l => l.modelItemId === m.accItemId && l.links.length > 0));
    return { state: done ? 'done' : 'todo', missing, suggested };
  }
  return { state: missing.length ? 'todo' : 'done', missing, suggested };
}
