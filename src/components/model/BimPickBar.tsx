import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { putBimPicked, withRo, type BimPick, type BimView } from '../../lib/bimView';
import { errMessage } from '../../lib/errors';
import type { TilesViewer } from '../../viewer2/TilesViewer';

const toDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => (typeof r.result === 'string' ? resolve(r.result) : reject(new Error('사진 변환 실패')));
  r.onerror = () => reject(new Error('사진 변환 실패'));
  r.readAsDataURL(blob);
});

/**
 * 통합모델(자체 엔진) 위 「이 화면을 ○○로」 막대 — 다른 메뉴가 BIM 화면을 붙이려고 넘어왔을 때만 보인다(D44, navigate state.bimPick).
 * 지금 시점 + 고른 부재(GlobalId)·이름 + 부재가 강조된 화면 사진을 그 메뉴로 넘기고 돌아간다(저장은 그 메뉴가).
 * 다른 사용 흐름의 통합모델 화면은 그대로다.
 */
export function BimPickBar({ pick, getViewer, selection, externalOf, nameOf }: {
  pick: BimPick;
  /** 지금의 3D 화면(뷰어는 화면이 열린 뒤에 생긴다). */
  getViewer: () => TilesViewer | null;
  selection: readonly number[];
  externalOf: (dbId: number) => Promise<string | null>;
  nameOf: (dbId: number) => string;
}) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const back = () => navigate(pick.returnTo, { replace: true });

  const save = async () => {
    const viewer = getViewer();
    if (!viewer) { setErr('3D 화면이 아직 준비되지 않았습니다.'); return; }
    setBusy(true); setErr('');
    try {
      const ids = selection.slice(-300);
      const objects = (await Promise.all(ids.map((id) => externalOf(id).catch(() => null)))).filter((x): x is string => !!x);
      const names = [...new Set(ids.map((id) => nameOf(id)).filter(Boolean))].slice(0, 12);
      let image = await toDataUrl(await viewer.snapshot(1280));
      if (image.length > 380_000) image = await toDataUrl(await viewer.snapshot(880));
      const view: BimView = { engine: 'mir', ...viewer.getView(), objects, names, count: ids.length, at: new Date().toISOString() };
      putBimPicked({ pick, view, image: image.length <= 400_000 ? image : null });
      back();
    } catch (e) { setErr(`저장 실패: ${errMessage(e)}`); setBusy(false); }
  };

  return (
    <div className="bim-pick" role="region" aria-label={`${pick.purpose} 지정`}>
      <div className="bim-pick__text">
        <b>{pick.title} — {pick.purpose} 지정</b>
        <span>부재를 고르고(화면 클릭·Ctrl/Shift 여러 개, 또는 모델 트리) 「선택 확대」로 잘 보이게 맞추세요. 고른 부재는 강조되어 사진에 남습니다.</span>
        {err && <span className="bim-pick__err">{err}</span>}
      </div>
      <span className="bim-pick__count">고른 부재 <b>{selection.length}</b>개</span>
      <button type="button" className="btn btn--sm" disabled={busy} onClick={back}>취소</button>
      <button type="button" className="btn btn--sm btn--primary" disabled={busy} onClick={() => void save()}>{busy ? '저장 중…' : `이 화면을 ${withRo(pick.purpose)}`}</button>
    </div>
  );
}
