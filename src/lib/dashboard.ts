import { supabase } from './supabase';
import { deleteAttachmentsOf } from './attachments';
import type { DayProgress } from './sim45d/today';

// =====================================================================
// 사업관리 포털 — 사업개요 대시보드 데이터층 (Phase 11 / S21).
// All figures are editable in-app and stored in Supabase (migration 0006).
// =====================================================================

export interface ProjectInfo {
  project_id: string;
  start_date: string | null;
  end_date: string | null;
  progress_pct: number;
  summary: string | null;
  updated_at: string;
}

export interface Milestone {
  id: string;
  project_id: string;
  name: string;
  target_date: string | null;
  sort_order: number;
}

/** 공사일보 인원 한 줄: 공종·업체·인원(명). */
export interface CrewLine { trade: string; company: string; count: number }
/** 공사일보 장비 한 줄: 장비명·규격·대수. */
export interface EquipLine { name: string; spec: string; count: number }

/**
 * 공사일보의 안전 기록(메뉴 연계 ② — 그날 TBM 에서 불러온 것, 0055): TBM 별 서명·몸 상태 나쁨·작업 위치,
 * 서명 인원 합, 몸 상태 나쁨(이름), 근로자 질문·위험 제보, 폭염 단계.
 */
export interface DailySafety {
  tbm: { id: string; title: string; crew: string | null; leader: string | null; status: string; acks: number; bad: number; place: string | null; hazards: string[]; area: boolean }[];
  attendees: number;
  bad: string[];
  reports: { name: string; lang: string; text: string }[];
  heat: string | null;
}

export interface DailyLog {
  id: string;
  project_id: string;
  log_date: string;
  /** 인원 합계(명) — 상세(crews)가 있으면 그 합. 대시보드가 쓴다. */
  manpower: number;
  /** 장비 합계(대) — 상세(equipments)가 있으면 그 합. */
  equipment: number;
  weather: string | null;
  content: string | null;
  crews?: CrewLine[];
  equipments?: EquipLine[];
  /** 안전 기록(TBM 에서) · 내일 작업 예정(다음 날 TBM 초안) — 0055. */
  safety?: DailySafety | null;
  tomorrow?: string | null;
  /** 공정 실적(4D 작업 진행·완료) — 0056. */
  progress?: DayProgress[] | null;
  created_at: string;
  updated_at?: string | null;
}

export type DailyLogInput = {
  log_date: string; manpower: number; equipment: number; weather?: string; content?: string;
  crews?: CrewLine[]; equipments?: EquipLine[];
  /** undefined = 건드리지 않음(TBM 시험 메뉴가 없는 현장의 화면). */
  safety?: DailySafety | null; tomorrow?: string | null; progress?: DayProgress[] | null;
};

export interface MonthlyRecord {
  id: string;
  project_id: string;
  ym: string;
  planned_pct: number;
  actual_pct: number;
  billing_amount: number;
}

// ---------- project_info --------------------------------------------

export async function getProjectInfo(projectId: string): Promise<ProjectInfo | null> {
  const { data, error } = await supabase
    .from('project_info')
    .select('project_id, start_date, end_date, progress_pct, summary, updated_at')
    .eq('project_id', projectId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function saveProjectInfo(
  projectId: string,
  patch: Partial<Omit<ProjectInfo, 'project_id' | 'updated_at'>>,
): Promise<void> {
  const { error } = await supabase
    .from('project_info')
    .upsert(
      { project_id: projectId, ...patch, updated_at: new Date().toISOString() },
      { onConflict: 'project_id' },
    );
  if (error) throw error;
}

// ---------- milestones ----------------------------------------------

export async function listMilestones(projectId: string): Promise<Milestone[]> {
  const { data, error } = await supabase
    .from('project_milestones')
    .select('id, project_id, name, target_date, sort_order')
    .eq('project_id', projectId)
    .order('sort_order', { ascending: true })
    .order('target_date', { ascending: true });
  if (error) throw error;
  return data ?? [];
}

export async function addMilestone(
  projectId: string,
  name: string,
  targetDate: string | null,
  sortOrder: number,
): Promise<void> {
  const { error } = await supabase
    .from('project_milestones')
    .insert({ project_id: projectId, name, target_date: targetDate, sort_order: sortOrder });
  if (error) throw error;
}

export async function deleteMilestone(id: string): Promise<void> {
  const { error } = await supabase.from('project_milestones').delete().eq('id', id);
  if (error) throw error;
}

/** Persist a new ordering — sort_order becomes the array index. */
export async function reorderMilestones(orderedIds: string[]): Promise<void> {
  await Promise.all(
    orderedIds.map((id, i) =>
      supabase.from('project_milestones').update({ sort_order: i }).eq('id', id),
    ),
  );
}

// ---------- daily_logs ----------------------------------------------

export async function listDailyLogs(projectId: string, limit = 60): Promise<DailyLog[]> {
  const { data, error } = await supabase
    .from('daily_logs')
    .select('id, project_id, log_date, manpower, equipment, weather, content, crews, equipments, safety, tomorrow, progress, created_at, updated_at')
    .eq('project_id', projectId)
    .order('log_date', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as DailyLog[];
}

/** 안전 기록·내일 작업은 넘긴 것만 쓴다(없는 칸을 모르는 화면이 지우지 않게). */
const extraCols = (log: DailyLogInput) => ({
  ...(log.safety !== undefined ? { safety: log.safety } : {}),
  ...(log.tomorrow !== undefined ? { tomorrow: log.tomorrow } : {}),
  ...(log.progress !== undefined ? { progress: log.progress?.length ? log.progress : null } : {}),
});

/** 새 일보 — 만든 일보 id(첨부를 바로 붙이려고). */
export async function addDailyLog(projectId: string, log: DailyLogInput): Promise<string> {
  const { data: userData } = await supabase.auth.getUser();
  const { data, error } = await supabase.from('daily_logs').insert({
    project_id: projectId,
    log_date: log.log_date,
    manpower: log.manpower,
    equipment: log.equipment,
    weather: log.weather ?? null,
    content: log.content ?? null,
    crews: log.crews ?? [],
    equipments: log.equipments ?? [],
    ...extraCols(log),
    created_by: userData.user?.id ?? null,
  }).select('id').single();
  if (error) throw error;
  return (data as { id: string }).id;
}

export async function updateDailyLog(id: string, log: DailyLogInput): Promise<void> {
  const { error } = await supabase.from('daily_logs').update({
    log_date: log.log_date,
    manpower: log.manpower,
    equipment: log.equipment,
    weather: log.weather ?? null,
    content: log.content ?? null,
    crews: log.crews ?? [],
    equipments: log.equipments ?? [],
    ...extraCols(log),
    updated_at: new Date().toISOString(),
  }).eq('id', id);
  if (error) throw error;
}

/** 일보와 그 현장 사진(첨부)까지 — 첨부는 외래키가 없어 따로 지운다(예전에는 사진이 남았다). */
export async function deleteDailyLog(id: string): Promise<void> {
  await deleteAttachmentsOf('daily_log', id);
  const { error } = await supabase.from('daily_logs').delete().eq('id', id);
  if (error) throw error;
}

// ---------- monthly_records -----------------------------------------

export async function listMonthlyRecords(projectId: string): Promise<MonthlyRecord[]> {
  const { data, error } = await supabase
    .from('monthly_records')
    .select('id, project_id, ym, planned_pct, actual_pct, billing_amount')
    .eq('project_id', projectId)
    .order('ym', { ascending: true });
  if (error) throw error;
  return data ?? [];
}

export async function saveMonthlyRecord(
  projectId: string,
  ym: string,
  patch: { planned_pct: number; actual_pct: number; billing_amount: number },
): Promise<void> {
  const { error } = await supabase
    .from('monthly_records')
    .upsert({ project_id: projectId, ym, ...patch }, { onConflict: 'project_id,ym' });
  if (error) throw error;
}

export async function deleteMonthlyRecord(id: string): Promise<void> {
  const { error } = await supabase.from('monthly_records').delete().eq('id', id);
  if (error) throw error;
}

// ---------- date / format helpers -----------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days from `date` until today (positive = in the past). */
export function daysSince(date: string | null): number | null {
  if (!date) return null;
  const d = new Date(date + 'T00:00:00');
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((today.getTime() - d.getTime()) / DAY_MS);
}

/** Whole days from today until `date` (positive = in the future). */
export function daysUntil(date: string | null): number | null {
  const since = daysSince(date);
  return since === null ? null : -since;
}

/** D-day label, e.g. 'D-142' (future), 'D+30' (past), 'D-DAY' (today). */
export function ddayLabel(date: string | null): string {
  const until = daysUntil(date);
  if (until === null) return '—';
  if (until === 0) return 'D-DAY';
  return until > 0 ? `D-${until}` : `D+${-until}`;
}

export function formatDate(date: string | null): string {
  if (!date) return '미정';
  // date-only(YYYY-MM-DD)는 로컬 자정으로 파싱(타임존 밀림 방지), 이미 시각이 포함된
  // 타임스탬프(예: created_at)는 그대로 파싱. 파싱 실패 시 'Invalid Date' 대신 '미정'.
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T00:00:00` : date;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '미정' : d.toLocaleDateString('ko-KR');
}

export function formatAmount(won: number): string {
  if (!won) return '0';
  if (won >= 1e8) return `${(won / 1e8).toFixed(1)}억`;
  if (won >= 1e4) return `${Math.round(won / 1e4).toLocaleString()}만`;
  return won.toLocaleString();
}

/**
 * 오늘(이 기기의 날짜) YYYY-MM-DD. 예전에는 자정을 UTC 로 바꿔 한국(UTC+9)에서는 늘 「어제」가 나왔다
 * (공사일보 기본 날짜가 하루 전 — 그날 TBM 을 못 찾음). 날짜 칸을 그대로 쓴다.
 */
export function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
