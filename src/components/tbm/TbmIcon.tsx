/**
 * 안전·TBM 화면 아이콘 — 선 아이콘(currentColor), 24 격자. 공종(위험 분류)·재생·서명·진행 등.
 * 디자인 시스템 규칙: 색은 글자색을 따르고, 채움은 옅게.
 */
import type { ReactElement } from 'react';

export type TbmIconName =
  | 'play' | 'pause' | 'speaker' | 'globe' | 'check' | 'check-circle' | 'user' | 'users' | 'pen' | 'camera' | 'printer'
  | 'monitor' | 'qr' | 'translate' | 'sparkle' | 'alert' | 'thermo' | 'wind' | 'umbrella' | 'x' | 'chev-left' | 'chev-right'
  | 'expand' | 'plus' | 'trash' | 'copy' | 'clock' | 'message' | 'list' | 'phone' | 'heart' | 'hardhat' | 'refresh' | 'link'
  // 위험 분류
  | 'cat-common' | 'cat-fall' | 'cat-falling' | 'cat-equip' | 'cat-lift' | 'cat-excav' | 'cat-elec' | 'cat-fire' | 'cat-heat'
  | 'cat-cold' | 'cat-weather' | 'cat-confined' | 'cat-tunnel' | 'cat-bridge' | 'cat-concrete' | 'cat-tidy';

const P: Record<TbmIconName, ReactElement> = {
  play: <path d="M8 5.5v13l10.5-6.5L8 5.5z" fill="currentColor" fillOpacity={0.15} />,
  pause: <><rect x="6.5" y="5.5" width="3.5" height="13" rx="1" /><rect x="14" y="5.5" width="3.5" height="13" rx="1" /></>,
  speaker: <><path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z" fill="currentColor" fillOpacity={0.12} /><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" /></>,
  globe: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.5 2.5 3.5 5.5 3.5 8.5s-1 6-3.5 8.5c-2.5-2.5-3.5-5.5-3.5-8.5s1-6 3.5-8.5z" /></>,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  'check-circle': <><circle cx="12" cy="12" r="8.5" fill="currentColor" fillOpacity={0.12} /><path d="M8 12.5l3 3 5-6" /></>,
  user: <><circle cx="12" cy="8.5" r="3.5" /><path d="M5 19.5c1-3.5 3.8-5.5 7-5.5s6 2 7 5.5" /></>,
  users: <><circle cx="9" cy="9" r="3" /><path d="M3.5 18.5c.8-3 3-4.5 5.5-4.5s4.7 1.5 5.5 4.5" /><path d="M15 6.5a3 3 0 0 1 0 5.5M17 14.2c1.8.6 3 2 3.5 4.3" /></>,
  pen: <><path d="M4 20l1-4L16 5l3 3L8 19l-4 1z" fill="currentColor" fillOpacity={0.1} /><path d="M14 7l3 3" /></>,
  camera: <><path d="M4 8h3l1.5-2h7L17 8h3v11H4z" fill="currentColor" fillOpacity={0.1} /><circle cx="12" cy="13" r="3.5" /></>,
  printer: <><path d="M7 9V4h10v5" /><rect x="4" y="9" width="16" height="7" rx="1.5" /><path d="M7 14h10v6H7z" /></>,
  monitor: <><rect x="3" y="4.5" width="18" height="12" rx="1.5" fill="currentColor" fillOpacity={0.1} /><path d="M9 20h6M12 16.5V20" /><path d="M10.5 8.5v4.5l4-2.25z" /></>,
  qr: <><rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" /><rect x="4" y="14" width="6" height="6" rx="1" /><path d="M14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2" /></>,
  translate: <><path d="M4 6h8M8 4v2M5.5 6c.6 2.5 2.5 4.6 5 5.5M10.5 6c-.6 2.8-2.6 5-5.5 6" /><path d="M12.5 20l3.5-8.5L19.5 20M13.8 17h4.4" /></>,
  sparkle: <path d="M12 3.5l1.8 5 5 1.8-5 1.8-1.8 5-1.8-5-5-1.8 5-1.8zM18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" fill="currentColor" fillOpacity={0.15} />,
  alert: <><path d="M12 4l9 15.5H3z" fill="currentColor" fillOpacity={0.12} /><path d="M12 10v4.5M12 17.2v.3" /></>,
  thermo: <><path d="M10 14.5V5a2 2 0 0 1 4 0v9.5a4 4 0 1 1-4 0z" /><path d="M12 9v7" /></>,
  wind: <path d="M3 9h11a2.5 2.5 0 1 0-2.5-2.5M3 13h15a2.5 2.5 0 1 1-2.5 2.5M3 17h8" />,
  umbrella: <><path d="M3.5 12a8.5 8.5 0 0 1 17 0z" fill="currentColor" fillOpacity={0.1} /><path d="M12 12v6a2 2 0 0 1-4 0" /></>,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  'chev-left': <path d="M15 5l-7 7 7 7" />,
  'chev-right': <path d="M9 5l7 7-7 7" />,
  expand: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  trash: <path d="M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13" />,
  copy: <><rect x="8" y="8" width="11" height="12" rx="1.5" /><path d="M5 15V5.5A1.5 1.5 0 0 1 6.5 4H15" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  message: <path d="M4 5h16v11H9l-5 4z" fill="currentColor" fillOpacity={0.1} />,
  list: <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.5M4.5 12h.5M4.5 18h.5" />,
  phone: <><rect x="7" y="3" width="10" height="18" rx="2" /><path d="M11 18h2" /></>,
  heart: <path d="M12 19.5s-7.5-4.6-7.5-10A4.2 4.2 0 0 1 12 7a4.2 4.2 0 0 1 7.5 2.5c0 5.4-7.5 10-7.5 10z" fill="currentColor" fillOpacity={0.12} />,
  hardhat: <><path d="M4 16a8 8 0 0 1 16 0z" fill="currentColor" fillOpacity={0.12} /><path d="M3 16h18v2.5H3zM10 8.5V6h4v2.5" /></>,
  refresh: <path d="M19 8a7.5 7.5 0 1 0 1 6M19 4v4h-4" />,
  link: <path d="M10 14a4 4 0 0 0 5.6 0l3-3a4 4 0 0 0-5.6-5.6l-1 1M14 10a4 4 0 0 0-5.6 0l-3 3a4 4 0 0 0 5.6 5.6l1-1" />,
  'cat-common': <path d="M12 3.5l7 2.8v5.4c0 4.4-3 7.4-7 8.8-4-1.4-7-4.4-7-8.8V6.3z" fill="currentColor" fillOpacity={0.12} />,
  'cat-fall': <><path d="M3 6.5h8M7 6.5v3M3 20h18" /><path d="M16 4v10m-3.5-3.5L16 14l3.5-3.5" /></>,
  'cat-falling': <><rect x="8.5" y="3.5" width="7" height="5.5" rx="1" fill="currentColor" fillOpacity={0.12} /><path d="M12 12v5m-2.5-2.5L12 17l2.5-2.5M4 20.5h16" /></>,
  'cat-equip': <><path d="M3 15.5h11v3H3zM5 15.5v-3.5h5.5l1.5 3.5M12.5 12l3.5-5.5 3.5 2.5-2 3" /><path d="M16 6.5l-1.5 4.5" /></>,
  'cat-lift': <><path d="M5 20V4h11M5 7l3-3M16 4v6" /><path d="M13.5 13a2.5 2.5 0 1 0 5 0c0-1.5-2.5-1.5-2.5-3" /></>,
  'cat-excav': <><path d="M3 18l6-6 4 3 8-8" /><path d="M3 21h18" /><path d="M14 4l3 3-2 2-3-3z" fill="currentColor" fillOpacity={0.12} /></>,
  'cat-elec': <path d="M13 3L5 13.5h6L10 21l8-10.5h-6z" fill="currentColor" fillOpacity={0.15} />,
  'cat-fire': <path d="M12 21c-3.6 0-6-2.4-6-5.6 0-3.4 2.6-5.2 3.4-8.4 2 1.4 3 3.2 3 5 .9-.7 1.5-1.8 1.6-3 1.8 1.6 4 3.8 4 6.4 0 3.2-2.4 5.6-6 5.6z" fill="currentColor" fillOpacity={0.15} />,
  'cat-heat': <><circle cx="12" cy="12" r="4" fill="currentColor" fillOpacity={0.15} /><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8" /></>,
  'cat-cold': <path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5" />,
  'cat-weather': <><path d="M7 15.5h10a3.5 3.5 0 0 0 .5-7A5 5 0 0 0 8 8a3.8 3.8 0 0 0-1 7.5z" fill="currentColor" fillOpacity={0.1} /><path d="M9 18.5l-1 2M13 18.5l-1 2M17 18.5l-1 2" /></>,
  'cat-confined': <><ellipse cx="12" cy="7" rx="7" ry="2.5" /><path d="M5 7v10c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V7" /><path d="M10 12h4" /></>,
  'cat-tunnel': <><path d="M3 20V12a9 9 0 0 1 18 0v8" /><path d="M8 20v-7a4 4 0 0 1 8 0v7" fill="currentColor" fillOpacity={0.1} /></>,
  'cat-bridge': <><path d="M2.5 10h19M4 10v9M20 10v9M12 10v9" /><path d="M4 10c3-4 13-4 16 0" /></>,
  'cat-concrete': <><rect x="3.5" y="6" width="17" height="12" rx="1" fill="currentColor" fillOpacity={0.08} /><path d="M3.5 12h17M9 6v6M15 12v6" /></>,
  'cat-tidy': <><path d="M5 20l4-9 4 2-2 7z" fill="currentColor" fillOpacity={0.12} /><path d="M11 12l6-8" /></>,
};

export function TbmIcon({ name, size = 18, className, label }: { name: TbmIconName; size?: number; className?: string; label?: string }) {
  return (
    <svg className={`tbm-ico${className ? ` ${className}` : ''}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden={label ? undefined : true} role={label ? 'img' : undefined} aria-label={label}>
      {P[name]}
    </svg>
  );
}

/** 위험 분류 열쇠 → 아이콘. */
export const catIcon = (cat?: string): TbmIconName => (`cat-${cat ?? 'common'}` in P ? (`cat-${cat ?? 'common'}` as TbmIconName) : 'cat-common');
