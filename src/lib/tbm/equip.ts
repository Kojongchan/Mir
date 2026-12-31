/**
 * 장비 운용 계획(D57) → 그날 TBM: 작업 한 줄, 「몇 m 안에 들어가지 마세요」 한 줄, 작업 위치 화면(크레인이 놓인 3D 사진). 순수 계산(tests/tbm.test.mjs).
 */
import type { BimView } from '../bimView';
import type { PlanRow } from '../equip/plans';
import type { TbmLine } from './core';

export interface EquipForTbm { work: TbmLine; keepOut: TbmLine; view: BimView | null }

/** `ids` 는 새 줄 두 개의 id. */
export function equipForTbm(row: Pick<PlanRow, 'id' | 'title' | 'result' | 'view'>, ids: readonly [string, string]): EquipForTbm {
  const r = row.result, clear = r?.clear ? Math.ceil(r.clear) : null;
  return {
    work: { id: ids[0], kind: 'work', ko: [row.title, r?.crane && `${r.crane}${r.radius ? `, 작업 반경 ${r.radius.toFixed(1)} m` : ''}`].filter(Boolean).join(' — '), equip: row.id },
    keepOut: { id: ids[1], kind: 'rule', cat: 'lift', ko: clear ? `크레인 둘레 ${clear} m 안에는 들어가지 마세요.` : '크레인이 도는 자리와 매달린 부재 아래에는 들어가지 마세요.', equip: row.id },
    view: row.view && { ...row.view, place: row.title, equip: row.id, marks: row.view.marks?.map((m) => ({ ...m, refs: [ids[1]] })) },
  };
}
