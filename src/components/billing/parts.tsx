import { useState } from 'react';
import { Link } from 'react-router-dom';
import { nowOf, phaseCumOf, rateOf, type Amt, type BillingForm, type RoundAct, type RoundEdits, type RoundItem, type RoundLine, type RoundResult } from '../../lib/billing/round';
import { groupRows } from '../../lib/billing/round';
import { baseCode, spanIdOf, spanRange } from '../../lib/sim45d/spans';

export const n0 = (v: number) => Math.round(v).toLocaleString('ko-KR');
export const nq = (v: number) => v.toLocaleString('ko-KR', { maximumFractionDigits: 4 });
export const p2 = (v: number) => `${(v * 100).toFixed(2)}%`;
/** 큰 금액 요약(억 단위). */
export const eok = (v: number) => (Math.abs(v) >= 1e8 ? `${(v / 1e8).toLocaleString('ko-KR', { maximumFractionDigits: 2 })}억` : Math.abs(v) >= 1e4 ? `${Math.round(v / 1e4).toLocaleString('ko-KR')}만` : n0(v));

/** 숫자 칸: 적는 동안은 글 그대로, 칸을 벗어나거나 Enter 에 반영. 비우면 null(자동 값으로). */
export function NumInput({ value, onCommit, label, disabled, className, placeholder }: { value: number | null; onCommit: (v: number | null) => void; label: string; disabled?: boolean; className?: string; placeholder?: string }) {
  const shown = value === null ? '' : nq(value);
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const s = draft.replace(/[,\s]/g, ''), n = Number(s);
    setDraft(null);
    if (s === '') { if (value !== null) onCommit(null); } else if (Number.isFinite(n) && n !== value) onCommit(n);
  };
  return <input inputMode="decimal" className={`bill-num${className ? ` ${className}` : ''}`} aria-label={label} disabled={disabled} placeholder={placeholder} value={draft ?? shown}
    onFocus={(e) => e.currentTarget.select()} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { setDraft(null); e.stopPropagation(); } }} />;
}

/** 고친 이유 — 칸을 벗어나면 저장. */
function Why({ value, onSave, label }: { value: string; onSave: (v: string) => void; label: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <input className="bill-why" aria-label={label} placeholder="고친 이유" maxLength={80} value={draft ?? value} onChange={(e) => setDraft(e.target.value)} onBlur={() => { if (draft !== null && draft !== value) onSave(draft.trim()); setDraft(null); }} />;
}

export interface TabProps { projectId: string; result: RoundResult; edits: RoundEdits; canEdit: boolean; onEdit: (next: RoundEdits) => void }
const without = <T,>(m: Record<string, T> | undefined, k: string) => { const { [k]: _drop, ...rest } = m ?? {}; return rest; };

const Seg = <K extends string>({ value, options, onPick, label }: { value: K; options: readonly (readonly [K, string])[]; onPick: (k: K) => void; label: string }) => (
  <span className="auto-prog__tabs" role="group" aria-label={label}>{options.map(([k, t]) => <button key={k} type="button" aria-pressed={value === k} onClick={() => onPick(k)}>{t}</button>)}</span>
);

type ActRow = { act: RoundAct; inGroup?: boolean } | { head: string; items: RoundAct[] };
/** 경간으로 나눈 작업(거더 거치·공동구)은 한 줄로 접어 둔다 — 누르면 경간마다. */
function foldSpans(acts: readonly RoundAct[], open: ReadonlySet<string>): ActRow[] {
  const keyOf = (a: RoundAct) => (spanIdOf(a.code) ? `${a.setup}|${baseCode(a.code)}` : null), by = new Map<string, RoundAct[]>(), out: ActRow[] = [];
  for (const a of acts) { const k = keyOf(a); if (k) (by.get(k) ?? by.set(k, []).get(k)!).push(a); }
  const seen = new Set<string>();
  for (const a of acts) {
    const k = keyOf(a), items = k ? by.get(k)! : [];
    if (!k || items.length < 3) { out.push({ act: a }); continue; }
    if (seen.has(k)) continue;
    seen.add(k); out.push({ head: k, items });
    if (open.has(k)) out.push(...items.map((x) => ({ act: x, inGroup: true })));
  }
  return out;
}

/** 1 실적: 작업마다 전회 % · 기록된 실적 % · 이번 회차까지 %. */
export function ActsTab({ projectId, result, edits, canEdit, onEdit }: TabProps) {
  const [show, setShow] = useState<'now' | 'done' | 'all'>('now'), [q, setQ] = useState(''), [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const word = q.trim().toLowerCase();
  const hot = (a: RoundAct) => a.pct !== a.prev || a.edited || a.unmeasured || a.held;
  const rows = result.acts.filter((a) => (word ? `${a.where} ${a.name} ${a.code}`.toLowerCase().includes(word) : show === 'all' || (show === 'done' ? a.pct > 0 || a.prev > 0 : hot(a))));
  const shown = foldSpans(rows, open);
  const set = (a: RoundAct, pct: number | null, why = a.why ?? '') => onEdit({ ...edits, acts: pct === null ? without(edits.acts, a.key) : { ...edits.acts, [a.key]: { pct: Math.min(100, Math.max(0, Math.round(pct * 100) / 100)), ...(why ? { why } : {}) } } });
  const count = { now: result.acts.filter(hot).length, done: result.acts.filter((a) => a.pct > 0 || a.prev > 0).length, all: result.acts.length };
  return (
    <>
      <div className="bill-bar">
        <Seg label="작업 보기" value={show} onPick={setShow} options={[['now', `이번 회차 ${count.now}`], ['done', `시작한 작업 ${count.done}`], ['all', `전체 ${count.all}`]] as const} />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="작업·구간 찾기" aria-label="작업 찾기" />
      </div>
      <p className="muted bill-note">「기록」은 공사일보·P6·모델에 적힌 실적입니다. 「이번까지」를 고치면 그 값으로 기성을 계산하고, 칸을 비우면 기록 값으로 돌아갑니다.</p>
      <div className="cde-table-wrap bill-table">
        <table className="cde-table">
          <thead><tr><th>작업</th><th className="right">배분 공사비</th><th className="right">전회</th><th className="right">기록</th><th className="right">이번까지</th><th className="right">금회 금액</th><th /></tr></thead>
          <tbody>
            {shown.slice(0, 300).map((r) => {
              if ('head' in r) {
                const amt = r.items.reduce((s, a) => s + a.amount, 0), part = (k: 'prev' | 'pct') => r.items.reduce((s, a) => s + (a.amount * a[k]) / 100, 0), full = r.items.filter((a) => a.pct >= 100).length, none = r.items.filter((a) => a.unmeasured && !a.edited).length;
                return (
                  <tr key={r.head} className="bill-fold">
                    <td><button type="button" aria-expanded={open.has(r.head)} onClick={() => setOpen((v) => { const n = new Set(v); if (!n.delete(r.head)) n.add(r.head); return n; })}>{open.has(r.head) ? '▾' : '▸'} {r.items[0].name.slice(0, -spanIdOf(r.items[0].code)!.length).trim()} {spanRange(r.items.map((a) => spanIdOf(a.code)!))}</button>
                      <span className="bill-where">{r.items[0].where} · {r.items.length}경간 중 완료 {full}</span>{none > 0 && <span className="bill-tag is-warn">진도율 없음 {none}</span>}</td>
                    <td className="right">{n0(amt)}</td><td className="right">{amt ? (part('prev') / amt * 100).toFixed(1) : 0}%</td><td className="right muted">—</td><td className="right">{amt ? (part('pct') / amt * 100).toFixed(1) : 0}%</td><td className="right">{n0(part('pct') - part('prev'))}</td><td />
                  </tr>
                );
              }
              const a = r.act;
              return (
              <tr key={a.key} className={[a.edited && 'is-edited', r.inGroup && 'bill-infold'].filter(Boolean).join(' ') || undefined}>
                <td><Link to={`/project/${projectId}/4d5d`} state={{ simFocus: { setup: a.setup, code: a.code } }} title="4D 공정표에서 이 작업 보기">{a.name}</Link><span className="bill-where">{a.where}</span>
                  {a.unmeasured && !a.edited && <span className="bill-tag is-warn">진도율 없음</span>}{a.held && <span className="bill-tag is-warn">기록이 전회보다 낮음</span>}</td>
                <td className="right">{n0(a.amount)}</td>
                <td className="right">{nq(a.prev)}%</td>
                <td className="right">{a.rec === null ? <span className="muted">—</span> : `${nq(a.rec)}%`}</td>
                <td className="right">{canEdit ? <span className="bill-pct"><NumInput value={a.pct} label={`${a.where} ${a.name} 이번 회차까지 %`} onCommit={(v) => set(a, v)} />%</span> : `${nq(a.pct)}%`}</td>
                <td className={`right${a.pct < a.prev ? ' auto-prog__behind' : ''}`}>{a.pct === a.prev ? <span className="muted">0</span> : n0((a.amount * (a.pct - a.prev)) / 100)}</td>
                <td className="nowrap">
                  {canEdit && a.edited && <><Why value={a.why ?? ''} label={`${a.name} 고친 이유`} onSave={(why) => set(a, a.pct, why)} /><button type="button" onClick={() => set(a, null)}>되돌리기</button></>}
                  {canEdit && !a.edited && a.pct > a.prev && <button type="button" onClick={() => set(a, a.prev, '이번 회차 제외')}>이번에 제외</button>}
                  {!canEdit && a.edited && <span className="bill-tag">고침{a.why ? `: ${a.why}` : ''}</span>}
                </td>
              </tr>
              );
            })}
            {!rows.length && <tr><td colSpan={7} className="muted">{word ? '찾은 작업이 없습니다.' : '이번 회차에 새로 기록된 실적이 없습니다. 공사일보에 진도율을 적거나 「전체」에서 직접 넣을 수 있습니다.'}</td></tr>}
          </tbody>
        </table>
      </div>
      {shown.length > 300 && <p className="muted bill-note">{shown.length.toLocaleString()}줄 중 300줄을 보여 줍니다. 찾기로 좁혀 주세요.</p>}
    </>
  );
}

/** 2 내역: 항목마다 계약·전회·이번까지 수량. 정산 수량이 다르면 여기서 고친다. */
export function LinesTab({ result, edits, canEdit, onEdit }: TabProps) {
  const [show, setShow] = useState<'now' | 'loose' | 'all'>('now'), [q, setQ] = useState('');
  const word = q.trim().toLowerCase(), loose = (l: RoundLine) => l.linked < 0.9999 && !l.gone;
  const pass = (l: RoundLine) => (word ? `${l.name} ${l.spec} ${l.group}`.toLowerCase().includes(word) : show === 'all' || (show === 'loose' ? loose(l) : l.ca !== l.pa || !!l.edited));
  const set = (l: RoundLine, qty: number | null, why = l.why ?? '') => onEdit({ ...edits, lines: qty === null ? without(edits.lines, l.key) : { ...edits.lines, [l.key]: { qty, ...(why ? { why } : {}) } } });
  const rows = result.lines.filter(pass), groups = groupRows(rows);
  const count = { now: result.lines.filter((l) => l.ca !== l.pa || l.edited).length, loose: result.lines.filter(loose).length };
  return (
    <>
      <div className="bill-bar">
        <Seg label="내역 보기" value={show} onPick={setShow} options={[['now', `이번 회차 ${count.now}`], ['loose', `공정과 안 이어짐 ${count.loose}`], ['all', `전체 ${result.lines.length}`]] as const} />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="품명·규격 찾기" aria-label="내역 찾기" />
      </div>
      <p className="muted bill-note">수량은 작업의 진도율을 내역 수량에 곱한 값이고, 금액은 수량 × 단가(원 미만 버림)입니다. 회·본·개처럼 낱개로 세는 단위는 다 된 개수만 올립니다. 실제 정산 수량이 다르면 「이번까지」를 고치세요.</p>
      <div className="cde-table-wrap bill-table">
        <table className="cde-table">
          <thead><tr><th>품명 · 규격</th><th>단위</th><th className="right">단가</th><th className="right">계약 수량</th><th className="right">전회</th><th className="right">이번까지</th><th className="right">금회 수량</th><th className="right">금회 금액</th><th /></tr></thead>
          {groups.map((g) => (
            <tbody key={`${g.section}|${g.group}`}>
              <tr className="bill-group"><td colSpan={7}>{g.section} › {g.group}</td><td className="right">{n0(nowOf(g))}</td><td /></tr>
              {rows.filter((l) => l.section === g.section && l.group === g.group).map((l) => (
                <tr key={l.key} className={l.edited ? 'is-edited' : undefined}>
                  <td>{l.name}{l.spec && <span className="bill-where">{l.spec}</span>}{l.gone && <span className="bill-tag is-warn">지금 내역에 없음</span>}{loose(l) && <span className="bill-tag is-warn">{l.linked ? `공정 연결 ${Math.round(l.linked * 100)}%` : '공정과 안 이어짐'}</span>}{l.held && <span className="bill-tag is-warn">전회 수량 유지</span>}</td>
                  <td>{l.unit}</td><td className="right">{n0(l.price)}</td><td className="right">{nq(l.qty)}</td><td className="right">{nq(l.pq)}</td>
                  <td className="right">{canEdit && !l.gone ? <NumInput value={l.cq} label={`${l.name} ${l.spec} 이번 회차까지 수량`} onCommit={(v) => set(l, v)} /> : nq(l.cq)}</td>
                  <td className="right">{nq(Math.round((l.cq - l.pq) * 1e4) / 1e4)}</td><td className={`right${l.ca < l.pa ? ' auto-prog__behind' : ''}`}>{n0(l.ca - l.pa)}</td>
                  <td className="nowrap">{canEdit && l.edited && <><Why value={l.why ?? ''} label={`${l.name} 고친 이유`} onSave={(why) => set(l, l.cq, why)} /><button type="button" onClick={() => set(l, null)}>되돌리기</button></>}{!canEdit && l.edited && <span className="bill-tag">정산{l.why ? `: ${l.why}` : ''}</span>}</td>
                </tr>
              ))}
            </tbody>
          ))}
          {!rows.length && <tbody><tr><td colSpan={9} className="muted">{result.lines.length ? '해당하는 내역이 없습니다.' : '수량분개가 없습니다. 공정·공사비(4D/5D)의 9단계에서 내역을 나눠 저장하면 여기에 나옵니다.'}</td></tr></tbody>}
        </table>
      </div>
    </>
  );
}

/** 3 집계: 공종 → 간접비 → 부가세 → 도급액. 실정산 항목은 금회 금액을 넣는다. */
export function SumTab({ result, edits, canEdit, onEdit, form, onForm }: TabProps & { form: BillingForm; onForm: () => void }) {
  const multi = form.phases.length > 1, r = result;
  const cells = (a: Amt) => (
    <>
      <td className="right">{n0(a.total)}</td>{multi && <td className="right">{n0(a.prev - a.phasePrev)}</td>}<td className="right">{n0(multi ? a.phasePrev : a.prev)}</td>
      <td className="right"><b>{n0(nowOf(a))}</b></td><td className="right">{n0(multi ? phaseCumOf(a) : a.cum)}</td>{multi && <td className="right">{n0(a.cum)}</td>}<td className="right">{a.total ? p2(rateOf(a)) : '—'}</td>
    </>
  );
  const item = (x: RoundItem) => (
    <tr key={x.id} className={edits.items?.[x.id] !== undefined ? 'is-edited' : undefined}>
      <td>{x.name} <span className={`bill-tag${x.how === 'rate' ? '' : ' is-hand'}`}>{x.how === 'rate' ? '공정률' : x.section === 'direct' ? '직접 입력' : '실정산'}</span>{x.adj ? <span className="bill-where">단수 조정 {x.adj.toLocaleString('ko-KR')}원 포함</span> : null}</td>
      {x.how === 'hand' && canEdit && x.id !== '_adj' ? (
        <>
          <td className="right">{n0(x.total)}</td>{multi && <td className="right">{n0(x.prev - x.phasePrev)}</td>}<td className="right">{n0(multi ? x.phasePrev : x.prev)}</td>
          <td className="right"><NumInput className="is-money" value={nowOf(x)} label={`${x.name} 금회 금액`} onCommit={(v) => onEdit({ ...edits, items: v === null ? without(edits.items, x.id) : { ...edits.items, [x.id]: x.prev + v } })} /></td>
          <td className="right">{n0(multi ? phaseCumOf(x) : x.cum)}</td>{multi && <td className="right">{n0(x.cum)}</td>}<td className="right">{x.total ? p2(rateOf(x)) : '—'}</td>
        </>
      ) : cells(x)}
    </tr>
  );
  const part = (s: string) => r.items.filter((x) => x.section === s);
  return (
    <>
      <div className="bill-bar"><p className="muted bill-note">「공정률」 항목은 직접공사비 기성률을 따라 자동으로 계산하고, 「실정산」 항목은 이번에 쓴 금액을 넣습니다.</p>{canEdit && <button type="button" className="btn btn--sm" onClick={onForm}>항목·도급 금액 정하기</button>}</div>
      <div className="cde-table-wrap bill-table">
        <table className="cde-table">
          <thead><tr><th>공종</th><th className="right">도급 금액</th>{multi && <th className="right">이전 차수까지</th>}<th className="right">{multi ? `제${r.phase}차 전회` : '전회까지'}</th><th className="right">금회</th><th className="right">{multi ? `제${r.phase}차 누계` : '누계'}</th>{multi && <th className="right">총누계</th>}<th className="right">기성률</th></tr></thead>
          <tbody>
            {groupRows(r.lines).map((g) => <tr key={`${g.section}|${g.group}`}><td>{g.group}<span className="bill-where">{g.section}</span></td>{cells(g)}</tr>)}
            {part('direct').map(item)}
            <tr className="bill-group"><td>직접공사비 계</td>{cells(r.direct)}</tr>
            {part('cost').map(item)}{part('over').map(item)}
            {!r.items.some((x) => x.section === 'cost' || x.section === 'over') && <tr><td colSpan={multi ? 8 : 6} className="muted">간접비·일반관리비·이윤을 아직 넣지 않았습니다.</td></tr>}
            <tr className="bill-group"><td>공사비 계(공급가액)</td>{cells(r.supply)}</tr>
            <tr><td>부가가치세({form.vat}%)</td>{cells(r.vat)}</tr>
            <tr className="bill-total"><td>도급액 계</td>{cells(r.grand)}</tr>
            {part('supplied').map(item)}
          </tbody>
        </table>
      </div>
      {r.claims.length > 0 && (
        <>
          <h4 className="bill-h4">도급사별 청구</h4>
          <div className="cde-table-wrap bill-table">
            <table className="cde-table">
              <thead><tr><th>계약상대자</th><th className="right">지분</th><th className="right">금회 기성</th><th className="right">받은 선금</th><th className="right">전회까지 정산</th><th className="right">금회 선금 정산</th><th className="right">청구 금액</th></tr></thead>
              <tbody>{r.claims.map((c, k) => (
                <tr key={k} className={edits.advance?.[k] !== undefined ? 'is-edited' : undefined}><td>{c.company || '(이름 없음)'}</td><td className="right">{c.share}%</td><td className="right">{n0(c.amount)}</td><td className="right">{n0(c.advance)}</td><td className="right">{n0(c.settledBefore)}</td>
                  <td className="right">{canEdit && c.advance > 0 ? <NumInput className="is-money" value={c.settled} label={`${c.company} 선금 정산액`} onCommit={(v) => onEdit({ ...edits, advance: v === null ? without(edits.advance, String(k)) : { ...edits.advance, [String(k)]: v } })} /> : n0(c.settled)}</td><td className="right"><b>{n0(c.claim)}</b></td></tr>
              ))}</tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
