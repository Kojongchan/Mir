/**
 * 신엔진 시험(D41) — 무엇을 늘 띄워 두고, 무엇부터 받을지(계산만 — 테스트하기 쉽게 엔진과 따로).
 *
 * 사용자(12-30): 「전체가 다 띄워진 상태에서 가벼워져야 근본적으로 가벼워진 것」. 그래서 모델 전체를 정해진 정밀도(보통 4 cm)까지 늘
 * 메모리에 둔다. 카메라를 어디로 옮기든 그만큼은 이미 올라와 있고, 1화소가 그보다 작아지는 아주 가까운 곳만 더 받는다.
 */
import { ATTR_WORDS, CLUSTER_WORDS, VERTEX_WORDS, type LabPage } from './format';

export type PlanPage = LabPage & { file: string };

/** 쪽 하나가 그래픽 메모리에서 차지하는 바이트(색번호표는 쪽마다 평균 300줄로 어림). */
export const pageBytes = (p: LabPage): number => p.v * VERTEX_WORDS * 4 + p.t * 4 + p.c * CLUSTER_WORDS * 4 + 300 * ATTR_WORDS * 4;

/** 모델 전체를 error(m) 정밀도로 그리는 데 필요한 쪽들(기대는 쪽까지, 번호 순 = 굵은 단계부터). deps 는 전역 번호. */
export function wholeSet(pages: readonly LabPage[], deps: readonly (readonly number[])[], roots: readonly number[], error: number): number[] {
  const take = new Uint8Array(pages.length), stack: number[] = [];
  const add = (q: number) => { if (!take[q]) { take[q] = 1; stack.push(q); } };
  for (const q of roots) add(q);
  for (let q = 0; q < pages.length; q++) if (pages[q].err[1] > error) add(q);
  while (stack.length) for (const d of deps[stack.pop()!]) add(d);
  const out: number[] = [];
  for (let q = 0; q < pages.length; q++) if (take[q]) out.push(q);
  return out;
}

export type WholePlan = { error: number; pages: number[]; gpuBytes: number; downloadBytes: number };

/** 늘 띄워 둘 정밀도: 그래픽 메모리 몫(budget 바이트) 안에 전체가 들어가는 가장 고운 것(m). */
export const WHOLE_ERRORS = [0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56] as const;
export function planWhole(pages: readonly LabPage[], deps: readonly (readonly number[])[], roots: readonly number[], budget: number): WholePlan {
  let plan: WholePlan | null = null;
  for (const error of WHOLE_ERRORS) {
    const list = wholeSet(pages, deps, roots, error);
    plan = { error, pages: list, gpuBytes: list.reduce((a, q) => a + pageBytes(pages[q]), 0), downloadBytes: list.reduce((a, q) => a + pages[q].len, 0) };
    if (plan.gpuBytes <= budget) return plan;
  }
  return plan ?? { error: Infinity, pages: [...roots], gpuBytes: 0, downloadBytes: 0 };
}

/**
 * 아직 없는 쪽 가운데 파일에서 잇달아 있는 것을 한 번에 받을 묶음으로(같은 파일, 최대 maxBytes). from 은 list 안에서 살펴볼 첫 자리 —
 * 앞쪽은 이미 다 받은 것으로 보고 건너뛴다. 반환: 묶음과 다음에 볼 자리.
 */
export function nextRun(pages: readonly PlanPage[], list: readonly number[], missing: (q: number) => boolean, from: number, maxBytes: number): { run: number[]; next: number } {
  let i = from;
  while (i < list.length && !missing(list[i])) i++;
  const run: number[] = [];
  let bytes = 0;
  for (; i < list.length; i++) {
    const q = list[i], p = pages[q];
    if (!missing(q)) break;
    if (run.length) {
      const prev = pages[run[run.length - 1]];
      if (p.file !== prev.file || p.off !== prev.off + prev.len || bytes + p.len > maxBytes) break;
    }
    run.push(q);
    bytes += p.len;
  }
  return { run, next: i };
}

/** 첫 칸부터 맞는 빈자리를 찾는 구간 할당(놓으면 이웃 빈자리와 합침). */
export class RangeAllocator {
  private free: [number, number][];
  used = 0;
  constructor(readonly capacity: number) { this.free = [[0, capacity]]; }
  alloc(n: number): number {
    if (n === 0) return 0;
    for (let i = 0; i < this.free.length; i++) {
      const [s, len] = this.free[i];
      if (len < n) continue;
      if (len === n) this.free.splice(i, 1); else this.free[i] = [s + n, len - n];
      this.used += n;
      return s;
    }
    return -1;
  }
  release(s: number, n: number): void {
    if (n === 0) return;
    let i = 0;
    while (i < this.free.length && this.free[i][0] < s) i++;
    this.free.splice(i, 0, [s, n]);
    this.used -= n;
    // 앞뒤와 합치기
    if (i + 1 < this.free.length && this.free[i][0] + this.free[i][1] === this.free[i + 1][0]) { this.free[i][1] += this.free[i + 1][1]; this.free.splice(i + 1, 1); }
    if (i > 0 && this.free[i - 1][0] + this.free[i - 1][1] === this.free[i][0]) { this.free[i - 1][1] += this.free[i][1]; this.free.splice(i, 1); }
  }
}

/**
 * 그래픽 메모리 칸 여러 가지(덩어리 · 꼭짓점 · 삼각형 · 색번호 · 쪽)를 쪽 하나에 한꺼번에 잡고 놓는다. kept = 늘 띄워 두는 쪽들의 몫 —
 * 가까운 곳 때문에 받은 쪽은 그 나머지만 쓴다(전체가 다 뜨기 전에 가까운 곳이 자리를 다 차지해 전체가 못 올라오는 일이 없게).
 */
export class Rooms {
  private readonly parts: RangeAllocator[];
  private readonly keptUsed: number[];
  constructor(capacity: readonly number[], private readonly kept: readonly number[]) {
    this.parts = capacity.map((n) => new RangeAllocator(n));
    this.keptUsed = capacity.map(() => 0);
  }
  private nearUsed(i: number): number { return this.parts[i].used - this.keptUsed[i]; }
  private nearRoom(i: number): number { return this.parts[i].capacity - Math.max(this.kept[i], this.keptUsed[i]); }
  /** 자리를 잡아 시작 번호들을 돌려준다(하나라도 모자라면 아무것도 잡지 않고 null). */
  take(need: readonly number[], always: boolean): number[] | null {
    if (!always && need.some((n, i) => this.nearUsed(i) + n > this.nearRoom(i))) return null;
    const at: number[] = [];
    for (let i = 0; i < need.length; i++) {
      const s = this.parts[i].alloc(need[i]);
      if (s < 0) { at.forEach((a, k) => this.parts[k].release(a, need[k])); return null; }
      at.push(s);
    }
    if (always) need.forEach((n, i) => { this.keptUsed[i] += n; });
    return at;
  }
  give(at: readonly number[], need: readonly number[], always: boolean): void {
    need.forEach((n, i) => { this.parts[i].release(at[i], n); if (always) this.keptUsed[i] -= n; });
  }
  /** 가까운 곳 몫이 찬 정도(0 ~ 1): 가장 많이 찬 칸으로. */
  get near(): number {
    let m = 0;
    for (let i = 0; i < this.parts.length; i++) { const room = this.nearRoom(i), used = this.nearUsed(i); if (used > 0) m = Math.max(m, room > 0 ? used / room : 1); }
    return m;
  }
}
