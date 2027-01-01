import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { EmptyState } from '../EmptyState';
import { LoadingRows } from '../LoadingRows';
import { UiIcon } from '../icons/UiIcon';
import { DataGrid, exportGridXlsx, type GridColumn } from './DataGrid';
import { ScheduleGantt } from './ScheduleGantt';
import { ProgressChart, fmtDay, won } from './ProgressChart';
import { keep, stored } from './stored';
import { PLAY_SPEED_LABEL, type PlaySpeed, type Sim45d } from './useSim45d';
import { DAY, progressAt } from '../../lib/sim45d/timeline';
import { progressOf } from '../../lib/sim45d/earned';
import { QTY_CLASS_LABEL, QTY_TOLERANCE, qtyVariance, type BoqLine, type QtyRow } from '../../lib/sim45d/types';
import { ModelQty, type ModelQtySource } from './ModelQty';
import { QtyCheckPanel, type QtyCheckSource } from './QtyCheckPanel';
import { checkSummary } from '../../lib/sim45d/qtyCheck';

/**
 * 공정·공사비(4D/5D) 하단 도크 — 3D 아래에 붙는 탭 패널(Navisworks TimeLiner·SYNCHRO 의 하단 간트 배치).
 * 위: 재생 줄(기준일 슬라이더 — 3D·간트·차트가 같은 날을 봄). 아래: 탭(공정표·차트·5D 내역·물량·연결 현황).
 * 윗변을 끌어 높이를 바꾸고, 접으면 재생 줄만 남는다. 높이·탭은 이 브라우저에 기억.
 */
type Tab = 'schedule' | 'chart' | 'boq' | 'qty' | 'links';
const TABS: { key: Tab; label: string }[] = [
  { key: 'schedule', label: '공정표' },
  { key: 'chart', label: '차트' },
  { key: 'boq', label: '5D 내역' },
  { key: 'qty', label: '물량' },
  { key: 'links', label: '연결 현황' },
];
const TAB_KEY = 'mir.sim45d.tab', HEIGHT_KEY = 'mir.sim45d.height';
const MIN_H = 180;


export function Sim45dDock({ sim, onOpenXer, objectCount, onSelectActivity, qtySource, onBilling, billingRounds }: {
  sim: Sim45d;
  /** 물량 탭 「모델 물량」: 열린 3D 모델의 속성 물량(페이지가 넘김). */
  qtySource?: ModelQtySource;
  /** 차트 탭 「기성·공정현황으로 보내기」(공사비가 있을 때). */
  onBilling?: () => void;
  /** 기성 회차(시험)를 쓰는 현장 — 버튼이 기성내역으로 간다. */
  billingRounds?: boolean;
  /** 다른 XER 을 잠깐 여는 버튼(없으면 안 보임 — 공정·공사비 8단계는 확정 공정표만). */
  onOpenXer?: () => void;
  /** 3D 에서 선택한 객체 수(연결 현황 안내용). */
  objectCount: number;
  /** 작업 선택(페이지가 3D 선택까지 맞춤). 없으면 도크 안에서만 선택. */
  onSelectActivity?: (code: string, additive: boolean) => void;
}) {
  const [tab, setTab] = useState<Tab>(() => stored(TAB_KEY, 'schedule', v => TABS.some(t => t.key === v), v => v as Tab));
  const [height, setHeight] = useState(() => stored(HEIGHT_KEY, 340, v => Number(v) >= MIN_H, Number));
  const [collapsed, setCollapsed] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const drag = useRef<{ y: number; h: number } | null>(null);

  const s = sim.schedule;
  const range = sim.range;
  const progress = useMemo(() => (range ? progressAt(sim.acts, sim.time, sim.cost.size ? sim.cost : undefined) : null), [sim.acts, sim.time, sim.cost, range]);
  // 공정률은 공정현황과 같은 계산(기준일이 끝날 때까지): 계획은 계획 날짜, 실적은 기록된 만큼만.
  const rate = useMemo(() => (s ? progressOf(s, sim.cost, sim.time + DAY - 1) : null), [s, sim.cost, sim.time]);
  const linkCount = useMemo(() => new Map([...sim.links].map(([k, v]) => [k, v.length])), [sim.links]);

  const [ask, setAsk] = useState(0);
  useEffect(() => { if (!sim.checkAsk) return; setTab('qty'); setCollapsed(false); setHeight(h => Math.max(h, Math.min(460, window.innerHeight - 320))); setAsk(sim.checkAsk); }, [sim.checkAsk]);
  const showCodes = (codes: string[]) => { const ids = [...new Set(codes.flatMap(c => [...(sim.links.get(c) ?? [])]))]; if (ids.length) qtySource?.onSelect(ids); };
  const todo = useMemo(() => (sim.check ? checkSummary(sim.check.rows, sim.check.saved, QTY_TOLERANCE).todo : 0), [sim.check]);
  const pickTab = (t: Tab) => { setTab(t); keep(TAB_KEY, t); if (collapsed) setCollapsed(false); };
  const onResizeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    drag.current = { y: e.clientY, h: height };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const max = Math.max(MIN_H, window.innerHeight - 220);
    setHeight(Math.min(max, Math.max(MIN_H, drag.current.h + drag.current.y - e.clientY)));
    if (collapsed) setCollapsed(false);
  };
  const onResizeUp = () => { if (drag.current) keep(HEIGHT_KEY, String(height)); drag.current = null; };

  const style = maximized ? undefined : collapsed ? undefined : { height };
  const cls = `sim-dock${collapsed ? ' is-collapsed' : ''}${maximized ? ' is-maximized' : ''}`;

  return (
    <section className={cls} style={style} aria-label="공정·공사비 패널">
      {!maximized && <div className="sim-dock__resize" role="separator" aria-orientation="horizontal" aria-label="패널 높이 조절"
        onPointerDown={onResizeDown} onPointerMove={onResizeMove} onPointerUp={onResizeUp} onDoubleClick={() => setCollapsed(c => !c)} />}

      {/* 재생 줄 — 접어도 남는다 */}
      <div className="sim-play">
        <button type="button" className="btn btn--sm ic-only" disabled={!range} onClick={() => range && sim.setTime(range.start)} title="처음으로" aria-label="처음으로">⏮</button>
        <button type="button" className="btn btn--sm btn--primary sim-play__toggle" disabled={!range} onClick={() => {
          if (!range) return;
          if (!sim.playing && sim.time >= range.end) sim.setTime(range.start);
          sim.setPlaying(!sim.playing);
        }} aria-label={sim.playing ? '멈춤' : '재생'}>{sim.playing ? '❚❚' : '▶'}</button>
        <button type="button" className="btn btn--sm ic-only" disabled={!range} onClick={() => range && sim.setTime(range.end)} title="마지막으로" aria-label="마지막으로">⏭</button>
        <select className="sim-play__speed" value={sim.speed} disabled={!range} onChange={e => sim.setSpeed(Number(e.target.value) as PlaySpeed)} aria-label="재생 속도">
          {(Object.keys(PLAY_SPEED_LABEL) as unknown as PlaySpeed[]).map(v => <option key={v} value={v}>{PLAY_SPEED_LABEL[v]}</option>)}
        </select>
        <input className="sim-play__slider" type="range" disabled={!range} min={range?.start ?? 0} max={range?.end ?? 1} step={DAY}
          value={range ? Math.min(Math.max(sim.time, range.start), range.end) : 0} onChange={e => sim.setTime(Number(e.target.value))} aria-label="기준일" />
        <span className="sim-play__date tabular">{range ? fmtDay(sim.time) : '—'}</span>
        {range && <span className="muted tabular sim-play__dday">D+{Math.max(0, Math.floor((sim.time - range.start) / DAY))}</span>}
        <span className="sim-play__sep" />
        <label className="sim-play__check" title="3D 객체를 기준일 시공 상태별 색상으로 표시합니다(연결된 객체만)">
          <input type="checkbox" checked={sim.fourD} onChange={e => sim.setFourD(e.target.checked)} /> 4D 표시
        </label>
        <label className="sim-play__check" title="미착수 작업의 객체: 숨김 또는 회색">
          <input type="checkbox" checked={sim.hideFuture} disabled={!sim.fourD} onChange={e => sim.setHideFuture(e.target.checked)} /> 미시공 숨김
        </label>
      </div>

      {/* 탭 줄 */}
      <div className="sim-dock__tabs" role="tablist" aria-label="공정·공사비 보기">
        {TABS.map(t => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={`sim-dock__tab${tab === t.key ? ' is-active' : ''}`}
            onClick={() => pickTab(t.key)}>
            {t.label}
            {t.key === 'schedule' && s && <span className="sim-dock__count tabular">{s.activities.length}</span>}
            {t.key === 'boq' && sim.boq.length > 0 && <span className="sim-dock__count tabular">{sim.boq.length}</span>}
            {t.key === 'qty' && todo > 0 && <span className="sim-dock__count is-todo tabular" title="산출서와 모델 수량이 불일치하는 미확인 개소">{todo}</span>}
          </button>
        ))}
        <div className="spacer" />
        {progress && (
          <span className="sim-dock__kpi tabular" title="기준일까지의 계획·실적 공정률(공정현황과 같은 계산) · 진행 중 작업 · 완료 작업">
            {rate && <>계획 공정률 <strong>{(rate.planned * 100).toFixed(1)}%</strong>{rate.actual !== null && <> · 실적 <strong>{(rate.actual * 100).toFixed(1)}%</strong></>}</>}
            <span className="muted"> · 진행 {progress.activeCount} · 완료 {progress.doneCount}</span>
            {rate && sim.cost.size > 0 && <span className="muted" title={sim.costBasis === 'p6' ? '수량분개가 없어 공정표(P6)에 입력된 계약금액 기준으로 산정했습니다' : undefined}> · {rate.actual === null ? '계획' : '실적'} {sim.costBasis === 'p6' ? 'P6 계약금액' : '공사비'} {won((rate.actual ?? rate.planned) * rate.total)} / {won(rate.total)}</span>}
          </span>
        )}
        <button type="button" className="btn btn--sm btn--ghost ic-only" onClick={() => { setMaximized(m => !m); setCollapsed(false); }}
          title={maximized ? '기본 크기' : '확대 보기'} aria-label={maximized ? '기본 크기' : '확대 보기'}>{maximized ? '▾' : '▴'}</button>
        <button type="button" className="btn btn--sm btn--ghost ic-only" onClick={() => { setCollapsed(c => !c); setMaximized(false); }}
          title={collapsed ? '펼치기' : '접기'} aria-label={collapsed ? '펼치기' : '접기'}>{collapsed ? '⌃' : '⌄'}</button>
      </div>

      {!collapsed && (
        <div className="sim-dock__body" role="tabpanel">
          {tab === 'qty' ? (
            <QtyTab rows={sim.qty} source={qtySource} check={sim.check} ask={ask} onShow={showCodes} />
          ) : !s || !range ? (
            <NoSchedule error={sim.error} waiting={sim.opening} cta={onOpenXer && <button type="button" className="btn btn--sm" onClick={onOpenXer}>XER 파일 열기</button>} />
          ) : tab === 'schedule' ? (
            <ScheduleGantt schedule={s} acts={sim.actsByCode} range={range} time={sim.time} onTime={sim.setTime}
              selected={sim.selected} onSelect={onSelectActivity ?? sim.selectActivity} linkCount={linkCount} cost={sim.cost} />
          ) : tab === 'chart' ? (
            <ChartTab sim={sim} onBilling={onBilling} billingRounds={billingRounds} />
          ) : tab === 'boq' ? (
            <BoqTab sim={sim} />
          ) : (
            <LinksTab sim={sim} objectCount={objectCount} />
          )}
        </div>
      )}
    </section>
  );
}

export function NoSchedule({ error, waiting, cta }: { error: string; waiting?: boolean; cta?: ReactNode }) {
  if (waiting && !error) return <div className="sim-dock__wait"><LoadingRows rows={4} height={26} label="확정 공정표를 여는 중" /></div>;
  return (
    <EmptyState icon={<UiIcon name="file-text" size={32} />} title="공정표가 없습니다"
      desc={<>확정 공정표(4단계에서 채택한 개략 IPS 또는 5단계에 등록한 P6 · 엑셀 공정표)를 자동으로 엽니다 — 공정표·간트·S-curve 가 표시되고
        연결된 객체는 기준일의 시공 상태에 따라 3D 모델에 색상으로 표시됩니다. 확정 공정표가 없으면 4단계에서 안을 채택하거나 5단계에 P6 공정표를 등록하세요.
        {error && <><br /><span className="sim-error">{error}</span></>}</>}
      cta={cta} />
  );
}

// --- 차트 ------------------------------------------------------------------

export function ChartTab({ sim, onBilling, billingRounds }: { sim: Sim45d; onBilling?: () => void; billingRounds?: boolean }) {
  if (!sim.schedule || !sim.range) return null;
  return (
    <div className="sim-chart-wrap">
      {onBilling && sim.costBasis === 'split' && (
        <div className="sim-chart-wrap__bar">
          <span className="muted">{billingRounds ? '이 공정표의 실적과 공사비로 기성내역에서 회차별 기성과 제출 서류를 작성합니다.' : '공사비가 배분된 공정표 — 월말 기준 실적으로 기성·공정률을 계산해 기성내역·공정현황에 반영할 수 있습니다.'}</span>
          <button type="button" className="btn btn--sm btn--primary" onClick={onBilling}>{billingRounds ? '기성 회차 보기' : '기성·공정현황에 반영'}</button>
        </div>
      )}
      <ProgressChart schedule={sim.schedule} range={sim.range} time={sim.time} onTime={sim.setTime} cost={sim.cost} />
    </div>
  );
}

// --- 5D 내역 ---------------------------------------------------------------

const BOQ_COLUMNS: GridColumn<BoqLine>[] = [
  { key: 'name', label: '품명', width: 200, value: r => r.name },
  { key: 'spec', label: '규격', width: 160, value: r => r.spec },
  { key: 'unit', label: '단위', width: 52, value: r => r.unit },
  { key: 'boqQty', label: '내역 수량', width: 96, kind: 'num', value: r => r.boqQty ?? null },
  { key: 'qty', label: '대상 수량', width: 96, kind: 'num', value: r => r.qty },
  { key: 'unitPrice', label: '단가', width: 104, kind: 'won', value: r => r.unitPrice },
  { key: 'amount', label: '대상 금액', width: 128, kind: 'won', sum: true, value: r => r.amount },
  { key: 'activity', label: '배분 작업', width: 110, value: r => r.activity ?? '' },
  { key: 'review', label: '검토', width: 240, value: r => r.review ?? '', render: r => (r.review ? <span className="sim-review-cell">{r.review}</span> : '') },
  { key: 'basis', label: '근거(집계표 열 × 배분율)', width: 320, value: r => r.basis ?? '' },
  { key: 'class', label: '수량 분류', width: 84, value: r => (r.qtyClass ? QTY_CLASS_LABEL[r.qtyClass] : '') },
];

export function BoqTab({ sim }: { sim: Sim45d }) {
  const rows = sim.boq, note = sim.split
    ? `수량분개: 내역 ${won(sim.split.totals.boq)} 중 이 대상 ${won(sim.split.totals.target)} · 작업 배분 ${won(sim.split.totals.allocated)}${sim.split.totals.unmatched ? ` · 집계표 미대응 ${won(sim.split.totals.unmatched)}` : ''}. 금액 = 대상 수량 × 내역 단가(코드 계산).`
    : '산출내역서 항목의 대상 구조물 배분액과 작업별 배분(수량분개). 금액 = 수량 × 단가(코드 계산).';
  // 검토 필요(사용자 11-02): 집계표와 품명·규격이 다른데 수량으로 맞춘 것, 집계표에서 못 찾은 것
  const [onlyReview, setOnlyReview] = useState(false);
  const review = rows.filter(r => r.review);
  const renamed = review.filter(r => r.review!.startsWith('표기')).length;
  const missed = review.length - renamed;
  const missedWon = review.filter(r => !r.review!.startsWith('표기')).reduce((s, r) => s + (r.boqQty ?? 0) * r.unitPrice, 0);
  const shown = onlyReview ? review : rows;
  return (
    <TabFrame title="5D 내역" note={note}
      actions={<>
        {review.length > 0 && <button type="button" className={`btn btn--sm${onlyReview ? ' btn--primary' : ''}`} onClick={() => setOnlyReview(v => !v)}
          title="집계표와 표기가 다르거나 대응되지 않은 항목만 표시">검토 필요 {review.length}</button>}
        {rows.length > 0 && <button type="button" className="btn btn--sm" onClick={() => void exportGridXlsx('5D_내역.xlsx', '5D 내역', BOQ_COLUMNS, shown)}><UiIcon name="download" size={14} /> 엑셀</button>}
      </>}>
      {review.length > 0 && (
        <p className="sim-review">
          검토 필요 {review.length}건 — 집계표와 품명·규격이 다르나 단위·수량으로 대응시킨 항목 {renamed}건, 집계표에 없는 항목 {missed}건(내역 {won(missedWon)}).
          「검토」 열의 집계표 표기를 설계사·내역 담당과 확인하세요(예: 강관↔PHC 말뚝 품명, 거푸집 종류, 콘크리트 강도).
        </p>
      )}
      <DataGrid columns={BOQ_COLUMNS} rows={shown} rowKey={r => r.id} groupBy={r => r.path.join(' › ')} frozen={1}
        empty={<EmptyState compact icon={<UiIcon name="clipboard" size={28} />} title="수량분개가 없습니다"
          desc="9단계 「수량분개(5D)」(또는 AI 도우미 → 수량분개)로 산출내역서 항목을 수량산출서 개소별 집계표와 대응시켜 대상 구조물 해당분을 작업별로 배분하면, 항목·작업별 공사비가 이 표와 S-curve 에 표시됩니다." />} />
    </TabFrame>
  );
}

// --- 물량(3D 수량 ↔ 산출서) -------------------------------------------------

const QTY_COLUMNS: GridColumn<QtyRow>[] = [
  { key: 'group', label: '구조물·부위', width: 160, value: r => r.group },
  { key: 'item', label: '항목', width: 180, value: r => r.item },
  { key: 'unit', label: '단위', width: 52, value: r => r.unit },
  { key: 'model', label: '3D 수량', width: 100, kind: 'num', sum: true, value: r => r.modelQty },
  { key: 'sheet', label: '설계 수량', width: 100, kind: 'num', sum: true, value: r => r.sheetQty },
  { key: 'diff', label: '차이', width: 96, kind: 'num', value: r => (r.modelQty !== null && r.sheetQty !== null ? r.modelQty - r.sheetQty : null) },
  { key: 'ratio', label: '오차', width: 72, kind: 'pct', value: r => qtyVariance(r),
    render: r => { const v = qtyVariance(r); return v === null ? '' : <span className={Math.abs(v) > QTY_TOLERANCE ? 'sim-bad' : ''}>{(v * 100).toFixed(1)}%</span>; } },
  { key: 'note', label: '근거·주의', width: 280, value: r => r.note ?? '' },
];

const QTY_VIEW_KEY = 'mir.sim45d.qtyView';
type QtyView = 'model' | 'check' | 'compare';
export function QtyTab({ rows, source, check, ask, onShow }: { rows: QtyRow[]; source?: ModelQtySource; check: QtyCheckSource | null; ask: number; onShow: (codes: string[]) => void }) {
  const [view, setView] = useState<QtyView>(() => stored(QTY_VIEW_KEY, 'model', v => v === 'model' || v === 'check' || v === 'compare', v => v as QtyView));
  useEffect(() => { if (ask) setView('check'); }, [ask]);
  const pick = (v: QtyView) => { setView(v); keep(QTY_VIEW_KEY, v); };
  const over = rows.filter(r => { const v = qtyVariance(r); return v !== null && Math.abs(v) > QTY_TOLERANCE; }).length;
  const switcher = (
    <span className="mir-seg" role="group" aria-label="물량 보기">
      <button type="button" className={`btn btn--sm${view === 'model' ? ' btn--primary' : ''}`} aria-pressed={view === 'model'} onClick={() => pick('model')}>모델 물량</button>
      <button type="button" className={`btn btn--sm${view === 'check' ? ' btn--primary' : ''}`} aria-pressed={view === 'check'} onClick={() => pick('check')}>산출서와 비교</button>
      <button type="button" className={`btn btn--sm${view === 'compare' ? ' btn--primary' : ''}`} aria-pressed={view === 'compare'} onClick={() => pick('compare')}>부위 합계</button>
    </span>
  );
  if (view === 'model') {
    return (
      <TabFrame title="물량" note="열린 3D 모델의 속성(체적·면적·길이)을 구조물·공종·부재별로 — 기준일의 완료·진행·잔여 물량과 당월 시공량." actions={switcher}>
        {source ? <ModelQty src={source} /> : <p className="muted">3D 화면에서 열립니다.</p>}
      </TabFrame>
    );
  }
  if (view === 'check') {
    return (
      <TabFrame title="물량" note="교각·교대·경간별로 산출서 수량과 모델 수량을 비교합니다. 불일치 개소는 담당자가 확인해 판정합니다." actions={switcher}>
        <QtyCheckPanel src={check} onShow={onShow} />
      </TabFrame>
    );
  }
  return (
    <TabFrame title="물량" note={`기존(수량분개한 이 대상의 설계 수량)과 BIM(연결된 객체의 체적·개수)을 부위별로 비교합니다. 오차 ±${QTY_TOLERANCE * 100}% 초과 ${over}건은 오차 보고서 대상.`}
      actions={<>{switcher}{rows.length > 0 && <button type="button" className="btn btn--sm" onClick={() => void exportGridXlsx('물량_대사.xlsx', '물량 대사', QTY_COLUMNS, rows)}><UiIcon name="download" size={14} /> 엑셀</button>}</>}>
      <DataGrid columns={QTY_COLUMNS} rows={rows} rowKey={r => `${r.key}|${r.item}`} groupBy={r => r.group.split(' ')[0]} frozen={2}
        empty={<EmptyState compact icon={<UiIcon name="ruler" size={28} />} title="수량 자료가 없습니다"
          desc="수량분개(9단계)를 저장하고 공정표를 열면, 작업에 연결된 모델 객체의 체적·개수와 설계 수량의 차이와 오차율을 보여줍니다." />} />
    </TabFrame>
  );
}

// --- 연결 현황 -------------------------------------------------------------

export function LinksTab({ sim, objectCount }: { sim: Sim45d; objectCount: number }) {
  const acts = sim.schedule?.activities.filter(a => a.taskType !== 'TT_LOE' && a.taskType !== 'TT_WBS' && a.taskType !== 'TT_Mile' && a.taskType !== 'TT_FinMile') ?? [];
  const linkedActs = acts.filter(a => (sim.links.get(a.code)?.length ?? 0) > 0).length;
  const linkedBoq = sim.boq.filter(b => (b.objects?.length ?? 0) > 0).length;
  const objects = [...sim.links.values()].reduce((n, ids) => n + ids.length, 0);
  const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(0)}%` : '—');
  const info = sim.linkInfo, actuals = sim.actualsInfo;
  return (
    <TabFrame title="연결 현황" note="작업·내역·객체의 연결 현황. 3D 객체는 6단계 연결(요소 IfcGUID)과 모델의 IPS 코드(A3)로 검색합니다.">
      <div className="sim-links">
        <div className="kpi-card"><span className="kpi-card__label">작업 ↔ 객체</span><span className="kpi-card__value tabular">{pct(linkedActs, acts.length)}</span>
          <span className="kpi-card__meta tabular">{linkedActs} / {acts.length} 작업 · 객체 {objects.toLocaleString()}</span></div>
        <div className="kpi-card"><span className="kpi-card__label">6단계 연결 → 이 모델</span>
          <span className="kpi-card__value tabular">{info ? info.found.toLocaleString() : '—'}</span>
          <span className="kpi-card__meta tabular">{info ? `미검출 ${info.missing.toLocaleString()} · 모델 코드 연결 ${info.byModelCode.toLocaleString()}` : '모델을 열면 검색합니다'}</span></div>
        <div className="kpi-card"><span className="kpi-card__label">모델 실적 반영</span>
          <span className="kpi-card__value tabular">{actuals ? actuals.filled.toLocaleString() : '—'}</span>
          <span className="kpi-card__meta tabular">{actuals ? `작업 · 실적 일자 객체 ${actuals.dated.toLocaleString()} 중 ${actuals.linked.toLocaleString()} 연결` : '모델에 A5 실시일이 없거나 읽지 않음'}</span></div>
        <div className="kpi-card"><span className="kpi-card__label">공사일보 실적 반영</span>
          <span className="kpi-card__value tabular">{sim.dailyInfo ? sim.dailyInfo.acts.toLocaleString() : '—'}</span>
          <span className="kpi-card__meta tabular">{sim.dailyInfo ? `작업 · 완료 ${sim.dailyInfo.done} · 최종 일보 ${sim.dailyInfo.latest ?? '—'}` : '공사일보 「공정 실적 (4D)」에 입력한 작업이 없음'}</span></div>
        <div className="kpi-card"><span className="kpi-card__label">내역 ↔ 객체</span><span className="kpi-card__value tabular">{pct(linkedBoq, sim.boq.length)}</span>
          <span className="kpi-card__meta tabular">{linkedBoq} / {sim.boq.length} 항목</span></div>
        <div className="kpi-card"><span className="kpi-card__label">3D 선택</span><span className="kpi-card__value tabular">{objectCount.toLocaleString()}</span>
          <span className="kpi-card__meta">3D에서 선택한 객체에 연결된 작업이 공정표에서 선택됩니다</span></div>
      </div>
    </TabFrame>
  );
}

function TabFrame({ title, note, actions, children }: { title: string; note: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="sim-tab">
      <div className="sim-tab__head">
        <strong>{title}</strong>
        <span className="muted">{note}</span>
        <div className="spacer" />
        {actions}
      </div>
      <div className="sim-tab__body">{children}</div>
    </div>
  );
}
