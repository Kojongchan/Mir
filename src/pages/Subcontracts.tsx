import { Fragment, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { EmptyState } from '../components/EmptyState';
import { errMessage } from '../lib/errors';
import { useProjectRole } from '../auth/useProjectRole';
import {
  SUB_STATUS_LABEL,
  addSubPayment,
  createSubcontract,
  deleteSubPayment,
  deleteSubcontract,
  listSubPayments,
  listSubcontracts,
  updateSubcontract,
  type SubPayment,
  type SubStatus,
  type Subcontract,
} from '../lib/portal';
import { formatAmount, todayISO } from '../lib/dashboard';
import { Attachments } from '../components/Attachments';

const STATUSES: SubStatus[] = ['active', 'done', 'terminated'];

/** 하도급내역 — 협력사 계약/지급 현황. */
export function Subcontracts() {
  const { projectId = '' } = useParams();
  // 하도급 등록·삭제 = 실무자(editor) 이상. RLS(0023)와 일치.
  const { canEdit } = useProjectRole(projectId);
  const [rows, setRows] = useState<Subcontract[]>([]);
  const [payments, setPayments] = useState<SubPayment[]>([]);
  // 'new' = 새 협력사, 그 밖 = 고치는 하도급 id
  const [formFor, setFormFor] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const emptyForm = { company: '', trade: '', contract_amount: 0, paid_amount: 0, start_date: '', end_date: '', status: 'active' as SubStatus, note: '' };
  const [form, setForm] = useState(emptyForm);
  const [pay, setPay] = useState({ paid_on: todayISO(), amount: 0, note: '' });

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const refresh = async () => {
    const [r, p] = await Promise.all([
      listSubcontracts(projectId).catch(() => [] as Subcontract[]),
      listSubPayments(projectId).catch(() => [] as SubPayment[]),
    ]);
    setRows(r); setPayments(p);
  };
  const paysOf = (id: string) => payments.filter((p) => p.subcontract_id === id);
  const editingHasPays = !!formFor && formFor !== 'new' && paysOf(formFor).length > 0;

  const onSave = async () => {
    if (!form.company.trim()) {
      setMsg('협력사명을 입력하세요');
      return;
    }
    const input = {
      company: form.company.trim(),
      trade: form.trade || null,
      contract_amount: Number(form.contract_amount) || 0,
      paid_amount: Number(form.paid_amount) || 0,
      start_date: form.start_date || null,
      end_date: form.end_date || null,
      status: form.status,
      note: form.note || null,
    };
    try {
      if (formFor && formFor !== 'new') await updateSubcontract(formFor, input);
      else await createSubcontract(projectId, input);
      setMsg(formFor === 'new' ? '하도급을 등록했습니다.' : '하도급을 고쳤습니다.');
      setForm(emptyForm);
      setFormFor(null);
      await refresh();
    } catch (e) {
      setMsg(`${formFor === 'new' ? '등록' : '수정'} 실패: ${errMessage(e)}`);
    }
  };

  const startEdit = (r: Subcontract) => {
    setForm({
      company: r.company, trade: r.trade ?? '', contract_amount: Number(r.contract_amount), paid_amount: Number(r.paid_amount),
      start_date: r.start_date ?? '', end_date: r.end_date ?? '', status: r.status, note: r.note ?? '',
    });
    setFormFor(r.id);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const onDelete = async (r: Subcontract) => {
    if (!window.confirm(`「${r.company}」 하도급을 삭제할까요? 지급 이력·계약서 첨부도 함께 지워집니다.`)) return;
    try { await deleteSubcontract(r.id); await refresh(); }
    catch (e) { setMsg(`삭제 실패: ${errMessage(e)}`); }
  };

  const onAddPay = async (r: Subcontract) => {
    if (!pay.paid_on || !Number(pay.amount)) { setMsg('지급일과 금액을 넣으세요'); return; }
    try {
      // 이력이 처음이면 지금까지의 기지급액을 첫 줄로 남겨 합계가 줄지 않게.
      if (!paysOf(r.id).length && Number(r.paid_amount) > 0) await addSubPayment(projectId, r.id, { paid_on: r.start_date || pay.paid_on, amount: Number(r.paid_amount), note: '이력 입력 전 기지급액' });
      await addSubPayment(projectId, r.id, { paid_on: pay.paid_on, amount: Number(pay.amount), note: pay.note || null });
      setPay({ paid_on: todayISO(), amount: 0, note: '' });
      await refresh();
    } catch (e) { setMsg(`지급 추가 실패: ${errMessage(e)}`); }
  };
  const onDeletePay = async (p: SubPayment) => {
    if (!window.confirm(`${p.paid_on} 지급 ${formatAmount(p.amount)}원을 지울까요?`)) return;
    try { await deleteSubPayment(p); await refresh(); }
    catch (e) { setMsg(`지급 삭제 실패: ${errMessage(e)}`); }
  };

  const totalContract = rows.reduce((s, r) => s + Number(r.contract_amount), 0);
  const totalPaid = rows.reduce((s, r) => s + Number(r.paid_amount), 0);
  const paidRate = totalContract > 0 ? (totalPaid / totalContract) * 100 : 0;

  return (
    <div className="dash">
      <div className="dash-head">
        <h1 className="dash-h1">하도급내역</h1>
        {canEdit && <button className="primary" onClick={() => { setForm(emptyForm); setFormFor((f) => (f ? null : 'new')); }}>{formFor ? '취소' : '＋ 협력사 등록'}</button>}
      </div>

      <section className="dash-grid">
        <div className="card dash-stat"><h3>계약 합계</h3><div className="dash-stat-big" style={{ fontSize: 28 }}>{formatAmount(totalContract)}<small>원</small></div></div>
        <div className="card dash-stat"><h3>기지급 합계</h3><div className="dash-stat-big" style={{ fontSize: 28 }}>{formatAmount(totalPaid)}<small>원</small></div></div>
        <div className="card dash-stat"><h3>지급률</h3><div className="dash-stat-big" style={{ color: 'var(--accent)' }}>{paidRate.toFixed(1)}<small>%</small></div></div>
        <div className="card dash-stat"><h3>협력사 수</h3><div className="dash-stat-big">{rows.length}<small>개사</small></div></div>
      </section>

      {formFor && (
        <section className="card dash-edit" style={{ marginTop: 14 }}>
          <h3>{formFor === 'new' ? '협력사 등록' : `하도급 수정 — ${form.company}`}</h3>
          <div className="dash-edit-row">
            <label>협력사<input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} /></label>
            <label>공종<input value={form.trade} onChange={(e) => setForm({ ...form, trade: e.target.value })} /></label>
            <label>계약금액<input type="number" value={form.contract_amount} onChange={(e) => setForm({ ...form, contract_amount: Number(e.target.value) })} /></label>
            <label>기지급액<input type="number" value={form.paid_amount} disabled={editingHasPays}
              title={editingHasPays ? '지급 이력의 합계입니다(목록의 「상세」에서 지급을 더하거나 지우세요)' : undefined}
              onChange={(e) => setForm({ ...form, paid_amount: Number(e.target.value) })} /></label>
          </div>
          <div className="dash-edit-row">
            <label>시작<input type="date" value={form.start_date} onChange={(e) => setForm({ ...form, start_date: e.target.value })} /></label>
            <label>종료<input type="date" value={form.end_date} onChange={(e) => setForm({ ...form, end_date: e.target.value })} /></label>
            <label>상태
              <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as SubStatus })}>
                {STATUSES.map((s) => <option key={s} value={s}>{SUB_STATUS_LABEL[s]}</option>)}
              </select>
            </label>
            <label className="grow">비고<input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></label>
            <button className="primary" onClick={() => void onSave()}>{formFor === 'new' ? '등록' : '수정 저장'}</button>
          </div>
        </section>
      )}

      <section className="card" style={{ padding: 0, marginTop: 14 }}>
        <div className="cde-table-wrap" style={{ padding: 0 }}>
          <table className="cde-table">
            <thead>
              <tr>
                <th>협력사</th><th>공종</th><th className="right">계약금액</th><th className="right">기지급</th>
                <th className="right">지급률</th><th>기간</th><th>상태</th><th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const rate = Number(r.contract_amount) > 0 ? (Number(r.paid_amount) / Number(r.contract_amount)) * 100 : 0;
                const pays = paysOf(r.id);
                return (
                  <Fragment key={r.id}>
                  <tr>
                    <td>{r.company}</td>
                    <td>{r.trade || '—'}</td>
                    <td className="right">{formatAmount(Number(r.contract_amount))}</td>
                    <td className="right">{formatAmount(Number(r.paid_amount))}</td>
                    <td className="right">{rate.toFixed(0)}%</td>
                    <td className="nowrap muted">{r.start_date ?? '—'}~{r.end_date ?? ''}</td>
                    <td><span className={`issue-badge issue-${r.status === 'active' ? 'in_progress' : r.status === 'done' ? 'resolved' : 'closed'}`}>{SUB_STATUS_LABEL[r.status]}</span></td>
                    <td className="right nowrap">
                      <button onClick={() => setOpenId(openId === r.id ? null : r.id)} aria-expanded={openId === r.id}>{openId === r.id ? '상세 ▾' : '상세 ▸'}</button>
                      {canEdit && <button onClick={() => startEdit(r)}>수정</button>}
                      {canEdit && <button className="danger" onClick={() => void onDelete(r)}>삭제</button>}
                    </td>
                  </tr>
                  {openId === r.id && (
                    <tr className="issue-detail-row">
                      <td colSpan={8}>
                        <div className="sub-detail">
                          <div>
                            <strong>지급 이력</strong> <span className="muted">합계 {formatAmount(pays.reduce((t, p) => t + p.amount, 0) || Number(r.paid_amount))}원</span>
                            {pays.length ? (
                              <table className="daily-form__table">
                                <thead><tr><th>지급일</th><th className="right">금액(원)</th><th>비고</th><th /></tr></thead>
                                <tbody>
                                  {pays.map((p) => (
                                    <tr key={p.id}>
                                      <td className="nowrap">{p.paid_on}</td><td className="right">{formatAmount(p.amount)}</td><td>{p.note || ''}</td>
                                      <td>{canEdit && <button type="button" className="ic-only" aria-label={`${p.paid_on} 지급 삭제`} onClick={() => void onDeletePay(p)}>✕</button>}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            ) : <p className="muted">지급 이력이 없습니다{Number(r.paid_amount) ? `(기지급 ${formatAmount(Number(r.paid_amount))}원은 이력 없이 입력됨)` : ''}.</p>}
                            {canEdit && (
                              <div className="sub-detail__pay">
                                <input type="date" value={pay.paid_on} aria-label="지급일" onChange={(e) => setPay({ ...pay, paid_on: e.target.value })} />
                                <input type="number" min={0} value={pay.amount} aria-label="지급 금액(원)" placeholder="금액(원)" onChange={(e) => setPay({ ...pay, amount: Number(e.target.value) })} />
                                <input value={pay.note} aria-label="지급 비고" placeholder="비고(예: 3회 기성)" onChange={(e) => setPay({ ...pay, note: e.target.value })} />
                                <button type="button" className="btn btn--sm btn--primary" onClick={() => void onAddPay(r)}>지급 추가</button>
                              </div>
                            )}
                          </div>
                          <div>
                            {r.note && <p className="muted">비고: {r.note}</p>}
                            <Attachments projectId={projectId} targetType="subcontract" targetId={r.id} canEdit={canEdit} label="계약서·관련 문서" />
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
              {rows.length === 0 && <tr><td colSpan={8}><EmptyState compact icon="🏗" title="등록된 하도급이 없습니다" desc="하도급 내역을 등록하면 여기에 표시됩니다." /></td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {msg && <p className="muted dash-msg">{msg}</p>}
    </div>
  );
}
