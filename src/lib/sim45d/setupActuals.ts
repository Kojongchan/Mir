/** 한 대상의 실적 = 모델 속성(A5 실시공정) + 공사일보. 4D/5D 화면과 공정률 자동 계산이 같은 함수를 쓴다(순수). */
import type { P6Schedule } from '../p6/schedule';
import { confirmedSource } from './confirmed';
import { actualsFromModel, type ActualObject, type ModelActuals } from './modelActuals';
import type { SetupData } from './setup';
import { mergeActuals } from './today';
import { wbsScope } from './wbsScope';

export function setupActuals(data: SetupData, s: P6Schedule, objects: readonly ActualObject[] | null, daily: ModelActuals | null): { model: ModelActuals | null; merged: ModelActuals | null } {
  if (!objects?.length) return { model: null, merged: daily };
  const top = s.wbs.find((w) => !w.parentId);
  const rule = confirmedSource(data)?.kind === 'draft' && top ? wbsScope(s).under(top.id) : undefined;
  const model = actualsFromModel([...objects], new Set(s.activities.map((a) => a.code)), { links: (data.links ?? []).flatMap((l) => l.links), rule });
  return { model, merged: mergeActuals(model.byCode.size ? model : null, daily) };
}
