// 다리 띠(D55): 공정표의 작업을 다리 모양으로 늘어놓는다 — 가로는 교대·교각·경간 순서, 세로는 공동구·거더·코핑·기둥·기초.
// 선형 구조물은 3D 로는 한눈에 안 들어오고 공정표로는 어디인지 모른다. 한 줄 그림에서 색으로 보고 누르면 그 자리로 간다.
// 개소는 WBS 이름이나 작업 이름에서(자동 연결과 같은 규칙), 부위는 작업 이름에서 읽는다. 다리가 아니면(교각이 셋 미만) null.
// 순수 함수.
import type { P6Schedule } from '../p6/schedule';
import { partOf, placeOf, spansOfName, type LinkPart } from './autolink';

export type StripPart = 'deck' | 'girder' | 'coping' | 'pier' | 'found';
export const STRIP_PART_LABEL: Record<StripPart, string> = { deck: '상판·공동구', girder: '거더·받침', coping: '코핑', pier: '교각', found: '기초' };
export interface Strip {
  /** 'A1','P1',…,'A2' — 공정표에 없는 끝 지점은 ''. */
  supports: string[];
  /** 경간 번호(S1 = 첫 교대와 P1 사이). */
  spans: number[];
  /** 'P20|coping' · 'S12|girder' → 작업 코드 */
  cells: ReadonlyMap<string, readonly string[]>;
}

const PART: Record<LinkPart, StripPart> = { deck: 'deck', special: 'girder', bearing: 'girder', girder: 'girder', coping: 'coping', pier: 'pier', abutment: 'pier', foundation: 'found' };
const MAX = 400;

/** 작업 이름이 맡는 경간들: 'S3~S7' · 'S1,S2' · 'S12'. */
export function spansIn(name: string): number[] {
  const range = spansOfName(name);
  if (range) return range.hi - range.lo < MAX ? Array.from({ length: range.hi - range.lo + 1 }, (_, i) => range.lo + i) : [];
  return [...new Set([...name.toUpperCase().matchAll(/(?:^|[^A-Z0-9])S\s?0*(\d{1,3})(?!\d)/g)].map((m) => Number(m[1])))];
}

export function bridgeStrip(s: P6Schedule): Strip | null {
  const wbs = new Map(s.wbs.map((w) => [w.id, w]));
  const placeOfWbs = (id: string) => { for (let w = wbs.get(id), i = 0; w && i < 64; i++, w = w.parentId ? wbs.get(w.parentId) : undefined) { const p = placeOf(w.name) ?? placeOf(w.code); if (p) return p; } return null; };
  const cells = new Map<string, string[]>(), supports = new Set<string>(), spans = new Set<number>();
  const put = (key: string, code: string) => { const l = cells.get(key); if (l) l.push(code); else cells.set(key, [code]); };
  for (const a of s.activities) {
    if (a.taskType !== 'TT_Task' && a.taskType !== 'TT_Rsrc') continue;
    const link = partOf(a.name), part = link ? PART[link] : null;
    if (part === 'deck' || part === 'girder') {
      for (const n of a.span ? [Number(a.span.id.slice(1))] : spansIn(a.name)) { spans.add(n); put(`S${n}|${part}`, a.code); }
      continue;
    }
    const place = placeOf(a.name) ?? placeOfWbs(a.wbsId);
    if (!place) continue;
    supports.add(place); put(`${place}|${part ?? 'pier'}`, a.code);
  }
  const no = (p: string) => Number(p.slice(1)), piers = [...supports].filter((p) => p[0] === 'P').map(no);
  if (piers.length < 3) return null;
  // 빠진 교각도 자리는 둔다 — 순서와 간격이 다리와 같아야 어디인지 안다.
  const lo = Math.min(...piers), hi = Math.max(...piers), abut = [...supports].filter((p) => p[0] === 'A').map(no).sort((a, b) => a - b);
  if (hi - lo > MAX) return null;
  const first = abut.length ? [`A${abut[0]}`] : [], last = abut.length > 1 ? [`A${abut[abut.length - 1]}`] : [];
  const own = [...spans].filter((n) => n >= lo && n <= hi + 1).sort((a, b) => a - b);
  // 공정표에 교대가 없어도 끝 경간의 자리는 둔다(빈 지점).
  if (!first.length && own[0] === lo) first.push('');
  if (!last.length && own.at(-1) === hi + 1) last.push('');
  return { supports: [...first, ...Array.from({ length: hi - lo + 1 }, (_, i) => `P${lo + i}`), ...last], spans: own, cells };
}

/** 경간 S(n) 은 P(n-1)~P(n) 사이 — 그 왼쪽 지점의 자리(0부터, 첫 지점 앞이면 -1). */
export function spanSlot(strip: Strip, n: number): number {
  const first = strip.supports.findIndex((p) => p[0] === 'P'), lo = Number(strip.supports[first].slice(1));
  return first + (n - 1 - lo);
}
