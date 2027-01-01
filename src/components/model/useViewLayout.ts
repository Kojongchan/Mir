import { useCallback, useEffect, useState } from 'react';
import { useDevice } from '../../lib/device';
import { keep, stored } from '../sim45d/stored';

/** 3D 화면의 배치(D55): 3D 크게 · 3D + 공정표 · 공정표 크게 · 나란히(큰 모니터). */
export type ViewMode = 'view' | 'gantt' | 'table' | 'side';
export const VIEW_MODES: readonly { key: ViewMode; label: string; title: string }[] = [
  { key: 'view', label: '3D 확대', title: '3D 와 시간 막대만' },
  { key: 'gantt', label: '3D + 공정표', title: '아래에 공정표 — 상단 경계를 드래그해 높이를 조절합니다' },
  { key: 'table', label: '공정표 확대', title: '공정표·내역·물량 확대' },
  { key: 'side', label: '나란히', title: '왼쪽 공정표, 오른쪽 3D — 가운데 경계를 드래그해 폭을 조절합니다' },
];
const MODE_KEY = 'mir.view.mode', SIZE_KEY = (m: ViewMode) => `mir.view.size.${m}`;
/** 새 배치를 쓰는 가장 좁은 폭, 「나란히」를 쓰는 가장 좁은 폭. */
const WIDE = 901, SIDE = 1500;
/** 처음 크기(창 높이·폭에 대한 비율). */
const FIRST: Record<ViewMode, number> = { view: 0, gantt: 0.31, table: 0.62, side: 0.4 };

export interface ViewLayout {
  /** 새 배치를 쓰는 화면인가(시험 메뉴 현장의 PC). 아니면 예전 배치 그대로. */
  on: boolean;
  mode: ViewMode;
  setMode: (m: ViewMode) => void;
  canSide: boolean;
  /** 공정표 창 크기(px): 아래면 높이, 옆이면 폭. */
  size: number;
  setSize: (px: number, done: boolean) => void;
}

export function useViewLayout(allowed: boolean): ViewLayout {
  const device = useDevice();
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  const [picked, setPicked] = useState<ViewMode>(() => stored(MODE_KEY, 'view', (v) => VIEW_MODES.some((m) => m.key === v), (v) => v as ViewMode));
  const canSide = w >= SIDE, mode = picked === 'side' && !canSide ? 'gantt' : picked;
  const [sizes, setSizes] = useState<Partial<Record<ViewMode, number>>>({});
  const size = sizes[mode] ?? stored(SIZE_KEY(mode), 0, (v) => Number(v) > 0, Number) ?? 0;
  const setMode = useCallback((m: ViewMode) => { setPicked(m); keep(MODE_KEY, m); }, []);
  const setSize = useCallback((px: number, done: boolean) => { setSizes((s) => ({ ...s, [mode]: px })); if (done) keep(SIZE_KEY(mode), String(Math.round(px))); }, [mode]);
  return { on: allowed && device === 'pc' && w >= WIDE, mode, setMode, canSide, size: size || Math.round(FIRST[mode] * (mode === 'side' ? w - 64 : window.innerHeight)), setSize };
}
