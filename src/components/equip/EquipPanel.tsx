import { useEffect, useRef, useState, type ReactNode } from 'react';
import { parseChart, reachOf } from '../../lib/equip/chart';
import { CHECK_NAME, needOf, reason, type Check, type Grade } from '../../lib/equip/lift';
import { maxLoad, type ChartColumn, type Crane } from '../../lib/equip/machines';
import { GRADE_TEXT } from '../../lib/equip/sheet';
import { SHADES, WHY_TEXT, type Found } from '../../lib/equip/suggest';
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

/** 부하율 막대: 기준선(80 %)을 함께. */
function UseBar({ use, limit }: { use: number; limit: number }) {
  return <i className={`equip-use${use > 1 ? ' is-no' : use > limit ? ' is-warn' : ''}`}><b style={{ width: `${Math.min(100, use * 100)}%` }} /><u style={{ left: `${limit * 100}%` }} /></i>;
}

const bestUse = (f: Found) => Math.max(...f.best!.map((s) => s.use));

/** 오른쪽 창(D57): 인양 부재 → 크레인 배치 → 안전성 검토. 한 번에 한 단계만 펼친다. */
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
    { n: 1, name: '인양 부재', now: member ? `${eq.load.toLocaleString('ko-KR')} t` : '선택' },
    { n: 2, name: '크레인 배치', now: crane && plan ? `${crane.name.match(/[\d.]+ t$/)?.[0] ?? crane.name}${eq.pair ? ' ×2' : ''}` : eq.reading || eq.finding ? '검토 중' : '—' },
    { n: 3, name: '안전성 검토', now: grade ? <span className={`equip-grade is-${grade}`}>{GRADE_TEXT[grade]}</span> : '—' },
  ];
  const planList = plans.length > 0 && (
    <ul className="equip-plans" aria-label="저장된 작업계획">
      {plans.map((p) => (
        <li key={p.id} className={p.id === eq.planId ? 'is-on' : undefined}>
          <button type="button" onClick={() => { setList(false); void eq.open(p.id); }}><strong>{p.title}</strong><span className="muted tabular">{[p.work_date ?? '작업일 미정', p.author, p.result?.use != null ? `부하율 ${pct(p.result.use)}` : ''].filter(Boolean).join(' · ')}</span></button>
          {canEdit && <button type="button" className="ic-only" title="작업계획 삭제" aria-label={`${p.title} 삭제`} onClick={() => { if (window.confirm(`「${p.title}」 작업계획을 삭제할까요? 복구할 수 없습니다.`)) void eq.remove(p.id); }}><UiIcon name="x" size={14} /></button>}
        </li>
      ))}
    </ul>
  );
  return (
    <aside className="equip-panel" aria-label="장비 운용">
      <header className="equip-panel__h">
        <strong>{eq.planId ? eq.title : '장비 운용'}</strong>
        <div className="spacer" />
        {member && plans.length > 0 && <button type="button" className={`btn btn--sm${list ? ' btn--primary' : ''}`} aria-pressed={list} onClick={() => setList((v) => !v)}>저장된 계획 {plans.length}</button>}
        {member && <button type="button" className="btn btn--sm" title="새 작업계획 — 인양 부재부터 다시 선택" onClick={() => { chosen.current = false; seen.current = null; setStep(1); setList(false); eq.reset(); }}>새 계획</button>}
      </header>
      {!member ? (
        <div className="equip-start">
          <p className="equip-start__lead">3D에서 <b>인양할 부재</b>를 선택하세요.</p>
          <p className="muted">부재 중량과 규격은 모델 속성에서 읽고, 주변 지형·구조물을 검토해 <b>적정 크레인과 설치 위치</b>를 제안합니다. 이후 장비와 위치를 바꾸면서 부하율과 간섭 여부를 바로 확인할 수 있습니다.</p>
          {eq.plans && plans.length > 0 && <h4>저장된 작업계획</h4>}
          {planList}
        </div>
      ) : list ? <div className="equip-panel__body">{planList}</div> : (
        <>
          <nav className="equip-steps" aria-label="검토 단계">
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
          {eq.error || <><i className="equip-spin" aria-hidden />{eq.note || (eq.reading ? '주변 지형·구조물 검토 중…' : `적정 크레인 검토 중…${eq.found.length ? ` ${eq.found.length}개 기종 완료` : ''}`)}</>}
          {eq.error && <button type="button" className="ic-only" aria-label="알림 닫기" onClick={() => eq.setError('')}><UiIcon name="x" size={14} /></button>}
        </p>
      )}
      {member && plan && review && !list && (
        <footer className="equip-panel__f">
          <div className="equip-save">
            <input type="text" aria-label="작업계획명" placeholder={`${member.name} 양중`} value={eq.title} maxLength={120} disabled={!canEdit} onChange={(e) => eq.set.title(e.target.value)} />
            <input type="date" aria-label="작업일" title="작업일 — 해당일 TBM에서 이 작업계획을 불러올 수 있습니다" value={eq.day ?? ''} disabled={!canEdit} onChange={(e) => eq.set.day(e.target.value || null)} />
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
        <div><strong title={m.name}>{m.name}</strong><span className="muted tabular">L {m.size[0].toFixed(1)} × B {m.size[1].toFixed(1)} × H {m1(m.depth)}{Math.abs(slope) >= 0.5 ? ` · 경사 ${Math.abs(slope).toFixed(1)} %` : ''}</span></div>
        <button type="button" className={`btn btn--sm${eq.picking === 'member' ? ' btn--primary' : ''}`} aria-pressed={eq.picking === 'member'} title="3D에서 다른 부재를 선택하면 변경됩니다" onClick={() => eq.setPicking(eq.picking === 'member' ? null : 'member')}>{eq.picking === 'member' ? '3D에서 선택하세요' : '부재 변경'}</button>
      </div>
      <Num label="부재 중량" value={eq.load} unit="t" onChange={eq.set.load} />
      <p className="muted equip-hint">{eq.load > 0 ? eq.how : '모델 속성에 중량·체적이 없습니다 — 설계도서의 부재 중량을 입력하세요.'}</p>
      <Num label="달기구 중량" value={eq.gear} unit="t" title="훅블록·와이어로프·샤클·스프레더빔 등(크레인 1대 기준). 정격총하중에는 달기구 중량이 포함됩니다" onChange={eq.set.gear} />
      <Num label="줄걸이 높이" value={eq.sling} unit="m" min={0.5} title="부재 상단에서 훅까지의 높이" onChange={eq.set.sling} />
      <label className="equip-check"><input type="checkbox" checked={eq.hideAbove} onChange={(e) => eq.set.hideAbove(e.target.checked)} /> <span title="바닥판·궤도·전철주처럼 이 부재 상부에 시공될 부재는 미시공으로 보고 검토에서 제외합니다">상부 후속 시공 부재 제외{eq.over.length > 0 && <small className="muted"> — {eq.over.length.toLocaleString()}개 제외됨</small>}</span></label>
      <h4>인양 위치</h4>
      <label className="equip-check"><input type="checkbox" checked={eq.onTruck} onChange={(e) => eq.set.onTruck(e.target.checked)} /> 트레일러에서 직접 인양(하차·야적 없음)</label>
      <div className="equip-row">
        <button type="button" className={`btn btn--sm${eq.picking === 'yard' ? ' btn--primary' : ''}`} aria-pressed={eq.picking === 'yard'} onClick={() => eq.setPicking(eq.picking === 'yard' ? null : 'yard')}><UiIcon name="pin" size={14} /> {eq.picking === 'yard' ? '지반을 클릭하세요' : '3D에서 지정'}</button>
        {eq.yard && <Num label="방향" value={eq.yard.turn} unit="°" step={5} min={-180} max={180} onChange={eq.set.yardTurn} />}
      </div>
      <p className="muted equip-hint">3D의 「인양 위치」 핀을 드래그해 옮길 수 있습니다. 화면에서 숨긴 부재(H)는 미시공으로 보고 검토에서 제외합니다.</p>
      <button type="button" className="btn btn--sm btn--ghost" disabled={eq.reading} onClick={eq.again}>주변 지형·구조물 다시 검토</button>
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
        <span><strong>{c.name}{two ? ' ×2' : ''}</strong><small className="muted">{eq.chart?.machine === c.id ? `입력한 하중표 — ${eq.chart.name}` : `${c.model} 하중표`}</small></span>
        {use !== null ? <><b className="tabular"><small className="muted">부하율</small> {pct(use)}</b><UseBar use={use} limit={eq.limits.use} /></> : <b className="is-no">{f?.why ? WHY_TEXT[f.why] : '설치 위치 없음'}</b>}
      </button>
    );
  };
  const group = (two: boolean) => {
    const all = found.filter((f) => f.two === two), good = all.filter((f) => f.best), bad = all.filter((f) => !f.best && !on(f.crane, two)), alone = crane && pair === two && !good.some((f) => f.crane.id === crane.id) ? crane : null;
    if (!all.length && !alone) return null;
    return (
      <section className="equip-cranes" aria-label={two ? '2대 동시 인양' : '1대 인양'}>
        {long && <h4>{two ? '2대 동시 인양' : '1대 인양'}{!good.length && !eq.finding && <span className="muted">가능한 장비 없음</span>}</h4>}
        {good.map((f) => card(f.crane, two, f))}
        {alone && card(alone, two, all.find((f) => f.crane.id === alone.id))}
        {bad.length > 0 && <details className="equip-more"><summary>부적합 장비 {bad.length}개 기종</summary><ul>{bad.map((f) => <li key={f.crane.id}><span>{f.crane.name}</span><span className="muted">{f.why ? WHY_TEXT[f.why] : '설치 위치 없음'}</span></li>)}</ul></details>}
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
          ? <><b>등록된 크레인의 정격총하중을 초과합니다{long ? '(2대 동시 인양 포함)' : ''}.</b> 대형 장비를 투입한다면 해당 하중표를 입력해 검토하고, 불가하면 분할 인양이나 다른 가설공법을 검토하세요.</>
          : <><b>설치 가능한 크레인이 없습니다.</b> 인양 위치를 거치 위치 가까이 옮기거나, 간섭되는 미시공 부재를 숨기거나, 아래에서 장비를 선택해 직접 배치하세요.</>}</p>
      )}
      <label className="equip-other">장비 직접 선택
        <select value="" onChange={(e) => { const [id, n] = e.target.value.split('|'); if (id) void eq.chooseCrane(id, n === '2'); }}><option value="">선택…</option>{long ? <><optgroup label="1대 인양">{others(false)}</optgroup><optgroup label="2대 동시 인양">{others(true)}</optgroup></> : others(false)}</select>
      </label>
      {crane && st && (
        <>
          <h4>크레인 위치 {stands.length > 1 && <span className="mir-seg">{stands.map((_, i) => <button key={i} type="button" className={`btn btn--sm${active === i ? ' btn--primary' : ''}`} aria-pressed={active === i} onClick={() => eq.setActive(i)}>{i + 1}호기</button>)}</span>}</h4>
          <div className="equip-row">
            <button type="button" className={`btn btn--sm${eq.picking === 'stand' ? ' btn--primary' : ''}`} aria-pressed={eq.picking === 'stand'} onClick={() => eq.setPicking(eq.picking === 'stand' ? null : 'stand')}><UiIcon name="pin" size={14} /> {eq.picking === 'stand' ? '지반을 클릭하세요' : '3D에서 지정'}</button>
            {eq.moved && <button type="button" className="btn btn--sm" title="부하율·지장물·지반 고저차를 검토해 추천한 위치로 되돌립니다" onClick={eq.backToBest}>추천 위치로(부하율 {pct(bestUse(eq.shown!))})</button>}
          </div>
          <div className="equip-place">
            <label className="equip-num"><span>붐 길이</span>
              <select value={st.length} onChange={(e) => eq.set.length(who, Number(e.target.value))}>{crane.boom.lengths.map((v, i) => { const r = eq.plan ? reachOf(crane.chart.columns[i], needOf(eq.plan) / eq.limits.use) : null; return <option key={i} value={i}>{v} m{r ? ` (작업반경 ${r.from}~${r.to} m)` : ' (정격 초과)'}</option>; })}</select>
            </label>
            <Num label="차체 방향" title="3D의 회전 손잡이를 드래그해도 됩니다" value={st.turn} unit="°" step={15} min={-360} max={360} onChange={(v) => eq.set.turn(who, v)} />
          </div>
          <p className="muted equip-hint">{crane.chart.setup.ko ? `${crane.chart.setup.ko} — ` : ''}{crane.chart.url ? <a href={crane.chart.url} target="_blank" rel="noreferrer">{crane.chart.source}</a> : crane.chart.source}</p>
          <p className="equip-legend"><span className="muted">크레인 설치 가능 위치(부하율)</span>{[...SHADES, 1].map((v, i) => <span key={i}><i className={`is-${i}`} />{pct(v * eq.limits.use)} 이하</span>)}</p>
          <OwnChartBox eq={eq} />
        </>
      )}
      {eq.credit.home && <p className="muted equip-hint">장비 모델·하중표 출처: <a href={eq.credit.home} target="_blank" rel="noreferrer">OpenAEC Library</a>(OpenAEC Foundation), <a href="https://creativecommons.org/licenses/by/4.0/deed.ko" target="_blank" rel="noreferrer">CC BY 4.0</a> — 3D 모델은 경량화했습니다.</p>}
    </div>
  );
}

/** 실제 투입 장비의 하중표를 붙여 넣어 그 값으로 검토. */
function OwnChartBox({ eq }: { eq: Equip }) {
  const { crane, chart } = eq, [text, setText] = useState(''), [name, setName] = useState(''), [err, setErr] = useState('');
  if (!crane) return null;
  const put = () => {
    try { const columns: ChartColumn[] = parseChart(text); setErr(''); eq.set.chart({ machine: crane.id, name: name.trim() || '직접 입력한 하중표', columns }); } catch (e) { setErr(errMessage(e)); }
  };
  return (
    <details className="equip-more">
      <summary>{chart ? `입력한 하중표로 검토 중 — ${chart.name}` : '실제 투입 장비의 하중표로 검토'}</summary>
      {chart ? <><p className="muted">붐 길이 {chart.columns.map((c) => c.length).join(' · ')} m</p><button type="button" className="btn btn--sm" onClick={() => eq.set.chart(null)}>기본 하중표로 되돌리기</button></> : (
        <>
          <p className="muted">엑셀의 정격총하중표를 복사해 붙여넣으세요. 첫 행은 붐 길이(m), 첫 열은 작업반경(m), 값은 정격총하중(t)입니다. 제원이 가장 비슷한 크레인을 선택한 뒤 입력하세요.</p>
          <input type="text" placeholder="장비명(예: 하이드로 크레인 200 t)" aria-label="장비명" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          <textarea rows={5} aria-label="정격총하중표" placeholder={'\t13.2\t17.7\t22.2\n3\t133\t120\t98\n4\t118\t110\t92'} value={text} onChange={(e) => setText(e.target.value)} />
          {err && <p className="equip-err" role="alert">{err}</p>}
          <button type="button" className="btn btn--sm" disabled={!text.trim()} onClick={put}>입력한 하중표로 검토</button>
        </>
      )}
    </details>
  );
}

function CheckStep({ eq, onLook }: { eq: Equip; onLook: (c: Check) => void }) {
  const { review, limits, grade } = eq;
  if (!review || !grade) return <p className="muted equip-step">크레인을 배치하면 부하율·간섭·지반 조건을 검토합니다.</p>;
  return (
    <div className="equip-step">
      <div className={`equip-verdict is-${grade}`}><b>{MARK[grade]}</b><div><strong>{grade === 'ok' ? '검토 결과: 적합' : grade === 'warn' ? '검토 결과: 주의' : '검토 결과: 부적합(인양 불가)'}</strong><span className="tabular">{reason(review.checks) || `부하율 ${pct(review.use ?? 0)}`}</span></div></div>
      <ul className="equip-checks">
        {review.checks.map((c) => (
          <li key={c.key} className={`is-${c.grade}`}>
            <button type="button" disabled={c.cell === undefined || c.cell < 0} title={c.cell !== undefined && c.cell >= 0 ? '3D에서 위치 보기' : undefined} onClick={() => onLook(c)}>
              <i aria-label={GRADE_TEXT[c.grade]}>{MARK[c.grade]}</i><span>{CHECK_NAME[c.key]}{c.who ? ` (${c.who}호기)` : ''}</span><b className="tabular">{c.value}</b>{c.note && <small className="muted">{c.note}</small>}
            </button>
          </li>
        ))}
      </ul>
      <details className="equip-more"><summary>검토 기준 — 부하율 {pct(limits.use)} · 붐 이격 {m1(limits.boom)} · 여유고 {m1(limits.over)}</summary>
        <Num label="부하율 한도" value={Math.round(limits.use * 100)} unit="%" step={5} min={10} max={100} onChange={(v) => eq.set.limits({ ...limits, use: v / 100 })} />
        <Num label="붐–구조물 최소 이격거리" value={limits.boom} unit="m" max={20} onChange={(v) => eq.set.limits({ ...limits, boom: v })} />
        <Num label="인양물 통과 여유고" value={limits.over} unit="m" max={20} onChange={(v) => eq.set.limits({ ...limits, over: v })} />
      </details>
      <details className="equip-more" open={eq.lines.length > 0 || eq.picking === 'line'}><summary>인접 가공전선 {eq.lines.length ? `${eq.lines.length}개소` : '없음'}</summary>
        {eq.lines.map((l, i) => <p key={i} className="equip-line"><span className="tabular">{l.kv} kV · {m1(Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]))}</span><button type="button" className="ic-only" aria-label="가공전선 삭제" onClick={() => eq.set.dropLine(i)}><UiIcon name="x" size={14} /></button></p>)}
        <div className="equip-pairfields"><Num label="전압" value={eq.lineKv} unit="kV" onChange={eq.setLineKv} /><Num label="지상고" value={eq.lineHigh} unit="m" onChange={eq.setLineHigh} /></div>
        <button type="button" className={`btn btn--sm${eq.picking === 'line' ? ' btn--primary' : ''}`} aria-pressed={eq.picking === 'line'} onClick={() => eq.setPicking(eq.picking === 'line' ? null : 'line')}><UiIcon name="plus" size={14} /> {eq.picking === 'line' ? '전선 양 끝 하부 지반을 차례로 클릭하세요' : '가공전선 추가'}</button>
        <p className="muted equip-hint">이격거리 기준: 3 m 이상, 50 kV 초과 시 10 kV마다 10 cm 추가(산업안전보건기준에 관한 규칙 제322조).</p>
      </details>
      <label className="equip-memo">특기사항<textarea rows={2} value={eq.memo} maxLength={1000} placeholder="작업지휘자·신호수 배치, 지반 보강 등 — 작업계획서에 표기됩니다" onChange={(e) => eq.set.memo(e.target.value)} /></label>
      <p className="muted equip-hint">참고용 검토입니다. 통합모델에 모델링된 객체만 검토하며 지반지지력·풍하중·붐 처짐은 포함하지 않습니다. 실제 투입 장비의 하중표로 재검토하세요.</p>
    </div>
  );
}

