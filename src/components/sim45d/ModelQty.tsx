import { useEffect, useMemo, useState } from 'react';
import { EmptyState } from '../EmptyState';
import { UiIcon } from '../icons/UiIcon';
import { DataGrid, exportGridXlsx, type GridColumn } from './DataGrid';
import type { QtyColumns } from '../../viewer/PropSearchIndex';
import { QTY_GROUP_LABEL, aggregateQty, hasRailAttrs, sumQty, type QtyGroupBy, type QtyPhase, type QtyRow } from '../../lib/sim45d/modelQty';

/** 페이지(3D)가 물량 탭에 넘기는 것: 모델 속성의 물량 칸, 3D 선택, 객체 → 4D 상태. */
export interface ModelQtySource {
  /** 열린 모델이 바뀌면 달라지는 키(다시 읽기). */
  modelKey: string | null;
  load: (onProgress: (done: number, total: number) => void) => Promise<QtyColumns | null>;
  /** 3D 선택(잎 객체로 펼친 것). */
  selection: readonly number[];
  onSelect: (ids: number[]) => void;
  /** 4D 연결 객체의 기준일 상태(연결 없으면 null). 없으면 4D 열을 숨긴다. */
  phaseOf?: (id: number) => QtyPhase | null;
  inMonth?: (id: number) => boolean;
  /** 기준일(표시용). */
  dayLabel?: string;
  monthLabel?: string;
}

type Scope = 'all' | 'linked' | 'selection';
const SCOPE_LABEL: Record<Scope, string> = { all: '모델 전체', linked: '4D 연결 객체', selection: '3D 선택' };
const m3 = (v: number) => v.toLocaleString('ko-KR', { maximumFractionDigits: 2 });

/**
 * 모델 물량 — 열린 3D 모델의 속성(체적·면적·길이)을 구조물·공종·부재 등으로 묶어 본다. 행을 누르면 3D 에서 그 객체를 고르고,
 * 4D 기준일이 있으면 완료·진행·미착수 체적과 이번 달 시공량(기준일 달에 끝나는 작업)을 함께 보여 준다. 엑셀로 내려받기.
 */
export function ModelQty({ src }: { src: ModelQtySource }) {
  const [q, setQ] = useState<QtyColumns | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [progress, setProgress] = useState('');
  const [by, setBy] = useState<QtyGroupBy>('rail');
  const [scope, setScope] = useState<Scope>('all');
  const [picked, setPicked] = useState<string | null>(null);

  useEffect(() => {
    setQ(null); setPicked(null);
    if (!src.modelKey) { setState('idle'); return; }
    let alive = true;
    setState('loading'); setProgress('');
    void src.load((d, t) => { if (alive) setProgress(t ? `${Math.round((d / t) * 100)}%` : ''); })
      .then(r => {
        if (!alive) return;
        setQ(r); setState(r ? 'ready' : 'error');
        if (r && !hasRailAttrs(r)) setBy('category');
      })
      .catch(() => { if (alive) setState('error'); });
    return () => { alive = false; };
    // 모델이 바뀔 때만 다시 읽는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src.modelKey]);

  const fourD = !!src.phaseOf;
  const scopeSet = useMemo(() => {
    if (!q || scope === 'all') return null;
    if (scope === 'selection') return new Set(src.selection);
    const s = new Set<number>();
    for (const id of q.ids) if (src.phaseOf?.(id)) s.add(id);
    return s;
  }, [q, scope, src.selection, src.phaseOf]);
  const rows = useMemo(() => (q ? aggregateQty(q, { by, scope: scopeSet, phaseOf: src.phaseOf, inMonth: src.inMonth }) : []), [q, by, scopeSet, src.phaseOf, src.inMonth]);
  const selSum = useMemo(() => (q && src.selection.length ? sumQty(q, new Set(src.selection)) : null), [q, src.selection]);
  const totals = useMemo(() => rows.reduce((t, r) => ({ count: t.count + r.count, vol: t.vol + r.vol, noVol: t.noVol + r.noVol }), { count: 0, vol: 0, noVol: 0 }), [rows]);

  const columns = useMemo<GridColumn<QtyRow>[]>(() => {
    const cols: GridColumn<QtyRow>[] = [
      { key: 'item', label: by === 'site' ? '개소' : by === 'material' || by === 'level' ? '범주' : by === 'category' ? '패밀리' : '부재', width: 200, value: r => r.item },
      { key: 'count', label: '개수', width: 70, kind: 'int', sum: true, value: r => r.count },
      { key: 'vol', label: '체적(m³)', width: 104, kind: 'num', sum: true, value: r => r.vol, title: '모델 속성 「체적」의 합(체적 없는 객체는 빠짐)' },
      { key: 'noVol', label: '체적 없음', width: 78, kind: 'int', sum: true, value: r => r.noVol || null,
        render: r => (r.noVol ? <span className="sim-bad" title="모델에 체적 속성이 없는 객체(예: 기초·교각·코핑) — 합계에 빠짐">{r.noVol}</span> : ''), title: '체적 속성이 없는 객체 수' },
      { key: 'area', label: '면적(m²)', width: 96, kind: 'num', sum: true, value: r => r.area || null },
      { key: 'len', label: '길이(m)', width: 90, kind: 'num', sum: true, value: r => r.len || null },
    ];
    if (fourD) cols.push(
      { key: 'done', label: '완료(m³)', width: 96, kind: 'num', sum: true, value: r => (r.linked ? r.done : null), title: `기준일(${src.dayLabel ?? ''})까지 끝난 작업의 체적` },
      { key: 'active', label: '진행(m³)', width: 96, kind: 'num', sum: true, value: r => (r.linked ? r.active : null), title: '기준일에 진행 중인 작업의 체적' },
      { key: 'future', label: '남음(m³)', width: 96, kind: 'num', sum: true, value: r => (r.linked ? r.future : null), title: '기준일에 아직 시작 전인 작업의 체적' },
      { key: 'month', label: `${src.monthLabel ?? '이번 달'} 시공(m³)`, width: 116, kind: 'num', sum: true, value: r => (r.linked ? r.month : null), title: '기준일이 속한 달에 끝나는 작업의 체적(그 달 시공량)' },
      { key: 'linked', label: '4D 연결', width: 74, kind: 'int', sum: true, value: r => r.linked || null, title: '공정표 작업에 연결된 객체 수' },
    );
    return cols;
  }, [by, fourD, src.dayLabel, src.monthLabel]);

  if (!src.modelKey) return <EmptyState compact icon={<UiIcon name="ruler" size={28} />} title="모델이 열려 있지 않습니다" desc="3D 모델이 열리면 그 모델 속성의 체적·면적·길이를 구조물·공종별로 묶어 보여 줍니다." />;
  if (state === 'loading') return <p className="muted sim-qty__wait">모델 속성에서 물량을 모으는 중… {progress}</p>;
  if (state === 'error' || !q) return <p className="muted sim-qty__wait">모델 속성을 읽지 못했습니다(속성 색인이 없는 모델일 수 있습니다).</p>;

  return (
    <div className="sim-qty">
      <div className="sim-qty__bar">
        <label>묶음
          <select value={by} onChange={e => setBy(e.target.value as QtyGroupBy)}>
            {(Object.keys(QTY_GROUP_LABEL) as QtyGroupBy[]).map(k => <option key={k} value={k}>{QTY_GROUP_LABEL[k]}</option>)}
          </select>
        </label>
        <span className="mir-seg" role="group" aria-label="범위">
          {(['all', 'linked', 'selection'] as Scope[]).filter(s => s !== 'linked' || fourD).map(s => (
            <button key={s} type="button" className={`btn btn--sm${scope === s ? ' btn--primary' : ''}`} aria-pressed={scope === s} onClick={() => setScope(s)}
              disabled={s === 'selection' && !src.selection.length}>{SCOPE_LABEL[s]}</button>
          ))}
        </span>
        <span className="muted sim-qty__total">
          객체 {totals.count.toLocaleString()} · 체적 {m3(totals.vol)} m³{totals.noVol ? ` · 체적 없음 ${totals.noVol.toLocaleString()}` : ''}
        </span>
        <div className="spacer" />
        <button type="button" className="btn btn--sm" disabled={!rows.length}
          onClick={() => void exportGridXlsx('모델_물량.xlsx', '모델 물량', [{ key: 'group', label: '묶음', width: 0, value: (r: QtyRow) => r.group }, ...columns], rows)}>
          <UiIcon name="download" size={14} /> 엑셀
        </button>
      </div>
      {selSum && (
        <div className="sim-qty__sel" role="status">
          3D 선택 {selSum.count.toLocaleString()}개 — 체적 <b>{m3(selSum.vol)} m³</b>{selSum.noVol ? ` (체적 없는 객체 ${selSum.noVol}개 빠짐)` : ''}
          {selSum.area ? ` · 면적 ${m3(selSum.area)} m²` : ''}{selSum.len ? ` · 길이 ${m3(selSum.len)} m` : ''}
        </div>
      )}
      <DataGrid columns={columns} rows={rows} rowKey={r => r.key} groupBy={r => r.group} frozen={1}
        selected={picked ? new Set([picked]) : undefined}
        onRowClick={r => { setPicked(r.key); src.onSelect(r.ids); }}
        empty={<EmptyState compact icon={<UiIcon name="ruler" size={28} />} title="물량이 없습니다"
          desc={scope === 'selection' ? '3D 에서 고른 객체에 요소 속성(체적 등)이 없습니다.' : '이 모델 속성에서 요소 객체를 찾지 못했습니다.'} />} />
      <p className="muted sim-qty__note">
        행을 누르면 그 객체들을 3D 에서 고릅니다. 체적은 모델 속성 「체적」 기준 — 체적 속성이 없는 객체(빨간 숫자)는 합계에서 빠지니, 형상 체적은 「산출서 대사」의 BIM 체적을 참고하세요.
      </p>
    </div>
  );
}
