import { useEffect, useRef, useState } from 'react';
import type { QtyColumns } from '../../viewer/PropSearchIndex';
import type { ModelTree } from '../../viewer/ModelTree';
import { StructureTree } from '../../viewer/StructureTree';

/**
 * 구조물 순 트리: 모델의 속성 묶음을 작업자에서 한 번 읽어(이 브라우저에 보관된 것이면 받지 않는다) 만든다.
 * `start` 가 참이 되기 전에는 읽지 않는다 — 3D 첫 화면이 먼저. null = 아직, none = 이 모델에는 구조물 속성이 없음.
 */
export function useStructureTree({ start, tree, load }: {
  start: boolean; tree: ModelTree | null;
  load: (onProgress: (done: number, total: number) => void) => Promise<QtyColumns | null>;
}): { structure: StructureTree | null; none: boolean; progress: number; error: string } {
  const [state, setState] = useState<{ of: ModelTree; structure: StructureTree | null; none: boolean; progress: number; error: string } | null>(null);
  const begun = useRef<ModelTree | null>(null);
  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; });
  useEffect(() => {
    if (!start || !tree || begun.current === tree) return;
    begun.current = tree;
    const put = (p: { structure?: StructureTree; none?: boolean; progress?: number; error?: string }) => {
      if (begun.current === tree) setState((s) => ({ structure: null, none: false, progress: 0, error: '', ...(s?.of === tree ? s : {}), of: tree, ...p }));
    };
    put({});
    loadRef.current((done, total) => put({ progress: total ? done / total : 0 }))
      .then((c) => {
        if (begun.current !== tree) return;
        const structure = c ? new StructureTree(tree, c) : null;
        if (structure?.placed) put({ structure }); else put({ none: true });
      })
      .catch((e) => { put({ error: e instanceof Error ? e.message : String(e) }); if (begun.current === tree) begun.current = null; });
  }, [start, tree]);
  return state && state.of === tree ? state : { structure: null, none: false, progress: 0, error: '' };
}
