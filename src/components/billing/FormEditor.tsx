import { useState } from 'react';
import { COMMON_ITEMS, parsePaste } from '../../lib/billing/form';
import { SECTION_LABEL, type BillingForm, type CostItem, type CostSection, type Partner, type Phase } from '../../lib/billing/round';
import { NumInput, n0 } from './parts';

const newId = () => Math.random().toString(36).slice(2, 10);
const UNITS = [[0, '맞추지 않음'], [1000, '천원 단위'], [10000, '만원 단위'], [100000, '십만원 단위'], [1000000, '백만원 단위']] as const;

/** 기성 설정 — 현장마다 한 번 정해 회차마다 다시 쓴다. */
export function FormEditor({ form, contract, canEdit, busy, onSave, onClose }: { form: BillingForm; contract: number; canEdit: boolean; busy: boolean; onSave: (f: BillingForm, contract: number) => void; onClose: () => void }) {
  const [f, setF] = useState(form), [amount, setAmount] = useState(contract), [paste, setPaste] = useState<string | null>(null), [note, setNote] = useState('');
  const put = (patch: Partial<BillingForm>) => setF((x) => ({ ...x, ...patch }));
  const at = <T,>(list: readonly T[], i: number, patch: Partial<T>) => list.map((x, k) => (k === i ? { ...x, ...patch } : x));
  const phase = (i: number, patch: Partial<Phase>) => put({ phases: at(f.phases, i, patch) });
  const partner = (i: number, patch: Partial<Partner>) => put({ partners: at(f.partners, i, patch) });
  const item = (id: string, patch: Partial<CostItem>) => put({ items: f.items.map((x) => (x.id === id ? { ...x, ...patch } : x)) });
  const addItem = (section: CostSection) => put({ items: [...f.items, { id: newId(), name: '', section, how: section === 'direct' || section === 'supplied' ? 'hand' : 'rate', total: 0 }] });
  const addCommon = () => { const have = new Set(f.items.map((x) => x.name)); put({ items: [...f.items, ...COMMON_ITEMS.filter((x) => !have.has(x.name)).map((x) => ({ ...x, id: newId(), total: 0 }))] }); };
  const readPaste = () => {
    const rows = parsePaste(paste ?? '');
    if (!rows.length) { setNote('읽은 줄이 없습니다. 엑셀에서 항목 이름과 금액 칸을 함께 복사해 주세요.'); return; }
    const key = (s: string) => s.replace(/\s+/g, ''), items = [...f.items];
    let filled = 0, added = 0;
    for (const r of rows) {
      const i = items.findIndex((x) => key(x.name) === key(r.name));
      if (i >= 0) { items[i] = { ...items[i], total: r.total }; filled++; } else {
        const c = COMMON_ITEMS.find((x) => key(x.name) === key(r.name));
        items.push({ id: newId(), name: r.name, section: c?.section ?? 'cost', how: c?.how ?? 'rate', total: r.total }); added++;
      }
    }
    put({ items }); setPaste(null); setNote(`금액 ${filled}개를 채우고 항목 ${added}개를 더했습니다. 자리와 계산 방법을 확인해 주세요.`);
  };
  const share = f.partners.reduce((s, p) => s + p.share, 0), total = f.items.filter((x) => x.section !== 'supplied').reduce((s, x) => s + x.total, 0);
  const clean = (): BillingForm => ({ ...f, items: f.items.filter((x) => x.name.trim()).map((x) => ({ ...x, name: x.name.trim() })), partners: f.partners.filter((p) => p.company.trim()) });
  return (
    <section className="card bill-form" aria-label="기성 설정">
      <header className="auto-prog__head"><h3>기성 설정</h3><span className="muted">한 번 정하면 회차마다 다시 씁니다. 마감한 회차는 마감할 때의 설정을 그대로 씁니다.</span><div className="spacer" />
        <button type="button" className="btn btn--sm" onClick={onClose}>닫기</button>{canEdit && <button type="button" className="btn btn--sm btn--primary" disabled={busy} onClick={() => onSave(clean(), amount)}>저장</button>}</header>
      <fieldset disabled={!canEdit}>
        <div className="bill-form__grid">
          <label>공사명<input value={f.workName} onChange={(e) => put({ workName: e.target.value })} /></label>
          <label>발주처(받는 곳)<input value={f.client} onChange={(e) => put({ client: e.target.value })} placeholder="예: ○○공사 ○○사업단장" /></label>
          <label>도급액(원)<NumInput className="is-money" value={amount} label="도급액" onCommit={(v) => setAmount(v ?? 0)} /></label>
          <label>약식 확인 서류 이름<input value={f.confirmTitle} onChange={(e) => put({ confirmTitle: e.target.value })} /></label>
          <label>검사자·감독<input value={f.inspector} onChange={(e) => put({ inspector: e.target.value })} /></label>
          <label>입회자<input value={f.witness} onChange={(e) => put({ witness: e.target.value })} /></label>
        </div>

        <h4 className="bill-h4">계약 <button type="button" className="btn btn--sm" onClick={() => put({ phases: [...f.phases, { no: Math.max(...f.phases.map((p) => p.no)) + 1, amount: 0, contractDate: '', startDate: '', endDate: '' }] })}>차수 추가</button></h4>
        <p className="muted bill-note">해마다 나눠 계약하는 공사(장기계속공사)면 차수를 추가하세요. 회차 번호를 차수마다 새로 셉니다. 한 번에 계약한 공사는 한 줄이면 됩니다.</p>
        <table className="daily-form__table"><thead><tr><th>차수</th><th>계약금액(원)</th><th>계약일</th><th>착공일</th><th>준공예정일</th><th /></tr></thead><tbody>
          {f.phases.map((p, i) => (
            <tr key={i}><td><NumInput value={p.no} label={`${i + 1}번째 차수 번호`} onCommit={(v) => phase(i, { no: Math.min(99, Math.max(1, Math.round(v ?? 1))) })} /></td><td><NumInput className="is-money" value={p.amount} label={`${p.no}차 계약금액`} onCommit={(v) => phase(i, { amount: v ?? 0 })} /></td>
              {(['contractDate', 'startDate', 'endDate'] as const).map((k) => <td key={k}><input type="date" aria-label={`${p.no}차 ${{ contractDate: '계약일', startDate: '착공일', endDate: '준공예정일' }[k]}`} value={p[k]} onChange={(e) => phase(i, { [k]: e.target.value })} /></td>)}
              <td>{f.phases.length > 1 && <button type="button" onClick={() => put({ phases: f.phases.filter((_, k) => k !== i) })}>빼기</button>}</td></tr>
          ))}</tbody></table>

        <h4 className="bill-h4">계약상대자 <button type="button" className="btn btn--sm" onClick={() => put({ partners: [...f.partners, { company: '', ceo: '', share: f.partners.length ? 0 : 100, advance: 0 }] })}>추가</button></h4>
        {f.partners.length > 0 && <table className="daily-form__table"><thead><tr><th>회사</th><th>대표자</th><th>지분(%)</th><th>이번 차수에 받은 선금(원)</th><th /></tr></thead><tbody>
          {f.partners.map((p, i) => (
            <tr key={i}><td><input aria-label={`${i + 1}번째 회사`} value={p.company} onChange={(e) => partner(i, { company: e.target.value })} /></td><td><input aria-label={`${i + 1}번째 대표자`} value={p.ceo} onChange={(e) => partner(i, { ceo: e.target.value })} /></td>
              <td><NumInput value={p.share} label={`${i + 1}번째 지분`} onCommit={(v) => partner(i, { share: v ?? 0 })} /></td><td><NumInput className="is-money" value={p.advance} label={`${i + 1}번째 선금`} onCommit={(v) => partner(i, { advance: v ?? 0 })} /></td>
              <td><button type="button" onClick={() => put({ partners: f.partners.filter((_, k) => k !== i) })}>빼기</button></td></tr>
          ))}</tbody></table>}
        {f.partners.length > 0 && Math.abs(share - 100) > 0.01 && <p className="auto-prog__warn">지분 합이 {share}%입니다. 100%가 되어야 금액이 빠짐없이 나뉩니다.</p>}

        <h4 className="bill-h4">비용 항목 <button type="button" className="btn btn--sm" onClick={addCommon}>흔한 항목 한꺼번에</button><button type="button" className="btn btn--sm" onClick={() => { setPaste(paste === null ? '' : null); setNote(''); }}>엑셀에서 붙여넣기</button></h4>
        <p className="muted bill-note">도급 내역서의 금액을 넣어 주세요. 「공정률」은 직접공사비 기성률을 따라 자동으로, 「실정산」은 회차마다 쓴 금액을 넣습니다. 공정과 이어지지 않은 공종(토공 등)은 「직접공사비」에 넣습니다.</p>
        {paste !== null && <div className="bill-paste"><textarea rows={5} value={paste} onChange={(e) => setPaste(e.target.value)} aria-label="엑셀에서 복사한 항목" placeholder={'엑셀에서 항목 이름과 금액 칸을 복사해 여기에 붙여 넣으세요.\n간접노무비\t1,234,000'} /><button type="button" className="btn btn--sm btn--primary" onClick={readPaste}>읽기</button></div>}
        {note && <p className="muted bill-note" role="status">{note}</p>}
        {(['direct', 'cost', 'over', 'supplied'] as const).map((s) => (
          <div key={s} className="bill-items"><h5>{SECTION_LABEL[s]} <button type="button" className="btn btn--sm" onClick={() => addItem(s)}>추가</button></h5>
            {f.items.filter((x) => x.section === s).map((x) => (
              <div key={x.id} className="bill-item"><input aria-label="항목 이름" value={x.name} placeholder="항목 이름" onChange={(e) => item(x.id, { name: e.target.value })} /><NumInput className="is-money" value={x.total} label={`${x.name || '항목'} 도급 금액`} onCommit={(v) => item(x.id, { total: v ?? 0 })} />
                {s === 'cost' || s === 'over' ? <select aria-label={`${x.name || '항목'} 계산 방법`} value={x.how} onChange={(e) => item(x.id, { how: e.target.value as 'rate' | 'hand' })}><option value="rate">공정률</option><option value="hand">실정산</option></select> : <span className="muted">직접 입력</span>}
                <select aria-label={`${x.name || '항목'} 자리`} value={x.section} onChange={(e) => { const to = e.target.value as CostSection; item(x.id, { section: to, how: to === 'direct' || to === 'supplied' ? 'hand' : x.how }); }}>{(Object.keys(SECTION_LABEL) as CostSection[]).map((k) => <option key={k} value={k}>{SECTION_LABEL[k]}</option>)}</select>
                <button type="button" onClick={() => put({ items: f.items.filter((y) => y.id !== x.id) })}>빼기</button></div>
            ))}</div>
        ))}
        {total > 0 && <p className="muted bill-note">직접 넣은 항목 합계 {n0(total)}원(지급자재 제외)</p>}

        <h4 className="bill-h4">계산</h4>
        <div className="bill-form__grid">
          <label>부가가치세(%)<NumInput value={f.vat} label="부가가치세율" onCommit={(v) => put({ vat: Math.min(100, Math.max(0, v ?? 0)) })} /></label>
          <label>청구 금액 끝수 버림<select value={f.unit} onChange={(e) => put({ unit: Number(e.target.value) })}>{UNITS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
          <label>끝수 차이를 넣을 항목<select value={f.absorb} onChange={(e) => put({ absorb: e.target.value })}><option value="">자동(이윤, 없으면 마지막 공정률 항목)</option>{f.items.filter((x) => x.how === 'rate' && x.name).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        </div>
      </fieldset>
    </section>
  );
}
