import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DOCS, docsFor, roundName, type DocKey } from '../../lib/billing/form';
import { roundHtml } from '../../lib/billing/docs';
import { downloadExcel } from '../../lib/billing/excel';
import type { BillingForm, RoundEdits, RoundLog, RoundResult } from '../../lib/billing/round';
import { errMessage } from '../../lib/errors';

/** 4 서류: 고른 서류를 바로 미리 보고 인쇄(PDF 저장)·엑셀로 받는다. 고른 목록은 현장 설정에 남아 다음 회차에도 쓴다. */
export function DocsTab({ result, form, edits, logs, contract, image, place, draft, canEdit, onEdit, onDocs }: {
  result: RoundResult; form: BillingForm; edits: RoundEdits; logs: readonly RoundLog[]; contract: number; image: string | null; place?: string; draft: boolean; canEdit: boolean;
  onEdit: (next: RoundEdits) => void; onDocs: (keys: DocKey[]) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [movedOnly, setMovedOnly] = useState(true), [err, setErr] = useState('');
  const keys = useMemo(() => docsFor(form, result.kind), [form, result.kind]);
  const html = useMemo(() => roundHtml({ result, form, edits, keys, logs, contract, image, place, movedOnly, draft }), [result, form, edits, keys, logs, contract, image, place, movedOnly, draft]);
  const name = `${form.workName || '기성'} ${roundName(form, result)}`.replace(/[\\/:*?"<>|]/g, ' ').trim();
  const toggle = (k: DocKey) => onDocs(keys.includes(k) ? keys.filter((x) => x !== k) : DOCS.map((d) => d.key).filter((x) => x === k || keys.includes(x)));
  // A4 쪽이 창 폭에 맞게 보이도록 배율만 바꾼다(인쇄 크기는 그대로).
  const fit = useCallback(() => {
    const f = frame.current, root = f?.contentDocument?.documentElement;
    if (!f || !root) return;
    const w = f.clientWidth - 40;
    root.style.setProperty('--z', String(Math.min(1, w / 794))); root.style.setProperty('--zl', String(Math.min(1, w / 1123)));
  }, []);
  useEffect(() => {
    const f = frame.current;
    if (!f) return;
    const watch = new ResizeObserver(fit);
    watch.observe(f);
    return () => watch.disconnect();
  }, [fit, keys.length]);
  if (result.kind === 'opening') return <p className="muted bill-note">「이월」은 MIR 도입 전에 수령한 기성을 입력하는 회차로 제출 서류가 없습니다. 실적과 금액을 확인한 뒤 마감하면 다음 회차의 「전회」가 됩니다.</p>;
  return (
    <div className="bill-docs">
      <aside>
        <h4 className="bill-h4">제출 서류 선택</h4>
        <ul>{DOCS.map((d) => <li key={d.key}><label><input type="checkbox" checked={keys.includes(d.key)} disabled={!canEdit} onChange={() => toggle(d.key)} /> {d.key === 'report' ? (result.kind === 'formal' ? '기성부분 검사조서' : form.confirmTitle) : d.name}</label></li>)}</ul>
        <label className="bill-check"><input type="checkbox" checked={movedOnly} onChange={(e) => setMovedOnly(e.target.checked)} /> 명세서에 실적 항목만 표기</label>
        <label>제출일<input type="date" value={edits.requestDate ?? ''} disabled={!canEdit || !draft} onChange={(e) => onEdit({ ...edits, requestDate: e.target.value || undefined })} /></label>
        <label>{result.kind === 'formal' ? '검사일' : '확인일'}<input type="date" value={edits.inspectDate ?? ''} disabled={!canEdit || !draft} onChange={(e) => onEdit({ ...edits, inspectDate: e.target.value || undefined })} /></label>
        <p className="muted bill-note">일자를 비우면 수기로 기입할 수 있도록 공란으로 출력됩니다.</p>
        <button type="button" className="btn btn--primary" disabled={!keys.length} onClick={() => frame.current?.contentWindow?.print()}>인쇄 · PDF 저장</button>
        <button type="button" className="btn" onClick={() => { setErr(''); downloadExcel(result, form, `${name}.xlsx`).catch((e) => setErr(`엑셀을 생성하지 못했습니다: ${errMessage(e)}`)); }}>엑셀 다운로드</button>
        {err && <p className="bill-err" role="alert">{err}</p>}
        {draft && <p className="muted bill-note">마감 전에는 서류에 「작성 중」이 표기됩니다.</p>}
      </aside>
      {keys.length ? <iframe ref={frame} title="기성 서류 미리보기" srcDoc={html} onLoad={fit} sandbox="allow-same-origin allow-modals" /> : <p className="muted bill-note">왼쪽에서 서류를 선택하세요.</p>}
    </div>
  );
}
