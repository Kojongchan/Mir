import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { saveTbmArea, type TbmAreaView } from '../../lib/tbm/data';
import { errMessage } from '../../lib/errors';
import type { TilesViewer } from '../../viewer2/TilesViewer';

/** TBM 화면에서 「3D 모델에서 지정」으로 들어왔을 때(navigate state.tbmArea). */
export interface TbmAreaPick { tbmId: string; title: string }

const toDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => (typeof r.result === 'string' ? resolve(r.result) : reject(new Error('사진 변환 실패')));
  r.onerror = () => reject(new Error('사진 변환 실패'));
  r.readAsDataURL(blob);
});

/**
 * 통합모델(자체 엔진) 위의 「TBM 작업 구역 지정」 막대 — TBM 에서 들어왔을 때만 보인다(다른 사용 흐름은 그대로).
 * 지금 시점 + 고른 부재(GlobalId)를 TBM 의 작업 구역으로 저장하고, 강조된 화면 사진을 함께 남긴 뒤 TBM 으로 돌아간다.
 * 장비 운용이 개발되면 같은 화면에 장비 배치를 얹는다(TbmAreaView 에 이어 붙임).
 */
export function TbmAreaBar({ pick, projectId, getViewer, selection, externalOf, nameOf }: {
  pick: TbmAreaPick;
  projectId: string;
  /** 지금의 3D 화면(뷰어는 화면이 열린 뒤에 생긴다). */
  getViewer: () => TilesViewer | null;
  selection: readonly number[];
  externalOf: (dbId: number) => Promise<string | null>;
  nameOf: (dbId: number) => string;
}) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const back = () => navigate(`/project/${projectId}/tbm?open=${pick.tbmId}`, { replace: true });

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
      const view: TbmAreaView = { engine: 'mir', ...viewer.getView(), objects, names, count: ids.length, at: new Date().toISOString() };
      await saveTbmArea(pick.tbmId, view, image.length <= 400_000 ? image : null);
      back();
    } catch (e) { setErr(`저장 실패: ${errMessage(e)}`); setBusy(false); }
  };

  return (
    <div className="tbm3d-bar" role="region" aria-label="TBM 작업 구역 지정">
      <div className="tbm3d-bar__text">
        <b>TBM 「{pick.title}」 작업 구역 지정</b>
        <span>작업 부재를 고르고(화면 클릭·Ctrl/Shift 여러 개, 또는 모델 트리) 「선택 확대」로 잘 보이게 맞추세요. 고른 부재는 강조되어 사진에 남습니다.</span>
        {err && <span className="tbm3d-bar__err">{err}</span>}
      </div>
      <span className="tbm3d-bar__count">고른 부재 <b>{selection.length}</b>개</span>
      <button type="button" className="btn btn--sm" disabled={busy} onClick={back}>취소</button>
      <button type="button" className="btn btn--sm btn--primary" disabled={busy} onClick={() => void save()}>{busy ? '저장 중…' : '이 화면을 작업 구역으로'}</button>
    </div>
  );
}
