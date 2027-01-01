import { useEffect, useState } from 'react';
import type { BimPaint } from '../../lib/bimView';
import type { ModelTree } from '../../viewer/ModelTree';

export interface GroupPaint { of: readonly BimPaint[]; tree: ModelTree; paint: Uint8Array; legend: { name: string; count: number; rgb: [number, number, number] }[]; /** focus 묶음의 부재 · 모든 묶음의 부재. */ focus: number[]; all: number[] }

/** 다른 메뉴가 넘긴 부재 묶음(기성 현황도 등)을 속성 색인에서 찾아 색으로 칠한다. 묶음이 없으면 아무것도 하지 않는다. */
export function useGroupPaint({ groups, tree, ready, lookup, onError }: {
  groups: readonly BimPaint[] | null; tree: ModelTree | null; ready: boolean; lookup: (entries: string[]) => Promise<Record<string, number[]>>; onError: (msg: string) => void;
}): GroupPaint | null {
  const [state, setState] = useState<GroupPaint | null>(null);
  useEffect(() => {
    if (!groups?.length || !tree || !ready) return;
    let live = true;
    lookup([...new Set(groups.flatMap((g) => g.entries))]).then((found) => {
      if (!live) return;
      const paint = new Uint8Array(tree.n * 4), focus: number[] = [], all: number[] = [], legend: GroupPaint['legend'] = [];
      for (const g of groups) {
        const ids = [...new Set(g.entries.flatMap((e) => found[e] ?? []))].filter((id) => !tree.isExcluded(id));
        let count = 0;
        for (const id of ids) {
          let used = false;
          for (const n of tree.subtree(id)) { if (paint[n * 4 + 3]) continue; paint.set([...g.rgb, 255], n * 4); used = true; }
          if (used) { count++; all.push(id); if (g.focus) focus.push(id); }
        }
        legend.push({ name: g.label, count, rgb: g.rgb });
      }
      setState({ of: groups, tree, paint, legend, focus, all });
    }).catch((e) => { if (live) onError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 묶음·모델이 바뀔 때만 다시 찾는다
  }, [groups, tree, ready]);
  return state && state.of === groups && state.tree === tree ? state : null;
}
