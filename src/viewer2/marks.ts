/**
 * 위험 표시 층(D44): 통합모델 위에 번호 붙은 위험 표시(BimMark — 테두리 선·바닥 구역·반경 원·번호)를 그린다.
 * 모델 뒤에 가려지지 않게(깊이 시험 없이) 그림 맨 위에 그리고, 화면 사진(snapshot)에도 들어간다.
 * 번호표는 화면 크기가 늘 같다(거리와 무관 — 멀리서도 읽힌다).
 */
import { BufferGeometry, CanvasTexture, Color, DoubleSide, Float32BufferAttribute, Mesh, MeshBasicMaterial, Scene, Sprite, SpriteMaterial, SRGBColorSpace, Vector3, type PerspectiveCamera } from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { BimMark } from '../lib/bimView';
import { hazardStyle } from '../lib/bimHazard';

type ToScene = (x: number, y: number, z: number) => Vector3;

const FONT = "Pretendard, 'Noto Sans KR', 'Apple SD Gothic Neo', 'Malgun Gothic', system-ui, sans-serif";

/** 번호표 그림: 색 원 안 번호 + 흰 바탕 이름, 아래 뾰족한 꼬리(꼬리 끝이 표시 자리). */
function badge(n: number, label: string, color: string): { tex: CanvasTexture; w: number; h: number; cx: number } {
  const k = 2, H = 30 * k, tip = 8 * k, pad = 9 * k;
  const c = document.createElement('canvas');
  const g = c.getContext('2d')!;
  g.font = `700 ${15 * k}px ${FONT}`;
  const tw = Math.ceil(g.measureText(label).width);
  const w = H + pad + tw + pad;
  c.width = w + 4; c.height = H + tip + 4;
  const x0 = 2, y0 = 2, r = H / 2;
  g.beginPath();
  g.moveTo(x0 + r, y0); g.lineTo(x0 + w - r, y0); g.arc(x0 + w - r, y0 + r, r, -Math.PI / 2, Math.PI / 2);
  g.lineTo(x0 + r, y0 + H); g.arc(x0 + r, y0 + r, r, Math.PI / 2, (3 * Math.PI) / 2);
  g.closePath();
  g.fillStyle = 'rgba(255,255,255,0.97)'; g.fill();
  g.lineWidth = 2 * k; g.strokeStyle = color; g.stroke();
  // 꼬리(원 아래)
  g.beginPath(); g.moveTo(x0 + r - 6 * k, y0 + H - 1); g.lineTo(x0 + r, y0 + H + tip); g.lineTo(x0 + r + 6 * k, y0 + H - 1); g.closePath();
  g.fillStyle = color; g.fill();
  g.beginPath(); g.arc(x0 + r, y0 + r, r - 1.5 * k, 0, Math.PI * 2); g.fillStyle = color; g.fill();
  g.fillStyle = '#fff'; g.font = `800 ${17 * k}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(String(n), x0 + r, y0 + r + k);
  g.fillStyle = '#111827'; g.font = `700 ${15 * k}px ${FONT}`; g.textAlign = 'left';
  g.fillText(label, x0 + H + pad * 0.55, y0 + r + k);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  return { tex, w: c.width / k, h: c.height / k, cx: (x0 + r) / c.width };
}

export class MarkLayer {
  readonly scene = new Scene();
  private lines: LineMaterial[] = [];
  private badges: { s: Sprite; w: number; h: number }[] = [];

  get empty(): boolean { return this.scene.children.length === 0; }

  clear(): void {
    this.scene.traverse((o) => {
      const m = o as Mesh;
      m.geometry?.dispose?.();
      const mat = (m as { material?: { dispose?: () => void; map?: { dispose?: () => void } } }).material;
      mat?.map?.dispose?.(); mat?.dispose?.();
    });
    this.scene.clear();
    this.lines = []; this.badges = [];
  }

  set(marks: readonly BimMark[] | null, toScene: ToScene): void {
    this.clear();
    if (!marks?.length) return;
    for (const m of marks) {
      const st = hazardStyle(m.cat), color = new Color(st.color);
      const polys: Vector3[][] = (m.polys ?? []).map((p) => { const out: Vector3[] = []; for (let i = 0; i + 2 < p.length; i += 3) out.push(toScene(p[i], p[i + 1], p[i + 2])); return out; });
      if (m.shape === 'ring' && m.c && m.r) {
        const ring: Vector3[] = [];
        for (let i = 0; i < 72; i++) { const a = (i / 72) * Math.PI * 2; ring.push(toScene(m.c[0] + Math.cos(a) * m.r, m.c[1] + Math.sin(a) * m.r, m.c[2])); }
        polys.push(ring);
      }
      const fill = m.shape === 'zone';
      for (const poly of polys) {
        if (poly.length < 2) continue;
        if (fill && poly.length >= 3) {
          // 볼록 다각형·원: 가운데에서 부채꼴로.
          const ctr = poly.reduce((a, b) => a.add(b), new Vector3()).multiplyScalar(1 / poly.length);
          const pos: number[] = [];
          for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; pos.push(ctr.x, ctr.y, ctr.z, a.x, a.y, a.z, b.x, b.y, b.z); }
          const geo = new BufferGeometry(); geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
          // 칠한 구역은 구조물 뒤에 가려지게(교각·상판이 앞에 보이게), 테두리 선은 늘 보이게.
          const mesh = new Mesh(geo, new MeshBasicMaterial({ color, transparent: true, opacity: 0.24, side: DoubleSide, depthTest: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
          mesh.renderOrder = 1;
          this.scene.add(mesh);
        }
        const pts: number[] = [];
        for (const p of [...poly, poly[0]]) pts.push(p.x, p.y, p.z);
        const geo = new LineGeometry(); geo.setPositions(pts);
        const px = m.shape === 'edge' ? 4 : 3;
        const mat = new LineMaterial({ color: color.getHex(), linewidth: px, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, dashed: m.shape !== 'edge', dashSize: 1.2, gapSize: 0.7 });
        mat.userData.px = px;
        const line = new Line2(geo, mat);
        line.computeLineDistances();
        line.renderOrder = 2;
        this.scene.add(line);
        this.lines.push(mat);
      }
      const b = badge(m.n, m.label, st.color);
      const s = new Sprite(new SpriteMaterial({ map: b.tex, sizeAttenuation: false, depthTest: false, depthWrite: false, transparent: true }));
      s.center.set(b.cx, 0);
      s.position.copy(toScene(m.at[0], m.at[1], m.at[2]));
      s.renderOrder = 3;
      this.scene.add(s);
      this.badges.push({ s, w: b.w, h: b.h });
    }
  }

  /** 화면 크기·카메라에 맞춘 선 굵기(화소)·번호표 크기(화소). `zoom` — 사진(휴대폰에서 작게 보임)은 크게. */
  update(camera: PerspectiveCamera, width: number, height: number, zoom = 1): void {
    for (const m of this.lines) { m.resolution.set(width, height); m.linewidth = (m.userData.px ?? m.linewidth) * zoom; }
    const p11 = camera.projectionMatrix.elements[5] || 1;
    for (const { s, w, h } of this.badges) s.scale.set((2 * w * zoom) / (p11 * height), (2 * h * zoom) / (p11 * height), 1);
  }
}
