/**
 * 작업별 공사비를 공정표에서(사용자 12-29 「계약금액으로 공정률」): 수량분개(9단계)가 없는 대상은 P6 의 사용자 칸 「계약금액」을 공정률의 무게로 쓴다.
 * 자원에 적힌 비용(TASKRSRC)은 쓰지 않는다 — 실제 파일에서 같은 금액이 두 번 배정된 작업이 있었다.
 * 금액이 절반도 안 적힌 공정표는 일부 공종만의 공정률이 되므로 쓰지 않는다(작업 기간으로). 적히지 않은 작업은 무게가 0 — 세어서 알린다.
 */
import type { P6Activity, P6Schedule } from '../p6/schedule';

const LABELS = [/^계약\s*금액$/, /^도급\s*(금액|액)$/, /^공사비$/];
const isWork = (a: P6Activity) => a.taskType === 'TT_Task' && a.durationDays > 0;

export interface P6Cost {
  /** 작업(Activity ID) → 금액(원). */
  byCode: ReadonlyMap<string, number>;
  /** 금액이 적히지 않은 작업(마일스톤 제외). */
  unpriced: P6Activity[];
}

export function p6Cost(s: P6Schedule): P6Cost | null {
  const works = s.activities.filter(isWork);
  const names = new Set(s.activities.flatMap((a) => Object.keys(a.udfs)));
  const label = LABELS.flatMap((re) => [...names].filter((n) => re.test(n.trim())))[0];
  if (!label || !works.length) return null;
  const byCode = new Map<string, number>();
  for (const a of s.activities) { const v = Number(a.udfs[label]); if (v > 0 && Number.isFinite(v)) byCode.set(a.code, v); }
  const unpriced = works.filter((a) => !byCode.has(a.code));
  return byCode.size && unpriced.length <= works.length / 2 ? { byCode, unpriced } : null;
}

/** 금액이 없는 작업을 한 줄로: 「WPC거더 제작 19개, 준비작업 2개 외 3개」(괄호 안 번호는 떼고 묶는다). */
export function unpricedText(list: readonly Pick<P6Activity, 'name'>[]): string {
  const by = new Map<string, number>();
  for (const a of list) { const k = a.name.replace(/\s*[（(].*$/, '').trim() || a.name; by.set(k, (by.get(k) ?? 0) + 1); }
  const top = [...by].sort((x, y) => y[1] - x[1]), rest = top.slice(2).reduce((n, [, c]) => n + c, 0);
  return top.slice(0, 2).map(([k, n]) => `${k} ${n.toLocaleString()}개`).join(', ') + (rest ? ` 외 ${rest.toLocaleString()}개` : '');
}
