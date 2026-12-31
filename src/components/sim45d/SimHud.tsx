import { useMemo } from 'react';
import { progressOf } from '../../lib/sim45d/earned';
import { DAY } from '../../lib/sim45d/timeline';
import { WORK_STATUS_LABEL, WORK_STATUS_RGB, statusAt, statusCounts, type WorkStatus } from '../../lib/sim45d/workStatus';
import { fmtDay, won } from './ProgressChart';
import type { Sim45d } from './useSim45d';

const KEYS: readonly WorkStatus[] = ['late', 'active', 'silent', 'done'];
const HINT: Partial<Record<WorkStatus, string>> = {
  done: '완료 실적이 있는 작업', late: '착수 후 계획 종료일이 지난 미완료 작업', active: '착수 후 계획 종료일 이내인 작업', silent: '계획 착수일이 지났으나 공사일보·모델·P6에 실적이 없는 작업',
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
      <div className="sim-hud__rate tabular" title={cost.size ? `공사비 기준 공정률(공정현황과 같은 계산)${sim.costBasis === 'p6' ? ' — 수량분개가 없어 공정표의 계약금액으로' : ''}` : '공사비가 없어 기간 기준으로 산정한 공정률'}>
        <span>계획 <strong>{pct(rate.planned)}</strong></span>
        <span>실적 <strong>{rate.actual === null ? '실적 미입력' : pct(rate.actual)}</strong></span>
        {cost.size > 0 && rate.actual !== null && <span className="sim-hud__won">{won(rate.actual * rate.total)} / {won(rate.total)}</span>}
      </div>
      {sim.fourD && (
        <ul className="sim-hud__keys" aria-label="범례">
          {KEYS.filter((k) => book.known || k === 'active' || k === 'done').map((k) => (
            <li key={k}><button type="button" disabled={!counts[k]} title={`${book.known ? HINT[k] : '실적이 없는 공정표이므로 계획 기준으로 표시했습니다'} — 클릭하면 해당 위치로 이동`}
              onClick={() => onShow(book.acts.filter((a) => statusAt(book, a, time) === k).map((a) => a.code))}>
              <i style={{ background: `rgb(${WORK_STATUS_RGB[k].join(',')})` }} />{book.known ? WORK_STATUS_LABEL[k] : `계획상 ${WORK_STATUS_LABEL[k]}`} <b className="tabular">{counts[k]}</b>
            </button></li>
          ))}
          <li><button type="button" aria-pressed={!sim.hideFuture} onClick={() => sim.setHideFuture(!sim.hideFuture)} title={sim.hideFuture ? '미착수 부재 숨김 — 클릭하면 회색으로 표시' : '미착수 부재 회색 표시 — 클릭하면 숨김'}>
            <i className={sim.hideFuture ? 'is-hollow' : undefined} style={sim.hideFuture ? undefined : { background: `rgb(${WORK_STATUS_RGB.future.join(',')})` }} />예정 <b className="tabular">{counts.future}</b>{sim.hideFuture && <span className="sim-hud__off"> 숨김</span>}
          </button></li>
        </ul>
      )}
    </section>
  );
}
