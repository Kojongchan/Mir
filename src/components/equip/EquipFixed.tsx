import { needOf } from '../../lib/equip/lift';
import { maxLoad, type Crane } from '../../lib/equip/machines';
import { GRADE_TEXT } from '../../lib/equip/sheet';
import { WHY_TEXT } from '../../lib/equip/suggest';
import { UiIcon } from '../icons/UiIcon';
import { Credit, MARK, Num, OwnChartBox, PickButton, RigBox, StandBox, UseBar, YardBox, m1, pct } from './parts';
import type { Equip } from './useEquip';

/** 장비 기준(D59)의 두 걸음: 크레인을 한 위치에 고정하고, 인양할 부재를 순서대로 고른다. */

/** 투입 장비: 대수와 기종. */
export function CranePick({ eq }: { eq: Equip }) {
  const { crane, pair } = eq, all = [...eq.cranes].sort((a, b) => maxLoad(a) - maxLoad(b)), name = (c: Crane) => `${c.name} · ${c.model}`;
  const options = (kind: Crane['kind']) => all.filter((c) => c.kind === kind).map((c) => <option key={c.id} value={c.id}>{name(c)}</option>);
  return (
    <div className="equip-pick">
      <span className="mir-seg" role="group" aria-label="크레인 대수">
        {[false, true].map((two) => <button key={String(two)} type="button" className={`btn btn--sm${pair === two ? ' btn--primary' : ''}`} aria-pressed={pair === two} onClick={() => { if (crane && pair !== two) void eq.chooseCrane(crane.id, two); }}>{two ? '2대 동시 인양' : '1대 인양'}</button>)}
      </span>
      <select aria-label="크레인 기종" value={crane?.id ?? ''} onChange={(e) => void eq.chooseCrane(e.target.value, pair)}>
        {!crane && <option value="">기종 선택…</option>}
        <optgroup label="하이드로 크레인">{options('mobile')}</optgroup><optgroup label="크롤러 크레인">{options('crawler')}</optgroup>
      </select>
      {crane && <p className="muted equip-hint tabular">최대 정격총하중 {maxLoad(crane)} t · 붐 길이 {crane.boom.lengths[0]}~{crane.boom.lengths[crane.boom.lengths.length - 1]} m</p>}
    </div>
  );
}

export function FixedCraneStep({ eq }: { eq: Equip }) {
  const { crane, pair, compare, stands } = eq, fits = compare.filter((c) => c.use !== null && !c.why), rest = compare.filter((c) => !fits.includes(c) && c.crane.id !== crane?.id);
  const cards = compare.filter((c) => fits.includes(c) || c.crane.id === crane?.id).sort((a, b) => maxLoad(a.crane) - maxLoad(b.crane));
  return (
    <div className="equip-step">
      <h4>투입 장비</h4>
      <CranePick eq={eq} />
      {stands.length < (pair ? 2 : 1) && <p className="equip-none">{pair ? `${stands.length + 1}호기를` : '크레인을'} 설치할 지반을 3D에서 클릭하세요. 설치 후 핀을 드래그해 옮길 수 있습니다.</p>}
      <StandBox eq={eq}>
        {eq.members.length > 0 && eq.full && <button type="button" className="btn btn--sm" disabled={eq.finding || eq.reading} title="선택한 기종을 한 번 설치해 인양 부재를 모두 인양할 수 있는 위치를 찾아 옮깁니다" onClick={() => void eq.findSpot()}>전체 부재를 인양할 위치 찾기</button>}
      </StandBox>
      {!stands.length && <PickButton eq={eq} what="stand" busy="지반을 클릭하세요">3D에서 지정</PickButton>}
      {cards.length > 0 && (
        <section className="equip-cranes" aria-label="기종별 부하율">
          <h4>기종별 부하율 <span className="muted">현재 위치, 가장 불리한 부재</span></h4>
          {cards.map(({ crane: c, use, why }) => (
            <button key={c.id} type="button" className="equip-crane" aria-pressed={c.id === crane?.id} onClick={() => { if (c.id !== crane?.id) void eq.chooseCrane(c.id, pair); }}>
              <span><strong>{c.name}{pair ? ' ×2' : ''}</strong><small className="muted">{eq.chart?.machine === c.id ? `입력한 하중표 — ${eq.chart.name}` : `${c.model} 하중표`}</small></span>
              {use !== null ? <><b className="tabular"><small className="muted">부하율</small> {pct(use)}</b><UseBar use={use} limit={eq.limits.use} /></> : <b className="is-no">{WHY_TEXT[why ?? 'load']}</b>}
            </button>
          ))}
          {rest.length > 0 && <details className="equip-more"><summary>부적합 장비 {rest.length}개 기종</summary><ul>{rest.map((c) => <li key={c.crane.id}><span>{c.crane.name}</span><span className="muted">{c.use !== null ? `부하율 ${pct(c.use)}` : WHY_TEXT[c.why ?? 'load']}</span></li>)}</ul></details>}
        </section>
      )}
      <OwnChartBox eq={eq} />
      <Credit eq={eq} />
    </div>
  );
}

/** 인양 부재 목록: 인양 순서대로 부재마다의 작업반경·부하율·판정. */
export function LiftsStep({ eq }: { eq: Equip }) {
  const { lifts, cur, member: m, kin } = eq, now = lifts[cur];
  return (
    <div className="equip-step">
      <div className="equip-row">
        <PickButton eq={eq} what="member" busy="부재를 순서대로 클릭하세요">부재 추가</PickButton>
        {kin.length > 0 && <button type="button" className="btn btn--sm" title="모델에서 같은 유형이고 현재 크레인의 작업반경과 정격총하중 안에 있는 부재를 모두 추가합니다" onClick={eq.addKin}>작업반경 내 동일 유형 {kin.length}개 추가</button>}
      </div>
      {!lifts.length ? <p className="equip-none">3D에서 인양할 부재를 <b>인양 순서대로</b> 클릭하세요. 모델 트리에서 부재 유형을 선택하면 해당 부재가 모두 추가됩니다.</p> : (
        <>
          <div className="equip-lifts">
            <p className="equip-lifts__h muted" aria-hidden><span>순서</span><span>인양 부재</span><span>작업반경</span><span>부하율</span></p>
            <ol aria-label="인양 순서">
              {lifts.map((l, k) => {
                const on = k === cur, far = l.radii && Math.max(...l.radii.flatMap((r) => [r.pick, r.place])), use = l.review?.use;
                return (
                  <li key={l.member.key} className={on ? 'is-on' : undefined}>
                    <button type="button" className="equip-lift" aria-current={on || undefined} title={l.member.name} onClick={() => eq.look(k)}>
                      <i className={`equip-no is-${l.grade ?? 'wait'}`}>{k + 1}</i><span><strong>{l.member.name}</strong><small className="muted tabular">{l.load > 0 ? `${l.load.toLocaleString('ko-KR')} t` : '중량 미입력'} · L {m1(l.member.size[0])}</small></span>
                      <span className="tabular">{far ? m1(far) : '—'}</span>
                      <b className={`tabular equip-grade is-${l.grade ?? 'wait'}`}>{!l.plan ? '—' : !l.review ? '검토 중' : use === null || use === undefined ? '정격 밖' : pct(use)}{l.grade && <small>{GRADE_TEXT[l.grade]}</small>}</b>
                    </button>
                    {on && (
                      <div className="equip-lift__do">
                        <button type="button" className="btn btn--sm" disabled={k === 0} onClick={() => eq.set.move(k, -1)}>앞 순서로</button>
                        <button type="button" className="btn btn--sm" disabled={k === lifts.length - 1} onClick={() => eq.set.move(k, 1)}>뒤 순서로</button>
                        <button type="button" className="btn btn--sm" onClick={() => eq.set.drop(k)}><UiIcon name="x" size={13} /> 제외</button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          </div>
          {lifts.length > 1 && <button type="button" className="btn btn--sm" title="먼 부재부터 거치하면 먼저 거치한 부재 위로 넘기는 작업이 줄어듭니다" onClick={eq.set.farFirst}>작업반경이 큰 부재부터 정렬</button>}
          <p className="muted equip-hint">앞 순서의 부재는 거치된 상태로 보고 뒤 순서의 간섭·양정을 검토합니다.</p>
          {m && now && (
            <>
              <h4>{cur + 1}번 부재</h4>
              <div className="equip-member"><div><strong title={m.name}>{m.name}</strong><span className="muted tabular">L {m.size[0].toFixed(1)} × B {m.size[1].toFixed(1)} × H {m1(m.depth)}{now.plan ? ` · 총 인양하중 ${needOf(now.plan).toFixed(1)} t${eq.pair ? '(1대)' : ''}` : ''}</span></div></div>
              <Num label={eq.alike.length > 1 ? `부재 중량(동일 규격 ${eq.alike.length}개)` : '부재 중량'} value={eq.load} unit="t" title="규격과 중량이 같은 부재에는 함께 적용됩니다" onChange={eq.set.load} />
              <p className="muted equip-hint">{eq.load > 0 ? eq.how : '모델 속성에 중량·체적이 없습니다 — 설계도서의 부재 중량을 입력하세요.'}</p>
            </>
          )}
          <h4>공통 조건 <span className="muted">모든 부재에 적용</span></h4>
          <RigBox eq={eq} />
          <YardBox eq={eq} />
        </>
      )}
    </div>
  );
}

/** 검토 걸음의 머리: 부재 전체의 판정과, 볼 부재 고르기. */
export function LiftChips({ eq }: { eq: Equip }) {
  return (
    <div className="equip-chips" role="group" aria-label="검토할 부재">
      {eq.lifts.map((l, k) => <button key={l.member.key} type="button" className={`equip-no is-${l.grade ?? 'wait'}`} aria-pressed={k === eq.cur} title={`${k + 1}번 ${l.member.name}${l.grade ? ` — ${GRADE_TEXT[l.grade]}` : ''}`} aria-label={`${k + 1}번 부재${l.grade ? ` ${GRADE_TEXT[l.grade]}` : ''}`} onClick={() => eq.look(k)}>{k + 1}{l.grade && <small aria-hidden>{MARK[l.grade]}</small>}</button>)}
    </div>
  );
}
