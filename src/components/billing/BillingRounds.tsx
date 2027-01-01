import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { createRound, getForm, listRounds, saveForm, type RoundRow } from '../../lib/billing/data';
import { roundName, type DocKey } from '../../lib/billing/form';
import { KIND_LABEL, nowOf, type BillingForm, type RoundKind } from '../../lib/billing/round';
import { formatAmount, getProjectInfo, todayISO } from '../../lib/dashboard';
import { toast } from '../../lib/dialogs';
import { errMessage } from '../../lib/errors';
import { getContractAmount, saveContractAmount } from '../../lib/portal';
import { EmptyState } from '../EmptyState';
import { UiIcon } from '../icons/UiIcon';
import { TrendChart } from '../TrendChart';
import { FormEditor } from './FormEditor';
import { NumInput, n0, p2 } from './parts';
import { RoundEditor } from './RoundEditor';

/**
 * 기성 회차(시험 메뉴를 켠 현장) — 실적 → 내역 수량 → 금액 → 제출 서류를 회차로 묶어 남긴다(D49).
 * 회차는 작성 중 → 마감(잠금) 두 상태뿐이고 승인 단계는 없다(D46).
 */
export function BillingRounds({ projectId, canEdit, bimReady }: { projectId: string; canEdit: boolean; bimReady: boolean }) {
  const navigate = useNavigate(), [params, setParams] = useSearchParams();
  const [rounds, setRounds] = useState<RoundRow[] | null>(null);
  const [form, setForm] = useState<BillingForm | null>(null), [contract, setContract] = useState(0);
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false), [setup, setSetup] = useState(false), [making, setMaking] = useState(false);

  const reload = useCallback(async () => { const list = await listRounds(projectId); setRounds(list); return list; }, [projectId]);
  useEffect(() => {
    let live = true;
    Promise.all([listRounds(projectId), getForm(projectId), getContractAmount(projectId), getProjectInfo(projectId)]).then(([list, { form: f, saved }, amount, info]) => {
      if (!live) return;
      // 처음이면 사업개요의 착공·준공일과 도급액을 가져다 둔다(저장은 사람이).
      setForm(saved ? f : { ...f, phases: [{ ...f.phases[0], amount, startDate: info?.start_date ?? '', endDate: info?.end_date ?? '' }] });
      setRounds(list); setContract(amount);
    }).catch((e) => { if (live) setErr(`기성을 불러오지 못했습니다: ${errMessage(e)}`); });
    return () => { live = false; };
  }, [projectId]);

  const picked = params.get('round');
  const row = useMemo(() => rounds?.find((r) => r.id === picked) ?? rounds?.find((r) => r.status === 'draft') ?? rounds?.at(-1) ?? null, [rounds, picked]);
  const go = useCallback((id: string | null) => setParams(id ? { round: id } : {}, { replace: true }), [setParams]);
  const done = rounds?.filter((r) => r.status === 'closed') ?? [], last = done.at(-1), draft = rounds?.find((r) => r.status === 'draft');
  const billed = last?.grand?.cum ?? 0;

  const store = async (next: BillingForm, amount = contract) => {
    setBusy(true); setErr('');
    try { await saveForm(projectId, next); if (amount !== contract) await saveContractAmount(projectId, amount); setForm(next); setContract(amount); toast('기성 설정을 저장했습니다.', 'success'); setSetup(false); }
    catch (e) { setErr(`설정을 저장하지 못했습니다: ${errMessage(e)}`); } finally { setBusy(false); }
  };
  const storeDocs = async (kind: RoundKind, keys: DocKey[]) => {
    if (!form) return;
    const next = { ...form, docs: { ...form.docs, [kind]: keys } };
    setForm(next);
    try { await saveForm(projectId, next); } catch (e) { setErr(`서류 목록을 저장하지 못했습니다: ${errMessage(e)}`); }
  };

  if (err && (!rounds || !form)) return <div className="dash"><p className="bill-err" role="alert">{err}</p></div>;
  if (!rounds || !form) return <div className="dash"><div className="card auto-prog__loading muted">기성을 불러오는 중입니다…</div></div>;
  return (
    <div className="dash bill">
      <div className="dash-head">
        <h1 className="dash-h1">기성내역</h1>
        <div className="bill-actions"><button type="button" className="btn btn--sm" onClick={() => navigate(`/project/${projectId}/schedule`)}>공정현황</button><button type="button" className="btn btn--sm" onClick={() => { setSetup((v) => !v); setMaking(false); }}>기성 설정</button>
          {canEdit && <button type="button" className="btn btn--sm btn--primary" disabled={!!draft} title={draft ? '작성 중인 회차를 먼저 마감해 주세요.' : undefined} onClick={() => { setMaking((v) => !v); setSetup(false); }}>새 회차</button>}</div>
      </div>
      {err && <p className="bill-err" role="alert">{err}</p>}
      {setup && <FormEditor form={form} contract={contract} canEdit={canEdit} busy={busy} onSave={(f, amount) => void store(f, amount)} onClose={() => setSetup(false)} />}
      {making && <NewRound form={form} rounds={rounds} onClose={() => setMaking(false)} onMake={async (input) => { const id = await createRound(projectId, input); await reload(); setMaking(false); go(id); }} />}

      <div className="bill-top">
        <section className="card bill-sum" aria-label="기성 요약">
          <div><span>도급액</span><b className="tabular">{contract ? formatAmount(contract) : '—'}{contract ? <small>원</small> : null}</b></div>
          <div><span>누적 기성(마감)</span><b className="tabular">{formatAmount(billed)}<small>원</small></b></div>
          <div><span>기성률</span><b className="tabular">{contract && last ? p2(billed / contract) : '—'}</b></div>
          <div><span>잔여 금액</span><b className="tabular">{contract ? formatAmount(Math.max(0, contract - billed)) : '—'}{contract ? <small>원</small> : null}</b></div>
        </section>
        {rounds.length > 0 && (
          <section className="card" aria-label="회차 목록">
            <div className="cde-table-wrap bill-table bill-rounds">
              <table className="cde-table">
                <thead><tr><th>회차</th><th>기준일</th><th>구분</th><th className="right">금회 기성</th><th className="right">누계</th><th className="right">기성률</th><th>상태</th></tr></thead>
                <tbody>{[...rounds].reverse().map((r) => (
                  <tr key={r.id} className={r.id === row?.id ? 'is-active' : undefined}>
                    <td><button type="button" className="cde-link" aria-current={r.id === row?.id || undefined} onClick={() => go(r.id)}>{roundName(form, r)}</button></td><td>{r.basis_date}</td><td>{KIND_LABEL[r.kind]}</td>
                    <td className="right">{r.grand ? n0(nowOf(r.grand)) : '—'}</td><td className="right">{r.grand ? n0(r.grand.cum) : '—'}</td><td className="right">{r.grand && contract ? p2(r.grand.cum / contract) : '—'}</td>
                    <td><span className={`bill-state is-${r.status}`}>{r.status === 'draft' ? '작성 중' : '마감'}</span></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            {done.length > 1 && <TrendChart height={150} format={(v) => formatAmount(v)} x="회차" data={done.map((r) => ({ 회차: roundName(form, r), 금회: r.grand ? nowOf(r.grand) : 0, 누계: r.grand?.cum ?? 0 }))} series={[{ key: '금회', color: 'var(--chart-1)', kind: 'bar' }, { key: '누계', color: 'var(--chart-2)' }]} />}
          </section>
        )}
      </div>

      {row ? <RoundEditor key={row.id} projectId={projectId} row={row} prevRow={rounds.filter((r) => r.seq < row.seq).at(-1) ?? null} form={form} contract={contract} canEdit={canEdit} bimReady={bimReady} isLast={rounds.at(-1)?.id === row.id}
        onForm={() => { setSetup(true); window.scrollTo({ top: 0, behavior: 'smooth' }); }} onDocs={(kind, keys) => void storeDocs(kind, keys)} onChanged={async (gone) => { await reload(); if (gone) go(null); }} />
        : !making && <section className="card"><EmptyState icon={<UiIcon name="clipboard" size={26} />} title="등록된 기성 회차가 없습니다" desc="공사일보와 공정표의 실적으로 금회 청구금액을 산정하고 제출 서류를 작성합니다. 「새 회차」로 시작하세요." /></section>}
    </div>
  );
}

function NewRound({ form, rounds, onMake, onClose }: { form: BillingForm; rounds: readonly RoundRow[]; onMake: (r: { phase: number; no: number; kind: RoundKind; basis_date: string }) => Promise<void>; onClose: () => void }) {
  const last = rounds.at(-1), multi = form.phases.length > 1, today = todayISO();
  const nextNo = (phase: number) => Math.max(0, ...rounds.filter((r) => r.phase === phase).map((r) => r.no)) + 1;
  const [phase, setPhase] = useState(last?.phase ?? form.phases.at(-1)!.no), [no, setNo] = useState(() => nextNo(last?.phase ?? form.phases.at(-1)!.no));
  const [kind, setKind] = useState<RoundKind>('simple'), [basis, setBasis] = useState(today), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const make = async () => {
    if (rounds.some((r) => r.phase === phase && r.no === no)) { setErr(`${roundName(form, { phase, no, kind: 'simple' })}는 이미 있습니다.`); return; }
    setBusy(true); setErr('');
    try { await onMake({ phase, no, kind, basis_date: basis }); } catch (e) { setErr(errMessage(e)); setBusy(false); }
  };
  return (
    <section className="card bill-new" aria-label="새 회차">
      <header className="auto-prog__head"><h3>새 회차</h3>{last && <span className="muted">전회 기준일 {last.basis_date}</span>}</header>
      <div className="bill-new__row">
        {multi && <label>차수<select value={phase} onChange={(e) => { const p = Number(e.target.value); setPhase(p); setNo(nextNo(p)); }}>{form.phases.map((p) => <option key={p.no} value={p.no}>제{p.no}차</option>)}</select></label>}
        <label>구분<select value={kind} onChange={(e) => setKind(e.target.value as RoundKind)}><option value="simple">약식</option><option value="formal">정식</option>{!last && <option value="opening">이월(기수령 기성)</option>}</select></label>
        <label>{kind === 'opening' ? '기성 수령 회차' : '회차'}<NumInput value={no} label="회차 번호" onCommit={(v) => setNo(Math.min(999, Math.max(1, Math.round(v ?? 1))))} /></label>
        <label>기준일<input type="date" value={basis} max={today} min={last?.basis_date} onChange={(e) => setBasis(e.target.value)} /></label>
        <button type="button" className="btn btn--primary" disabled={busy || !basis} onClick={() => void make()}>{busy ? '생성 중…' : '회차 생성'}</button><button type="button" className="btn" onClick={onClose}>취소</button>
      </div>
      <p className="muted bill-note">{kind === 'opening' ? '공사 중에 MIR 을 도입한 현장에서 사용합니다. 기준일까지 수령한 기성을 입력하고 마감하면 다음 회차의 「전회」가 됩니다.' : '기준일까지의 실적으로 산정합니다. 마감 전까지 기준일과 구분을 변경할 수 있습니다.'}</p>
      {err && <p className="bill-err" role="alert">{err}</p>}
    </section>
  );
}
