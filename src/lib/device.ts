import { useEffect, useState } from 'react';

/**
 * 기기별 역할(D45, 사용자 2026-12-29): 휴대폰 = 통합모델(3D) 보기, 태블릿 = 3D + 공정 시뮬레이션, PC = 전부(입력·공정·기성).
 * 태블릿은 폭이 아니라 「손가락이 주 입력」으로 가른다 — 작은 노트북 창(마우스)은 PC 화면 그대로.
 */
export type Device = 'phone' | 'tablet' | 'pc';

/** 손가락이 주 입력인 기기 중 짧은 변이 이보다 작으면 휴대폰(가로로 돌려도 휴대폰). */
const PHONE_SHORT_SIDE = 520;
/** 폭이 이 이하이면 입력 방식과 관계없이 휴대폰 화면(아주 좁은 창). */
const PHONE_WIDTH = 640;

export function deviceOf(width: number, height: number, coarse: boolean): Device {
  if (width <= PHONE_WIDTH) return 'phone';
  if (!coarse) return 'pc';
  return Math.min(width, height) <= PHONE_SHORT_SIDE ? 'phone' : 'tablet';
}

const COARSE = '(pointer: coarse)';
export const currentDevice = (): Device => deviceOf(window.innerWidth, window.innerHeight, window.matchMedia(COARSE).matches);

export function useDevice(): Device {
  const [device, setDevice] = useState<Device>(currentDevice);
  useEffect(() => {
    const update = () => setDevice(currentDevice());
    const mql = window.matchMedia(COARSE);
    window.addEventListener('resize', update);
    mql.addEventListener('change', update);
    return () => { window.removeEventListener('resize', update); mql.removeEventListener('change', update); };
  }, []);
  return device;
}
