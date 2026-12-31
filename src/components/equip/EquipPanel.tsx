import { useEffect, useRef, useState, type ReactNode } from 'react';
import { parseChart, reachOf } from '../../lib/equip/chart';
import { CHECK_NAME, needOf, reason, type Check, type Grade } from '../../lib/equip/lift';
import { maxLoad, type ChartColumn, type Crane } from '../../lib/equip/machines';
import { GRADE_TEXT } from '../../lib/equip/sheet';
import { WHY_TEXT, type Found } from '../../lib/equip/suggest';
import { errMessage } from '../../lib/errors';
import { UiIcon } from '../icons/UiIcon';
import type { Equip } from './useEquip';

type Step = 1 | 2 | 3;
const MARK: Record<Grade, string> = { ok: '✓', warn: '!', no: '✕' };
const pct = (v: number) => `${Math.round(v * 100)} %`;
const m1 = (v: number) => `${v.toFixed(1)} m`;

/** 숫자 칸: 다 적기 전의 글(「1.」)은 칸에만 두고, 맞는 값일 때만 알린다. */
export function Num({ label, value, unit, step = 0.1, min = 0, max, disabled, title, onChange }: { label: ReactNode; value: number; unit: string; step?: number; min?: number; max?: number; disabled?: boolean; title?: string; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <label className="equip-num" title={title}>
      <span>{label}</span>
      <input type="number" inputMode="decimal" value={draft ?? String(Math.round(value * 100) / 100)} step={step} min={min} max={max} disabled={disabled} onBlur={() => setDraft(null)}
        onChange={(e) => { setDraft(e.target.value); const v = Number(e.target.value); if (e.target.value !== '' && Number.isFinite(v) && v >= min && (max === undefined || v <= max)) onChange(v); }} />
      <em>{unit}</em>
    </label>
  );
}

/** 하중 사용률 막대: 기준선(80 %)을 함께. */
function UseBar({ use, limit }: { use: number; limit: number }) {
  return <i className={`equip-use${use > 1 ? ' is-no' : use > limit ? ' is-warn' : ''}`}><b style={{ width: `${Math.min(100, use * 100)}%` }} /><u style={{ left: `${limit * 100}%` }} /></i>;
}

const bestUse = (f: Found) => Math.max(...f.best!.map((s) => s.use));

/** 오른쪽 창(D57): 세 걸음 — 들 부재 · 크레인과 자리 · 검토. 한 번에 한 걸음만 펼친다. */
export function EquipPanel({ eq, canEdit, onLook, onSheet }: { eq: Equip; canEdit: boolean; onLook: (c: Check) => void; onSheet: () => void }) {
  const [step, setStep] = useState<Step>(1), [list, setList] = useState(false);
  const { member, crane, review, grade, plan } = eq;
  // 부재를 고르면 ①, 크레인을 찾으면 ②로 저절로 — 사람이 걸음을 골랐으면 그대로 둔다.
  const chosen = useRef(false), seen = useRef<object | null>(null);
  useEffect(() => { if (member && seen.current !== member) { seen.current = member; chosen.current = false; setList(false); setStep(eq.planId ? 3 : 1); } }, [member, eq.planId]);
  const got = !!plan;
  useEffect(() => { if (got && !chosen.current) setStep((s) => (s === 1 ? 2 : s)); }, [got, member]);
  const go = (s: Step) => { chosen.current = true; setStep(s); };
  const plans = eq.plans ?? [];
  const steps: { n: Step; name: string; now: ReactNode }[] = [
    { n: 1, name: '들 부재', now: member ? `${eq.load.toLocaleString('ko-KR')} t` : '고르기' },
    { n: 2, name: '크레인·자리', now: crane && plan ? `${crane.name.match(/[\d.]+ t$/)?.[0] ?? crane.name}${eq.pair ? ' ×2' : ''}` : eq.reading ? '둘레 읽는 중' : eq.finding ? '찾는 중' : '—' },
    { n: 3, name: '검토', now: grade ? <span className={`equip-grade is-${grade}`}>{GRADE_TEXT[grade]}</span> : '—' },
  ];
  const planList = plans.length > 0 && (
    <ul className="equip-plans" aria-label="저장한 계획">
      {plans.map((p) => (
        <li key={p.id} className={p.id === eq.planId ? 'is-on' : undefined}>
          <button type="button" onClick={() => { setList(false); void eq.open(p.id); }}><strong>{p.title}</strong><span className="muted tabular">{[p.work_date ?? '작업일 미정', p.author, p.result?.use != null ? `하중 ${pct(p.result.use)}` : ''].filter(Boolean).join(' · ')}</span></button>
          {canEdit && <button type="button" className="ic-only" title="이 계획 지우기" aria-label={`${p.title} 지우기`} onClick={() => { if (window.confirm(`「${p.title}」 계획을 지울까요? 되돌릴 수 없습니다.`)) void eq.remove(p.id); }}><UiIcon name="x" size={14} /></button>}
        </li>
      ))}
    </ul>
  );
  return (
    <aside className="equip-panel" aria-label="장비 운용">
      <header className="equip-panel__h">
        <strong>{eq.planId ? eq.title : '장비 운용'}</strong>
        <div className="spacer" />
        {member && plans.length > 0 && <button type="button" className={`btn btn--sm${list ? ' btn--primary' : ''}`} aria-pressed={list} onClick={() => setList((v) => !v)}>저장한 계획 {plans.length}</button>}
        {member && <button type="button" className="btn btn--sm" title="처음부터 — 다른 부재 고르기" onClick={() => { chosen.current = false; seen.current = null; setStep(1); setList(false); eq.reset(); }}>새로</button>}
      </header>
      {!member ? (
        <div className="equip-start">
          <p className="equip-start__lead">3D 에서 <b>들어 올릴 부재</b>를 누르세요.</p>
          <p className="muted">무게와 크기는 모델에서 읽고, 둘레의 땅과 구조물을 살펴 <b>맞는 크레인과 세울 자리</b>를 찾아 드립니다. 그다음 옮기고 바꾸면서 하중·간섭을 바로 확인할 수 있습니다.</p>
          {eq.plans && plans.length > 0 && <h4>저장한 계획</h4>}
          {planList}
        </div>
      ) : list ? <div className="equip-panel__body">{planList}</div> : (
        <>
          <nav className="equip-steps" aria-label="걸음">
            {steps.map((s) => <button key={s.n} type="button" aria-current={step === s.n ? 'step' : undefined} onClick={() => go(s.n)}><i>{s.n}</i><span>{s.name}<b className="tabular">{s.now}</b></span></button>)}
          </nav>
          <div className="equip-panel__body">
            {step === 1 && <MemberStep eq={eq} />}
            {step === 2 && <CraneStep eq={eq} />}
            {step === 3 && <CheckStep eq={eq} onLook={onLook} />}
          </div>
        </>
      )}
      {(eq.note || eq.reading || eq.finding || eq.error) && (
        <p className={`equip-note${eq.error ? ' is-error' : ''}`} role={eq.error ? 'alert' : 'status'}>
          {eq.error || <><i className="equip-spin" aria-hidden />{eq.note || (eq.reading ? '둘레의 땅과 구조물을 읽는 중…' : `맞는 크레인을 찾는 중…${eq.found.length ? ` ${eq.found.length}가지 봄` : ''}`)}</>}
          {eq.error && <button type="button" className="ic-only" aria-label="알림 닫기" onClick={() => eq.setError('')}><UiIcon name="x" size={14} /></button>}
        </p>
      )}
      {member && plan && review && !list && (
        <footer className="equip-panel__f">
          <div className="equip-save">
            <input type="text" aria-label="계획 이름" placeholder={`${member.name} 양중`} value={eq.title} maxLength={120} disabled={!canEdit} onChange={(e) => eq.set.title(e.target.value)} />
            <input type="date" aria-label="작업일" title="작업일 — 그날 TBM 에서 이 계획을 불러올 수 있습니다" value={eq.day ?? ''} disabled={!canEdit} onChange={(e) => eq.set.day(e.target.value || null)} />
          </div>
          <div className="equip-save">
            {canEdit && <button type="button" className={`btn btn--sm${eq.dirty || !eq.planId ? ' btn--primary' : ''}`} disabled={eq.saving || (!!eq.planId && !eq.dirty)} onClick={() => void eq.save()}>{eq.saving ? '저장 중…' : eq.planId && !eq.dirty ? '저장됨' : '저장'}</button>}
            <button type="button" className="btn btn--sm" onClick={onSheet}><UiIcon name="printer" size={14} /> 작업계획서</button>
          </div>
        </footer>
      )}
    </aside>
  );
}

function MemberStep({ eq }: { eq: Equip }) {
  const m = eq.member!, slope = m.size[0] ? (m.rise / m.size[0]) * 100 : 0;
  return (
    <div className="equip-step">
      <div className="equip-member">
        <div><strong title={m.name}>{m.name}</strong><span className="muted tabular">길이 {m1(m.size[0])} · 폭 {m1(m.size[1])} · 높이 {m1(m.depth)}{Math.abs(slope) >= 0.5 ? ` · 기울기 ${Math.abs(slope).toFixed(1)} %` : ''}</span></div>
        <button type="button" className={`btn btn--sm${eq.picking === 'member' ? ' btn--primary' : ''}`} aria-pressed={eq.picking === 'member'} title="3D 에서 다른 부재를 누르면 바뀝니다" onClick={() => eq.setPicking(eq.picking === 'member' ? null : 'member')}>{eq.picking === 'member' ? '3D 에서 누르세요' : '다른 부재'}</button>
      </div>
      <Num label="부재 무게" value={eq.load} unit="t" onChange={eq.set.load} />
      <p className="muted equip-hint">{eq.load > 0 ? eq.how : '모델에서 무게를 알 수 없습니다 — 도면의 값을 적어 주세요.'}</p>
      <Num label="달기기구 무게" value={eq.gear} unit="t" title="훅 블록·와이어·샤클·스프레더 — 크레인 한 대 몫. 하중표의 값에는 이 무게가 들어 있습니다" onChange={eq.set.gear} />
      <Num label="부재 윗면에서 훅까지" value={eq.sling} unit="m" min={0.5} title="줄걸이가 차지하는 높이" onChange={eq.set.sling} />
      <label className="equip-check"><input type="checkbox" checked={eq.hideAbove} onChange={(e) => eq.set.hideAbove(e.target.checked)} /> <span>이 부재 위에 놓일 것은 아직 없는 것으로{eq.over.length > 0 && <small className="muted"> — {eq.over.length.toLocaleString()}개 숨김</small>}</span></label>
      <h4>들어 올릴 자리</h4>
      <label className="equip-check"><input type="checkbox" checked={eq.onTruck} onChange={(e) => eq.set.onTruck(e.target.checked)} /> 트레일러에 실려 온 부재를 바로 든다</label>
      <div className="equip-row">
        <button type="button" className={`btn btn--sm${eq.picking === 'yard' ? ' btn--primary' : ''}`} aria-pressed={eq.picking === 'yard'} onClick={() => eq.setPicking(eq.picking === 'yard' ? null : 'yard')}><UiIcon name="pin" size={14} /> {eq.picking === 'yard' ? '땅을 누르세요' : '3D 에서 찍기'}</button>
        {eq.yard && <Num label="방향" value={eq.yard.turn} unit="°" step={5} min={-180} max={180} onChange={eq.set.yardTurn} />}
      </div>
      <p className="muted equip-hint">3D 의 「드는 자리」 핀을 끌어 옮겨도 됩니다. 화면에서 숨긴 것(H)은 아직 없는 것으로 보고 계산합니다.</p>
      <button type="button" className="btn btn--sm btn--ghost" disabled={eq.reading} onClick={eq.again}>둘레 다시 읽기</button>
    </div>
  );
}

function CraneStep({ eq }: { eq: Equip }) {
  const { found, crane, stands, active, pair } = eq, st = stands[active] ?? stands[0], who = stands.length > 1 ? active : 0, long = (eq.member?.size[0] ?? 0) >= 8;
  const on = (c: Crane, two: boolean) => c.id === crane?.id && two === pair;
  const card = (c: Crane, two: boolean, f?: Found) => {
    const use = f?.best ? bestUse(f) : null;
    return (
      <button key={`${c.id}${two}`} type="button" className="equip-crane" aria-pressed={on(c, two)} onClick={() => { if (!on(c, two) || eq.moved) void eq.chooseCrane(c.id, two); }}>
        <span><strong>{c.name}{two ? ' ×2' : ''}</strong><small className="muted">{eq.chart?.machine === c.id ? `넣은 하중표 — ${eq.chart.name}` : `${c.model} 하중표`}</small></span>
        {use !== null ? <><b className="tabular">{pct(use)}</b><UseBar use={use} limit={eq.limits.use} /></> : <b className="is-no">{f?.why ? WHY_TEXT[f.why] : '자리 없음'}</b>}
      </button>
    );
  };
  const group = (two: boolean) => {
    const all = found.filter((f) => f.two === two), good = all.filter((f) => f.best), bad = all.filter((f) => !f.best && !on(f.crane, two)), alone = crane && pair === two && !good.some((f) => f.crane.id === crane.id) ? crane : null;
    if (!all.length && !alone) return null;
    return (
      <section className="equip-cranes" aria-label={two ? '두 대로' : '한 대로'}>
        {long && <h4>{two ? '두 대로 양 끝을' : '한 대로'}{!good.length && !eq.finding && <span className="muted">맞는 자리 없음</span>}</h4>}
        {good.map((f) => card(f.crane, two, f))}
        {alone && card(alone, two, all.find((f) => f.crane.id === alone.id))}
        {bad.length > 0 && <details className="equip-more"><summary>안 되는 크레인 {bad.length}대</summary><ul>{bad.map((f) => <li key={f.crane.id}><span>{f.crane.name}</span><span className="muted">{f.why ? WHY_TEXT[f.why] : '자리 없음'}</span></li>)}</ul></details>}
      </section>
    );
  };
  const others = (two: boolean) => [...eq.cranes].sort((a, b) => maxLoad(a) - maxLoad(b)).filter((c) => !found.some((f) => f.best && f.two === two && f.crane.id === c.id)).map((c) => <option key={c.id} value={`${c.id}|${two ? 2 : 1}`}>{c.name}{two ? ' ×2' : ''} ({c.model})</option>);
  return (
    <div className="equip-step">
      {group(false)}
      {group(true)}
      {found.length > 0 && !found.some((f) => f.best) && !eq.finding && (
        <p className="equip-none">{found.every((f) => f.why === 'load')
          ? <><b>목록의 크레인으로는 너무 무겁습니다{long ? ' — 두 대로 나눠 들어도' : ''}.</b> 더 큰 장비가 들어오면 그 하중표를 넣어 검토하고, 아니면 나눠 들거나 다른 가설 방법을 생각해 보세요.</>
          : <><b>세울 자리가 있는 크레인을 찾지 못했습니다.</b> 드는 자리를 부재 가까이 옮기거나, 걸리는 것이 아직 없는 것이면 숨기거나, 아래에서 크레인을 골라 직접 세워 보세요.</>}</p>
      )}
      <label className="equip-other">다른 크레인
        <select value="" onChange={(e) => { const [id, n] = e.target.value.split('|'); if (id) void eq.chooseCrane(id, n === '2'); }}><option value="">고르기…</option>{long ? <><optgroup label="한 대로">{others(false)}</optgroup><optgroup label="두 대로">{others(true)}</optgroup></> : others(false)}</select>
      </label>
      {crane && st && (
        <>
          <h4>자리 {stands.length > 1 && <span className="mir-seg">{stands.map((_, i) => <button key={i} type="button" className={`btn btn--sm${active === i ? ' btn--primary' : ''}`} aria-pressed={active === i} onClick={() => eq.setActive(i)}>{i + 1}호</button>)}</span>}</h4>
          <div className="equip-row">
            <button type="button" className={`btn btn--sm${eq.picking === 'stand' ? ' btn--primary' : ''}`} aria-pressed={eq.picking === 'stand'} onClick={() => eq.setPicking(eq.picking === 'stand' ? null : 'stand')}><UiIcon name="pin" size={14} /> {eq.picking === 'stand' ? '땅을 누르세요' : '3D 에서 찍기'}</button>
            {eq.moved && <button type="button" className="btn btn--sm" title="하중 여유와 장애물을 보고 찾은 자리로 되돌립니다" onClick={eq.backToBest}>추천 자리로({pct(bestUse(eq.shown!))})</button>}
          </div>
          <div className="equip-pairfields equip-place">
            <label className="equip-num"><span>붐</span>
              <select value={st.length} onChange={(e) => eq.set.length(who, Number(e.target.value))}>{crane.boom.lengths.map((v, i) => { const r = eq.plan ? reachOf(crane.chart.columns[i], needOf(eq.plan) / eq.limits.use) : null; return <option key={i} value={i}>{v} m{r ? ` (반경 ${r.from}~${r.to})` : ' (못 듦)'}</option>; })}</select>
            </label>
            <Num label="방향" title="차가 보는 쪽 — 3D 의 둥근 손잡이를 끌어도 됩니다" value={st.turn} unit="°" step={15} min={-360} max={360} onChange={(v) => eq.set.turn(who, v)} />
          </div>
          <p className="muted equip-hint">{crane.chart.setup.ko ? `${crane.chart.setup.ko} — ` : ''}{crane.chart.url ? <a href={crane.chart.url} target="_blank" rel="noreferrer">{crane.chart.source}</a> : crane.chart.source}</p>
          <p className="equip-legend"><span><i className="is-0" />여유</span><span><i className="is-1" />보통</span><span><i className="is-2" />빠듯</span><span className="muted">색칠된 땅 = 이 크레인을 세울 수 있는 자리</span></p>
          <OwnChartBox eq={eq} />
        </>
      )}
      {eq.credit.home && <p className="muted equip-hint">장비 모양과 하중표: <a href={eq.credit.home} target="_blank" rel="noreferrer">OpenAEC Library</a>(OpenAEC Foundation), <a href="https://creativecommons.org/licenses/by/4.0/deed.ko" target="_blank" rel="noreferrer">CC BY 4.0</a> — 모양은 삼각형을 줄여 바꿨습니다.</p>}
    </div>
  );
}

/** 실제로 들어오는 장비의 하중표를 붙여 넣어 그 값으로 검토. */
function OwnChartBox({ eq }: { eq: Equip }) {
  const { crane, chart } = eq, [text, setText] = useState(''), [name, setName] = useState(''), [err, setErr] = useState('');
  if (!crane) return null;
  const put = () => {
    try { const columns: ChartColumn[] = parseChart(text); setErr(''); eq.set.chart({ machine: crane.id, name: name.trim() || '직접 넣은 하중표', columns }); } catch (e) { setErr(errMessage(e)); }
  };
  return (
    <details className="equip-more">
      <summary>{chart ? `넣은 하중표로 검토 중 — ${chart.name}` : '실제로 들어오는 장비의 하중표로 검토'}</summary>
      {chart ? <><p className="muted">붐 {chart.columns.map((c) => c.length).join(' · ')} m</p><button type="button" className="btn btn--sm" onClick={() => eq.set.chart(null)}>원래 하중표로</button></> : (
        <>
          <p className="muted">엑셀에서 하중표를 복사해 붙여 넣으세요. 첫 줄은 붐 길이, 첫 칸은 작업 반경(m), 값은 t. 모양이 가장 비슷한 크레인을 고른 뒤 넣으면 됩니다.</p>
          <input type="text" placeholder="장비 이름(예: 200톤 · 협력사 장비)" aria-label="장비 이름" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          <textarea rows={5} aria-label="하중표" placeholder={'\t13.2\t17.7\t22.2\n3\t133\t120\t98\n4\t118\t110\t92'} value={text} onChange={(e) => setText(e.target.value)} />
          {err && <p className="equip-err" role="alert">{err}</p>}
          <button type="button" className="btn btn--sm" disabled={!text.trim()} onClick={put}>이 하중표로 검토</button>
        </>
      )}
    </details>
  );
}

function CheckStep({ eq, onLook }: { eq: Equip; onLook: (c: Check) => void }) {
  const { review, limits, grade } = eq;
  if (!review || !grade) return <p className="muted equip-step">크레인을 세우면 하중·간섭·받침 자리를 여기서 확인합니다.</p>;
  return (
    <div className="equip-step">
      <div className={`equip-verdict is-${grade}`}><b>{MARK[grade]}</b><div><strong>{grade === 'ok' ? '검토한 항목이 모두 기준 안입니다' : grade === 'warn' ? '확인할 것이 있습니다' : '이대로는 들 수 없습니다'}</strong><span className="tabular">{reason(review.checks) || `하중 사용률 ${pct(review.use ?? 0)}`}</span></div></div>
      <ul className="equip-checks">
        {review.checks.map((c) => (
          <li key={c.key} className={`is-${c.grade}`}>
            <button type="button" disabled={c.cell === undefined || c.cell < 0} title={c.cell !== undefined && c.cell >= 0 ? '3D 에서 그곳 보기' : undefined} onClick={() => onLook(c)}>
              <i aria-label={GRADE_TEXT[c.grade]}>{MARK[c.grade]}</i><span>{CHECK_NAME[c.key]}{c.who ? ` ${c.who}호` : ''}</span><b className="tabular">{c.value}</b>{c.note && <small className="muted">{c.note}</small>}
            </button>
          </li>
        ))}
      </ul>
      <details className="equip-more"><summary>검토 기준 — 하중 {pct(limits.use)} · 붐 이격 {m1(limits.boom)} · 넘는 높이 {m1(limits.over)}</summary>
        <Num label="하중 사용률 한도" value={Math.round(limits.use * 100)} unit="%" step={5} min={10} max={100} onChange={(v) => eq.set.limits({ ...limits, use: v / 100 })} />
        <Num label="붐과 구조물 사이" value={limits.boom} unit="m" max={20} onChange={(v) => eq.set.limits({ ...limits, boom: v })} />
        <Num label="부재가 넘을 때 띄우는 높이" value={limits.over} unit="m" max={20} onChange={(v) => eq.set.limits({ ...limits, over: v })} />
      </details>
      <details className="equip-more" open={eq.lines.length > 0 || eq.picking === 'line'}><summary>가까운 전선 {eq.lines.length || '없음'}</summary>
        {eq.lines.map((l, i) => <p key={i} className="equip-line"><span className="tabular">{l.kv} kV · {m1(Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]))}</span><button type="button" className="ic-only" aria-label="전선 지우기" onClick={() => eq.set.dropLine(i)}><UiIcon name="x" size={14} /></button></p>)}
        <div className="equip-pairfields"><Num label="전압" value={eq.lineKv} unit="kV" onChange={eq.setLineKv} /><Num label="땅에서 높이" value={eq.lineHigh} unit="m" onChange={eq.setLineHigh} /></div>
        <button type="button" className={`btn btn--sm${eq.picking === 'line' ? ' btn--primary' : ''}`} aria-pressed={eq.picking === 'line'} onClick={() => eq.setPicking(eq.picking === 'line' ? null : 'line')}><UiIcon name="plus" size={14} /> {eq.picking === 'line' ? '전선 양 끝 아래를 차례로 누르세요' : '전선 넣기'}</button>
        <p className="muted equip-hint">이격 기준: 3 m, 50 kV 를 넘으면 10 kV 마다 0.1 m 씩(산업안전보건기준에 관한 규칙 제322조).</p>
      </details>
      <label className="equip-memo">덧붙임<textarea rows={2} value={eq.memo} maxLength={1000} placeholder="신호수·유도자 배치, 지반 보강 등 — 작업계획서에 실립니다" onChange={(e) => eq.set.memo(e.target.value)} /></label>
      <p className="muted equip-hint">참고용입니다. 통합모델에서 보이는 것만 잰 값이며, 지반 지지력·바람·붐 휨은 보지 않습니다. 실제로 들어오는 장비의 하중표로 다시 확인하세요.</p>
    </div>
  );
}

