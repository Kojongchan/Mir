import { useEffect, useMemo, useState } from 'react';
import { ModalBackdrop } from '../ModalBackdrop';
import { errMessage } from '../../lib/errors';
import type { P6Schedule } from '../../lib/p6/schedule';
import { earnedMonth, monthsOf, ymOf } from '../../lib/sim45d/earned';
import { scheduleRange, timedActivities } from '../../lib/sim45d/timeline';
import { createBillingItem, getContractAmount, listBillingItems, updateBillingItem, type BillingItem } from '../../lib/portal';
import { listMonthlyRecords, saveMonthlyRecord, type MonthlyRecord } from '../../lib/dashboard';
import { isMenuOn, useProjectMenus } from '../../lib/projectMenus';
import { won } from './ProgressChart';

/** 대상 이름: 공정표 맨 위 WBS(하나면 그 이름) 또는 프로젝트 이름. */
function targetName(s: P6Schedule): string {
  const byId = new Map(s.wbs.map(w => [w.id, w]));
  const tops = s.wbs.filter(w => w.path !== '' && (!w.parentId || byId.get(w.parentId)?.path === ''));
  return (tops.length === 1 ? tops[0].name : '') || s.projectName || s.projectCode || '공정표';
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

/**
 * 공정·공사비(4D/5D) → 기성내역·공정현황(D40 8번). 월말 기준 실적으로 공종별 전회·금회 기성과 계획·실적 공정률을 계산해 보여 주고,
 * 확인하면 넣는다. 기성내역은 「대상 · 공종」 줄을 만들거나 고친다(같은 이름이면 고침). 공정현황 월별 기록은 현장 전체 값이라
 * 도급액이 있으면 이 대상 몫(대상 공사비 ÷ 도급액)으로 환산해 넣을 수 있다.
 */
export function BillingExport({ projectId, schedule, cost, time, onClose }: {
  projectId: string; schedule: P6Schedule; cost: ReadonlyMap<string, number>; time: number; onClose: () => void;
}) {
  const months = useMemo(() => { const r = scheduleRange(timedActivities(schedule)); return r ? monthsOf(r) : []; }, [schedule]);
  const [ym, setYm] = useState(() => { const m = ymOf(time); return months.includes(m) ? m : months[months.length - 1] ?? m; });
  const res = useMemo(() => earnedMonth(schedule, cost, ym), [schedule, cost, ym]);
  const target = useMemo(() => targetName(schedule), [schedule]);
  const [items, setItems] = useState<BillingItem[]>([]);
  const [monthly, setMonthly] = useState<MonthlyRecord[]>([]);
  const [contract, setContract] = useState(0);
  const [scaled, setScaled] = useState(true);
  const [msg, setMsg] = useState('');
  // 공정현황이 자동 계산되는 현장(2단계 시험)에는 월별 값을 넣지 않는다 — 넣으면 「고친 값」이 된다.
  const autoOn = isMenuOn(useProjectMenus(projectId).enabled, 'tbm');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    listBillingItems(projectId).then(setItems).catch(() => setItems([]));
    listMonthlyRecords(projectId).then(setMonthly).catch(() => setMonthly([]));
    getContractAmount(projectId).then(setContract).catch(() => setContract(0));
  }, [projectId]);

  const share = contract > 0 && res.total > 0 ? res.total / contract : null;
  const factor = scaled && share !== null ? share : 1;
  const existing = monthly.find(m => m.ym === ym);
  const label = (g: string) => `${target} · ${g}`;

  const applyBilling = async () => {
    if (!window.confirm(`기성내역에 「${target}」 공종 ${res.groups.length}건을 반영합니다(같은 이름은 갱신). ${ym} 말 기준 실적입니다. 진행할까요?`)) return;
    setBusy(true);
    try {
      let order = items.length;
      for (const g of res.groups) {
        const input = { category: label(g.group), contract_amount: g.contract, prev_amount: g.prev, current_amount: g.current };
        const same = items.find(i => i.category === input.category);
        if (same) await updateBillingItem(same.id, input);
        else await createBillingItem(projectId, input, order++);
      }
      setItems(await listBillingItems(projectId));
      setMsg(`기성내역에 ${res.groups.length}건을 반영했습니다(${ym} 금회 ${won(res.billing)}).`);
    } catch (e) { setMsg(`기성내역 반영 실패: ${errMessage(e)}`); }
    setBusy(false);
  };
  const applyMonthly = async () => {
    const planned = Math.round(res.plannedPct * factor * 1000) / 10, actual = Math.round(res.actualPct * factor * 1000) / 10;
    const before = existing ? `현재 값 계획 ${existing.planned_pct}% · 실적 ${existing.actual_pct}% · 기성 ${won(Number(existing.billing_amount))} → ` : '';
    if (!window.confirm(`공정현황 ${ym}: ${before}계획 ${planned}% · 실적 ${actual}% · 기성 ${won(res.billing)} 로 반영할까요?`)) return;
    setBusy(true);
    try {
      await saveMonthlyRecord(projectId, ym, { planned_pct: planned, actual_pct: actual, billing_amount: Math.round(res.billing) });
      setMonthly(await listMonthlyRecords(projectId));
      setMsg(`공정현황 ${ym} 자료를 반영했습니다.`);
    } catch (e) { setMsg(`공정현황 반영 실패: ${errMessage(e)}`); }
    setBusy(false);
  };

  return (
    <ModalBackdrop onClose={onClose}>
      <div className="modal sim-billing" role="dialog" aria-modal="true" aria-label="기성·공정현황에 반영">
        <div className="modal-head">
          <strong>기성·공정현황에 반영 — {target}</strong>
          <div className="spacer" />
          <button type="button" className="ic-only" onClick={onClose} aria-label="닫기">✕</button>
        </div>
        <div className="sim-billing__body">
          <div className="sim-billing__row">
            <label>기준월
              <select value={ym} onChange={e => setYm(e.target.value)}>
                {months.map(m => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
            <span className="muted">월말 기준 · 공사비(배분) {won(res.total)}</span>
          </div>
          {!res.weighted && <p className="sim-review">작업별 공사비가 없습니다(9단계 수량분개를 저장하세요) — 공정률만 기간 기준으로 산정합니다.</p>}
          {!res.actualsKnown && (
            <p className="sim-review">공정표에 실적 날짜가 없어 <b>계획대로 진행한 것으로 가정하여</b> 계산합니다. 실적은 공사일보의 진도율, P6 실적일, 모델의 A5 실시일을 입력하면 반영됩니다.</p>
          )}

          <h4>공종별 기성(기성내역)</h4>
          <table className="daily-form__table sim-billing__table">
            <thead><tr><th>공종</th><th className="right">공사비(배분)</th><th className="right">전회 누계</th><th className="right">금회</th><th className="right">누계</th><th className="right">기성률</th><th className="right">계획 누계</th></tr></thead>
            <tbody>
              {res.groups.map(g => (
                <tr key={g.group}>
                  <td>{g.group}{items.some(i => i.category === label(g.group)) && <span className="muted"> (기존 항목 갱신)</span>}</td>
                  <td className="right">{won(g.contract)}</td><td className="right">{won(g.prev)}</td><td className="right"><b>{won(g.current)}</b></td>
                  <td className="right">{won(g.prev + g.current)}</td><td className="right">{g.contract ? pct((g.prev + g.current) / g.contract) : '—'}</td>
                  <td className="right">{won(g.planned)}</td>
                </tr>
              ))}
              {!res.groups.length && <tr><td colSpan={7} className="muted">공사비가 배분된 작업이 없습니다.</td></tr>}
            </tbody>
          </table>
          <div className="sim-billing__actions">
            <span className="muted">기성내역에 「{target} · 공종」 항목으로 반영합니다.</span>
            <button type="button" className="btn btn--primary btn--sm" disabled={busy || !res.groups.length} onClick={() => void applyBilling()}>기성내역에 반영</button>
          </div>

          <h4>월별 공정률·기성(공정현황)</h4>
          <p className="sim-billing__kpi">
            {ym} 말 계획 <b>{pct(res.plannedPct * factor)}</b> · 실적 <b>{pct(res.actualPct * factor)}</b> · 금회 기성 <b>{won(res.billing)}</b>
            {existing && <span className="muted"> (현재 자료: 계획 {existing.planned_pct}% · 실적 {existing.actual_pct}%)</span>}
          </p>
          {autoOn ? <p className="muted">공정현황·사업개요는 이 값을 자동으로 계산해 표시하므로 별도 반영이 필요 없습니다.</p> : <>
          {share !== null ? (
            <label className="sim-billing__check">
              <input type="checkbox" checked={scaled} onChange={e => setScaled(e.target.checked)} />
              현장 도급액({won(contract)}) 대비로 환산 — 이 대상 구조물 분 {pct(share)}. 공정현황은 현장 전체 값이라, 다른 구조물 분은 포함되지 않습니다.
            </label>
          ) : <p className="muted">현장 도급액이 없어(기성내역에서 입력) 이 대상 기준 공정률을 그대로 반영합니다.</p>}
          <div className="sim-billing__actions">
            <span className="muted">공정현황 {ym} 월별 자료(계획·실적·기성)를 입력하거나 수정합니다.</span>
            <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={() => void applyMonthly()}>공정현황에 반영</button>
          </div>
          </>}
          {msg && <p className="muted" role="status">{msg}</p>}
        </div>
      </div>
    </ModalBackdrop>
  );
}
