import { useEffect, useMemo, useState } from 'react';
import { EmptyState } from '../EmptyState';
import { UiIcon } from '../icons/UiIcon';
import { exportGridXlsx, type GridColumn } from './DataGrid';
import { checkSummary, isOff, STATE_LABEL, stateOf, VERDICT_LABEL, VERDICT_TODO, VERDICTS, type CheckRow, type CheckState, type QtyCheck, type QtyPart, type QtyVerdict } from '../../lib/sim45d/qtyCheck';

/** 단계 시트(Sim45dSetup)가 넘기는 것: 개소마다 맞댄 줄과 저장된 판정. */
export interface QtyCheckSource {
  target: string;
  rows: CheckRow[];
  saved: Readonly<Record<string, QtyCheck>>;
  canEdit: boolean;
  save: (key: string, verdict: { verdict: QtyVerdict; note: string } | null) => Promise<void>;
}

const TOL_KEY = 'mir.sim45d.qtyTol';
const TOLS = [0.01, 0.03, 0.05];
type Show = 'todo' | 'done' | 'all';
const num = (v: number | null, unit: string) => (v === null ? '—' : v.toLocaleString('ko-KR', { maximumFractionDigits: unit === '본' ? 1 : 2 }));
const pct = (r: CheckRow) => (r.diff === null ? (r.model === null ? '' : '산출서에 없음') : `${r.diff > 0 ? '+' : ''}${(r.diff * 100).toFixed(1)}%`);
const TODO: ReadonlySet<CheckState> = new Set(['open', 'hold', 'stale']);

/** 무엇을 더한 수량인가. */
function Parts({ title, list, unit }: { title: string; list: readonly QtyPart[]; unit: string }) {
  return <section><h6>{title} 수량 내역</h6>{list.length ? <ul>{list.map((p) => <li key={p.name}><span title={p.name}>{p.name}{p.count && p.count > 1 && unit !== '본' ? ` ${p.count}개` : ''}</span><b>{num(p.qty, unit)}</b></li>)}</ul> : <p className="muted">없음</p>}</section>;
}

/**
 * 산출서와 비교 — 교각·교대·경간마다 산출서 수량과 모델 수량을 나란히 두고, 차이가 난 곳을 사람이 판정한다.
 * 줄을 누르면 3D 에서 그 부재로 간다. 공사비는 바뀌지 않는다(근거는 내역서·산출서) — 판정은 무엇을 고쳐야 하는지의 기록.
 */
export function QtyCheckPanel({ src, onShow }: { src: QtyCheckSource | null; onShow: (codes: string[]) => void }) {
  const [tol, setTol] = useState(() => { try { const v = Number(localStorage.getItem(TOL_KEY)); return TOLS.includes(v) ? v : 0.03; } catch { return 0.03; } });
  const [show, setShow] = useState<Show>('todo');
  const [key, setKey] = useState<string | null>(null);
  const [note, setNote] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const rows = src?.rows, saved = src?.saved;
  const sum = useMemo(() => checkSummary(rows ?? [], saved, tol), [rows, saved, tol]);
  const list = useMemo(() => (rows ?? []).map((r) => ({ r, s: stateOf(r, saved?.[r.key], tol), c: saved?.[r.key] }))
    .filter(({ s, c }) => (show === 'all' ? true : show === 'todo' ? TODO.has(s) : !!c)), [rows, saved, tol, show]);
  const cur = rows?.find((r) => r.key === key) ?? null, curSaved = key ? saved?.[key] : undefined;
  useEffect(() => { setNote(curSaved?.note ?? ''); setErr(''); }, [key, curSaved?.note]);

  if (!src) return <p className="muted sim-qty__wait">공정표를 열고 9단계에서 수량분개를 저장하면 모델 수량과 비교하여 표시합니다.</p>;
  if (!src.rows.length) return <EmptyState compact icon={<UiIcon name="ruler" size={28} />} title="비교할 수량이 없습니다" desc="6단계에서 모델을 공정표 작업에 연결하면 교각·경간마다 비교합니다." />;

  const pick = (r: CheckRow) => { setKey(r.key); onShow(r.codes); };
  const judge = async (verdict: QtyVerdict | null) => {
    if (!cur) return;
    setBusy(true); setErr('');
    try { await src.save(cur.key, verdict ? { verdict, note: note.trim() } : null); } catch (e) { setErr(`저장하지 못했습니다: ${e instanceof Error ? e.message : String(e)}`); } finally { setBusy(false); }
  };
  const columns: GridColumn<CheckRow>[] = [
    { key: 'place', label: '위치', width: 90, value: (r) => r.place }, { key: 'part', label: '부위', width: 90, value: (r) => r.part }, { key: 'item', label: '항목', width: 90, value: (r) => r.item }, { key: 'unit', label: '단위', width: 90, value: (r) => r.unit },
    { key: 'design', label: '산출서', width: 90, kind: 'num', value: (r) => r.design }, { key: 'model', label: '모델', width: 90, kind: 'num', value: (r) => r.model }, { key: 'diff', label: '차이', width: 90, kind: 'pct', value: (r) => r.diff },
    { key: 'state', label: '상태', width: 90, value: (r) => STATE_LABEL[stateOf(r, src.saved[r.key], tol)] }, { key: 'verdict', label: '판정', width: 90, value: (r) => { const c = src.saved[r.key]; return c ? VERDICT_LABEL[c.verdict] : ''; } },
    { key: 'todo', label: '조치사항', width: 90, value: (r) => { const c = src.saved[r.key]; return c ? VERDICT_TODO[c.verdict] : ''; } }, { key: 'memo', label: '메모', width: 90, value: (r) => src.saved[r.key]?.note ?? '' },
    { key: 'by', label: '확인자', width: 90, value: (r) => src.saved[r.key]?.by ?? '' }, { key: 'at', label: '확인일', width: 90, value: (r) => src.saved[r.key]?.at.slice(0, 10) ?? '' }, { key: 'note', label: '비고', width: 90, value: (r) => r.note },
    { key: 'sheetParts', label: '산출서 수량', width: 90, value: (r) => r.sheetParts.map((p) => `${p.name} ${num(p.qty, r.unit)}`).join(', ') }, { key: 'modelParts', label: '모델 수량', width: 90, value: (r) => r.modelParts.map((p) => `${p.name} ${num(p.qty, r.unit)}`).join(', ') },
  ];
  return (
    <div className="qchk">
      <div className="qchk__bar">
        <span className="qchk__sum"><b>{sum.off}</b>개소 불일치{sum.off > 0 && <> · {sum.todo ? <strong className="qchk__left">{sum.todo}개소 확인 필요</strong> : '모두 확인함'}</>}<span className="muted"> · 비교 {sum.total}개소{sum.nomodel ? ` · 모델 수량 없음 ${sum.nomodel}개소` : ''}</span></span>
        <span className="mir-seg" role="group" aria-label="표시 항목">
          {([['todo', '확인 필요'], ['done', '판정 완료'], ['all', '전체']] as [Show, string][]).map(([k, label]) => <button key={k} type="button" className={`btn btn--sm${show === k ? ' btn--primary' : ''}`} aria-pressed={show === k} onClick={() => setShow(k)}>{label}</button>)}
        </span>
        <label className="qchk__tol">허용 오차
          <select value={tol} onChange={(e) => { const v = Number(e.target.value); setTol(v); try { localStorage.setItem(TOL_KEY, String(v)); } catch { /* 비공개 창 */ } }}>{TOLS.map((t) => <option key={t} value={t}>±{t * 100}%</option>)}</select>
        </label>
        <button type="button" className="btn btn--sm" onClick={() => void exportGridXlsx(`수량비교_${src.target.replace(/[\\/:*?"<>|\s]+/g, '_')}.xlsx`, '산출서와 모델', columns, src.rows)}><UiIcon name="download" size={14} /> 엑셀</button>
      </div>
      <div className="qchk__body">
        <div className="qchk__list">
          {list.length === 0 ? <p className="muted qchk__none">{show === 'todo' ? `±${tol * 100}%를 초과하는 개소가 없거나 모두 판정했습니다.` : show === 'done' ? '판정 완료 항목이 없습니다.' : '비교할 항목이 없습니다.'}</p> : (
            <table className="sim-table">
              <thead><tr><th>위치</th><th>부위 · 항목</th><th className="num">산출서</th><th className="num">모델</th><th className="num">차이</th><th>상태</th></tr></thead>
              <tbody>{list.map(({ r, s, c }) => (
                <tr key={r.key} className={r.key === key ? 'is-selected' : ''} onClick={() => pick(r)}>
                  <td><button type="button" className="qchk__place" aria-pressed={r.key === key}>{r.place}</button></td><td>{r.part} · {r.item}</td>
                  <td className="num">{num(r.design, r.unit)} {r.unit}</td><td className="num">{num(r.model, r.unit)}{r.model !== null ? ` ${r.unit}` : ''}</td>
                  <td className={`num${isOff(r, tol) ? ' sim-bad' : ' muted'}`}>{pct(r)}</td>
                  <td><span className={`qchk__state is-${s}`}>{c && s === 'checked' ? VERDICT_LABEL[c.verdict] : STATE_LABEL[s]}</span></td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </div>
        <aside className="qchk__side" aria-label="판정">
          {!cur ? <p className="muted">행을 클릭하면 3D에서 해당 부재로 이동하며, 여기서 판정합니다.</p> : (
            <>
              <h5>{cur.place} {cur.part} · {cur.item}</h5>
              <dl className="qchk__pair">
                <div><dt>산출서{cur.page ? ` (${cur.page}쪽)` : ''}</dt><dd>{num(cur.design, cur.unit)} <small>{cur.unit}</small></dd></div>
                <div><dt>모델 (부재 {cur.objects}개)</dt><dd>{num(cur.model, cur.unit)} <small>{cur.model !== null ? cur.unit : ''}</small></dd></div>
                <div><dt>차이</dt><dd className={isOff(cur, tol) ? 'sim-bad' : ''}>{pct(cur) || '—'}</dd></div>
              </dl>
              {(cur.sheetParts.length > 0 || cur.modelParts.length > 0) && (
                <div className="qchk__parts"><Parts title="산출서" list={cur.sheetParts} unit={cur.unit} /><Parts title="모델" list={cur.modelParts} unit={cur.unit} /></div>
              )}
              {cur.note && <p className="muted">{cur.note}</p>}
              {stateOf(cur, curSaved, tol) === 'stale' && curSaved && <p className="sim-error">판정 후 값이 변경되었습니다(판정 당시 산출서 {num(curSaved.design, cur.unit)} · 모델 {num(curSaved.model, cur.unit)}).</p>}
              <textarea rows={1} value={note} disabled={!src.canEdit || busy} onChange={(e) => setNote(e.target.value)} placeholder="확인한 내용 (예: 도면 확인, 모델에 기둥 누락)" aria-label="확인한 내용" />
              <div className="qchk__verdicts" role="group" aria-label="판정">
                {VERDICTS.map((v) => (
                  <button key={v} type="button" className={`btn btn--sm${curSaved?.verdict === v ? ' btn--primary' : ''}`} aria-pressed={curSaved?.verdict === v} disabled={!src.canEdit || busy} onClick={() => void judge(v)}>{VERDICT_LABEL[v]}{VERDICT_TODO[v] && <small>{VERDICT_TODO[v]}</small>}</button>
                ))}
              </div>
              {curSaved && <p className="muted">{curSaved.by} · {curSaved.at.slice(0, 10).replace(/-/g, '.')} · {VERDICT_LABEL[curSaved.verdict]} {src.canEdit && <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => void judge(null)}>판정 삭제</button>}</p>}
              {err && <p className="sim-error" role="alert">{err}</p>}
            </>
          )}
        </aside>
      </div>
      <p className="muted sim-qty__note">판정은 기록입니다. 공사비와 기성은 내역서·산출서 수량으로 계산하고 변경되지 않습니다.</p>
    </div>
  );
}
