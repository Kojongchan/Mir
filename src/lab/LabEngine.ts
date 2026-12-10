/// <reference types="@webgpu/types" />
/**
 * 신엔진 시험(D41) — WebGPU 덩어리(클러스터) 엔진. 기존 3D 엔진(src/viewer2)과 코드·상태·데이터를 공유하지 않는다.
 *
 * 매 프레임: 그래픽 칩이 올라와 있는 덩어리마다 ① 거리별 단계 고르기(화면 오차 ≤ 기준 px) ② 화면 밖 제외를 하고, 남은
 * 덩어리만 간접 그리기(drawIndirect) 한 번으로 그린다. 페이지(덩어리 묶음)는 보는 곳에 필요한 것만 받아 오고, 굵은 단계부터
 * 올라오므로 받는 중에도 구멍 대신 거친 모양이 보인다.
 */
import CameraControls from 'camera-controls';
import { Box3, Matrix4, PerspectiveCamera, Quaternion, Raycaster, Sphere, Spherical, Vector2, Vector3, Vector4 } from 'three';
import { CLUSTER_WORDS, NO_PAGE, type DecodedPage, type LabIndex } from './format';
import { COMPOSITE_WGSL, CULL_WGSL, DRAW_WGSL } from './shaders';
import { TerrainLayer } from './terrain';

CameraControls.install({ THREE: { Vector2, Vector3, Vector4, Quaternion, Matrix4, Spherical, Box3, Sphere, Raycaster } });

const SAMPLES = 4;
const CLEAR = { r: 0.78, g: 0.84, b: 0.9, a: 1 };
const MAX_IN_FLIGHT = 10;

/** 첫 칸부터 맞는 빈자리를 찾는 구간 할당(놓으면 이웃 빈자리와 합침). */
/** GPU 에 둘 형상 상한(MB): 기기 메모리에 맞춰(내장 그래픽은 시스템 메모리를 나눠 씀). 8 GB 이상 768, 4 GB 512, 그 아래 384. */
function defaultPoolMB(): number {
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  return mem >= 8 ? 768 : mem >= 4 ? 512 : 384;
}

class RangeAllocator {
  private free: [number, number][];
  used = 0;
  constructor(readonly capacity: number) { this.free = [[0, capacity]]; }
  alloc(n: number): number {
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
    let i = 0;
    while (i < this.free.length && this.free[i][0] < s) i++;
    this.free.splice(i, 0, [s, n]);
    this.used -= n;
    // 앞뒤와 합치기
    if (i + 1 < this.free.length && this.free[i][0] + this.free[i][1] === this.free[i + 1][0]) { this.free[i][1] += this.free[i + 1][1]; this.free.splice(i + 1, 1); }
    if (i > 0 && this.free[i - 1][0] + this.free[i - 1][1] === this.free[i][0]) { this.free[i - 1][1] += this.free[i][1]; this.free.splice(i, 1); }
  }
  /** 쓰인 칸의 끝(이 뒤는 비어 있음). */
  get high(): number {
    const last = this.free[this.free.length - 1];
    return last && last[0] + last[1] === this.capacity ? last[0] : this.capacity;
  }
}

type Frontier = { q: number; x: number; y: number; z: number; r: number; e: number };
type Resident = {
  global: number; tile: number; c0: number; cn: number; v0: number; vn: number; t0: number; tn: number;
  frontier: Frontier[]; dependents: number; lastWanted: number; root: boolean; bytes: number;
  /** 이번 화면에서 이 페이지를 원하는 정도(화면 오차 px, 클수록 급함) — 풀이 찼을 때 덜 급한 것부터 내린다. */
  pri: number;
};

export type LabStats = {
  fps: number; clusters: number; triangles: number; resident: number; requests: number; loadedMB: number;
  poolPct: number; gpu: string; frameMs: number; tau: number; firstMs: number | null; settledMs: number | null;
  moveFps: number; moveFrames: number;
  /** 지형(항공사진) 삼각형(이번 그림) · 올라온 지형 조각 수. */
  terrainTriangles: number; terrainTiles: number;
  /** 그리는 화소(가로×세로). */
  drawW: number; drawH: number;
};

export type LabOptions = {
  /** 파일 이름 → 받을 주소(서명된 주소) */
  urlOf: (file: string) => string;
  /** 이 데이터의 고유 이름(브라우저 저장 열쇠) */
  key: string;
  /** 파일별 브라우저 저장 열쇠(내용 해시가 있으면 그것 — 다시 만들어도 안 바뀐 파일은 다시 받지 않음). 없으면 key/파일. */
  cacheKeyOf?: (file: string) => string;
  onStats?: (s: LabStats) => void;
  onError?: (message: string) => void;
  /** 작업자 스크립트 주소(시험용 묶음에서만; 앱은 비워 둔다). */
  workerUrl?: string | URL;
  /** GPU 에 둘 형상 상한(MB, 기본 256) — 꼭짓점·삼각형·덩어리 풀을 이 비율로 나눈다. */
  poolMB?: number;
};

export class LabEngine {
  readonly camera = new PerspectiveCamera(60, 1, 0.05, 1e7);
  readonly controls: CameraControls;
  /** 허용 화면 오차(px). 작을수록 곱게(삼각형↑). */
  tau = 1;
  /** 점검 스위치(셰이더 counts.z): 1 화면 밖 제외 끔, 2 단계 고르기 끔. */
  debugFlags = 0;
  private device!: GPUDevice;
  private context!: GPUCanvasContext;
  private format!: GPUTextureFormat;
  private gpuName = '';
  private raf = 0;
  private dirty = true;
  private disposed = false;
  private index: LabIndex | null = null;
  private opts!: LabOptions;
  private pageBase: number[] = [];
  private pageTile: Int32Array = new Int32Array(0);
  private pageLocal: Int32Array = new Int32Array(0);
  private state: Uint8Array = new Uint8Array(0); // 0 없음 · 1 받는 중 · 2 올라옴
  private residents = new Map<number, Resident>();
  private residentBits: Uint32Array<ArrayBuffer> = new Uint32Array(0);
  private workers: Worker[] = [];
  private nextWorker = 0;
  private nextJob = 1;
  private jobs = new Map<number, (r: { pages?: DecodedPage[]; bytes?: number; error?: string }) => void>();
  private inFlight = 0;
  private loadedBytes = 0;
  private lastTick = 0;
  private clusterAlloc!: RangeAllocator;
  private vertexAlloc!: RangeAllocator;
  private triangleAlloc!: RangeAllocator;
  // GPU 자원
  private frameBuf!: GPUBuffer;
  private clusterBuf!: GPUBuffer;
  private vertexBuf!: GPUBuffer;
  private triangleBuf!: GPUBuffer;
  private tileBuf!: GPUBuffer;
  private residentBuf!: GPUBuffer;
  private visibleBuf!: GPUBuffer;
  private argsBuf!: GPUBuffer;
  private argsRead!: GPUBuffer;
  private objectBuf!: GPUBuffer;
  private terrain: TerrainLayer | null = null;
  private selected = 0;
  /** 부재별 상태(셰이더 objects 와 같은 내용): 1 숨김 · 2 선택 · 4 강조. */
  private objState = new Uint32Array(1 << 20);
  /** 받을 차례의 급한 정도(요청 때 기록). */
  private reqPri = new Map<number, number>();
  /** 풀이 차서 못 올린 요청의 급한 정도: 이보다 덜 급한 요청은 카메라가 움직이거나 자리가 날 때까지 쉬고(같은 페이지를 다시 받는 것 방지). */
  private blockedPri = 0;
  private cullPipe!: GPUComputePipeline;
  private opaquePipe!: GPURenderPipeline;
  private glassPipe!: GPURenderPipeline;
  private compositePipe!: GPURenderPipeline;
  private cullGroup!: GPUBindGroup;
  private drawGroups!: [GPUBindGroup, GPUBindGroup];
  private compositeLayout!: GPUBindGroupLayout;
  /** 누른 곳의 깊이 읽기(회전 중심 = 누른 곳, 기존 화면과 같은 느낌). */
  private probePipe!: GPUComputePipeline;
  private probeBuf!: GPUBuffer;
  private probeOut!: GPUBuffer;
  private probeRead!: GPUBuffer;
  private probeGroup: GPUBindGroup | null = null;
  private probe: { x: number; y: number; done: (p: Vector3 | null) => void } | null = null;
  private probeBusy = false;
  private compositeGroup: GPUBindGroup | null = null;
  private targets: { w: number; h: number; color: GPUTexture; colorR: GPUTexture; id: GPUTexture; idR: GPUTexture; depth: GPUTexture } | null = null;
  private visibleHalf = 0;
  private tileData: Float32Array<ArrayBuffer> = new Float32Array(0);
  private reading = false;
  /** GPU 가 아직 끝내지 못한 그림 수 — 2장을 넘으면 새로 그리지 않는다(느린 그래픽에서 입력 지연·밀림 방지). */
  private framesInFlight = 0;
  private lastRead = 0;
  private drawn = { clusters: 0, triangles: 0 };
  private frameTimes: number[] = [];
  private lastFrameMs = 0;
  private openedAt = 0;
  private firstMs: number | null = null;
  private settledMs: number | null = null;
  private moved = { frames: 0, ms: 0 };
  private lastLoop = 0;
  private resizeObs: ResizeObserver;

  private constructor(private readonly canvas: HTMLCanvasElement) {
    this.camera.up.set(0, 0, 1);
    this.controls = new CameraControls(this.camera, canvas);
    this.controls.dollyToCursor = true;
    this.controls.infinityDolly = true;
    this.controls.minDistance = 0.5;
    this.controls.maxDistance = 200000;
    this.controls.smoothTime = 0.12;
    this.controls.draggingSmoothTime = 0.06;
    this.controls.addEventListener('update', () => { this.dirty = true; this.blockedPri = 0; });
    this.resizeObs = new ResizeObserver(() => { this.dirty = true; });
    this.resizeObs.observe(canvas);
  }

  /** 화면 대신 메모리 그림에 그린다(자동 점검용 — 헤드리스 크롬은 WebGPU 캔버스를 띄우지 못한다). */
  private offscreen = false;
  private offTex: GPUTexture | null = null;

  /** WebGPU 를 쓸 수 없으면 이유와 함께 실패. */
  static async create(canvas: HTMLCanvasElement, { offscreen = false }: { offscreen?: boolean } = {}): Promise<LabEngine> {
    if (!('gpu' in navigator)) throw new Error('이 브라우저는 WebGPU 를 지원하지 않습니다(크롬·엣지 113 이상, 하드웨어 가속 켬).');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('이 PC 의 그래픽 장치에서 WebGPU 를 쓸 수 없습니다(오래된 그래픽·원격 데스크톱·가속 꺼짐 등). chrome://gpu 에서 WebGPU 줄을 확인하세요.');
    const lim = adapter.limits;
    // 항공사진(KTX2) 압축 형식: 장치가 받는 것만.
    const features = (['texture-compression-bc', 'texture-compression-etc2', 'texture-compression-astc'] as GPUFeatureName[]).filter((f) => adapter.features.has(f));
    const device = await adapter.requestDevice({
      requiredFeatures: features,
      requiredLimits: {
        maxStorageBufferBindingSize: Math.min(lim.maxStorageBufferBindingSize, 1024 * 1048576),
        maxBufferSize: Math.min(lim.maxBufferSize, 1024 * 1048576),
        maxStorageBuffersPerShaderStage: Math.min(lim.maxStorageBuffersPerShaderStage, 8),
      },
    });
    const engine = new LabEngine(canvas);
    engine.device = device;
    const info = (adapter as GPUAdapter & { info?: GPUAdapterInfo }).info;
    engine.gpuName = info ? [info.description, info.vendor, info.architecture].filter(Boolean).join(' · ') : '';
    device.lost.then((l) => { if (!engine.disposed) engine.opts?.onError?.(`그래픽 장치가 끊겼습니다: ${l.message}`); });
    device.addEventListener('uncapturederror', (e) => engine.opts?.onError?.(`WebGPU 오류: ${(e as GPUUncapturedErrorEvent).error.message}`));
    engine.offscreen = offscreen;
    if (offscreen) engine.format = 'rgba8unorm';
    else {
      engine.context = canvas.getContext('webgpu') as GPUCanvasContext;
      engine.format = navigator.gpu.getPreferredCanvasFormat();
      engine.context.configure({ device, format: engine.format, alphaMode: 'opaque' });
    }
    engine.setupPipelines();
    return engine;
  }

  get gpu(): string { return this.gpuName; }

  private setupPipelines(): void {
    const d = this.device;
    const B = (binding: number, visibility: number, type: GPUBufferBindingType): GPUBindGroupLayoutEntry => ({ binding, visibility, buffer: { type } });
    const cullLayout = d.createBindGroupLayout({ entries: [
      B(0, GPUShaderStage.COMPUTE, 'uniform'), B(1, GPUShaderStage.COMPUTE, 'read-only-storage'), B(2, GPUShaderStage.COMPUTE, 'read-only-storage'),
      B(3, GPUShaderStage.COMPUTE, 'storage'), B(4, GPUShaderStage.COMPUTE, 'storage'),
    ] });
    const V = GPUShaderStage.VERTEX;
    const drawLayout = d.createBindGroupLayout({ entries: [
      B(0, V, 'uniform'), B(1, V, 'read-only-storage'), B(2, V, 'read-only-storage'), B(3, V, 'read-only-storage'),
      B(4, V, 'read-only-storage'), B(5, V, 'read-only-storage'), B(6, V, 'read-only-storage'),
    ] });
    this.compositeLayout = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
    ] });
    this.cullPipe = d.createComputePipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [cullLayout] }),
      compute: { module: d.createShaderModule({ code: CULL_WGSL }), entryPoint: 'cull' },
    });
    const drawModule = d.createShaderModule({ code: DRAW_WGSL });
    const drawPipe = (glass: boolean) => d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [drawLayout] }),
      vertex: { module: drawModule, entryPoint: 'vs' },
      fragment: {
        module: drawModule, entryPoint: 'fs',
        targets: [
          { format: 'rgba8unorm-srgb', blend: glass ? { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } } : undefined },
          { format: 'rgba8unorm' },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: !glass, depthCompare: 'greater' },
      multisample: { count: SAMPLES },
    });
    this.opaquePipe = drawPipe(false);
    this.glassPipe = drawPipe(true);
    const comp = d.createShaderModule({ code: COMPOSITE_WGSL });
    this.compositePipe = d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.compositeLayout] }),
      vertex: { module: comp, entryPoint: 'vs' },
      fragment: { module: comp, entryPoint: 'fs', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
    });
    const probeModule = d.createShaderModule({ code: /* wgsl */`
      @group(0) @binding(0) var depthTex: texture_depth_multisampled_2d;
      @group(0) @binding(1) var<uniform> at: vec4u;
      @group(0) @binding(2) var<storage, read_write> outv: array<f32>;
      @compute @workgroup_size(1) fn main() {
        var dd = 0.0;
        for (var k = 0; k < ${SAMPLES}; k++) { dd = max(dd, textureLoad(depthTex, vec2i(at.xy), k)); }
        outv[0] = dd;
      }` });
    this.probePipe = d.createComputePipeline({ layout: 'auto', compute: { module: probeModule, entryPoint: 'main' } });
    this.probeBuf = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.probeOut = d.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    this.probeRead = d.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    (this as unknown as { cullLayout: GPUBindGroupLayout }).cullLayout = cullLayout;
    (this as unknown as { drawLayout: GPUBindGroupLayout }).drawLayout = drawLayout;
  }

  /** 데이터 열기: 목록(index.json) + 모든 타일의 첫 페이지(roots.bin). */
  async open(index: LabIndex, opts: LabOptions): Promise<void> {
    this.index = index;
    this.opts = opts;
    this.openedAt = performance.now();
    const d = this.device;
    const lim = d.limits;
    const maxBind = lim.maxStorageBufferBindingSize;
    // 풀 크기: 꼭짓점 70 %, 삼각형 20 %, 덩어리 기록 10 %(전체 모델 평균 비율).
    const pool = (opts.poolMB ?? defaultPoolMB()) * 1048576;
    const slotCap = Math.floor(Math.min(pool * 0.1 / (CLUSTER_WORDS * 4), maxBind / (CLUSTER_WORDS * 4)) / 64) * 64;
    const vertCap = Math.floor(Math.min(pool * 0.7 / 20, maxBind / 20));
    const triCap = Math.floor(Math.min(pool * 0.2 / 4, maxBind / 4));
    this.clusterAlloc = new RangeAllocator(slotCap);
    this.vertexAlloc = new RangeAllocator(vertCap);
    this.triangleAlloc = new RangeAllocator(triCap);
    // 페이지 번호
    let total = 0;
    this.pageBase = index.tiles.map((t) => { const b = total; total += t.pages.length; return b; });
    this.pageTile = new Int32Array(total);
    this.pageLocal = new Int32Array(total);
    index.tiles.forEach((t, k) => t.pages.forEach((_, i) => { this.pageTile[this.pageBase[k] + i] = k; this.pageLocal[this.pageBase[k] + i] = i; }));
    this.state = new Uint8Array(total);
    this.residentBits = new Uint32Array(Math.ceil(total / 32) + 1);
    const S = GPUBufferUsage.STORAGE, C = GPUBufferUsage.COPY_DST;
    this.frameBuf = d.createBuffer({ size: 256, usage: GPUBufferUsage.UNIFORM | C });
    this.clusterBuf = d.createBuffer({ size: slotCap * CLUSTER_WORDS * 4, usage: S | C | GPUBufferUsage.COPY_SRC });
    this.vertexBuf = d.createBuffer({ size: vertCap * 20, usage: S | C | GPUBufferUsage.COPY_SRC });
    this.triangleBuf = d.createBuffer({ size: triCap * 4, usage: S | C | GPUBufferUsage.COPY_SRC });
    this.tileBuf = d.createBuffer({ size: Math.max(1, index.tiles.length) * 32, usage: S | C });
    this.residentBuf = d.createBuffer({ size: this.residentBits.byteLength, usage: S | C });
    this.visibleHalf = slotCap;
    this.visibleBuf = d.createBuffer({ size: slotCap * 2 * 4, usage: S });
    this.argsBuf = d.createBuffer({ size: 64, usage: S | C | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC });
    this.argsRead = d.createBuffer({ size: 64, usage: GPUBufferUsage.MAP_READ | C });
    this.objectBuf = d.createBuffer({ size: 4 * 1_048_576, usage: S | C });
    // 빈 칸 표시(모든 단어 0xFF)
    const blank = new Uint32Array(Math.min(slotCap * CLUSTER_WORDS, 4_194_304)).fill(0xffffffff);
    for (let at = 0; at < slotCap * CLUSTER_WORDS; at += blank.length) {
      const n = Math.min(blank.length, slotCap * CLUSTER_WORDS - at);
      d.queue.writeBuffer(this.clusterBuf, at * 4, blank, 0, n);
    }
    this.tileData = new Float32Array(index.tiles.length * 8);
    index.tiles.forEach((t, k) => { this.tileData[k * 8 + 4] = t.s[0]; this.tileData[k * 8 + 5] = -t.s[2]; this.tileData[k * 8 + 6] = t.s[1]; });
    const cullLayout = (this as unknown as { cullLayout: GPUBindGroupLayout }).cullLayout;
    const drawLayout = (this as unknown as { drawLayout: GPUBindGroupLayout }).drawLayout;
    this.cullGroup = d.createBindGroup({ layout: cullLayout, entries: [
      { binding: 0, resource: { buffer: this.frameBuf } }, { binding: 1, resource: { buffer: this.clusterBuf } },
      { binding: 2, resource: { buffer: this.residentBuf } }, { binding: 3, resource: { buffer: this.visibleBuf } },
      { binding: 4, resource: { buffer: this.argsBuf } },
    ] });
    const drawGroup = (offset: number) => d.createBindGroup({ layout: drawLayout, entries: [
      { binding: 0, resource: { buffer: this.frameBuf } }, { binding: 1, resource: { buffer: this.clusterBuf } },
      { binding: 2, resource: { buffer: this.vertexBuf } }, { binding: 3, resource: { buffer: this.triangleBuf } },
      { binding: 4, resource: { buffer: this.tileBuf } },
      { binding: 5, resource: { buffer: this.visibleBuf, offset: offset * 4, size: slotCap * 4 } },
      { binding: 6, resource: { buffer: this.objectBuf } },
    ] });
    this.drawGroups = [drawGroup(0), drawGroup(slotCap)];
    // 작업자
    const n = Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
    for (let i = 0; i < n; i++) {
      const w = opts.workerUrl ? new Worker(opts.workerUrl, { type: 'module' }) : new Worker(new URL('./pageWorker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent) => { const job = this.jobs.get(e.data.id); this.jobs.delete(e.data.id); job?.(e.data); };
      this.workers.push(w);
    }
    this.frameAll();
    // 모든 타일의 첫 페이지(가장 굵은 단계)를 한 파일로.
    const ranges = index.tiles.map((t) => [t.pages[0].off, t.pages[0].off + t.pages[0].len - 1] as [number, number]);
    const roots = await this.run({ url: opts.urlOf('roots.bin'), key: opts.cacheKeyOf?.('roots.bin') ?? `${opts.key}/roots.bin`, ranges });
    if (roots.error || !roots.pages) throw new Error(`첫 페이지를 받지 못했습니다: ${roots.error}`);
    this.loadedBytes += roots.bytes ?? 0;
    roots.pages.forEach((p, k) => this.upload(this.pageBase[k], p, true, 0));
    this.dirty = true;
    // 지형(항공사진): 구조물 첫 페이지 뒤에 받는다(기존 화면과 같은 지형 파일).
    if (index.terrain?.length) {
      this.terrain = new TerrainLayer(this.device, this.frameBuf, SAMPLES);
      this.terrain.setup(index.terrain, opts.urlOf, opts.onError);
    }
    this.lastLoop = performance.now();
    this.raf = requestAnimationFrame(this.loop);
  }

  private run(msg: Record<string, unknown>): Promise<{ pages?: DecodedPage[]; bytes?: number; error?: string }> {
    return new Promise((resolve) => {
      const id = this.nextJob++;
      this.jobs.set(id, resolve);
      const w = this.workers[this.nextWorker++ % this.workers.length];
      w.postMessage({ id, ...msg });
    });
  }

  /** 전체가 보이게(대각선 위에서). */
  frameAll(): void {
    const idx = this.index;
    if (!idx) return;
    const box = new Box3();
    for (const t of idx.tiles) { const b = t.pages[0].box; box.expandByPoint(new Vector3(b[0], b[1], b[2])); box.expandByPoint(new Vector3(b[3], b[4], b[5])); }
    const c = box.getCenter(new Vector3()), size = box.getSize(new Vector3());
    const r = size.length() / 2;
    const dist = r / Math.sin((this.camera.fov * Math.PI) / 360) * 0.9;
    const dir = new Vector3(0.45, -0.75, 0.5).normalize();
    void this.controls.setLookAt(c.x + dir.x * dist, c.y + dir.y * dist, c.z + dir.z * dist, c.x, c.y, c.z, false);
    this.dirty = true;
  }

  /** 페이지 하나를 GPU 에 올린다(덩어리 기록의 위치·번호를 풀 기준으로 고쳐 씀). */
  private upload(global: number, p: DecodedPage, root: boolean, bytes: number): boolean {
    const tile = this.pageTile[global], base = this.pageBase[tile];
    let c0 = this.clusterAlloc.alloc(p.clusterCount), v0 = -1, t0 = -1;
    if (c0 >= 0) v0 = this.vertexAlloc.alloc(p.vertexCount);
    if (v0 >= 0) t0 = this.triangleAlloc.alloc(p.triangleCount);
    if (c0 < 0 || v0 < 0 || t0 < 0) {
      if (c0 >= 0) this.clusterAlloc.release(c0, p.clusterCount);
      if (v0 >= 0) this.vertexAlloc.release(v0, p.vertexCount);
      this.evict(0.6, root ? Infinity : (this.reqPri.get(global) ?? 0));
      c0 = this.clusterAlloc.alloc(p.clusterCount); v0 = c0 >= 0 ? this.vertexAlloc.alloc(p.vertexCount) : -1; t0 = v0 >= 0 ? this.triangleAlloc.alloc(p.triangleCount) : -1;
      if (c0 < 0 || v0 < 0 || t0 < 0) {
        if (c0 >= 0) this.clusterAlloc.release(c0, p.clusterCount);
        if (v0 >= 0) this.vertexAlloc.release(v0, p.vertexCount);
        this.state[global] = 0;
        // 자리가 없다: 이만큼 덜 급한 요청은 카메라가 움직이거나 자리가 날 때까지 쉰다.
        this.blockedPri = Math.max(this.blockedPri, this.reqPri.get(global) ?? 0);
        this.reqPri.delete(global);
        return false;
      }
    }
    this.reqPri.delete(global);
    const u = p.clusters, f = new Float32Array(u.buffer, u.byteOffset, u.length);
    const frontier = new Map<number, Frontier>();
    for (let k = 0; k < p.clusterCount; k++) {
      const o = k * CLUSTER_WORDS;
      const local = u[o + 14];
      if (local !== NO_PAGE) {
        const q = base + local;
        u[o + 14] = q;
        // 같은 페이지를 가리키는 덩어리들의 「고운 단계 묶음」 구를 모두 감싸는 구 + 가장 큰 오차(요청 우선순위가 셰이더의
        // 덩어리별 판단보다 작아지지 않게 — 예전엔 한 묶음의 중심만 써서 일부 페이지가 요청되지 않고 굵은 단계가 남았다).
        const e = f[o + 8], cx = f[o + 4], cy = f[o + 5], cz = f[o + 6], cr = f[o + 7], prev = frontier.get(q);
        if (!prev) frontier.set(q, { q, x: cx, y: cy, z: cz, r: cr, e });
        else {
          const dx = cx - prev.x, dy = cy - prev.y, dz = cz - prev.z, d = Math.hypot(dx, dy, dz);
          if (d + cr > prev.r) {
            if (d + prev.r <= cr) { prev.x = cx; prev.y = cy; prev.z = cz; prev.r = cr; }
            else {
              const r = (d + prev.r + cr) / 2, k = (r - prev.r) / d;
              prev.x += dx * k; prev.y += dy * k; prev.z += dz * k; prev.r = r;
            }
          }
          prev.e = Math.max(prev.e, e);
        }
      }
      const vw = u[o + 15], tw = u[o + 16], info = u[o + 17];
      const vc = vw >>> 24, tc = tw >>> 24;
      u[o + 15] = v0 + (vw & 0xffffff);
      u[o + 16] = t0 + (tw & 0xffffff);
      u[o + 17] = (tile & 0x7ff) | (vc << 11) | (tc << 19) | ((info >>> 31) << 27);
    }
    const q = this.device.queue;
    q.writeBuffer(this.clusterBuf, c0 * CLUSTER_WORDS * 4, u, 0, p.clusterCount * CLUSTER_WORDS);
    q.writeBuffer(this.vertexBuf, v0 * 20, p.vertices, 0, p.vertexCount * 5);
    q.writeBuffer(this.triangleBuf, t0 * 4, p.triangles, 0, p.triangleCount);
    const r: Resident = { global, tile, c0, cn: p.clusterCount, v0, vn: p.vertexCount, t0, tn: p.triangleCount, frontier: [...frontier.values()], dependents: 0, lastWanted: performance.now(), root, bytes, pri: 0 };
    this.residents.set(global, r);
    this.state[global] = 2;
    this.setBit(global, true);
    for (const dep of this.index!.tiles[tile].pages[this.pageLocal[global]].deps) { const res = this.residents.get(base + dep); if (res) res.dependents++; }
    this.dirty = true;
    return true;
  }

  private setBit(global: number, on: boolean): void {
    const w = global >>> 5;
    if (on) this.residentBits[w] |= 1 << (global & 31); else this.residentBits[w] &= ~(1 << (global & 31));
    this.device.queue.writeBuffer(this.residentBuf, w * 4, this.residentBits, w, 1);
  }

  /** 풀이 차면 오래 안 쓴 페이지부터 내린다(그 페이지에 기대는 더 고운 페이지가 없을 때만). */
  /**
   * 풀이 target 비율 아래가 될 때까지 내린다(더 고운 페이지가 기대지 않는 것만). 먼저 이번 화면에 필요 없는 것을 오래된 순으로,
   * 그래도 모자라면(forPri > 0: 들어올 페이지의 급한 정도) 지금 화면에 쓰이지만 그보다 덜 급한 것을 덜 급한 순으로.
   */
  private evict(target: number, forPri = 0): void {
    const full = () => Math.max(this.vertexAlloc.used / this.vertexAlloc.capacity, this.triangleAlloc.used / this.triangleAlloc.capacity, this.clusterAlloc.used / this.clusterAlloc.capacity);
    if (full() < target) return;
    const now = performance.now();
    const free = [...this.residents.values()].filter((r) => !r.root && r.dependents === 0);
    const stale = free.filter((r) => now - r.lastWanted > 500).sort((a, b) => a.lastWanted - b.lastWanted);
    let freed = 0;
    for (const r of stale) { if (full() < target) break; this.drop(r); freed++; }
    // 필요 없던 것을 내려 자리가 났으면 쉬던 요청을 다시 받는다(덜 급한 것을 밀어낸 경우는 그대로 — 서로 밀어내기 방지).
    if (freed) this.blockedPri = 0;
    if (full() >= target && forPri > 0) {
      const less = free.filter((r) => now - r.lastWanted <= 500 && r.pri < forPri && this.residents.has(r.global)).sort((a, b) => a.pri - b.pri);
      for (const r of less) { if (full() < target) break; this.drop(r); }
    }
  }

  private drop(r: Resident): void {
    const blank = new Uint32Array(r.cn * CLUSTER_WORDS).fill(0xffffffff);
    this.device.queue.writeBuffer(this.clusterBuf, r.c0 * CLUSTER_WORDS * 4, blank);
    this.clusterAlloc.release(r.c0, r.cn);
    this.vertexAlloc.release(r.v0, r.vn);
    this.triangleAlloc.release(r.t0, r.tn);
    this.residents.delete(r.global);
    this.state[r.global] = 0;
    this.setBit(r.global, false);
    const base = this.pageBase[r.tile];
    for (const dep of this.index!.tiles[r.tile].pages[this.pageLocal[r.global]].deps) { const res = this.residents.get(base + dep); if (res) res.dependents--; }
    this.dirty = true;
  }

  private projErr(x: number, y: number, z: number, r: number, e: number, pxPerUnit: number): number {
    const p = this.camera.position;
    const d = Math.max(Math.hypot(x - p.x, y - p.y, z - p.z) - r, 0.05);
    return (e * pxPerUnit) / d;
  }

  /** 받을 페이지 고르기: 올라온 페이지의 덩어리 중 더 고운 단계가 필요한 것(화면 오차 > 기준)의 페이지, 큰 오차부터. */
  private schedule(pxPerUnit: number): void {
    const idx = this.index;
    if (!idx) return;
    const now = performance.now();
    const want: { q: number; pri: number }[] = [];
    /**
     * 페이지 q 가 필요하다: 올라와 있으면 「쓰는 중」 표시, 아니면 먼저 있어야 할 페이지(q 의 묶음이 줄어 만든 더 굵은 덩어리가 든
     * 페이지 — 겹쳐 그리지 않으려는 규칙)까지 함께 요청한다. 예전엔 먼저 있어야 할 페이지가 없으면 q 를 건너뛰기만 해서, 그 페이지가
     * 따로 필요하지 않은 시점에선 q 가 영영 요청되지 않고 굵은 단계가 남았다(처음 연 시점이 덜 고움).
     */
    const need = (q: number, pri: number, depth: number): void => {
      const st = this.state[q];
      if (st === 2) {
        const res = this.residents.get(q);
        if (res) { if (res.lastWanted !== now) res.pri = 0; res.lastWanted = now; res.pri = Math.max(res.pri, pri); }
        return;
      }
      if (st === 1 || depth > 64) return;
      const tile = this.pageTile[q], base = this.pageBase[tile];
      let ready = true;
      for (const dd of idx.tiles[tile].pages[this.pageLocal[q]].deps) {
        const g = base + dd;
        if (this.state[g] !== 2) ready = false;
        need(g, pri, depth + 1);
      }
      if (ready && pri > this.blockedPri) want.push({ q, pri });
    };
    for (const r of this.residents.values()) {
      for (const fr of r.frontier) {
        const pri = this.projErr(fr.x, fr.y, fr.z, fr.r, fr.e, pxPerUnit);
        if (pri > this.tau) need(fr.q, pri, 0);
      }
      if (r.root) r.lastWanted = now;
    }
    if (!want.length) return;
    want.sort((a, b) => b.pri - a.pri);
    const seen = new Set<number>();
    for (const w of want) {
      if (this.inFlight >= MAX_IN_FLIGHT) break;
      if (seen.has(w.q)) continue;
      seen.add(w.q);
      this.reqPri.set(w.q, w.pri);
      this.request(w.q);
    }
  }

  private request(global: number): void {
    const idx = this.index!, tile = this.pageTile[global], local = this.pageLocal[global];
    const t = idx.tiles[tile], page = t.pages[local];
    const file = page.file ?? t.file;
    this.state[global] = 1;
    this.inFlight++;
    void this.run({ url: this.opts.urlOf(file), key: this.opts.cacheKeyOf?.(file) ?? `${this.opts.key}/${file}`, start: page.off, end: page.off + page.len - 1 }).then((res) => {
      this.inFlight--;
      if (this.disposed) return;
      if (res.error || !res.pages?.[0]) { this.state[global] = 0; return; }
      this.loadedBytes += res.bytes ?? 0;
      this.upload(global, res.pages[0], false, res.bytes ?? 0);
    });
  }

  private ensureTargets(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr)), h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.targets && this.targets.w === w && this.targets.h === h) return;
    this.targets?.color.destroy(); this.targets?.colorR.destroy(); this.targets?.id.destroy(); this.targets?.idR.destroy(); this.targets?.depth.destroy();
    this.offTex?.destroy();
    this.offTex = this.offscreen ? this.device.createTexture({ size: [w, h], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC }) : null;
    this.canvas.width = w; this.canvas.height = h;
    const d = this.device, A = GPUTextureUsage.RENDER_ATTACHMENT, T = GPUTextureUsage.TEXTURE_BINDING;
    const tex = (format: GPUTextureFormat, samples: number, usage: number) => d.createTexture({ size: [w, h], format, sampleCount: samples, usage });
    this.targets = {
      w, h,
      color: tex('rgba8unorm-srgb', SAMPLES, A), colorR: tex('rgba8unorm-srgb', 1, A | T),
      id: tex('rgba8unorm', SAMPLES, A), idR: tex('rgba8unorm', 1, A | T | GPUTextureUsage.COPY_SRC),
      depth: tex('depth32float', SAMPLES, A | T),
    };
    this.probeGroup = d.createBindGroup({ layout: this.probePipe.getBindGroupLayout(0), entries: [
      { binding: 0, resource: this.targets.depth.createView() }, { binding: 1, resource: { buffer: this.probeBuf } }, { binding: 2, resource: { buffer: this.probeOut } },
    ] });
    this.compositeGroup = d.createBindGroup({ layout: this.compositeLayout, entries: [
      { binding: 0, resource: this.targets.colorR.createView() }, { binding: 1, resource: this.targets.idR.createView() },
    ] });
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private loop = (now: number): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const dt = (now - this.lastLoop) / 1000;
    this.lastLoop = now;
    const moved = this.controls.update(Math.min(dt, 0.1));
    if (moved) { this.dirty = true; if (dt < 1) { this.moved.frames++; this.moved.ms += dt * 1000; } }
    this.ensureTargets();
    const t = this.targets!;
    const pxPerUnit = t.h / 2 / Math.tan((this.camera.fov * Math.PI) / 360);
    if (now - this.lastTick > 100 || (this.inFlight < 2 && now - this.lastTick > 30)) {
      this.lastTick = now;
      this.schedule(pxPerUnit);
      this.evict(0.85);
    }
    if (this.dirty && this.framesInFlight < 2) {
      this.dirty = false;
      this.draw(pxPerUnit);
      this.framesInFlight++;
      this.device.queue.onSubmittedWorkDone().then(() => { this.framesInFlight--; }, () => { this.framesInFlight = 0; });
    }
    if (now - this.lastRead > 500 && !this.reading) this.readStats();
    if (this.firstMs === null && this.drawn.clusters > 0) this.firstMs = Math.round(now - this.openedAt);
    if (this.firstMs !== null && this.settledMs === null && this.inFlight === 0 && now - this.openedAt > 500) this.settledMs = Math.round(now - this.openedAt);
  };

  private draw(pxPerUnit: number): void {
    const d = this.device, t = this.targets!, cam = this.camera;
    const t0 = performance.now();
    cam.updateMatrixWorld();
    // 보기 행렬(회전만) × reversed-Z 무한 원근
    const view = cam.matrixWorldInverse.clone();
    view.elements[12] = view.elements[13] = view.elements[14] = 0;
    const fy = 1 / Math.tan((cam.fov * Math.PI) / 360), near = 0.05;
    const proj = new Matrix4().set(fy / cam.aspect, 0, 0, 0, 0, fy, 0, 0, 0, 0, 0, near, 0, 0, -1, 0);
    const vp = proj.multiply(view);
    const m = vp.elements;
    const row = (i: number) => [m[i], m[4 + i], m[8 + i], m[12 + i]];
    const r0 = row(0), r1 = row(1), r2 = row(2), r3 = row(3);
    const planes = [r3.map((v, i) => v + r0[i]), r3.map((v, i) => v - r0[i]), r3.map((v, i) => v + r1[i]), r3.map((v, i) => v - r1[i]), r3.map((v, i) => v - r2[i])]
      .map((p) => { const l = Math.hypot(p[0], p[1], p[2]) || 1; return p.map((v) => v / l); });
    const buf = new ArrayBuffer(256), fv = new Float32Array(buf), uv = new Uint32Array(buf);
    fv.set(m, 0);
    fv.set([cam.position.x, cam.position.y, cam.position.z, pxPerUnit], 16);
    fv.set([this.tau, near, t.w, t.h], 20);
    planes.forEach((p, i) => fv.set(p, 24 + i * 4));
    uv[44] = this.clusterAlloc.high; uv[45] = this.visibleHalf; uv[46] = this.debugFlags;
    d.queue.writeBuffer(this.frameBuf, 0, buf);
    // 타일 → 카메라 기준 이동(배정밀도로 빼서 float32 로)
    const idx = this.index!;
    idx.tiles.forEach((tile, k) => {
      this.tileData[k * 8] = tile.t[0] - cam.position.x;
      this.tileData[k * 8 + 1] = -tile.t[2] - cam.position.y;
      this.tileData[k * 8 + 2] = tile.t[1] - cam.position.z;
    });
    d.queue.writeBuffer(this.tileBuf, 0, this.tileData);
    d.queue.writeBuffer(this.argsBuf, 0, new Uint32Array([384, 0, 0, 0, 384, 0, 0, 0, 0, 0, 0, 0]));
    // 누른 곳 깊이 읽기를 기다리는 중이면 이번 그림의 깊이를 남겨 둔다.
    const probe = this.probe && !this.probeBusy ? this.probe : null;
    if (probe) { this.probe = null; d.queue.writeBuffer(this.probeBuf, 0, new Uint32Array([Math.min(probe.x, t.w - 1), Math.min(probe.y, t.h - 1), 0, 0])); }
    const vpInv = probe ? vp.clone().invert() : null;
    const enc = d.createCommandEncoder();
    const cp = enc.beginComputePass();
    cp.setPipeline(this.cullPipe);
    cp.setBindGroup(0, this.cullGroup);
    cp.dispatchWorkgroups(Math.max(1, Math.ceil(this.clusterAlloc.high / 64)));
    cp.end();
    const rp = enc.beginRenderPass({
      colorAttachments: [
        { view: t.color.createView(), resolveTarget: t.colorR.createView(), clearValue: CLEAR, loadOp: 'clear', storeOp: 'discard' },
        { view: t.id.createView(), resolveTarget: t.idR.createView(), clearValue: CLEAR, loadOp: 'clear', storeOp: 'discard' },
      ],
      depthStencilAttachment: { view: t.depth.createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: probe ? 'store' : 'discard' },
    });
    rp.setPipeline(this.opaquePipe);
    rp.setBindGroup(0, this.drawGroups[0]);
    rp.drawIndirect(this.argsBuf, 0);
    // 지형은 불투명 구조물 뒤에(구조물에 가린 화소는 깊이로 먼저 걸러진다).
    this.terrain?.draw(rp, cam.position, planes, pxPerUnit, this.tau, near, () => { this.dirty = true; });
    rp.setPipeline(this.glassPipe);
    rp.setBindGroup(0, this.drawGroups[1]);
    rp.drawIndirect(this.argsBuf, 16);
    rp.end();
    const target = this.offTex ? this.offTex.createView() : this.context.getCurrentTexture().createView();
    const out = enc.beginRenderPass({ colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store', clearValue: CLEAR }] });
    out.setPipeline(this.compositePipe);
    out.setBindGroup(0, this.compositeGroup!);
    out.draw(3);
    out.end();
    if (probe && this.probeGroup) {
      const pp = enc.beginComputePass();
      pp.setPipeline(this.probePipe);
      pp.setBindGroup(0, this.probeGroup);
      pp.dispatchWorkgroups(1);
      pp.end();
      enc.copyBufferToBuffer(this.probeOut, 0, this.probeRead, 0, 16);
    }
    d.queue.submit([enc.finish()]);
    if (probe && vpInv) {
      this.probeBusy = true;
      const camAt = cam.position.clone(), w = t.w, h = t.h;
      void this.probeRead.mapAsync(GPUMapMode.READ).then(() => {
        const depth = new Float32Array(this.probeRead.getMappedRange().slice(0, 4))[0];
        this.probeRead.unmap();
        this.probeBusy = false;
        if (!(depth > 0)) { probe.done(null); return; }
        // 화면 좌표·깊이(reversed-Z) → 카메라 기준 위치 → 절대 위치
        const ndc = new Vector4(((probe.x + 0.5) / w) * 2 - 1, 1 - ((probe.y + 0.5) / h) * 2, depth, 1).applyMatrix4(vpInv);
        probe.done(new Vector3(ndc.x / ndc.w + camAt.x, ndc.y / ndc.w + camAt.y, ndc.z / ndc.w + camAt.z));
      }).catch(() => { this.probeBusy = false; probe.done(null); });
    }
    this.lastFrameMs = performance.now() - t0;
    const now = performance.now();
    this.frameTimes.push(now);
    while (this.frameTimes.length && now - this.frameTimes[0] > 1000) this.frameTimes.shift();
  }

  private readStats(): void {
    this.reading = true;
    this.lastRead = performance.now();
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.argsBuf, 0, this.argsRead, 0, 64);
    this.device.queue.submit([enc.finish()]);
    void this.argsRead.mapAsync(GPUMapMode.READ).then(() => {
      const a = new Uint32Array(this.argsRead.getMappedRange().slice(0));
      this.argsRead.unmap();
      this.drawn = { clusters: a[1] + a[5], triangles: a[8] + a[9] };
      this.reading = false;
      this.opts.onStats?.(this.stats());
    }).catch(() => { this.reading = false; });
  }

  stats(): LabStats {
    // 열기 전(풀 없음)에도 부를 수 있게.
    const share = (a?: RangeAllocator) => (a ? a.used / Math.max(1, a.capacity) : 0);
    const pool = Math.max(share(this.vertexAlloc), share(this.triangleAlloc), share(this.clusterAlloc));
    return {
      fps: this.frameTimes.length, clusters: this.drawn.clusters, triangles: this.drawn.triangles, resident: this.residents.size,
      requests: this.inFlight, loadedMB: Math.round(this.loadedBytes / 1048576), poolPct: Math.round(pool * 100), gpu: this.gpuName,
      frameMs: +this.lastFrameMs.toFixed(1), tau: this.tau, firstMs: this.firstMs, settledMs: this.settledMs,
      moveFps: this.moved.ms > 0 ? +(this.moved.frames / (this.moved.ms / 1000)).toFixed(1) : 0, moveFrames: this.moved.frames,
      terrainTriangles: Math.round(this.terrain?.drawnTriangles ?? 0), terrainTiles: this.terrain?.count ?? 0,
      drawW: this.targets?.w ?? 0, drawH: this.targets?.h ?? 0,
    };
  }

  setTau(px: number): void { this.tau = Math.max(0.25, px); this.dirty = true; }

  /** 측정용: GPU 가 밀린 그림을 다 끝낸 뒤 한 장 더 그려, 그 그림의 수치(덩어리·삼각형)를 돌려준다. */
  async measure(): Promise<LabStats> {
    await this.device.queue.onSubmittedWorkDone();
    this.dirty = true;
    const t0 = performance.now();
    while (this.dirty && performance.now() - t0 < 10000) await new Promise((r) => setTimeout(r, 16));
    await this.device.queue.onSubmittedWorkDone();
    while (this.reading && performance.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 16));
    this.readStats();
    while (this.reading && performance.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 16));
    return this.stats();
  }

  /** 메모리 그림 읽기(offscreen 일 때) → RGBA 바이트. 자동 점검의 화면 저장용. */
  async snapshot(): Promise<{ w: number; h: number; data: Uint8ClampedArray } | null> {
    if (!this.offTex || !this.targets) return null;
    const { w, h } = this.targets, row = Math.ceil((w * 4) / 256) * 256;
    const buf = this.device.createBuffer({ size: row * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = this.device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: this.offTex }, { buffer: buf, bytesPerRow: row }, [w, h]);
    this.device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(buf.getMappedRange()), data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) data.set(src.subarray(y * row, y * row + w * 4), y * w * 4);
    buf.unmap(); buf.destroy();
    return { w, h, data };
  }

  /** 점검용: GPU 의 덩어리 기록·올라온 페이지 표를 읽어 온다. */
  async debugDump(): Promise<{ clusters: Uint32Array; resident: Uint32Array; high: number; pages: number[] }> {
    const high = this.clusterAlloc.high, size = Math.max(4, high * CLUSTER_WORDS * 4);
    const buf = this.device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.clusterBuf, 0, buf, 0, size);
    this.device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const clusters = new Uint32Array(buf.getMappedRange().slice(0));
    buf.unmap(); buf.destroy();
    return { clusters, resident: this.residentBits.slice(), high, pages: [...this.residents.keys()] };
  }

  /** 점검용: 덩어리마다 GPU 꼭짓점을 풀어 화면 밖 제외 구 안에 있는지(좌표가 제자리인지) 센다. */
  async debugCheck(): Promise<{ checked: number; bad: number; samples: unknown[] }> {
    const read = async (src: GPUBuffer, size: number) => {
      const buf = this.device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const enc = this.device.createCommandEncoder();
      enc.copyBufferToBuffer(src, 0, buf, 0, size);
      this.device.queue.submit([enc.finish()]);
      await buf.mapAsync(GPUMapMode.READ);
      const out = new Uint32Array(buf.getMappedRange().slice(0));
      buf.unmap(); buf.destroy();
      return out;
    };
    const cl = await read(this.clusterBuf, this.clusterAlloc.high * CLUSTER_WORDS * 4);
    const vx = await read(this.vertexBuf, Math.ceil((this.vertexAlloc.high * 20) / 4) * 4);
    const tr = await read(this.triangleBuf, this.triangleAlloc.high * 4);
    const f = new Float32Array(cl.buffer);
    let checked = 0, bad = 0;
    const samples: unknown[] = [];
    const idx = this.index!;
    for (let s = 0; s < this.clusterAlloc.high; s++) {
      const o = s * CLUSTER_WORDS, info = cl[o + 17];
      if (info === 0xffffffff) continue;
      const tile = info & 0x7ff, tc = (info >>> 19) & 0xff, t = idx.tiles[tile];
      let worst = 0;
      for (let q = 0; q < tc; q++) {
        const pk = tr[cl[o + 16] + q];
        for (let j = 0; j < 3; j++) {
          const v = (cl[o + 15] + ((pk >>> (8 * j)) & 255)) * 5, a = vx[v], b = vx[v + 1];
          const X = t.t[0] + t.s[0] * Math.max(((a << 16) >> 16) / 32767, -1), Y = t.t[1] + t.s[1] * Math.max((a >> 16) / 32767, -1), Z = t.t[2] + t.s[2] * Math.max(((b << 16) >> 16) / 32767, -1);
          const d = Math.hypot(X - f[o], -Z - f[o + 1], Y - f[o + 2]) - f[o + 3];
          if (d > worst) worst = d;
        }
      }
      checked++;
      if (worst > 0.05) { bad++; if (samples.length < 5) samples.push({ s, tile, tc, worst: +worst.toFixed(2), r: f[o + 3], v0: cl[o + 15], t0: cl[o + 16] }); }
    }
    return { checked, bad, samples };
  }

  /** 화면 위치(클라이언트 좌표)의 부재 번호(없으면 0) — 마지막 그림의 부재 번호 그림에서 읽는다. */
  async pick(clientX: number, clientY: number): Promise<number> {
    const t = this.targets;
    if (!t || this.disposed) return 0;
    const r = this.canvas.getBoundingClientRect();
    const x = Math.floor(((clientX - r.left) / Math.max(1, r.width)) * t.w), y = Math.floor(((clientY - r.top) / Math.max(1, r.height)) * t.h);
    if (x < 0 || y < 0 || x >= t.w || y >= t.h) return 0;
    const buf = this.device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = this.device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: t.idR, origin: [x, y] }, { buffer: buf, bytesPerRow: 256 }, [1, 1]);
    this.device.queue.submit([enc.finish()]);
    try {
      await buf.mapAsync(GPUMapMode.READ);
      const p = new Uint8Array(buf.getMappedRange().slice(0, 4));
      buf.unmap();
      return (p[0] << 16) | (p[1] << 8) | p[2];
    } catch { return 0; } finally { buf.destroy(); }
  }

  /** 누른 곳을 회전 중심으로(빈 하늘이면 그대로) — 기존 화면과 같은 회전 느낌. 다음 그림에서 깊이를 읽는다. */
  orbitAt(clientX: number, clientY: number): void {
    const t = this.targets;
    if (!t || this.disposed) return;
    const r = this.canvas.getBoundingClientRect();
    const x = Math.floor(((clientX - r.left) / Math.max(1, r.width)) * t.w), y = Math.floor(((clientY - r.top) / Math.max(1, r.height)) * t.h);
    if (x < 0 || y < 0 || x >= t.w || y >= t.h) return;
    this.probe = { x, y, done: (p) => { if (p && !this.disposed) this.controls.setOrbitPoint(p.x, p.y, p.z); } };
    this.dirty = true;
  }

  /** 부재 하나를 선택 색으로(0 = 선택 해제). */
  select(id: number): void {
    this.setStates(id > 0 ? [id] : [], [], []);
  }

  get selectedId(): number { return this.selected; }

  /**
   * 부재 상태(기존 통합모델과 같은 규칙: 숨김 > 선택 > 강조). 모델 트리·속성 창이 정한 목록(트리 노드를 형상 부재까지 편 dbId)을
   * 그대로 받는다. 1 백만 번 이하만(그 위는 무시).
   */
  setStates(selected: Iterable<number>, highlighted: Iterable<number>, hidden: Iterable<number>): void {
    const st = this.objState, N = st.length;
    st.fill(0);
    for (const id of highlighted) if (id > 0 && id < N) st[id] |= 4;
    let first = 0;
    for (const id of selected) if (id > 0 && id < N) { st[id] |= 2; first ||= id; }
    for (const id of hidden) if (id > 0 && id < N) st[id] |= 1;
    this.selected = first;
    if (this.device && this.objectBuf) this.device.queue.writeBuffer(this.objectBuf, 0, st);
    this.dirty = true;
  }

  /** 타일셋 좌표 상자 [minX, minY, minZ, maxX, maxY, maxZ] 가 화면에 꽉 차게(감싸는 구에 맞춤). */
  frameBox(box: ArrayLike<number>, animate = true): void {
    const c = new Vector3((box[0] + box[3]) / 2, (box[1] + box[4]) / 2, (box[2] + box[5]) / 2);
    const r = Math.max(Math.hypot(box[3] - box[0], box[4] - box[1], box[5] - box[2]) / 2 * 1.1, 1);
    void this.controls.fitToSphere(new Sphere(c, r), animate);
    this.dirty = true;
  }

  /** 지형 보이기·숨기기. */
  setTerrainShown(on: boolean): void { if (this.terrain) this.terrain.shown = on; this.dirty = true; }

  /** 카메라를 타일셋 좌표의 눈·목표로(비교 시점). */
  lookAt(eye: [number, number, number], target: [number, number, number]): void {
    void this.controls.setLookAt(eye[0], eye[1], eye[2], target[0], target[1], target[2], false);
    this.dirty = true;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObs.disconnect();
    this.controls.dispose();
    for (const w of this.workers) w.terminate();
    this.terrain?.dispose();
    this.targets?.color.destroy(); this.targets?.colorR.destroy(); this.targets?.id.destroy(); this.targets?.idR.destroy(); this.targets?.depth.destroy();
    this.offTex?.destroy();
    for (const b of [this.probeBuf, this.probeOut, this.probeRead]) b?.destroy();
    for (const b of [this.frameBuf, this.clusterBuf, this.vertexBuf, this.triangleBuf, this.tileBuf, this.residentBuf, this.visibleBuf, this.argsBuf, this.argsRead, this.objectBuf]) b?.destroy();
    this.device?.destroy();
  }
}
