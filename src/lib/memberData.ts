/** 부재 카드 데이터층 — 공정 설정·일보 실적·TBM 을 현장마다 한 번 읽는다(계산은 memberCard.ts). */
import type { MemberSetup } from './memberCard';
import { activityCost, confirmedLabel, confirmedSchedule } from './sim45d/confirmedLoad';
import type { LinkSet } from './sim45d/setup';
import { listSetups } from './sim45d/setupStore';
import { spreadBase } from './sim45d/spans';
import { cleanProgress, dailyActuals, type DayProgress } from './sim45d/today';
import { supabase } from './supabase';

export interface MemberLog { id: string; log_date: string; progress: DayProgress[] }
export interface MemberTbm { id: string; work_date: string; title: string; crew: string | null; objects: string[]; acts: { setup: string; code: string }[] }
export interface MemberBase {
  setups: (MemberSetup & { links: LinkSet['links'] })[];
  logs: MemberLog[];
  tbms: MemberTbm[];
}

export async function loadMemberBase(projectId: string): Promise<MemberBase> {
  const [setups, logs, tbms] = await Promise.all([
    listSetups(projectId).then((r) => r.records).catch(() => []),
    supabase.from('daily_logs').select('id, log_date, progress').eq('project_id', projectId).not('progress', 'is', null).order('log_date')
      .then(({ data }) => (data ?? []).map((r) => ({ id: r.id as string, log_date: r.log_date as string, progress: cleanProgress(r.progress) }))),
    supabase.from('tbm_sessions').select('id, work_date, title, crew, lines, objects:area_view->objects').eq('project_id', projectId)
      .then(({ data }) => ((data ?? []) as unknown as { id: string; work_date: string; title: string; crew: string | null; lines: { act?: { setup: string; code: string } }[] | null; objects: string[] | null }[])
        .map((r): MemberTbm => ({ id: r.id, work_date: r.work_date, title: r.title, crew: r.crew, objects: r.objects ?? [], acts: (r.lines ?? []).flatMap((l) => (l.act ? [l.act] : [])) }))),
  ]);
  const out = await Promise.all(setups.map(async (r) => {
    const schedule = await confirmedSchedule(r.data);
    if (!schedule) return null;
    const links = (r.data.links ?? []).flatMap((l) => l.links);
    return {
      id: r.id, name: r.name, source: confirmedLabel(r.data), schedule, links,
      actuals: spreadBase(dailyActuals(logs, r.id), schedule.activities.map((a) => a.code)), modelDates: !!r.data.files.model?.some((f) => f.urn), cost: activityCost(r.data, r.name, schedule),
      linkedAt: (r.data.links ?? []).map((l) => l.at).sort().at(-1) ?? null,
    };
  }));
  return { setups: out.flatMap((s) => (s ? [s] : [])), logs, tbms };
}
