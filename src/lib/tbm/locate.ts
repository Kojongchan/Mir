/**
 * TBM → 통합모델 작업 위치 찾기(D44): 위치를 찾을 글(제목·작업 구역·직접 적은 작업·전달 사항 — 표준 문장은 빼서
 * 「거더 위에서는…」 같은 일반 문장이 위치로 잡히지 않게), 직접 적은 위험·수칙(번호·측점만 — 「안전난간」이 부재로 잡히지
 * 않게), 위험·수칙 줄을 위험 종류별로 묶은 것.
 */
import { CATS } from './phrases';
import type { TbmLine } from './core';

/** 직접 적은 줄의 위험 종류 — 공종 힌트 낱말로(없으면 null). */
export function inferCat(text: string): string | null {
  for (const c of CATS) if (c.hints.some((h) => text.includes(h))) return c.key;
  return null;
}

export function tbmLocate(s: { title: string; area: string | null; lines: readonly TbmLine[] }): { text: string; extra: string; hazards: { cat: string; refs: string[] }[] } {
  const own = s.lines.filter((l) => !l.phraseKey);
  const text = [s.title, s.area ?? '', ...own.filter((l) => l.kind !== 'rule').map((l) => l.ko)].filter(Boolean).join('\n');
  const extra = own.filter((l) => l.kind === 'rule').map((l) => l.ko).join('\n');
  const order: string[] = [];
  const refs = new Map<string, string[]>();
  for (const l of s.lines) {
    if (l.kind !== 'rule') continue;
    const cat = l.cat && l.cat !== 'common' ? l.cat : inferCat(l.ko) ?? 'common';
    if (!refs.has(cat)) { order.push(cat); refs.set(cat, []); }
    refs.get(cat)!.push(l.id);
  }
  return { text, extra, hazards: order.map((cat) => ({ cat, refs: refs.get(cat)! })) };
}
