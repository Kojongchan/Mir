import { useEffect, useMemo, useRef, useState } from 'react';
import type { Issue } from '../../lib/issues';
import { actKey, memberActs, memberEvents, nodesToActs, type MemberAct, type MemberEvent } from '../../lib/memberCard';
import { loadMemberBase, type MemberBase } from '../../lib/memberData';
import { linkEntries, resolveLinks } from '../../lib/sim45d/viewerLinks';
import type { ModelTree } from '../../viewer/ModelTree';

export interface MemberInfo {
  loading: boolean;
  error: string;
  acts: MemberAct[];
  events: MemberEvent[];
  /** 이 모델에서 공정과 이어진 부재가 하나라도 있는가(없으면 카드가 까닭을 알린다). */
  linked: boolean;
  setups: MemberBase['setups'];
}

const issueObjects = (i: Issue): string[] => {
  const bim = (i.meta as { bim?: { objects?: unknown } } | null)?.bim?.objects;
  return [i.global_id, i.global_id_b, ...(Array.isArray(bim) ? bim.filter((x): x is string => typeof x === 'string') : [])].filter((x): x is string => !!x);
};

/**
 * 부재 카드: 처음 부재를 고를 때 한 번 읽고(공정 설정·일보·TBM), 이 모델의 객체와 이어 둔다. 그다음 선택은 바로.
 * `on` 이 꺼져 있으면(시험 메뉴가 없는 현장) 아무것도 읽지 않는다.
 */
export function useMemberCard({ on, projectId, tree, selection, issues, today, lookupValues, findExternal }: {
  on: boolean; projectId: string; tree: ModelTree | null; selection: readonly number[]; issues: readonly Issue[]; today: string;
  lookupValues: (entries: string[]) => Promise<Record<string, number[]>>;
  findExternal: (ids: string[]) => Promise<Map<string, number>>;
}): MemberInfo {
  const [base, setBase] = useState<MemberBase | null>(null);
  const [byAct, setByAct] = useState<ReadonlyMap<string, number[]> | null>(null);
  const [anchors, setAnchors] = useState<ReadonlyMap<string, number>>(new Map());
  const [error, setError] = useState('');
  const wanted = on && !!tree && selection.length > 0;
  const started = useRef<ModelTree | null>(null);
  const fns = useRef({ lookupValues, findExternal });
  useEffect(() => { fns.current = { lookupValues, findExternal }; });

  useEffect(() => {
    if (!wanted || !tree || started.current === tree) return;
    started.current = tree;
    setByAct(null); setAnchors(new Map()); setError('');
    void (async () => {
      const b = await loadMemberBase(projectId);
      if (started.current !== tree) return;
      setBase(b);
      const out = new Map<string, number[]>();
      const codesOf = b.setups.map((s) => s.schedule.activities.map((a) => a.code));
      const found = b.setups.length ? await fns.current.lookupValues([...new Set(b.setups.flatMap((s, i) => linkEntries(s.links, codesOf[i])))]) : {};
      if (started.current !== tree) return;
      const kept = Object.fromEntries(Object.entries(found).map(([k, ids]) => [k, ids.filter((id) => !tree.isExcluded(id))]));
      b.setups.forEach((s, i) => { for (const [code, ids] of resolveLinks(s.links, codesOf[i], kept).byCode) out.set(actKey(s.id, code), ids); });
      setByAct(out);
    })().catch((e) => { if (started.current === tree) { started.current = null; setError(e instanceof Error ? e.message : String(e)); } });
  }, [wanted, tree, projectId]);

  // TBM 작업 위치·이슈가 가리키는 부재 → 이 모델의 객체.
  const externals = useMemo(() => [...new Set([...(base?.tbms ?? []).flatMap((t) => t.objects), ...issues.flatMap(issueObjects)])], [base, issues]);
  useEffect(() => {
    if (!wanted || !base || !externals.length) return;
    let alive = true;
    fns.current.findExternal(externals).then((m) => { if (alive) setAnchors(m); }).catch(() => { /* 이력에서 부재로 맞추는 것만 빠진다 */ });
    return () => { alive = false; };
  }, [wanted, base, externals]);

  const nodeActs = useMemo(() => (byAct && tree ? nodesToActs(byAct, (id) => tree.subtree(id)) : null), [byAct, tree]);
  const acts = useMemo(() => (nodeActs && byAct && tree && base ? memberActs(selection, byAct, nodeActs, (id) => tree.subtree(id), base.setups, today) : []),
    [nodeActs, byAct, tree, base, selection, today]);
  const events = useMemo(() => {
    if (!tree || !base || !selection.length) return [];
    // 고른 것 자신·아래·위(부재의 형상을 골랐을 때 그 부재) 중 하나를 가리키면 이 부재의 이력.
    const near = new Set<number>();
    for (const id of selection) { for (const n of tree.subtree(id)) near.add(n); for (const n of tree.path(id).slice(-3)) near.add(n); }
    return memberEvents({
      acts, touches: (ids) => ids.some((x) => { const n = anchors.get(x); return n !== undefined && near.has(n); }),
      logs: base.logs, tbms: base.tbms, issues: issues.map((i) => ({ id: i.id, title: i.title, created_at: i.created_at, status: i.status, objects: issueObjects(i) })),
    });
  }, [tree, base, selection, acts, anchors, issues]);

  return { loading: wanted && !byAct && !error, error, acts, events, linked: !!byAct?.size, setups: base?.setups ?? [] };
}
