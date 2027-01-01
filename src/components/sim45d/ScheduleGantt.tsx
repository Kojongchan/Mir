import { useEffect, useMemo, useRef, useState } from 'react';
import type { P6Activity, P6Schedule } from '../../lib/p6/schedule';
import { fractionOf, hasActuals } from '../../lib/sim45d/earned';
import { DAY, phaseAt, type TimedActivity } from '../../lib/sim45d/timeline';
import { WORK_STATUS_LABEL, donePct, statusAt, workRows, type StatusBook, type WorkFilter, type WorkRow } from '../../lib/sim45d/workStatus';
import { formatCell } from './DataGrid';
import { won } from './ProgressChart';

/**
 * 공정표 탭: 왼쪽 작업 표(WBS 묶음) + 오른쪽 간트. 한 스크롤 안에서 표는 왼쪽에 고정되고 간트만 가로로 움직여
 * 세로 위치가 항상 맞는다(P6·SYNCHRO 와 같은 배치). 막대 색은 기준일 기준(완료·진행·예정), 주공정은 빨간 테두리.
 * 눈금을 누르면 그 날이 기준일. 행을 누르면 그 작업의 객체가 3D 에서 선택된다.
 */
export type Zoom = 'day' | 'week' | 'month';
const ZOOM_PX: Record<Zoom, number> = { day: 22, week: 6, month: 1.6 };
export const ZOOM_LABEL: Record<Zoom, string> = { day: '일', week: '주', month: '월' };
const OVERSCAN = 10;
interface Col { key: string; label: string; width: number; num?: boolean }
const COLS: readonly Col[] = [
  { key: 'code', label: 'Activity ID', width: 112 },
  { key: 'name', label: '작업명', width: 220 },
  { key: 'dur', label: '일수', width: 46, num: true },
  { key: 'start', label: '시작', width: 82 },
  { key: 'finish', label: '종료', width: 82 },
  { key: 'links', label: '연결', width: 50, num: true },
  { key: 'cost', label: '공사비', width: 96, num: true },
  { key: 'done', label: '실적 %', width: 56, num: true },
];
/** 새 배치(D55)에서 「열」로 더할 수 있는 칸 — 처음에는 작업·실적·막대만. */
export const EXTRA_COLS = COLS.filter(c => c.key !== 'name' && c.key !== 'done');

/** 새 배치(D55): 거르기(지금·늦은 / 다음 4주 / 전체) · 보일 칸 · 눈금은 바깥 창이 쥐고, 막대는 기준일의 상태 색에 실적만큼 채운다. */
export interface GanttView {
  filter: WorkFilter;
  cols: ReadonlySet<string>;
  zoom: Zoom;
  nameWidth: number;
  book: StatusBook;
  /** 접은 줄(경간 여러 개)을 눌렀을 때. */
  onSelectMany: (codes: string[]) => void;
}

type Row =
  | { type: 'work'; row: WorkRow }
  | { type: 'wbs'; id: string; name: string; depth: number; start: number; end: number; collapsed: boolean; cost: number }
  | { type: 'act'; code: string; name: string; depth: number; act: TimedActivity | undefined; dur: number; start: string; finish: string; critical: boolean; src: P6Activity };

export function ScheduleGantt({ schedule, acts, range, time, onTime, selected, onSelect, linkCount, cost, view }: {
  schedule: P6Schedule;
  acts: ReadonlyMap<string, TimedActivity>;
  range: { start: number; end: number };
  time: number;
  onTime: (t: number) => void;
  selected: ReadonlySet<string>;
  onSelect: (code: string, additive: boolean) => void;
  linkCount?: ReadonlyMap<string, number>;
  cost?: ReadonlyMap<string, number>;
  view?: GanttView;
}) {
  const [ownZoom, setZoom] = useState<Zoom>(() => pickZoom(range));
  const zoom = view?.zoom ?? ownZoom, ROW_H = view ? 30 : 26;
  const viewCols = view?.cols, nameWidth = view?.nameWidth ?? 0;
  const cols = useMemo<readonly Col[]>(() => (viewCols ? [{ key: 'name', label: '작업', width: nameWidth }, ...EXTRA_COLS.filter(c => viewCols.has(c.key)), { key: 'done', label: '실적', width: 58, num: true }] : COLS), [viewCols, nameWidth]);
  const GRID_W = cols.reduce((s, c) => s + c.width, 0);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(300);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setHeight(el.clientHeight);
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const ppd = ZOOM_PX[zoom];
  const days = Math.max(1, Math.ceil((range.end - range.start) / DAY));
  const ganttW = Math.ceil(days * ppd) + 40;
  const xOf = (t: number) => ((t - range.start) / DAY) * ppd;

  const known = useMemo(() => hasActuals(schedule), [schedule]);
  const tree = useMemo(() => buildRows(schedule, acts, collapsed, cost), [schedule, acts, collapsed, cost]);
  const filter = view?.filter ?? 'all', book = view?.book;
  const picked = useMemo<Row[] | null>(() => (book && filter !== 'all' ? workRows(book, time, filter).map(row => ({ type: 'work', row })) : null), [book, filter, time]);
  const rows = picked ?? tree;
  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((scrollTop + height) / ROW_H) + OVERSCAN);
  const ticks = useMemo(() => scaleTicks(range, zoom), [range, zoom]);

  // 기준일이 화면 밖으로 나가면 따라간다(재생 중).
  const fitted = useRef(0);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const x = GRID_W + xOf(time);
    const viewW = el.clientWidth - GRID_W;
    // 새 배치: 늦은 작업의 막대는 기준일 왼쪽에 있으므로 기준일을 오른쪽에 두고 연다.
    if (x < el.scrollLeft + GRID_W + 20 || x > el.scrollLeft + GRID_W + viewW - 20 || (view && fitted.current !== ppd)) el.scrollLeft = Math.max(0, x - GRID_W - viewW * (view ? 0.72 : 1 / 3));
    fitted.current = ppd;
    // xOf 는 range·ppd 로 정해지므로 의존성에 둘만으로 충분
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [time, ppd, range.start, GRID_W]);

  // 3D(또는 부재 카드)에서 고른 작업이 표 밖에 있으면 그 줄로 간다. 이미 보이는 줄이 있으면 그대로.
  const rowsRef = useRef(rows);
  useEffect(() => { rowsRef.current = rows; }, [rows]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !selected.size) return;
    const at = rowsRef.current.flatMap((r, i) => ((r.type === 'act' && selected.has(r.code)) || (r.type === 'work' && r.row.codes.some(c => selected.has(c))) ? [i * ROW_H] : []));
    if (!at.length || at.some(y => y >= el.scrollTop && y + ROW_H * 2 <= el.scrollTop + el.clientHeight)) return;
    el.scrollTop = Math.max(0, at[0] - el.clientHeight / 3);
  }, [selected, ROW_H]);

  const pickTime = (clientX: number, el: HTMLElement) => {
    const x = clientX - el.getBoundingClientRect().left;
    onTime(Math.min(range.end, Math.max(range.start, range.start + (x / ppd) * DAY)));
  };

  return (
    <div className={`sgantt${view ? ' sgantt--view' : ''}`}>
      {!view && <div className="sgantt__tools">
        <span className="muted">눈금</span>
        <div className="sim-seg" role="group" aria-label="간트 눈금">
          {(Object.keys(ZOOM_PX) as Zoom[]).map(z => (
            <button key={z} type="button" className={zoom === z ? 'is-active' : ''} aria-pressed={zoom === z} onClick={() => setZoom(z)}>{ZOOM_LABEL[z]}</button>
          ))}
        </div>
        <span className="sgantt__legend">
          <i className="sgantt__key sgantt__key--done" />완료 <i className="sgantt__key sgantt__key--active" />진행
          <i className="sgantt__key sgantt__key--future" />예정 <i className="sgantt__key sgantt__key--critical" />주공정
        </span>
        <div className="spacer" />
        <span className="muted tabular">작업 {schedule.activities.length.toLocaleString()}개 · WBS {schedule.wbs.length.toLocaleString()}개</span>
      </div>}
      <div className="sgantt__scroll" ref={scrollRef} onScroll={e => setScrollTop(e.currentTarget.scrollTop)}>
        <div className="sgantt__inner" style={{ width: GRID_W + ganttW }}>
          <div className="sgantt__head">
            <div className="sgantt__grid-head" style={{ width: GRID_W }}>
              {cols.map(c => <div key={c.key} className={`sgantt__th${c.num ? ' is-num' : ''}`} style={{ width: c.width }}>{c.label}</div>)}
            </div>
            <div className="sgantt__scale" style={{ width: ganttW }} onClick={e => pickTime(e.clientX, e.currentTarget)} title="클릭해 기준일 옮기기">
              {ticks.major.map(t => <span key={`M${t.t}`} className="sgantt__major" style={{ left: xOf(t.t) }}>{t.label}</span>)}
              {ticks.minor.map(t => <span key={`m${t.t}`} className="sgantt__minor" style={{ left: xOf(t.t) }}>{t.label}</span>)}
              <i className="sgantt__now-head" style={{ left: xOf(time) }} />
            </div>
          </div>
          <div className="sgantt__body" style={{ height: Math.max(rows.length * ROW_H, view ? ROW_H * 2 : 0) }}>
            {picked && !rows.length && <p className="muted sgantt__none" style={{ width: Math.max(GRID_W, 320) }}>{filter === 'soon' ? '4주 이내 착수 예정 작업이 없습니다.' : '기준일에 진행 중이거나 지연된 작업이 없습니다.'} 「전체」에서 모두 볼 수 있습니다.</p>}
            {rows.slice(first, last).map((r, k) => {
              const top = (first + k) * ROW_H;
              if (r.type === 'wbs') {
                return (
                  <div key={`w:${r.id}`} className="sgantt__row sgantt__row--wbs" style={{ top, height: ROW_H }}>
                    <div className="sgantt__cells" style={{ width: GRID_W }} onClick={() => setCollapsed(prev => toggle(prev, r.id))}>
                      {cols.map((c, i) => {
                        // 묶음 이름은 첫 칸(예전 배치는 앞의 두 칸을 합쳐서).
                        if (i === 0) return <div key={c.key} className="sgantt__td sgantt__td--wbs" style={{ width: view ? c.width : cols[0].width + cols[1].width, paddingLeft: 6 + r.depth * 14 }}>{r.collapsed ? '▸' : '▾'} {r.name}</div>;
                        if (i === 1 && !view) return null;
                        const text = c.key === 'dur' ? Math.max(0, Math.round((r.end - r.start) / DAY)) : c.key === 'start' ? fmtDay(r.start) : c.key === 'finish' ? fmtDay(r.end) : c.key === 'cost' && r.cost ? won(r.cost) : '';
                        return <div key={c.key} className={`sgantt__td${c.num ? ' is-num' : ''} tabular`} style={{ width: c.width }} title={c.key === 'cost' && r.cost ? formatCell(r.cost, 'won') : undefined}>{text}</div>;
                      })}
                    </div>
                    {Number.isFinite(r.start) && <i className="sgantt__wbsbar" style={{ left: GRID_W + xOf(r.start), width: Math.max(2, xOf(r.end) - xOf(r.start)) }} />}
                  </div>
                );
              }
              if (r.type === 'work') return <WorkLine key={r.row.key} r={r.row} top={top} rowH={ROW_H} cols={cols} gridW={GRID_W} xOf={xOf} time={time} book={book!} selected={selected} linkCount={linkCount} cost={cost}
                onPick={add => (r.row.codes.length === 1 ? onSelect(r.row.codes[0], add) : view!.onSelectMany(r.row.codes))} />;
              const a = r.act, sa = book?.byCode.get(r.code);
              const phase = a ? phaseAt(a, time) : 'future';
              const isSel = selected.has(r.code);
              const mark = r.src.marks?.at(-1);
              const cell: Record<string, { text: React.ReactNode; title?: string }> = {
                code: { text: r.code, title: r.code }, name: { text: r.name, title: r.name }, dur: { text: r.dur }, start: { text: r.start }, finish: { text: r.finish },
                links: { text: linkCount?.get(r.code) ?? '' }, cost: { text: cost?.has(r.code) ? won(cost.get(r.code)!) : '', title: cost?.has(r.code) ? formatCell(cost.get(r.code)!, 'won') : undefined },
                done: { text: known && !a?.milestone && !a?.summary ? doneText(r.src, time, !!view) : '', title: mark ? (mark.from === 'p6' ? 'P6 진척률' : '공사일보에 입력한 진도율') : r.src.actualStart && !r.src.actualFinish ? '착수 실적만 있고 진도율이 없어 0 %로 산정' : undefined },
              };
              return (
                <div key={r.code} className={`sgantt__row${isSel ? ' is-selected' : ''}`} style={{ top, height: ROW_H }}
                  onClick={e => onSelect(r.code, e.ctrlKey || e.metaKey || e.shiftKey)} aria-selected={isSel || undefined}>
                  <div className="sgantt__cells" style={{ width: GRID_W }}>
                    {cols.map(c => <div key={c.key} className={`sgantt__td${c.num ? ' is-num' : ''}${c.key === 'name' ? '' : ' tabular'}`} style={{ width: c.width, paddingLeft: c.key === 'name' ? 6 + r.depth * 14 : undefined }} title={cell[c.key].title}>{cell[c.key].text}</div>)}
                  </div>
                  {a && (a.milestone
                    ? <i className={`sgantt__ms is-${phase}`} style={{ left: GRID_W + xOf(a.start) - 6 }} title={`${r.name} ${r.start}`} />
                    : sa && book ? <StatusBar codes={[sa]} name={r.name} left={GRID_W} xOf={xOf} time={time} book={book} />
                      : <i className={`sgantt__bar is-${phase}${r.critical ? ' is-critical' : ''}`}
                        style={{ left: GRID_W + xOf(a.start), width: Math.max(3, xOf(a.end) - xOf(a.start)) }} title={`${r.name}\n${r.start} ~ ${r.finish} (${r.dur}일)`} />)}
                </div>
              );
            })}
            <i className="sgantt__now" style={{ left: GRID_W + xOf(time) }} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** 기준일이 끝날 때까지의 실적(%). 시작 기록이 없으면 비운다. */
function doneText(a: P6Activity, time: number, unit: boolean): string {
  return a.actualStart ? `${Math.round(fractionOf(a, time + DAY - 1, 'actual', true) * 100)}${unit ? '%' : ''}` : '';
}

/** 상태 색 막대(D55): 끝난 작업은 실제 기간, 아니면 계획 기간에 실적만큼 채운다. 늦은 작업은 계획 끝에서 기준일까지 밀린 만큼 줄을 긋는다. */
function StatusBar({ codes, name, left, xOf, time, book, done }: {
  codes: readonly StatusBook['acts'][number][]; name: string; left: number; xOf: (t: number) => number; time: number; book: StatusBook;
  /** 접은 줄의 실적(0~100). */
  done?: number;
}) {
  const a = codes[0], s = statusAt(book, a, time), real = s === 'done' || !book.known;
  const from = Math.min(...codes.map(x => (real ? x.start : x.planStart))), to = Math.max(...codes.map(x => (real ? x.end : x.planEnd)));
  const pct = real ? 0 : done ?? donePct(book, a, time) ?? 0, x = left + xOf(from), w = Math.max(3, xOf(to) - xOf(from)), over = s === 'late' ? xOf(time) - xOf(to) : 0;
  return (
    <>
      <i className={`sgantt__sbar is-${s}`} style={{ left: x, width: w }} title={`${name} · ${WORK_STATUS_LABEL[s]}\n${real ? '실제' : '계획'} ${fmtDay(from)} ~ ${fmtDay(to)}`}>{pct > 0 && <b style={{ width: `${pct}%` }} />}</i>
      {over > 2 && <i className="sgantt__over" style={{ left: x + w, width: over }} aria-hidden />}
    </>
  );
}

function WorkLine({ r, top, rowH, cols, gridW, xOf, time, book, selected, linkCount, cost, onPick }: {
  r: WorkRow; top: number; rowH: number; cols: readonly Col[]; gridW: number; xOf: (t: number) => number; time: number; book: StatusBook;
  selected: ReadonlySet<string>; linkCount?: ReadonlyMap<string, number>; cost?: ReadonlyMap<string, number>; onPick: (additive: boolean) => void;
}) {
  const isSel = r.codes.some(c => selected.has(c)), acts = r.codes.map(c => book.byCode.get(c)!), sum = (m?: ReadonlyMap<string, number>) => r.codes.reduce((n, c) => n + (m?.get(c) ?? 0), 0);
  const pct = r.codes.length === 1 ? donePct(book, r.act, time) : null, money = sum(cost), links = sum(linkCount);
  const cell: Record<string, { text: React.ReactNode; title?: string }> = {
    code: { text: r.key.split('|')[0], title: r.codes.join(', ').slice(0, 200) },
    dur: { text: Math.max(1, Math.round((r.planEnd - r.planStart) / DAY)) }, start: { text: fmtDay(r.planStart) }, finish: { text: fmtDay(r.planEnd) },
    links: { text: links || '' }, cost: { text: money ? won(money) : '', title: money ? formatCell(money, 'won') : undefined },
    done: r.parts ? { text: `${r.parts.done}/${r.parts.total}`, title: `분할 작업 ${r.parts.total}개 중 ${r.parts.done}개 완료` } : { text: pct === null ? '' : `${pct}%`, title: pct === null ? '착수 실적이 없습니다' : undefined },
  };
  return (
    <div className={`sgantt__row${isSel ? ' is-selected' : ''}`} style={{ top, height: rowH }} onClick={e => onPick(e.ctrlKey || e.metaKey || e.shiftKey)} aria-selected={isSel || undefined}>
      <div className="sgantt__cells" style={{ width: gridW }}>
        {cols.map(c => (c.key === 'name'
          ? <div key="name" className="sgantt__td sgantt__td--work" style={{ width: c.width }} title={`${r.name} · ${WORK_STATUS_LABEL[r.status]}\n${r.act.where}`}><i className={`sim-dot is-${r.status}`} /><span>{r.name}</span><small>{r.act.where}</small></div>
          : <div key={c.key} className={`sgantt__td${c.num ? ' is-num' : ''} tabular`} style={{ width: c.width }} title={cell[c.key].title}>{cell[c.key].text}</div>))}
      </div>
      <StatusBar codes={acts} name={r.name} left={gridW} xOf={xOf} time={time} book={book} done={r.parts ? 0 : undefined} />
    </div>
  );
}

/** WBS 트리 순서로 묶음 행과 작업 행을 펼친다(접힌 묶음 아래는 생략). */
function buildRows(s: P6Schedule, acts: ReadonlyMap<string, TimedActivity>, collapsed: ReadonlySet<string>, cost?: ReadonlyMap<string, number>): Row[] {
  const wbsById = new Map(s.wbs.map(w => [w.id, w]));
  const children = new Map<string | null, typeof s.wbs>();
  for (const w of s.wbs) {
    if (!w.path) continue; // 프로젝트 노드
    const parent = w.parentId && wbsById.get(w.parentId)?.path ? w.parentId : null;
    const list = children.get(parent) ?? [];
    list.push(w);
    children.set(parent, list);
  }
  const actsByWbs = new Map<string, typeof s.activities>();
  const root: typeof s.activities = [];
  for (const a of s.activities) {
    const w = wbsById.get(a.wbsId);
    if (!w || !w.path) { root.push(a); continue; }
    const list = actsByWbs.get(a.wbsId) ?? [];
    list.push(a);
    actsByWbs.set(a.wbsId, list);
  }
  const byStart = (x: (typeof s.activities)[number], y: (typeof s.activities)[number]) => (x.start ?? '').localeCompare(y.start ?? '') || x.code.localeCompare(y.code);
  const actRow = (a: (typeof s.activities)[number], depth: number): Row => ({
    type: 'act', code: a.code, name: a.name, depth, act: acts.get(a.code), dur: a.durationDays,
    start: (a.start ?? '').slice(0, 10), finish: (a.finish ?? '').slice(0, 10), critical: a.totalFloatDays !== null && a.totalFloatDays <= 0, src: a,
  });

  const out: Row[] = [];
  // 묶음의 기간·공사비(하위 전체)를 먼저 모은다.
  const span = (wbsId: string): { start: number; end: number; cost: number } => {
    let start = Infinity, end = -Infinity, c = 0;
    for (const a of actsByWbs.get(wbsId) ?? []) {
      const t = acts.get(a.code);
      if (t) { start = Math.min(start, t.start); end = Math.max(end, t.end); }
      c += cost?.get(a.code) ?? 0;
    }
    for (const w of children.get(wbsId) ?? []) {
      const sub = span(w.id);
      start = Math.min(start, sub.start); end = Math.max(end, sub.end); c += sub.cost;
    }
    return { start, end, cost: c };
  };
  const walk = (parent: string | null, depth: number) => {
    for (const w of children.get(parent) ?? []) {
      const sp = span(w.id);
      const isCollapsed = collapsed.has(w.id);
      out.push({ type: 'wbs', id: w.id, name: `${w.code} ${w.name}`, depth, start: sp.start, end: sp.end, collapsed: isCollapsed, cost: sp.cost });
      if (isCollapsed) continue;
      // 이 WBS 의 작업(착공·준공 같은 마일스톤 포함)을 먼저, 하위 WBS 는 그 뒤에.
      for (const a of [...(actsByWbs.get(w.id) ?? [])].sort(byStart)) out.push(actRow(a, depth + 1));
      walk(w.id, depth + 1);
    }
  };
  for (const a of [...root].sort(byStart)) out.push(actRow(a, 0));
  walk(null, 0);
  return out;
}

export function pickZoom(range: { start: number; end: number }): Zoom {
  const days = (range.end - range.start) / DAY;
  return days <= 120 ? 'day' : days <= 900 ? 'week' : 'month';
}

/** 눈금: 위(월/연)와 아래(일/주/월). */
function scaleTicks(range: { start: number; end: number }, zoom: Zoom) {
  const major: { t: number; label: string }[] = [];
  const minor: { t: number; label: string }[] = [];
  const d = new Date(range.start);
  d.setDate(1); d.setHours(0, 0, 0, 0);
  for (let m = new Date(d); m.getTime() <= range.end; m.setMonth(m.getMonth() + 1)) {
    const t = Math.max(m.getTime(), range.start);
    if (zoom === 'month') {
      if (m.getMonth() === 0 || major.length === 0) major.push({ t, label: `${m.getFullYear()}` });
      minor.push({ t, label: `${m.getMonth() + 1}` });
    } else {
      major.push({ t, label: `${m.getFullYear()}.${String(m.getMonth() + 1).padStart(2, '0')}` });
    }
  }
  if (zoom !== 'month') {
    const s = new Date(range.start); s.setHours(0, 0, 0, 0);
    for (let x = new Date(s); x.getTime() <= range.end; x.setDate(x.getDate() + 1)) {
      if (zoom === 'day' || x.getDay() === 1) minor.push({ t: x.getTime(), label: String(x.getDate()) });
    }
  }
  return { major, minor };
}

function fmtDay(t: number): string {
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function toggle(set: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(set);
  if (next.has(key)) next.delete(key); else next.add(key);
  return next;
}
