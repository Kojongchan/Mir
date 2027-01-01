import { useCallback, useEffect, useState } from 'react';
import { errMessage } from '../../lib/errors';
import { createObjectSet, deleteObjectSet, listObjectSets, updateObjectSet, type ObjectSet } from '../../lib/objectSets';

/** 현장의 저장 묶음 목록(통합모델 왼쪽 창·간섭검토가 같이 쓴다). `on` 이 거짓이면 읽지 않는다. */
export function useObjectSets(projectId: string, on: boolean) {
  const [sets, setSets] = useState<ObjectSet[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!on) return;
    let live = true;
    listObjectSets(projectId).then((s) => { if (live) { setSets(s); setError(''); } }, (e) => { if (live) setError(errMessage(e)); });
    return () => { live = false; };
  }, [projectId, on]);
  const put = (s: ObjectSet) => setSets((all) => [...(all ?? []).filter((x) => x.id !== s.id), s].sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true })));
  const create = useCallback(async (s: Parameters<typeof createObjectSet>[1]) => { const made = await createObjectSet(projectId, s); put(made); return made; }, [projectId]);
  const update = useCallback(async (id: string, patch: Parameters<typeof updateObjectSet>[1]) => { const next = await updateObjectSet(id, patch); put(next); return next; }, []);
  const remove = useCallback(async (id: string) => { await deleteObjectSet(id); setSets((all) => (all ?? []).filter((x) => x.id !== id)); }, []);
  return { sets, error, create, update, remove };
}
export type ObjectSetsApi = ReturnType<typeof useObjectSets>;
