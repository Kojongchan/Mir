/**
 * 메뉴 연계 데이터층 — 공정 설정(sim45d_setup)의 확정 공정표 · 공사일보 공정 실적(daily_logs.progress, 0056).
 * 계산은 today.ts(순수).
 */
import { supabase } from '../supabase';
import { adoptedSchedule } from './confirmed';
import { listSetups } from './setupStore';
import { actEntries, activitiesOn, cleanProgress, dailyActuals, type ActRef, type DayProgress, type TodayAct } from './today';

/** 일보에 적힌 공정 실적(날짜순). `upTo` 가 있으면 그날까지. 칸이 없으면(0056 전) 빈 목록. */
export async function listDailyProgress(projectId: string, upTo?: string): Promise<{ log_date: string; progress: DayProgress[] }[]> {
  let q = supabase.from('daily_logs').select('log_date, progress').eq('project_id', projectId).not('progress', 'is', null);
  if (upTo) q = q.lte('log_date', upTo);
  const { data, error } = await q.order('log_date', { ascending: true });
  if (error) return [];
  return (data ?? []).map((r) => ({ log_date: r.log_date as string, progress: cleanProgress(r.progress) })).filter((r) => r.progress.length);
}

/**
 * 그날 할 공정 작업(현장의 모든 공정 설정). 확정 공정표가 채택한 개략 IPS 인 것만 — P6 파일을 올린 설정은 아직 건너뛴다(skipped).
 * 「끝남」은 그 전날까지의 일보 실적으로 판단한다(그날 아침 TBM 이 먼저라).
 */
export async function todayActs(projectId: string, date: string): Promise<{ acts: TodayAct[]; skipped: string[]; setups: number }> {
  const { records } = await listSetups(projectId);
  if (!records.length) return { acts: [], skipped: [], setups: 0 };
  const rows = (await listDailyProgress(projectId, date)).filter((r) => r.log_date < date);
  const acts: TodayAct[] = [], skipped: string[] = [];
  for (const r of records) {
    if (r.data.files?.p6?.length) { skipped.push(r.name); continue; }
    let s: ReturnType<typeof adoptedSchedule>;
    try { s = adoptedSchedule(r.data); } catch { continue; }
    if (!s) continue;
    acts.push(...activitiesOn(s, date, { id: r.id, name: r.name }, dailyActuals(rows, r.id)));
  }
  return { acts, skipped, setups: records.length };
}

/** 고른 공정 작업들에 연결된 부재를 찾을 속성 항목(통합모델이 이것으로 정확히 고른다). */
export async function actLocateEntries(projectId: string, refs: readonly ActRef[]): Promise<string[]> {
  if (!refs.length) return [];
  const { records } = await listSetups(projectId);
  const out = new Set<string>();
  for (const r of records) {
    const codes = [...new Set(refs.filter((x) => x.setup === r.id).map((x) => x.code))];
    if (!codes.length) continue;
    for (const e of actEntries((r.data.links ?? []).flatMap((l) => l.links), codes)) out.add(e);
  }
  return [...out];
}
