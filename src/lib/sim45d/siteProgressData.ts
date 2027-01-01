/** 공정률 자동 계산 데이터층 — 현장의 확정 공정표·공사비·실적(모델 속성 + 공사일보)을 읽어 siteProgress(순수)에 넘긴다. */
import { activityCostOf, confirmedLabel, confirmedSchedule } from './confirmedLoad';
import { applyActuals, type ActualObject } from './modelActuals';
import { ymd } from './modelDates';
import { fetchModelObjects } from './modelObjects';
import { setupActuals } from './setupActuals';
import { listSetups, type SetupRecord } from './setupStore';
import type { P6Schedule } from '../p6/schedule';
import { siteProgress, type ProgressTarget, type SiteProgress } from './siteProgress';
import { dailyActuals, dailyToActuals } from './today';
import { listDailyProgress } from './todayData';

/**
 * 모델 객체 중 실적 날짜가 있는 것만(변환본 버전마다 고정 — urn 이 바뀌면 다른 것). 받는 데 몇 초 걸려 이 브라우저에 작게 보관한다.
 */
const dated = new Map<string, Promise<ActualObject[]>>();
const CACHE = 'mir-model-dates-v1';
const cacheUrl = (urn: string) => `https://cache.local/${CACHE}/${encodeURIComponent(urn)}`;

async function readDated(urn: string): Promise<ActualObject[]> {
  const box = 'caches' in globalThis ? await caches.open(CACHE).catch(() => null) : null;
  const kept = await box?.match(cacheUrl(urn)).then((r) => r?.json() as Promise<ActualObject[]> | undefined).catch(() => undefined);
  if (Array.isArray(kept)) return kept;
  const list = (await fetchModelObjects(urn, () => {})).filter((o) => ymd(o.actualStart)) // 빈 양식 글자(YYYY-MM-DD)는 뺀다
    .map((o): ActualObject => ({ id: o.id, ext: o.ext, ifcGuid: o.ifcGuid, code: o.code, label: o.label, name: o.name, type: o.type, comment: o.comment, ifcClass: o.ifcClass, actualStart: o.actualStart, actualFinish: o.actualFinish }));
  await box?.put(cacheUrl(urn), new Response(JSON.stringify(list), { headers: { 'content-type': 'application/json' } })).catch(() => { /* 보관 공간 없음 */ });
  return list;
}
/** 모델의 실적 날짜가 있는 객체 — 공정현황·기성·부재 창이 같은 것을 쓴다. */
export function datedObjects(urn: string): Promise<ActualObject[]> {
  let p = dated.get(urn);
  if (!p) { p = readDated(urn); dated.set(urn, p); p.catch(() => dated.delete(urn)); }
  return p;
}

export interface SiteProgressLoad {
  progress: SiteProgress | null;
  /** 확정 공정표가 없어 뺀 대상 이름. */
  waiting: string[];
  /** 모델 속성의 실적을 읽지 못한 대상(그 실적 없이 계산됨 — 값이 낮게 나온다). */
  modelFailed: string[];
}

/** 확정 공정표에 실적을 넣은 구조물 하나(공정률·기성이 같이 쓴다). */
export interface LoadedTarget { record: SetupRecord; /** 확정 공정표 그대로(공사비 배분은 이것으로). */ base: P6Schedule; schedule: P6Schedule }
/** until 까지의 공사일보와 모델 속성·P6 실적을 확정 공정표에 넣는다. */
export async function loadTargets(projectId: string, until: string): Promise<{ targets: LoadedTarget[]; waiting: string[]; modelFailed: string[] }> {
  const [{ records }, rows] = await Promise.all([listSetups(projectId), listDailyProgress(projectId, until)]);
  const targets: LoadedTarget[] = [], waiting: string[] = [], modelFailed: string[] = [];
  await Promise.all(records.map(async (r, i) => {
    const s = await confirmedSchedule(r.data);
    if (!s) { waiting.push(r.name); return; }
    const urns = (r.data.files.model ?? []).flatMap((m) => (m.urn ? [m.urn] : []));
    let objects: ActualObject[] | null = null;
    if (urns.length) { try { objects = (await Promise.all(urns.map(datedObjects))).flat(); } catch { modelFailed.push(r.name); } }
    const daily = dailyToActuals(dailyActuals(rows, r.id), new Set(s.activities.map((a) => a.code)));
    targets[i] = { record: r, base: s, schedule: applyActuals(s, setupActuals(r.data, s, objects, daily).merged).schedule };
  }));
  return { targets: targets.filter(Boolean), waiting, modelFailed };
}

export async function loadSiteProgress(projectId: string, today: string): Promise<SiteProgressLoad> {
  const { targets, waiting, modelFailed } = await loadTargets(projectId, today);
  const list = targets.map(({ record: r, base, schedule }): ProgressTarget => ({ id: r.id, name: r.name, source: confirmedLabel(r.data), schedule, ...activityCostOf(r.data, r.name, base) }));
  return { progress: siteProgress(list, today), waiting, modelFailed };
}
