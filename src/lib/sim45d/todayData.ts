/**
 * 메뉴 연계 데이터층 — 공정 설정(sim45d_setup)의 확정 공정표 · 공사일보 공정 실적(daily_logs.progress, 0056).
 * 계산은 today.ts(순수).
 */
import { supabase } from '../supabase';
import { confirmedSchedule } from './confirmedLoad';
import { listSetups } from './setupStore';
import { actEntries, cleanProgress, dailyActuals, lastMark, openActivities, spanGroups, type ActRef, type DayProgress, type SpanGroup, type TodayAct } from './today';

/** 일보에 적힌 공정 실적(날짜순). `upTo` 가 있으면 그날까지. 칸이 없으면(0056 전) 빈 목록. */
export async function listDailyProgress(projectId: string, upTo?: string): Promise<{ log_date: string; progress: DayProgress[] }[]> {
  let q = supabase.from('daily_logs').select('log_date, progress').eq('project_id', projectId).not('progress', 'is', null);
  if (upTo) q = q.lte('log_date', upTo);
  const { data, error } = await q.order('log_date', { ascending: true });
  if (error) return [];
  return (data ?? []).map((r) => ({ log_date: r.log_date as string, progress: cleanProgress(r.progress) })).filter((r) => r.progress.length);
}

/**
 * 그날 할 공정 작업(현장의 모든 공정 설정). 올린 공정표(XER·엑셀)는 자료관리에서 받아 읽고, 못 읽으면 skipped.
 * others: 그날 계획은 아니지만 안 끝난 작업(계획보다 먼저 했거나 기록을 빠뜨린 작업을 일보에 적을 때).
 * lastPct: 그날 전까지 마지막으로 적은 진도율(없으면 null).
 * 「끝남」은 그 전날까지의 일보 실적으로 판단한다(그날 아침 TBM 이 먼저라).
 */
export async function todayActs(projectId: string, date: string): Promise<{ acts: TodayAct[]; others: TodayAct[]; skipped: string[]; setups: number; spans: SpanGroup[]; lastPct: (ref: ActRef) => number | null }> {
  const { records } = await listSetups(projectId);
  if (!records.length) return { acts: [], others: [], skipped: [], setups: 0, spans: [], lastPct: () => null };
  const rows = (await listDailyProgress(projectId, date)).filter((r) => r.log_date < date);
  const acts: TodayAct[] = [], others: TodayAct[] = [], skipped: string[] = [], spans: SpanGroup[] = [];
  for (const r of records) {
    const s = await confirmedSchedule(r.data);
    if (!s) { if (r.data.files?.p6?.length) skipped.push(r.name); continue; }
    const actual = dailyActuals(rows, r.id);
    for (const a of openActivities(s, date, { id: r.id, name: r.name }, actual)) (a.today ? acts : others).push(a);
    spans.push(...spanGroups(s, r.id, actual));
  }
  return { acts, others, skipped, setups: records.length, spans, lastPct: (ref) => lastMark(rows, ref, date)?.pct ?? null };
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
