import { useMemo, useState } from 'react';
import { accBoqSheet, accPdfCells, boqLines, boqTotal } from '../../../lib/sim45d/docText';
import { fetchModelObjects, type ModelObject } from '../../../lib/sim45d/modelObjects';
import { p6Cost } from '../../../lib/sim45d/p6Cost';
import { parsePlaceTables, PLACE_PAGE } from '../../../lib/sim45d/placeTable';
import { attachPlaces, withModelColumns } from '../../../lib/sim45d/qtyPlace';
import { confirmedSchedule } from '../../../lib/sim45d/confirmedLoad';
import { allChecks, checkSummary } from '../../../lib/sim45d/qtyCheck';
import { buildSpanPlan, expandSpans, parseSpanLengths, SPAN_PAGE, spanLinks, spanRange, specialAct } from '../../../lib/sim45d/spans';
import { QTY_TOLERANCE } from '../../../lib/sim45d/types';
import { bridgeKey, girderNeed, HOW_LABEL, lineOf, refreshBoq, splitActivities, splitQuantities, reviewItems, shareSplit, type QtySplitData, type SplitHow } from '../../../lib/sim45d/qtySplit';
import { appendLog, type SetupData } from '../../../lib/sim45d/setup';
import { listSetups } from '../../../lib/sim45d/setupStore';
import { pierVolumes, workRows } from '../../../lib/sim45d/splitReport';
import { type StepProps } from './common';

const HOWS: SplitHow[] = ['place', 'one', 'like', 'count', 'days', 'span', 'even'];
/** 억 단위(1천만 원보다 작으면 만 원). */
const eok = (n: number) => (Math.abs(n) >= 1e7 ? `${(n / 1e8).toLocaleString('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: Math.abs(n) < 1e9 ? 2 : 1 })}억` : `${Math.round(n / 1e4).toLocaleString('ko-KR')}만 원`);
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * 9단계 수량분개(5D): 이 대상의 공사비가 얼마이고, 무엇을 근거로 작업에 나눴고, 내역서와 맞는지.
 * 「산출서로 정확히 나누기」는 AI 없이 이 브라우저에서 읽는다 — 내역서(빠진 1식 항목·구간 합계) → 수량산출서의 교각·교대 수량집계표(개소별 수량) → 모델 체적(기둥·코핑).
 */
export function SplitPanel({ projectId, canEdit, data, name, sim, persist, reopenP6, askAi }: StepProps & { askAi: (() => void) | null }) {
  const [busy, setBusy] = useState(''), [note, setNote] = useState('');
  const q = data.qtySplit, r = sim.split, s = sim.schedule;
  const review = useMemo(() => (q ? reviewItems(q) : []), [q]);
  const works = useMemo(() => (r && s ? workRows(r, s, p6Cost(s)?.byCode ?? null) : []), [r, s]);
  const other = lineOf(name) === '상선' ? '하선' : lineOf(name) === '하선' ? '상선' : null;

  const save = (next: QtySplitData, what: string) => persist(appendLog({ ...data, qtySplit: next }, '담당자', what));
  const diff = sim.check ? checkSummary(sim.check.rows, sim.check.saved, QTY_TOLERANCE) : null;

  /** 같은 다리 반대 노선 대상의 분개를 가져온다 — 몫은 나머지로 계산된다. */
  const borrow = async () => {
    setBusy('찾는 중…'); setNote('');
    try {
      const { records } = await listSetups(projectId);
      const from = records.find(x => x.data.qtySplit && x.name !== name && bridgeKey(x.name) === bridgeKey(name));
      if (!from) { setNote('같은 구조물의 다른 대상에 저장된 수량분개가 없습니다.'); return; }
      await save(shareSplit(from.data.qtySplit!, from.name), `수량분개 — ${from.name} 분개 적용`);
      setNote(`${from.name} 의 수량분개를 불러왔습니다. 공통 항목은 잔여 배분율로 산정합니다.`);
    } catch (e) { setNote(`불러오지 못했습니다: ${msg(e)}`); } finally { setBusy(''); }
  };

  const refine = async () => {
    if (!q) return;
    const done: string[] = [], failed: string[] = [];
    let next: QtySplitData = { ...q, base: q.base ?? lineOf(name) ?? undefined };
    let tables: ReturnType<typeof parseSpanLengths> = [], file = '';
    setNote('');
    try {
      const boq = data.files.boq?.[0];
      if (boq) {
        setBusy('내역서 읽는 중…');
        try {
          const rows = await accBoqSheet(boq.accProjectId, boq.accItemId), lines = boqLines(rows, q.section);
          if (lines.length) { const n = lines.length - q.lines.length; next = refreshBoq(next, lines, boqTotal(rows, q.section)); done.push(n > 0 ? `내역서에서 누락된 ${n}개 항목을 추가함` : '내역서 항목 확인'); }
        } catch (e) { failed.push(`내역서(${msg(e)})`); }
      }
      for (const f of [...(data.files.qto ?? []), ...(data.files.qtoSummary ?? [])].filter(x => /\.pdf$/i.test(x.name))) {
        setBusy('수량산출서 읽는 중…');
        try {
          const pages = await accPdfCells(f.accProjectId, f.accItemId, new RegExp(`${PLACE_PAGE.source}|${SPAN_PAGE.source}`), (n, all) => setBusy(`수량산출서에서 집계표 찾는 중… ${n.toLocaleString()}/${all.toLocaleString()}쪽`));
          const got = attachPlaces(next, parsePlaceTables(pages), f.name);
          if (!tables.length) { tables = parseSpanLengths(pages); file = f.name; }
          if (got) { next = got.data; done.push(`개소별 수량 ${got.reports.map(x => `${x.line} ${x.exact}`.trim()).join(' · ')}항목`); break; }
        } catch (e) { failed.push(`수량산출서(${msg(e)})`); }
      }
      const model = data.files.model?.find(f => f.urn);
      let objects: ModelObject[] | null = null;
      if (model) {
        setBusy('모델 체적 읽는 중…');
        try {
          objects = await fetchModelObjects(model.urn!, () => {});
          const vol = pierVolumes(objects);
          if (vol.size && next.place) { next = withModelColumns(next, lineOf(name) ?? '', vol); done.push(`모델 체적으로 기둥·코핑 ${vol.size}개소`); }
        } catch (e) { failed.push(`모델(${msg(e)})`); }
      }
      // 노선에 하나뿐인 거치·공동구 작업을 경간으로(산출서의 경간 길이가 내역의 거더 본수와 맞을 때만)
      setBusy('경간별 배분 중…');
      const patch: Partial<SetupData> = {};
      const bare = await confirmedSchedule({ ...data, spans: undefined }), acts = bare ? splitActivities(bare, data.links?.[0]?.wbsRoot) : [];
      const plan = bare ? buildSpanPlan({ tables, file, need: girderNeed(next, name), activities: acts, objects: objects ?? undefined }) : null;
      if (plan) {
        patch.spans = plan;
        done.push(`경간별 작업으로 ${Object.values(plan.acts).map(spanRange).filter((v, i, a) => a.indexOf(v) === i).join(', ')}`);
        if (objects && data.links?.length) patch.links = data.links.map(set => (set.modelItemId === model!.accItemId ? { ...set, links: spanLinks(set.links, objects!, plan, specialAct(acts)).links } : set));
      }
      // 모델과 다른 곳이 몇인지 남겨 둔다 — 기성 마감 전에 알린다
      if (bare && objects) {
        const full = expandSpans(bare, patch.spans), list = splitActivities(full, data.links?.[0]?.wbsRoot), split = splitQuantities(next, name, list, data.site);
        const left = checkSummary(allChecks(split, list, new Set(full.activities.map(a => a.code)), objects, (patch.links ?? data.links ?? []).flatMap(l => l.links)), data.qtyChecks, QTY_TOLERANCE);
        patch.qtyOpen = { at: new Date().toISOString(), off: left.off, todo: left.todo };
      }
      if (done.length) {
        const saved = appendLog({ ...data, ...patch, qtySplit: next }, '담당자', `수량분개 재배분 — ${done.join(', ')}`);
        await persist(saved);
        if (JSON.stringify(patch.spans ?? null) !== JSON.stringify(data.spans ?? null)) reopenP6(saved);
      }
      setNote([done.length ? done.join(' · ') : '변경 사항이 없습니다.', failed.length ? `읽지 못함: ${failed.join(', ')}` : ''].filter(Boolean).join(' — '));
    } catch (e) { setNote(`저장하지 못했습니다: ${msg(e)}`); } finally { setBusy(''); }
  };

  const total = r?.totals.target ?? 0, share = (v: number) => (total ? `${(v / total * 100).toFixed(1)}%` : '');
  return (
    <section className="sim-step__block">
      <h4>수량분개(5D)</h4>
      {!q ? <p className="muted">산출내역서의 항목마다 대상 구조물 해당 수량을 수량산출서로 산정해 공정표 작업에 배분합니다 — 작업별 공사비가 산정되어 공정률·S-curve·기성에 사용됩니다.</p> : (
        <>
          <p className="muted">{q.section} · {q.place?.source ?? q.sheet}</p>
          {!r ? <p className="muted">공정표를 열면 작업별 공사비로 배분합니다.</p> : (
            <>
              <dl className="sim-facts">
                <div><dt>대상 구조물 공사비(직접공사비)</dt><dd>{eok(r.totals.target)}</dd></div>
                <div><dt>작업별 배분</dt><dd>{eok(r.totals.allocated)}{r.totals.noActivity > 0 && <small> · 대응 작업 없음 {eok(r.totals.noActivity)}</small>}</dd></div>
                <div><dt>내역서와 검산</dt><dd className={r.missing ? 'sim-error' : ''}>{r.missing == null ? '합계 미확인' : r.missing === 0 ? '일치' : `${eok(r.missing)} 차이`}</dd></div>
              </dl>
              <p className="muted">
                {name} {eok(r.totals.target)}{other && <> + {other} {eok(r.totals.boq - r.totals.target - r.totals.unmatched)}</>}
                {r.totals.unmatched !== 0 && <> + 미대응 항목 {eok(r.totals.unmatched)}</>} = 내역 {eok(r.totals.boq)}
                {r.assumed > 0 && <> · 이 중 <span className="sim-error">배분율을 가정한 금액 {eok(r.assumed)}</span></>}
              </p>
              {diff && diff.total > 0 && (
                <p className={diff.todo ? 'sim-check-line is-todo' : 'sim-check-line'}>
                  {diff.off ? <>모델·산출서 수량 불일치 개소 <b>{diff.off}</b>{diff.todo ? <> · 미확인 개소 <b>{diff.todo}</b></> : ' · 모두 확인함'}</> : <>모델과 산출서 수량이 {diff.total}개소 모두 일치(±{QTY_TOLERANCE * 100}%)</>}
                  <button type="button" className="btn btn--sm" onClick={sim.askCheck}>{diff.todo ? '확인하기' : '보기'}</button>
                </p>
              )}
              {works.length > 0 && (
                <div className="sim-table-wrap">
                  <table className="sim-table" aria-label="작업 종류별 공사비">
                    <thead><tr><th>작업</th><th className="num">수</th><th className="num">수량분개</th>{works[0].p6 != null && <th className="num">공정표에 기재된 금액</th>}<th className="num">한 작업</th></tr></thead>
                    <tbody>{works.map(w => (
                      <tr key={w.name}>
                        <td>{w.name}</td><td className="num">{w.count}</td><td className="num">{w.split ? eok(w.split) : '—'}</td>{w.p6 != null && <td className="num muted">{w.p6 ? eok(w.p6) : '—'}</td>}
                        <td className="num muted">{w.count > 1 && w.max > 0 ? `${eok(w.min)} ~ ${eok(w.max)}` : ''}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
              <details className="sim-step__details">
                <summary>배분 기준 — 산출 수량 {share((r.how.place ?? 0) + (r.how.one ?? 0))}</summary>
                <ul className="sim-list">
                  {HOWS.filter(h => r.how[h]).map(h => <li key={h}>{HOW_LABEL[h]} — {eok(r.how[h]!)} ({share(r.how[h]!)})</li>)}
                  {data.spans && <li className="muted">{Object.values(data.spans.acts).map(spanRange).filter((v, i, a) => a.indexOf(v) === i).join(' · ')} 경간별 작업 — {data.spans.source}. P6 파일은 그대로이고, 계획 일자는 경간 번호순으로 배분했습니다.</li>}
                  {r.lines.some(l => l.alloc.some(a => a.group === 'girder')) && <li className="muted">거더 제작·가설비는 거치 작업에 배분합니다(거치 시 기성 인정).</li>}
                </ul>
              </details>
              <details className="sim-step__details">
                <summary>공통 항목의 배분율과 근거</summary>
                <ul className="sim-list">
                  {Object.entries(r.shares).filter(([, v]) => (v.share > 0 && v.share < 1) || v.assumed).map(([col, v]) => (
                    <li key={col}>{col} {(v.share * 100).toFixed(1)}% — <span className={v.assumed ? 'sim-error' : 'muted'}>{v.source}</span></li>
                  ))}
                  {q.overrides && <li className="muted">항목별 개별 배분율 {Object.keys(q.overrides).length}개 — 근거는 8단계 「5D 내역」의 항목에 있습니다.</li>}
                </ul>
              </details>
            </>
          )}
          {review.length > 0 && (
            <details className="sim-step__details">
              <summary>확인할 항목 {review.length}개 — 내역서와 산출서의 품명이 다르거나 대응 항목이 없음</summary>
              <ul className="sim-list">
                {review.slice(0, 12).map(x => <li key={x.id}>{x.name} {x.spec} ({x.qty.toLocaleString()} {x.unit}, {eok(x.amount)}) — {x.detail}</li>)}
                {review.length > 12 && <li className="muted">나머지 {review.length - 12}건은 8단계 「5D 내역」의 「검토 필요」에서 확인합니다.</li>}
              </ul>
            </details>
          )}
        </>
      )}
      <div className="sim-step__actions">
        {!q && other && <button className="btn btn--sm btn--primary" disabled={!canEdit || !!busy} onClick={() => void borrow()}>{other} 분개 가져오기</button>}
        {q && <button className="btn btn--sm btn--primary" disabled={!canEdit || !!busy || !(data.files.boq?.length || data.files.qto?.length)} onClick={() => void refine()}>산출서 기준으로 배분</button>}
        <button className="btn btn--sm" disabled={!canEdit || !askAi || !!busy} onClick={() => askAi?.()}>AI 로 수량분개</button>
        {(busy || note) && <span className="muted" role="status">{busy || note}</span>}
      </div>
    </section>
  );
}
