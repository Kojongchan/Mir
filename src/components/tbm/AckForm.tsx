import { useState } from 'react';
import { ui, type LangCode } from '../../lib/tbm/langs';
import type { AckChecks, Health } from '../../lib/tbm/data';
import { SignaturePad } from './SignaturePad';
import { TbmIcon } from './TbmIcon';

type Lang = LangCode | 'ko';
export interface AckValue { name: string; team: string; health: Health | null; checks: AckChecks; signature: string | null; comment: string }

/**
 * TBM 참석 확인(근로자 언어): 몸 상태 → 보호구·이해 확인 → 이름·팀 → 손서명 → 질문/위험 제보(선택).
 * 시중 TBM 서비스의 「이수 서명」 흐름. 각자 휴대폰(QR)과 반장 기기(공용 서명) 둘 다 이 양식을 쓴다.
 */
export function AckForm({ lang, onSubmit, disabled, resetKey }: { lang: Lang; onSubmit: (v: AckValue) => Promise<void>; disabled?: boolean; resetKey?: number }) {
  const [health, setHealth] = useState<Health | null>(null);
  const [ppe, setPpe] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [name, setName] = useState('');
  const [team, setTeam] = useState('');
  const [signature, setSignature] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [seenKey, setSeenKey] = useState(resetKey);
  // 다음 사람(공용 기기) — 양식을 비운다
  if (resetKey !== seenKey) {
    setSeenKey(resetKey); setHealth(null); setPpe(false); setUnderstood(false); setName(''); setTeam(''); setSignature(null); setComment(''); setErr('');
  }

  const submit = async () => {
    setErr('');
    if (!understood) { setErr(ui('needCheck', lang)); return; }
    if (!name.trim()) { setErr(ui('name', lang)); return; }
    if (!signature) { setErr(ui('needSign', lang)); return; }
    setBusy(true);
    try { await onSubmit({ name: name.trim(), team: team.trim(), health, checks: { ppe, understood }, signature, comment: comment.trim() }); }
    catch { setErr(ui('closed', lang)); }
    finally { setBusy(false); }
  };

  return (
    <div className="tbm-ack" lang={lang}>
      <fieldset className="tbm-ack__q">
        <legend>{ui('health', lang)}</legend>
        <div className="tbm-ack__health">
          <button type="button" className={`tbm-ack__mood is-good${health === 'good' ? ' is-on' : ''}`} aria-pressed={health === 'good'} onClick={() => setHealth('good')}>
            <TbmIcon name="heart" size={22} />{ui('good', lang)}
          </button>
          <button type="button" className={`tbm-ack__mood is-bad${health === 'bad' ? ' is-on' : ''}`} aria-pressed={health === 'bad'} onClick={() => setHealth('bad')}>
            <TbmIcon name="alert" size={22} />{ui('bad', lang)}
          </button>
        </div>
        {health === 'bad' && <p className="tbm-ack__warn" role="alert">{ui('badTip', lang)}</p>}
      </fieldset>

      <div className="tbm-ack__checks">
        <label className={`tbm-ack__check${ppe ? ' is-on' : ''}`}>
          <input type="checkbox" checked={ppe} onChange={(e) => setPpe(e.target.checked)} />
          <span className="tbm-ack__box"><TbmIcon name="check" size={16} /></span>
          <span>{ui('ppe', lang)}</span>
        </label>
        <label className={`tbm-ack__check${understood ? ' is-on' : ''}`}>
          <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
          <span className="tbm-ack__box"><TbmIcon name="check" size={16} /></span>
          <span>{ui('understood', lang)} <b className="tbm-ack__req">*</b></span>
        </label>
      </div>

      <div className="tbm-ack__row">
        <label><span>{ui('name', lang)} <b className="tbm-ack__req">*</b></span><input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} autoComplete="name" /></label>
        <label><span>{ui('team', lang)}</span><input value={team} maxLength={40} onChange={(e) => setTeam(e.target.value)} /></label>
      </div>

      <div className="tbm-ack__signwrap">
        <span className="tbm-ack__label">{ui('sign', lang)} <b className="tbm-ack__req">*</b></span>
        <SignaturePad hint={ui('signHint', lang)} clearLabel={ui('clear', lang)} onChange={setSignature} resetKey={resetKey} />
      </div>

      <label className="tbm-ack__comment">{ui('comment', lang)}
        <textarea value={comment} maxLength={300} rows={2} placeholder={ui('commentHint', lang)} onChange={(e) => setComment(e.target.value)} />
      </label>

      <p className="tbm-ack__consent">{ui('consent', lang)}</p>
      {err && <p className="tbm-ack__err" role="alert">{err}</p>}
      <button type="button" className="tbm-ack__submit" disabled={disabled || busy} onClick={() => void submit()}>
        <TbmIcon name="check-circle" size={22} />{ui('ack', lang)}
      </button>
    </div>
  );
}
