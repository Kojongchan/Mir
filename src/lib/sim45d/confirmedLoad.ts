/** 확정 공정표 읽기(데이터층): 채택한 개략 IPS 는 다시 계산하고, 올린 P6(XER)는 자료관리에서 받아 읽는다. 같은 것은 한 번만. */
import { accFileBlobUrl } from '../aps';
import { readSchedule, type P6Schedule } from '../p6/schedule';
import { decodeXer, parseXer } from '../p6/xer';
import { adoptedSchedule, confirmedSource } from './confirmed';
import { splitActivities, splitQuantities, type SplitResult } from './qtySplit';
import type { SetupData, SetupFile } from './setup';

const files = new Map<string, Promise<P6Schedule | null>>();

async function readXer(f: SetupFile): Promise<P6Schedule> {
  const url = await accFileBlobUrl(f.accProjectId, f.accItemId);
  try { return readSchedule(parseXer(decodeXer(new Uint8Array(await (await fetch(url)).arrayBuffer())).text)); } finally { URL.revokeObjectURL(url); }
}

/** 없거나(확정 전·엑셀) 못 읽으면 null. */
export function confirmedSchedule(data: SetupData): Promise<P6Schedule | null> {
  const f = data.files.p6?.[0];
  if (!f) { try { return Promise.resolve(adoptedSchedule(data)); } catch { return Promise.resolve(null); } }
  if (!/\.xer$/i.test(f.name)) return Promise.resolve(null);
  const key = `${f.accItemId}|${f.pickedAt}`;
  let p = files.get(key);
  if (!p) { p = readXer(f).catch(() => { files.delete(key); return null; }); files.set(key, p); }
  return p;
}

export const confirmedLabel = (data: SetupData): string => confirmedSource(data)?.label ?? '확정 공정표';

/** 수량분개(9단계): 내역 항목마다 이 대상 몫과 작업별 배분. 없거나 못 풀면 null. */
export function activitySplit(data: SetupData, name: string, schedule: P6Schedule): SplitResult | null {
  if (!data.qtySplit) return null;
  try { return splitQuantities(data.qtySplit, name, splitActivities(schedule, data.links?.[0]?.wbsRoot), data.site); } catch { return null; }
}

/** 작업 → 공사비(9단계 수량분개, 계약 기준). 수량분개가 없으면 빈 표. */
export function activityCost(data: SetupData, name: string, schedule: P6Schedule): ReadonlyMap<string, number> {
  return activitySplit(data, name, schedule)?.byCode ?? new Map();
}
