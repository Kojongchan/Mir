/**
 * 신엔진 시험(D41) — 3D 캔버스 위에 겹친 투명 WebGL 캔버스(three). 엔진과 같은 카메라로, 엔진이 그림을 보낸 직후마다 그린다.
 * 단면 윤곽·손잡이(section.ts)와 보행 캐릭터(walk.ts)가 여기에 그린다. 모델 깊이와 섞지 않으므로 늘 모델 위에 보인다.
 * 좌표는 타일셋(Z 위). 장면 좌표(Y 위) 물체는 sceneRoot 아래에 두면 그대로 놓인다.
 */
import { AmbientLight, DirectionalLight, Group, Scene, Vector2, WebGLRenderer, type Object3D } from 'three';
import type { LabEngine } from './LabEngine';

export class LabOverlay {
  readonly scene = new Scene();
  /** 장면 좌표(Y 위) 물체를 넣는 곳: 타일셋 (x, y, z) = 장면 (x, −z, y) — X 축으로 +90°. */
  readonly sceneRoot = new Group();
  private readonly renderer: WebGLRenderer;
  private readonly offFrame: () => void;
  private drawn = false;
  private lit = false;

  constructor(private readonly engine: LabEngine, canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
    this.renderer.setClearColor(0x000000, 0);
    this.sceneRoot.rotation.x = Math.PI / 2;
    this.scene.add(this.sceneRoot);
    this.offFrame = engine.onFrame(() => this.render());
  }

  add(o: Object3D): void { this.scene.add(o); this.engine.requestDraw(); }
  remove(o: Object3D): void { this.scene.remove(o); this.engine.requestDraw(); }

  /** 장면 좌표 물체(보행 캐릭터 등). 빛도 함께(선 재료는 빛과 상관없음). */
  addScene(o: Object3D): void {
    if (!this.lit) {
      this.lit = true;
      const sun = new DirectionalLight(0xffffff, 1.4); sun.position.set(0.3, 1, 0.4);
      this.sceneRoot.add(new AmbientLight(0xffffff, 1.6), sun);
    }
    this.sceneRoot.add(o);
    this.engine.requestDraw();
  }
  removeScene(o: Object3D): void { this.sceneRoot.remove(o); this.engine.requestDraw(); }

  private hasContent(): boolean {
    for (const o of this.scene.children) if (o !== this.sceneRoot && o.visible) return true;
    for (const o of this.sceneRoot.children) if (o.type !== 'AmbientLight' && o.type !== 'DirectionalLight' && o.visible) return true;
    return false;
  }

  private render(): void {
    const has = this.hasContent();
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
    this.renderer.dispose();
  }
}
