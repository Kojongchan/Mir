import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { openBimView, startBimPick, takeBimPicked, type BimPaint } from '../../lib/bimView';
import { closeRound, deleteRound, getRoundImage, getRoundResult, loadBilling, logsBetween, reopenRound, roundEntries, saveRound, saveRoundView, type BillingLoad, type RoundRow } from '../../lib/billing/data';
import { rates } from '../../lib/billing/docs';
import { roundName, type DocKey } from '../../lib/billing/form';
import { KIND_LABEL, buildRound, nowOf, roundChecks, type BillingForm, type RoundCheck, type RoundEdits, type RoundKind, type RoundLog, type RoundResult } from '../../lib/billing/round';
import { todayISO } from '../../lib/dashboard';
import { confirmDialog } from '../../lib/dialogs';
import { errMessage } from '../../lib/errors';
import { BimViewCard } from '../model/BimViewCard';
import { DocsTab } from './DocsTab';
import { ActsTab, LinesTab, NumInput, SumTab, n0, p2 } from './parts';

type Tab = RoundCheck['tab'];
const TABS: readonly (readonly [Tab, string])[] = [['acts', '실적 확인'], ['lines', '내역 수량'], ['sum', '집계'], ['docs', '서류']];
/** 3D 기성 현황 색 — 서류의 막대 색과 같다. */
const COLORS = { now: [22, 163, 74], before: [100, 120, 155], rest: [214, 218, 225] } as const;

/** 회차 하나: 작성 중이면 볼 때마다 실적으로 다시 계산하고, 마감했으면 그때 남긴 결과를 그대로 보여 준다. */
export function RoundEditor({ projectId, row, prevRow, form, contract, canEdit, bimReady, isLast, onForm, onDocs, onChanged }: {
  projectId: string; row: RoundRow; prevRow: RoundRow | null; form: BillingForm; contract: number; canEdit: boolean; bimReady: boolean; isLast: boolean;
  onForm: () => void; onDocs: (kind: RoundKind, keys: DocKey[]) => void; onChanged: (gone?: boolean) => Promise<void>;
}) {
  const navigate = useNavigate(), location = useLocation();
  const draft = row.status === 'draft', editable = canEdit && draft;
  const [tab, setTab] = useState<Tab>(() => (row.status === 'draft' ? 'acts' : 'docs'));
  const [edits, setEdits] = useState<RoundEdits>(row.edits ?? {});
  const [saving, setSaving] = useState<'saved' | 'dirty' | 'saving' | 'error'>('saved');
  const [load, setLoad] = useState<{ base: BillingLoad; prev: RoundResult | null; logs: RoundLog[]; of: string } | null>(null);
  const [closed, setClosed] = useState<RoundResult | null>(null);
  const [image, setImage] = useState<string | null>(null);
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false);

  // 읽기: 작성 중이면 앞 회차 결과 + 기준일까지의 실적, 마감했으면 남긴 결과만.
  const key = `${row.id}|${row.status}|${row.basis_date}`;
  useEffect(() => {
    let live = true;
    setErr('');
    const run = async () => {
      if (row.status === 'closed') { const r = await getRoundResult(row.id); if (live) setClosed(r); return; }
      const [base, prev] = await Promise.all([loadBilling(projectId, row.basis_date), prevRow ? getRoundResult(prevRow.id) : Promise.resolve(null)]);
      const logs = await logsBetween(projectId, prev?.basis ?? null, row.basis_date);
      if (live) setLoad({ base, prev, logs, of: key });
    };
    run().catch((e) => { if (live) setErr(`기성 자료를 읽지 못했습니다: ${errMessage(e)}`); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key 가 회차·상태·기준일을 담는다
  }, [key, projectId, prevRow?.id]);

  const live = draft && load?.of === key ? load : null;
  const result = useMemo(() => (draft
    ? live && buildRound({ targets: live.base.targets, form, phase: row.phase, no: row.no, kind: row.kind, basis: row.basis_date, prev: live.prev, edits })
    : closed), [draft, live, closed, form, row.phase, row.no, row.kind, row.basis_date, edits]);
  const usedForm = useMemo(() => (draft || !result?.form ? form : { ...result.form, docs: form.docs }), [draft, result, form]);
  const usedContract = draft ? contract : result?.contract ?? contract, logs = draft ? live?.logs : result?.logs;
  const checks = useMemo(() => (draft && live && result ? roundChecks(result, { contract, today: todayISO(), logs: live.logs.length, waiting: live.base.waiting, modelFailed: live.base.modelFailed, form, unmatched: live.base.unmatched, qtyTodo: live.base.qtyTodo }) : []), [draft, live, result, contract, form]);

  // 저장: 잠깐 멈추면 자동으로. 화면을 떠나거나 마감·3D 로 갈 때는 바로.
  const pending = useRef<RoundEdits | null>(null), timer = useRef(0);
  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    const next = pending.current;
    if (!next) return;
    pending.current = null; setSaving('saving');
    try { await saveRound(row.id, { edits: next }); setSaving(pending.current ? 'dirty' : 'saved'); setErr(''); } catch (e) { pending.current ??= next; setSaving('error'); setErr(`저장하지 못했습니다: ${errMessage(e)}`); throw e; }
  }, [row.id]);
  const onEdit = (next: RoundEdits) => {
    setEdits(next); pending.current = next; setSaving('dirty');
    window.clearTimeout(timer.current); timer.current = window.setTimeout(() => { flush().catch(() => { /* 화면에 알림 */ }); }, 800);
  };
  useEffect(() => () => { flush().catch(() => { /* 떠난 뒤 */ }); }, [flush]);

  // 3D 기성 현황(D44): 통합모델에서 고른 화면을 받아 이 회차에 둔다. 권한은 화면보다 늦게 읽히므로, 쓸 수 있게 된 뒤에 받는다(먼저 받으면 버려진다).
  useEffect(() => {
    let alive = true;
    const picked = editable ? takeBimPicked('billing_round', row.id) : null;
    void (async () => {
      if (picked) { await saveRoundView(row.id, picked.view, picked.image); if (alive) setTab('docs'); await onChanged(); }
      const img = await getRoundImage(row.id);
      if (alive) setImage(img);
    })().catch((e) => { if (alive) setErr(`3D 화면을 저장하거나 읽지 못했습니다: ${errMessage(e)}`); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 회차가 바뀌거나 쓸 수 있게 될 때만
  }, [row.id, editable]);

  const paintOf = async (): Promise<{ paint: BimPaint[]; now: string[] }> => {
    const e = await roundEntries(projectId, result!.acts);
    return { now: e.now, paint: [{ label: '금회', rgb: [...COLORS.now], entries: e.now, focus: true }, { label: '전회까지', rgb: [...COLORS.before], entries: e.before }, { label: '잔여', rgb: [...COLORS.rest], entries: e.rest }] };
  };
  const act = async (label: string, run: () => Promise<void>) => { setBusy(true); setErr(''); try { await run(); } catch (e) { setErr(`${label}: ${errMessage(e)}`); } finally { setBusy(false); } };
  const name = roundName(usedForm, row);
  const pick = () => act('3D 화면을 열지 못했습니다', async () => {
    await flush();
    const { paint, now } = await paintOf();
    startBimPick(navigate, projectId, { kind: 'billing_round', id: row.id, title: `${name} 기성`, purpose: '기성 현황도', returnTo: `${location.pathname}?round=${row.id}`,
      ...(now.length ? { locate: { text: '', hazards: [], entries: now, label: `${name} 금회 기성` } } : {}), paint });
  });
  const show = () => act('3D 화면을 열지 못했습니다', async () => { const { paint } = await paintOf(); openBimView(navigate, projectId, { ...row.view!, paint }); });

  const close = () => act('마감하지 못했습니다', async () => {
    if (!result || !live) return;
    const warn = checks.filter((c) => c.level === 'warn').length;
    if (!(await confirmDialog(`${name} · 기준일 ${row.basis_date}\n금회 기성 ${n0(nowOf(result.grand))}원으로 마감합니다.${warn ? `\n\n확인 필요 항목이 ${warn}건 있습니다.` : ''}\n\n마감 후에는 금액과 수량을 수정할 수 없으며, 공사일보를 수정해도 이 회차에는 반영되지 않습니다. 마지막 회차는 마감을 해제할 수 있습니다.`, { title: '회차 마감', confirmLabel: '마감' }))) return;
    window.clearTimeout(timer.current); pending.current = null;
    await closeRound(row.id, edits, { ...result, form, logs: live.logs, contract });
    setTab('docs'); await onChanged();
  });
  const reopen = () => act('마감을 해제하지 못했습니다', async () => {
    if (!(await confirmDialog(`${name}의 마감을 해제하고 현재 실적으로 재계산합니다. 마감 금액이 변경될 수 있으며, 마감 해제 이력은 기록됩니다.`, { title: '마감 해제', confirmLabel: '마감 해제', danger: true }))) return;
    await reopenRound(row.id); setClosed(null); setTab('acts'); await onChanged();
  });
  const remove = () => act('삭제하지 못했습니다', async () => {
    if (!(await confirmDialog(`작성 중인 ${name}을 삭제합니다. 수정한 값도 함께 삭제됩니다.`, { title: '회차 삭제', confirmLabel: '삭제', danger: true }))) return;
    window.clearTimeout(timer.current); pending.current = null; await deleteRound(row.id); await onChanged(true);
  });
  const change = (patch: { basis_date?: string; kind?: RoundKind; no?: number }) => act('변경하지 못했습니다', async () => { await flush(); await saveRound(row.id, patch); await onChanged(); });

  const q = result && rates(result, usedForm, usedContract), stop = checks.some((c) => c.level === 'stop');
  const props = result && { projectId, result, edits, canEdit: editable, onEdit };
  return (
    <section className="bill-round" aria-label={`${name} 기성`}>
      <header className="card bill-round__head">
        <div className="bill-round__title"><h2>{name}</h2><span className={`bill-state is-${row.status}`}>{draft ? '작성 중' : '마감'}</span>
          {editable && <span className="muted" role="status">{{ saved: '저장됨', dirty: '저장 대기 중…', saving: '저장 중…', error: '저장 실패' }[saving]}</span>}</div>
        <div className="bill-round__set">
          <label>기준일<input type="date" value={row.basis_date} max={todayISO()} disabled={!editable || busy} onChange={(e) => { if (e.target.value) void change({ basis_date: e.target.value }); }} /></label>
          {row.kind !== 'opening' && <label>구분<select value={row.kind} disabled={!editable || busy} onChange={(e) => void change({ kind: e.target.value as RoundKind })}><option value="simple">약식</option><option value="formal">정식</option></select></label>}
          <label>회차<NumInput value={row.no} label="회차 번호" disabled={!editable || busy} onCommit={(v) => { if (v && v >= 1) void change({ no: Math.min(999, Math.round(v)) }); }} /></label>
        </div>
        <div className="spacer" />
        {editable && <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => void remove()}>삭제</button>}
        {canEdit && !draft && isLast && <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void reopen()}>마감 해제</button>}
        {editable && <button type="button" className="btn btn--primary" disabled={busy || !result || stop} title={stop ? '「마감 전 확인」의 적색 항목을 먼저 해결하세요.' : undefined} onClick={() => void close()}>마감하기</button>}
      </header>
      {err && <p className="bill-err" role="alert">{err}</p>}
      {!result ? <div className="card auto-prog__loading muted">{err ? '' : draft ? '기준일까지의 실적을 집계하는 중입니다…' : '마감한 회차를 여는 중입니다…'}</div> : (
        <>
          <div className="bill-kpis card">
            <div><span>금회 기성(부가세 포함)</span><b className="tabular">{n0(nowOf(result.grand))}<small>원</small></b></div>
            <div><span>누계</span><b className="tabular">{n0(result.grand.cum)}<small>원</small></b></div>
            <div><span>기성률</span><b className="tabular">{p2(q!.cum)}</b><em>금회 {p2(q!.now)}{q!.multi ? ` · 전체 ${p2(q!.all)}` : ''}</em></div>
            <div><span>직접공사비 기성률</span><b className="tabular">{result.direct.total ? p2(result.direct.cum / result.direct.total) : '—'}</b><em>계획 공정률 {p2(result.planned)}</em></div>
          </div>
          <div className="bill-body">
            <div className="card bill-main">
              <nav className="tbm-tabs" role="tablist" aria-label="기성 단계">
                {TABS.map(([k, t], i) => { const bad = checks.filter((c) => c.tab === k && c.level !== 'info').length; return (
                  <button key={k} type="button" role="tab" aria-selected={tab === k} className={`tbm-tab${tab === k ? ' is-on' : ''}`} onClick={() => setTab(k)}><span className="tbm-tab__no">{i + 1}</span><span className="tbm-tab__label">{t}</span>{bad > 0 && <span className="tbm-tab__badge is-warn">확인 {bad}</span>}</button>); })}
              </nav>
              {tab === 'acts' && <ActsTab {...props!} />}
              {tab === 'lines' && <LinesTab {...props!} />}
              {tab === 'sum' && <SumTab {...props!} form={usedForm} onForm={() => { flush().then(onForm).catch(() => { /* 알림 있음 */ }); }} />}
              {tab === 'docs' && <DocsTab result={result} form={usedForm} edits={edits} logs={logs ?? []} contract={usedContract} image={image} place={row.view?.place} draft={draft} canEdit={canEdit} onEdit={onEdit} onDocs={(keys) => onDocs(row.kind, keys)} />}
            </div>
            <aside className="bill-side">
              {draft && (
                <section className="card" aria-label="마감 전 확인"><h3>마감 전 확인</h3>
                  {checks.length ? <ul className="bill-checks">{checks.map((c, i) => <li key={i} className={`is-${c.level}`}><button type="button" onClick={() => setTab(c.tab)}>{c.text}</button></li>)}</ul> : <p className="muted">확인이 필요한 사항이 없습니다.</p>}
                </section>
              )}
              <BimViewCard title="기성 현황도 (BIM)" purpose="기성 현황도" view={row.view} image={image} canEdit={editable} ready={bimReady} hint="금회 기성 부재를 3D 모델에 색상으로 표시하고, 해당 화면을 제출 서류의 기성 현황도로 사용합니다." pickLabel="3D 현황도 작성"
                onPick={() => void pick()} onShow={() => void show()} onClear={() => void act('삭제하지 못했습니다', async () => { await saveRoundView(row.id, null, null); setImage(null); await onChanged(); })} />
              <section className="card" aria-label="근거"><h3>근거</h3>
                <dl className="bill-facts">
                  <dt>전회</dt><dd>{result.from ? `${result.from} 기준` : '없음(첫 회차)'}</dd>
                  {result.sources.map((s) => <div key={s.setup}><dt>{s.name}</dt><dd>{s.source}</dd></div>)}
                  <dt>공사일보</dt><dd>{logs?.length ?? 0}건</dd><dt>구분</dt><dd>{KIND_LABEL[row.kind]}</dd>
                </dl>
                {row.history.length > 0 && <ul className="bill-history">{row.history.map((h, i) => <li key={i}>{new Date(h.at).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })} {h.name} · {h.action === 'close' ? '마감' : '마감 해제'}</li>)}</ul>}
              </section>
            </aside>
          </div>
        </>
      )}
    </section>
  );
}
