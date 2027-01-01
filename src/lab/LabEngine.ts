/// <reference types="@webgpu/types" />
/**
 * 신엔진 시험(D41) — WebGPU 덩어리(클러스터) 엔진. 기존 3D 엔진(src/viewer2)과 코드·상태·데이터를 공유하지 않는다.
 *
 * 모델 전체를 늘 메모리에 띄워 두고(보통 4 cm 정밀도 — residency.ts), 매 그림 그래픽 칩이 ① 거리별 단계 ② 화면 밖 ③ 다른 것에 가려진
 * 덩어리를 스스로 골라내 보이는 것만 그린다(visibility.ts). 4 cm 보다 잔 모양이 1화소를 넘는 아주 가까운 곳만 더 받는다.
 * 처음 열 때는 화면에 필요한 것부터 받고, 굵은 단계부터 올라오므로 받는 중에도 구멍 대신 거친 모양이 보인다.
 */
import CameraControls from 'camera-controls';
import { Box3, Matrix4, PerspectiveCamera, Quaternion, Raycaster, Sphere, Spherical, Vector2, Vector3, Vector4 } from 'three';
import { ATTR_WORDS, CLUSTER_WORDS, NO_PAGE, VERTEX_WORDS, tileTable, type LabIndex, type PackedPage } from './format';
import type { WorkerJob, WorkerReply } from './pageWorker';
import { Rooms, nextRun, planWhole, type PlanPage, type WholePlan } from './residency';
import { COMPOSITE_WGSL, DRAW_WGSL, FIX_WGSL } from './shaders';
import { TerrainLayer } from './terrain';
import { COUNTER_WORDS, DRAW_AT, LIST_SIZE, Visibility, readCounters, type VisibilityCounts } from './visibility';

CameraControls.install({ THREE: { Vector2, Vector3, Vector4, Quaternion, Matrix4, Spherical, Box3, Sphere, Raycaster } });

const SAMPLES = 4;
/** 가까운 면(m). */
const NEAR = 0.05;
const CLEAR = { r: 0.78, g: 0.84, b: 0.9, a: 1 };
const MB = 1048576;
/** 동시에 받는 묶음: 화면에 필요한 것 · 전체 띄우기(뒤에서). 저장된 것을 읽을 때는 더 많이. */
const URGENT_JOBS = 10, BACK_JOBS = 3, BACK_JOBS_CACHED = 8;
const URGENT_BYTES = 1 * MB, BACK_BYTES = 2 * MB;
/** 급한 정도에 더하는 값: 화면 안 > 곧 볼 곳(prepare) > 화면 밖. */
const ON_SCREEN = 1e9, SOON = 1e6;
/** 올라온 쪽을 그래픽 메모리에 올리는 데 한 장에서 쓸 시간(ms) — 움직이는 중에도 끊기지 않게. */
const UPLOAD_MS = 5;

/** 형상에 쓸 그래픽 메모리(MB): 전체 띄우기 몫의 상한 · 가까운 곳 몫. 기기 메모리에 맞춘다(내장 그래픽은 시스템 메모리를 나눠 씀). */
function defaultRoom(): { whole: number; near: number } {
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  return mem >= 8 ? { whole: 560, near: 160 } : mem >= 4 ? { whole: 280, near: 96 } : { whole: 180, near: 64 };
}

type DrawPipes = { opaque: GPURenderPipeline; glassBack: GPURenderPipeline; glass: GPURenderPipeline };

type Resident = {
  global: number;
  /** 덩어리 칸의 시작과 수, 쪽 칸. */
  c0: number; cn: number; slot: number;
  /** 잡은 자리와 크기(Rooms: 덩어리 · 꼭짓점 · 삼각형 · 색번호 · 쪽 칸). */
  at: number[]; need: number[];
  /** 더 고운 묶음들(묶음마다 구·오차 5칸)과 그 쪽, 모두 감싸는 구. */
  fine: Float32Array; finePage: Uint32Array; bound: Float32Array;
  /** 더 고운 묶음 가운데 늘 떠 있지 않은 것이 있나 — 없으면 전체가 뜬 뒤에는 살펴볼 것이 없다. */
  loose: boolean;
  dependents: number; lastWanted: number; bytes: number;
  /** 이번 화면에서 이 쪽을 원하는 정도(클수록 급함) — 자리가 찼을 때 덜 급한 것부터 내린다. */
  pri: number;
};

/** 단계별 GPU 시간(ms) — 기기가 시간 재기를 지원할 때만. */
export type GpuTimes = { pick: number; first: number; hidden: number; second: number; finish: number; total: number };

export type LabStats = {
  fps: number; clusters: number; triangles: number; resident: number; requests: number; loadedMB: number;
  /** 가까운 곳 몫이 찬 정도(%). */
  poolPct: number; gpu: string; frameMs: number; tau: number; firstMs: number | null; settledMs: number | null;
  /** 움직이는 동안 실제로 그린 장수와 초당 장수(화면 갱신 횟수가 아니라). */
  moveFps: number; moveFrames: number;
  /** 지형(항공사진) 삼각형(이번 그림) · 올라온 지형 조각 수. */
  terrainTriangles: number; terrainTiles: number;
  /** 그리는 화소(가로×세로). */
  drawW: number; drawH: number;
  /** 전체 띄우기: 올라온 쪽 / 전체 쪽(지형 조각까지) · 정밀도(m) · 다 뜬 때(ms, 아직이면 null). */
  wholeDone: number; wholeTotal: number; wholeError: number; wholeMs: number | null;
  /** 가림 시험에 들어간 덩어리(단계·화면 밖을 통과한 것). */
  candidates: number;
  gpuMs: GpuTimes | null;
  /** 형상에 잡은 그래픽 메모리(MB). */
  poolMB: number;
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
  /** 전체 띄우기에 쓸 그래픽 메모리 상한(MB) — 이 안에 전체가 들어가는 가장 고운 정밀도를 고른다. 비우면 기기 메모리에 맞춤. */
  poolMB?: number;
};

export class LabEngine {
  readonly camera = new PerspectiveCamera(60, 1, 0.05, 1e7);
  readonly controls: CameraControls;
  /** 허용 화면 오차(px). 작을수록 곱게(삼각형↑). */
  tau = 1;
  private occlusion = true;
  private device!: GPUDevice;
  private context!: GPUCanvasContext;
  private format!: GPUTextureFormat;
  private gpuName = '';
  private raf = 0;
  private dirty = true;
  private disposed = false;
  private index: LabIndex | null = null;
  private opts!: LabOptions;
  /** 모든 쪽(전역 번호 순, 파일 이름까지 정해 둠)과 먼저 있어야 할 쪽(전역 번호). */
  private pages: (PlanPage & { base: number; tile: number })[] = [];
  private deps: number[][] = [];
  private rootPages: number[] = [];
  /** 늘 띄워 두는 쪽들. */
  private whole: WholePlan = { error: Infinity, pages: [], gpuBytes: 0, downloadBytes: 0 };
  private pinned: Uint8Array = new Uint8Array(0);
  private wholeCursor = 0;
  private wholeDone = 0;
  /** 0 없음 · 1 받는 중(또는 올릴 차례를 기다림) · 2 올라옴 */
  private state: Uint8Array = new Uint8Array(0);
  private residents = new Map<number, Resident>();
  private residentBits: Uint32Array<ArrayBuffer> = new Uint32Array(0);
  /** schedule() 한 번 안에서 본 쪽(번호표·그때 급한 정도). */
  private needSeen = new Uint32Array(0);
  private needPri = new Float64Array(0);
  private needStamp = 0;
  private scheduledAt = 0;
  /** 곧 볼 것 같은 곳: 그곳을 화면에 맞췄을 때의 가운데·반지름과 가장 가까운 거리(m). */
  private soon: { x: number; y: number; z: number; r: number; near: number }[] = [];
  /** 받았지만 먼저 있어야 할 쪽을 기다리거나 올릴 차례를 기다리는 쪽. */
  private arrived = new Map<number, { page: PackedPage; bytes: number }>();
  private workers: Worker[] = [];
  private nextWorker = 0;
  private nextJob = 1;
  private jobs = new Map<number, { pages: number[]; back: boolean; at: number }>();
  private urgentJobs = 0;
  private backJobs = 0;
  /** 이번에 저장된 것에서 읽었나(그러면 더 많이 한꺼번에). */
  private fromCache = false;
  private failures = 0;
  private retryAt = 0;
  /** 지금 화면에 필요한데 아직 안 올라온 쪽 수(0 이면 이 시점은 다 고움)와, 그 수가 지금 카메라 것인지. */
  private urgentOpen = 1;
  private asked = false;
  private loadedBytes = 0;
  private lastTick = 0;
  private rooms!: Rooms;
  private pageHigh = 0;
  private roomMB = 0;
  // GPU 자원
  private frameBuf!: GPUBuffer;
  private clusterBuf!: GPUBuffer;
  private vertexBuf!: GPUBuffer;
  private triangleBuf!: GPUBuffer;
  private attrBuf!: GPUBuffer;
  private pageBuf!: GPUBuffer;
  private tileBuf!: GPUBuffer;
  private residentBuf!: GPUBuffer;
  private objectBuf!: GPUBuffer;
  private vis!: Visibility;
  private counts: VisibilityCounts = readCounters(new Uint32Array(COUNTER_WORDS));
  private countRead!: GPUBuffer;
  private timeRead: GPUBuffer | null = null;
  private timeBuf: GPUBuffer | null = null;
  private times: GPUQuerySet | null = null;
  private gpuMs: GpuTimes | null = null;
  private terrain: TerrainLayer | null = null;
  private selected = 0;
  /** 부재별 상태(셰이더 objects 와 같은 내용): 1 숨김 · 2 선택 · 4 강조. */
  private objState = new Uint32Array(1 << 20);
  /** 풀이 차서 못 올린 요청의 급한 정도: 이보다 덜 급한 요청은 카메라가 움직이거나 자리가 날 때까지 쉬고(같은 페이지를 다시 받는 것 방지). */
  private blockedPri = 0;
  /** 그리기 파이프라인: 단면이 꺼져 있을 때 / 켜져 있을 때(화소 버림이 있어 따로). */
  private pipes!: { plain: DrawPipes; clip: DrawPipes | null };
  private compositePipe!: GPURenderPipeline;
  private drawLayout!: GPUBindGroupLayout;
  private drawGroup!: GPUBindGroup;
  private makeDrawGroup: () => void = () => {};
  private compositeLayout!: GPUBindGroupLayout;
  /** 누른 곳의 깊이 읽기(회전 중심 = 누른 곳, 기존 화면과 같은 느낌). */
  private probePipe!: GPUComputePipeline;
  private probeBuf!: GPUBuffer;
  private probeOut!: GPUBuffer;
  private probeRead!: GPUBuffer;
  private probeGroup: GPUBindGroup | null = null;
  /** 깊이 읽기 요청(누른 곳 회전 중심·측정·영역 줌): 그림 한 장에 하나씩. */
  private probes: { x: number; y: number; done: (p: Vector3 | null) => void }[] = [];
  private probeBusy = false;
  /** 단면 평면(타일셋 좌표): dot(n, p) + d >= 0 인 쪽만 남는다. */
  private clip: { n: [number, number, number]; d: number }[] = [];
  private outlines = true;
  private flagsBuf!: GPUBuffer;
  /** 색 구분(부재별 rgba, a = 255 칠함) — 상태(숨김·선택·강조) 아래에 깔린다. */
  private paint: Uint8Array | null = null;
  private objWords = new Uint32Array(1 << 20);
  /** 분해: 부재 상자 중심(GPU · CPU — 측정 스냅도 벌어진 자리로) · 중심 · 배율. */
  private centreBuf!: GPUBuffer;
  private explode: { centres: Float32Array; at: [number, number, number]; factor: number } | null = null;
  private viewListeners = new Set<() => void>();
  /** 매 프레임 카메라 갱신 전(보행): true 를 돌려주면 다시 그린다. */
  private beforeFrame = new Set<(dt: number) => boolean | void>();
  private jumpListeners = new Set<() => void>();
  /** GPU 에 올린 페이지 수(늘기만 함) — 보행 충돌 색인이 더 고운 단계가 들어왔는지 보려고. */
  uploadSeq = 0;
  private frameListeners = new Set<() => void>();
  /** 화면 저장 요청: 다음 그림을 따로 받아 둔다(rgba). */
  private captureReq: ((img: { w: number; h: number; data: Uint8ClampedArray } | null) => void) | null = null;
  private capturePipe: GPURenderPipeline | null = null;
  /** GPU 덩어리 기록·색번호표의 사본(측정 스냅·광선이 「지금 그려진 덩어리」를 고르려고 — 형상은 그때 GPU 에서 읽는다). */
  private mirror: Uint32Array = new Uint32Array(0);
  private mirrorF: Float32Array = new Float32Array(0);
  /** 쪽마다 투명 덩어리의 칸(투명이 있는 쪽만). */
  private glass = new Map<number, number[]>();
  private attrMirror: Uint32Array = new Uint32Array(0);
  private compositeGroup: GPUBindGroup | null = null;
  private targets: { w: number; h: number; color: GPUTexture; colorR: GPUTexture; id: GPUTexture; idR: GPUTexture; depth: GPUTexture; colorF: GPUTexture; idF: GPUTexture } | null = null;
  /** 틈 메우기 단계(합성 전) — 그림·번호를 colorF·idF 로. */
  private fixPipe!: GPURenderPipeline;
  private fixGroup: GPUBindGroup | null = null;
  private crackFill = true;
  private tileData: Float32Array<ArrayBuffer> = new Float32Array(0);
  private planes: number[][] = [];
  private reading = false;
  /** GPU 가 아직 끝내지 못한 그림 수 — 2장을 넘으면 새로 그리지 않는다(느린 그래픽에서 입력 지연·밀림 방지). */
  private framesInFlight = 0;
  private lastStats = 0;
  private frameTimes: number[] = [];
  private lastFrameMs = 0;
  private openedAt = 0;
  private firstMs: number | null = null;
  private settledMs: number | null = null;
  private wholeMs: number | null = null;
  /** 카메라가 움직인 동안: 실제로 그린 장수와 흐른 시간. 움직임이 이어지는 사이의 시간만 센다. */
  private moved = { frames: 0, ms: 0, lastDraw: 0 };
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
    this.controls.addEventListener('update', () => { this.dirty = true; this.blockedPri = 0; this.asked = false; });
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
    // 항공사진(KTX2) 압축 형식과 단계별 시간 재기: 장치가 받는 것만.
    const features = (['texture-compression-bc', 'texture-compression-etc2', 'texture-compression-astc', 'timestamp-query'] as GPUFeatureName[]).filter((f) => adapter.features.has(f));
    const device = await adapter.requestDevice({
      requiredFeatures: features,
      requiredLimits: {
        maxStorageBufferBindingSize: Math.min(lim.maxStorageBufferBindingSize, 1024 * MB),
        maxBufferSize: Math.min(lim.maxBufferSize, 1024 * MB),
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
    const V = GPUShaderStage.VERTEX, F = GPUShaderStage.FRAGMENT;
    const B = (binding: number, visibility: number, type: GPUBufferBindingType): GPUBindGroupLayoutEntry => ({ binding, visibility, buffer: { type } });
    // 0(그림 공통 값)은 조각 단계도 읽는다(단면 버림).
    this.drawLayout = d.createBindGroupLayout({ entries: [B(0, V | F, 'uniform'), ...[1, 2, 3, 4, 5, 6].map((i) => B(i, V, 'read-only-storage'))] });
    this.compositeLayout = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: F, texture: { sampleType: 'float' } },
      { binding: 1, visibility: F, texture: { sampleType: 'float' } },
      { binding: 2, visibility: F, buffer: { type: 'uniform' } },
    ] });
    this.flagsBuf = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const module = d.createShaderModule({ code: DRAW_WGSL }), layout = d.createPipelineLayout({ bindGroupLayouts: [this.drawLayout] });
    const pipe = (clip: boolean, glass: boolean, cullMode: GPUCullMode): GPURenderPipelineDescriptor => ({
      layout,
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module, entryPoint: 'fs', constants: { CLIP: clip ? 1 : 0 },
        targets: [
          { format: 'rgba8unorm-srgb', blend: glass ? { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } } : undefined },
          { format: 'rgba8unorm' },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode, frontFace: 'ccw' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: !glass, depthCompare: 'greater' },
      multisample: { count: SAMPLES },
    });
    // 투명 부재: 뒷면 먼저, 앞면 나중(기존 화면 three 의 양면 투명과 같은 순서) — 한 번에 섞으면 안쪽 면이 위에 덮여 비어 보였다.
    this.pipes = { plain: { opaque: d.createRenderPipeline(pipe(false, false, 'none')), glassBack: d.createRenderPipeline(pipe(false, true, 'front')), glass: d.createRenderPipeline(pipe(false, true, 'back')) }, clip: null };
    void Promise.all([d.createRenderPipelineAsync(pipe(true, false, 'none')), d.createRenderPipelineAsync(pipe(true, true, 'front')), d.createRenderPipelineAsync(pipe(true, true, 'back'))])
      .then(([opaque, glassBack, glass]) => { this.pipes.clip = { opaque, glassBack, glass }; if (this.clip.length) this.dirty = true; }).catch(() => {});
    const fixModule = d.createShaderModule({ code: FIX_WGSL });
    this.fixPipe = d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.compositeLayout] }),
      vertex: { module: fixModule, entryPoint: 'vs' },
      fragment: { module: fixModule, entryPoint: 'fs', targets: [{ format: 'rgba8unorm-srgb' }, { format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list' },
    });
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
    this.countRead = d.createBuffer({ size: COUNTER_WORDS * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    if (d.features.has('timestamp-query')) {
      this.times = d.createQuerySet({ type: 'timestamp', count: 6 });
      this.timeBuf = d.createBuffer({ size: 48, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
      this.timeRead = d.createBuffer({ size: 48, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    }
  }

  /** 데이터 열기: 목록(index.json) → 전체 띄울 정밀도 정하기 → 가장 굵은 단계(roots.bin)부터. */
  async open(index: LabIndex, opts: LabOptions): Promise<void> {
    this.index = index;
    this.opts = opts;
    this.openedAt = performance.now();
    this.planPages(index);
    const room = defaultRoom(), limit = Math.min(this.device.limits.maxStorageBufferBindingSize, this.device.limits.maxBufferSize);
    // 전체 띄우기 몫 안에서, 그리고 버퍼 하나의 상한 안에서 가장 고운 정밀도.
    let budget = (opts.poolMB ?? room.whole) * MB;
    const near = room.near * MB;
    const sum = (plan: WholePlan) => plan.pages.reduce((a, q) => { const p = this.pages[q]; a.c += p.c; a.v += p.v; a.t += p.t; return a; }, { c: 0, v: 0, t: 0 });
    let plan = planWhole(this.pages, this.deps, this.rootPages, budget), size = sum(plan);
    while (size.v * VERTEX_WORDS * 4 > limit * 0.75 && budget > 8 * MB) { budget /= 2; plan = planWhole(this.pages, this.deps, this.rootPages, budget); size = sum(plan); }
    this.whole = plan;
    this.pinned = new Uint8Array(this.pages.length);
    for (const q of plan.pages) this.pinned[q] = 1;
    // 가까운 곳 몫은 모델 평균 비율로 나눈다(꼭짓점 55 · 삼각형 35 · 덩어리 8 · 색번호 2 %).
    const cap = (n: number, share: number, bytes: number) => Math.floor(Math.min(n + (near * share) / bytes, limit / bytes));
    const caps = [Math.ceil(cap(size.c, 0.08, CLUSTER_WORDS * 4) / 64) * 64, cap(size.v, 0.55, VERTEX_WORDS * 4), cap(size.t, 0.35, 4),
      cap((plan.pages.length + 1200) * 500, 0.02, ATTR_WORDS * 4), plan.pages.length + 2048];
    this.rooms = new Rooms(caps, [size.c, size.v, size.t, plan.pages.length * 300, plan.pages.length]);
    this.allocate(caps[0], caps[1], caps[2], caps[3], caps[4]);
    // 작업자
    const n = Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
    const tiles = tileTable(index.tiles);
    for (let i = 0; i < n; i++) {
      const w = opts.workerUrl ? new Worker(opts.workerUrl, { type: 'module' }) : new Worker(new URL('./pageWorker.ts', import.meta.url), { type: 'module' });
      w.postMessage({ kind: 'init', tiles });
      w.onmessage = (e: MessageEvent<WorkerReply>) => this.onReply(e.data);
      this.workers.push(w);
    }
    this.frameAll();
    // 가장 굵은 단계를 먼저 올린다 — 이것만으로 모델 전체의 모양이 보인다.
    await new Promise<void>((resolve, reject) => {
      this.rootWait = { left: new Set(this.rootPages), resolve, reject };
      const byFile = new Map<string, number[]>();
      for (const q of this.rootPages) { const f = this.pages[q].file; byFile.set(f, [...(byFile.get(f) ?? []), q]); }
      for (const list of byFile.values()) this.send(list, false);
    });
    if (this.disposed) return;
    this.dirty = true;
    // 지형(항공사진): 기존 화면과 같은 지형 파일.
    if (index.terrain?.length) {
      this.terrain = new TerrainLayer(this.device, this.frameBuf, SAMPLES);
      this.terrain.setup(index.terrain, opts.urlOf, (f) => this.cacheKey(f), opts.onError);
    }
    this.lastLoop = performance.now();
    this.raf = requestAnimationFrame(this.loop);
  }
  private rootWait: { left: Set<number>; resolve: () => void; reject: (e: Error) => void } | null = null;
  private cacheKey(file: string): string { return this.opts.cacheKeyOf?.(file) ?? `${this.opts.key}/${file}`; }

  /** 쪽 목록을 전역 번호로 편다: v2 = 블록마다(기댐이 전역 번호) · v1 = 타일마다(기댐이 타일 안 번호, 뿌리 = 타일마다 첫 쪽). */
  private planPages(index: LabIndex): void {
    const v2 = index.v >= 2 && !!index.nodes;
    const groups = v2 ? index.nodes!.map((n) => ({ file: n.file, pages: n.pages, base: n.base })) : index.tiles.map((t) => ({ file: t.file ?? '', pages: t.pages ?? [], base: undefined }));
    let at = 0;
    const numbered = v2 && groups.every((g) => Number.isInteger(g.base));
    groups.forEach((g, k) => {
      // v2: 빌더가 매긴 블록별 시작 번호(블록이 끝난 순서) — 기댐·바깥 쪽 번호가 이 번호라 그대로 써야 한다.
      const base = numbered ? g.base! : at;
      at += g.pages.length;
      g.pages.forEach((p, i) => {
        this.pages[base + i] = { ...p, file: p.file ?? g.file, base, tile: v2 ? -1 : k };
        this.deps[base + i] = v2 ? p.deps : p.deps.map((d) => base + d);
      });
      if (!v2) this.rootPages.push(base);
    });
    if (v2) this.rootPages = index.roots ?? [];
    const total = this.pages.length;
    this.state = new Uint8Array(total);
    this.needSeen = new Uint32Array(total);
    this.needPri = new Float64Array(total);
    this.residentBits = new Uint32Array(Math.ceil(total / 32) + 1);
  }

  private allocate(slotCap: number, vertCap: number, triCap: number, attrCap: number, pageCap: number): void {
    const d = this.device, S = GPUBufferUsage.STORAGE, C = GPUBufferUsage.COPY_DST, R = GPUBufferUsage.COPY_SRC, index = this.index!;
    this.frameBuf = d.createBuffer({ size: 512, usage: GPUBufferUsage.UNIFORM | C });
    this.clusterBuf = d.createBuffer({ size: slotCap * CLUSTER_WORDS * 4, usage: S | C });
    this.vertexBuf = d.createBuffer({ size: vertCap * VERTEX_WORDS * 4, usage: S | C | R });
    this.triangleBuf = d.createBuffer({ size: triCap * 4, usage: S | C | R });
    this.attrBuf = d.createBuffer({ size: attrCap * ATTR_WORDS * 4, usage: S | C });
    this.pageBuf = d.createBuffer({ size: pageCap * 64, usage: S | C });
    this.tileBuf = d.createBuffer({ size: Math.max(1, index.tiles.length) * 32, usage: S | C });
    this.residentBuf = d.createBuffer({ size: this.residentBits.byteLength, usage: S | C });
    this.roomMB = Math.round((slotCap * CLUSTER_WORDS * 4 + vertCap * VERTEX_WORDS * 4 + triCap * 4 + attrCap * ATTR_WORDS * 4) / MB);
    this.mirror = new Uint32Array(slotCap * CLUSTER_WORDS);
    this.mirrorF = new Float32Array(this.mirror.buffer);
    this.attrMirror = new Uint32Array(attrCap * ATTR_WORDS);
    this.objectBuf = d.createBuffer({ size: 4 * 1_048_576, usage: S | C });
    this.centreBuf = d.createBuffer({ size: 16, usage: S | C });
    this.tileData = new Float32Array(index.tiles.length * 8);
    index.tiles.forEach((t, k) => { this.tileData[k * 8 + 4] = t.s[0]; this.tileData[k * 8 + 5] = -t.s[2]; this.tileData[k * 8 + 6] = t.s[1]; });
    this.vis = new Visibility(d, { frame: this.frameBuf, clusters: this.clusterBuf, triangles: this.triangleBuf, resident: this.residentBuf, pages: this.pageBuf }, slotCap, pageCap, SAMPLES);
    this.makeDrawGroup = () => {
      this.drawGroup = d.createBindGroup({ layout: this.drawLayout, entries: [this.frameBuf, this.clusterBuf, this.vertexBuf, this.attrBuf, this.tileBuf, this.objectBuf, this.centreBuf]
        .map((buffer, binding) => ({ binding, resource: { buffer } })) });
    };
    this.makeDrawGroup();
  }

  /** 구조물 전체 상자(타일셋 좌표, 지형 제외), 열기 전이면 null. */
  structureBox(): Box3 | null {
    if (!this.rootPages.length) return null;
    const box = new Box3();
    for (const q of this.rootPages) { const b = this.pages[q].box; box.expandByPoint(new Vector3(b[0], b[1], b[2])); box.expandByPoint(new Vector3(b[3], b[4], b[5])); }
    return box;
  }

  /** 전체가 보이게(대각선 위에서). */
  frameAll(): void {
    const box = this.structureBox();
    if (!box) return;
    const c = box.getCenter(new Vector3()), size = box.getSize(new Vector3());
    const r = size.length() / 2;
    const dist = r / Math.sin((this.camera.fov * Math.PI) / 360) * 0.9;
    const dir = new Vector3(0.45, -0.75, 0.5).normalize();
    this.jumped();
    this.centreTarget();
    void this.controls.setLookAt(c.x + dir.x * dist, c.y + dir.y * dist, c.z + dir.z * dist, c.x, c.y, c.z, false);
    this.dirty = true;
  }

  /** 지금 움직임(감속)을 그 자리에서 멈춘다 — 움직이는 중에 회전 중심을 바꾸면 남은 움직임이 새 중심으로 돌아 화면이 튀었다. */
  private freeze(): void {
    const c = this.controls;
    const p = c.getPosition(new Vector3(), false), t = c.getTarget(new Vector3(), false), f = c.getFocalOffset(new Vector3(), false);
    void c.setLookAt(p.x, p.y, p.z, t.x, t.y, t.z, false);
    void c.setFocalOffset(f.x, f.y, f.z, false);
  }

  /**
   * 화면은 그대로 두고 회전 중심을 시선 축 위(지금 거리)로, 초점 이동 없이. 누른 곳 회전(초점 이동) 뒤 시점을 옮기면 카메라가
   * 저장한 자리에서 그 이동만큼 어긋났다(관측점·전체 맞춤·확대).
   */
  private centreTarget(): void {
    this.freeze();
    this.controls.update(0);
    this.camera.updateMatrixWorld();
    const eye = this.camera.position.clone(), dir = this.camera.getWorldDirection(new Vector3());
    const t = eye.clone().addScaledVector(dir, Math.max(this.controls.distance, this.controls.minDistance * 2));
    void this.controls.setFocalOffset(0, 0, 0, false);
    void this.controls.setLookAt(eye.x, eye.y, eye.z, t.x, t.y, t.z, false);
    this.controls.update(0);
  }

  // ───────────── 받기 ─────────────

  /** 한 파일에서 잇달아 있는 쪽들을 받게 한다. */
  private send(list: number[], back: boolean): void {
    if (!list.length) return;
    const file = this.pages[list[0]].file, id = this.nextJob++;
    for (const q of list) this.state[q] = 1;
    this.jobs.set(id, { pages: list, back, at: performance.now() });
    if (back) this.backJobs++; else this.urgentJobs++;
    const job: WorkerJob = { id, url: this.opts.urlOf(file), key: this.cacheKey(file), low: back,
      pages: list.map((q) => { const p = this.pages[q]; return { q, off: p.off, len: p.len, base: p.base, tile: p.tile }; }) };
    this.workers[this.nextWorker++ % this.workers.length].postMessage(job);
  }

  private onReply(r: WorkerReply): void {
    if (this.disposed) return;
    const job = this.jobs.get(r.id);
    if (r.page && r.q !== undefined) {
      this.failures = 0;
      this.fromCache = !!r.cached;
      this.loadedBytes += r.bytes ?? 0;
      this.arrived.set(r.q, { page: r.page, bytes: r.bytes ?? 0 });
      if (this.rootWait) this.placeArrived(Infinity);
      return;
    }
    if (!job) return;
    this.jobs.delete(r.id);
    if (job.back) this.backJobs--; else this.urgentJobs--;
    if (r.error) {
      for (const q of job.pages) if (this.state[q] === 1 && !this.arrived.has(q)) this.state[q] = 0;
      this.wholeCursor = 0;
      if (this.rootWait) { this.rootWait.reject(new Error(`첫 페이지를 받지 못했습니다: ${r.error}`)); this.rootWait = null; return; }
      // 끊겼다 이어질 수 있어 조금씩 늦춰 다시 받는다.
      this.retryAt = performance.now() + Math.min(30000, 500 * 2 ** this.failures++);
      if (this.failures === 4) this.opts.onError?.(`형상 파일을 받지 못하고 있습니다(${r.error}) — 다시 시도하는 중입니다.`);
    }
  }

  /** 받아 둔 쪽을 올린다: 먼저 있어야 할 쪽이 모두 올라온 것부터(겹쳐 그리지 않으려는 규칙), ms 만큼만. */
  private placeArrived(ms: number): void {
    if (!this.arrived.size) return;
    const t0 = performance.now();
    let again = true;
    while (again) {
      again = false;
      for (const [q, a] of this.arrived) {
        if (this.deps[q].some((d) => this.state[d] !== 2)) continue;
        this.arrived.delete(q);
        if (this.upload(q, a.page, a.bytes)) {
          again = true;
          if (this.rootWait?.left.delete(q) && !this.rootWait.left.size) { this.rootWait.resolve(); this.rootWait = null; }
        }
        if (performance.now() - t0 > ms) return;
      }
    }
  }

  /** 쪽 하나를 GPU 에 올린다(덩어리 기록의 위치를 풀 기준으로 고쳐 씀). */
  private upload(q: number, p: PackedPage, bytes: number): boolean {
    const always = !!this.pinned[q], pri = always ? Infinity : this.needPri[q], need = [p.clusterCount, p.vertexCount, p.triangleCount, p.attrCount, 1];
    let at = this.rooms.take(need, always);
    if (!at) { this.evict(0.6, pri); at = this.rooms.take(need, always); }
    if (!at) {
      this.state[q] = 0;
      // 자리가 없다: 이만큼 덜 급한 요청은 카메라가 움직이거나 자리가 날 때까지 쉰다. 늘 띄울 쪽이면(드묾) 조금 뒤 다시.
      if (!always) this.blockedPri = Math.max(this.blockedPri, pri); else { this.wholeCursor = 0; this.retryAt = performance.now() + 2000; }
      return false;
    }
    const [c0, v0, t0, a0, slot] = at, u = p.clusters, w = this.device.queue;
    const glass: number[] = [];
    for (let k = 0, o = 0; k < p.clusterCount; k++, o += CLUSTER_WORDS) {
      u[o + 15] += v0; u[o + 16] += t0; u[o + 18] += a0;
      if (((u[o + 17] >>> 27) & 1) && ((u[o + 17] >>> 19) & 0xff)) glass.push(c0 + k);
    }
    if (glass.length) this.glass.set(q, glass);
    w.writeBuffer(this.clusterBuf, c0 * CLUSTER_WORDS * 4, u);
    this.mirror.set(u, c0 * CLUSTER_WORDS);
    w.writeBuffer(this.vertexBuf, v0 * VERTEX_WORDS * 4, p.vertices);
    w.writeBuffer(this.triangleBuf, t0 * 4, p.triangles);
    w.writeBuffer(this.attrBuf, a0 * ATTR_WORDS * 4, p.attrs);
    this.attrMirror.set(p.attrs, a0 * ATTR_WORDS);
    this.vis.clearSeen(c0, p.clusterCount);
    this.writeSlot(slot, this.pages[q].box, c0, p.clusterCount, p.parentBound);
    this.pageHigh = Math.max(this.pageHigh, slot + 1);
    this.residents.set(q, { global: q, c0, cn: p.clusterCount, slot, at, need,
      fine: p.fine, finePage: p.finePage, bound: p.fineBound, loose: p.finePage.some((n) => !this.pinned[n]), dependents: 0, lastWanted: performance.now(), bytes, pri: 0 });
    this.state[q] = 2;
    this.setBit(q, true);
    for (const dep of this.deps[q]) { const r = this.residents.get(dep); if (r) r.dependents++; }
    if (this.pinned[q]) this.wholeDone++;
    this.uploadSeq++;
    this.dirty = true;
    return true;
  }

  /** 쪽 칸(PAGES 셰이더의 Page): 상자 · 덩어리 시작과 수 · 부모 단계 구와 오차. 수 0 = 빈 칸. */
  private writeSlot(slot: number, box: ArrayLike<number>, start: number, count: number, parent: ArrayLike<number>): void {
    const b = new ArrayBuffer(64), f = new Float32Array(b), u = new Uint32Array(b);
    f.set([box[0], box[1], box[2]], 0); u[3] = start; f.set([box[3], box[4], box[5]], 4); u[7] = count;
    f.set([parent[0], parent[1], parent[2], parent[3], parent[4]], 8);
    this.device.queue.writeBuffer(this.pageBuf, slot * 64, b);
  }

  private setBit(global: number, on: boolean): void {
    const w = global >>> 5;
    if (on) this.residentBits[w] |= 1 << (global & 31); else this.residentBits[w] &= ~(1 << (global & 31));
    this.device.queue.writeBuffer(this.residentBuf, w * 4, this.residentBits, w, 1);
  }

  /**
   * 가까운 곳 몫을 비운다(늘 띄워 두는 쪽은 절대 내리지 않는다): 이번 화면에 필요 없는 것을 오래된 순으로, 그래도 모자라면(forPri > 0:
   * 들어올 쪽의 급한 정도) 지금 화면에 쓰이지만 그보다 덜 급한 것을 덜 급한 순으로. target = 가까운 곳 몫이 이 비율 아래가 될 때까지.
   */
  private evict(target: number, forPri = 0): void {
    if (this.rooms.near < target) return;
    const now = performance.now();
    const free = [...this.residents.values()].filter((r) => !this.pinned[r.global] && r.dependents === 0);
    const stale = free.filter((r) => now - r.lastWanted > 500).sort((a, b) => a.lastWanted - b.lastWanted);
    let freed = 0;
    for (const r of stale) { if (this.rooms.near < target) break; this.drop(r); freed++; }
    // 필요 없던 것을 내려 자리가 났으면 쉬던 요청을 다시 받는다(덜 급한 것을 밀어낸 경우는 그대로 — 서로 밀어내기 방지).
    if (freed) this.blockedPri = 0;
    if (this.rooms.near >= target && forPri > 0) {
      // 방금 고를 때 쓰이지 않은 것부터, 그다음 덜 급한 것부터.
      const last = this.scheduledAt, used = (r: Resident) => (r.lastWanted >= last ? 1 : 0);
      const less = free.filter((r) => now - r.lastWanted <= 500 && (!used(r) || r.pri < forPri)).sort((a, b) => used(a) - used(b) || a.pri - b.pri);
      for (const r of less) { if (this.rooms.near < target) break; this.drop(r); }
    }
  }

  private drop(r: Resident): void {
    this.writeSlot(r.slot, [0, 0, 0, 0, 0, 0], 0, 0, [0, 0, 0, 0, 0]);
    // 사본에서는 삼각형 수를 0 으로(측정·보행이 옛 덩어리를 고르지 않게).
    for (let k = 0; k < r.cn; k++) this.mirror[(r.c0 + k) * CLUSTER_WORDS + 17] = 0;
    this.rooms.give(r.at, r.need, !!this.pinned[r.global]);
    this.residents.delete(r.global);
    this.glass.delete(r.global);
    this.state[r.global] = 0;
    this.setBit(r.global, false);
    for (const dep of this.deps[r.global]) { const res = this.residents.get(dep); if (res) res.dependents--; }
    this.dirty = true;
  }

  private projErr(x: number, y: number, z: number, r: number, e: number, pxPerUnit: number): number {
    const p = this.camera.position;
    const d = Math.max(Math.hypot(x - p.x, y - p.y, z - p.z) - r, 0.05);
    return (e * pxPerUnit) / d;
  }

  /** 구가 지금 화면에 걸치는가(카메라 기준 평면은 draw 가 정해 둔다). */
  private onScreen(x: number, y: number, z: number, r: number): boolean {
    const c = this.camera.position, dx = x - c.x, dy = y - c.y, dz = z - c.z;
    for (const p of this.planes) if (p[0] * dx + p[1] * dy + p[2] * dz + p[3] < -r) return false;
    return true;
  }

  /**
   * 무엇을 받을지: ① 지금 화면을 1화소까지 곱게 하는 데 필요한 쪽(화면 오차가 큰 것부터) ② 전체 띄우기의 남은 쪽(굵은 단계부터)
   * ③ 다 뜬 뒤에는 화면 밖이지만 가까운 곳(고개를 돌리면 바로 보이게).
   */
  private schedule(pxPerUnit: number): void {
    const now = performance.now(), tau = this.tau, stamp = ++this.needStamp;
    this.scheduledAt = now;
    const want: number[] = [];
    const need = (q: number, pri: number, depth: number): void => {
      // 한 번 고르는 동안 같은 쪽은 (더 급할 때만) 다시 본다 — 다시 보면 기하급수로 늘어 화면이 멈췄다.
      const first = this.needSeen[q] !== stamp;
      if (!first && this.needPri[q] >= pri) return;
      this.needSeen[q] = stamp; this.needPri[q] = pri;
      if (this.state[q] === 2) {
        const r = this.residents.get(q)!;
        if (r.lastWanted !== now) r.pri = 0;
        r.lastWanted = now; r.pri = Math.max(r.pri, pri);
        return;
      }
      if (depth > 64) return;
      // 먼저 있어야 할 쪽(이 쪽의 묶음이 줄어 만든 더 굵은 덩어리가 든 쪽)도 함께 받는다 — 올리는 순서는 placeArrived 가 지킨다.
      for (const g of this.deps[q]) need(g, pri, depth + 1);
      if (first) want.push(q);
    };
    const all = !this.pagesReady;
    for (const r of this.residents.values()) {
      const b = r.bound;
      if (!all && !r.loose) continue;
      if (!(b[3] >= 0) || this.projErr(b[0], b[1], b[2], b[3], b[4], pxPerUnit) <= tau) continue;
      const f = r.fine;
      for (let i = 0, o = 0; i < r.finePage.length; i++, o += 5) {
        const pri = this.projErr(f[o], f[o + 1], f[o + 2], f[o + 3], f[o + 4], pxPerUnit);
        if (pri > tau) need(r.finePage[i], this.onScreen(f[o], f[o + 1], f[o + 2], f[o + 3]) ? pri + ON_SCREEN : pri, 0);
      }
    }
    // 곧 볼 것 같은 곳(고른 부재 등): 그곳에 화면을 맞췄다고 치고 같은 규칙으로 — 누르는 순간 이미 와 있게.
    for (const s of this.soon) for (const r of this.residents.values()) {
      if (!all && !r.loose) continue;
      const b = r.bound;
      if (!(b[3] >= 0) || Math.hypot(b[0] - s.x, b[1] - s.y, b[2] - s.z) > b[3] + s.r || (b[4] * pxPerUnit) / s.near <= tau) continue;
      const f = r.fine;
      for (let i = 0, o = 0; i < r.finePage.length; i++, o += 5) {
        const pri = (f[o + 4] * pxPerUnit) / s.near;
        if (pri > tau && Math.hypot(f[o] - s.x, f[o + 1] - s.y, f[o + 2] - s.z) <= f[o + 3] + s.r) need(r.finePage[i], Math.min(pri, 1e5) + SOON, 0);
      }
    }
    // 기대는 쪽이 자리가 없어 못 올라와 함께 묶인 것은 버린다(다시 필요하면 저장소에서 바로 다시 읽는다).
    for (const q of this.arrived.keys()) if (!this.pinned[q] && this.needSeen[q] !== stamp && this.deps[q].some((d) => this.state[d] === 0)) { this.arrived.delete(q); this.state[q] = 0; }
    this.asked = true;
    this.urgentOpen = want.reduce((n, q) => n + (this.needPri[q] >= ON_SCREEN && this.needPri[q] > this.blockedPri ? 1 : 0), 0);
    if (now < this.retryAt) return;
    const missing = (q: number) => this.state[q] === 0;
    const open = want.filter((q) => missing(q) && this.needPri[q] > this.blockedPri).sort((a, b) => this.needPri[b] - this.needPri[a] || a - b);
    /** 급한 쪽 하나와, 파일에서 바로 이어진 급한 쪽들을 한 번에. */
    const together = (q: number, wanted: (n: number) => boolean): number[] => {
      const run = [q];
      let bytes = this.pages[q].len;
      const add = (n: number, end: number, front: boolean) => {
        const p = this.pages[n], e = this.pages[end];
        if (!p || !missing(n) || !wanted(n) || p.file !== e.file || (front ? p.off + p.len !== e.off : e.off + e.len !== p.off) || bytes + p.len > URGENT_BYTES) return false;
        if (front) run.unshift(n); else run.push(n);
        bytes += p.len;
        return true;
      };
      while (add(run[run.length - 1] + 1, run[run.length - 1], false)) { /* 뒤로 */ }
      while (add(run[0] - 1, run[0], true)) { /* 앞으로 */ }
      return run;
    };
    const ask = (from: number, limit: number) => {
      for (const q of open) {
        if (this.urgentJobs >= limit) return;
        if (this.needPri[q] < from || !missing(q)) continue;
        this.send(together(q, (n) => this.needSeen[n] === stamp && this.needPri[n] >= from), false);
      }
    };
    ask(ON_SCREEN, URGENT_JOBS);
    ask(SOON, BACK_JOBS);
    // 지형은 모두 합쳐도 작다(수십 MB) — 화면에 필요한 것이 오면 바로 나머지 조각까지. 어디로 가든 항공사진이 늦게 바뀌지 않게.
    if (this.terrain?.shown && !this.terrain.missing && this.urgentOpen === 0) this.terrain.fillRest(() => { this.dirty = true; });
    if (this.wholeDone < this.whole.pages.length) {
      if (this.urgentOpen > 0 && !this.fromCache) return; // 화면부터
      while (this.backJobs < (this.fromCache ? BACK_JOBS_CACHED : BACK_JOBS)) {
        const { run, next } = nextRun(this.pages, this.whole.pages, missing, this.wholeCursor, BACK_BYTES);
        this.wholeCursor = next;
        if (!run.length) break;
        this.send(run, true);
      }
    } else {
      ask(0, BACK_JOBS);
    }
  }

  private ensureTargets(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr)), h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.targets && this.targets.w === w && this.targets.h === h) return;
    this.targets?.color.destroy(); this.targets?.colorR.destroy(); this.targets?.id.destroy(); this.targets?.idR.destroy(); this.targets?.depth.destroy();
    this.targets?.colorF.destroy(); this.targets?.idF.destroy();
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
      colorF: tex('rgba8unorm-srgb', 1, A | T), idF: tex('rgba8unorm', 1, A | T),
    };
    this.vis.setDepth(this.targets.depth);
    this.probeGroup = d.createBindGroup({ layout: this.probePipe.getBindGroupLayout(0), entries: [
      { binding: 0, resource: this.targets.depth.createView() }, { binding: 1, resource: { buffer: this.probeBuf } }, { binding: 2, resource: { buffer: this.probeOut } },
    ] });
    this.fixGroup = d.createBindGroup({ layout: this.compositeLayout, entries: [
      { binding: 0, resource: this.targets.colorR.createView() }, { binding: 1, resource: this.targets.idR.createView() },
      { binding: 2, resource: { buffer: this.flagsBuf } },
    ] });
    this.compositeGroup = d.createBindGroup({ layout: this.compositeLayout, entries: [
      { binding: 0, resource: this.targets.colorF.createView() }, { binding: 1, resource: this.targets.idF.createView() },
      { binding: 2, resource: { buffer: this.flagsBuf } },
    ] });
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  private get pxPerUnit(): number { return (this.targets?.h ?? 1) / 2 / Math.tan((this.camera.fov * Math.PI) / 360); }

  private loop = (now: number): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const dt = (now - this.lastLoop) / 1000;
    this.lastLoop = now;
    for (const l of this.beforeFrame) if (l(dt)) this.dirty = true;
    const moving = this.controls.update(Math.min(dt, 0.1));
    if (moving) this.dirty = true; else this.moved.lastDraw = 0;
    this.ensureTargets();
    this.placeArrived(UPLOAD_MS);
    if ((now - this.lastTick > 60 || (!this.asked && now - this.lastTick > 30)) && (this.dirty || !this.asked || this.jobs.size > 0 || this.arrived.size > 0 || this.urgentOpen > 0 || this.wholeDone < this.whole.pages.length || now - this.lastTick > 500)) {
      this.lastTick = now;
      this.aim();
      this.schedule(this.pxPerUnit);
      this.evict(0.92);
    }
    if (this.dirty && this.framesInFlight < 2) {
      this.dirty = false;
      this.draw(this.pxPerUnit);
      // 움직이는 동안 실제로 그린 그림만 센다(예전엔 화면 갱신마다 세어, 밀려서 못 그린 것까지 들어갔다).
      if (moving) { if (this.moved.lastDraw) { this.moved.frames++; this.moved.ms += now - this.moved.lastDraw; } this.moved.lastDraw = now; }
      this.framesInFlight++;
      this.device.queue.onSubmittedWorkDone().then(() => { this.framesInFlight--; }, () => { this.framesInFlight = 0; });
    }
    if (now - this.lastStats > 500) { this.lastStats = now; this.opts.onStats?.(this.stats()); }
    if (this.firstMs === null && this.counts.clusters > 0) this.firstMs = Math.round(now - this.openedAt);
    if (this.firstMs !== null && this.settledMs === null && this.crisp && now - this.openedAt > 500) this.settledMs = Math.round(now - this.openedAt);
    if (this.wholeMs === null && this.wholeReady) this.wholeMs = Math.round(now - this.openedAt);
  };

  /** 지금 카메라의 보기 행렬(회전만) × reversed-Z 무한 원근과 화면 밖 평면(카메라 기준). */
  private aim(): Matrix4 {
    const cam = this.camera;
    cam.updateMatrixWorld();
    const view = cam.matrixWorldInverse.clone();
    view.elements[12] = view.elements[13] = view.elements[14] = 0;
    const fy = 1 / Math.tan((cam.fov * Math.PI) / 360);
    const vp = new Matrix4().set(fy / cam.aspect, 0, 0, 0, 0, fy, 0, 0, 0, 0, 0, NEAR, 0, 0, -1, 0).multiply(view);
    const m = vp.elements, row = (i: number) => [m[i], m[4 + i], m[8 + i], m[12 + i]];
    const r0 = row(0), r1 = row(1), r2 = row(2), r3 = row(3);
    this.planes = [r3.map((v, i) => v + r0[i]), r3.map((v, i) => v - r0[i]), r3.map((v, i) => v + r1[i]), r3.map((v, i) => v - r1[i]), r3.map((v, i) => v - r2[i])]
      .map((p) => { const l = Math.hypot(p[0], p[1], p[2]) || 1; return p.map((v) => v / l); });
    return vp;
  }

  /** 지금 그릴 투명 덩어리(EARLY 셰이더와 같은 규칙) — 먼 것부터. */
  private glassNow(pxPerUnit: number): (readonly [number, number])[] {
    const M = this.mirror, f = this.mirrorF, bits = this.residentBits, tau = this.tau, c = this.camera.position;
    const out: [number, number, number][] = [];
    for (const list of this.glass.values()) for (const s of list) {
      const b = s * CLUSTER_WORDS;
      if (this.projErr(f[b + 9], f[b + 10], f[b + 11], f[b + 12], f[b + 13], pxPerUnit) <= tau) continue;
      const rp = M[b + 14];
      if (rp !== NO_PAGE && ((bits[rp >>> 5] >>> (rp & 31)) & 1) && this.projErr(f[b + 4], f[b + 5], f[b + 6], f[b + 7], f[b + 8], pxPerUnit) > tau) continue;
      const x = f[b], y = f[b + 1], z = f[b + 2], r = f[b + 3];
      if (!this.explode && (!this.onScreen(x, y, z, r) || this.clip.some((p) => p.n[0] * x + p.n[1] * y + p.n[2] * z + p.d < -r))) continue;
      out.push([s, (M[b + 17] >>> 19) & 0xff, Math.hypot(x - c.x, y - c.y, z - c.z)]);
    }
    out.sort((a, b) => b[2] - a[2] || a[0] - b[0]);
    return out as unknown as [number, number][];
  }

  private draw(pxPerUnit: number): void {
    const d = this.device, t = this.targets!, cam = this.camera, vis = this.vis;
    const t0 = performance.now();
    vis.fit(this.counts);
    const vp = this.aim(), planes = this.planes, cx = cam.position.x, cy = cam.position.y, cz = cam.position.z;
    vis.begin(this.glassNow(pxPerUnit)); // 번호 칸이 늘 수 있어 공통 값보다 먼저
    const buf = new ArrayBuffer(512), fv = new Float32Array(buf), uv = new Uint32Array(buf);
    fv.set(vp.elements, 0);
    fv.set([cx, cy, cz, pxPerUnit], 16);
    fv.set([this.tau, NEAR, t.w, t.h], 20);
    planes.forEach((p, i) => fv.set(p, 24 + i * 4));
    uv.set([this.pageHigh, LIST_SIZE, this.occlusion && !this.explode ? 1 : 0, vis.opaqueCap], 44);
    // 단면: 카메라 기준으로 옮긴 평면(배정밀도로 계산해 float32 로)
    this.clip.forEach((c, i) => fv.set([c.n[0], c.n[1], c.n[2], c.d + c.n[0] * cx + c.n[1] * cy + c.n[2] * cz], 48 + i * 4));
    uv.set([this.clip.length, vis.glassCap, vis.levels], 72);
    if (this.explode) fv.set([...this.explode.at, this.explode.factor], 76);
    d.queue.writeBuffer(this.frameBuf, 0, buf);
    d.queue.writeBuffer(this.flagsBuf, 0, new Uint32Array([this.outlines ? 0 : 1, this.crackFill ? 1 : 0, 0, 0]));
    // 타일 → 카메라 기준 이동(배정밀도로 빼서 float32 로)
    this.index!.tiles.forEach((tile, k) => {
      this.tileData[k * 8] = tile.t[0] - cx;
      this.tileData[k * 8 + 1] = -tile.t[2] - cy;
      this.tileData[k * 8 + 2] = tile.t[1] - cz;
    });
    d.queue.writeBuffer(this.tileBuf, 0, this.tileData);
    // 누른 곳 깊이 읽기를 기다리는 중이면 이번 그림의 깊이를 남겨 둔다.
    const probe = !this.probeBusy && this.probes.length ? this.probes.shift()! : null;
    if (probe) { d.queue.writeBuffer(this.probeBuf, 0, new Uint32Array([Math.min(probe.x, t.w - 1), Math.min(probe.y, t.h - 1), 0, 0])); }
    const vpInv = probe ? vp.clone().invert() : null;
    const enc = d.createCommandEncoder();
    const time = this.times && !this.reading ? this.times : null;
    const stamp = (begin: number | undefined, end: number) => (time ? { timestampWrites: { querySet: time, ...(begin !== undefined ? { beginningOfPassWriteIndex: begin } : {}), endOfPassWriteIndex: end } } : {});
    const pipes = this.clip.length && this.pipes.clip ? this.pipes.clip : this.pipes.plain;
    // ①② 고르기 → 지난 그림에서 보인 것
    const early = enc.beginComputePass(stamp(0, 1));
    vis.encodeEarly(early, this.pageHigh);
    early.end();
    // 먼저 그리기(지형도 — 땅속을 가리는 가장 큰 가림막)
    const one = enc.beginRenderPass({
      colorAttachments: [
        { view: t.color.createView(), clearValue: CLEAR, loadOp: 'clear', storeOp: 'store' },
        { view: t.id.createView(), clearValue: CLEAR, loadOp: 'clear', storeOp: 'store' },
      ],
      depthStencilAttachment: { view: t.depth.createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
      ...stamp(undefined, 2),
    });
    one.setPipeline(pipes.opaque);
    one.setBindGroup(0, this.drawGroup);
    one.setIndexBuffer(vis.indices, 'uint32');
    one.drawIndexedIndirect(vis.args, DRAW_AT.early);
    this.terrain?.draw(one, cam.position, planes, pxPerUnit, this.tau, NEAR, this.clip.length > 0, () => { this.dirty = true; });
    one.end();
    // ③ 그 깊이에 나머지를 대 보고
    const late = enc.beginComputePass(stamp(undefined, 3));
    vis.encodeLate(late);
    late.end();
    // 새로 드러난 것을 같은 그림에 마저
    const two = enc.beginRenderPass({
      colorAttachments: [
        { view: t.color.createView(), resolveTarget: t.colorR.createView(), loadOp: 'load', storeOp: 'discard' },
        { view: t.id.createView(), resolveTarget: t.idR.createView(), loadOp: 'load', storeOp: 'discard' },
      ],
      depthStencilAttachment: { view: t.depth.createView(), depthLoadOp: 'load', depthStoreOp: probe ? 'store' : 'discard' },
      ...stamp(undefined, 4),
    });
    two.setBindGroup(0, this.drawGroup);
    two.setIndexBuffer(vis.indices, 'uint32');
    two.setPipeline(pipes.opaque);
    two.drawIndexedIndirect(vis.args, DRAW_AT.late);
    two.setPipeline(pipes.glassBack);
    two.drawIndexedIndirect(vis.args, DRAW_AT.glass);
    two.setPipeline(pipes.glass);
    two.drawIndexedIndirect(vis.args, DRAW_AT.glass);
    two.end();
    // 틈 메우기(꺼져 있으면 그대로 옮김) → 합성은 그 결과로(외곽선도 메운 번호로)
    const fp = enc.beginRenderPass({ colorAttachments: [
      { view: t.colorF.createView(), loadOp: 'clear', storeOp: 'store', clearValue: CLEAR },
      { view: t.idF.createView(), loadOp: 'clear', storeOp: 'store', clearValue: CLEAR },
    ] });
    fp.setPipeline(this.fixPipe);
    fp.setBindGroup(0, this.fixGroup!);
    fp.draw(3);
    fp.end();
    const target = this.offTex ? this.offTex.createView() : this.context.getCurrentTexture().createView();
    const out = enc.beginRenderPass({ colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store', clearValue: CLEAR }], ...stamp(undefined, 5) });
    out.setPipeline(this.compositePipe);
    out.setBindGroup(0, this.compositeGroup!);
    out.draw(3);
    out.end();
    // 화면 저장: 같은 그림을 rgba 그림에 한 번 더 옮겨 읽는다(캔버스 형식과 상관없이).
    const capture = this.captureReq;
    let capTex: GPUTexture | null = null, capBuf: GPUBuffer | null = null, capRow = 0;
    if (capture) {
      this.captureReq = null;
      this.capturePipe ??= d.createRenderPipeline({
        layout: d.createPipelineLayout({ bindGroupLayouts: [this.compositeLayout] }),
        vertex: { module: d.createShaderModule({ code: COMPOSITE_WGSL }), entryPoint: 'vs' },
        fragment: { module: d.createShaderModule({ code: COMPOSITE_WGSL }), entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
        primitive: { topology: 'triangle-list' },
      });
      capTex = d.createTexture({ size: [t.w, t.h], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      const cpass = enc.beginRenderPass({ colorAttachments: [{ view: capTex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: CLEAR }] });
      cpass.setPipeline(this.capturePipe);
      cpass.setBindGroup(0, this.compositeGroup!);
      cpass.draw(3);
      cpass.end();
      capRow = Math.ceil((t.w * 4) / 256) * 256;
      capBuf = d.createBuffer({ size: capRow * t.h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      enc.copyTextureToBuffer({ texture: capTex }, { buffer: capBuf, bytesPerRow: capRow }, [t.w, t.h]);
    }
    if (probe && this.probeGroup) {
      const pp = enc.beginComputePass();
      pp.setPipeline(this.probePipe);
      pp.setBindGroup(0, this.probeGroup);
      pp.dispatchWorkgroups(1);
      pp.end();
      enc.copyBufferToBuffer(this.probeOut, 0, this.probeRead, 0, 16);
    }
    const read = !this.reading;
    if (read) {
      enc.copyBufferToBuffer(vis.counters, 0, this.countRead, 0, COUNTER_WORDS * 4);
      if (time) { enc.resolveQuerySet(time, 0, 6, this.timeBuf!, 0); enc.copyBufferToBuffer(this.timeBuf!, 0, this.timeRead!, 0, 48); }
    }
    d.queue.submit([enc.finish()]);
    if (read) this.readBack(!!time);
    if (capture && capBuf && capTex) {
      const w = t.w, h = t.h, row = capRow, cb = capBuf, ct = capTex;
      void cb.mapAsync(GPUMapMode.READ).then(() => {
        const src = new Uint8Array(cb.getMappedRange()), data = new Uint8ClampedArray(w * h * 4);
        for (let y = 0; y < h; y++) data.set(src.subarray(y * row, y * row + w * 4), y * w * 4);
        cb.unmap(); cb.destroy(); ct.destroy();
        capture({ w, h, data });
      }).catch(() => { cb.destroy(); ct.destroy(); capture(null); });
    }
    for (const l of this.viewListeners) l();
    for (const l of this.frameListeners) l();
    if (probe && vpInv) {
      this.probeBusy = true;
      const camAt = cam.position.clone(), w = t.w, h = t.h;
      void this.probeRead.mapAsync(GPUMapMode.READ).then(() => {
        const depth = new Float32Array(this.probeRead.getMappedRange().slice(0, 4))[0];
        this.probeRead.unmap();
        this.probeBusy = false;
        if (this.probes.length) this.dirty = true;
        if (!(depth > 0)) { probe.done(null); return; }
        // 화면 좌표·깊이(reversed-Z) → 카메라 기준 위치 → 절대 위치
        const ndc = new Vector4(((probe.x + 0.5) / w) * 2 - 1, 1 - ((probe.y + 0.5) / h) * 2, depth, 1).applyMatrix4(vpInv);
        probe.done(new Vector3(ndc.x / ndc.w + camAt.x, ndc.y / ndc.w + camAt.y, ndc.z / ndc.w + camAt.z));
      }).catch(() => { this.probeBusy = false; if (this.probes.length) this.dirty = true; probe.done(null); });
    }
    this.lastFrameMs = performance.now() - t0;
    const now = performance.now();
    this.frameTimes.push(now);
    while (this.frameTimes.length && now - this.frameTimes[0] > 1000) this.frameTimes.shift();
  }

  /** 이 그림의 셈(그린 덩어리·삼각형·번호 칸)과 단계별 시간을 읽어 온다 — 읽는 동안 그린 그림은 건너뛴다. */
  private readBack(timed: boolean): void {
    this.reading = true;
    const wait: Promise<unknown>[] = [this.countRead.mapAsync(GPUMapMode.READ)];
    if (timed) wait.push(this.timeRead!.mapAsync(GPUMapMode.READ));
    void Promise.all(wait).then(() => {
      this.counts = readCounters(new Uint32Array(this.countRead.getMappedRange().slice(0)));
      this.countRead.unmap();
      if (timed) {
        const t = new BigUint64Array(this.timeRead!.getMappedRange().slice(0));
        this.timeRead!.unmap();
        const ms = (a: number, b: number) => { const v = Number(t[b] - t[a]) / 1e6; return v >= 0 && v < 5000 ? +v.toFixed(2) : NaN; };
        const g = { pick: ms(0, 1), first: ms(1, 2), hidden: ms(2, 3), second: ms(3, 4), finish: ms(4, 5), total: ms(0, 5) };
        // 기기가 시계를 되돌리는 일이 드물게 있다 — 그런 그림은 버린다.
        if (Object.values(g).every(Number.isFinite)) { this.gpuMs = g; for (const l of this.timeListeners) l(g); }
      }
      this.countSeq++;
      this.reading = false;
      // 번호 칸이 모자라 빠뜨린 것이 있으면 칸을 늘려 바로 다시.
      if (this.counts.over) this.dirty = true;
    }).catch(() => { this.reading = false; });
  }
  private countSeq = 0;
  private timeListeners = new Set<(t: GpuTimes) => void>();
  /** 그림마다의 GPU 시간(지원하는 기기만) — 성능 재기용. */
  onGpuTime(listener: (t: GpuTimes) => void): () => void {
    this.timeListeners.add(listener);
    return () => { this.timeListeners.delete(listener); };
  }

  stats(): LabStats {
    const c = this.counts;
    return {
      fps: this.frameTimes.length, clusters: c.clusters, triangles: Math.round(c.triangles), resident: this.residents.size,
      requests: this.jobs.size + this.arrived.size + (this.terrain?.missing ?? 0), loadedMB: Math.round(this.loadedBytes / MB), poolPct: Math.round((this.rooms?.near ?? 0) * 100), gpu: this.gpuName,
      frameMs: +this.lastFrameMs.toFixed(1), tau: this.tau, firstMs: this.firstMs, settledMs: this.settledMs,
      moveFps: this.moved.ms > 0 ? +(this.moved.frames / (this.moved.ms / 1000)).toFixed(1) : 0, moveFrames: this.moved.frames,
      terrainTriangles: Math.round(this.terrain?.drawnTriangles ?? 0), terrainTiles: this.terrain?.count ?? 0,
      drawW: this.targets?.w ?? 0, drawH: this.targets?.h ?? 0,
      wholeDone: this.wholeDone + (this.terrain?.shown ? this.terrain.settled : 0), wholeTotal: this.whole.pages.length + (this.terrain?.shown ? this.terrain.total : 0), wholeError: this.whole.error, wholeMs: this.wholeMs,
      candidates: c.candidates, gpuMs: this.gpuMs, poolMB: this.roomMB,
    };
  }

  /** 지금 시점에서 화면이 다 곱게 떴는가(1화소 기준으로 더 받을 것이 화면 안에 없음). */
  get crisp(): boolean { return this.asked && this.urgentOpen === 0 && (this.terrain?.missing ?? 0) === 0; }
  /** 구조물 쪽이 모두 떴는가. */
  private get pagesReady(): boolean { return this.whole.pages.length > 0 && this.wholeDone >= this.whole.pages.length; }
  /** 모델 전체(지형까지)가 메모리에 떴는가. */
  get wholeReady(): boolean { return this.pagesReady && (!this.terrain?.shown || this.terrain.ready); }

  setTau(px: number): void { this.tau = Math.max(0.25, px); this.dirty = true; }

  /** 가림 제외 끄기(점검용 — 켠 그림과 똑같은지 보려고). */
  setOcclusion(on: boolean): void { this.occlusion = on; this.dirty = true; }

  /** 측정용: GPU 가 밀린 그림을 다 끝낸 뒤 한 장 더 그려, 그 그림의 수치(덩어리·삼각형)를 돌려준다. */
  async measure(): Promise<LabStats> {
    const t0 = performance.now(), pause = () => new Promise((r) => setTimeout(r, 8));
    await this.device.queue.onSubmittedWorkDone();
    while (this.reading && performance.now() - t0 < 10000) await pause();
    const seq = this.countSeq;
    this.dirty = true;
    while (this.countSeq === seq && performance.now() - t0 < 30000) await pause();
    await this.device.queue.onSubmittedWorkDone();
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
    this.probes.push({ x, y, done: (p) => { if (p && !this.disposed) { this.freeze(); this.controls.setOrbitPoint(p.x, p.y, p.z); this.controls.update(0); } } });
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
    this.writeStates();
  }

  /** 색 구분: 부재별 rgba(a = 255 칠함), null = 모델 색. 숨김·선택·강조가 위. */
  setPaint(paint: Uint8Array | null): void {
    this.paint = paint;
    this.writeStates();
  }

  private writeStates(): void {
    const st = this.objState, out = this.objWords, pt = this.paint, N = out.length;
    if (!pt) out.set(st);
    else {
      const n = Math.min(N, pt.length >> 2);
      for (let id = 0; id < N; id++) {
        const o = id * 4;
        out[id] = id < n && pt[o + 3] === 255 ? (st[id] | 8 | (pt[o] << 24) | (pt[o + 1] << 16) | (pt[o + 2] << 8)) >>> 0 : st[id];
      }
    }
    if (this.device && this.objectBuf) this.device.queue.writeBuffer(this.objectBuf, 0, out);
    this.dirty = true;
  }

  /** 타일셋 좌표 상자 [minX, minY, minZ, maxX, maxY, maxZ] 가 화면에 꽉 차게(감싸는 구에 맞춤). */
  frameBox(box: ArrayLike<number>, animate = true): void {
    const c = new Vector3((box[0] + box[3]) / 2, (box[1] + box[4]) / 2, (box[2] + box[5]) / 2);
    const r = Math.max(Math.hypot(box[3] - box[0], box[4] - box[1], box[5] - box[2]) / 2 * 1.1, 1);
    this.jumped();
    this.centreTarget();
    void this.controls.fitToSphere(new Sphere(c, r), animate);
    this.dirty = true;
  }

  /**
   * 곧 볼 것 같은 곳(목록에서 고른 부재·관측점 등)을 미리 받아 둔다 — 「확대」를 누르는 순간 이미 와 있게. boxes 는 타일셋 좌표 상자들
   * (frameBox 와 같은 거리에서 본다고 치고 고른다), 빈 목록이면 그만둔다.
   */
  prepare(boxes: ArrayLike<number>[]): void {
    const half = (this.camera.fov * Math.PI) / 360;
    this.soon = boxes.slice(0, 8).map((b) => {
      const r = Math.max(Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 2 * 1.1, 1);
      return { x: (b[0] + b[3]) / 2, y: (b[1] + b[4]) / 2, z: (b[2] + b[5]) / 2, r, near: Math.max(r / Math.sin(half) - r, 1) };
    });
    this.asked = false;
  }

  /** 지형 보이기·숨기기. */
  setTerrainShown(on: boolean): void { if (this.terrain) this.terrain.shown = on; this.dirty = true; }

  /** 카메라를 타일셋 좌표의 눈·목표로(비교 시점). */
  lookAt(eye: [number, number, number], target: [number, number, number]): void {
    this.jumped();
    this.centreTarget();
    void this.controls.setLookAt(eye[0], eye[1], eye[2], target[0], target[1], target[2], false);
    this.dirty = true;
  }

  // ───────────── 기존 화면 메뉴용(시점·측정·단면·화면 저장·영역 줌) ─────────────

  /** 카메라가 바뀌어 새로 그릴 때마다(측정선·미니맵 같은 겹쳐 그린 것을 따라 옮기려고). */
  onViewChange(listener: () => void): () => void {
    this.viewListeners.add(listener);
    return () => { this.viewListeners.delete(listener); };
  }

  /** 그림을 GPU 에 보낸 직후마다(단면 손잡이 같은 겹친 그림을 같은 카메라로 그리려고). */
  onFrame(listener: () => void): () => void {
    this.frameListeners.add(listener);
    return () => { this.frameListeners.delete(listener); };
  }

  /** 시점을 다른 곳으로 옮기기 직전(전체 맞춤·확대·관측점·두 번 클릭) — 보행이 그 자리에서 끝나게(기존 화면과 같게). */
  onJump(listener: () => void): () => void {
    this.jumpListeners.add(listener);
    return () => { this.jumpListeners.delete(listener); };
  }
  private jumped(): void { for (const l of [...this.jumpListeners]) l(); }

  /** 매 프레임 카메라 갱신 전에 불림(보행) — true 면 다시 그림. */
  onBeforeFrame(listener: (dt: number) => boolean | void): () => void {
    this.beforeFrame.add(listener);
    return () => { this.beforeFrame.delete(listener); };
  }

  /**
   * 보행 충돌용: 지금 그려진 덩어리 중 center(타일셋) 둘레 radius m 안의 삼각형(타일셋 좌표 9개씩)과 부재 번호. 숨긴 부재는 뺀다(통과).
   */
  async trianglesNear(center: Vector3, radius: number, sliceMs = 0): Promise<{ tri: Float64Array; ids: Uint32Array; count: number }> {
    const slots = this.drawnNear((cx, cy, cz, r) => Math.hypot(cx - center.x, cy - center.y, cz - center.z) <= r + radius, 30000);
    let out = new Float64Array(9 * 65536), ids = new Uint32Array(65536), n = 0;
    const st = this.objState, R = radius;
    await this.eachDrawnTriangle(slots, (a, b, c, id) => {
      if (id < st.length && (st[id] & 1)) return;
      // 단면에 다 잘려 나간 삼각형은 통과(보이는 것에만 막힘)
      if (this.clip.length && !this.kept(a[0], a[1], a[2]) && !this.kept(b[0], b[1], b[2]) && !this.kept(c[0], c[1], c[2])) return;
      if (Math.min(a[0], b[0], c[0]) > center.x + R || Math.max(a[0], b[0], c[0]) < center.x - R
        || Math.min(a[1], b[1], c[1]) > center.y + R || Math.max(a[1], b[1], c[1]) < center.y - R
        || Math.min(a[2], b[2], c[2]) > center.z + R || Math.max(a[2], b[2], c[2]) < center.z - R) return;
      if (n === ids.length) { const o2 = new Float64Array(out.length * 2), i2 = new Uint32Array(ids.length * 2); o2.set(out); i2.set(ids); out = o2; ids = i2; }
      const o = n * 9;
      out[o] = a[0]; out[o + 1] = a[1]; out[o + 2] = a[2]; out[o + 3] = b[0]; out[o + 4] = b[1]; out[o + 5] = b[2]; out[o + 6] = c[0]; out[o + 7] = c[1]; out[o + 8] = c[2];
      ids[n++] = id;
    }, sliceMs);
    return { tri: out, ids, count: n };
  }

  /** 다시 그리기(겹친 그림이 바뀌었을 때). */
  requestDraw(): void { this.dirty = true; }

  get element(): HTMLCanvasElement { return this.canvas; }

  /** 단면 평면들(타일셋 좌표의 한 점과 남길 쪽 법선), [] = 단면 없음. 6개까지. */
  setClip(planes: { normal: ArrayLike<number>; at: ArrayLike<number> }[]): void {
    this.clip = planes.slice(0, 6).map((p) => {
      const l = Math.hypot(p.normal[0], p.normal[1], p.normal[2]) || 1;
      const n: [number, number, number] = [p.normal[0] / l, p.normal[1] / l, p.normal[2] / l];
      return { n, d: -(n[0] * p.at[0] + n[1] * p.at[1] + n[2] * p.at[2]) };
    });
    this.dirty = true;
  }

  /** 점(타일셋 좌표)이 단면에 잘려 나가지 않았는가. */
  kept(x: number, y: number, z: number): boolean {
    return this.clip.every((c) => c.n[0] * x + c.n[1] * y + c.n[2] * z + c.d >= -1e-4);
  }

  setOutlines(on: boolean): void { this.outlines = on; this.dirty = true; }

  /** 틈 메우기(줄인 단계 경계의 1~2화소 빈 곳을 같은 부재·이어진 깊이일 때만 이웃 색으로) 켜기·끄기. */
  setCrackFill(on: boolean): void { this.crackFill = on; this.dirty = true; }

  /**
   * 분해(기존 화면과 같은 규칙): 부재를 `at`(타일셋 좌표)에서 상자 중심 방향으로 (중심 − at) × factor 만큼 벌린다. boxes = objects.bin
   * (부재마다 [최소 xyz, 최대 xyz]). null 이면 끔.
   */
  setExplode(boxes: Float32Array | null, at: [number, number, number] | null, factor: number): void {
    if (!boxes || !at || !(factor > 0)) { if (this.explode) { this.explode = null; this.dirty = true; } return; }
    if (this.explode?.centres.length !== (boxes.length / 6) * 4) {
      const n = Math.floor(boxes.length / 6), c = new Float32Array(n * 4);
      for (let id = 0; id < n; id++) {
        const o = id * 6;
        if (Number.isNaN(boxes[o])) continue;
        c[id * 4] = (boxes[o] + boxes[o + 3]) / 2; c[id * 4 + 1] = (boxes[o + 1] + boxes[o + 4]) / 2; c[id * 4 + 2] = (boxes[o + 2] + boxes[o + 5]) / 2; c[id * 4 + 3] = 1;
      }
      this.centreBuf.destroy();
      this.centreBuf = this.device.createBuffer({ size: Math.max(16, c.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(this.centreBuf, 0, c);
      this.makeDrawGroup();
      this.explode = { centres: c, at, factor };
    } else this.explode = { centres: this.explode.centres, at, factor };
    this.dirty = true;
  }

  /** 저장용 시점: 눈과 시선 축 위의 목표(초점 이동이 있어도 같은 화면으로 돌아오게). */
  viewNow(): { eye: Vector3; target: Vector3 } {
    this.controls.update(0);
    this.camera.updateMatrixWorld();
    const eye = this.camera.position.clone(), dir = this.camera.getWorldDirection(new Vector3());
    const d = Math.max(this.controls.getTarget(new Vector3(), false).distanceTo(eye), 1);
    return { eye, target: eye.clone().addScaledVector(dir, d) };
  }

  /** 회전 중심(보는 곳)과 보는 거리. */
  viewFocus(): { point: Vector3; reach: number } {
    return { point: this.controls.getTarget(new Vector3()), reach: Math.max(this.controls.distance, 1) };
  }

  /** 카메라를 눈·목표(타일셋 좌표)로. */
  lookAtV(eye: Vector3, target: Vector3, animate = true): void {
    this.jumped();
    this.centreTarget();
    void this.controls.setLookAt(eye.x, eye.y, eye.z, target.x, target.y, target.z, animate);
    this.dirty = true;
  }

  /** 보행: 매 프레임 카메라를 눈·목표로(감속·회전 중심 정리 없이 — 프레임마다 부름). */
  lookAtRaw(eye: Vector3, target: Vector3): void {
    // 누른 곳 회전이 남긴 초점 이동은 없앤다(남아 있으면 눈이 옆으로 비껴 선다)
    if (this.controls.getFocalOffset(this.tmpFocal, false).lengthSq() > 0) void this.controls.setFocalOffset(0, 0, 0, false);
    void this.controls.setLookAt(eye.x, eye.y, eye.z, target.x, target.y, target.z, false);
  }
  private readonly tmpFocal = new Vector3();

  /** 클라이언트 좌표의 표면 점(타일셋 좌표) — 다음 그림의 깊이에서(빈 하늘이면 null). */
  probePoint(clientX: number, clientY: number): Promise<Vector3 | null> {
    const t = this.targets;
    if (!t || this.disposed) return Promise.resolve(null);
    const r = this.canvas.getBoundingClientRect();
    const x = Math.floor(((clientX - r.left) / Math.max(1, r.width)) * t.w), y = Math.floor(((clientY - r.top) / Math.max(1, r.height)) * t.h);
    if (x < 0 || y < 0 || x >= t.w || y >= t.h) return Promise.resolve(null);
    return new Promise((resolve) => { this.probes.push({ x, y, done: resolve }); this.dirty = true; });
  }

  /** 클라이언트 좌표의 부재와 표면 점(없으면 null). 부재 번호는 가장자리면 섞일 수 있어 0 일 수 있다. */
  async hitAt(clientX: number, clientY: number): Promise<{ point: Vector3; id: number } | null> {
    const [point, id] = await Promise.all([this.probePoint(clientX, clientY), this.pick(clientX, clientY)]);
    return point ? { point, id } : null;
  }

  /** 화면 1 CSS 화소가 그 점 거리에서 몇 m 인가. */
  metresPerPixel(at: Vector3): number {
    const dist = this.camera.position.distanceTo(at);
    return (2 * dist * Math.tan((this.camera.fov * Math.PI) / 360)) / Math.max(1, this.canvas.clientHeight);
  }

  /** 지금 화면 한 장(rgba). `settle`: 이 화면에 필요한 쪽이 다 올라온 뒤(최대 20초). */
  async grab(opts: { settle?: boolean; onProgress?: (p: { seconds: number; loading: number }) => void } = {}): Promise<{ w: number; h: number; data: Uint8ClampedArray } | null> {
    if (this.disposed || !this.targets) return null;
    if (opts.settle) {
      const t0 = performance.now();
      let quiet = 0;
      while (performance.now() - t0 < 20000) {
        await new Promise((r) => setTimeout(r, 200));
        opts.onProgress?.({ seconds: Math.round((performance.now() - t0) / 1000), loading: this.urgentOpen });
        quiet = this.crisp && !this.dirty ? quiet + 1 : 0;
        if (quiet >= 3) break;
      }
    }
    return new Promise((resolve) => { this.captureReq = resolve; this.dirty = true; });
  }

  /** 지금 화면을 그림 파일로(가로 최대 maxWidth). */
  async capture(maxWidth = 1920, type: 'image/png' | 'image/jpeg' = 'image/png', settle = false,
    onProgress?: (p: { seconds: number; loading: number }) => void): Promise<Blob> {
    const img = await this.grab({ settle, onProgress });
    if (!img) throw new Error('화면을 읽지 못했습니다.');
    const src = document.createElement('canvas');
    src.width = img.w; src.height = img.h;
    src.getContext('2d')!.putImageData(new ImageData(img.data as Uint8ClampedArray<ArrayBuffer>, img.w, img.h), 0, 0);
    const scale = Math.min(1, maxWidth / Math.max(1, img.w));
    let out = src;
    if (scale < 1) {
      out = document.createElement('canvas');
      out.width = Math.max(1, Math.round(img.w * scale)); out.height = Math.max(1, Math.round(img.h * scale));
      out.getContext('2d')!.drawImage(src, 0, 0, out.width, out.height);
    }
    return new Promise((resolve, reject) => out.toBlob((b) => (b ? resolve(b) : reject(new Error('그림을 만들지 못했습니다.'))), type, 0.9));
  }

  /** 영역 줌: 캔버스 안의 사각형(CSS px)이 화면을 채우게, 그 가운데 표면 쪽으로. */
  async zoomToRect(x0: number, y0: number, x1: number, y1: number): Promise<void> {
    const r = this.canvas.getBoundingClientRect(), w = r.width, h = r.height;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const ratio = Math.max(Math.abs(x1 - x0) / w, Math.abs(y1 - y0) / h, 0.01);
    const eye = this.camera.position.clone();
    const hit = await this.probePoint(r.left + cx, r.top + cy);
    let target: Vector3;
    if (hit) target = hit;
    else {
      const dir = new Vector3((cx / w) * 2 - 1, -(cy / h) * 2 + 1, 0.5).unproject(this.camera).sub(eye).normalize();
      target = eye.clone().add(dir.multiplyScalar(this.controls.distance));
    }
    const dir = target.clone().sub(eye).normalize();
    this.lookAtV(target.clone().sub(dir.multiplyScalar(Math.max(eye.distanceTo(target) * ratio, 1))), target);
  }

  /**
   * 지금 그려지는 덩어리(셰이더와 같은 단계 고르기 · 단면에 통째로 잘린 것 제외) 중 `near` 를 통과하는 칸 번호, 최대 `max`개.
   * 화면 밖 제외는 하지 않는다(광선이 화면 밖으로 나갈 수 있어서).
   */
  private drawnNear(near: (cx: number, cy: number, cz: number, r: number) => boolean, max: number): number[] {
    if (!this.targets || !this.residents.size) return [];
    const M = this.mirror, f = this.mirrorF;
    const pxPerUnit = this.pxPerUnit, tau = this.tau, bits = this.residentBits;
    const out: number[] = [];
    for (const page of this.residents.values()) {
      // 쪽 상자가 멀면 통째로 건너뛴다(전체가 떠 있어 쪽이 천 개가 넘는다).
      const B = this.pages[page.global].box;
      if (!near((B[0] + B[3]) / 2, (B[1] + B[4]) / 2, (B[2] + B[5]) / 2, Math.hypot(B[3] - B[0], B[4] - B[1], B[5] - B[2]) / 2)) continue;
      for (let s = page.c0; s < page.c0 + page.cn && out.length < max; s++) {
        const b = s * CLUSTER_WORDS;
        if (((M[b + 17] >>> 19) & 0xff) === 0) continue;
        const cx = f[b], cy = f[b + 1], cz = f[b + 2], r = f[b + 3];
        if (!near(cx, cy, cz, r)) continue;
        if (this.projErr(f[b + 9], f[b + 10], f[b + 11], f[b + 12], f[b + 13], pxPerUnit) <= tau) continue;
        const rp = M[b + 14];
        if (rp !== NO_PAGE && this.projErr(f[b + 4], f[b + 5], f[b + 6], f[b + 7], f[b + 8], pxPerUnit) > tau && ((bits[rp >>> 5] >>> (rp & 31)) & 1)) continue;
        if (this.clip.some((c) => c.n[0] * cx + c.n[1] * cy + c.n[2] * cz + c.d < -r)) continue;
        out.push(s);
      }
    }
    return out;
  }

  /**
   * 고른 덩어리들의 삼각형(타일셋 좌표, m)을 GPU 에서 읽어 훑는다 — 화면에 그려진 형상 그대로(기존 화면의 스냅과 같은 기준).
   */
  private async eachDrawnTriangle(slots: number[], visit: (a: Float64Array, b: Float64Array, c: Float64Array, id: number) => void, sliceMs = 0): Promise<void> {
    const idx = this.index, M = this.mirror;
    if (!idx || !slots.length || this.disposed) return;
    const parts: { attr: number; vOff: number; vc: number; tOff: number; tc: number }[] = [];
    const VB = VERTEX_WORDS * 4;
    let size = 0;
    for (const s of slots) {
      const b = s * CLUSTER_WORDS, info = M[b + 17];
      const vc = (info >>> 11) & 0xff, tc = (info >>> 19) & 0xff;
      parts.push({ attr: M[b + 18], vOff: size, vc, tOff: size + vc * VB, tc });
      size += vc * VB + tc * 4;
    }
    const d = this.device, buf = d.createBuffer({ size: Math.max(4, size), usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = d.createCommandEncoder();
    slots.forEach((s, k) => {
      const b = s * CLUSTER_WORDS, p = parts[k];
      if (p.vc) enc.copyBufferToBuffer(this.vertexBuf, M[b + 15] * VB, buf, p.vOff, p.vc * VB);
      if (p.tc) enc.copyBufferToBuffer(this.triangleBuf, M[b + 16] * 4, buf, p.tOff, p.tc * 4);
    });
    d.queue.submit([enc.finish()]);
    try {
      await buf.mapAsync(GPUMapMode.READ);
      const all = new Uint32Array(buf.getMappedRange().slice(0));
      buf.unmap();
      const A = new Float64Array(3), B = new Float64Array(3), C = new Float64Array(3);
      let slice = performance.now();
      for (const p of parts) {
        // sliceMs > 0: 그만큼 쓰면 한 번 쉬어 화면이 멈칫하지 않게(보행 충돌 색인)
        if (sliceMs > 0 && performance.now() - slice > sliceMs) { await new Promise((r) => setTimeout(r, 0)); slice = performance.now(); if (this.disposed) return; }
        const v0 = p.vOff / 4, X = this.attrMirror;
        const put = (out: Float64Array, v: number) => {
          const w0 = all[v0 + v * VERTEX_WORDS], w1 = all[v0 + v * VERTEX_WORDS + 1];
          const tile = idx.tiles[X[(p.attr + (w1 >>> 16)) * ATTR_WORDS]];
          const x = Math.max(((w0 << 16) >> 16) / 32767, -1), y = Math.max((w0 >> 16) / 32767, -1), z = Math.max(((w1 << 16) >> 16) / 32767, -1);
          // glTF 노드 (X, Y, Z) = t + s·q → 타일셋 (X, −Z, Y)
          out[0] = tile.t[0] + tile.s[0] * x; out[1] = -(tile.t[2] + tile.s[2] * z); out[2] = tile.t[1] + tile.s[1] * y;
        };
        const ex = this.explode;
        for (let q = 0; q < p.tc; q++) {
          const packed = all[p.tOff / 4 + q];
          const i0 = packed & 0xff, i1 = (packed >>> 8) & 0xff, i2 = (packed >>> 16) & 0xff;
          if (i0 >= p.vc || i1 >= p.vc || i2 >= p.vc) continue;
          put(A, i0); put(B, i1); put(C, i2);
          const id = X[(p.attr + (all[v0 + i0 * VERTEX_WORDS + 1] >>> 16)) * ATTR_WORDS + 2];
          if (ex && id * 4 + 3 < ex.centres.length && ex.centres[id * 4 + 3] > 0) {
            // 분해 중이면 그려진 자리(벌어진 자리)로
            for (let a = 0; a < 3; a++) { const dd = (ex.centres[id * 4 + a] - ex.at[a]) * ex.factor; A[a] += dd; B[a] += dd; C[a] += dd; }
          }
          visit(A, B, C, id);
        }
      }
    } catch { /* 장치가 바쁘거나 끊김 — 스냅 없이 */ } finally { buf.destroy(); }
  }

  /**
   * 측정 스냅(기존 화면과 같은 규칙): 누른 곳 가까이(px CSS 화소)에 있는 그 부재의 꼭짓점 → 모서리(두 면이 꺾이는 곳·면 가장자리)
   * → 면 그 자리. 지금 화면에 그려진 형상을 쓴다(가까이 보면 원본 단계). 단면에 잘린 점은 건너뛴다.
   */
  async snapPick(clientX: number, clientY: number, opts: { vertex: boolean; edge: boolean }, px = 12): Promise<{ point: Vector3; kind: 'vertex' | 'edge' | 'face'; id: number } | null> {
    const hit = await this.hitAt(clientX, clientY);
    if (!hit) return null;
    const face = { point: hit.point, kind: 'face' as const, id: hit.id };
    if (!hit.id || (!opts.vertex && !opts.edge)) return face;
    const P = hit.point, radius = this.metresPerPixel(P) * px, r2 = radius * radius;
    let bestV: [number, number, number] | null = null, bestVd = r2;
    const edges = new Map<string, { s0: [number, number, number]; s1: [number, number, number]; normals: [number, number, number][] }>();
    const key = (x: number, y: number, z: number) => `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
    let triangles = 0;
    const slots = this.drawnNear((cx, cy, cz, r) => Math.hypot(cx - P.x, cy - P.y, cz - P.z) <= r + radius, 4000);
    await this.eachDrawnTriangle(slots,
      (a, b, c, id) => {
        if (id !== hit.id || triangles >= 40000) return;
        if (Math.min(a[0], b[0], c[0]) > P.x + radius || Math.max(a[0], b[0], c[0]) < P.x - radius
          || Math.min(a[1], b[1], c[1]) > P.y + radius || Math.max(a[1], b[1], c[1]) < P.y - radius
          || Math.min(a[2], b[2], c[2]) > P.z + radius || Math.max(a[2], b[2], c[2]) < P.z - radius) return;
        triangles++;
        const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0], nl = Math.hypot(nx, ny, nz);
        if (nl < 1e-12) return;
        const n: [number, number, number] = [nx / nl, ny / nl, nz / nl];
        const corners: [number, number, number][] = [[a[0], a[1], a[2]], [b[0], b[1], b[2]], [c[0], c[1], c[2]]];
        if (opts.vertex) for (const q of corners) {
          const d = (q[0] - P.x) ** 2 + (q[1] - P.y) ** 2 + (q[2] - P.z) ** 2;
          if (d < bestVd && this.kept(q[0], q[1], q[2])) { bestVd = d; bestV = q; }
        }
        if (opts.edge) for (let k = 0; k < 3; k++) {
          const s0 = corners[k], s1 = corners[(k + 1) % 3];
          const k0 = key(...s0), k1 = key(...s1), ek = k0 < k1 ? `${k0}|${k1}` : `${k1}|${k0}`;
          const e = edges.get(ek);
          if (e) e.normals.push(n); else edges.set(ek, { s0, s1, normals: [n] });
        }
      });
    if (bestV) return { point: new Vector3(...(bestV as [number, number, number])), kind: 'vertex', id: hit.id };
    if (opts.edge) {
      const EDGE_COS = Math.cos((20 * Math.PI) / 180);
      let best: [number, number, number] | null = null, bestD = r2;
      for (const { s0, s1, normals } of edges.values()) {
        const feature = normals.length === 1 || normals.some((u, i) => normals.slice(i + 1).some((v) => Math.abs(u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) < EDGE_COS));
        if (!feature) continue;
        const d = [s1[0] - s0[0], s1[1] - s0[1], s1[2] - s0[2]], l2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
        const tt = l2 > 0 ? Math.max(0, Math.min(1, ((P.x - s0[0]) * d[0] + (P.y - s0[1]) * d[1] + (P.z - s0[2]) * d[2]) / l2)) : 0;
        const q: [number, number, number] = [s0[0] + d[0] * tt, s0[1] + d[1] * tt, s0[2] + d[2] * tt];
        const dd = (q[0] - P.x) ** 2 + (q[1] - P.y) ** 2 + (q[2] - P.z) ** 2;
        if (dd < bestD && this.kept(q[0], q[1], q[2])) { bestD = dd; best = q; }
      }
      if (best) return { point: new Vector3(...(best as [number, number, number])), kind: 'edge', id: hit.id };
    }
    return face;
  }

  /**
   * 광선(타일셋 좌표)이 처음 닿는 표면(지금 그려진 형상, `skip` 부재·숨긴 부재·단면에 잘린 곳은 지나감), `reach` m 까지. 측정의
   * 수평·수직 두 번째 점용.
   */
  async castRay(origin: Vector3, dir: Vector3, skip: number, reach = 2000): Promise<{ point: Vector3; id: number } | null> {
    const d = dir.clone().normalize(), o = origin;
    let best = reach, bestId = 0;
    const st = this.objState;
    const slots = this.drawnNear((cx, cy, cz, r) => {
      // 광선(0~reach)과 구 사이 거리
      const wx = cx - o.x, wy = cy - o.y, wz = cz - o.z, tt = Math.max(0, Math.min(reach, wx * d.x + wy * d.y + wz * d.z));
      return Math.hypot(wx - d.x * tt, wy - d.y * tt, wz - d.z * tt) <= r;
    }, 6000);
    await this.eachDrawnTriangle(slots,
      (a, b, c, id) => {
        if (id === skip || (id < st.length && (st[id] & 1))) return;
        // Möller–Trumbore(양면)
        const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2], e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
        const px = d.y * e2z - d.z * e2y, py = d.z * e2x - d.x * e2z, pz = d.x * e2y - d.y * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-12) return;
        const id2 = 1 / det, sx = o.x - a[0], sy = o.y - a[1], sz = o.z - a[2];
        const uu = (sx * px + sy * py + sz * pz) * id2;
        if (uu < 0 || uu > 1) return;
        const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
        const vv = (d.x * qx + d.y * qy + d.z * qz) * id2;
        if (vv < 0 || uu + vv > 1) return;
        const tt = (e2x * qx + e2y * qy + e2z * qz) * id2;
        if (tt <= 1e-4 || tt >= best) return;
        if (!this.kept(o.x + d.x * tt, o.y + d.y * tt, o.z + d.z * tt)) return;
        best = tt; bestId = id;
      });
    return bestId ? { point: o.clone().addScaledVector(d, best), id: bestId } : null;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObs.disconnect();
    this.controls.dispose();
    for (const w of this.workers) w.terminate();
    this.terrain?.dispose();
    this.targets?.color.destroy(); this.targets?.colorR.destroy(); this.targets?.id.destroy(); this.targets?.idR.destroy(); this.targets?.depth.destroy();
    this.targets?.colorF.destroy(); this.targets?.idF.destroy();
    this.offTex?.destroy();
    for (const b of [this.probeBuf, this.probeOut, this.probeRead, this.flagsBuf]) b?.destroy();
    this.viewListeners.clear(); this.frameListeners.clear(); this.beforeFrame.clear(); this.jumpListeners.clear(); this.timeListeners.clear();
    this.vis?.dispose();
    this.times?.destroy();
    for (const b of [this.frameBuf, this.clusterBuf, this.vertexBuf, this.triangleBuf, this.attrBuf, this.pageBuf, this.tileBuf, this.residentBuf, this.objectBuf, this.centreBuf, this.countRead, this.timeBuf, this.timeRead]) b?.destroy();
    this.device?.destroy();
  }
}
