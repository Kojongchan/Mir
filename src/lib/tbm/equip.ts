/**
 * 장비 운용 작업계획(D57·D59) → 해당일 TBM: 작업 내용, 출입통제구역, 작업 위치 화면(장비 배치 3D). 순수 계산(tests/tbm.test.mjs).
 * 장비 기준의 계획(부재 여럿)은 작업반경·통제 반경이 이미 가장 큰 값이다 — 부재 수만 덧붙인다.
 */
import type { BimView } from '../bimView';
import type { PlanRow } from '../equip/plans';
import type { TbmLine } from './core';

export interface EquipForTbm { work: TbmLine; keepOut: TbmLine; view: BimView | null }

/** `ids` 는 새 줄 두 개의 id. */
export function equipForTbm(row: Pick<PlanRow, 'id' | 'title' | 'result' | 'view'>, ids: readonly [string, string]): EquipForTbm {
  const r = row.result, clear = r?.clear ? Math.ceil(r.clear) : null, n = r?.lifts?.length ?? 1;
  return {
    work: { id: ids[0], kind: 'work', ko: [row.title, r?.crane && `${r.crane}${r.radius ? `, 작업반경 ${r.radius.toFixed(1)} m` : ''}${n > 1 ? `, 부재 ${n}개 순차 인양` : ''}`].filter(Boolean).join(' — '), equip: row.id },
    keepOut: { id: ids[1], kind: 'rule', cat: 'lift', ko: clear ? `크레인 출입통제구역(반경 ${clear} m) 안으로 들어가지 마세요.` : '크레인 작업반경과 인양물 하부에는 들어가지 마세요.', equip: row.id },
    view: row.view && { ...row.view, place: row.title, equip: row.id, marks: row.view.marks?.map((m) => ({ ...m, refs: [ids[1]] })) },
  };
}
