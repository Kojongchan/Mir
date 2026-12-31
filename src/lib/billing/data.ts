/** 기성 회차 데이터층 — 표(0057)와 계산에 넣을 자료(확정 공정표·수량분개·실적·공사일보) 읽기. */
import { activitySplit, confirmedLabel } from '../sim45d/confirmedLoad';
import { loadTargets } from '../sim45d/siteProgressData';
import { listSetups } from '../sim45d/setupStore';
import { actEntries } from '../sim45d/today';
import { supabase } from '../supabase';
import type { BimView } from '../bimView';
import { normalizeForm } from './form';
import type { Amt, BillingForm, RoundEdits, RoundKind, RoundLog, RoundResult, RoundTarget } from './round';

export interface RoundHistory { at: string; name: string; action: 'close' | 'reopen' }
/** 회차 목록 한 줄(무거운 계산 결과와 사진은 빼고 금액만). */
export interface RoundRow {
  id: string; seq: number; phase: number; no: number; kind: RoundKind; basis_date: string; status: 'draft' | 'closed';
  edits: RoundEdits; history: RoundHistory[]; view: BimView | null; closed_at: string | null; updated_at: string;
  /** 마감한 회차의 도급액계(부가세 포함). */
  grand: Amt | null;
}
const COLS = 'id, seq, phase, no, kind, basis_date, status, edits, history, view, closed_at, updated_at, grand:result->grand';

export async function listRounds(projectId: string): Promise<RoundRow[]> {
  const { data, error } = await supabase.from('billing_rounds').select(COLS).eq('project_id', projectId).order('seq');
  if (error) throw error;
  return (data ?? []) as unknown as RoundRow[];
}
export async function getRoundResult(id: string): Promise<RoundResult | null> {
  const { data, error } = await supabase.from('billing_rounds').select('result').eq('id', id).maybeSingle();
  if (error) throw error;
  return (data?.result as RoundResult | null | undefined) ?? null;
}
export async function getRoundImage(id: string): Promise<string | null> {
  const { data, error } = await supabase.from('billing_rounds').select('image').eq('id', id).maybeSingle();
  if (error) throw error;
  return (data?.image as string | null | undefined) ?? null;
}
export async function createRound(projectId: string, input: { phase: number; no: number; kind: RoundKind; basis_date: string }): Promise<string> {
  const { data, error } = await supabase.from('billing_rounds').insert({ project_id: projectId, ...input }).select('id').single();
  if (error) throw error;
  return data.id as string;
}
async function patchRound(id: string, patch: Record<string, unknown>): Promise<void> {
  const { data, error } = await supabase.from('billing_rounds').update(patch).eq('id', id).select('id');
  if (error) throw error;
  if (!data?.length) throw new Error('이 회차를 수정할 권한이 없거나 이미 삭제되었습니다.');
}
export const saveRound = (id: string, patch: { edits?: RoundEdits; kind?: RoundKind; phase?: number; no?: number; basis_date?: string }) => patchRound(id, patch);
export const saveRoundView = (id: string, view: BimView | null, image: string | null) => patchRound(id, { view, image });
export const closeRound = (id: string, edits: RoundEdits, result: RoundResult) => patchRound(id, { status: 'closed', edits, result });
export const reopenRound = (id: string) => patchRound(id, { status: 'draft' });
export async function deleteRound(id: string): Promise<void> {
  const { data, error } = await supabase.from('billing_rounds').delete().eq('id', id).select('id');
  if (error) throw error;
  if (!data?.length) throw new Error('이 회차를 삭제할 권한이 없거나 이미 삭제되었습니다.');
}

/** 서류 설정. 저장한 적이 없으면 saved = false. */
export async function getForm(projectId: string): Promise<{ form: BillingForm; saved: boolean }> {
  const { data, error } = await supabase.from('billing_forms').select('data').eq('project_id', projectId).maybeSingle();
  if (error) throw error;
  return { form: normalizeForm(data?.data), saved: !!data };
}
export async function saveForm(projectId: string, form: BillingForm): Promise<void> {
  const { error } = await supabase.from('billing_forms').upsert({ project_id: projectId, data: form, updated_at: new Date().toISOString() }, { onConflict: 'project_id' });
  if (error) throw error;
}

export interface BillingLoad {
  targets: RoundTarget[];
  waiting: string[];
  modelFailed: string[];
  /** 수량분개에서 짝을 못 찾아 계산에 없는 내역. */
  unmatched: { count: number; amount: number };
  /** 산출서와 모델 수량이 다른데 아직 판정하지 않은 곳(공정·공사비 「산출서와 비교」). */
  qtyTodo: { name: string; count: number }[];
}
/** 기준일까지의 실적으로 계산할 자료. */
export async function loadBilling(projectId: string, basis: string): Promise<BillingLoad> {
  const { targets, waiting, modelFailed } = await loadTargets(projectId, basis);
  const out: RoundTarget[] = [], unmatched = { count: 0, amount: 0 }, seen = new Set<string>();
  for (const { record: r, base, schedule } of targets) {
    const split = activitySplit(r.data, r.name, base);
    if (!split) { waiting.push(`${r.name}(수량분개 없음)`); continue; }
    const section = r.data.qtySplit!.section;
    out.push({ id: r.id, name: r.name, source: confirmedLabel(r.data), section, schedule, lines: split.lines });
    // 같은 내역을 상·하선이 나눠 쓰면 못 찾은 항목은 한 번만 센다.
    for (const l of split.lines) {
      if (l.status !== 'unmatched' || seen.has(`${section}|${l.id}`)) continue;
      seen.add(`${section}|${l.id}`); unmatched.count++; unmatched.amount += l.amount;
    }
  }
  const qtyTodo = targets.flatMap(({ record: r }) => (r.data.qtySplit && r.data.qtyOpen?.todo ? [{ name: r.name, count: r.data.qtyOpen.todo }] : []));
  return { targets: out, waiting, modelFailed, unmatched, qtyTodo };
}

/** 기간(앞 회차 기준일 다음 날 ~ 기준일)의 공사일보. */
export async function logsBetween(projectId: string, from: string | null, to: string): Promise<RoundLog[]> {
  let q = supabase.from('daily_logs').select('id, log_date, weather, manpower, equipment, content').eq('project_id', projectId).lte('log_date', to);
  if (from) q = q.gt('log_date', from);
  const { data, error } = await q.order('log_date').limit(400);
  if (error) throw error;
  return (data ?? []).map((r) => ({ id: r.id, date: r.log_date, weather: r.weather ?? '', people: r.manpower ?? 0, equipment: r.equipment ?? 0, content: r.content ?? '' }));
}

/** 회차의 부재를 모델에서 찾을 속성 항목 — 이번 회차 · 지난 회차까지 · 아직. */
export async function roundEntries(projectId: string, acts: readonly { setup: string; code: string; prev: number; pct: number }[]): Promise<{ now: string[]; before: string[]; rest: string[] }> {
  const { records } = await listSetups(projectId);
  const pick = (want: (a: { prev: number; pct: number }) => boolean) => [...new Set(records.flatMap((r) => {
    const codes = acts.filter((a) => a.setup === r.id && want(a)).map((a) => a.code);
    return codes.length ? actEntries((r.data.links ?? []).flatMap((l) => l.links), codes) : [];
  }))];
  return { now: pick((a) => a.pct > a.prev), before: pick((a) => a.pct <= a.prev && a.pct > 0), rest: pick((a) => a.pct <= 0) };
}
