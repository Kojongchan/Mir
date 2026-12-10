/**
 * 신엔진 시험(D41) — 단면(평면·상자)과 손잡이. 기존 통합모델(3D)과 같은 규칙·같은 손잡이(three 의 TransformControls)를 쓰되,
 * 그림은 신엔진 캔버스 위에 겹친 투명 WebGL 캔버스에 같은 카메라로 그린다(엔진은 잘림 평면만 받는다).
 * 좌표는 타일셋(Z 위) 그대로. 축: 0 X · 1 Y · 2 높이(Z).
 */
import { Box3, BoxGeometry, EdgesGeometry, LineBasicMaterial, LineSegments, Object3D, PlaneGeometry, Scene, Vector2, Vector3, WebGLRenderer } from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { LabEngine } from './LabEngine';

export type SectionMode = 'plane' | 'box';
export type GizmoMode = 'translate' | 'rotate' | 'scale';

const AXES = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)];
const ORANGE = 0xf59e0b;

export class LabSection {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private gizmo: TransformControls | null = null;
  private section: { mode: SectionMode; obj: Object3D; flip: boolean; extent?: number } | null = null;
  private drawn = false;
  private readonly offFrame: () => void;
  private readonly onDown = (e: PointerEvent) => { this.grab(e); };
  /** 손잡이를 누른 뒤 다음 손 뗌까지 true(그 클릭은 선택으로 치지 않는다). */
  gizmoHeld = false;
  /** 단면이 바뀔 때(손잡이로 끌 때 포함). */
  onChange?: () => void;

  constructor(private readonly engine: LabEngine, overlay: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas: overlay, alpha: true, antialias: true });
    this.renderer.setClearColor(0x000000, 0);
    this.offFrame = engine.onFrame(() => this.render());
    // 엔진 카메라 조작보다 먼저(같은 캔버스의 잡기 단계): 손잡이를 누르면 카메라는 쉰다.
    engine.element.addEventListener('pointerdown', this.onDown, { capture: true });
  }

  get mode(): SectionMode | null { return this.section?.mode ?? null; }

  private gizmoControls(): TransformControls {
    if (this.gizmo) return this.gizmo;
    const g = new TransformControls(this.engine.camera, this.engine.element);
    g.setSize(0.9);
    g.addEventListener('change', () => this.engine.requestDraw());
    g.addEventListener('objectChange', () => { this.apply(); this.onChange?.(); });
    g.addEventListener('dragging-changed', (e) => {
      const dragging = (e as unknown as { value: boolean }).value;
      this.engine.controls.enabled = !dragging;
      if (!dragging) window.setTimeout(() => { this.gizmoHeld = false; }, 0);
    });
    this.scene.add(g.getHelper());
    this.gizmo = g;
    return g;
  }

  private grab(event: PointerEvent): void {
    const g = this.gizmo;
    if (!g || !g.object || !g.enabled || event.button !== 0) return;
    const rect = this.engine.element.getBoundingClientRect();
    g.pointerHover({ x: ((event.clientX - rect.left) / rect.width) * 2 - 1, y: -((event.clientY - rect.top) / rect.height) * 2 + 1, button: 0 } as never);
    if (!g.axis) return;
    this.engine.controls.enabled = false;
    this.gizmoHeld = true;
    const release = () => {
      window.removeEventListener('pointerup', release, true);
      if (!g.dragging) { this.engine.controls.enabled = true; window.setTimeout(() => { this.gizmoHeld = false; }, 0); }
    };
    window.addEventListener('pointerup', release, true);
  }

  /**
   * 단면 평면: `axis` 방향 법선, 지나는 점 `at`(없으면 지금 단면 위치 → 보는 곳). 기본은 축 + 쪽을 잘라 낸다(높이: 위쪽).
   * 면 크기 `extent`(없으면 지금 단면 크기 → 보는 거리에 맞춤)는 구조물 범위를 넘지 않는다.
   */
  plane(axis: 0 | 1 | 2, at?: Vector3, extent?: number): void {
    const box = this.engine.structureBox();
    if (!box) return;
    const focus = this.engine.viewFocus();
    const was = this.section;
    const centre = at ?? (was ? was.obj.position.clone() : focus.point);
    const ext = extent ?? (was?.mode === 'plane' ? was.extent : was?.mode === 'box' ? Math.max(was.obj.scale.x, was.obj.scale.y, was.obj.scale.z) * 1.5 : undefined)
      ?? focus.reach * 1.5;
    const flip = was?.mode === 'plane' ? was.flip : false;
    this.clear(false);
    const obj = new Object3D();
    obj.position.copy(centre);
    obj.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), AXES[axis]);
    const size = box.getSize(new Vector3());
    const along = (v: Vector3) => Math.abs(v.x) * size.x + Math.abs(v.y) * size.y + Math.abs(v.z) * size.z;
    const w = Math.max(1, Math.min(along(new Vector3(1, 0, 0).applyQuaternion(obj.quaternion)) * 1.1, ext));
    const h = Math.max(1, Math.min(along(new Vector3(0, 0, 1).applyQuaternion(obj.quaternion)) * 1.1, ext));
    const geo = new PlaneGeometry(w, h).rotateX(-Math.PI / 2);
    obj.add(new LineSegments(new EdgesGeometry(geo), new LineBasicMaterial({ color: ORANGE, depthTest: false })));
    geo.dispose();
    this.scene.add(obj);
    this.section = { mode: 'plane', obj, flip, extent: ext };
    this.apply();
  }

  /** 단면 상자: 타일셋 상자(없으면 보는 곳 둘레 — 보는 거리의 약 0.7배 정육면체, 구조물 안). 상자 안만 남는다. */
  box(b?: Box3): void {
    const box = b ?? this.boxAroundFocus();
    if (!box || box.isEmpty()) return;
    this.clear(false);
    const obj = new Object3D();
    obj.position.copy(box.getCenter(new Vector3()));
    obj.scale.copy(box.getSize(new Vector3()).max(new Vector3(0.1, 0.1, 0.1)));
    const geo = new BoxGeometry(1, 1, 1);
    obj.add(new LineSegments(new EdgesGeometry(geo), new LineBasicMaterial({ color: ORANGE, depthTest: false })));
    geo.dispose();
    this.scene.add(obj);
    this.section = { mode: 'box', obj, flip: false };
    this.apply();
  }

  private boxAroundFocus(): Box3 | null {
    const all = this.engine.structureBox()?.expandByScalar(1);
    if (!all) return null;
    const { point, reach } = this.engine.viewFocus();
    const half = Math.min(Math.max(reach * 0.35, 2), 500);
    const b = new Box3(point.clone().subScalar(half), point.clone().addScalar(half)).intersect(all);
    return b.isEmpty() ? all : b;
  }

  /** 평면 단면의 잘라 내는 쪽 바꾸기. */
  flip(): void {
    if (this.section?.mode !== 'plane') return;
    this.section.flip = !this.section.flip;
    this.apply();
  }

  /** 손잡이: 이동·회전·크기(상자만), null 이면 숨김. */
  setGizmo(mode: GizmoMode | null): void {
    const g = this.gizmoControls();
    if (!this.section || !mode || (mode === 'scale' && this.section.mode !== 'box')) { g.detach(); this.engine.requestDraw(); return; }
    g.setMode(mode);
    g.setSpace('local');
    const plane = this.section.mode === 'plane';
    g.showX = !plane || mode === 'rotate';
    g.showZ = !plane || mode === 'rotate';
    g.showY = !plane || mode === 'translate';
    g.setSize(plane ? 0.75 : 0.85);
    g.attach(this.section.obj);
    this.engine.requestDraw();
  }

  /** 단면 끄기(`detach`: 손잡이도 뗀다). */
  clear(detach = true): void {
    if (detach) this.gizmo?.detach();
    if (this.section) {
      this.scene.remove(this.section.obj);
      this.section.obj.traverse((o) => { const l = o as LineSegments; l.geometry?.dispose(); (l.material as LineBasicMaterial | undefined)?.dispose?.(); });
      this.section = null;
    }
    this.engine.setClip([]);
  }

  /** 단면 물체 → 잘림 평면. 평면: 지역 +Y 쪽을 잘라 냄(뒤집기: 반대). 상자: 여섯 면 안쪽만 남김. */
  private apply(): void {
    const s = this.section;
    if (!s) { this.engine.setClip([]); return; }
    s.obj.updateMatrixWorld(true);
    const q = s.obj.quaternion, c = s.obj.position;
    if (s.mode === 'plane') {
      const n = new Vector3(0, s.flip ? 1 : -1, 0).applyQuaternion(q);
      this.engine.setClip([{ normal: n.toArray(), at: c.toArray() }]);
    } else {
      const planes: { normal: number[]; at: number[] }[] = [];
      const scale = s.obj.scale;
      for (const [axis, half] of [[new Vector3(1, 0, 0), Math.abs(scale.x) / 2], [new Vector3(0, 1, 0), Math.abs(scale.y) / 2], [new Vector3(0, 0, 1), Math.abs(scale.z) / 2]] as const) {
        const u = axis.clone().applyQuaternion(q);
        planes.push({ normal: u.toArray(), at: c.clone().addScaledVector(u, -half).toArray() });
        planes.push({ normal: u.clone().negate().toArray(), at: c.clone().addScaledVector(u, half).toArray() });
      }
      this.engine.setClip(planes);
    }
  }

  /** 엔진이 그림을 보낸 직후: 같은 카메라로 윤곽·손잡이를 겹쳐 그린다. */
  private render(): void {
    const has = this.scene.children.length > 0 && (!!this.section || !!this.gizmo?.object);
    if (!has && !this.drawn) return;
    const el = this.engine.element, w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight);
    const size = this.renderer.getSize(new Vector2());
    if (size.x !== w || size.y !== h) {
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
      this.renderer.setSize(w, h, false);
    }
    this.renderer.render(this.scene, this.engine.camera);
    this.drawn = has;
  }

  dispose(): void {
    this.offFrame();
    this.engine.element.removeEventListener('pointerdown', this.onDown, { capture: true });
    this.clear();
    if (this.gizmo) { this.gizmo.detach(); this.gizmo.dispose(); }
    this.renderer.dispose();
  }
}
