import { Fragment, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { EmptyState } from '../components/EmptyState';
import { errMessage } from '../lib/errors';
import { useProjectRole } from '../auth/useProjectRole';
import { getProject } from '../lib/api';
import {
  addDailyLog,
  deleteDailyLog,
  formatDate,
  listDailyLogs,
  todayISO,
  updateDailyLog,
  type CrewLine,
  type DailyLog,
  type DailyLogInput,
  type EquipLine,
} from '../lib/dashboard';
import { Attachments } from '../components/Attachments';

type Form = {
  log_date: string;
  weather: string;
  content: string;
  crews: CrewLine[];
  equipments: EquipLine[];
  /** 상세 줄이 없을 때 직접 넣는 합계. */
  manpower: number;
  equipment: number;
};

const emptyForm = (date = todayISO()): Form => ({ log_date: date, weather: '', content: '', crews: [], equipments: [], manpower: 0, equipment: 0 });
const sumOf = (rows: { count: number }[]) => rows.reduce((t, r) => t + (Number(r.count) || 0), 0);
const cleanCrews = (rows: CrewLine[]) => rows.filter((r) => r.trade.trim() || r.company.trim() || r.count).map((r) => ({ trade: r.trade.trim(), company: r.company.trim(), count: Number(r.count) || 0 }));
const cleanEquips = (rows: EquipLine[]) => rows.filter((r) => r.name.trim() || r.spec.trim() || r.count).map((r) => ({ name: r.name.trim(), spec: r.spec.trim(), count: Number(r.count) || 0 }));

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

/** 일보 한 장을 A4 양식으로 새 창에 띄워 인쇄(→ PDF 저장)한다. */
function printLog(log: DailyLog, projectName: string) {
  const crews = log.crews ?? [], equips = log.equipments ?? [];
  const rows = (cells: string[][], cols: number) => cells.length
    ? cells.map((c) => `<tr>${c.map((v, i) => `<td${i === c.length - 1 ? ' class="n"' : ''}>${esc(v)}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${cols}" class="muted">—</td></tr>`;
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>공사일보 ${esc(log.log_date)}</title>
<style>
  @page { size: A4; margin: 16mm; }
  body { font-family: 'Pretendard', 'Malgun Gothic', sans-serif; color: #111; font-size: 12px; }
  h1 { text-align: center; font-size: 22px; letter-spacing: 8px; margin: 0 0 4px; }
  .sub { text-align: center; color: #555; margin-bottom: 14px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 12px; }
  th, td { border: 1px solid #444; padding: 5px 7px; vertical-align: top; }
  th { background: #f1f3f5; font-weight: 600; width: 16%; text-align: left; }
  thead th { text-align: center; width: auto; }
  td.n { text-align: right; white-space: nowrap; }
  .muted { color: #888; text-align: center; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .content { white-space: pre-wrap; min-height: 160px; }
  .sign { width: 40%; margin-left: auto; }
  .sign td { height: 46px; text-align: center; }
</style></head><body>
<h1>공 사 일 보</h1>
<div class="sub">${esc(projectName)}</div>
<table>
  <tr><th>일자</th><td>${esc(formatDate(log.log_date))}</td><th>날씨</th><td>${esc(log.weather || '—')}</td></tr>
  <tr><th>투입 인원</th><td>${log.manpower} 명</td><th>투입 장비</th><td>${log.equipment} 대</td></tr>
</table>
<div class="grid">
  <table><thead><tr><th>공종</th><th>업체</th><th>인원(명)</th></tr></thead><tbody>
    ${rows(crews.map((c) => [c.trade, c.company, String(c.count)]), 3)}
    <tr><th colspan="2">계</th><td class="n">${sumOf(crews) || log.manpower}</td></tr></tbody></table>
  <table><thead><tr><th>장비</th><th>규격</th><th>대수</th></tr></thead><tbody>
    ${rows(equips.map((e) => [e.name, e.spec, String(e.count)]), 3)}
    <tr><th colspan="2">계</th><td class="n">${sumOf(equips) || log.equipment}</td></tr></tbody></table>
</div>
<table><tr><th>작업 내용</th></tr><tr><td class="content">${esc(log.content || '')}</td></tr></table>
<table class="sign"><thead><tr><th>작성</th><th>검토</th><th>승인</th></tr></thead><tbody><tr><td></td><td></td><td></td></tr></tbody></table>
<script>window.onload = () => { window.print(); };</script>
</body></html>`;
  const w = window.open('', '_blank');
  if (!w) { window.alert('팝업이 막혀 인쇄 창을 열지 못했습니다. 이 사이트의 팝업을 허용해 주세요.'); return; }
  w.document.open();
  w.document.write(html);
  w.document.close();
}

/** 공사일보 — 일자별 인원(공종·업체)·장비·날씨·작업 내용·현장 사진. 합계는 사업개요 인력/장비 그림에 쓰인다. */
export function DailyLogs() {
  const { projectId = '' } = useParams();
  // 일보 등록·수정·삭제·첨부 = 실무자(editor) 이상. RLS(0023)와 일치.
  const { canEdit } = useProjectRole(projectId);
  const [logs, setLogs] = useState<DailyLog[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<Form>(() => emptyForm());
  const [projectName, setProjectName] = useState('');

  const refresh = () => listDailyLogs(projectId).then(setLogs).catch(() => setLogs([]));
  useEffect(() => {
    void refresh();
    void getProject(projectId).then((p) => setProjectName(p?.name ?? ''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const detailed = form.crews.length > 0 || form.equipments.length > 0;
  const totals = useMemo(() => ({
    manpower: form.crews.length ? sumOf(form.crews) : Number(form.manpower) || 0,
    equipment: form.equipments.length ? sumOf(form.equipments) : Number(form.equipment) || 0,
  }), [form]);
  const sameDay = !editingId ? logs.find((l) => l.log_date === form.log_date) : undefined;

  const input = (): DailyLogInput => ({
    log_date: form.log_date,
    manpower: totals.manpower,
    equipment: totals.equipment,
    weather: form.weather.trim() || undefined,
    content: form.content.trim() || undefined,
    crews: cleanCrews(form.crews),
    equipments: cleanEquips(form.equipments),
  });

  const onSave = async () => {
    if (!form.log_date || busy) return;
    if (sameDay && !window.confirm(`${formatDate(form.log_date)} 일보가 이미 있습니다. 하나 더 등록할까요? (고치려면 목록의 「수정」)`)) return;
    setBusy(true);
    try {
      if (editingId) await updateDailyLog(editingId, input());
      else await addDailyLog(projectId, input());
      setMsg(editingId ? `${formatDate(form.log_date)} 일보를 고쳤습니다.` : `${formatDate(form.log_date)} 일보를 등록했습니다.`);
      setEditingId(null);
      setForm(emptyForm());
      await refresh();
    } catch (e) {
      setMsg(`${editingId ? '수정' : '등록'} 실패: ${errMessage(e)}`);
    }
    setBusy(false);
  };

  const startEdit = (l: DailyLog) => {
    setEditingId(l.id);
    setForm({
      log_date: l.log_date, weather: l.weather ?? '', content: l.content ?? '',
      crews: (l.crews ?? []).map((c) => ({ ...c })), equipments: (l.equipments ?? []).map((e) => ({ ...e })),
      manpower: l.manpower, equipment: l.equipment,
    });
    setMsg('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const cancelEdit = () => { setEditingId(null); setForm(emptyForm()); };

  /** 고른 일자 바로 전 일보의 인원·장비 구성과 날씨를 불러온다(작업 내용은 비움). */
  const copyPrevious = () => {
    const prev = logs.filter((l) => l.log_date < form.log_date).sort((a, b) => b.log_date.localeCompare(a.log_date))[0];
    if (!prev) { setMsg('이 일자 전 일보가 없습니다.'); return; }
    setForm((f) => ({
      ...f,
      crews: (prev.crews ?? []).map((c) => ({ ...c })),
      equipments: (prev.equipments ?? []).map((e) => ({ ...e })),
      manpower: prev.manpower, equipment: prev.equipment,
    }));
    setMsg(`${formatDate(prev.log_date)} 일보의 인원·장비 구성을 불러왔습니다. 오늘 숫자로 고쳐 주세요.`);
  };

  const onDelete = async (l: DailyLog) => {
    if (!window.confirm(`${formatDate(l.log_date)} 일보를 삭제할까요? 첨부 사진도 함께 지워집니다.`)) return;
    try { await deleteDailyLog(l.id); await refresh(); if (editingId === l.id) cancelEdit(); }
    catch (e) { setMsg(`삭제 실패: ${errMessage(e)}`); }
  };

  const setCrew = (i: number, patch: Partial<CrewLine>) => setForm((f) => ({ ...f, crews: f.crews.map((c, k) => (k === i ? { ...c, ...patch } : c)) }));
  const setEquip = (i: number, patch: Partial<EquipLine>) => setForm((f) => ({ ...f, equipments: f.equipments.map((c, k) => (k === i ? { ...c, ...patch } : c)) }));

  return (
    <div className="dash">
      <div className="dash-head">
        <h1 className="dash-h1">공사일보</h1>
      </div>

      {!canEdit && <p className="muted dash-msg">읽기 전용입니다. 입력·수정은 실무자 이상만 가능합니다.</p>}
      {canEdit && (
      <section className={`card dash-edit daily-form${editingId ? ' is-editing' : ''}`}>
        <h3>{editingId ? `일보 수정 — ${formatDate(form.log_date)}` : '일보 등록'}</h3>
        <div className="dash-edit-row">
          <label>일자<input type="date" value={form.log_date} onChange={(e) => setForm({ ...form, log_date: e.target.value })} /></label>
          <label>날씨<input value={form.weather} placeholder="예: 맑음 3~12℃" onChange={(e) => setForm({ ...form, weather: e.target.value })} /></label>
          <label>투입 인원(명)
            <input type="number" min={0} value={form.crews.length ? totals.manpower : form.manpower} disabled={form.crews.length > 0}
              title={form.crews.length ? '아래 공종별 인원의 합' : undefined}
              onChange={(e) => setForm({ ...form, manpower: Number(e.target.value) })} />
          </label>
          <label>투입 장비(대)
            <input type="number" min={0} value={form.equipments.length ? totals.equipment : form.equipment} disabled={form.equipments.length > 0}
              title={form.equipments.length ? '아래 장비별 대수의 합' : undefined}
              onChange={(e) => setForm({ ...form, equipment: Number(e.target.value) })} />
          </label>
          {!editingId && <button type="button" className="btn btn--sm" onClick={copyPrevious} title="바로 전 일보의 인원·장비 구성을 불러옵니다">전날 구성 불러오기</button>}
        </div>

        <div className="daily-form__grid">
          <div className="daily-form__block">
            <div className="daily-form__h">
              <strong>공종·업체별 인원</strong>
              <span className="muted">계 {sumOf(form.crews)}명</span>
              <button type="button" className="btn btn--sm" onClick={() => setForm((f) => ({ ...f, crews: [...f.crews, { trade: '', company: '', count: 0 }] }))}>＋ 줄</button>
            </div>
            {form.crews.length === 0 ? <p className="muted daily-form__empty">줄을 더하면 공종·업체별로 적고, 합계가 투입 인원이 됩니다.</p> : (
              <table className="daily-form__table">
                <thead><tr><th>공종</th><th>업체</th><th className="right">인원</th><th /></tr></thead>
                <tbody>
                  {form.crews.map((c, i) => (
                    <tr key={i}>
                      <td><input value={c.trade} placeholder="예: 철근" aria-label={`인원 ${i + 1} 공종`} onChange={(e) => setCrew(i, { trade: e.target.value })} /></td>
                      <td><input value={c.company} placeholder="업체" aria-label={`인원 ${i + 1} 업체`} onChange={(e) => setCrew(i, { company: e.target.value })} /></td>
                      <td><input type="number" min={0} className="right" value={c.count} aria-label={`인원 ${i + 1} 인원`} onChange={(e) => setCrew(i, { count: Number(e.target.value) })} /></td>
                      <td><button type="button" className="ic-only" aria-label={`인원 ${i + 1} 줄 빼기`} onClick={() => setForm((f) => ({ ...f, crews: f.crews.filter((_, k) => k !== i) }))}>✕</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <div className="daily-form__block">
            <div className="daily-form__h">
              <strong>장비</strong>
              <span className="muted">계 {sumOf(form.equipments)}대</span>
              <button type="button" className="btn btn--sm" onClick={() => setForm((f) => ({ ...f, equipments: [...f.equipments, { name: '', spec: '', count: 0 }] }))}>＋ 줄</button>
            </div>
            {form.equipments.length === 0 ? <p className="muted daily-form__empty">줄을 더하면 장비·규격별로 적고, 합계가 투입 장비가 됩니다.</p> : (
              <table className="daily-form__table">
                <thead><tr><th>장비</th><th>규격</th><th className="right">대수</th><th /></tr></thead>
                <tbody>
                  {form.equipments.map((c, i) => (
                    <tr key={i}>
                      <td><input value={c.name} placeholder="예: 굴착기" aria-label={`장비 ${i + 1} 이름`} onChange={(e) => setEquip(i, { name: e.target.value })} /></td>
                      <td><input value={c.spec} placeholder="예: 0.8㎥" aria-label={`장비 ${i + 1} 규격`} onChange={(e) => setEquip(i, { spec: e.target.value })} /></td>
                      <td><input type="number" min={0} className="right" value={c.count} aria-label={`장비 ${i + 1} 대수`} onChange={(e) => setEquip(i, { count: Number(e.target.value) })} /></td>
                      <td><button type="button" className="ic-only" aria-label={`장비 ${i + 1} 줄 빼기`} onClick={() => setForm((f) => ({ ...f, equipments: f.equipments.filter((_, k) => k !== i) }))}>✕</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

        <label className="daily-form__content">작업 내용
          <textarea rows={4} value={form.content} placeholder={'금일 작업 내용 (줄마다 하나씩)\n예: P12 교각 코핑 철근 조립'} onChange={(e) => setForm({ ...form, content: e.target.value })} />
        </label>
        <div className="daily-form__actions">
          {sameDay && <span className="muted">이 일자 일보가 이미 있습니다 — 고치려면 목록의 「수정」.</span>}
          {editingId && <button type="button" className="btn" onClick={cancelEdit}>취소</button>}
          <button type="button" className="btn btn--primary" onClick={() => void onSave()} disabled={busy || !form.log_date}>
            {editingId ? '수정 저장' : '등록'}
          </button>
        </div>
        {detailed && <p className="muted daily-form__note">투입 인원·장비는 상세 줄의 합으로 저장됩니다(사업개요 그래프에 쓰임).</p>}
      </section>
      )}

      <section className="card">
        <div className="cde-table-wrap" style={{ padding: 0 }}>
          <table className="cde-table">
            <thead>
              <tr>
                <th>일자</th>
                <th className="right">인원</th>
                <th className="right">장비</th>
                <th>날씨</th>
                <th>작업 내용</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {logs.map((l) => (
                <Fragment key={l.id}>
                  <tr className={editingId === l.id ? 'is-active' : undefined}>
                    <td className="nowrap">{formatDate(l.log_date)}</td>
                    <td className="right">{l.manpower}</td>
                    <td className="right">{l.equipment}</td>
                    <td>{l.weather || '—'}</td>
                    <td className="daily-content">{l.content || '—'}</td>
                    <td className="right nowrap">
                      <button onClick={() => setOpenId(openId === l.id ? null : l.id)} aria-expanded={openId === l.id}>
                        {openId === l.id ? '상세 ▾' : '상세 ▸'}
                      </button>
                      <button onClick={() => printLog(l, projectName)} title="A4 양식으로 인쇄(PDF 로 저장 가능)">인쇄</button>
                      {canEdit && <button onClick={() => startEdit(l)}>수정</button>}
                      {canEdit && <button className="danger" onClick={() => void onDelete(l)}>삭제</button>}
                    </td>
                  </tr>
                  {openId === l.id && (
                    <tr className="issue-detail-row">
                      <td colSpan={6}>
                        <div className="daily-detail">
                          <div>
                            <strong>공종·업체별 인원</strong>
                            {(l.crews ?? []).length ? (
                              <table className="daily-form__table"><thead><tr><th>공종</th><th>업체</th><th className="right">인원</th></tr></thead>
                                <tbody>{(l.crews ?? []).map((c, i) => <tr key={i}><td>{c.trade}</td><td>{c.company}</td><td className="right">{c.count}</td></tr>)}</tbody></table>
                            ) : <p className="muted">상세 없음(합계 {l.manpower}명)</p>}
                          </div>
                          <div>
                            <strong>장비</strong>
                            {(l.equipments ?? []).length ? (
                              <table className="daily-form__table"><thead><tr><th>장비</th><th>규격</th><th className="right">대수</th></tr></thead>
                                <tbody>{(l.equipments ?? []).map((c, i) => <tr key={i}><td>{c.name}</td><td>{c.spec}</td><td className="right">{c.count}</td></tr>)}</tbody></table>
                            ) : <p className="muted">상세 없음(합계 {l.equipment}대)</p>}
                          </div>
                        </div>
                        <Attachments projectId={projectId} targetType="daily_log" targetId={l.id} canEdit={canEdit} label="현장 사진" />
                        {l.updated_at && <p className="muted daily-detail__meta">마지막 수정 {new Date(l.updated_at).toLocaleString('ko-KR')}</p>}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
              {logs.length === 0 && (
                <tr><td colSpan={6}><EmptyState compact icon="📝" title="등록된 일보가 없습니다" desc="공사일보를 등록하면 여기에 표시됩니다." /></td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {msg && <p className="muted dash-msg" role="status">{msg}</p>}
    </div>
  );
}
