import { useEffect, useMemo, useRef, useState } from 'react';

/** 트리에 필요한 것 — 파일 순(ModelTree)과 구조물 순(StructureTree)이 같은 모양이다. */
export interface TreeSource {
  readonly roots: readonly number[];
  children(id: number): ArrayLike<number>;
  childCount(id: number): number;
  name(id: number): string;
  type(id: number): string;
  path(id: number): number[];
  /** 줄 오른쪽의 수(없으면 자식 수). */
  count?(id: number): number;
}
export type RowState = 'shown' | 'part' | 'hidden';

const ROW = 24;

/**
 * Left panel: the loaded model's object tree (files → layers → objects), like Navisworks' selection
 * tree. Rows are virtualized (a file can hold tens of thousands of objects). The checkbox hides or shows
 * a whole branch; clicking a name selects it (Ctrl/Shift/⌘-click adds or removes it when the page keeps a
 * multiple `selection`). `reveal` expands and scrolls to an object picked in 3D. `stateOf` (구조물 순) says whether a row is
 * hidden when the rows are not the model tree's own branches; every row can then be switched back on by itself.
 */
export function ModelTreePanel({ tree, hiddenNodes, stateOf, selected, selection, reveal, onToggle, onSelect }: {
  tree: TreeSource;
  hiddenNodes: ReadonlySet<number>;
  stateOf?: (id: number) => RowState;
  selected: number | null;
  /** Every selected object (rows marked), when the page selects several. */
  selection?: ReadonlySet<number>;
  reveal: number | null;
  onToggle: (id: number, visible: boolean) => void;
  onSelect: (id: number, additive: boolean) => void;
}) {
  // Open the roots, and a single root's children (the appended files of an integrated model).
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set(tree.roots.length === 1 ? tree.roots : []));
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(400);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const rows = useMemo(() => {
    const out: { id: number; depth: number }[] = [];
    const walk = (ids: ArrayLike<number>, depth: number) => {
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        out.push({ id, depth });
        if (expanded.has(id)) walk(tree.children(id), depth + 1);
      }
    };
    walk(tree.roots, 0);
    return out;
  }, [tree, expanded]);

  // An object picked in 3D: open its ancestors and bring its row into view.
  useEffect(() => {
    if (reveal === null) return;
    const path = tree.path(reveal);
    setExpanded(prev => {
      const next = new Set(prev);
      for (const id of path.slice(0, -1)) next.add(id);
      return next;
    });
  }, [reveal, tree]);
  useEffect(() => {
    if (reveal === null || !box.current) return;
    const index = rows.findIndex(r => r.id === reveal);
    if (index < 0) return;
    const top = index * ROW, el = box.current;
    if (top < el.scrollTop || top > el.scrollTop + el.clientHeight - ROW) el.scrollTop = Math.max(0, top - el.clientHeight / 3);
  }, [reveal, rows]);

  const rowState = stateOf ?? ((id: number): RowState => (hiddenNodes.size && tree.path(id).some(x => hiddenNodes.has(x)) ? 'hidden' : 'shown'));
  const toggleOpen = (id: number) => setExpanded(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const first = Math.max(0, Math.floor(scrollTop / ROW) - 10);
  const last = Math.min(rows.length, Math.ceil((scrollTop + height) / ROW) + 10);
  return (
    <div className="model-tree" ref={box} onScroll={e => setScrollTop(e.currentTarget.scrollTop)} role="tree" aria-label="모델 트리">
      <div style={{ height: rows.length * ROW, position: 'relative' }}>
        {rows.slice(first, last).map(({ id, depth }, i) => {
          const count = tree.childCount(id), shownCount = tree.count?.(id) ?? count;
          const state = rowState(id), hidden = state === 'hidden', isSelected = selected === id || !!selection?.has(id);
          return (
            <div key={id} role="treeitem" aria-expanded={count ? expanded.has(id) : undefined} aria-selected={isSelected}
              className={`model-tree__row${isSelected ? ' is-selected' : ''}${hidden ? ' is-hidden' : ''}`}
              style={{ top: (first + i) * ROW, paddingLeft: 4 + depth * 14 }}>
              <button type="button" className="model-tree__caret" tabIndex={-1} disabled={!count} onClick={() => toggleOpen(id)}
                aria-label={expanded.has(id) ? '접기' : '펼치기'}>{count ? (expanded.has(id) ? '▾' : '▸') : ''}</button>
              <input type="checkbox" checked={!hidden} disabled={!stateOf && hidden && !hiddenNodes.has(id)} title={hidden ? '보이기' : state === 'part' ? '일부 숨김 — 눌러서 모두 숨기기' : '숨기기'}
                ref={el => { if (el) el.indeterminate = state === 'part'; }}
                onChange={e => onToggle(id, e.target.checked)} />
              <button type="button" className="model-tree__name" onClick={e => onSelect(id, e.ctrlKey || e.metaKey || e.shiftKey)} onDoubleClick={() => count && toggleOpen(id)}
                title={tree.type(id) ? `${tree.name(id)} · ${tree.type(id)}` : tree.name(id)}>
                {tree.name(id)}
                {count > 0 && <span className="model-tree__count">{shownCount.toLocaleString()}</span>}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
