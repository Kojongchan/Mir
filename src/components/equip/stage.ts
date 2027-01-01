/**
 * 장비 운용의 3D 무대(D57): 크레인(한 대·두 대)·부재·트레일러·자리 칠·하중 원을 통합모델 위에 올리고, 때에 맞는 자세로 맞춘다.
 * 무엇을 어디에 둘지는 lib/equip 이 정한다. 화면(React)은 바뀐 것만 알려 준다.
 */
import { BufferGeometry, Float32BufferAttribute, Mesh } from 'three';
import { reachOf, rings } from '../../lib/equip/chart';
import type { HeightMap } from '../../lib/equip/heights';
import { needOf, type LiftPlan, type Limits, type Moment, type Route, type Spot, type Stand } from '../../lib/equip/lift';
import type { Crane, Machine, Vec3 } from '../../lib/equip/machines';
import { cranePlaces, headAt, rad } from '../../lib/equip/rig';
import { shade, type Found } from '../../lib/equip/suggest';
import { EquipLayer, GroundPaint, LoadModel, MachineModel, type ExtraHost } from '../../viewer2/equipLayer';

/** 자리 칠: 여유 · 보통 · 빠듯(선형 색). */
const HEAT = [[0.02, 0.42, 0.14], [0.45, 0.5, 0.03], [0.8, 0.28, 0.02]] as const;
const GREEN = [0.02, 0.4, 0.13], GREY = [0.12, 0.13, 0.15], AMBER = [0.8, 0.26, 0.01], RED = [0.7, 0.03, 0.03];

/** 한 때의 무대. */
export interface Scene {
  crane: Crane | null;
  stands: readonly Stand[];
  /** 지금 인양하는 부재의 계획과 그때의 자세 — 부재를 고르기 전이면 null(크레인만 세워 둔다). */
  plan: LiftPlan | null;
  moment: Moment | null;
  /** 지금 인양하는 부재(setLoads 의 열쇠). */
  key: string | null;
  /** 빈 훅 — 거치하고 인양 위치로 돌아가는 동안. */
  empty: boolean;
}
/** 인양 부재의 형상: 세모꼴의 점과 색(모델 좌표), 그 형상이 놓인 자리. */
export interface LoadShape { key: string; points: Float32Array; colours: Float32Array; size: Vec3; base: Spot }

/** 부재가 없을 때 세워 두는 붐 각도 °. */
const REST = 62;

export class EquipStage {
  private readonly layer: EquipLayer;
  private cranes: MachineModel[] = [];
  private craneId = '';
  private readonly loads = new Map<string, LoadModel>();
  private trailer: MachineModel | null = null;
  private readonly heat: GroundPaint;
  private readonly marks: GroundPaint;
  private seq = 0;
  private gone = false;
  private shown: Scene = { crane: null, stands: [], plan: null, moment: null, key: null, empty: false };

  constructor(host: ExtraHost) {
    this.layer = new EquipLayer(host);
    this.heat = new GroundPaint(this.layer.heatMaterial);
    this.marks = new GroundPaint(this.layer.lineMaterial);
    this.layer.add(this.heat.mesh);
    this.layer.add(this.marks.mesh);
  }

  /** 크레인 형상 — 기종이나 대수가 바뀔 때만 새로. 다 되면 true. */
  async setCrane(crane: Crane | null, count: number): Promise<boolean> {
    const id = crane ? `${crane.id}×${count}` : '';
    if (id === this.craneId) return true;
    this.craneId = id;
    const seq = ++this.seq, made = crane ? await Promise.all(Array.from({ length: count }, () => MachineModel.load(crane, this.layer.machineMaterial))) : [];
    if (seq !== this.seq || this.gone) { for (const m of made) m.dispose(); return false; }
    for (const m of this.cranes) { this.layer.remove(m.group); m.dispose(); }
    this.cranes = made;
    // 자세를 받기 전에는 보이지 않게(원점에 나타났다 옮겨 가지 않게).
    for (const m of made) { m.group.visible = false; this.layer.add(m.group); }
    return true;
  }

  /** 인양 부재들의 형상(모델에서 떼어 온 것) — 지금 인양하는 것만 보인다. `hooks` = 크레인 수. */
  setLoads(shapes: readonly LoadShape[], hooks: number): void {
    for (const l of this.loads.values()) { this.layer.remove(l.group); l.dispose(); }
    this.loads.clear();
    for (const s of shapes) {
      let geometry: BufferGeometry | null = null;
      if (s.points.length) {
        geometry = new BufferGeometry();
        geometry.setAttribute('position', new Float32BufferAttribute(s.points, 3));
        geometry.setAttribute('color', new Float32BufferAttribute(s.colours, 3));
        geometry.computeVertexNormals();
      }
      const l = new LoadModel(this.layer.machineMaterial, geometry, s.size, s.base, hooks);
      l.group.visible = false;
      this.loads.set(s.key, l);
      this.layer.add(l.group);
    }
  }

  /** 트레일러 — 부재가 실려 온 자리(부재 밑면이 짐칸 높이). null 이면 치운다. */
  async setTrailer(machine: Machine | null, spot: Spot | null): Promise<void> {
    if (!machine || !spot) { if (this.trailer) { this.layer.remove(this.trailer.group); this.trailer.dispose(); this.trailer = null; } return; }
    if (!this.trailer) {
      const made = await MachineModel.load(machine, this.layer.machineMaterial);
      if (this.gone) { made.dispose(); return; }
      if (!this.trailer) { this.trailer = made; made.pose(new Map(machine.bodies.map((b) => [b.id, b.place]))); this.layer.add(made.group); }
    }
    const { lo, hi } = machine.body, mid = (lo[0] + hi[0]) / 2, c = Math.cos(rad(spot.turn)), s = Math.sin(rad(spot.turn));
    this.trailer!.stand([spot.at[0] - mid * c, spot.at[1] - mid * s, spot.at[2]], spot.turn);
    this.layer.redraw();
  }

  /** 세울 수 있는 자리 칠. */
  setHeat(found: Found | null, map: HeightMap | null, limits: Limits): void {
    if (found && map) for (const list of found.places) for (const p of list) this.heat.tile(map, p.at[0], p.at[1], found.stride * 0.94, HEAT[shade(p.use, limits)]);
    this.heat.done();
    this.layer.redraw();
  }

  /** 하중 원(드는 반경 — 부재를 고르기 전에는 하중표의 반경 전부)·무게추 회전 원·부재가 지나는 길·전선. */
  setMarks(crane: Crane | null, stands: readonly Stand[], plan: LiftPlan | null, routes: readonly (Route | null)[], map: HeightMap | null): void {
    if (crane) stands.forEach((s, i) => {
      const col = crane.chart.columns[s.length], need = plan ? needOf(plan) : 0, reach = reachOf(col, need), route = routes[i];
      if (!col) return;
      for (const r of rings(col, need, 4)) if (!reach || r.radius !== reach.to) this.marks.ring(map, s.at, r.radius, 0.08, r.ok ? GREEN : GREY, r.ok ? 0 : 4);
      if (reach) this.marks.ring(map, s.at, reach.to, 0.28, GREEN);
      if (crane.tail) this.marks.ring(map, s.at, crane.tail, 0.14, AMBER, 6);
      if (plan && route) this.marks.path(route.frames.map((f): Vec3 => [s.at[0] + f.radius * Math.cos(rad(f.azimuth)), s.at[1] + f.radius * Math.sin(rad(f.azimuth)), route.travel + 0.05]), 0.18, AMBER);
    });
    for (const l of plan?.lines ?? []) this.marks.path([l.a, l.b], 0.5, RED);
    this.marks.done();
    this.layer.redraw();
  }

  /** 작업계획서의 그림 한 장: `draw` 하는 동안만 그 자세로 두고 땅의 칠은 감춘다. `parked` 면 드는 자리에도 부재를 하나 더 놓는다. */
  still(scene: Scene, parked: boolean, draw: () => void): void {
    const before = this.shown, paint = [this.heat.mesh, this.marks.mesh], { plan } = scene, load = scene.key === null ? undefined : this.loads.get(scene.key), twin = parked && load && plan ? new Mesh(load.shape.geometry, load.shape.material) : null;
    if (twin) { twin.position.set(...plan!.pick.at); twin.rotation.set(0, 0, rad(load!.turnOf(plan!, plan!.pick.turn))); this.layer.add(twin); }
    for (const p of paint) p.visible = false;
    this.pose(scene);
    try { draw(); } finally { if (twin) this.layer.remove(twin); for (const p of paint) p.visible = true; this.pose(before); }
  }

  /** 때에 맞는 자세: 크레인·훅·부재. */
  pose(scene: Scene): void {
    const { crane, stands, plan, moment: m, key, empty } = this.shown = scene;
    this.cranes.forEach((model, i) => {
      const s = stands[i], c = m?.cranes[i];
      model.group.visible = !!s && !!crane;
      if (!s || !crane) return;
      const angle = c?.angle ?? Math.min(REST, crane.boom.angle[1]), head = headAt(crane, s.length, angle);
      model.stand(s.at, s.turn);
      model.pose(cranePlaces(crane, { length: s.length, angle, slew: (c?.azimuth ?? s.turn) - s.turn, drop: Math.max(crane.boom.hookMin, m ? s.at[2] + head.height - m.hook : 6) }), crane.boom.draw?.[s.length] ?? s.length);
    });
    for (const [k, l] of this.loads) {
      l.group.visible = k === key && !!plan && !!m && !empty;
      if (l.group.visible) l.place(m!.load, l.turnOf(plan!, m!.turn), plan!.sling, true, plan!.arm);
    }
    this.layer.redraw();
  }

  dispose(): void {
    this.gone = true;
    this.seq++;
    for (const m of this.cranes) m.dispose();
    for (const l of this.loads.values()) l.dispose();
    this.trailer?.dispose(); this.heat.dispose(); this.marks.dispose();
    this.layer.dispose();
  }
}
