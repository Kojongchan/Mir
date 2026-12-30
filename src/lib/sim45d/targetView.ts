// 대상 하나가 화면에 딱 잡히는 시점(D55 보완, 사용자 12-30): 다리는 길이가 폭의 수십 배라 옆에서 다 넣으면 실처럼 가늘다.
// 첫 교대 쪽 옆 위에서 다리를 따라 본다 — 가까운 쪽이 크게 앞을 채우고 끝 교각까지 한 화면에 든다. 첫 교대가 화면 왼쪽(다리 띠와 같은 방향).
// 순수 함수. 좌표는 모델 좌표(m, z 가 위).
import { principalAxis } from '../bimStrips';

type Pt3 = [number, number, number];
export interface TargetView { eye: Pt3; target: Pt3; /** 다리가 뻗은 방향(첫 교대 → 끝). */ axis: [number, number]; length: number }

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** boxes: 대상 부재마다 [minX, minY, minZ, maxX, maxY, maxZ]. start: 첫 교대·교각의 상자(모르면 null — 방향만 정하지 못한다). */
export function targetView(boxes: readonly ArrayLike<number>[], start: ArrayLike<number> | null): TargetView | null {
  const mid = (b: ArrayLike<number>): [number, number] => [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2];
  const pts = boxes.map(mid);
  let u = principalAxis(pts);
  if (!u) return null;
  const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length, my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  if (start) { const p = mid(start); if ((p[0] - mx) * u[0] + (p[1] - my) * u[1] > 0) u = [-u[0], -u[1]]; }
  const n: [number, number] = [-u[1], u[0]]; // 뻗은 방향의 왼쪽
  const along = pts.map((p) => (p[0] - mx) * u![0] + (p[1] - my) * u![1]);
  const s0 = along.reduce((a, b) => Math.min(a, b), Infinity), s1 = along.reduce((a, b) => Math.max(a, b), -Infinity), length = s1 - s0;
  // 가까운 쪽 토막의 높이와 옆 자리(굽은 다리는 전체 축에서 벗어나 있다).
  let top = -Infinity, side = 0, count = 0;
  boxes.forEach((b, i) => { if (along[i] > s0 + Math.max(20, length * 0.12)) return; top = Math.max(top, b[5]); side += (pts[i][0] - mx) * n[0] + (pts[i][1] - my) * n[1]; count++; });
  side /= count;
  const at = (s: number, l: number, z: number): Pt3 => [mx + u![0] * s + n[0] * l, my + u![1] * s + n[1] * l, z];
  const back = clamp(length * 0.018, 15, 40), off = clamp(length * 0.042, 30, 72), up = clamp(length * 0.028, 18, 48);
  return { eye: at(s0 - back, side - off, top + up), target: at(s0 + clamp(length * 0.08, 25, 140), side, top - 4), axis: u, length };
}
