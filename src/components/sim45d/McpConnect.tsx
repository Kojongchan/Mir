import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ModalBackdrop } from '../ModalBackdrop';
import { confirmDialog } from '../../lib/dialogs';
import { requestMcpLink, type McpLink } from '../../lib/mcpConnect';

const usedAt = (iso: string) => new Date(iso).toLocaleString('ko-KR', { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * AI 연결(MCP): 내 Claude·ChatGPT 에 이 플랫폼을 커넥터로 등록하는 개인 주소를 받는다(D32, 시험 구성).
 * 주소는 만료가 없고 다시 열어도 같은 주소가 나온다 — 한 번 등록하면 계속 쓴다. 유출되면 재발급(기존 주소는 바로 중지, D61).
 * AI 사용료는 각자의 구독 — 플랫폼은 자료를 내주고 결과를 검사·저장만 한다.
 */
export function McpConnect({ projectId, onClose, example = '"연제교 상선 설계현황 채워줘"' }: { projectId: string; onClose: () => void; /** 안내 문장의 예시 요청 */ example?: string }) {
  /** undefined: 확인하는 중 · null: 아직 발급하지 않음 */
  const [got, setGot] = useState<McpLink | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let gone = false;
    requestMcpLink(projectId, 'look').then(l => { if (!gone) setGot(l); }, e => { if (!gone) { setGot(null); setError((e as Error).message); } });
    return () => { gone = true; };
  }, [projectId]);

  const ask = async (mode: 'issue' | 'renew') => {
    setBusy(true); setError('');
    try { setGot(await requestMcpLink(projectId, mode)); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const renew = async () => {
    const yes = await confirmDialog('기존 주소는 바로 중지되고, 내 AI 앱의 커넥터에 새 주소를 다시 등록해야 합니다. 주소가 유출되었을 때만 재발급하세요.', { title: '연결 주소 재발급', confirmLabel: '재발급', danger: true });
    if (yes) await ask('renew');
  };
  const copy = async () => {
    if (!got) return;
    try { await navigator.clipboard.writeText(got.url); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { setError('복사하지 못했습니다 — 주소를 직접 선택해 복사하세요.'); }
  };

  return createPortal(
    <ModalBackdrop className="acc-modal-back sim-mcp-back" onClose={onClose}>
      <div className="acc-modal sim-mcp" role="dialog" aria-label="AI 연결" onClick={e => e.stopPropagation()}>
        <div className="acc-modal-head">
          AI 연결 — 내 Claude·ChatGPT 에서 이 플랫폼 쓰기
          <div className="spacer" />
          <button onClick={onClose} aria-label="닫기">✕</button>
        </div>
        <p className="muted">
          개인 연결 주소를 내 AI 앱에 커넥터로 한 번 등록하면, 대화창에서 {example} 처럼 요청해 플랫폼 자료를 읽고 결과를 저장하게 할 수 있습니다.
          AI 사용료는 각자의 구독이고, 공기·금액은 플랫폼이 계산합니다. <strong>시험 구성입니다.</strong>
        </p>
        {got === undefined ? (
          <p className="muted">연결 주소 확인 중…</p>
        ) : !got ? (
          <button className="btn btn--sm btn--primary" disabled={busy} onClick={() => void ask('issue')}>{busy ? '발급 중…' : '내 연결 주소 발급'}</button>
        ) : (
          <>
            <div className="sim-mcp__url">
              <input readOnly value={got.url} aria-label="연결 주소" onFocus={e => e.currentTarget.select()} />
              <button className="btn btn--sm btn--primary" onClick={() => void copy()}>{copied ? '복사됨' : '복사'}</button>
            </div>
            <p className="muted">
              <strong>만료 없음</strong> — 한 번 등록하면 계속 사용합니다 · 권한 {got.role === 'viewer' ? '조회(저장 불가)' : '저장 가능'} · AI 마지막 접속 {got.lastUsedAt ? usedAt(got.lastUsedAt) : '없음'}
            </p>
            <p className="muted">
              <strong>주소 자체가 접속 권한</strong>이므로 타인에게 공유하지 마세요(사용자별로 발급). 유출되었으면{' '}
              <button type="button" className="sim-mcp__renew" disabled={busy} onClick={() => void renew()}>{busy ? '재발급 중…' : '재발급'}</button>하세요 — 기존 주소는 바로 중지됩니다.
            </p>
          </>
        )}
        {error && <p className="sim-error" role="alert">{error}</p>}
        <details className="sim-step__details" open>
          <summary>등록 방법</summary>
          <ul className="sim-list">
            <li>등록할 주소는 브라우저 주소창의 화면 주소가 아니라 <strong>위에서 발급한 연결 주소</strong>(<code>…/api/mcp/…</code>)입니다.</li>
            <li><strong>Claude</strong>(무료·Pro·Max·Team — 무료는 사용자 지정 커넥터 1개): 설정 → 커넥터 → 사용자 지정 커넥터 추가 → 이름 "MIR", 주소 붙여넣기. 대화창의 + 메뉴에서 연결을 켜고, 프롬프트(전 단계·설계현황·단위공기·개략 IPS·공정표 검토·BIM 연결·TBM 번역)를 선택해 시작.</li>
            <li>연결 주소는 <strong>프로젝트마다</strong> 다릅니다(지금 프로젝트 전용). 다른 현장에서 쓰려면 그 현장 화면에서 발급해 커넥터를 하나 더 추가하세요(커넥터가 1개뿐인 요금제는 주소를 바꿔 등록).</li>
            <li><strong>ChatGPT</strong>(Plus·Pro·Business, 웹): 설정 → 앱·커넥터 → 고급 → 개발자 모드 켜기 → 만들기 → 주소 붙여넣기(인증 없음). 저장 동작은 매번 확인을 묻습니다.</li>
            <li>연결이 안 되면: 커넥터에 등록한 주소가 <strong>위 주소와 같은지</strong> 확인하세요. 다르면 커넥터를 지우고 위 주소로 다시 등록합니다. 같은데도 안 되면 이 현장의 구성원에 포함되어 있는지 확인하세요.</li>
            <li>공통 규칙·점검표는 공유 스킬 <code>docs/skills/mir-4d5d/SKILL.md</code>(Claude 는 설정 → 기능 → 스킬에 올려 쓸 수 있음).</li>
          </ul>
        </details>
      </div>
    </ModalBackdrop>,
    document.body,
  );
}
