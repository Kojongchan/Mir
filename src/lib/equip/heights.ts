/**
 * 위에서 본 높이 지도(D57) — 통합모델을 곧게 내려다보고 칸마다 가장 위 표면의 높이와 객체 번호를 적은 것(TilesViewer.lookDown).
 * 붐이 구조물에 닿는지, 받침 자리가 고른지, 부재가 무엇 위로 지나가는지를 이 지도로 잰다. 좌표는 모델 좌표(m, Z 위).
 * 위에서 본 면만 있으므로 다리 밑처럼 덮인 곳은 「그 위 표면」으로 본다 — 크레인 작업에서는 안전한 쪽이다.
 */
export interface HeightMap {
  /** 왼쪽 아래 귀(모델 좌표)와 칸 크기. */
  x0: number;
  y0: number;
  cell: number;
  w: number;
  h: number;
  /** 칸(가운데)의 높이 — 아무것도 없으면 NaN. 줄은 y 가 작은 쪽부터. */
  z: Float32Array;
  /** 그 표면의 객체 번호(0 = 지형). */
  id: Uint32Array;
}

export const cellAt = (m: HeightMap, x: number, y: number): number => {
  const i = Math.floor((x - m.x0) / m.cell), j = Math.floor((y - m.y0) / m.cell);
  return i < 0 || j < 0 || i >= m.w || j >= m.h ? -1 : j * m.w + i;
};

export function heightAt(m: HeightMap, x: number, y: number): number {
  const k = cellAt(m, x, y);
  return k < 0 ? NaN : m.z[k];
}

/** 동그라미 안에서 가장 높은 곳. */
export function highestIn(m: HeightMap, x: number, y: number, r: number): { z: number; k: number } | null {
  let z = -Infinity, k = -1;
  const i0 = Math.max(0, Math.floor((x - r - m.x0) / m.cell)), i1 = Math.min(m.w - 1, Math.floor((x + r - m.x0) / m.cell));
  const j0 = Math.max(0, Math.floor((y - r - m.y0) / m.cell)), j1 = Math.min(m.h - 1, Math.floor((y + r - m.y0) / m.cell));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const dx = m.x0 + (i + 0.5) * m.cell - x, dy = m.y0 + (j + 0.5) * m.cell - y, at = j * m.w + i;
    if (dx * dx + dy * dy > r * r && !(i === Math.floor((x - m.x0) / m.cell) && j === Math.floor((y - m.y0) / m.cell))) continue;
    if (m.z[at] > z) { z = m.z[at]; k = at; }
  }
  return k < 0 ? null : { z, k };
}

/** 받침판 하나가 앉을 높이: 그 자리 칸들의 가운뎃값(풀·돌 하나에 흔들리지 않게). */
export function restingAt(m: HeightMap, x: number, y: number, r: number): number {
  const all: number[] = [];
  const n = Math.max(1, Math.ceil(r / m.cell));
  for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
    if (Math.hypot(i, j) * m.cell > r + m.cell * 0.5) continue;
    const z = heightAt(m, x + i * m.cell, y + j * m.cell);
    if (!Number.isNaN(z)) all.push(z);
  }
  if (!all.length) return NaN;
  all.sort((a, b) => a - b);
  return all[Math.floor(all.length / 2)];
}

/** 길쭉한 부재(길이 × 폭, 방향 °)를 내려놓을 높이: 그 네모 안 바닥의 높은 쪽(위 10 % 는 풀·돌로 보고 뺀다). 바닥이 없으면 NaN. */
export function layingAt(m: HeightMap, x: number, y: number, turn: number, length: number, width: number): number {
  const a = (turn * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), all: number[] = [], du = Math.max(m.cell, length / 24), dv = Math.max(m.cell, width / 4);
  for (let u = -length / 2; u <= length / 2 + 1e-6; u += du) for (let v = -width / 2; v <= width / 2 + 1e-6; v += dv) { const z = heightAt(m, x + u * c - v * s, y + u * s + v * c); if (!Number.isNaN(z)) all.push(z); }
  if (!all.length) return NaN;
  all.sort((p, q) => p - q);
  return all[Math.floor((all.length - 1) * 0.9)];
}

/** 둘레로 `n` 칸 넓힌 지도: 칸마다 둘레에서 가장 높은 z 와 그 칸 번호(widen). */
export interface Layer { z: Float32Array; at: Uint32Array; n: number }
/**
 * 칸마다 둘레 `r` m 안에서 가장 높은 곳 — 붐·부재의 폭만큼 넓혀 두면 한 점만 보고도 옆이 닿는지 안다.
 * 가로·세로로 나눠 훑는다(네모꼴이라 모서리 쪽은 조금 더 넓게 — 안전한 쪽). `at` 은 그 높은 곳의 칸.
 */
export function widen(m: HeightMap, r: number): Layer {
  const n = Math.max(0, Math.round(r / m.cell)), pass = new Float32Array(m.z.length), from = new Uint32Array(m.z.length);
  const slide = (src: Float32Array, srcAt: Uint32Array | null, dst: Float32Array, dstAt: Uint32Array, count: number, start: number, step: number) => {
    // 미끄러지는 창의 최댓값(양방향 큐).
    const queue = new Int32Array(count);
    let head = 0, tail = 0, next = 0;
    const val = (i: number) => { const v = src[start + i * step]; return Number.isNaN(v) ? -Infinity : v; };
    for (let i = 0; i < count; i++) {
      for (; next < count && next <= i + n; next++) { while (tail > head && val(queue[tail - 1]) <= val(next)) tail--; queue[tail++] = next; }
      while (queue[head] < i - n) head++;
      const k = start + queue[head] * step, v = val(queue[head]);
      dst[start + i * step] = v === -Infinity ? NaN : v;
      dstAt[start + i * step] = srcAt ? srcAt[k] : k;
    }
  };
  for (let j = 0; j < m.h; j++) slide(m.z, null, pass, from, m.w, j * m.w, 1);
  const z = new Float32Array(m.z.length), at = new Uint32Array(m.z.length);
  for (let i = 0; i < m.w; i++) slide(pass, from, z, at, m.h, i, m.w);
  return { z, at, n };
}

/**
 * 차가 갈 수 있는 땅: `from`(트레일러 자리 등 — 차가 이미 서 있는 곳)에서 완만한 비탈로만 이어진 칸.
 * 다리 위·교각 위처럼 턱이 진 곳은 자연히 빠진다. grade = 오를 수 있는 기울기(0.2 = 20 %).
 */
export function drivable(m: HeightMap, from: readonly [number, number][], grade = 0.2, step = 0.25): Uint8Array {
  const out = new Uint8Array(m.z.length), queue: number[] = [];
  for (const [x, y] of from) { const k = cellAt(m, x, y); if (k >= 0 && !Number.isNaN(m.z[k]) && !out[k]) { out[k] = 1; queue.push(k); } }
  const rise = Math.max(step, m.cell * grade);
  for (let q = 0; q < queue.length; q++) {
    const k = queue[q], i = k % m.w, j = (k - i) / m.w;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = i + di, b = j + dj;
      if (a < 0 || b < 0 || a >= m.w || b >= m.h) continue;
      const n = b * m.w + a;
      if (out[n] || Number.isNaN(m.z[n]) || Math.abs(m.z[n] - m.z[k]) > rise) continue;
      // 한 칸 턱은 넘어도, 몇 칸에 걸친 급한 비탈은 못 간다.
      const far = 4, a2 = i + di * far, b2 = j + dj * far;
      if (a2 >= 0 && b2 >= 0 && a2 < m.w && b2 < m.h) { const z2 = m.z[b2 * m.w + a2]; if (!Number.isNaN(z2) && Math.abs(z2 - m.z[k]) > Math.max(step, far * m.cell * grade) && Math.abs(m.z[n] - m.z[k]) > m.cell * grade) continue; }
      out[n] = 1;
      queue.push(n);
    }
  }
  return out;
}

/**
 * 화면에서 가리킨 곳: 눈에서 뻗은 선이 지도 표면에 처음 닿는 자리(끌어서 옮길 때 — 3D 를 다시 읽지 않고). 닿지 않으면 null.
 * `level` 이 있으면 그보다 높은 표면(다리 위 등)은 지나쳐 그 아래 땅을 찾는다.
 */
export function rayHit(m: HeightMap, from: readonly number[], dir: readonly number[], level = Infinity): [number, number, number] | null {
  const step = m.cell * 0.7, flatLen = Math.hypot(dir[0], dir[1]);
  if (dir[2] >= -1e-4 && flatLen < 1e-6) return null;
  // 지도 네모에 들어가는 때부터 나올 때까지만.
  let t0 = 0, t1 = 1e5;
  for (const [o, d, lo, hi] of [[from[0], dir[0], m.x0, m.x0 + m.w * m.cell], [from[1], dir[1], m.y0, m.y0 + m.h * m.cell]]) {
    if (Math.abs(d) < 1e-9) { if (o < lo || o > hi) return null; continue; }
    const a = (lo - o) / d, b = (hi - o) / d;
    t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
  }
  const pace = step / Math.max(flatLen, 0.05);
  for (let t = t0; t <= t1; t += pace) {
    const x = from[0] + dir[0] * t, y = from[1] + dir[1] * t, z = heightAt(m, x, y);
    if (!Number.isNaN(z) && z <= level && from[2] + dir[2] * t <= z) return [x, y, z];
  }
  return null;
}
