import type { ReactNode } from 'react';
import { UiIcon } from '../icons/UiIcon';

export type MemberTab = 'work' | 'log' | 'props';
const TABS: readonly (readonly [MemberTab, string])[] = [['work', '공정·공사비'], ['log', '기록'], ['props', '속성']];

/**
 * 부재 창(D55): 부재를 골랐을 때만 오른쪽에 뜬다. 무엇인지(이름·자리) → 공정·기록·속성 → 할 수 있는 일(확대·숨기기·이 부재만·이슈).
 * 접으면 제목과 할 일만 남아 3D 를 덜 가린다. ✕ 는 선택 해제.
 */
export function MemberPanel({ title, sub, count, tab, onTab, tabs = true, folded, onFold, onClear, actions, children }: {
  title: string; sub: string; count: number;
  tab: MemberTab; onTab: (t: MemberTab) => void;
  /** 공정·기록 탭을 쓸 수 있는 화면인가(아니면 속성만). */
  tabs?: boolean;
  folded: boolean; onFold: (v: boolean) => void; onClear: () => void;
  actions: readonly { label: string; title: string; run?: () => void }[];
  children: ReactNode;
}) {
  return (
    <aside className={`member-panel${folded ? ' is-folded' : ''}`} aria-label="부재 정보">
      <header className="member-panel__h">
        <div className="member-card__head">
          <strong title={title}>{title}</strong>
          {sub && <span className="muted" title={sub}>{sub}</span>}
        </div>
        <button type="button" className={`ic-only member-panel__fold${folded ? ' is-folded' : ''}`} aria-expanded={!folded} onClick={() => onFold(!folded)} aria-label={folded ? '부재 정보 펼치기' : '부재 정보 접기'} title={folded ? '펼치기' : '접기'}><UiIcon name="chevron-down" size={16} /></button>
        <button type="button" className="ic-only" onClick={onClear} aria-label="선택 해제" title="선택 해제 (Esc)"><UiIcon name="x" size={16} /></button>
      </header>
      {!folded && (
        <>
          {tabs && (
            <div className="threed-test__tabs member-panel__tabs" role="group" aria-label="오른쪽 창">
              {TABS.map(([k, label]) => <button key={k} type="button" aria-pressed={tab === k} onClick={() => onTab(k)}>{label}</button>)}
            </div>
          )}
          <div className="member-panel__body">{children}</div>
        </>
      )}
      <div className="member-panel__f" role="toolbar" aria-label="선택과 보이기">
        <span className="muted tabular">선택 {count.toLocaleString()}개</span>
        {actions.map((a) => <button key={a.label} type="button" className="btn btn--sm" disabled={!a.run} title={a.title} onClick={a.run}>{a.label}</button>)}
      </div>
    </aside>
  );
}
