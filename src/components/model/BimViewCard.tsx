import type { ReactNode } from 'react';
import type { BimView } from '../../lib/bimView';

/**
 * 메뉴에 붙은 BIM 화면 카드(D44) — 사진(부재 강조) · 부재 이름 · 「3D에서 보기」·「다시 지정」·「지우기」.
 * 화면이 없으면 안내 + 「3D 모델에서 지정」. 자체 엔진이 아닌 현장(Autodesk 뷰어)은 안내만.
 */
export function BimViewCard({ title, purpose, view, image, canEdit, ready = true, hint, icon, onPick, onShow, onClear }: {
  title: string;
  /** 무엇으로 지정하는지(예: 작업 구역). */
  purpose: string;
  view: Pick<BimView, 'names' | 'count'> | null;
  image: string | null;
  canEdit: boolean;
  /** 이 현장이 자체 엔진 통합모델인지. */
  ready?: boolean;
  /** 비어 있을 때 설명. */
  hint?: ReactNode;
  icon?: ReactNode;
  onPick: () => void;
  onShow: () => void;
  onClear: () => void;
}) {
  return (
    <section className="bim-card">
      <header>{icon}<h3>{title}</h3>{view && <span className="muted">부재 {view.count}개</span>}</header>
      {view ? (
        <>
          <button type="button" className="bim-card__img" onClick={onShow} title="통합모델에서 이 시점으로 열기">
            {image ? <img src={image} alt={`${purpose} 3D 화면`} /> : <span className="bim-card__ph" />}
          </button>
          {view.names.length > 0 && (
            <p className="bim-card__names">{view.names.slice(0, 4).join(' · ')}{view.count > 4 ? ` 외 ${view.count - Math.min(4, view.names.length)}개` : ''}</p>
          )}
          <div className="bim-card__btns">
            <button type="button" className="btn btn--sm" onClick={onShow}>3D에서 보기</button>
            {canEdit && <button type="button" className="btn btn--sm" onClick={onPick}>다시 지정</button>}
            {canEdit && <button type="button" className="btn btn--sm btn--ghost" onClick={onClear}>지우기</button>}
          </div>
        </>
      ) : ready ? (
        <div className="bim-card__empty">
          {hint && <p>{hint}</p>}
          {canEdit && <button type="button" className="btn btn--sm btn--primary" onClick={onPick}>3D 모델에서 지정</button>}
        </div>
      ) : <p className="bim-card__empty muted">이 현장의 통합모델은 Autodesk 뷰어라 BIM 화면 연결은 자체 엔진 현장부터 됩니다.</p>}
    </section>
  );
}
