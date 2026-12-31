import { useMemo, useState } from 'react';
import { AccFilePicker } from '../../AccFilePicker';
import { accFileBlobUrl } from '../../../lib/aps';
import { CHECK_RULES, checkSchedule, type CheckRule } from '../../../lib/p6/check';
import { diffSchedules, type P6Schedule } from '../../../lib/p6/schedule';
import { isSheet, isXer, readScheduleFile } from '../../../lib/p6/sheetFile';
import { expandSpans } from '../../../lib/sim45d/spans';
import { SheetMapPanel } from './SheetMapPanel';
import { ScopePanel } from './ScopePanel';
import { AiBox, AiStatus, useAi, type StepProps } from './common';
import { confirmedSource } from '../../../lib/sim45d/confirmed';

/**
 * 5단계 공정표 검토: 확정 공정표(4단계 채택안, 또는 올린 P6 — 사람이 이미 짠 것·P6 에서 고친 것)를 4D 로 열고, 방식 3 — 규칙으로 검토(선후행·구조 순서 역전,
 * 실적 누락, 공단 표준 위반)하고 AI 가 우선 조치를 설명한다. 이전 버전과 비교해 바뀐 점을 AI 가 요약한다.
 */
interface Explain { summary: string; priorities: { title: string; rule: string; why: string; action: string; codes: string[] }[] }
interface DiffSum { summary: string; highlights: { code: string; change: string; impact: string }[]; risks: string[] }

const SEV_LABEL = { error: '오류', warn: '경고', info: '참고' } as const;

export function P6Step({ projectId, canEdit, data, name, sim, setStatus, renderSlot, openP6, reopenP6, persist, opening }: StepProps) {
  const [dataDate, setDataDate] = useState('');
  const [open, setOpen] = useState<CheckRule | null>(null);
  const [explain, setExplain] = useState<Explain | null>(null);
  const [prev, setPrev] = useState<{ name: string; schedule: P6Schedule } | null>(null);
  const [diffAi, setDiffAi] = useState<DiffSum | null>(null);
  const [picker, setPicker] = useState(false);
  const ai = useAi(projectId);
  const s = sim.schedule;
  const confirmed = confirmedSource(data);
  const uploaded = data.files.p6?.[0];
  const result = useMemo(() => (s ? checkSchedule(s, { dataDate: dataDate || null }) : null), [s, dataDate]);
  const diff = useMemo(() => (s && prev ? diffSchedules(prev.schedule, s) : null), [s, prev]);
  const bySev = useMemo(() => {
    const m = { error: 0, warn: 0, info: 0 };
    for (const f of result?.findings ?? []) m[f.severity]++;
    return m;
  }, [result]);
  const rules = useMemo(() => (Object.keys(result?.counts ?? {}) as CheckRule[]).sort((a, b) => {
    const o = ['error', 'warn', 'info'];
    return o.indexOf(CHECK_RULES[a].severity) - o.indexOf(CHECK_RULES[b].severity) || (result!.counts[b]! - result!.counts[a]!);
  }), [result]);

  const askExplain = async () => {
    if (ai.toClaude('explainCheck')) return;
    if (!s || !result) return;
    const examples = rules.flatMap(rule => result.findings.filter(f => f.rule === rule).slice(0, 8).map(f => ({ rule, message: f.message })));
    const r = await ai.call<Explain>('explainCheck', {
      project: s.projectName, dataDate: result.dataDate, checked: result.checked, counts: result.counts,
      rules: Object.fromEntries(rules.map(k => [k, { title: CHECK_RULES[k].title, why: CHECK_RULES[k].why }])), examples: examples.slice(0, 80),
    }, '검토 결과 설명');
    if (r) setExplain(r);
  };

  const loadPrev = async (f: { accProjectId: string; accItemId: string; name: string }) => {
    setPicker(false);
    let url = '';
    try {
      url = await accFileBlobUrl(f.accProjectId, f.accItemId);
      const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
      setPrev({ name: f.name, schedule: expandSpans((await readScheduleFile(bytes, f.name, data.p6Sheet, data.p6Scope)).schedule, data.spans) });
      setDiffAi(null);
    } catch (e) {
      setStatus(`이전 공정표 읽기 실패: ${(e as Error).message}`);
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  };

  const askDiff = async () => {
    if (ai.toClaude('diffSummary')) return;
    if (!s || !prev || !diff) return;
    const pick = (a: { code: string; name: string; start: string | null; finish: string | null; durationDays: number }) => ({ code: a.code, name: a.name, start: a.start, finish: a.finish, days: a.durationDays });
    const crit = (x: P6Schedule) => x.activities.filter(a => a.totalFloatDays != null && a.totalFloatDays <= 0).map(a => a.code).slice(0, 200);
    const r = await ai.call<DiffSum>('diffSummary', {
      before: { name: prev.name, dataDate: prev.schedule.dataDate, activities: prev.schedule.activities.length },
      after: { name: sim.fileName, dataDate: s.dataDate, activities: s.activities.length },
      added: diff.added.slice(0, 150).map(pick), removed: diff.removed.slice(0, 150).map(pick),
      changed: diff.changed.slice(0, 300).map(c => ({ code: c.code, fields: c.fields, before: pick(c.before), after: pick(c.after) })),
      criticalBefore: crit(prev.schedule), criticalAfter: crit(s),
    }, '변경 요약');
    if (r) setDiffAi(r);
  };

  return (
    <div className="sim-step">
      <section className="sim-step__block">
        <p className="muted">
          확정 공정표: <strong>{confirmed?.label ?? '없음'}</strong>
          {confirmed?.kind === 'draft' && ' — 채택안을 그대로 사용하면 등록할 공정표가 없습니다. 별도로 작성한 공정표가 있거나 P6 에서 수정한 경우에만 아래에 등록합니다(등록 시 확정 공정표로 사용).'}
          {confirmed?.kind === 'p6' && ' — 등록한 공정표를 AI·규칙으로 검토합니다. 삭제하면 4단계 채택안을 사용합니다.'}
          {!confirmed && ' — 기작성 공정표(P6 XER · 엑셀)가 있으면 아래에 등록하고, 없으면 4단계에서 안을 채택하세요.'}
        </p>
        <div className="sim-setup__slots">{renderSlot('p6')}</div>
        <div className="sim-step__actions">
          <button className="btn btn--sm btn--primary" disabled={!confirmed || opening} onClick={openP6}>확정 공정표 열어서 검토</button>
          {s && <span className="muted">현재 열린 공정표: {s.projectName} (작업 {s.activities.length.toLocaleString()}개)</span>}
        </div>
      </section>

      {uploaded && isSheet(uploaded.name) && (
        <section className="sim-step__block">
          <h4>엑셀 열 지정</h4>
          <SheetMapPanel file={uploaded} data={data} canEdit={canEdit}
            onSave={map => { const next = { ...data, p6Sheet: map }; void persist(next).then(() => reopenP6(next)); }} />
        </section>
      )}

      {uploaded && (
        <ScopePanel data={data} name={name} canEdit={canEdit}
          onSave={scope => { const next = { ...data, p6Scope: scope.length ? scope : undefined }; void persist(next).then(() => reopenP6(next)); }} />
      )}

      <section className="sim-step__block">
        <h4>공정표 검토(방식 3)</h4>
        {!s ? <p className="muted">위 '확정 공정표 열어서 검토'(또는 도구모음 '공정표 열기')로 열면 검토 결과가 여기에 표시됩니다. 열린 공정표는 4D/5D 에도 사용됩니다.</p> : result && (
          <>
            <div className="sim-form sim-form--inline">
              <span><strong>{s.projectName}</strong> · 작업 {result.checked.activities.toLocaleString()} · 관계 {result.checked.relations.toLocaleString()}</span>
              <label>검토 기준일<input type="date" value={dataDate || result.dataDate || ''} onChange={e => setDataDate(e.target.value)} /></label>
              <span className="sim-sev is-error">오류 {bySev.error}</span>
              <span className="sim-sev is-warn">경고 {bySev.warn}</span>
              <span className="sim-sev is-info">참고 {bySev.info}</span>
            </div>
            <ul className="sim-rules">
              {rules.map(rule => (
                <li key={rule} className={`is-${CHECK_RULES[rule].severity}`}>
                  <button type="button" className="sim-rules__head" aria-expanded={open === rule} onClick={() => setOpen(open === rule ? null : rule)}>
                    <span className={`sim-sev is-${CHECK_RULES[rule].severity}`}>{SEV_LABEL[CHECK_RULES[rule].severity]}</span>
                    <strong>{CHECK_RULES[rule].title}</strong> <span>{result.counts[rule]!.toLocaleString()}건</span>
                    <span className="muted sim-rules__why">{CHECK_RULES[rule].why}</span>
                  </button>
                  {open === rule && (
                    <ul className="sim-rules__list">
                      {result.findings.filter(f => f.rule === rule).slice(0, 200).map((f, i) => <li key={i}>{f.message}</li>)}
                      {result.counts[rule]! > 200 && <li className="muted">… 외 {result.counts[rule]! - 200}건</li>}
                    </ul>
                  )}
                </li>
              ))}
              {!rules.length && <li className="sim-ok">검토 규칙에 해당하는 항목이 없습니다.</li>}
            </ul>
            <div className="sim-step__actions">
              <button className="btn btn--sm" disabled={!canEdit || !rules.length || !!ai.busy} onClick={() => void askExplain()}>AI 로 우선 조치 정리</button>
              <AiStatus busy={ai.busy} error={ai.error} />
            </div>
            {explain && (
              <AiBox title="검토 요약과 우선 조치" usage={ai.usage}>
                <p>{explain.summary}</p>
                <ol className="sim-list">
                  {explain.priorities.map((p, i) => (
                    <li key={i}><strong>{p.title}</strong> — {p.why}<br /><span className="sim-ai__action">조치: {p.action}</span>{p.codes.length > 0 && <span className="muted"> ({p.codes.slice(0, 6).join(', ')}{p.codes.length > 6 ? ' …' : ''})</span>}</li>
                  ))}
                </ol>
              </AiBox>
            )}
          </>
        )}
      </section>

      <section className="sim-step__block">
        <h4>이전 버전과 비교</h4>
        <div className="sim-step__actions">
          <button className="btn btn--sm" disabled={!s} onClick={() => setPicker(true)}>이전 공정표 선택</button>
          {prev && <span className="muted">{prev.name} → {sim.fileName}</span>}
        </div>
        {diff && (
          <>
            <p>추가 {diff.added.length} · 삭제 {diff.removed.length} · 변경 {diff.changed.length}</p>
            <div className="sim-table-wrap">
              <table className="sim-table">
                <thead><tr><th>Activity ID</th><th>작업</th><th>변경 항목</th><th>이전</th><th>새</th></tr></thead>
                <tbody>
                  {diff.changed.slice(0, 100).map(c => (
                    <tr key={c.code}><td>{c.code}</td><td>{c.after.name}</td><td>{c.fields.join(', ')}</td>
                      <td>{c.before.start?.slice(0, 10)}~{c.before.finish?.slice(0, 10)}</td><td>{c.after.start?.slice(0, 10)}~{c.after.finish?.slice(0, 10)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="sim-step__actions">
              <button className="btn btn--sm" disabled={!canEdit || !!ai.busy || (!diff.added.length && !diff.removed.length && !diff.changed.length)} onClick={() => void askDiff()}>AI 로 변경 요약</button>
            </div>
            {diffAi && (
              <AiBox title="변경 요약" usage={ai.usage}>
                <p>{diffAi.summary}</p>
                <ul className="sim-list">{diffAi.highlights.map((h, i) => <li key={i}><strong>{h.code}</strong> {h.change} — {h.impact}</li>)}</ul>
                {diffAi.risks.length > 0 && <><strong>확인할 점</strong><ul className="sim-list">{diffAi.risks.map((r, i) => <li key={i}>{r}</li>)}</ul></>}
              </AiBox>
            )}
          </>
        )}
      </section>

      {picker && (
        <AccFilePicker projectId={projectId} canEdit={canEdit} title="비교할 이전 공정표(XER · 엑셀)" actionLabel="비교" accept={n => isXer(n) || isSheet(n)}
          onPick={f => void loadPrev(f)} onClose={() => setPicker(false)} />
      )}
    </div>
  );
}
