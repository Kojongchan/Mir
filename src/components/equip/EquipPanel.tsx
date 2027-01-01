import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CHECK_NAME, reason, worst, type Check, type Grade } from '../../lib/equip/lift';
import { maxLoad, type Crane } from '../../lib/equip/machines';
import { GRADE_TEXT } from '../../lib/equip/sheet';
import { WHY_TEXT, type Found } from '../../lib/equip/suggest';
import { UiIcon } from '../icons/UiIcon';
import { CranePick, FixedCraneStep, LiftChips, LiftsStep } from './EquipFixed';
import { Credit, MARK, Num, OwnChartBox, PickButton, RigBox, StandBox, UseBar, YardBox, m1, pct } from './parts';
import type { Equip, Way } from './useEquip';

type Step = 'member' | 'crane' | 'check';
/** 작업 방식 둘 — 걸음의 순서가 다르다. */
const WAYS: { id: Way; name: string; text: string; steps: Step[] }[] = [
  { id: 'member', name: '부재 기준', text: '인양 부재를 선택하면 적정 크레인과 설치 위치를 제안', steps: ['member', 'crane', 'check'] },
  { id: 'crane', name: '장비 기준', text: '크레인을 배치해 고정하고, 부재를 순서대로 선택해 인양', steps: ['crane', 'member', 'check'] },
];

const bestUse = (f: Found) => Math.max(...f.best!.map((s) => s.use));

/** 오른쪽 창(D57·D59): 작업 방식을 고르고, 인양 부재 · 크레인 배치 · 안전성 검토를 한 번에 한 단계씩. */
export function EquipPanel({ eq, canEdit, onLook, onSheet }: { eq: Equip; canEdit: boolean; onLook: (c: Check) => void; onSheet: () => void }) {
  const [step, setStep] = useState<Step>('member'), [list, setList] = useState(false);
  const { way, member, crane, grade, plan, full, planId } = eq, fixed = way === 'crane', first = fixed ? !eq.stands.length && !member : !member;
  // 저절로 넘어가기 — 부재 기준: 부재를 고르면 ①, 크레인을 찾으면 ②. 장비 기준: 크레인을 세우면 ②. 저장한 계획을 열면 ③. 사람이 걸음을 골랐으면 그대로 둔다.
  const chosen = useRef(false), seen = useRef<unknown>(null), mark = fixed ? `${way}|${planId ?? ''}` : member;
  useEffect(() => { if (seen.current === mark) return; seen.current = mark; chosen.current = false; setList(false); setStep(planId ? 'check' : fixed ? 'crane' : 'member'); }, [mark, planId, fixed]);
  const got = fixed ? full : !!plan;
  useEffect(() => { if (got && !chosen.current && !planId) setStep((s) => (fixed ? 'member' : s === 'member' ? 'crane' : s)); }, [got, member, fixed, planId]);
  const go = (s: Step) => { chosen.current = true; setStep(s); };
  const plans = eq.plans ?? [], n = eq.lifts.length;
  const swap = (w: Way) => { if (w === way) return; if (w === 'member' && n > 1 && !window.confirm(`부재 기준은 부재 1개를 검토합니다. ${eq.cur + 1}번 부재만 남기고 인양 순서의 나머지 ${n - 1}개를 제외할까요?`)) return; eq.setWay(w); };
  const steps: Record<Step, { name: string; now: ReactNode }> = {
    member: { name: '인양 부재', now: !member ? '선택' : fixed ? `${n}개` : `${eq.load.toLocaleString('ko-KR')} t` },
    crane: { name: '크레인 배치', now: crane && (plan || (fixed && full)) ? `${crane.name.match(/[\d.]+ t$/)?.[0] ?? crane.name}${eq.pair ? ' ×2' : ''}` : eq.reading || eq.finding ? '검토 중' : '—' },
    check: { name: '안전성 검토', now: grade ? <span className={`equip-grade is-${grade}`}>{GRADE_TEXT[grade]}</span> : '—' },
  };
  const planList = plans.length > 0 && (
    <ul className="equip-plans" aria-label="저장된 작업계획">
      {plans.map((p) => (
        <li key={p.id} className={p.id === planId ? 'is-on' : undefined}>
          <button type="button" onClick={() => { setList(false); void eq.open(p.id); }}><strong>{p.title}</strong><span className="muted tabular">{[p.work_date ?? '작업일 미정', p.author, p.result?.lifts && `부재 ${p.result.lifts.length}개`, p.result?.use != null ? `부하율 ${pct(p.result.use)}` : ''].filter(Boolean).join(' · ')}</span></button>
          {canEdit && <button type="button" className="ic-only" title="작업계획 삭제" aria-label={`${p.title} 삭제`} onClick={() => { if (window.confirm(`「${p.title}」 작업계획을 삭제할까요? 복구할 수 없습니다.`)) void eq.remove(p.id); }}><UiIcon name="x" size={14} /></button>}
        </li>
      ))}
    </ul>
  );
  return (
    <aside className="equip-panel" aria-label="장비 운용">
      <header className="equip-panel__h">
        <strong>{planId ? eq.title : '장비 운용'}</strong>
        <div className="spacer" />
        {!first && plans.length > 0 && <button type="button" className={`btn btn--sm${list ? ' btn--primary' : ''}`} aria-pressed={list} onClick={() => setList((v) => !v)}>저장된 계획 {plans.length}</button>}
        {!first && <button type="button" className="btn btn--sm" title="새 작업계획 — 처음부터 다시 선택" onClick={() => { chosen.current = false; seen.current = null; setStep(fixed ? 'crane' : 'member'); setList(false); eq.reset(); }}>새 계획</button>}
      </header>
      <div className={`equip-way${first ? ' is-wide' : ''}`} role="group" aria-label="작업 방식">
        {WAYS.map((w) => <button key={w.id} type="button" aria-pressed={way === w.id} title={first ? undefined : w.text} onClick={() => swap(w.id)}><b>{w.name}</b>{first && <span>{w.text}</span>}</button>)}
      </div>
      {first ? (
        <div className="equip-start">
          {fixed ? (
            <>
              <p className="equip-start__lead">기종을 선택하고 3D에서 <b>크레인을 설치할 지반</b>을 클릭하세요.</p>
              <CranePick eq={eq} />
              <div className="equip-row"><PickButton eq={eq} what="stand" busy="지반을 클릭하세요">설치 위치 지정</PickButton></div>
              <p className="muted">이어서 인양할 부재를 순서대로 선택하면 부재별 작업반경·부하율·간섭을 검토하고, 인양 순서대로 재생합니다. 크레인을 옮기면 모든 부재의 결과가 바로 다시 계산됩니다.</p>
            </>
          ) : (
            <>
              <p className="equip-start__lead">3D에서 <b>인양할 부재</b>를 선택하세요.</p>
              <p className="muted">부재 중량과 규격은 모델 속성에서 읽고, 주변 지형·구조물을 검토해 <b>적정 크레인과 설치 위치</b>를 제안합니다. 이후 장비와 위치를 바꾸면서 부하율과 간섭 여부를 바로 확인할 수 있습니다.</p>
            </>
          )}
          {eq.plans && plans.length > 0 && <h4>저장된 작업계획</h4>}
          {planList}
        </div>
      ) : list ? <div className="equip-panel__body">{planList}</div> : (
        <>
          <nav className="equip-steps" aria-label="검토 단계">
            {WAYS.find((w) => w.id === way)!.steps.map((s, i) => <button key={s} type="button" aria-current={step === s ? 'step' : undefined} onClick={() => go(s)}><i>{i + 1}</i><span>{steps[s].name}<b className="tabular">{steps[s].now}</b></span></button>)}
          </nav>
          <div className="equip-panel__body">
            {step === 'member' && (fixed ? <LiftsStep eq={eq} /> : <MemberStep eq={eq} />)}
            {step === 'crane' && (fixed ? <FixedCraneStep eq={eq} /> : <CraneStep eq={eq} />)}
            {step === 'check' && <CheckStep eq={eq} onLook={onLook} />}
          </div>
        </>
      )}
      {(eq.note || eq.reading || eq.finding || eq.error) && (
        <p className={`equip-note${eq.error ? ' is-error' : ''}`} role={eq.error ? 'alert' : 'status'}>
          {eq.error || <><i className="equip-spin" aria-hidden />{eq.note || (eq.reading ? `주변 지형·구조물 검토 중…${eq.left ? ` 상세 모델 ${eq.left}개 수신 대기` : ''}` : fixed ? '설치 가능 위치 검토 중…' : `적정 크레인 검토 중…${eq.found.length ? ` ${eq.found.length}개 기종 완료` : ''}`)}</>}
          {eq.error && <button type="button" className="ic-only" aria-label="알림 닫기" onClick={() => eq.setError('')}><UiIcon name="x" size={14} /></button>}
        </p>
      )}
      {eq.tip && !eq.error && !eq.note && !eq.reading && !eq.finding && <p className="equip-note" role="status">{eq.tip}<button type="button" className="ic-only" aria-label="알림 닫기" onClick={() => eq.setTip('')}><UiIcon name="x" size={14} /></button></p>}
      {member && eq.savable && !list && (
        <footer className="equip-panel__f">
          <div className="equip-save">
            <input type="text" aria-label="작업계획명" placeholder={eq.name0} value={eq.title} maxLength={120} disabled={!canEdit} onChange={(e) => eq.set.title(e.target.value)} />
            <input type="date" aria-label="작업일" title="작업일 — 해당일 TBM에서 이 작업계획을 불러올 수 있습니다" value={eq.day ?? ''} disabled={!canEdit} onChange={(e) => eq.set.day(e.target.value || null)} />
          </div>
          <div className="equip-save">
            {canEdit && <button type="button" className={`btn btn--sm${eq.dirty || !planId ? ' btn--primary' : ''}`} disabled={eq.saving || (!!planId && !eq.dirty)} onClick={() => void eq.save()}>{eq.saving ? '저장 중…' : planId && !eq.dirty ? '저장됨' : '저장'}</button>}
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
      <RigBox eq={eq} />
      <YardBox eq={eq} />
    </div>
  );
}

function CraneStep({ eq }: { eq: Equip }) {
  const { found, crane, stands, pair } = eq, long = (eq.member?.size[0] ?? 0) >= 8;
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
      <StandBox eq={eq}>
        {eq.moved && <button type="button" className="btn btn--sm" title="부하율·지장물·지반 고저차를 검토한 추천 위치로 변경합니다" onClick={eq.backToBest}>추천 위치로(부하율 {pct(bestUse(eq.shown!))})</button>}
      </StandBox>
      {crane && stands.length > 0 && (
        <>
          <button type="button" className="btn btn--sm" title="크레인과 인양 위치를 그대로 두고, 같은 위치에서 다른 부재도 순서대로 인양합니다(장비 기준)" onClick={() => eq.setWay('crane')}>이 위치에서 다른 부재도 인양(장비 기준)</button>
          <OwnChartBox eq={eq} />
        </>
      )}
      <Credit eq={eq} />
    </div>
  );
}

function CheckStep({ eq, onLook }: { eq: Equip; onLook: (c: Check) => void }) {
  const { review, limits, grade, lifts, way } = eq, many = way === 'crane' && lifts.length > 0;
  if (!grade || (!review && !many)) return <p className="muted equip-step">{way === 'crane' && !lifts.length ? '크레인을 배치하고 인양 부재를 추가하면 부하율·간섭·지반 조건을 검토합니다.' : '크레인을 배치하면 부하율·간섭·지반 조건을 검토합니다.'}</p>;
  const count = (g: Grade) => lifts.filter((l) => l.grade === g).length, own = review && worst(review.checks);
  return (
    <div className="equip-step">
      <div className={`equip-verdict is-${grade}`}><b>{MARK[grade]}</b><div><strong>{grade === 'ok' ? '검토 결과: 적합' : grade === 'warn' ? '검토 결과: 주의' : `검토 결과: 부적합${many ? ' 부재 있음' : '(인양 불가)'}`}</strong><span className="tabular">{many ? `인양 부재 ${lifts.length}개 — 적합 ${count('ok')} · 주의 ${count('warn')} · 부적합 ${count('no')}` : reason(review!.checks) || `부하율 ${pct(review!.use ?? 0)}`}</span></div></div>
      {eq.rough && <p className="equip-rough"><span>상세 모델 데이터를 일부 받지 못한 상태의 검토 결과입니다.</span><button type="button" className="btn btn--sm" disabled={eq.reading} onClick={eq.again}>다시 검토</button></p>}
      {many && <><LiftChips eq={eq} /><p className="equip-now"><b>{eq.cur + 1}번 부재 {eq.member?.name}</b>{own ? <span className={`equip-grade is-${own}`}>{GRADE_TEXT[own]}</span> : <span className="muted">부재 중량 미입력</span>}{own && reason(review.checks) && <small className="muted">{reason(review.checks)}</small>}</p></>}
      <ul className="equip-checks">
        {(review?.checks ?? []).map((c) => (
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
        <button type="button" className={`btn btn--sm${eq.picking === 'line' ? ' btn--primary' : ''}`} aria-pressed={eq.picking === 'line'} onClick={() => eq.setPicking(eq.picking === 'line' ? null : 'line')}><UiIcon name="plus" size={14} /> {eq.picking === 'line' ? '가공전선 양 끝의 하부 지반을 차례로 클릭하세요' : '가공전선 추가'}</button>
        <p className="muted equip-hint">이격거리 기준: 3 m 이상, 50 kV 초과 시 10 kV마다 10 cm 추가(산업안전보건기준에 관한 규칙 제322조).</p>
      </details>
      <label className="equip-memo">특기사항<textarea rows={2} value={eq.memo} maxLength={1000} placeholder="작업지휘자·신호수 배치, 지반 보강 등 — 작업계획서에 표기됩니다" onChange={(e) => eq.set.memo(e.target.value)} /></label>
      <p className="muted equip-hint">참고용 검토입니다. 통합모델에 모델링된 객체만 검토하며 지반지지력·풍하중·붐 처짐은 포함하지 않습니다. 실제 투입 장비의 하중표로 재검토하세요.</p>
    </div>
  );
}

