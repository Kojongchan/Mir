import { plannedPct, withPct, type ActRef, type DayProgress, type SpanGroup, type TodayAct } from '../../lib/sim45d/today';
import { baseCode } from '../../lib/sim45d/spans';
import { SpanRow } from './SpanRow';

/**
 * 공사일보 「공정 실적」 줄: 작업마다 그날까지의 누계 진도율(%). 지난 값과 계획 값을 곁에 두고 적는다. 100 % = 완료.
 * 비워 두면 진도율 없이 「진행」으로 저장된다 — 공정률에는 지난번 값(처음이면 0 %)이 그대로 쓰인다.
 */
export function DayProgressRows({ rows, date, acts, spans, onCloseSpan, lastPct, onChange }: {
  /** 펼쳐 둔 경간 작업(줄이 있거나 사람이 연 것). */
  spans: readonly SpanGroup[]; onCloseSpan: (g: SpanGroup) => void;
  rows: readonly DayProgress[]; date: string; acts: readonly TodayAct[]; lastPct: (ref: ActRef) => number | null; onChange: (rows: DayProgress[]) => void;
}) {
  const set = (i: number, next: DayProgress) => onChange(rows.map((p, k) => (k === i ? next : p)));
  const inSpan = (p: DayProgress) => spans.some((g) => g.setup === p.setup && g.of === baseCode(p.code));
  const blank = rows.filter((p) => p.pct === undefined && !inSpan(p)).length;
  return (
    <>
      <ul className="daily-prog__list">
        {spans.map((g) => <SpanRow key={`${g.setup}|${g.of}`} group={g} rows={rows} onChange={onChange} onClose={() => onCloseSpan(g)} />)}
        {rows.map((p, i) => {
          if (inSpan(p)) return null;
          const last = lastPct(p), act = acts.find((a) => a.setup === p.setup && a.code === p.code);
          const plan = act ? plannedPct(act, date) : null;
          const lower = p.pct !== undefined && last !== null && p.pct < last;
          return (
            <li key={`${p.setup}|${p.code}`} className="daily-prog__row">
              <span className="daily-prog__name">{p.name}
                <small>{[last === null ? '처음 적는 작업' : `지난번 ${last}%`, plan === null ? '' : `계획대로면 ${plan}%`].filter(Boolean).join(' · ')}</small>
                {lower && <small className="daily-prog__lower">지난번보다 작습니다. 잘못 적은 값을 고치는 것이면 그대로 저장하세요.</small>}
              </span>
              <input type="range" className="daily-prog__range" min={0} max={100} step={5} value={p.pct ?? last ?? 0} aria-label={`${p.name} 진도율 막대`}
                onChange={(e) => set(i, withPct(p, Number(e.target.value)))} />
              <span className="daily-prog__pct">
                <input type="number" min={0} max={100} inputMode="numeric" value={p.pct ?? ''} placeholder={last === null ? '—' : String(last)} aria-label={`${p.name} 진도율(%)`}
                  onChange={(e) => { if (e.target.value === '') { const next: DayProgress = { ...p, state: 'work' }; delete next.pct; set(i, next); } else set(i, withPct(p, Number(e.target.value))); }} />%
              </span>
              <button type="button" className={`btn btn--sm daily-prog__done${p.state === 'done' ? ' is-on' : ''}`} aria-pressed={p.state === 'done'}
                onClick={() => { if (p.state === 'done') { const next: DayProgress = { ...p, state: 'work' }; if (last === null || last >= 100) delete next.pct; else next.pct = last; set(i, next); } else set(i, withPct(p, 100)); }}>완료</button>
              <button type="button" className="ic-only" aria-label={`${p.name} 빼기`} onClick={() => onChange(rows.filter((_, k) => k !== i))}>✕</button>
            </li>
          );
        })}
      </ul>
      {blank > 0 && <p className="muted daily-prog__blank">진도율을 비워 둔 작업 {blank}개는 지난번 값 그대로(처음이면 0%) 계산됩니다.</p>}
    </>
  );
}

