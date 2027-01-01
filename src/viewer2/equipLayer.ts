/**
 * 장비 층(D57) — 통합모델 위에 장비(관절), 매달린 부재, 하중 원, 자리 칠을 three.js 로 그린다. 계산은 lib/equip 이, 여기는 그 자리에 놓기만 한다.
 * 좌표는 모델 좌표(Z 위): TilesViewer.addExtra 로 얹는다. 장비 하나 = GLB(몸체마다 메시) + 와이어(늘었다 줄었다 하는 원기둥).
 */
import {
  BufferGeometry, Color, CylinderGeometry, Float32BufferAttribute, Group, InstancedMesh, Matrix4, Mesh, Quaternion, Vector3, type Material, type Object3D,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { HeightMap } from '../lib/equip/heights';
import { heightAt } from '../lib/equip/heights';
import { MACHINE_ROOT, type Machine, type Place, type Vec3 } from '../lib/equip/machines';
import { linkEnds } from '../lib/equip/rig';
import { createDecalMaterial, createMachineMaterial } from './objectState';

export interface ExtraHost { addExtra(o: Object3D): void; removeExtra(o: Object3D): void; redrawExtra(o?: Object3D): void }

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
/** 받은 장비 메시(몸체 이름 → 형상) — 같은 장비를 다시 놓을 때 또 받지 않는다. */
const shapes = new Map<string, Promise<Map<string, { geometry: BufferGeometry; matrix: Matrix4 }>>>();

function shapesOf(m: Machine) {
  let p = shapes.get(m.id);
  if (!p) {
    p = loader.loadAsync(`${MACHINE_ROOT}${m.id}.glb`).then((gltf) => {
      const out = new Map<string, { geometry: BufferGeometry; matrix: Matrix4 }>();
      gltf.scene.updateMatrixWorld(true);
      gltf.scene.traverse((o) => {
        const mesh = o as Mesh;
        // 노드 이름은 GLTFLoader 가 다듬으므로(점·콜론) 원래 이름을 쓴다.
        if (mesh.isMesh) out.set(gltf.parser.json.nodes[gltf.parser.associations.get(mesh)?.nodes ?? -1]?.name ?? mesh.name, { geometry: mesh.geometry, matrix: mesh.matrixWorld.clone() });
      });
      return out;
    });
    p.catch(() => shapes.delete(m.id));
    shapes.set(m.id, p);
  }
  return p;
}

const toMatrix = (p: Place, out: Matrix4) => out.set(p[0], p[3], p[6], p[9], p[1], p[4], p[7], p[10], p[2], p[5], p[8], p[11], 0, 0, 0, 1);

/** 와이어가 멀리서도 보이게 하는 가장 얇은 지름 m. */
const THIN = 0.045;
const UP = new Vector3(0, 1, 0);

/** 두 점을 잇는 원기둥들(와이어·실린더·줄걸이). */
class Wires {
  readonly mesh: InstancedMesh;
  private readonly m = new Matrix4();
  private readonly q = new Quaternion();
  private readonly a = new Vector3();
  private readonly d = new Vector3();
  private readonly s = new Vector3();

  constructor(material: Material, private readonly count: number) {
    const geometry = new CylinderGeometry(0.5, 0.5, 1, 8, 1);
    geometry.setAttribute('color', new Float32BufferAttribute(new Array(geometry.getAttribute('position').count * 3).fill(1), 3));
    this.mesh = new InstancedMesh(geometry, material, Math.max(1, count));
    this.mesh.frustumCulled = false;
  }

  set(i: number, a: readonly number[], b: readonly number[], thick: number, colour?: Color): void {
    if (i >= this.count) return;
    this.a.set(a[0], a[1], a[2]); this.d.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const len = this.d.length();
    this.q.setFromUnitVectors(UP, len > 1e-6 ? this.d.clone().divideScalar(len) : UP);
    this.s.set(Math.max(thick, THIN), Math.max(len, 1e-4), Math.max(thick, THIN));
    this.mesh.setMatrixAt(i, this.m.compose(this.a.addScaledVector(this.d, 0.5), this.q, this.s));
    if (colour) this.mesh.setColorAt(i, colour);
  }

  done(shown: number): void { this.mesh.count = shown; this.mesh.instanceMatrix.needsUpdate = true; if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true; }
  dispose(): void { this.mesh.geometry.dispose(); this.mesh.dispose(); }
}

/** 장비 하나. `pose` 로 몸체 자리를 바꾸고 `stand` 로 땅에 놓는다. */
export class MachineModel {
  readonly group = new Group();
  private readonly bodies = new Map<string, { group: Group; vary: Mesh[] }>();
  private readonly wires: Wires | null;

  private constructor(readonly machine: Machine, material: Material, geometry: Map<string, { geometry: BufferGeometry; matrix: Matrix4 }>) {
    const put = (parent: Object3D, name: string) => {
      const g = geometry.get(name);
      if (!g) return null;
      const mesh = new Mesh(g.geometry, material);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(g.matrix);
      parent.add(mesh);
      return mesh;
    };
    put(this.group, '');
    for (const b of machine.bodies) {
      const group = new Group(), vary: Mesh[] = [];
      group.matrixAutoUpdate = false;
      put(group, b.id);
      if (b.vary) machine.boom?.lengths.forEach((_, i) => { const mesh = put(group, `${b.id}@${i}`); if (mesh) { mesh.userData.length = i; mesh.visible = false; vary.push(mesh); } });
      this.group.add(group);
      this.bodies.set(b.id, { group, vary });
    }
    const lines = (machine.links ?? []).reduce((n, l) => n + l.lines.length, 0);
    this.wires = lines ? new Wires(material, lines) : null;
    if (this.wires) this.group.add(this.wires.mesh);
  }

  static async load(m: Machine, material: Material): Promise<MachineModel> { return new MachineModel(m, material, await shapesOf(m)); }

  /** 몸체 자리(장비 기준, rig.ts)와 붐 길이 번호. */
  pose(places: ReadonlyMap<string, Place>, length = 0): void {
    for (const [id, b] of this.bodies) {
      const p = places.get(id);
      b.group.visible = !!p;
      if (p) { toMatrix(p, b.group.matrix); b.group.matrixWorldNeedsUpdate = true; }
      for (const v of b.vary) v.visible = v.userData.length === length;
    }
    if (!this.wires) return;
    let i = 0;
    const colour = new Color();
    for (const l of this.machine.links ?? []) for (const w of linkEnds(l, places, this.machine.boom?.slew ?? this.machine.slew, length)) this.wires.set(i++, w.a, w.b, w.d, colour.setRGB(w.colour[0] / 255, w.colour[1] / 255, w.colour[2] / 255));
    this.wires.done(i);
  }

  stand(at: Vec3, turn: number): void { this.group.position.set(...at); this.group.rotation.set(0, 0, (turn * Math.PI) / 180); }
  dispose(): void { this.wires?.dispose(); }
}

/** 들 부재의 색: 제 색에 파랑을 섞어 같은 색의 옆 부재와 가른다(선형 색). */
const LOAD_TINT = [0.03, 0.2, 0.85], TINT = 0.6;

/** 매달린 부재: 실제 형상(TilesViewer.objectMesh)을 밑면 가운데 기준으로, 없으면 상자. 훅까지 줄걸이 네 가닥. */
export class LoadModel {
  readonly group = new Group();
  private readonly body: Mesh;
  private readonly wires: Wires;
  /** 부재의 형상(밑면 가운데가 원점). */
  get shape(): Mesh { return this.body; }
  private readonly rope = new Color(0.02, 0.02, 0.022);

  /** 계획에서 부재의 앞뒤를 뒤집어 적었어도(2대 — 1호기가 가까운 쪽 끝) 형상은 제 방향 그대로. */
  turnOf(plan: { place: { turn: number } }, turn: number): number { return turn - (plan.place.turn - this.base.turn); }

  /** `base`: 형상이 놓인 자리(밑면 가운데)와 방향 ° — 그만큼 되돌려 원점에 둔다. `hooks`: 크레인 수(한 대 = 가운데, 두 대 = 양 끝). */
  constructor(material: Material, geometry: BufferGeometry | null, private readonly size: Vec3, private readonly base: { at: Vec3; turn: number }, private readonly hooks = 1) {
    if (geometry) {
      const back = new Matrix4().makeRotationZ((-base.turn * Math.PI) / 180).multiply(new Matrix4().makeTranslation(-base.at[0], -base.at[1], -base.at[2]));
      geometry.applyMatrix4(back);
      const colour = geometry.getAttribute('color');
      if (colour) for (let i = 0; i < colour.count; i++) colour.setXYZ(i, ...([colour.getX(i), colour.getY(i), colour.getZ(i)].map((v, k) => v + (LOAD_TINT[k] - v) * TINT) as Vec3));
      this.body = new Mesh(geometry, material);
    } else {
      const [l, w, h] = size, g = new BufferGeometry(), p: number[] = [], c: number[] = [];
      const q = (a: number[], b: number[], d: number[], e: number[]) => { for (const v of [a, b, d, a, d, e]) { p.push(...v); c.push(0.2, 0.31, 0.71); } };
      const k = [[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]].map(([x, y, z]) => [(x * l) / 2, (y * w) / 2, z * h]);
      q(k[4], k[5], k[6], k[7]); q(k[0], k[3], k[2], k[1]); q(k[0], k[1], k[5], k[4]); q(k[1], k[2], k[6], k[5]); q(k[2], k[3], k[7], k[6]); q(k[3], k[0], k[4], k[7]);
      g.setAttribute('position', new Float32BufferAttribute(p, 3)); g.setAttribute('color', new Float32BufferAttribute(c, 3)); g.computeVertexNormals();
      this.body = new Mesh(g, material);
    }
    this.wires = new Wires(material, 4 * hooks);
    this.group.add(this.body, this.wires.mesh);
  }

  /** 부재 밑면 가운데와 방향, 훅까지의 높이(부재 윗면에서). `hung` 이 아니면 줄걸이를 숨긴다. `arm`: 두 대일 때 달기점(가운데에서 m). */
  place(at: Vec3, turn: number, sling: number, hung: boolean, arm = 0): void {
    this.group.position.set(...at);
    this.group.rotation.set(0, 0, (turn * Math.PI) / 180);
    const [l, w, h] = this.size, y = Math.max(0, w / 2 - 0.1), two = this.hooks > 1, x = two ? Math.min(0.6, l / 8) : l / 4;
    this.wires.mesh.visible = hung;
    if (hung) (two ? [arm, -arm] : [0]).forEach((c, k) => [[x, y], [x, -y], [-x, y], [-x, -y]].forEach(([a, b], i) => this.wires.set(k * 4 + i, [c, 0, h + sling], [c + a, b, h], 0.05, this.rope)));
    this.wires.done(4 * this.hooks);
  }

  dispose(): void { this.body.geometry.dispose(); this.wires.dispose(); }
}

/** 땅에 붙은 색 띠·칸(높이 지도를 따라). */
export class GroundPaint {
  readonly mesh: Mesh;
  private pos: number[] = [];
  private col: number[] = [];

  constructor(material: Material) { this.mesh = new Mesh(new BufferGeometry(), material); this.mesh.frustumCulled = false; this.mesh.renderOrder = 5; }

  private put(a: number[], b: number[], c: number[], d: number[], rgb: readonly number[]): void {
    for (const v of [a, b, c, a, c, d]) { this.pos.push(...v); this.col.push(...rgb); }
  }

  /** 네모 한 칸(가운데, 변 길이). */
  tile(map: HeightMap, x: number, y: number, side: number, rgb: readonly number[]): void {
    const h = side / 2, z = (a: number, b: number) => { const v = heightAt(map, a, b); return (Number.isNaN(v) ? heightAt(map, x, y) : v) + 0.06; };
    const mid = heightAt(map, x, y), near = (v: number) => (Math.abs(v - mid) > side ? mid + 0.06 : v);
    this.put([x - h, y - h, near(z(x - h, y - h))], [x + h, y - h, near(z(x + h, y - h))], [x + h, y + h, near(z(x + h, y + h))], [x - h, y + h, near(z(x - h, y + h))], rgb);
  }

  /** 원 띠(점선이면 `dash` 도마다 끊는다). 땅 높이를 따르고, 솟은 구조물 위로는 올라가지 않는다. */
  ring(map: HeightMap | null, at: Vec3, radius: number, width: number, rgb: readonly number[], dash = 0): void {
    // 띠의 안팎은 같은 높이(가운데 선의 땅 높이)로 — 비탈에서 뒤틀려 넓어 보이지 않게.
    const n = Math.max(48, Math.ceil(radius * 6)), z = Array.from({ length: n + 1 }, (_, i) => { const a = (i / n) * Math.PI * 2, v = map ? heightAt(map, at[0] + radius * Math.cos(a), at[1] + radius * Math.sin(a)) : NaN; return (Number.isNaN(v) || v > at[2] + 2.5 || v < at[2] - 6 ? at[2] : v) + 0.08; });
    const edge = (i: number, r: number) => { const a = (i / n) * Math.PI * 2; return [at[0] + r * Math.cos(a), at[1] + r * Math.sin(a), z[i]]; };
    for (let i = 0; i < n; i++) {
      if (dash && Math.floor(((i / n) * 360) / dash) % 2) continue;
      this.put(edge(i, radius - width / 2), edge(i + 1, radius - width / 2), edge(i + 1, radius + width / 2), edge(i, radius + width / 2), rgb);
    }
  }

  /** 공중의 선(부재가 지나는 길). */
  path(points: readonly Vec3[], width: number, rgb: readonly number[]): void {
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]], d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = (-(b[1] - a[1]) / d) * width / 2, ny = ((b[0] - a[0]) / d) * width / 2;
      this.put([a[0] - nx, a[1] - ny, a[2]], [b[0] - nx, b[1] - ny, b[2]], [b[0] + nx, b[1] + ny, b[2]], [a[0] + nx, a[1] + ny, a[2]], rgb);
    }
  }

  /** 모은 것을 그림으로. */
  done(): void {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new Float32BufferAttribute(this.col, 3));
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
    this.pos = []; this.col = [];
  }

  dispose(): void { this.mesh.geometry.dispose(); }
}

/** 통합모델 위 장비 층: 재료를 한 벌만 쓰고, 닫을 때 모두 치운다. */
export class EquipLayer {
  readonly machineMaterial = createMachineMaterial();
  readonly heatMaterial = createDecalMaterial(0.5);
  readonly lineMaterial = createDecalMaterial(0.9);
  private readonly root = new Group();

  constructor(private readonly host: ExtraHost) { host.addExtra(this.root); }

  add(o: Object3D): void { this.root.add(o); this.host.redrawExtra(o); }
  remove(o: Object3D): void { this.root.remove(o); this.host.redrawExtra(); }
  redraw(o?: Object3D): void { this.host.redrawExtra(o); }

  dispose(): void {
    this.host.removeExtra(this.root);
    for (const m of [this.machineMaterial, this.heatMaterial, this.lineMaterial]) m.dispose();
  }
}
