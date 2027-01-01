import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { putBimPicked, withRo, type BimPick, type BimView } from '../../lib/bimView';
import { hazardStyle } from '../../lib/bimHazard';
import type { Located } from './useBimLocate';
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
export function BimPickBar({ pick, getViewer, selection, busy: finding, externalOf, nameOf, located, locating, missed, onAlt, capture }: {
  pick: BimPick;
  /** 글에서 찾은 위치(useBimLocate) — 있으면 그 위치·위험 표시를 같이 저장한다. */
  located?: Located | null;
  locating?: boolean;
  missed?: boolean;
  onAlt?: (label: string) => void;
  /** 지금의 3D 화면(뷰어는 화면이 열린 뒤에 생긴다). */
  getViewer: () => TilesViewer | null;
  selection: readonly number[];
  /** 묶음 색을 칠할 부재를 아직 찾는 중 — 색 없는 사진이 저장되지 않게 기다린다. */
  busy?: boolean;
  /** 구간을 나눠 찍은 사진(묶음 색일 때) — 있으면 이것이 기본 저장이고, 지금 화면 그대로 저장하는 단추가 따로 생긴다. */
  capture?: (onStep: (text: string) => void) => Promise<string>;
  externalOf: (dbId: number) => Promise<string | null>;
  nameOf: (dbId: number) => string;
}) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false), [step, setStep] = useState('');
  const [err, setErr] = useState('');
  const back = () => navigate(pick.returnTo, { replace: true });

  const save = async (strips: boolean) => {
    const viewer = getViewer();
    if (!viewer) { setErr('3D 화면이 아직 준비되지 않았습니다.'); return; }
    setBusy(true); setErr('');
    try {
      const ids = selection.slice(-300);
      const objects = (await Promise.all(ids.map((id) => externalOf(id).catch(() => null)))).filter((x): x is string => !!x);
      const names = [...new Set(ids.map((id) => nameOf(id)).filter(Boolean))].slice(0, 12);
      // 사진은 막대 자리 없이 그 구간이 가운데 오게(화면은 막대 위쪽 가운데에 맞춰 둔다).
      const inset = viewer.bottomInset, seen = viewer.getView();
      if (inset) viewer.setBottomInset(0);
      let image: string;
      try {
        if (strips && capture) image = await capture(setStep);
        else {
          image = await toDataUrl(await viewer.snapshot(1280));
          if (image.length > 380_000) image = await toDataUrl(await viewer.snapshot(880));
        }
      } finally { if (inset) viewer.setBottomInset(inset); }
      const view: BimView = {
        engine: 'mir', ...seen, objects, names, count: ids.length, at: new Date().toISOString(),
        ...(located ? { place: located.place, marks: located.marks, ...(located.clip ? { clip: located.clip } : {}), ...(located.terrain === false ? { terrain: false } : {}) } : {}),
      };
      putBimPicked({ pick, view, image: image.length <= 580_000 ? image : null });
      back();
    } catch (e) { setErr(`저장 실패: ${errMessage(e)}`); setBusy(false); }
  };

  return (
    <div className="bim-pick" role="region" aria-label={`${pick.purpose} 지정`}>
      <div className="bim-pick__text">
        <b>{pick.title} — {pick.purpose} 지정</b>
        {locating ? <span>작업 내용의 위치를 모델 속성(구조물·구간·교각 번호·측점)에서 검색 중입니다…</span>
          : located ? (
            <>
              <span className="bim-pick__place">
                <span className="bim-pick__tag">{located.broad ? '구조물 전체' : located.via === 'links' ? `4D 연결 부재 ${located.count}개` : '찾은 위치'}</span>
                <strong>{located.place}</strong>
                {located.found.length > 0 && <em>작업 내용의 「{located.found.join('」 「')}」</em>}
              </span>
              {located.broad && <span>구간이 특정되지 않아 넓은 범위로 표시했습니다 — 「P3~P5」 「41km600」 「환기구 #15」처럼 입력하면 해당 구간만 표시합니다.</span>}
              {located.marks.length > 0 && (
                <span className="bim-pick__legend">
                  {located.marks.map((m) => (
                    <span key={m.n} className="bim-pick__mark" title={m.note}>
                      <i style={{ background: hazardStyle(m.cat).color }}>{m.n}</i>{m.label}
                    </span>
                  ))}
                </span>
              )}
              {located.alts.length > 0 && (
                <span className="bim-pick__alts">
                  {located.alts.map((a) => <button key={a.label} type="button" className="chip" onClick={() => onAlt?.(a.label)}>{a.label}</button>)}
                </span>
              )}
            </>
          ) : (
            pick.paint ? <span>{finding ? '부재를 검색해 색상을 적용하는 중입니다…' : '금회 기성 대상 부재를 색상으로 표시했습니다. 저장하면 구간별 측면 현황도를 작성합니다.'}</span> : <span>{missed ? '작업 내용에서 작업 위치를 찾지 못했습니다. ' : ''}부재를 선택하고(화면 클릭·Ctrl/Shift 여러 개, 또는 모델 트리) 「선택 확대」로 화면을 맞추세요. 선택한 부재는 강조 표시되어 저장됩니다.</span>
          )}
        {err && <span className="bim-pick__err">{err}</span>}
      </div>
      <span className="bim-pick__count">{pick.paint ? '금회 부재' : '선택한 부재'} <b>{selection.length}</b>개</span>
      <button type="button" className="btn btn--sm" disabled={busy} onClick={back}>취소</button>
      {capture && <button type="button" className="btn btn--sm" disabled={busy || locating || finding} onClick={() => void save(false)}>현재 화면</button>}
      <button type="button" className="btn btn--sm btn--primary" disabled={busy || locating || finding} onClick={() => void save(true)}>{busy ? step || '저장 중…' : `이 화면을 ${withRo(pick.purpose)}`}</button>
    </div>
  );
}
