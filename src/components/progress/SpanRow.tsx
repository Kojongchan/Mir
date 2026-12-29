import { useRef } from 'react';
import { progressText, withPct, type DayProgress, type SpanGroup } from '../../lib/sim45d/today';
import { spanRange } from '../../lib/sim45d/spans';

/**
 * 공사일보 「공정 실적」의 경간 작업(거더 거치·공동구): 오늘 끝낸 경간을 누른다. 지난번까지 끝낸 경간은 채워져 있고 누를 수 없다.
 * Shift 를 누른 채 누르면 앞에 누른 경간부터 이어서 고른다. 저장은 경간마다 한 줄(완료).
 */
export function SpanRow({ group, rows, onChange, onClose }: { group: SpanGroup; rows: readonly DayProgress[]; onChange: (rows: DayProgress[]) => void; onClose: () => void }) {
  const last = useRef<number | null>(null);
  const mine = (code: string) => rows.find((p) => p.setup === group.setup && p.code === code);
  const whole = rows.find((p) => p.setup === group.setup && p.code === group.of);
  const before = group.items.filter((x) => x.done), today = group.items.filter((x) => mine(x.code)?.state === 'done');
  const press = (i: number, range: boolean) => {
    const on = mine(group.items[i].code)?.state !== 'done';
    const from = range && last.current !== null ? Math.min(last.current, i) : i, to = range && last.current !== null ? Math.max(last.current, i) : i;
    last.current = i;
    const picked = group.items.slice(from, to + 1).filter((x) => !x.done), codes = new Set(picked.map((x) => x.code));
    const rest = rows.filter((p) => p.setup !== group.setup || (!codes.has(p.code) && p.code !== group.of));
    onChange(on ? [...rest, ...picked.map((x) => withPct({ setup: group.setup, code: x.code, name: `${group.name} ${x.id}`, state: 'work' }, 100))] : rest);
  };
  return (
    <li className="daily-prog__row span-row">
      <span className="daily-prog__name">{group.name}
        <small>{[`지난번까지 ${before.length}/${group.items.length}경간${before.length ? ` (${spanRange(before.map((x) => x.id))})` : ''}`, today.length ? `오늘 ${today.length}경간 (${spanRange(today.map((x) => x.id))})` : '오늘 끝낸 경간을 누르세요'].join(' · ')}</small>
        {whole && <small>이 일보에는 경간 없이 「{progressText(whole)}」으로 적혀 있습니다. 경간을 누르면 경간별 기록으로 바뀝니다.</small>}
      </span>
      <button type="button" className="ic-only" aria-label={`${group.name} 빼기`} onClick={onClose}>✕</button>
      <div className="span-row__chips" role="group" aria-label={`${group.name} 경간`}>
        {group.items.map((x, i) => {
          const p = mine(x.code), done = p?.state === 'done';
          return <button key={x.code} type="button" disabled={!!x.done} aria-pressed={!!x.done || done} title={x.done ? `${x.done} 완료` : p && !done ? '오늘 진행' : undefined}
            className={`span-chip${x.done ? ' is-before' : done ? ' is-on' : p ? ' is-work' : ''}`} onClick={(e) => press(i, e.shiftKey)}>{x.id}</button>;
        })}
      </div>
    </li>
  );
}
