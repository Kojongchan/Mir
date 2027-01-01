/// <reference types="@webgpu/types" />
/**
 * 신엔진 시험(D41) — 「무엇을 그릴지」를 그래픽 칩이 매 장 새로 정한다(shaders.ts 의 ①~④).
 *
 * 모델 전체가 메모리에 떠 있고, 그림마다 화면에 보이는 덩어리만 골라 그린다. 고르기는 그 그림 안에서 끝난다: 지난 그림에서 보인 것을 먼저
 * 그려 깊이를 만들고, 나머지를 그 깊이에 대 보아 새로 드러난 것을 같은 그림에 마저 그린다 — 돌리거나 다른 곳으로 뛰어도 늦게 뜨는 것이 없다.
 */
import { ARGS_WGSL, EARLY_WGSL, EXPAND_WGSL, HZB_NEXT_WGSL, LATE_WGSL, PAGES_WGSL, hzbFirstWgsl } from './shaders';

/** 그릴 목록 한쪽(먼저 · 마저 · 투명)의 덩어리 수. */
export const LIST_SIZE = 131_072;
/** 깊이 피라미드 단계 수: 1/2 ~ 1/128. 가로·세로를 64 의 배수로 맞춰 단계마다 정확히 절반이 되게. */
const HZB_LEVELS = 7;
/** args 버퍼 안 위치(ARGS_WGSL 의 Args). */
const AT = { early: 0, late: 16, expandA: 32, expandB: 48, expandG: 64 } as const;
export const DRAW_AT = { early: 80, late: 100, glass: 120 } as const;
export const COUNTER_WORDS = 10;

export type VisibilityCounts = { chunks: number; candidates: number; clusters: number; triangles: number; glassTriangles: number; over: boolean; opaqueIndices: number; glassIndices: number };

export function readCounters(a: Uint32Array): VisibilityCounts {
  return {
    chunks: a[0], candidates: a[1], clusters: a[2] + a[4] + a[6], triangles: (a[3] + a[5] + a[7]) / 3, glassTriangles: a[7] / 3, over: a[8] !== 0,
    opaqueIndices: a[3] + a[5], glassIndices: a[7],
  };
}

type Buffers = { frame: GPUBuffer; clusters: GPUBuffer; triangles: GPUBuffer; resident: GPUBuffer; pages: GPUBuffer };

export class Visibility {
  /** 삼각형 번호(불투명 다음에 투명) — 그림마다 새로 쓴다. */
  indices!: GPUBuffer;
  opaqueCap = 0;
  glassCap = 0;
  readonly args: GPUBuffer;
  readonly counters: GPUBuffer;
  readonly seen: GPUBuffer;
  private readonly chunks: GPUBuffer;
  private readonly cands: GPUBuffer;
  private readonly list: GPUBuffer;
  private readonly parts: GPUBuffer[];
  private readonly pipes: { pages: GPUComputePipeline; early: GPUComputePipeline; late: GPUComputePipeline; expand: GPUComputePipeline; args: GPUComputePipeline[]; first: GPUComputePipeline; next: GPUComputePipeline };
  private groups!: { pages: GPUBindGroup; early: GPUBindGroup; late: GPUBindGroup | null; expand: GPUBindGroup[]; args: GPUBindGroup[] };
  private hzb: { tex: GPUTexture; first: GPUBindGroup; next: GPUBindGroup[]; w: number; h: number } | null = null;
  private readonly zero = new Uint32Array(COUNTER_WORDS);

  constructor(private readonly device: GPUDevice, private readonly buf: Buffers, slotCap: number, pageCap: number, samples: number) {
    const d = device, S = GPUBufferUsage.STORAGE, C = GPUBufferUsage.COPY_DST;
    this.args = d.createBuffer({ size: 144, usage: S | GPUBufferUsage.INDIRECT });
    this.counters = d.createBuffer({ size: COUNTER_WORDS * 4, usage: S | C | GPUBufferUsage.COPY_SRC });
    this.seen = d.createBuffer({ size: slotCap * 4, usage: S | C });
    this.chunks = d.createBuffer({ size: (Math.ceil(slotCap / 64) + pageCap) * 4, usage: S });
    this.cands = d.createBuffer({ size: slotCap * 4, usage: S });
    this.list = d.createBuffer({ size: LIST_SIZE * 3 * 8, usage: S | C });
    this.parts = [0, 1, 2].map((which) => {
      const b = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | C });
      d.queue.writeBuffer(b, 0, new Uint32Array([which * LIST_SIZE, LIST_SIZE, which, 0]));
      return b;
    });
    const pipe = (code: string, constants?: Record<string, number>) => d.createComputePipeline({ layout: 'auto', compute: { module: d.createShaderModule({ code }), entryPoint: 'main', constants } });
    this.pipes = {
      pages: pipe(PAGES_WGSL), early: pipe(EARLY_WGSL), late: pipe(LATE_WGSL), expand: pipe(EXPAND_WGSL),
      args: [0, 1, 2].map((STEP) => pipe(ARGS_WGSL, { STEP })), first: pipe(hzbFirstWgsl(samples)), next: pipe(HZB_NEXT_WGSL),
    };
    this.setIndexRoom(3_000_000 * 3, 256_000 * 3);
  }

  private group(p: GPUComputePipeline, list: (GPUBuffer | GPUTextureView)[]): GPUBindGroup {
    return this.device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: list.map((r, binding) => ({ binding, resource: r instanceof GPUBuffer ? { buffer: r } : r })) });
  }

  /** 삼각형 번호 칸을 잡는다(모자라면 엔진이 늘려 다시 부른다). */
  setIndexRoom(opaque: number, glass: number): void {
    const max = Math.floor(Math.min(this.device.limits.maxBufferSize, this.device.limits.maxStorageBufferBindingSize) / 4);
    this.glassCap = Math.min(glass, Math.floor(max / 8));
    this.opaqueCap = Math.min(opaque, max - this.glassCap);
    this.indices?.destroy();
    this.indices = this.device.createBuffer({ size: (this.opaqueCap + this.glassCap) * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDEX });
    const { frame, clusters, triangles, resident, pages } = this.buf, P = this.pipes;
    this.groups = {
      pages: this.group(P.pages, [frame, pages, this.counters, this.chunks]),
      early: this.group(P.early, [frame, clusters, resident, this.chunks, this.counters, this.cands, this.seen, this.list]),
      late: null,
      expand: this.parts.map((part) => this.group(P.expand, [part, clusters, triangles, this.list, this.indices, this.counters])),
      args: P.args.map((p) => this.group(p, [frame, this.counters, this.args, this.chunks, this.cands])),
    };
    this.lateGroup();
  }

  private lateGroup(): void {
    if (!this.hzb) return;
    this.groups.late = this.group(this.pipes.late, [this.buf.frame, this.buf.clusters, this.cands, this.counters, this.seen, this.list, this.hzb.tex.createView()]);
  }

  get levels(): number { return HZB_LEVELS; }

  /** 화면 크기가 바뀌면: 깊이 그림(MSAA)에 맞춰 피라미드를 다시 만든다. */
  setDepth(depth: GPUTexture): void {
    this.hzb?.tex.destroy();
    const d = this.device, even = (n: number) => Math.ceil(Math.ceil(n / 2) / 64) * 64;
    const w = even(depth.width), h = even(depth.height);
    const tex = d.createTexture({ size: [w, h], format: 'r32float', mipLevelCount: HZB_LEVELS, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING });
    const level = (i: number) => tex.createView({ baseMipLevel: i, mipLevelCount: 1 });
    this.hzb = {
      tex, w, h,
      first: this.group(this.pipes.first, [depth.createView(), level(0)]),
      next: Array.from({ length: HZB_LEVELS - 1 }, (_, i) => this.group(this.pipes.next, [level(i), level(i + 1)])),
    };
    this.lateGroup();
  }

  /** 그림을 시작하기 전(제출 전에): 셈틀을 비우고, 엔진이 먼 것부터 줄 세운 투명 덩어리 [칸, 삼각형 수] 를 적어 둔다. */
  begin(glass: readonly (readonly [number, number])[]): void {
    let at = 0, n = 0;
    const rows = new Uint32Array(Math.min(glass.length, LIST_SIZE) * 2), z = this.zero;
    for (const [slot, tris] of glass) {
      if (n * 2 >= rows.length || at + tris * 3 > this.glassCap) { at = -1; break; }
      rows[n * 2] = slot; rows[n * 2 + 1] = this.opaqueCap + at;
      at += tris * 3; n++;
    }
    // 투명 칸이 모자라면(아주 드묾) 바로 늘리고 다시 적는다.
    if (at < 0 && glass.length <= LIST_SIZE) { this.setIndexRoom(this.opaqueCap, Math.ceil(glass.reduce((a, g) => a + g[1] * 3, 0) * 1.3)); if (glass.reduce((a, g) => a + g[1] * 3, 0) <= this.glassCap) { this.begin(glass); return; } }
    z[6] = n; z[7] = Math.max(0, at);
    this.device.queue.writeBuffer(this.counters, 0, z);
    if (n) this.device.queue.writeBuffer(this.list, 2 * LIST_SIZE * 8, rows, 0, n * 2);
  }

  /** 새로 올린 덩어리 칸은 「아직 안 보였음」으로. */
  clearSeen(from: number, count: number): void { this.device.queue.writeBuffer(this.seen, from * 4, new Uint32Array(count)); }

  /** 앞 계산: 쪽 → 덩어리 고르기 → 지난 그림에서 보인 것의 번호 펼치기. */
  encodeEarly(pass: GPUComputePassEncoder, pageHigh: number): void {
    const P = this.pipes, G = this.groups;
    const run = (p: GPUComputePipeline, g: GPUBindGroup) => { pass.setPipeline(p); pass.setBindGroup(0, g); };
    run(P.pages, G.pages); pass.dispatchWorkgroups(Math.max(1, Math.ceil(pageHigh / 64)));
    run(P.args[0], G.args[0]); pass.dispatchWorkgroups(1);
    run(P.early, G.early); pass.dispatchWorkgroupsIndirect(this.args, AT.early);
    run(P.args[1], G.args[1]); pass.dispatchWorkgroups(1);
    run(P.expand, G.expand[0]); pass.dispatchWorkgroupsIndirect(this.args, AT.expandA);
  }

  /** 뒤 계산(먼저 그린 것 + 지형의 깊이로): 피라미드 → 후보 시험 → 새로 드러난 것 · 투명의 번호 펼치기. */
  encodeLate(pass: GPUComputePassEncoder): void {
    const P = this.pipes, G = this.groups, z = this.hzb!;
    const run = (p: GPUComputePipeline, g: GPUBindGroup) => { pass.setPipeline(p); pass.setBindGroup(0, g); };
    run(P.first, z.first); pass.dispatchWorkgroups(Math.ceil(z.w / 8), Math.ceil(z.h / 8));
    z.next.forEach((g, i) => { run(P.next, g); pass.dispatchWorkgroups(Math.max(1, Math.ceil((z.w >> (i + 1)) / 8)), Math.max(1, Math.ceil((z.h >> (i + 1)) / 8))); });
    run(P.late, G.late!); pass.dispatchWorkgroupsIndirect(this.args, AT.late);
    run(P.args[2], G.args[2]); pass.dispatchWorkgroups(1);
    run(P.expand, G.expand[1]); pass.dispatchWorkgroupsIndirect(this.args, AT.expandB);
    pass.setBindGroup(0, G.expand[2]); pass.dispatchWorkgroupsIndirect(this.args, AT.expandG);
  }

  /** 지난 그림의 셈을 보고 번호 칸이 모자라면(또는 거의 찼으면) 늘린다. 늘렸으면 true(다시 그려야 한다). */
  fit(c: VisibilityCounts): boolean {
    if (c.opaqueIndices <= this.opaqueCap * 0.9) return false;
    const before = this.opaqueCap;
    this.setIndexRoom(Math.ceil((c.opaqueIndices * 1.4) / 3) * 3, this.glassCap);
    return this.opaqueCap !== before;
  }

  dispose(): void {
    this.hzb?.tex.destroy();
    for (const b of [this.indices, this.args, this.counters, this.seen, this.chunks, this.cands, this.list, ...this.parts]) b?.destroy();
  }
}
