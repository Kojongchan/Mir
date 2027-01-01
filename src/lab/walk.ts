/**
 * 신엔진 시험(D41) — 보행 모드. 기존 통합모델(3D)과 같은 규칙·같은 캐릭터(src/viewer2/walk.ts 의 순수 함수, avatar.ts 의 작업자)를
 * 그대로 쓰고, 형상 질의만 신엔진식: 걷는 사람 둘레 RADIUS m(16) 안의 「지금 그려진 덩어리」 삼각형을 GPU 에서 읽어 격자 색인으로
 * (가까이는 원본 단계). 사람이 INDEX_MOVE m 넘게 움직이거나 숨김이 바뀌면 뒤에서 다시 읽는다. 색인이 아직 없으면 그 자리에 선다.
 * 걷기 계산은 장면 좌표(Y 위, walk.ts 와 같게), 색인·카메라는 타일셋 좌표(Z 위): 장면 (x, y, z) = 타일셋 (x, z, −y).
 */
import { Euler, Quaternion, Vector3 } from 'three';
import { WorkerFigure } from '../viewer2/avatar';
import {
  FLOOR_SEARCH, MAX_SPEED, MAX_STATURE, MIN_SPEED, MIN_STATURE, RUN_FACTOR, SPEED_STEP, STATURE, WALK_SPEED,
  eyeHeight, keysToMove, standingSpot, stepWalker, type Cast, type Hit, type Walker,
} from '../viewer2/walk';
import type { LabEngine } from './LabEngine';
import type { LabOverlay } from './overlay';

const WALK_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyC', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight']);
/** 3인칭: 머리 뒤 FOLLOW m, 위 FOLLOW_UP, 오른쪽 SHOULDER(기존 화면과 같은 값). */
const FOLLOW = 4, FOLLOW_UP = 0.6, SHOULDER = 0.45, VIEW_TILT = -0.15, FIGURE_NEAR = 0.9;
/** 충돌 색인: 둘레 반지름(m)·다시 읽을 거리(m)·격자 칸(m). 더 고운 단계가 들어오면 REINDEX_MS 마다 다시(시작 직후는 SETTLE_MS 뒤 한 번). */
const RADIUS = 16, INDEX_MOVE = 5, CELL = 1.5, REINDEX_MS = 10000, SETTLE_MS = 1200;
/** 색인 만들기를 이만큼씩 나눠 한다(ms) — 그 사이에 화면이 그려진다. */
const SLICE_MS = 4;
export type LabWalkInfo = { on: boolean; speed: number; gravity: boolean; collide: boolean; figure: boolean; height: number };

const toModel = (v: Vector3) => new Vector3(v.x, -v.z, v.y);
const toScene = (v: Vector3) => new Vector3(v.x, v.z, -v.y);

/** 쉬기: 다음 작업 차례까지(그동안 화면이 그려진다). */
const pause = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * 삼각형 격자 색인(타일셋 좌표) — 가운데 둘레 ±RADIUS 정육면체를 CELL 칸으로(촘촘한 표, 두 번 훑어 채움). 광선 첫 만남(양면).
 * 만들기는 sliceMs 씩 나눠(걷는 중 화면이 멈칫하지 않게).
 */
class TriIndex {
  private constructor(private readonly tri: Float64Array, readonly center: Vector3, private readonly n: number, private readonly lo: Vector3,
    private readonly start: Uint32Array, private readonly items: Uint32Array) {}

  static async build(tri: Float64Array, count: number, center: Vector3, sliceMs: number): Promise<TriIndex> {
    const n = Math.ceil((2 * RADIUS) / CELL) + 2, lo = center.clone().subScalar(n * CELL / 2);
    const cells = n * n * n, counts = new Uint32Array(cells);
    const range = (t: number, out: Int32Array): boolean => {
      const o = t * 9;
      for (let a = 0; a < 3; a++) {
        const v0 = tri[o + a], v1 = tri[o + 3 + a], v2 = tri[o + 6 + a], base = a === 0 ? lo.x : a === 1 ? lo.y : lo.z;
        const c0 = Math.max(0, Math.floor((Math.min(v0, v1, v2) - base) / CELL)), c1 = Math.min(n - 1, Math.floor((Math.max(v0, v1, v2) - base) / CELL));
        if (c0 > c1) return false;
        out[a * 2] = c0; out[a * 2 + 1] = c1;
      }
      return (out[1] - out[0] + 1) * (out[3] - out[2] + 1) * (out[5] - out[4] + 1) <= 4096; // 아주 큰 삼각형(드묾)은 건너뜀
    };
    const r = new Int32Array(6);
    let slice = performance.now();
    const breathe = async () => { if (performance.now() - slice > sliceMs) { await pause(); slice = performance.now(); } };
    for (let t = 0; t < count; t++) {
      if ((t & 1023) === 0) await breathe();
      if (!range(t, r)) continue;
      for (let x = r[0]; x <= r[1]; x++) for (let y = r[2]; y <= r[3]; y++) for (let z = r[4]; z <= r[5]; z++) counts[(x * n + y) * n + z]++;
    }
    const start = new Uint32Array(cells + 1);
    for (let c = 0; c < cells; c++) start[c + 1] = start[c] + counts[c];
    const items = new Uint32Array(start[cells]), fill = start.slice(0, cells);
    for (let t = 0; t < count; t++) {
      if ((t & 1023) === 0) await breathe();
      if (!range(t, r)) continue;
      for (let x = r[0]; x <= r[1]; x++) for (let y = r[2]; y <= r[3]; y++) for (let z = r[4]; z <= r[5]; z++) items[fill[(x * n + y) * n + z]++] = t;
    }
    return new TriIndex(tri, center, n, lo, start, items);
  }

  /** 광선(타일셋) 첫 만남: 거리와 단위 법선(타일셋), 없으면 null. 격자를 따라 걷는다(3D DDA) — 표 밖으로 나가면 끝. */
  cast(o: Vector3, d: Vector3, far: number): { distance: number; normal: Vector3 } | null {
    const tri = this.tri, n = this.n, lo = this.lo;
    const px = o.x - lo.x, py = o.y - lo.y, pz = o.z - lo.z;
    let ix = Math.floor(px / CELL), iy = Math.floor(py / CELL), iz = Math.floor(pz / CELL);
    const sx = Math.sign(d.x), sy = Math.sign(d.y), sz = Math.sign(d.z);
    const next = (p: number, i: number, s: number, dv: number) => (s === 0 ? Infinity : (((i + (s > 0 ? 1 : 0)) * CELL) - p) / dv);
    let tx = next(px, ix, sx, d.x), ty = next(py, iy, sy, d.y), tz = next(pz, iz, sz, d.z);
    const dx = sx === 0 ? Infinity : CELL / Math.abs(d.x), dy = sy === 0 ? Infinity : CELL / Math.abs(d.y), dz = sz === 0 ? Infinity : CELL / Math.abs(d.z);
    let best = far, bestN: Vector3 | null = null, t = 0;
    const seen = new Set<number>();
    while (t <= best) {
      if (ix < 0 || iy < 0 || iz < 0 || ix >= n || iy >= n || iz >= n) {
        // 표 밖: 들어올 일이 없는 쪽으로 가면 끝
        if ((ix < 0 && sx <= 0) || (iy < 0 && sy <= 0) || (iz < 0 && sz <= 0) || (ix >= n && sx >= 0) || (iy >= n && sy >= 0) || (iz >= n && sz >= 0)) break;
      } else {
        const c = (ix * n + iy) * n + iz;
        for (let k = this.start[c], end = this.start[c + 1]; k < end; k++) {
          const tr = this.items[k];
          if (seen.has(tr)) continue;
          seen.add(tr);
          const q = tr * 9;
          const e1x = tri[q + 3] - tri[q], e1y = tri[q + 4] - tri[q + 1], e1z = tri[q + 5] - tri[q + 2];
          const e2x = tri[q + 6] - tri[q], e2y = tri[q + 7] - tri[q + 1], e2z = tri[q + 8] - tri[q + 2];
          const qx0 = d.y * e2z - d.z * e2y, qy0 = d.z * e2x - d.x * e2z, qz0 = d.x * e2y - d.y * e2x;
          const det = e1x * qx0 + e1y * qy0 + e1z * qz0;
          if (Math.abs(det) < 1e-12) continue;
          const inv = 1 / det, ox = o.x - tri[q], oy = o.y - tri[q + 1], oz = o.z - tri[q + 2];
          const u = (ox * qx0 + oy * qy0 + oz * qz0) * inv;
          if (u < 0 || u > 1) continue;
          const qx = oy * e1z - oz * e1y, qy = oz * e1x - ox * e1z, qz = ox * e1y - oy * e1x;
          const v = (d.x * qx + d.y * qy + d.z * qz) * inv;
          if (v < 0 || u + v > 1) continue;
          const dist = (e2x * qx + e2y * qy + e2z * qz) * inv;
          if (dist <= 1e-4 || dist >= best) continue;
          best = dist;
          bestN = new Vector3(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x).normalize();
        }
      }
      // 다음 칸
      if (tx <= ty && tx <= tz) { t = tx; tx += dx; ix += sx; } else if (ty <= tz) { t = ty; ty += dy; iy += sy; } else { t = tz; tz += dz; iz += sz; }
      if (!Number.isFinite(t)) break;
    }
    return bestN ? { distance: best, normal: bestN } : null;
  }
}

type WalkState = {
  walker: Walker; yaw: number; pitch: number; speed: number; keys: Set<string>; jump: boolean; eyeY: number;
  start: { eye: Vector3; point: Vector3 | null; yaw: number } | null;
  look: { id: number; x: number; y: number } | null;
  figure: WorkerFigure | null; heading: number; follow: number;
};

export class LabWalk {
  private state: WalkState | null = null;
  private prefs = { height: STATURE, figure: true };
  private index: TriIndex | null = null;
  private indexing = false;
  private indexAgain = false;
  private missing = false;
  /** 마지막 색인을 만든 때·그때까지 올라온 페이지 수(더 고운 단계가 들어왔으면 다시). */
  private indexAt = 0;
  private indexSeq = -1;
  private startedAt = 0;
  private readonly offFrame: () => void;
  private readonly offJump: () => void;
  onChange?: (info: LabWalkInfo) => void;

  constructor(private readonly engine: LabEngine, private readonly overlay: LabOverlay) {
    this.offFrame = engine.onBeforeFrame((dt) => this.frame(dt));
    // 전체 맞춤·확대·관측점으로 시점을 옮기면 보행은 그 자리에서 끝난다(기존 화면과 같게)
    this.offJump = engine.onJump(() => this.set(false, false));
  }

  get walking(): boolean { return !!this.state; }

  /** 장면 좌표 광선(walk.ts 가 부름) → 타일셋 색인. 색인이 없거나 범위 밖이면 「아직 모름」 표시. */
  private cast: Cast = (origin, dir, far): Hit | null => {
    const idx = this.index;
    if (!idx) { this.missing = true; return null; }
    const o = toModel(origin), d = toModel(dir).normalize();
    if (o.distanceTo(idx.center) > RADIUS - 2) { this.missing = true; this.refresh(o); }
    const hit = idx.cast(o, d, Math.min(far, FLOOR_SEARCH));
    return hit ? { distance: hit.distance, normal: toScene(hit.normal) } : null;
  };

  /** 걷는 사람 둘레 형상 다시 읽기(뒤에서). */
  private refresh(centerModel: Vector3): void {
    if (this.indexing) { this.indexAgain = true; return; }
    this.indexing = true;
    const seq = this.engine.uploadSeq;
    void this.engine.trianglesNear(centerModel, RADIUS, SLICE_MS).then((r) => (this.state ? TriIndex.build(r.tri, r.count, centerModel.clone(), SLICE_MS) : null)).then((index) => {
      if (!this.state || !index) return;
      this.index = index;
      this.indexAt = performance.now();
      this.indexSeq = seq;
      this.engine.requestDraw();
    }).catch(() => {}).finally(() => {
      this.indexing = false;
      if (this.indexAgain && this.state) { this.indexAgain = false; this.refresh(toModel(this.state.walker.feet)); }
    });
  }

  /** 숨김이 바뀌면(숨긴 부재는 통과) 색인을 다시. */
  invalidate(): void { if (this.state) this.refresh(toModel(this.state.walker.feet)); }

  /** 화면 점(클라이언트 좌표)의 표면에서 시작. 아무것도 없으면 false. */
  async startAt(clientX: number, clientY: number): Promise<boolean> {
    if (this.state) return false;
    const hit = await this.engine.hitAt(clientX, clientY);
    if (!hit) return false;
    const point = toScene(hit.point), eye = toScene(this.engine.camera.position);
    const dirM = this.engine.camera.getWorldDirection(new Vector3()), dir = toScene(dirM);
    this.begin({ point, eye, yaw: standingSpot(point, eye, Math.atan2(-dir.x, -dir.z), () => null).yaw });
    return true;
  }

  /** 켜기(지금 카메라 아래 바닥) · 끄기(restore: 걷던 눈높이 시점으로 일반 조작 — 다른 곳으로 옮기는 중이면 false). */
  set(on: boolean, restore = true): void {
    if (on === !!this.state) return;
    if (on) { const eye = toScene(this.engine.camera.position), dir = toScene(this.engine.camera.getWorldDirection(new Vector3())); this.begin({ point: null, eye, yaw: Math.atan2(-dir.x, -dir.z), pitch: Math.asin(Math.max(-0.99, Math.min(0.99, dir.y))) }); return; }
    const s = this.state!;
    if (s.figure) { this.overlay.removeScene(s.figure.group); s.figure.dispose(); }
    this.state = null;
    this.listen(false);
    this.engine.controls.enabled = true;
    if (restore) {
      const eye = new Vector3(s.walker.feet.x, s.eyeY, s.walker.feet.z);
      const ahead = new Vector3(0, 0, -5).applyEuler(new Euler(s.pitch, s.yaw, 0, 'YXZ')).add(eye);
      this.engine.lookAtV(toModel(eye), toModel(ahead), false);
    }
    this.index = null;
    this.lastEye = this.lastAhead = null;
    this.emit();
  }

  private begin(from: { point: Vector3 | null; eye: Vector3; yaw: number; pitch?: number }): void {
    const height = this.prefs.height;
    const walker: Walker = { feet: from.point ? from.point.clone() : from.eye.clone().setY(from.eye.y - eyeHeight({ height })), vy: 0, grounded: false, gravity: true, collide: true, height };
    this.state = { walker, yaw: from.yaw, pitch: from.pitch ?? 0, speed: WALK_SPEED, keys: new Set(), jump: false, eyeY: walker.feet.y + eyeHeight(walker),
      start: { eye: from.eye.clone(), point: from.point?.clone() ?? null, yaw: from.yaw }, look: null, figure: null, heading: from.yaw, follow: 0 };
    this.engine.controls.enabled = false;
    this.index = null;
    this.lastEye = this.lastAhead = null;
    this.startedAt = performance.now();
    this.refresh(toModel(from.point ?? from.eye));
    this.showFigure(this.prefs.figure);
    this.listen(true);
    this.emit();
  }

  options({ gravity, collide, figure, height }: { gravity?: boolean; collide?: boolean; figure?: boolean; height?: number }): void {
    if (figure !== undefined) this.prefs.figure = figure;
    if (height !== undefined && Number.isFinite(height)) this.prefs.height = Math.min(MAX_STATURE, Math.max(MIN_STATURE, height));
    const s = this.state, w = s?.walker;
    if (w) {
      if (gravity !== undefined) { w.gravity = gravity; w.grounded = false; w.vy = 0; }
      if (collide !== undefined) w.collide = collide;
      w.height = this.prefs.height;
      if (figure !== undefined) this.showFigure(figure);
    }
    this.engine.requestDraw();
    this.emit();
  }

  private showFigure(on: boolean): void {
    const s = this.state;
    if (!s || on === !!s.figure) return;
    if (on) { s.figure = new WorkerFigure(); s.heading = s.yaw; s.follow = 0; this.overlay.addScene(s.figure.group); }
    else if (s.figure) { this.overlay.removeScene(s.figure.group); s.figure.dispose(); s.figure = null; }
  }

  private emit(): void {
    const s = this.state;
    this.onChange?.({ on: !!s, speed: s?.speed ?? WALK_SPEED, gravity: s?.walker.gravity ?? true, collide: s?.walker.collide ?? true, figure: this.prefs.figure, height: this.prefs.height });
  }

  // ── 입력 ──
  private onKey = (e: KeyboardEvent) => {
    const s = this.state, target = e.target as HTMLElement | null;
    if (!s || !WALK_KEYS.has(e.code)) return;
    const typing = !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    if (e.type === 'keyup') { s.keys.delete(e.code); if (!typing) e.preventDefault(); return; }
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    s.keys.add(e.code);
    if (e.code === 'Space' && !e.repeat) s.jump = true;
    e.preventDefault();
  };
  private onBlur = () => { this.state?.keys.clear(); };
  private onMenu = (e: MouseEvent) => { if (e.target === this.engine.element) e.preventDefault(); else this.state?.keys.clear(); };
  private onLook = (e: PointerEvent) => {
    const s = this.state;
    if (!s) return;
    if (e.type === 'pointerdown') { s.look = { id: e.pointerId, x: e.clientX, y: e.clientY }; return; }
    if (!s.look || e.pointerId !== s.look.id) return;
    if (e.type !== 'pointermove') { s.look = null; return; }
    const rate = Math.PI / Math.max(300, this.engine.element.clientHeight);
    s.yaw -= (e.clientX - s.look.x) * rate;
    s.pitch = Math.max(-1.5, Math.min(1.5, s.pitch - (e.clientY - s.look.y) * rate));
    s.look.x = e.clientX; s.look.y = e.clientY;
    this.engine.requestDraw();
  };
  private onWheel = (e: WheelEvent) => {
    const s = this.state;
    if (!s) return;
    e.preventDefault();
    s.speed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, s.speed * (e.deltaY < 0 ? SPEED_STEP : 1 / SPEED_STEP)));
    this.emit();
  };
  private listen(on: boolean): void {
    const el = this.engine.element, f = on ? 'addEventListener' : 'removeEventListener';
    window[f]('keydown', this.onKey as EventListener);
    window[f]('keyup', this.onKey as EventListener);
    window[f]('blur', this.onBlur);
    window[f]('contextmenu', this.onMenu as EventListener);
    for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) el[f](t, this.onLook as EventListener);
    if (on) el.addEventListener('wheel', this.onWheel, { passive: false }); else el.removeEventListener('wheel', this.onWheel);
  }

  /** 한 프레임(기존 화면과 같은 계산): 키 → 이동, 중력·충돌, 눈높이, 캐릭터·따라가는 카메라. */
  private frame(dtIn: number): boolean {
    const s = this.state;
    if (!s) return false;
    const w = s.walker, dt = Math.min(dtIn, 0.25);
    const k = keysToMove(s.keys), speed = s.speed * (k.run ? RUN_FACTOR : 1);
    let from = w.feet.clone();
    // 색인이 사람에게서 멀어지면, 또는 더 고운 단계가 들어왔으면(시작 직후 한 번, 그 뒤 REINDEX_MS 마다) 다시 읽기
    if (this.index) {
      const now = performance.now(), fresh = this.engine.uploadSeq !== this.indexSeq;
      const settle = this.indexAt - this.startedAt < SETTLE_MS && now - this.startedAt > SETTLE_MS;
      if (toModel(w.feet).distanceTo(this.index.center) > INDEX_MOVE || (fresh && (settle || now - this.indexAt > REINDEX_MS))) this.refresh(toModel(w.feet));
    }
    if (s.start) {
      // 시작 자리: 색인이 생기면 바닥에(또는 벽 앞·천장 아래)
      this.missing = false;
      const start = s.start;
      if (start.point) {
        const spot = standingSpot(start.point, start.eye, start.yaw, this.cast);
        if (!this.missing) { w.feet.copy(spot.feet); w.grounded = true; s.start = null; }
      } else {
        const floor = this.cast(start.eye, new Vector3(0, -1, 0), FLOOR_SEARCH);
        if (!this.missing) { w.feet.y = floor ? start.eye.y - floor.distance : start.eye.y - eyeHeight(w); w.grounded = !!floor; s.start = null; }
      }
      if (!s.start) { s.eyeY = w.feet.y + eyeHeight(w); from = w.feet.clone(); }
    } else {
      const move = new Vector3(-Math.sin(s.yaw), 0, -Math.cos(s.yaw)).multiplyScalar(-k.back)
        .addScaledVector(new Vector3(Math.cos(s.yaw), 0, -Math.sin(s.yaw)), k.right);
      if (move.lengthSq() > 1) move.normalize();
      move.multiplyScalar(speed * dt);
      const vy = w.vy, grounded = w.grounded;
      this.missing = false;
      stepWalker(w, move, k.up * speed * dt, dt, this.cast, k.jump || s.jump);
      if (this.missing) { w.feet.copy(from); w.vy = vy; w.grounded = grounded; } else s.jump = false;
    }
    const eyeY = w.feet.y + eyeHeight(w);
    s.eyeY = eyeY > s.eyeY + 1e-3 ? s.eyeY + (eyeY - s.eyeY) * Math.min(1, dt * 15) : eyeY;
    // 카메라(장면 좌표로 계산 → 타일셋)
    const figure = s.figure;
    const quat = new Quaternion().setFromEuler(new Euler(Math.max(-1.5, s.pitch + (figure ? VIEW_TILT : 0)), s.yaw, 0, 'YXZ'));
    let eye: Vector3;
    if (figure) {
      const walked = Math.hypot(w.feet.x - from.x, w.feet.z - from.z), backwards = k.back > 0 && !k.right;
      if (walked > 1e-5) {
        const heading = backwards ? s.yaw : Math.atan2(-(w.feet.x - from.x), -(w.feet.z - from.z));
        const turnBy = Math.atan2(Math.sin(heading - s.heading), Math.cos(heading - s.heading));
        s.heading += turnBy * Math.min(1, dt * 12);
      }
      figure.place({ x: w.feet.x, y: s.eyeY - eyeHeight(w), z: w.feet.z }, s.heading, w.height);
      figure.pose(dt, backwards ? -walked : walked, k.run, !w.grounded && w.gravity);
      const scale = w.height / STATURE, head = new Vector3(w.feet.x, s.eyeY + 0.1 * scale, w.feet.z);
      const look = new Quaternion().setFromEuler(new Euler(s.pitch, s.yaw, 0, 'YXZ'));
      const back = new Vector3(SHOULDER, 0, FOLLOW).applyQuaternion(look).multiplyScalar(scale);
      back.y += FOLLOW_UP * scale;
      const want = back.length(), dir = back.divideScalar(want);
      this.missing = false;
      const hit = this.cast(head, dir, want + 0.25);
      const room = hit ? Math.max(0.2, hit.distance - 0.25) : want;
      s.follow = room < s.follow ? room : Math.min(room, s.follow + dt * 4);
      eye = head.clone().addScaledVector(dir, s.follow);
      figure.group.visible = s.follow > FIGURE_NEAR * scale;
    } else eye = new Vector3(w.feet.x, s.eyeY, w.feet.z);
    const ahead = eye.clone().add(new Vector3(0, 0, -5).applyQuaternion(quat));
    const moved = !this.lastEye || this.lastEye.distanceToSquared(eye) > 1e-10 || this.lastAhead!.distanceToSquared(ahead) > 1e-10;
    if (moved) { this.engine.lookAtRaw(toModel(eye), toModel(ahead)); this.lastEye = eye; this.lastAhead = ahead; }
    // 캐릭터가 팔다리를 멈출 때까지는 계속 그림
    return moved || (!!figure && (s.keys.size > 0 || !w.grounded || figure.settling));
  }
  private lastEye: Vector3 | null = null;
  private lastAhead: Vector3 | null = null;

  dispose(): void {
    if (this.state) this.set(false, false);
    this.offFrame();
    this.offJump();
  }
}
