import type { Vector3 } from 'three';

/**
 * 시점·측정선·미니맵·이슈 핀 창이 3D 화면에 바라는 것(장면 좌표 = Y 위). 통합모델(3D)의 TilesViewer 가 그대로 맞고,
 * 3D 시험(신엔진)은 src/lab/viewHost.ts 의 어댑터가 같은 약속을 지킨다 — 창 코드는 하나, 엔진은 따로.
 */
export interface MirViewHost {
  readonly camera: { readonly position: Vector3 };
  /** 회전 중심(장면 좌표) */
  readonly target: Vector3;
  getView(): { position: [number, number, number]; target: [number, number, number] };
  setView(view: { position: ArrayLike<number>; target: ArrayLike<number> }, animate?: boolean): void;
  frameAll(): void;
  /** 지금 화면(JPEG), 가로 최대 maxWidth */
  snapshot(maxWidth?: number): Promise<Blob>;
  onViewChange(listener: () => void): () => void;
  sceneToScreen(x: number, y: number, z: number): { x: number; y: number } | null;
  /** 타일셋 좌표(Z 위) 점 → 캔버스 CSS 화소 + 카메라 거리 */
  toScreen(x: number, y: number, z: number): { x: number; y: number; distance: number } | null;
  sceneToModel(x: number, y: number, z: number): [number, number, number];
  modelToScene(x: number, y: number, z: number): Vector3;
  lookAt(eye: Vector3, target: Vector3, animate?: boolean): void;
}
