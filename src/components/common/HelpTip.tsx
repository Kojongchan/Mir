import { useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * ⓘ 도움말: 마우스를 올리거나(또는 키보드로 초점) 누르면 설명 말풍선. 처음 쓰는 사람이 옵션 뜻을 알 수 있게.
 * 말풍선은 문서 맨 위(포털)에 고정 위치로 그려 창·스크롤 영역에 잘리지 않는다.
 */
export function HelpTip({ children, label = '도움말' }: { children: ReactNode; label?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [at, setAt] = useState<{ x: number; y: number; below: boolean } | null>(null);
  const open = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const below = r.top < 180; // 위쪽 공간이 좁으면 아래로
    setAt({ x: Math.min(Math.max(r.left + r.width / 2, 150), window.innerWidth - 150), y: below ? r.bottom + 6 : r.top - 6, below });
  };
  const close = () => setAt(null);
  return (
    <>
      {/* span(버튼 아님): <label> 안에 있어도 그 label 의 입력칸을 가로채지 않게. 누름은 기본 동작(체크 토글 등)을 막는다. */}
      <span ref={ref} className="help-tip" role="button" tabIndex={0} aria-label={label}
        onMouseEnter={open} onMouseLeave={close} onFocus={open} onBlur={close}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); open(); /* 마우스는 올리면 이미 열림 — 누름은 터치용(닫기 = 다른 곳 누름) */ }}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (at) close(); else open(); } if (e.key === 'Escape') close(); }}>
        i
      </span>
      {at && createPortal(
        <div role="tooltip" className={`help-tip__pop${at.below ? ' is-below' : ''}`} style={{ left: at.x, top: at.y }}>{children}</div>,
        document.body,
      )}
    </>
  );
}
