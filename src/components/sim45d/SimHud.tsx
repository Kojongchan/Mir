import { useMemo } from 'react';
import { progressOf } from '../../lib/sim45d/earned';
import { DAY } from '../../lib/sim45d/timeline';
import { WORK_STATUS_LABEL, WORK_STATUS_RGB, statusAt, statusCounts, type WorkStatus } from '../../lib/sim45d/workStatus';
import { fmtDay, won } from './ProgressChart';
import type { Sim45d } from './useSim45d';

const KEYS: readonly WorkStatus[] = ['late', 'active', 'silent', 'done'];
const HINT: Partial<Record<WorkStatus, string>> = {
  done: '끝났다는 기록이 있는 작업', late: '시작했는데 끝 계획이 지난 작업', active: '시작했고 끝 계획이 아직 남은 작업', silent: '시작 계획이 지났는데 일보·모델·P6 어디에도 기록이 없는 작업',
};

/** 3D 위의 날짜 창(D55): 기준일 · 계획/실적 · 색의 뜻. 상태를 누르면 그 부재들이 있는 곳을 보여 준다. */
export function SimHud({ sim, onShow }: { sim: Sim45d; onShow: (codes: string[]) => void }) {
  const { schedule, cost, time, book } = sim;
  const rate = useMemo(() => (schedule ? progressOf(schedule, cost, time + DAY - 1) : null), [schedule, cost, time]);
  const counts = useMemo(() => (book ? statusCounts(book, time) : null), [book, time]);
  if (!schedule || !rate || !counts || !book) return null;
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  return (
    <section className="sim-hud" aria-label="기준일 현황">
      <div className="sim-hud__date tabular">{fmtDay(time)}</div>
      <div className="sim-hud__rate tabular" title={cost.size ? `공사비로 잰 공정률(공정현황과 같은 계산)${sim.costBasis === 'p6' ? ' — 수량분개가 없어 공정표의 계약금액으로' : ''}` : '공사비가 없어 기간으로 잰 공정률'}>
        <span>계획 <strong>{pct(rate.planned)}</strong></span>
        <span>실적 <strong>{rate.actual === null ? '기록 없음' : pct(rate.actual)}</strong></span>
        {cost.size > 0 && rate.actual !== null && <span className="sim-hud__won">{won(rate.actual * rate.total)} / {won(rate.total)}</span>}
      </div>
      {sim.fourD && (
        <ul className="sim-hud__keys" aria-label="색의 뜻">
          {KEYS.filter((k) => book.known || k === 'active' || k === 'done').map((k) => (
            <li key={k}><button type="button" disabled={!counts[k]} title={`${book.known ? HINT[k] : '실적 기록이 없는 공정표라 계획대로 칠했습니다'} — 누르면 그곳으로`}
              onClick={() => onShow(book.acts.filter((a) => statusAt(book, a, time) === k).map((a) => a.code))}>
              <i style={{ background: `rgb(${WORK_STATUS_RGB[k].join(',')})` }} />{book.known ? WORK_STATUS_LABEL[k] : `계획상 ${WORK_STATUS_LABEL[k]}`} <b className="tabular">{counts[k]}</b>
            </button></li>
          ))}
          <li><button type="button" aria-pressed={!sim.hideFuture} onClick={() => sim.setHideFuture(!sim.hideFuture)} title={sim.hideFuture ? '아직 시작 안 한 부재는 숨겼습니다 — 누르면 회색으로 보입니다' : '아직 시작 안 한 부재를 회색으로 보입니다 — 누르면 숨깁니다'}>
            <i className={sim.hideFuture ? 'is-hollow' : undefined} style={sim.hideFuture ? undefined : { background: `rgb(${WORK_STATUS_RGB.future.join(',')})` }} />예정 <b className="tabular">{counts.future}</b>{sim.hideFuture && <span className="sim-hud__off"> 숨김</span>}
          </button></li>
        </ul>
      )}
    </section>
  );
}
