import { useEffect, useMemo, useState } from 'react';
import { errMessage } from '../../../lib/errors';
import type { P6Schedule } from '../../../lib/p6/schedule';
import { uploadedWhole } from '../../../lib/sim45d/confirmedLoad';
import { scopeNodes, searchScope, suggestScope, type ScopeNode } from '../../../lib/sim45d/wbsScope';
import type { SetupData } from '../../../lib/sim45d/setup';

/** 이보다 작은 공정표는 한 구조물 것으로 보고 묻지 않는다. */
const ASK_FROM = 200;

/**
 * 이 대상의 범위 — 노선 전체 공정표(설계·용지·노반·궤도…)를 올렸을 때 이 구조물·공구의 WBS 만 쓴다.
 * 고르지 않으면 공정표 전체로 계산한다(오늘 공정·공정률·기성이 노선 전체 숫자가 된다).
 */
export function ScopePanel({ data, name, canEdit, onSave }: { data: SetupData; name: string; canEdit: boolean; onSave: (scope: string[]) => void }) {
  const [whole, setWhole] = useState<P6Schedule | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    let live = true;
    uploadedWhole(data)?.then(r => { if (live) { setWhole(r.schedule); setError(''); } }, e => { if (live) setError(errMessage(e)); });
    return () => { live = false; };
  }, [data]);

  const nodes = useMemo(() => (whole ? scopeNodes(whole) : []), [whole]);
  const scope = data.p6Scope ?? [];
  if (error || !whole || (!scope.length && whole.activities.length < ASK_FROM)) return null;

  const byPath = new Map(nodes.map(n => [n.path, n]));
  const lost = scope.filter(p => !byPath.has(p));
  const picked = scope.flatMap(p => byPath.get(p) ?? []);
  const covered = (n: ScopeNode) => scope.some(p => n.path === p || n.path.startsWith(`${p}.`));
  const typed = query.trim();
  const list = (typed ? searchScope(nodes, typed) : suggestScope(nodes, name)).filter(n => !covered(n)).slice(0, 8);
  const add = (n: ScopeNode) => { setQuery(''); onSave([...scope.filter(p => byPath.has(p) && !p.startsWith(`${n.path}.`)), n.path]); };
  const used = picked.reduce((m, n) => m + n.count, 0);

  return (
    <section className="sim-step__block">
      <h4>이 대상의 범위</h4>
      <p className="muted">
        등록한 공정표는 작업이 {whole.activities.length.toLocaleString()}개입니다. 「{name}」에 해당하는 부분만 선택하면 4D·금일 공정·공정률·기성이 그 범위로만 계산됩니다.
        {scope.length ? <> 현재 <strong>{used.toLocaleString()}개</strong>를 사용합니다.</> : <> 현재는 <strong>전체</strong>를 사용합니다.</>}
      </p>
      {lost.length > 0 && <p className="sim-warn">선택한 범위 {lost.length}개가 이 공정표에 없습니다({lost.slice(0, 3).join(', ')}) — 다시 선택하세요.</p>}
      {(picked.length > 0 || lost.length > 0) && (
        <div className="scope-picked">
          {picked.map(n => (
            <button key={n.path} type="button" className="chip" disabled={!canEdit} title="제외" onClick={() => onSave(scope.filter(p => p !== n.path))}>{n.names.join(' › ')} · {n.count.toLocaleString()}개 ×</button>
          ))}
          {canEdit && <button type="button" className="btn btn--sm btn--ghost" onClick={() => onSave([])}>전체로 복원</button>}
        </div>
      )}
      {canEdit && (
        <>
          <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="범위 검색 — 구조물명 또는 WBS 코드" aria-label="범위 검색" className="scope-search" />
          {!typed && list.length > 0 && <p className="muted scope-hint">동일 명칭 범위</p>}
          <ul className="scope-list">
            {list.map(n => (
              <li key={n.path}>
                <button type="button" onClick={() => add(n)}><span>{n.names.join(' › ')}</span><span className="muted">{n.count.toLocaleString()}개</span></button>
              </li>
            ))}
            {typed && !list.length && <li className="muted">해당 항목이 없습니다.</li>}
          </ul>
        </>
      )}
    </section>
  );
}
