/**
 * 성능 재기 — 통합모델(3D)과 3D 시험(신엔진)이 같은 모델의 같은 길을 같은 시간 동안 날아다니며, 실제로 그린 장수를 센다.
 * 어느 PC 에서든 단추 한 번으로 같은 조건의 숫자가 남아 두 엔진을 견줄 수 있다. 엔진 코드는 쓰지 않고 화면 약속(MirViewHost)만 쓴다.
 */
import type { MirViewHost } from '../components/model/viewHost';

/** 장면 좌표(Y 위)의 시점. */
export type BenchView = { position: [number, number, number]; target: [number, number, number] };
export type BenchFrames = { frames: number; seconds: number; fps: number; low: number; worstMs: number };

/** 재는 시간(초). */
export const BENCH_SECONDS = 20;

const scene = (x: number, y: number, z: number): [number, number, number] => [x, z, -y];

/**
 * 날아다닐 길: 전체 → 노선 따라 세 곳(멀리 → 가까이 → 옆으로) → 전체. boxes = 부재 상자(타일셋 좌표 Z 위, [최소 xyz, 최대 xyz] × 부재) —
 * 두 엔진이 같은 파일을 읽으므로 길이 늘 같다.
 */
export function benchRoute(boxes: ArrayLike<number>): BenchView[] {
  const c: [number, number, number, number][] = []; // 가운데 xyz, 꼭대기
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let o = 0; o + 5 < boxes.length; o += 6) {
    if (!Number.isFinite(boxes[o]) || !Number.isFinite(boxes[o + 5])) continue;
    c.push([(boxes[o] + boxes[o + 3]) / 2, (boxes[o + 1] + boxes[o + 4]) / 2, (boxes[o + 2] + boxes[o + 5]) / 2, boxes[o + 5]]);
    for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], boxes[o + a]); hi[a] = Math.max(hi[a], boxes[o + 3 + a]); }
  }
  if (!c.length) return [];
  const n = c.length, mx = c.reduce((a, p) => a + p[0], 0) / n, my = c.reduce((a, p) => a + p[1], 0) / n;
  // 노선 방향(가로 분포의 긴 축)
  let xx = 0, xy = 0, yy = 0;
  for (const p of c) { const dx = p[0] - mx, dy = p[1] - my; xx += dx * dx; xy += dx * dy; yy += dy * dy; }
  const ang = 0.5 * Math.atan2(2 * xy, xx - yy), ux = Math.cos(ang), uy = Math.sin(ang), sx = -uy, sy = ux;
  const along = c.map((p) => ({ t: (p[0] - mx) * ux + (p[1] - my) * uy, p })).sort((a, b) => a.t - b.t);
  const eye = (x: number, y: number, z: number, dist: number, up: number, turn: number): BenchView => {
    const h = Math.cos(up) * dist, dx = sx * Math.cos(turn) + ux * Math.sin(turn), dy = sy * Math.cos(turn) + uy * Math.sin(turn);
    return { position: scene(x + dx * h, y + dy * h, z + Math.sin(up) * dist), target: scene(x, y, z) };
  };
  const mid = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2], size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const whole = eye(mid[0], mid[1], mid[2], size * 0.75, 0.75, 0.4);
  const route: BenchView[] = [whole];
  for (const share of [0.2, 0.5, 0.8]) {
    // 그 근처에서 가장 높은 부재(땅속보다 눈에 보이는 것)를 겨눈다.
    const at = Math.floor(n * share), near = along.slice(Math.max(0, at - Math.ceil(n * 0.01)), at + Math.ceil(n * 0.01) + 1);
    const [x, y, , z] = near.reduce((a, b) => (b.p[3] > a.p[3] ? b : a)).p;
    route.push(eye(x, y, z, 700, 0.6, 0), eye(x, y, z, 110, 0.4, 0.5), eye(x + ux * 220, y + uy * 220, z, 110, 0.4, -0.5));
  }
  route.push(whole);
  return route;
}

/** 길 위의 시점: t = 0 ~ 1. 구간마다 부드럽게 출발하고 멈춘다. */
export function poseAt(route: readonly BenchView[], t: number): BenchView {
  if (route.length < 2) return route[0];
  const u = Math.max(0, Math.min(1, t)) * (route.length - 1), i = Math.min(route.length - 2, Math.floor(u)), f = u - i, k = f * f * (3 - 2 * f);
  const a = route[i], b = route[i + 1], mix = (p: readonly number[], q: readonly number[]) => [0, 1, 2].map((n) => p[n] + (q[n] - p[n]) * k) as [number, number, number];
  return { position: mix(a.position, b.position), target: mix(a.target, b.target) };
}

/** 그림과 그림 사이 시간(ms)들 → 초당 장수 · 느린 5 % 때의 장수 · 가장 길게 멈춘 시간. */
export function summarizeFrames(gaps: readonly number[]): BenchFrames {
  const ms = gaps.reduce((a, b) => a + b, 0), sorted = [...gaps].sort((a, b) => a - b);
  if (!sorted.length || !(ms > 0)) return { frames: 0, seconds: 0, fps: 0, low: 0, worstMs: 0 };
  const slow = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  return { frames: gaps.length, seconds: +(ms / 1000).toFixed(1), fps: +((gaps.length * 1000) / ms).toFixed(1), low: +(1000 / slow).toFixed(1), worstMs: Math.round(sorted[sorted.length - 1]) };
}

export type BenchOptions = {
  /** 지금 시점의 형상이 다 올라왔나(준비 단계에서 기다리려고). */
  ready: () => boolean;
  onStep: (step: 'prepare' | 'run', left: number) => void;
  signal: AbortSignal;
  seconds?: number;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 준비(길 위 시점마다 형상을 다 받기, 길어야 한 곳 8초) → 재기. 끝나면 보던 시점으로 돌려놓는다. 멈추면 null. */
export async function runBench(host: MirViewHost, route: readonly BenchView[], o: BenchOptions): Promise<BenchFrames | null> {
  const before = host.getView(), seconds = o.seconds ?? BENCH_SECONDS, gaps: number[] = [];
  let last = 0;
  const off = host.onViewChange(() => { const now = performance.now(); if (last) gaps.push(now - last); last = now; });
  try {
    for (let i = 0; i < route.length && !o.signal.aborted; i++) {
      o.onStep('prepare', route.length - i);
      host.setView(route[i], false);
      const t0 = performance.now();
      await sleep(250);
      while (!o.signal.aborted && !o.ready() && performance.now() - t0 < 8000) await sleep(100);
    }
    host.setView(route[0], false);
    await sleep(500);
    gaps.length = 0; last = 0;
    const t0 = performance.now();
    let told = Infinity;
    await new Promise<void>((resolve) => {
      const tick = (): void => {
        const t = (performance.now() - t0) / 1000;
        if (t >= seconds || o.signal.aborted) { resolve(); return; }
        host.setView(poseAt(route, t / seconds), false);
        const left = Math.ceil(seconds - t);
        if (left !== told) { told = left; o.onStep('run', left); }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    return o.signal.aborted ? null : summarizeFrames(gaps);
  } finally {
    off();
    host.setView(before, false);
  }
}
