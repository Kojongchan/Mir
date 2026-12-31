/**
 * 저장한 장비 운용 계획(D57, equip_plans 0059) — 부재(GlobalId)·크레인·자리·검토 결과·사진. 현장이 같이 보고 이어서 고친다.
 */
import { supabase } from '../supabase';
import type { BimView } from '../bimView';
import type { Check, Limits, PowerLine, Spot, Stand } from './lift';
import type { ChartColumn, Vec3 } from './machines';

export interface SavedPlan {
  member: { guids: string[]; name: string };
  job: { load: number; gear: number; size: Vec3; sling: number; pick: Spot; place: Spot; arm?: number; lines?: PowerLine[] };
  /** 무게를 어떻게 구했나(화면·계획서에 그대로). */
  weightHow: string;
  machine: string;
  stands: Stand[];
  limits: Limits;
  /** 부재 위에 놓일 것을 아직 없는 것으로 보았나. */
  hideAbove: boolean;
  /** 사람이 넣은 하중표(실제로 들어오는 장비) — 있으면 이것으로 검토했다. */
  chart?: { name: string; columns: ChartColumn[] } | null;
  note?: string;
}
export interface PlanRow {
  id: string;
  title: string;
  work_date: string | null;
  plan: SavedPlan;
  /** 검토 결과와, 다른 메뉴(TBM)가 쓸 요약: 크레인 이름, 놓을 때 작업 반경, 출입 통제 반경 m(가장 큰 것). */
  result: { checks: Check[]; use: number | null; crane?: string; radius?: number; clear?: number } | null;
  view: BimView | null;
  image: string | null;
  author: string;
  updated_at: string;
}
export type PlanHead = Omit<PlanRow, 'plan' | 'view' | 'image'>;

const isPlan = (v: unknown): v is SavedPlan => {
  const p = v as SavedPlan | null;
  return !!p && typeof p === 'object' && typeof p.machine === 'string' && Array.isArray(p.stands) && !!p.job?.pick && !!p.job?.place && Array.isArray(p.member?.guids);
};

/** 목록(사진·계획 본문은 빼고 — 가볍게). */
export async function listPlans(projectId: string): Promise<PlanHead[]> {
  const { data, error } = await supabase.from('equip_plans').select('id,title,work_date,result,author,updated_at').eq('project_id', projectId)
    .order('work_date', { ascending: false, nullsFirst: false }).order('updated_at', { ascending: false }).limit(200);
  if (error) throw error;
  return (data ?? []) as PlanHead[];
}

export async function getPlan(id: string): Promise<PlanRow> {
  const { data, error } = await supabase.from('equip_plans').select('id,title,work_date,plan,result,view,image,author,updated_at').eq('id', id).single();
  if (error) throw error;
  if (!isPlan(data?.plan)) throw new Error('저장된 작업계획의 데이터 형식이 올바르지 않습니다.');
  return data as PlanRow;
}

/** 그날의 계획(TBM 작업 구역에 넣을 것) — 사진까지. */
export async function plansOn(projectId: string, day: string): Promise<PlanRow[]> {
  const { data, error } = await supabase.from('equip_plans').select('id,title,work_date,plan,result,view,image,author,updated_at').eq('project_id', projectId).eq('work_date', day).order('updated_at', { ascending: false }).limit(20);
  if (error) throw error;
  return ((data ?? []) as PlanRow[]).filter((r) => isPlan(r.plan));
}

export async function savePlan(projectId: string, row: { id?: string | null; title: string; work_date: string | null; plan: SavedPlan; result: PlanRow['result']; view: BimView | null; image: string | null; author: string }): Promise<string> {
  const { id, ...body } = row;
  if (id) {
    const { data, error } = await supabase.from('equip_plans').update({ ...body, updated_at: new Date().toISOString() }).eq('id', id).select('id');
    if (error) throw error;
    if (data?.length) return id;
    // 그 사이 지워졌으면 새로 남긴다.
  }
  const { data, error } = await supabase.from('equip_plans').insert({ project_id: projectId, ...body }).select('id').single();
  if (error) throw error;
  return data.id as string;
}

export async function removePlan(id: string): Promise<void> {
  const { error } = await supabase.from('equip_plans').delete().eq('id', id);
  if (error) throw error;
}
