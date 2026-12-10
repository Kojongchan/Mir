/**
 * 신엔진(타일셋 좌표, Z 위) → 기존 창들의 약속(MirViewHost, 장면 좌표 = Y 위). 장면 (x, y, z) = 타일셋 (x, z, −y).
 * 같은 관측점(장면 좌표로 저장)을 두 메뉴가 같은 자리로 연다. 엔진 상태는 공유하지 않는다(창 코드만 같이 씀).
 */
import { Vector3 } from 'three';
import type { MirViewHost } from '../components/model/viewHost';
import type { LabEngine } from './LabEngine';

export const sceneOf = (x: number, y: number, z: number): Vector3 => new Vector3(x, z, -y);
export const modelOf = (x: number, y: number, z: number): [number, number, number] => [x, -z, y];

export class LabViewHost implements MirViewHost {
  constructor(private readonly engine: LabEngine) {}

  get camera(): { position: Vector3 } {
    const p = this.engine.camera.position;
    return { position: sceneOf(p.x, p.y, p.z) };
  }

  get target(): Vector3 {
    const t = this.engine.controls.getTarget(new Vector3(), false);
    return sceneOf(t.x, t.y, t.z);
  }

  getView(): { position: [number, number, number]; target: [number, number, number] } {
    const p = this.engine.camera.position, t = this.engine.controls.getTarget(new Vector3(), false);
    return { position: [p.x, p.z, -p.y], target: [t.x, t.z, -t.y] };
  }

  setView(view: { position: ArrayLike<number>; target: ArrayLike<number> }, animate = true): void {
    const [px, py, pz] = Array.from(view.position), [tx, ty, tz] = Array.from(view.target);
    if (![px, py, pz, tx, ty, tz].every(Number.isFinite)) return;
    this.engine.lookAtV(new Vector3(...modelOf(px, py, pz)), new Vector3(...modelOf(tx, ty, tz)), animate);
  }

  frameAll(): void { this.engine.frameAll(); }

  snapshot(maxWidth = 960): Promise<Blob> { return this.engine.capture(maxWidth, 'image/jpeg'); }

  onViewChange(listener: () => void): () => void { return this.engine.onViewChange(listener); }

  sceneToScreen(x: number, y: number, z: number): { x: number; y: number } | null {
    const r = this.toScreen(...modelOf(x, y, z));
    return r && { x: r.x, y: r.y };
  }

  toScreen(x: number, y: number, z: number): { x: number; y: number; distance: number } | null {
    const cam = this.engine.camera;
    cam.updateMatrixWorld();
    const p = new Vector3(x, y, z), distance = p.distanceTo(cam.position);
    p.project(cam);
    if (p.z > 1 || p.z < -1) return null;
    const el = this.engine.element;
    return { x: ((p.x + 1) / 2) * el.clientWidth, y: ((1 - p.y) / 2) * el.clientHeight, distance };
  }

  sceneToModel(x: number, y: number, z: number): [number, number, number] { return modelOf(x, y, z); }

  modelToScene(x: number, y: number, z: number): Vector3 { return sceneOf(x, y, z); }

  lookAt(eye: Vector3, target: Vector3, animate = true): void {
    this.engine.lookAtV(new Vector3(...modelOf(eye.x, eye.y, eye.z)), new Vector3(...modelOf(target.x, target.y, target.z)), animate);
  }
}
