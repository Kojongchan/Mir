import { useEffect, useMemo, useRef, useState } from 'react';
import { UiIcon } from '../icons/UiIcon';
import { QTY_TOLERANCE } from '../../lib/sim45d/types';
import { checkSummary } from '../../lib/sim45d/qtyCheck';
import { workRows, type WorkFilter } from '../../lib/sim45d/workStatus';
import { BoqTab, ChartTab, LinksTab, NoSchedule, QtyTab } from './Sim45dDock';
import { EXTRA_COLS, ScheduleGantt, ZOOM_LABEL, pickZoom, type Zoom } from './ScheduleGantt';
import type { ModelQtySource } from './ModelQty';
import { keep, stored } from './stored';
import type { Sim45d } from './useSim45d';

type Tab = 'schedule' | 'chart' | 'boq' | 'qty' | 'links';
const TABS: readonly (readonly [Tab, string])[] = [['schedule', '공정표'], ['chart', '차트'], ['boq', '내역'], ['qty', '물량'], ['links', '연결']];
const TAB_KEY = 'mir.sim45d.tab', FILTER_KEY = 'mir.sim45d.filter', COLS_KEY = 'mir.sim45d.cols';

/**
 * 공정표 창(D55): 처음에는 지금·늦은 작업만, 칸은 작업·실적·막대만 — 다른 칸은 「열」에서 더한다. 차트·내역·물량·연결은 같은 자리에서 바꿔 본다.
 * 자리와 크기는 바깥(useViewLayout)이 정한다: 3D 아래 또는 옆.
 */
export function SimWorkPanel({ sim, side, objectCount, onSelectActivity, onSelectCodes, qtySource, onBilling, billingRounds, onClose }: {
  sim: Sim45d;
  /** 3D 옆에 세운 칸(폭이 좁다). */
  side: boolean;
  objectCount: number;
  onSelectActivity: (code: string, additive: boolean) => void;
  onSelectCodes: (codes: string[]) => void;
  qtySource?: ModelQtySource;
  onBilling?: () => void;
  billingRounds?: boolean;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>(() => stored(TAB_KEY, 'schedule', (v) => TABS.some(([k]) => k === v), (v) => v as Tab));
  const [filter, setFilter] = useState<WorkFilter>(() => stored(FILTER_KEY, 'now', (v) => v === 'now' || v === 'soon' || v === 'all', (v) => v as WorkFilter));
  const [cols, setCols] = useState<ReadonlySet<string>>(() => stored(COLS_KEY, new Set<string>(), () => true, (v) => new Set(v.split(',').filter((k) => EXTRA_COLS.some((c) => c.key === k)))));
  const { schedule: s, range, book, time } = sim;
  const [zoom, setZoom] = useState<Zoom | null>(null);
  const [ask, setAsk] = useState(0);
  useEffect(() => { if (sim.checkAsk) { setTab('qty'); setAsk(sim.checkAsk); } }, [sim.checkAsk]);
  const pop = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: PointerEvent) => { if (pop.current?.open && !pop.current.contains(e.target as Node)) pop.current.open = false; };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, []);
  const linkCount = useMemo(() => new Map([...sim.links].map(([k, v]) => [k, v.length])), [sim.links]);
  const counts = useMemo(() => (book ? { now: workRows(book, time, 'now').length, soon: workRows(book, time, 'soon').length, all: book.acts.length } : null), [book, time]);
  const todo = useMemo(() => (sim.check ? checkSummary(sim.check.rows, sim.check.saved, QTY_TOLERANCE).todo : 0), [sim.check]);
  const pick = (t: Tab) => { setTab(t); keep(TAB_KEY, t); };
  const chip = (f: WorkFilter, label: string, title: string) => (
    <button key={f} type="button" className="sim-chip" aria-pressed={filter === f} title={title} onClick={() => { setFilter(f); keep(FILTER_KEY, f); }}>{label}{counts && <span className="tabular"> {counts[f]}</span>}</button>
  );
  return (
    <section className="sim-panel" aria-label="공정·공사비 패널">
      <header className="sim-panel__h">
        <div className="sim-panel__tabs" role="tablist" aria-label="공정·공사비 보기">
          {TABS.map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={`sim-dock__tab${tab === k ? ' is-active' : ''}`} onClick={() => pick(k)}>
              {label}{k === 'qty' && todo > 0 && <span className="sim-dock__count is-todo tabular" title="산출서와 모델 수량이 불일치하는 미확인 개소">{todo}</span>}
            </button>
          ))}
        </div>
        {tab === 'schedule' && s && (
          <>
            <span className="sim-panel__chips" role="group" aria-label="표시할 작업">
              {chip('now', side ? '진행·지연' : '진행·지연 작업', '기준일 현재 진행 중, 지연, 실적 미입력 작업')}
              {chip('soon', '다음 4주', '기준일부터 4주 이내 착수 예정 작업')}
              {chip('all', '전체', '공정표 전체(WBS 순)')}
            </span>
            <details className="threed-test2__settings" ref={pop}>
              <summary className="btn btn--sm" title="표시 열·시간 눈금">열</summary>
              <div className="threed-test2__settings-pop sim-panel__pop">
                {EXTRA_COLS.map((c) => (
                  <label key={c.key}><input type="checkbox" checked={cols.has(c.key)} onChange={(e) => { const next = new Set(cols); if (e.target.checked) next.add(c.key); else next.delete(c.key); setCols(next); keep(COLS_KEY, [...next].join(',')); }} /> {c.label}</label>
                ))}
                <span className="mir-seg" role="group" aria-label="간트 눈금">
                  {(Object.keys(ZOOM_LABEL) as Zoom[]).map((z) => { const on = (zoom ?? (range ? pickZoom(range) : 'month')) === z; return <button key={z} type="button" className={`btn btn--sm${on ? ' btn--primary' : ''}`} aria-pressed={on} onClick={() => setZoom(z)}>{ZOOM_LABEL[z]}</button>; })}
                </span>
              </div>
            </details>
          </>
        )}
        <button type="button" className="ic-only sim-panel__x" onClick={onClose} aria-label="공정표 닫기" title="닫고 3D 확대"><UiIcon name="x" size={16} /></button>
      </header>
      <div className="sim-dock__body" role="tabpanel">
        {tab === 'qty' ? <QtyTab rows={sim.qty} source={qtySource} check={sim.check} ask={ask} onShow={onSelectCodes} />
          : !s || !range || !book ? <NoSchedule error={sim.error} waiting={sim.opening} />
            : tab === 'schedule' ? (
              <ScheduleGantt schedule={s} acts={sim.actsByCode} range={range} time={time} onTime={sim.setTime} selected={sim.selected} onSelect={onSelectActivity} linkCount={linkCount} cost={sim.cost}
                view={{ filter, cols, zoom: zoom ?? pickZoom(range), nameWidth: side ? 230 : 300, book, onSelectMany: onSelectCodes }} />
            ) : tab === 'chart' ? <ChartTab sim={sim} onBilling={onBilling} billingRounds={billingRounds} />
              : tab === 'boq' ? <BoqTab sim={sim} />
                : <LinksTab sim={sim} objectCount={objectCount} />}
      </div>
    </section>
  );
}
