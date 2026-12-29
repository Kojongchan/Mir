/** 부재 카드 데이터층 — 공정 설정·일보 실적·TBM 을 현장마다 한 번 읽는다(계산은 memberCard.ts). */
import { accFileBlobUrl } from './aps';
import type { MemberSetup } from './memberCard';
import { decodeXer, parseXer } from './p6/xer';
import { readSchedule, type P6Schedule } from './p6/schedule';
import { adoptedSchedule, confirmedSource } from './sim45d/confirmed';
import { splitActivities, splitQuantities } from './sim45d/qtySplit';
import type { SetupData } from './sim45d/setup';
import type { LinkSet } from './sim45d/setup';
import { listSetups } from './sim45d/setupStore';
import { cleanProgress, dailyActuals, type DayProgress } from './sim45d/today';
import { supabase } from './supabase';

export interface MemberLog { id: string; log_date: string; progress: DayProgress[] }
export interface MemberTbm { id: string; work_date: string; title: string; crew: string | null; objects: string[]; acts: { setup: string; code: string }[] }
export interface MemberBase {
  setups: (MemberSetup & { links: LinkSet['links'] })[];
  logs: MemberLog[];
  tbms: MemberTbm[];
}

/** 확정 공정표: 채택한 개략 IPS, 또는 올린 P6(XER)를 받아 읽은 것. 없거나 못 읽으면 null. */
async function confirmedSchedule(data: SetupData): Promise<P6Schedule | null> {
  const f = data.files.p6?.[0];
  if (!f) { try { return adoptedSchedule(data); } catch { return null; } }
  if (!/\.xer$/i.test(f.name)) return null;
  let url = '';
  try {
    url = await accFileBlobUrl(f.accProjectId, f.accItemId);
    return readSchedule(parseXer(decodeXer(new Uint8Array(await (await fetch(url)).arrayBuffer())).text));
  } catch { return null; } finally { if (url) URL.revokeObjectURL(url); }
}

function costOf(data: SetupData, name: string, schedule: P6Schedule): ReadonlyMap<string, number> {
  if (!data.qtySplit) return new Map();
  try { return splitQuantities(data.qtySplit, name, splitActivities(schedule, data.links?.[0]?.wbsRoot), data.site).byCode; } catch { return new Map(); }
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
      id: r.id, name: r.name, source: confirmedSource(r.data)?.label ?? '확정 공정표', schedule, links,
      actuals: dailyActuals(logs, r.id), modelDates: !!r.data.files.model?.some((f) => f.urn), cost: costOf(r.data, r.name, schedule),
      linkedAt: (r.data.links ?? []).map((l) => l.at).sort().at(-1) ?? null,
    };
  }));
  return { setups: out.flatMap((s) => (s ? [s] : [])), logs, tbms };
}
