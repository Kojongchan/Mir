import { useEffect, useMemo, useRef, useState } from 'react';
import type { Issue } from '../../lib/issues';
import { actKey, memberActs, memberEvents, nodesToActs, type Actual, type MemberAct, type MemberEvent } from '../../lib/memberCard';
import { loadMemberBase, type MemberBase } from '../../lib/memberData';
import { actualsFromModel } from '../../lib/sim45d/modelActuals';
import { linkEntries, resolveLinks } from '../../lib/sim45d/viewerLinks';
import type { ModelTree } from '../../viewer/ModelTree';
import type { ObjectProps } from './PropertyPanel';

export interface MemberInfo {
  loading: boolean;
  error: string;
  acts: MemberAct[];
  events: MemberEvent[];
  /** 이 모델에서 공정과 이어진 부재가 하나라도 있는가(없으면 카드가 까닭을 알린다). */
  linked: boolean;
  setups: MemberBase['setups'];
  /** 고른 부재가 많아 모델 속성의 실적은 읽지 않았다. */
  modelSkipped: boolean;
}

/** 모델 속성의 실적(A5 실시공정)을 읽는 부재 수 한도 — 넘으면 속성 묶음을 거의 다 받아야 한다. */
const MODEL_DATES_MAX = 300;
const A5_START = 'A5_실시공정시작일', A5_FINISH = 'A5_실시공정종료일';
const propOf = (p: ObjectProps | null, label: string) => { const v = p?.p.find((x) => x[1] === label)?.[2]; return v === undefined || v === null || v === '' ? undefined : String(v); };

const issueObjects = (i: Issue): string[] => {
  const bim = (i.meta as { bim?: { objects?: unknown } } | null)?.bim?.objects;
  return [i.global_id, i.global_id_b, ...(Array.isArray(bim) ? bim.filter((x): x is string => typeof x === 'string') : [])].filter((x): x is string => !!x);
};

/**
 * 부재 카드: 처음 부재를 고를 때 한 번 읽고(공정 설정·일보·TBM), 이 모델의 객체와 이어 둔다. 그다음 선택은 바로.
 * `on` 이 꺼져 있으면(시험 메뉴가 없는 현장) 아무것도 읽지 않는다.
 */
export function useMemberCard({ on, projectId, tree, selection, issues, today, lookupValues, findExternal, loadProps }: {
  on: boolean; projectId: string; tree: ModelTree | null; selection: readonly number[]; issues: readonly Issue[]; today: string;
  lookupValues: (entries: string[]) => Promise<Record<string, number[]>>;
  findExternal: (ids: string[]) => Promise<Map<string, number>>;
  loadProps: (dbId: number) => Promise<ObjectProps | null>;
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
  // 모델 속성의 실적: 4D 처럼 작업에 걸린 부재 전부에서(고른 것만 보면 다른 부재가 덜 끝난 작업을 끝났다고 하게 된다).
  const [modelDates, setModelDates] = useState<{ of: readonly number[]; map: ReadonlyMap<string, Actual>; skipped: boolean } | null>(null);
  useEffect(() => {
    if (!wanted || !nodeActs || !byAct || !tree || !base) return;
    const uses = new Set(base.setups.filter((s) => s.modelDates).map((s) => s.id));
    const keys = [...new Set(selection.flatMap((id) => tree.subtree(id).flatMap((n) => nodeActs.get(n) ?? [])))].filter((k) => uses.has(k.slice(0, k.indexOf('|'))));
    const total = keys.reduce((n, k) => n + (byAct.get(k)?.length ?? 0), 0);
    if (!total || total > MODEL_DATES_MAX) { setModelDates({ of: selection, map: new Map(), skipped: total > 0 }); return; }
    let alive = true;
    void (async () => {
      const map = new Map<string, Actual>();
      for (const key of keys) {
        const code = key.slice(key.indexOf('|') + 1);
        const objects = await Promise.all(byAct.get(key)!.map(async (id) => {
          const p = await loadProps(id);
          return { id, code, actualStart: propOf(p, A5_START), actualFinish: propOf(p, A5_FINISH) };
        }));
        const hit = actualsFromModel(objects, new Set([code])).byCode.get(code);
        if (hit) map.set(key, { start: hit.start, finish: hit.finish });
      }
      if (alive) setModelDates({ of: selection, map, skipped: false });
    })().catch(() => { if (alive) setModelDates({ of: selection, map: new Map(), skipped: false }); });
    return () => { alive = false; };
  }, [wanted, nodeActs, byAct, tree, base, selection, loadProps]);
  const dates = modelDates?.of === selection ? modelDates : null;
  const acts = useMemo(() => (nodeActs && byAct && tree && base ? memberActs(selection, byAct, nodeActs, (id) => tree.subtree(id), base.setups, today, dates?.map) : []),
    [nodeActs, byAct, tree, base, selection, today, dates]);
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

  return { loading: wanted && (!byAct || !dates) && !error, error, acts, events, linked: !!byAct?.size, setups: base?.setups ?? [], modelSkipped: !!dates?.skipped };
}
