// 모델 물량(QTO, D40): 자체 엔진 속성 색인(PropSearchIndex.quantities)의 요소 객체를 현장에서 쓰는 단위로 묶어 합계한다.
//
// 철도 BIM 속성(A3_Level5 구조물 · A3_Level6 공종 · A3_Level7 개소 · A1_객체재료)이 있으면 그것으로, 없으면 범주·패밀리로.
// 수치는 SI(체적 m³ · 면적 m² · 길이 m). 체적이 없는 객체(예: 기초·교각·코핑 — 모델에 체적 속성이 비어 있음)는 개수만 세고 따로 센다.
// 4D 를 주면(객체 → 기준일 상태) 완료·진행·미착수 체적과 기준일 달에 끝나는 체적(이번 달 시공량)을 함께 낸다.

import type { QtyColumns, QtyTextField } from '../../viewer/PropSearchIndex';

export type QtyGroupBy = 'rail' | 'site' | 'category' | 'material' | 'level';
export const QTY_GROUP_LABEL: Record<QtyGroupBy, string> = {
  rail: '구조물 › 공종 › 부재',
  site: '구조물 › 개소',
  category: '범주 › 패밀리',
  material: '재료',
  level: '층 › 범주',
};

export type QtyPhase = 'done' | 'active' | 'future';

export interface QtyRow {
  key: string;
  group: string;
  item: string;
  count: number;
  vol: number;
  /** 체적 속성이 없는 객체 수(체적 합계에 빠짐). */
  noVol: number;
  area: number;
  len: number;
  /** 4D: 기준일 상태별 체적(연결된 객체만). */
  done: number;
  active: number;
  future: number;
  /** 4D: 기준일이 속한 달에 끝나는(끝날) 작업의 체적. */
  month: number;
  /** 4D 에 연결된 객체 수. */
  linked: number;
  ids: number[];
}

export interface QtyOptions {
  by: QtyGroupBy;
  /** 이 객체만(선택·4D 연결 등). null = 전체. */
  scope?: ReadonlySet<number> | null;
  /** 객체의 기준일 상태(4D 연결이 없으면 null). */
  phaseOf?: (id: number) => QtyPhase | null;
  /** 객체의 작업이 기준일 달에 끝나는지. */
  inMonth?: (id: number) => boolean;
}

const NONE = '(미분류)';

/** 패밀리 이름의 첫 토막('코핑_상선_P03,…' → '코핑', '강관말뚝' → '강관말뚝'). */
export function memberKind(family: string | null, fallback: string | null): string {
  const f = (family ?? '').trim();
  if (f) return f.split(/[_:]/)[0].trim() || f;
  return fallback ?? NONE;
}

export function aggregateQty(q: QtyColumns, opts: QtyOptions): QtyRow[] {
  const str = (f: QtyTextField, i: number): string | null => { const n = q.text[f][i]; return n >= 0 ? q.strings[n] : null; };
  const rows = new Map<string, QtyRow>();
  for (let i = 0; i < q.ids.length; i++) {
    const id = q.ids[i];
    if (opts.scope && !opts.scope.has(id)) continue;
    let group: string, item: string;
    switch (opts.by) {
      case 'rail': {
        const lv5 = str('lv5', i), lv6 = str('lv6', i);
        group = lv5 || lv6 ? [lv5 ?? NONE, lv6].filter(Boolean).join(' › ') : str('cat', i) ?? NONE;
        item = memberKind(str('fam', i), str('cat', i));
        break;
      }
      case 'site': group = str('lv5', i) ?? str('cat', i) ?? NONE; item = str('lv7', i) ?? str('lv8', i) ?? NONE; break;
      case 'category': group = str('cat', i) ?? NONE; item = str('fam', i) ?? NONE; break;
      case 'material': group = str('mat', i) ?? NONE; item = str('cat', i) ?? NONE; break;
      default: group = str('level', i) ?? NONE; item = str('cat', i) ?? NONE;
    }
    const key = `${group}\u0000${item}`;
    let r = rows.get(key);
    if (!r) { r = { key, group, item, count: 0, vol: 0, noVol: 0, area: 0, len: 0, done: 0, active: 0, future: 0, month: 0, linked: 0, ids: [] }; rows.set(key, r); }
    r.count++;
    r.ids.push(id);
    const v = q.vol[i], a = q.area[i], l = q.len[i];
    if (Number.isFinite(v)) r.vol += v; else r.noVol++;
    if (Number.isFinite(a)) r.area += a;
    if (Number.isFinite(l)) r.len += l;
    const ph = opts.phaseOf?.(id) ?? null;
    if (ph) {
      r.linked++;
      if (Number.isFinite(v)) { r[ph] += v; if (opts.inMonth?.(id)) r.month += v; }
    }
  }
  return [...rows.values()].sort((a, b) => a.group.localeCompare(b.group, 'ko', { numeric: true }) || a.item.localeCompare(b.item, 'ko', { numeric: true }));
}

/** 객체 목록의 합계(3D 선택 합계 줄). */
export function sumQty(q: QtyColumns, ids: ReadonlySet<number>): { count: number; vol: number; noVol: number; area: number; len: number } {
  let count = 0, vol = 0, noVol = 0, area = 0, len = 0;
  for (let i = 0; i < q.ids.length; i++) {
    if (!ids.has(q.ids[i])) continue;
    count++;
    if (Number.isFinite(q.vol[i])) vol += q.vol[i]; else noVol++;
    if (Number.isFinite(q.area[i])) area += q.area[i];
    if (Number.isFinite(q.len[i])) len += q.len[i];
  }
  return { count, vol, noVol, area, len };
}

/** 철도 속성(A3)이 있는 모델인지 — 기본 묶음을 고를 때. */
export function hasRailAttrs(q: QtyColumns): boolean {
  let n = 0;
  for (let i = 0; i < q.ids.length && n < 20; i++) if (q.text.lv5[i] >= 0) n++;
  return n >= 20 || (n > 0 && n === q.ids.length);
}

/** 물량 칸에서 이 객체들만 남긴다(중복 파일 쪽 빼기 등). */
export function keepQuantities(q: QtyColumns, keep: (id: number) => boolean): QtyColumns {
  const at: number[] = [];
  for (let i = 0; i < q.ids.length; i++) if (keep(q.ids[i])) at.push(i);
  if (at.length === q.ids.length) return q;
  const pickI = (a: Int32Array) => Int32Array.from(at, i => a[i]);
  const pickF = (a: Float64Array) => Float64Array.from(at, i => a[i]);
  const text = Object.fromEntries(Object.entries(q.text).map(([k, a]) => [k, pickI(a)])) as QtyColumns['text'];
  return { ids: pickI(q.ids), vol: pickF(q.vol), area: pickF(q.area), len: pickF(q.len), text, strings: q.strings };
}
