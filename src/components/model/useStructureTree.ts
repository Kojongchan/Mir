import { useCallback, useEffect, useRef, useState } from 'react';
import type { QtyColumns } from '../../viewer/PropSearchIndex';
import type { ModelTree } from '../../viewer/ModelTree';
import { StructureTree } from '../../viewer/StructureTree';

interface State { structure: StructureTree | null; none: boolean; progress: number; error: string }
const EMPTY: State = { structure: null, none: false, progress: 0, error: '' };

/**
 * 구조물 순 트리: 모델의 속성 묶음을 작업자에서 한 번 읽어(이 브라우저에 보관된 것이면 받지 않는다) 만든다.
 * `start` 가 참이 되기 전에는 읽지 않는다 — 3D 첫 화면이 먼저. null = 아직, none = 이 모델에는 구조물 속성이 없음.
 * `ready` 는 지금 필요할 때(저장 묶음) — 아직이면 읽기를 시작해 기다린다.
 */
export function useStructureTree({ start, tree, load }: {
  start: boolean; tree: ModelTree | null;
  load: (onProgress: (done: number, total: number) => void) => Promise<QtyColumns | null>;
}): State & { ready: () => Promise<StructureTree | null> } {
  const [state, setState] = useState<(State & { of: ModelTree }) | null>(null);
  const job = useRef<{ of: ModelTree; done: Promise<StructureTree | null> } | null>(null);
  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; });
  const ready = useCallback((): Promise<StructureTree | null> => {
    if (!tree) return Promise.resolve(null);
    if (job.current?.of === tree) return job.current.done;
    const mine = () => job.current?.of === tree;
    const put = (p: Partial<State>) => { if (mine()) setState((s) => ({ ...EMPTY, ...(s?.of === tree ? s : {}), of: tree, ...p })); };
    const done = loadRef.current((n, total) => put({ progress: total ? n / total : 0 })).then((c) => {
      const structure = c && mine() ? new StructureTree(tree, c) : null;
      if (structure?.placed) { put({ structure }); return structure; }
      put({ none: true });
      return null;
    });
    job.current = { of: tree, done };
    put({ error: '' });
    done.catch((e) => { put({ error: e instanceof Error ? e.message : String(e) }); if (mine()) job.current = null; });
    return done;
  }, [tree]);
  useEffect(() => { if (start) ready().catch(() => { /* 화면에 까닭을 보인다 */ }); }, [start, ready]);
  return { ...(state && state.of === tree ? state : EMPTY), ready };
}
