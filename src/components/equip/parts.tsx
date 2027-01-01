import { useState, type ReactNode } from 'react';
import { parseChart, reachOf } from '../../lib/equip/chart';
import type { Grade } from '../../lib/equip/lift';
import type { ChartColumn } from '../../lib/equip/machines';
import { SHADES } from '../../lib/equip/suggest';
import { errMessage } from '../../lib/errors';
import { UiIcon } from '../icons/UiIcon';
import { mostNeed, type Equip } from './useEquip';

/** 장비 운용 창의 두 작업 방식이 같이 쓰는 조각. */
export const MARK: Record<Grade, string> = { ok: '✓', warn: '!', no: '✕' };
export const pct = (v: number) => `${Math.round(v * 100)} %`;
export const m1 = (v: number) => `${v.toFixed(1)} m`;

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
export function UseBar({ use, limit }: { use: number; limit: number }) {
  return <i className={`equip-use${use > 1 ? ' is-no' : use > limit ? ' is-warn' : ''}`}><b style={{ width: `${Math.min(100, use * 100)}%` }} /><u style={{ left: `${limit * 100}%` }} /></i>;
}

/** 3D 에서 찍기 단추 — 누르면 다음 클릭을 기다린다. */
export function PickButton({ eq, what, children, busy }: { eq: Equip; what: 'yard' | 'stand' | 'member'; children: ReactNode; busy: string }) {
  const on = eq.picking === what;
  return <button type="button" className={`btn btn--sm${on ? ' btn--primary' : ''}`} aria-pressed={on} onClick={() => eq.setPicking(on ? null : what)}><UiIcon name={what === 'member' ? 'plus' : 'pin'} size={14} /> {on ? busy : children}</button>;
}

/** 달기구·줄걸이와 상부 후속 시공 부재 — 부재가 여럿이면 모두에 같이 쓴다. */
export function RigBox({ eq }: { eq: Equip }) {
  return (
    <>
      <Num label="달기구 중량" value={eq.gear} unit="t" title="훅블록·와이어로프·샤클·스프레더빔 등(크레인 1대 기준). 정격총하중에는 달기구 중량이 포함됩니다" onChange={eq.set.gear} />
      <Num label="줄걸이 높이" value={eq.sling} unit="m" min={0.5} title="부재 상단에서 훅까지의 높이" onChange={eq.set.sling} />
      <label className="equip-check"><input type="checkbox" checked={eq.hideAbove} onChange={(e) => eq.set.hideAbove(e.target.checked)} /> <span title="바닥판·궤도·전철주처럼 이 부재 상부에 시공될 부재는 미시공으로 보고 검토에서 제외합니다">상부 후속 시공 부재 제외{eq.over.length > 0 && <small className="muted"> — {eq.over.length.toLocaleString()}개 제외됨</small>}</span></label>
    </>
  );
}

/** 인양 위치(트레일러·야적). */
export function YardBox({ eq }: { eq: Equip }) {
  return (
    <>
      <h4>인양 위치</h4>
      <label className="equip-check"><input type="checkbox" checked={eq.onTruck} onChange={(e) => eq.set.onTruck(e.target.checked)} /> 트레일러에서 직접 인양(하차·야적 없음)</label>
      <div className="equip-row">
        <PickButton eq={eq} what="yard" busy="지반을 클릭하세요">3D에서 지정</PickButton>
        {eq.yard && <Num label="방향" value={eq.yard.turn} unit="°" step={5} min={-180} max={180} onChange={eq.set.yardTurn} />}
      </div>
      <p className="muted equip-hint">3D의 「인양 위치」 핀을 드래그해 옮길 수 있습니다. 화면에서 숨긴 부재(H)는 미시공으로 보고 검토에서 제외합니다.</p>
      <button type="button" className="btn btn--sm btn--ghost" disabled={eq.reading} onClick={eq.again}>주변 지형·구조물 다시 검토</button>
    </>
  );
}

/** 크레인 위치·붐 길이·차체 방향. `children` 은 「3D에서 지정」 옆의 단추. */
export function StandBox({ eq, children }: { eq: Equip; children?: ReactNode }) {
  const { crane, stands, active } = eq, st = stands[active] ?? stands[0], who = stands[active] ? active : 0, need = mostNeed(eq.lifts);
  if (!crane || !st) return null;
  const range = (i: number) => { const r = need ? reachOf(crane.chart.columns[i], need / eq.limits.use) : null; return r ? ` (작업반경 ${r.from}~${r.to} m)` : need ? ' (정격 초과)' : ''; };
  // 붐 길이 자동은 장비 기준에서, 또는 부재 기준에서 크레인을 옮긴 뒤에만 움직인다(추천 위치는 붐 길이까지 찾은 것이다).
  return (
    <>
      <h4>크레인 위치 {eq.pair && <span className="mir-seg">{[0, 1].map((i) => <button key={i} type="button" className={`btn btn--sm${active === i ? ' btn--primary' : ''}`} aria-pressed={active === i} disabled={!stands[i]} onClick={() => eq.setActive(i)}>{i + 1}호기</button>)}</span>}</h4>
      <div className="equip-row"><PickButton eq={eq} what="stand" busy="지반을 클릭하세요">3D에서 지정</PickButton>{children}</div>
      <div className="equip-place">
        <label className="equip-num"><span>붐 길이</span>
          <select value={eq.auto ? -1 : st.length} onChange={(e) => eq.set.length(who, Number(e.target.value))}>
            <option value={-1}>자동{eq.auto && ` — ${crane.boom.lengths[st.length]} m${range(st.length)}`}</option>
            {crane.boom.lengths.map((v, i) => <option key={i} value={i}>{v} m{range(i)}</option>)}
          </select>
        </label>
        <Num label="차체 방향" title="3D의 회전 손잡이를 드래그해도 됩니다" value={st.turn} unit="°" step={15} min={-360} max={360} onChange={(v) => eq.set.turn(who, v)} />
      </div>
      <p className="muted equip-hint">{crane.chart.setup.ko ? `${crane.chart.setup.ko} — ` : ''}{crane.chart.url ? <a href={crane.chart.url} target="_blank" rel="noreferrer">{crane.chart.source}</a> : crane.chart.source}</p>
      {eq.shown && <p className="equip-legend"><span className="muted">크레인 설치 가능 위치(부하율)</span>{[...SHADES, 1].map((v, i) => <span key={i}><i className={`is-${i}`} />{pct(v * eq.limits.use)} 이하</span>)}</p>}
    </>
  );
}

/** 실제 투입 장비의 하중표를 붙여 넣어 그 값으로 검토. */
export function OwnChartBox({ eq }: { eq: Equip }) {
  const { crane, chart } = eq, [text, setText] = useState(''), [name, setName] = useState(''), [err, setErr] = useState('');
  if (!crane) return null;
  const put = () => {
    try { const columns: ChartColumn[] = parseChart(text); setErr(''); eq.set.chart({ machine: crane.id, name: name.trim() || '직접 입력한 하중표', columns }); } catch (e) { setErr(errMessage(e)); }
  };
  return (
    <details className="equip-more">
      <summary>{chart ? `입력한 하중표로 검토 중 — ${chart.name}` : '실제 투입 장비의 하중표로 검토'}</summary>
      {chart ? <><p className="muted">붐 길이 {chart.columns.map((c) => c.length).join(' · ')} m</p><button type="button" className="btn btn--sm" onClick={() => eq.set.chart(null)}>기본 하중표 적용</button></> : (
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

export function Credit({ eq }: { eq: Equip }) {
  return eq.credit.home ? <p className="muted equip-hint">장비 모델·하중표 출처: <a href={eq.credit.home} target="_blank" rel="noreferrer">OpenAEC Library</a>(OpenAEC Foundation), <a href="https://creativecommons.org/licenses/by/4.0/deed.ko" target="_blank" rel="noreferrer">CC BY 4.0</a> — 3D 모델은 경량화했습니다.</p> : null;
}
