import { useMemo, useRef, useState } from 'react';
import { monthlyWork, type MonthWork } from '../../lib/sim45d/earned';
import { DAY } from '../../lib/sim45d/timeline';
import { fmtDay, won } from './ProgressChart';
import { PLAY_SPEED_LABEL, defaultTime, type PlaySpeed, type Sim45d } from './useSim45d';

/**
 * 시간 막대(D55): 재생 · 달마다 한 일 · 기준일. 기둥은 그달 공사비(연한 것 계획, 진한 것 기록된 실적)라 바쁜 달과 밀린 달이 바로 보이고,
 * 누르거나 끌면 그 날로 간다. 3D·공정표·다리 띠가 같은 날을 본다.
 */
export function SimTimeBar({ sim }: { sim: Sim45d }) {
  const { range, schedule, cost, time } = sim;
  const months = useMemo(() => (schedule && range ? monthlyWork(schedule, cost, range) : []), [schedule, cost, range]);
  const top = useMemo(() => Math.max(1e-9, ...months.flatMap((m) => [m.plan, m.actual])), [months]);
  const home = useMemo(() => (schedule ? defaultTime(schedule) : 0), [schedule]);
  const track = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<{ x: number; m: MonthWork } | null>(null);
  const span = range ? range.end - range.start : 1;
  const at = (t: number) => (range ? ((Math.min(Math.max(t, range.start), range.end) - range.start) / span) * 100 : 0);
  const amount = (v: number) => (cost.size ? `${won(v)}원` : `${Math.round(v)}일`);
  const hover = (e: React.PointerEvent) => {
    const r = track.current?.getBoundingClientRect();
    if (!r || !range) return;
    const t = range.start + ((e.clientX - r.left) / r.width) * span, m = months.find((x) => t >= x.start && t <= x.end);
    setOver(m ? { x: Math.min(r.width - 84, Math.max(84, e.clientX - r.left)), m } : null);
  };
  return (
    <div className="sim-time" role="group" aria-label="기준일 이동">
      <button type="button" className="sim-time__play" disabled={!range} aria-label={sim.playing ? '멈춤' : '재생'} title={sim.playing ? '멈춤' : '시공 시뮬레이션 재생'} onClick={() => {
        if (!range) return;
        if (!sim.playing && time >= range.end) sim.setTime(range.start);
        sim.setPlaying(!sim.playing);
      }}>{sim.playing ? '❚❚' : '▶'}</button>
      <select className="sim-play__speed" value={sim.speed} disabled={!range} onChange={(e) => sim.setSpeed(Number(e.target.value) as PlaySpeed)} aria-label="재생 속도">
        {(Object.keys(PLAY_SPEED_LABEL) as unknown as PlaySpeed[]).map((v) => <option key={v} value={v}>{PLAY_SPEED_LABEL[v]}</option>)}
      </select>
      <div className="sim-time__track" ref={track} onPointerMove={hover} onPointerLeave={() => setOver(null)}>
        <div className="sim-time__months" aria-hidden>
          {months.map((m) => (
            <span key={m.ym} className={over?.m === m ? 'is-over' : undefined} style={{ left: `${at(m.start)}%`, width: `${at(m.end) - at(m.start)}%` }}>
              <i className="sim-time__plan" style={{ height: `${(m.plan / top) * 100}%` }} />
              <i className="sim-time__done" style={{ height: `${(m.actual / top) * 100}%` }} />
            </span>
          ))}
        </div>
        <div className="sim-time__years" aria-hidden>
          {months.filter((m, i) => m.ym.endsWith('-01') || i === 0).map((m, i, l) => (
            // 첫 해가 몇 달뿐이면 글자가 겹친다 — 다음 해만 쓴다
            i === 0 && l[1] && at(l[1].start) - at(m.start) < 4 ? null : <span key={m.ym} style={{ left: `${at(m.start)}%` }}>{m.ym.slice(0, 4)}</span>
          ))}
        </div>
        {range && <i className="sim-time__now" style={{ left: `${at(time)}%` }} aria-hidden />}
        <input type="range" disabled={!range} min={range?.start ?? 0} max={range?.end ?? 1} step={DAY} value={range ? Math.min(Math.max(time, range.start), range.end) : 0}
          onChange={(e) => sim.setTime(Number(e.target.value))} aria-label="기준일" aria-valuetext={range ? fmtDay(time) : undefined} />
        {over && (
          <div className="sim-time__tip" style={{ left: over.x }} role="presentation">
            <strong>{over.m.ym.replace('-', '년 ').replace(/ 0/, ' ')}월</strong>
            <span><i className="sim-time__plan" />계획 {amount(over.m.plan)}</span>
            <span><i className="sim-time__done" />실적 {amount(over.m.actual)}</span>
          </div>
        )}
      </div>
      <span className="sim-time__date tabular">{range ? fmtDay(time) : '—'}</span>
      {/* 자리는 늘 둔다 — 끄는 동안 나타나면 막대 폭이 바뀌어 손끝의 날짜가 튄다 */}
      <button type="button" className="btn btn--sm btn--ghost sim-time__home" style={range && Math.abs(time - home) >= DAY ? undefined : { visibility: 'hidden' }} onClick={() => { sim.setPlaying(false); sim.setTime(home); }}
        title={`${sim.book?.known ? '최종 실적 일자' : '최초 기준일'}(${fmtDay(home)})로 돌아가기`}>{sim.book?.known ? '최종 실적일로' : '최초 기준일로'}</button>
    </div>
  );
}
