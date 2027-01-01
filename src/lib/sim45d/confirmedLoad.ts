/** 확정 공정표 읽기(데이터층): 채택한 개략 IPS 는 다시 계산하고, 올린 공정표(XER·엑셀)는 자료관리에서 받아 읽는다. 같은 것은 한 번만. */
import { accFileBlobUrl } from '../aps';
import type { P6Activity, P6Schedule } from '../p6/schedule';
import { readScheduleFile, type ReadFile } from '../p6/sheetFile';
import { adoptedSchedule, confirmedSource } from './confirmed';
import { p6Cost } from './p6Cost';
import { splitActivities, splitQuantities, type SplitResult } from './qtySplit';
import type { SetupData, SetupFile } from './setup';
import { expandSpans } from './spans';

const bytes = new Map<string, Promise<Uint8Array>>(), files = new Map<string, Promise<ReadFile>>();

/** 올린 공정표 파일 내용(같은 파일은 한 번만 받는다). */
export function uploadedBytes(f: SetupFile): Promise<Uint8Array> {
  const key = `${f.accItemId}|${f.pickedAt}`;
  let p = bytes.get(key);
  if (!p) {
    p = (async () => {
      const url = await accFileBlobUrl(f.accProjectId, f.accItemId);
      try { return new Uint8Array(await (await fetch(url)).arrayBuffer()); } finally { URL.revokeObjectURL(url); }
    })();
    p.catch(() => bytes.delete(key));
    bytes.set(key, p);
  }
  return p;
}

/** 올린 공정표(XER·엑셀) 읽기 — 엑셀은 저장한 열 맞춤으로, 경간 계획이 있으면 펼쳐서(xer 는 원본 그대로). 못 읽으면 까닭을 던진다. */
export function uploadedSchedule(data: SetupData): Promise<ReadFile> | null {
  const f = data.files.p6?.[0];
  if (!f) return null;
  const key = `${f.accItemId}|${f.pickedAt}|${JSON.stringify([data.p6Sheet ?? null, data.p6Scope ?? null, data.spans ?? null])}`;
  let p = files.get(key);
  if (!p) {
    p = uploadedBytes(f).then(b => readScheduleFile(b, f.name, data.p6Sheet, data.p6Scope)).then(r => ({ ...r, schedule: expandSpans(r.schedule, data.spans) }));
    p.catch(() => files.delete(key));
    files.set(key, p);
  }
  return p;
}

/** 올린 공정표 전체(범위로 줄이기 전) — 범위를 고르는 화면용. */
export const uploadedWhole = (data: SetupData): Promise<ReadFile> | null => uploadedSchedule({ ...data, p6Scope: undefined, spans: undefined });

/** 없거나(확정 전) 못 읽으면 null. */
export function confirmedSchedule(data: SetupData): Promise<P6Schedule | null> {
  const p = uploadedSchedule(data);
  if (!p) { try { const s = adoptedSchedule(data); return Promise.resolve(s && expandSpans(s, data.spans)); } catch { return Promise.resolve(null); } }
  return p.then(r => r.schedule, () => null);
}

export const confirmedLabel = (data: SetupData): string => confirmedSource(data)?.label ?? '확정 공정표';

/** 수량분개(9단계): 내역 항목마다 이 대상 몫과 작업별 배분. 없거나 못 풀면 null. */
export function activitySplit(data: SetupData, name: string, schedule: P6Schedule): SplitResult | null {
  if (!data.qtySplit) return null;
  try { return splitQuantities(data.qtySplit, name, splitActivities(schedule, data.links?.[0]?.wbsRoot), data.site); } catch { return null; }
}

/** 공사비가 어디서 왔나: split = 9단계 수량분개(내역서), p6 = 공정표에 적힌 계약금액. null = 없음(공정률은 작업 기간으로). */
export type CostBasis = 'split' | 'p6' | null;
export interface ActivityCost { cost: ReadonlyMap<string, number>; basis: CostBasis; unpriced: P6Activity[] }
/** 작업 → 공사비. 수량분개가 있으면 그것, 없으면 공정표의 계약금액. */
export function activityCostOf(data: SetupData, name: string, schedule: P6Schedule): ActivityCost {
  const split = activitySplit(data, name, schedule)?.byCode;
  if (split?.size) return { cost: split, basis: 'split', unpriced: [] };
  const p6 = p6Cost(schedule);
  return p6 ? { cost: p6.byCode, basis: 'p6', unpriced: p6.unpriced } : { cost: new Map(), basis: null, unpriced: [] };
}
export const activityCost = (data: SetupData, name: string, schedule: P6Schedule): ReadonlyMap<string, number> => activityCostOf(data, name, schedule).cost;
