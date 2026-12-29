// 수량분개 결과를 사람이 확인하는 표로: 작업 종류별 금액(공정표에 적힌 계약금액과 나란히), 모델 체적에서 기둥·코핑 몫. 순수 함수.
import { partOf, placeOf } from './autolink.js';
import type { SplitResult } from './qtySplit';
import type { P6Schedule } from '../p6/schedule';

export interface WorkRow { name: string; count: number; split: number; p6: number | null; min: number; max: number }

/** 작업 이름에서 종류만: 'WPC거더 제작(4/138/138)' → 'WPC거더 제작', '코핑시공' 그대로. */
const kindOf = (name: string) => name.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim() || name;

/** 작업 종류마다 작업 수 · 분개 금액 · 공정표 계약금액 · 한 작업의 최소~최대. 금액이 어느 쪽에도 없는 작업은 뺀다. 공정표 순서. */
export function workRows(split: Pick<SplitResult, 'byCode'>, s: Pick<P6Schedule, 'activities'>, p6: ReadonlyMap<string, number> | null): WorkRow[] {
  const rows = new Map<string, WorkRow>();
  for (const a of s.activities) {
    const v = split.byCode.get(a.code), w = p6?.get(a.code);
    if (v == null && w == null) continue;
    const name = kindOf(a.span ? a.name.slice(0, -a.span.id.length) : a.name), r = rows.get(name) ?? rows.set(name, { name, count: 0, split: 0, p6: p6 ? 0 : null, min: Infinity, max: 0 }).get(name)!;
    r.count++; r.split += v ?? 0; r.min = Math.min(r.min, v ?? 0); r.max = Math.max(r.max, v ?? 0);
    if (r.p6 != null) r.p6 += w ?? 0;
  }
  return [...rows.values()].sort((a, b) => b.split - a.split);
}

interface VolumeObject { label?: string; name?: string; type?: string; comment?: string; volume?: number | null }
/** 개소마다 기둥·코핑 체적(모델). */
export function pierVolumes(objects: readonly VolumeObject[]): Map<string, { pier: number; coping: number }> {
  const out = new Map<string, { pier: number; coping: number }>();
  for (const o of objects) {
    if (!o.volume) continue;
    const part = [o.label, o.name, o.type, o.comment].map(partOf).find(Boolean), place = [o.label, o.comment, o.type, o.name].map(placeOf).find(Boolean);
    if (!place || (part !== 'pier' && part !== 'coping')) continue;
    const v = out.get(place) ?? out.set(place, { pier: 0, coping: 0 }).get(place)!;
    v[part] += o.volume;
  }
  return out;
}
