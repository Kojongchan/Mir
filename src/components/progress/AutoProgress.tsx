import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { deleteMonthlyRecord, saveMonthlyRecord, type MonthlyRecord } from '../../lib/dashboard';
import { errMessage } from '../../lib/errors';
import { currentLine, monthLines, unmeasuredText, type MonthLine, type ProgressGap, type SiteProgress } from '../../lib/sim45d/siteProgress';
import { unpricedText } from '../../lib/sim45d/p6Cost';
import type { SiteProgressLoad } from '../../lib/sim45d/siteProgressData';
import { TrendChart } from '../TrendChart';
import { won } from '../sim45d/ProgressChart';

const GAPS = [
  { key: 'missing', label: '실적 미입력', note: '계획상 완료되었으나 실적이 없어 0 %로 산정합니다. 시공했다면 해당일 공사일보에 입력하세요 — 공사일보 일자가 실적 일자로 적용됩니다.' },
  { key: 'overdue', label: '지연', note: '착수 후 계획 종료일이 지났으나 미완료 상태입니다.' },
  { key: 'unmeasured', label: '진도율 없음', note: '착수 실적만 있고 진도율이 없어 0 %로 산정합니다. 공사일보에 진도율(%)을 입력하면 반영됩니다.' },
] as const;
type GapKey = (typeof GAPS)[number]['key'];
const GAPS_SHOWN = 8;
const diffText = (d: number) => `${d > 0 ? '+' : ''}${d.toFixed(1)}`;
const md = (iso: string) => (iso ? iso.slice(2).replace(/-/g, '.') : '—');

/** 이 공정률이 무엇을 잰 것인지 한 줄 — 어느 구조물·무엇으로 쟀는지 늘 밝힌다(D46). */
export function basisText(p: SiteProgress): string {
  const names = p.targets.length === 1 ? p.targets[0].name : `구조물 ${p.targets.length}개`;
  const from = new Set(p.targets.map((t) => t.basis));
  if (p.weighted) return `${names} · ${from.size === 1 && from.has('p6') ? 'P6 계약금액' : '공사비'} ${won(p.total)}원 기준${from.size > 1 && from.has('p6') ? '(수량분개 · P6 계약금액)' : ''}`;
  // 공사비가 있는 구조물과 없는 구조물은 더할 수 없어 모두 기간으로 잰다 — 무엇이 없는지 밝힌다.
  const without = p.targets.filter((t) => !t.basis);
  return `${names} · 작업 기간 기준(${without.length && without.length < p.targets.length ? `「${without[0].name}」${without.length > 1 ? ` 외 ${without.length - 1}개소` : ''}에 공사비가 없음` : '공사비 배분 전'})`;
}

/**
 * 공정현황의 자동 공정률(방향 문서 2단계, TBM 시험 메뉴를 켠 현장만): 공정표(계획)와 실적(공사일보 진도율·모델 속성·P6)에서 계산한다.
 * 손 입력은 「고치기」로만 — 고친 달은 고친 값을 쓰고 자동 값을 곁에 보여 주며, 언제든 자동으로 되돌린다.
 */
export function AutoProgress({ projectId, load, monthly, canEdit, onChanged }: {
  projectId: string; load: SiteProgressLoad; monthly: readonly MonthlyRecord[]; canEdit: boolean; onChanged: () => Promise<unknown>;
}) {
  const p = load.progress;
  const lines = useMemo(() => monthLines(p?.months ?? [], monthly), [p, monthly]);
  const [allMonths, setAllMonths] = useState(false);
  const [gap, setGap] = useState<GapKey | null>(null);
  const [draft, setDraft] = useState<{ ym: string; planned: string; actual: string; billing: string } | null>(null);
  const [msg, setMsg] = useState('');
  if (!p) return null;

  const now = currentLine(lines);
  const planned = now?.planned ?? p.planned, actual = now ? now.actual : p.actual;
  const diff = actual === null ? null : actual - planned;
  const curAt = Math.max(0, lines.findIndex((l) => l.current));
  const shown = allMonths ? lines : lines.slice(Math.max(0, curAt - 5), curAt + 3);
  const openGap = gap ?? GAPS.find((g) => p[g.key].length)?.key ?? 'missing';

  const save = async () => {
    if (!draft) return;
    const n = (s: string) => Number(s);
    if (![draft.planned, draft.actual, draft.billing].every((s) => s.trim() !== '' && Number.isFinite(n(s)))) { setMsg('모든 값을 입력하세요.'); return; }
    try {
      await saveMonthlyRecord(projectId, draft.ym, { planned_pct: n(draft.planned), actual_pct: n(draft.actual), billing_amount: Math.round(n(draft.billing)) });
      await onChanged(); setDraft(null); setMsg(`${draft.ym} 값을 수정했습니다. 「자동 계산 적용」을 클릭하면 복원됩니다.`);
    } catch (e) { setMsg(`저장 실패: ${errMessage(e)}`); }
  };
  const revert = async (l: MonthLine) => {
    if (!l.editId || !window.confirm(`${l.ym} 의 수정한 값(계획 ${l.planned}% · 실적 ${l.actual ?? '—'}%)을 삭제하고 자동 계산 값으로 복원할까요?`)) return;
    try { await deleteMonthlyRecord(l.editId); await onChanged(); setMsg(`${l.ym} 을 자동 값으로 복원했습니다.`); } catch (e) { setMsg(`복원 실패: ${errMessage(e)}`); }
  };

  return (
    <>
      <section className="card auto-prog" aria-label="공정률">
        <header className="auto-prog__head">
          <h3>공정률 <span className="auto-prog__tag">자동 계산</span></h3>
          <span className="muted">{basisText(p)}</span>
        </header>
        <div className="auto-prog__kpis">
          <div><span>계획</span><b className="tabular">{planned.toFixed(1)}<small>%</small></b></div>
          <div><span>실적</span><b className="tabular">{actual === null ? '—' : <>{actual.toFixed(1)}<small>%</small></>}</b></div>
          <div className={diff === null ? '' : diff < 0 ? 'is-behind' : 'is-ahead'}><span>차이</span><b className="tabular">{diff === null ? '—' : <>{diffText(diff)}<small>%p</small></>}</b></div>
          <p className="muted">
            금일 기준입니다. 계획은 {p.targets.length === 1 ? p.targets[0].source : '각 구조물의 확정 공정표'}, 실적은 공사일보의 진도율과 모델·P6 의 실적 날짜에서 계산합니다.
            {p.unpriced.length > 0 && ` 계약금액 미입력 작업 ${p.unpriced.length.toLocaleString()}개(${unpricedText(p.unpriced)})는 공정률에서 제외됩니다.`}
            {now?.editId && ' 당월은 직접 수정한 값입니다.'}
          </p>
        </div>
        {!now?.editId && p.unmeasured.length > 0 && <p className="auto-prog__warn">실적은 입력된 자료만 집계합니다. {unmeasuredText(p)}했습니다. <button type="button" className="cde-link" onClick={() => setGap('unmeasured')}>해당 작업 보기</button></p>}
        {!p.known && <p className="auto-prog__warn">실적 자료가 없어 계획만 표시합니다. 공사일보 「공정 실적」에 진도율을 입력하면 실적이 표시됩니다.</p>}
        {load.modelFailed.length > 0 && <p className="auto-prog__warn">{load.modelFailed.join(' · ')}: 모델 속성의 실적을 읽지 못해 실적이 실제보다 낮게 표시될 수 있습니다. 화면을 새로고침하세요.</p>}
        {load.waiting.length > 0 && <p className="muted auto-prog__note">확정 공정표가 없어 제외된 대상: {load.waiting.join(' · ')}</p>}

        <TrendChart height={240} domain={[0, 100]} x="ym"
          data={lines.map((l) => ({ ym: l.ym, 계획: l.planned, 실적: l.actual }))}
          series={[{ key: '계획', color: 'var(--chart-2)', dashed: true }, { key: '실적', color: 'var(--chart-1)', kind: 'area' }]} />
        <div className="dash-chart-legend" aria-hidden>
          <span><i style={{ borderTopColor: 'var(--chart-1)' }} /> 실적</span>
          <span><i style={{ borderTopColor: 'var(--chart-2)', borderTopStyle: 'dashed' }} /> 계획</span>
        </div>
      </section>

      <div className="auto-prog__cols">
        <section className="card" aria-label="월별 공정률">
          <div className="auto-prog__head">
            <h3>월별</h3>
            <div className="spacer" />
            {lines.length > shown.length || allMonths ? <button type="button" className="btn btn--sm" onClick={() => setAllMonths((v) => !v)}>{allMonths ? '최근 월만' : `전체 ${lines.length}개월`}</button> : null}
          </div>
          <div className="cde-table-wrap auto-prog__table">
            <table className="cde-table">
              <thead><tr><th>월</th><th className="right">계획 %</th><th className="right">실적 %</th><th className="right">차이</th><th className="right">실적 금액</th>{canEdit && <th />}</tr></thead>
              <tbody>
                {shown.map((l) => {
                  if (draft?.ym === l.ym) {
                    const field = (k: 'planned' | 'actual' | 'billing', label: string) => (
                      <input type="number" aria-label={`${l.ym} ${label}`} value={draft[k]} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />
                    );
                    return (
                      <tr key={l.ym} className="is-active auto-prog__edit">
                        <td>{l.ym}</td><td className="right">{field('planned', '계획 %')}</td><td className="right">{field('actual', '실적 %')}</td><td />
                        <td className="right">{field('billing', '실적 금액(원)')}</td>
                        <td className="right nowrap"><button type="button" className="primary" onClick={() => void save()}>저장</button><button type="button" onClick={() => setDraft(null)}>취소</button></td>
                      </tr>
                    );
                  }
                  const d = l.actual === null ? null : l.actual - l.planned;
                  return (
                    <tr key={l.ym} className={l.current ? 'is-active' : undefined}>
                      <td className="nowrap">{l.ym}{l.current && <span className="muted"> 금일 기준</span>}{l.editId && <span className="auto-prog__fixed" title={l.auto ? `자동 값: 계획 ${l.auto.planned}% · 실적 ${l.auto.actual ?? '—'}%` : '자동 계산 범위 외'}>수정</span>}</td>
                      <td className="right">{l.planned.toFixed(1)}</td>
                      <td className="right">{l.actual === null ? <span className="muted">—</span> : l.actual.toFixed(1)}</td>
                      <td className={`right${d !== null && d < 0 ? ' auto-prog__behind' : ''}`}>{d === null ? '' : diffText(d)}</td>
                      <td className="right">{l.billing === null ? <span className="muted">—</span> : won(l.billing)}</td>
                      {canEdit && (
                        <td className="right nowrap">
                          {l.editId && l.auto && <button type="button" onClick={() => void revert(l)}>자동 계산 적용</button>}
                          {l.actual !== null && <button type="button" onClick={() => setDraft({ ym: l.ym, planned: String(l.planned), actual: String(l.actual), billing: String(l.billing ?? 0) })}>수정</button>}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {msg && <p className="muted dash-msg" role="status">{msg}</p>}
        </section>

        <section className="card" aria-label="확인할 작업">
          <div className="auto-prog__head">
            <h3>확인할 작업</h3>
            <div className="spacer" />
            <span className="auto-prog__tabs" role="group" aria-label="확인할 작업 종류">
              {GAPS.map((g) => <button key={g.key} type="button" aria-pressed={openGap === g.key} onClick={() => setGap(g.key)}>{g.label} {p[g.key].length}</button>)}
            </span>
          </div>
          <GapList projectId={projectId} rows={p[openGap]} note={GAPS.find((g) => g.key === openGap)!.note} weighted={p.weighted} canEdit={canEdit} />
        </section>
      </div>

      <section className="card auto-prog__sec" aria-label="구조물·공종별 공정률">
        <h3>구조물 · 공종별</h3>
        <div className="auto-prog__groups">
          {p.targets.map((t) => (
            <div key={t.id}>
              <Bar name={t.name} row={t} weighted={p.weighted} strong to={{ path: `/project/${projectId}/4d5d`, state: { simFocus: { setup: t.id, code: '' } } }} />
              {t.groups.map((g) => <Bar key={g.name} name={g.name} row={g} weighted={p.weighted} />)}
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

/** 일보로 넘길 것: 보통 작업은 줄로, 경간 작업은 경간을 고르게 연 채로. */
const toLog = (list: readonly ProgressGap[]) => ({ addProgress: list.filter((g) => !g.span).map((g) => ({ setup: g.setup, code: g.code, name: `${g.where} ${g.name}`.trim(), state: 'work' as const })), addSpans: list.flatMap((g) => (g.span ? [`${g.setup}|${g.span.of}`] : [])) });

function GapList({ projectId, rows, note, weighted, canEdit }: { projectId: string; rows: readonly ProgressGap[]; note: string; weighted: boolean; canEdit: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, GAPS_SHOWN);
  if (!rows.length) return <p className="muted auto-prog__note">해당하는 작업이 없습니다.</p>;
  return (
    <>
      <p className="muted auto-prog__note">{note}</p>
      <ul className="auto-prog__gaps">
        {shown.map((g) => (
          <li key={`${g.setup}|${g.code}`}>
            <Link to={`/project/${projectId}/4d5d`} state={{ simFocus: { setup: g.setup, code: g.code } }} title="4D 화면에서 이 작업과 부재 보기">{g.where} {g.name}</Link>
            {canEdit && <Link className="btn btn--sm" to={`/project/${projectId}/logs`} state={toLog([g])} title="금일 공사일보에 이 작업을 추가하고 진도율 입력">공사일보에 입력</Link>}
            <span className="muted tabular">계획 {md(g.plannedStart)} ~ {md(g.plannedFinish)}{weighted && g.weight > 0 && ` · ${won(g.weight)}원`}</span>
          </li>
        ))}
      </ul>
      <div className="auto-prog__more">
        {rows.length > GAPS_SHOWN && <button type="button" className="btn btn--sm" onClick={() => setAll((v) => !v)}>{all ? '접기' : `${rows.length - GAPS_SHOWN}개 더 보기`}</button>}
        {canEdit && <Link to={`/project/${projectId}/logs`} state={toLog(shown)}>표시된 {shown.length}건을 금일 공사일보에 추가 →</Link>}
      </div>
    </>
  );
}

function Bar({ name, row, weighted, strong, to }: { name: string; row: { total: number; planned: number; actual: number | null }; weighted: boolean; strong?: boolean; to?: { path: string; state: unknown } }) {
  const behind = row.actual !== null && row.actual < row.planned;
  return (
    <div className={`auto-prog__bar${strong ? ' is-strong' : ''}`}>
      <span className="auto-prog__bar-name">{to ? <Link to={to.path} state={to.state} title="4D 화면에서 보기">{name}</Link> : name}{weighted && <small className="muted"> {won(row.total)}</small>}</span>
      <span className="auto-prog__track" role="img" aria-label={`${name} 계획 ${row.planned}% 실적 ${row.actual ?? '실적 미입력'}${row.actual === null ? '' : '%'}`}>
        <i style={{ width: `${row.actual ?? 0}%` }} className={behind ? 'is-behind' : ''} />
        <em style={{ left: `${row.planned}%` }} title={`계획 ${row.planned}%`} />
      </span>
      <span className="tabular auto-prog__bar-n">{row.actual === null ? '—' : `${row.actual.toFixed(1)}%`} <small className="muted">계획 {row.planned.toFixed(1)}%</small></span>
    </div>
  );
}
