/**
 * 신엔진 시험(D41) — 지형(항공사진) 층. 기존 통합모델(3D)과 같은 지형 파일(가벼운 타일의 원본 단계 지형 glb)을 그대로 읽어
 * 같은 사진·같은 빛(램버트)으로 그린다. 구조물 덩어리와 같은 그림 단계(MSAA·깊이·부재 번호 그림)에, 부재 번호 0(외곽선 없음).
 */
import { MeshoptDecoder } from 'meshoptimizer';
import {
  Matrix3, Mesh, RGBAFormat, RGBA_ASTC_4x4_Format, RGBA_BPTC_Format, RGBA_ETC2_EAC_Format, RGBA_S3TC_DXT1_Format, RGBA_S3TC_DXT5_Format,
  RGB_ETC2_Format, RGB_S3TC_DXT1_Format, Vector3, type Material, type Texture,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import type { LabTerrainNode } from './format';
import { bytesOf } from './pageCache';
import { FRAME_WGSL } from './shaders';

export const TERRAIN_WGSL = /* wgsl */`
${FRAME_WGSL}
@group(0) @binding(1) var<storage, read> offsets: array<vec4f>;
@group(1) @binding(0) var photo: texture_2d<f32>;
@group(1) @binding(1) var samp: sampler;
override CLIP: bool = false;

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) rel: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
};

@vertex
fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f, @builtin(instance_index) ii: u32) -> VOut {
  var o: VOut;
  let rel = offsets[ii].xyz + p;
  o.pos = frame.viewProj * vec4f(rel, 1.0);
  // 지형은 같은 깊이의 구조물보다 아주 조금 뒤로(reversed-Z: 깊이 ×(1 − 2⁻²⁰)).
  o.pos.z = o.pos.z * (1.0 - 9.5367e-7);
  o.rel = rel;
  o.normal = n;
  o.uv = uv;
  return o;
}

struct FOut {
  @location(0) color: vec4f,
  @location(1) id: vec4f,
};

@fragment
fn fs(i: VOut) -> FOut {
  if (CLIP && clipped(i.rel)) { discard; }
  var n = normalize(i.normal);
  if (dot(n, i.rel) > 0.0) { n = -n; }
  let sun = normalize(vec3f(0.3, -0.4, 1.0));
  let fill = normalize(vec3f(-0.5, 0.5, 0.7));
  let light = (1.6 + 1.4 * max(dot(n, sun), 0.0) + 0.6 * max(dot(n, fill), 0.0)) / 3.14159265;
  var o: FOut;
  o.color = vec4f(textureSample(photo, samp, i.uv).rgb * light, 1.0);
  o.id = vec4f(0.0, 0.0, 0.0, clamp(length(i.rel) / 2000.0, 0.0, 1.0));
  return o;
}
`;

type TerrainTile = {
  origin: [number, number, number];
  center: [number, number, number];
  radius: number;
  vbuf: GPUBuffer;
  ibuf: GPUBuffer;
  count: number;
  group: GPUBindGroup;
  texture: GPUTexture | null;
};

/** 지형 단계 트리의 노드(기존 화면과 같은 규칙: 화면 오차가 기준보다 크면 아래 단계로 바꿔 그림 — REPLACE). */
type TerrainNode = {
  url: string;
  /** 브라우저 저장소 이름 — 서명 주소는 열 때마다 달라 브라우저 캐시가 듣지 않는다. */
  key: string;
  error: number;
  children: number[];
  center: [number, number, number];
  radius: number;
  /** 0 없음 · 1 받는 중 · 2 올라옴 · 3 실패 */
  state: 0 | 1 | 2 | 3;
  tiles: TerrainTile[];
  /** 사진을 못 풀어 다시 해 본 횟수와, 다시 해 볼 때(ms). */
  tries: number;
  retryAt: number;
};

/** three 압축 형식 → WebGPU 형식(sRGB)과 4×4 블록 바이트(비압축은 화소 바이트, 블록 1×1). */
function gpuFormat(format: number): { format: GPUTextureFormat; block: number; bytes: number } | null {
  switch (format) {
    case RGBA_BPTC_Format: return { format: 'bc7-rgba-unorm-srgb', block: 4, bytes: 16 };
    case RGB_S3TC_DXT1_Format: case RGBA_S3TC_DXT1_Format: return { format: 'bc1-rgba-unorm-srgb', block: 4, bytes: 8 };
    case RGBA_S3TC_DXT5_Format: return { format: 'bc3-rgba-unorm-srgb', block: 4, bytes: 16 };
    case RGB_ETC2_Format: return { format: 'etc2-rgb8unorm-srgb', block: 4, bytes: 8 };
    case RGBA_ETC2_EAC_Format: return { format: 'etc2-rgba8unorm-srgb', block: 4, bytes: 16 };
    case RGBA_ASTC_4x4_Format: return { format: 'astc-4x4-unorm-srgb', block: 4, bytes: 16 };
    case RGBAFormat: return { format: 'rgba8unorm-srgb', block: 1, bytes: 4 };
    default: return null;
  }
}

/** 동시에 읽는 지형 파일 수. */
const LOADS = 4;

export class TerrainLayer {
  private readonly nodes: TerrainNode[] = [];
  private roots: number[] = [];
  private loading = 0;
  private gltf: GLTFLoader | null = null;
  private ktx: KTX2Loader | null = null;
  private onError?: (m: string) => void;
  private readonly pipe: GPURenderPipeline;
  /** 단면이 켜졌을 때(화소 버림이 있어 따로). */
  private readonly clipPipe: GPURenderPipeline;
  private readonly texLayout: GPUBindGroupLayout;
  private readonly offsets: GPUBuffer;
  private readonly offsetData: Float32Array<ArrayBuffer>;
  private readonly group0: GPUBindGroup;
  private readonly sampler: GPUSampler;
  private readonly blank: GPUTexture;
  private disposed = false;
  shown = true;
  /** 이번 그림에 그린 지형 삼각형 수. */
  drawnTriangles = 0;
  /** 이번 화면에 필요한데 아직 안 올라온 조각 수. */
  missing = 0;

  constructor(private readonly device: GPUDevice, frameBuf: GPUBuffer, samples: number, private readonly max = 256) {
    const d = device;
    const layout0 = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
    ] });
    this.texLayout = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ] });
    const module = d.createShaderModule({ code: TERRAIN_WGSL });
    const pipe = (clip: boolean) => d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [layout0, this.texLayout] }),
      vertex: {
        module, entryPoint: 'vs',
        buffers: [{ arrayStride: 32, attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'float32x2' },
        ] }],
      },
      fragment: { module, entryPoint: 'fs', constants: { CLIP: clip ? 1 : 0 }, targets: [{ format: 'rgba8unorm-srgb' }, { format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
      multisample: { count: samples },
    });
    this.pipe = pipe(false);
    this.clipPipe = pipe(true);
    this.offsetData = new Float32Array(max * 4);
    this.offsets = d.createBuffer({ size: this.offsetData.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.group0 = d.createBindGroup({ layout: layout0, entries: [{ binding: 0, resource: { buffer: frameBuf } }, { binding: 1, resource: { buffer: this.offsets } }] });
    this.sampler = d.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' });
    this.blank = d.createTexture({ size: [1, 1], format: 'rgba8unorm-srgb', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    d.queue.writeTexture({ texture: this.blank }, new Uint8Array([150, 150, 140, 255]), { bytesPerRow: 4 }, [1, 1]);
  }

  /** 올라온 지형 노드 수. */
  get count(): number { return this.nodes.filter((n) => n.state === 2).length; }
  get total(): number { return this.nodes.length; }
  /** 끝난 조각 수(끝내 못 읽은 것 포함) — 전체 띄우기 진행률. */
  get settled(): number { return this.nodes.filter((n) => n.state >= 2).length; }
  /** 조각이 다 올라왔나(끝내 못 읽은 것은 기다리지 않는다). */
  get ready(): boolean { return this.nodes.every((n) => n.state >= 2); }
  /** 지형도 전체를 띄워 둔다: 화면에 필요한 것이 다 왔을 때 남은 조각을 굵은 단계부터(목록이 그 순서). */
  fillRest(onLoaded: () => void): void {
    for (let i = 0; i < this.nodes.length && this.loading < LOADS; i++) if (this.nodes[i].state === 0) this.request(i, onLoaded);
  }

  /**
   * 지형 단계 트리를 정한다(받기는 그릴 때 필요한 것부터). urlOf: 파일 이름 → 서명 주소.
   * 예전 형식(파일 이름 목록)은 원본 단계만 있는 평평한 트리로 본다.
   */
  setup(list: (string | LabTerrainNode)[], urlOf: (f: string) => string, keyOf: (f: string) => string, onError?: (m: string) => void): void {
    this.onError = onError;
    this.makeLoaders();
    const nodes = list.map((t) => (typeof t === 'string' ? { file: t, error: 0, parent: -1, box: null } : t)).slice(0, this.max);
    nodes.forEach((t) => {
      // 3D Tiles 상자(중심 + 세 반축) → 감싸는 구. 상자가 없으면 받은 뒤 꼭짓점으로 정한다.
      const b = t.box;
      const center: [number, number, number] = b ? [b[0], b[1], b[2]] : [0, 0, 0];
      // 3D Tiles 상자의 세 반축은 서로 직교 → 꼭짓점까지 거리 = 세 반축 길이의 제곱합의 제곱근.
      const radius = b ? Math.hypot(Math.hypot(b[3], b[4], b[5]), Math.hypot(b[6], b[7], b[8]), Math.hypot(b[9], b[10], b[11])) : Infinity;
      this.nodes.push({ url: urlOf(t.file), key: keyOf(t.file), error: t.error, children: [], center, radius, state: 0, tiles: [], tries: 0, retryAt: 0 });
    });
    nodes.forEach((t, i) => { if (t.parent >= 0 && t.parent < this.nodes.length) this.nodes[t.parent].children.push(i); else this.roots.push(i); });
  }

  /** 지형 파일 읽개(사진 풀개까지). 풀개 파일을 한 번 못 받으면 그 뒤 사진이 모두 실패하므로, 그때는 새로 만든다. */
  private makeLoaders(): void {
    this.ktx?.dispose();
    this.ktx = new KTX2Loader().setTranscoderPath('/basis/');
    const has = (f: string) => this.device.features.has(f as GPUFeatureName);
    this.ktx.detectSupport({
      isWebGPURenderer: true,
      hasFeature: (name: string) => (name === 'texture-compression-bptc' ? has('texture-compression-bc') : has(name)),
    } as unknown as Parameters<KTX2Loader['detectSupport']>[0]);
    this.gltf = new GLTFLoader().setKTX2Loader(this.ktx).setMeshoptDecoder(MeshoptDecoder);
  }

  private request(i: number, onLoaded: () => void): void {
    const n = this.nodes[i];
    if (n.state !== 0 || this.loading >= LOADS || !this.gltf || this.disposed || performance.now() < n.retryAt) return;
    n.state = 1;
    this.loading++;
    void (async () => {
      try {
        const reader = this.gltf!, g = await reader.parseAsync((await bytesOf(n.url, n.key)).buffer, '');
        if (this.disposed) return;
        const meshes: Mesh[] = [];
        g.scene.traverse((o) => { if ((o as Mesh).isMesh) meshes.push(o as Mesh); });
        // 사진이 있는 파일인데 못 풀었으면(잠깐 끊긴 통신) 회색으로 굳히지 않고 조금 뒤 다시.
        const photos = (g.parser.json as { textures?: unknown[] }).textures?.length ?? 0;
        if (photos && n.tries < 3 && meshes.some((m) => !(m.material as Material & { map?: Texture | null }).map)) {
          n.tries++; n.retryAt = performance.now() + 1500 * n.tries; n.state = 0;
          meshes.forEach((m) => m.geometry.dispose());
          if (this.gltf === reader) this.makeLoaders();
          setTimeout(onLoaded, 1500 * n.tries + 50);
          return;
        }
        g.scene.updateMatrixWorld(true);
        for (const m of meshes) { const t = this.add(m); if (t) n.tiles.push(t); }
        if (!Number.isFinite(n.radius) && n.tiles.length) {
          // 상자가 없던 노드: 받은 조각들로 감싸는 구.
          const t0 = n.tiles[0];
          n.center = [...t0.center]; n.radius = Math.max(...n.tiles.map((t) => Math.hypot(t.center[0] - t0.center[0], t.center[1] - t0.center[1], t.center[2] - t0.center[2]) + t.radius));
        }
        n.state = 2;
      } catch (e) {
        n.state = 3;
        this.onError?.(`지형 파일을 읽지 못했습니다: ${String(e).slice(0, 120)}`);
      } finally {
        this.loading--;
        onLoaded();
      }
    })();
  }

  private add(mesh: Mesh): TerrainTile | null {
    if (this.disposed) return null;
    const d = this.device, geo = mesh.geometry;
    const pos = geo.getAttribute('position'), nor = geo.getAttribute('normal'), uv = geo.getAttribute('uv');
    if (!pos || !uv) return null;
    const m = mesh.matrixWorld, nm = new Matrix3().getNormalMatrix(m);
    const n = pos.count, v = new Vector3(), nv = new Vector3();
    // glTF(Y 위) → 타일셋(Z 위): (x, y, z) → (x, −z, y).
    const world = new Float64Array(n * 3);
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m);
      const x = v.x, y = -v.z, z = v.y;
      world[i * 3] = x; world[i * 3 + 1] = y; world[i * 3 + 2] = z;
      if (x < x0) x0 = x; if (y < y0) y0 = y; if (z < z0) z0 = z;
      if (x > x1) x1 = x; if (y > y1) y1 = y; if (z > z1) z1 = z;
    }
    const origin: [number, number, number] = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
    const data = new Float32Array(n * 8);
    for (let i = 0; i < n; i++) {
      const o = i * 8;
      data[o] = world[i * 3] - origin[0]; data[o + 1] = world[i * 3 + 1] - origin[1]; data[o + 2] = world[i * 3 + 2] - origin[2];
      if (nor) { nv.fromBufferAttribute(nor, i).applyMatrix3(nm).normalize(); data[o + 3] = nv.x; data[o + 4] = -nv.z; data[o + 5] = nv.y; }
      else { data[o + 5] = 1; }
      data[o + 6] = uv.getX(i); data[o + 7] = uv.getY(i);
    }
    const index = geo.index ? Uint32Array.from(geo.index.array as ArrayLike<number>) : Uint32Array.from({ length: n }, (_, i) => i);
    const vbuf = d.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(vbuf, 0, data);
    const ibuf = d.createBuffer({ size: Math.max(4, index.byteLength), usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(ibuf, 0, index);
    const texture = this.texture((mesh.material as Material & { map?: Texture | null }).map ?? null);
    const group = d.createBindGroup({ layout: this.texLayout, entries: [
      { binding: 0, resource: (texture ?? this.blank).createView() }, { binding: 1, resource: this.sampler },
    ] });
    const radius = Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2;
    geo.dispose();
    return { origin, center: origin, radius, vbuf, ibuf, count: index.length, group, texture };
  }

  /** 항공사진(KTX2 → 이 장치가 받는 압축 형식) → GPU 그림. 못 올리면 null(회색). */
  private texture(tex: Texture | null): GPUTexture | null {
    if (!tex) return null;
    const t = tex as Texture & { mipmaps?: { data: ArrayBufferView; width: number; height: number }[]; format: number; image?: { data?: ArrayBufferView; width: number; height: number } };
    const levels = t.mipmaps?.length ? t.mipmaps : t.image?.data ? [{ data: t.image.data, width: t.image.width, height: t.image.height }] : [];
    const f = gpuFormat(t.format);
    tex.dispose();
    if (!levels.length || !f) return null;
    const w = levels[0].width, h = levels[0].height;
    if (f.block > 1 && (w % f.block || h % f.block)) return null;
    try {
      const gpu = this.device.createTexture({ size: [w, h], format: f.format, mipLevelCount: levels.length, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      levels.forEach((lv, i) => {
        const bw = Math.ceil(lv.width / f.block), bh = Math.ceil(lv.height / f.block);
        const data = new Uint8Array(lv.data.buffer as ArrayBuffer, lv.data.byteOffset, lv.data.byteLength);
        this.device.queue.writeTexture({ texture: gpu, mipLevel: i }, data, { bytesPerRow: bw * f.bytes, rowsPerImage: bh },
          [bw * f.block, bh * f.block]);
      });
      return gpu;
    } catch {
      return null;
    }
  }

  /**
   * 그리기: 기존 화면과 같은 단계 규칙(화면 오차 = 단계 오차 × 화소/m ÷ 거리 가 기준보다 크면 아래 단계로, 아래 단계가 다
   * 올라오기 전에는 위 단계를 그대로) + 화면 밖 노드·조각 빼기. 필요한 노드는 여기서 받기 시작한다.
   */
  draw(pass: GPURenderPassEncoder, cam: { x: number; y: number; z: number }, planes: number[][], pxPerUnit: number, tau: number, near: number, clip: boolean, onLoaded: () => void): void {
    this.drawnTriangles = 0;
    this.missing = 0;
    if (!this.shown || !this.nodes.length) return;
    const draws: TerrainTile[] = [];
    const visible = (c: [number, number, number], r: number) => {
      if (!Number.isFinite(r)) return true;
      const x = c[0] - cam.x, y = c[1] - cam.y, z = c[2] - cam.z;
      for (const p of planes) if (p[0] * x + p[1] * y + p[2] * z + p[3] < -r) return false;
      return true;
    };
    const sse = (n: TerrainNode) => {
      if (!Number.isFinite(n.radius)) return n.error > 0 ? Infinity : 0;
      const d = Math.max(Math.hypot(n.center[0] - cam.x, n.center[1] - cam.y, n.center[2] - cam.z) - n.radius, near);
      return (n.error * pxPerUnit) / d;
    };
    const visit = (i: number) => {
      const n = this.nodes[i];
      if (!visible(n.center, n.radius)) return;
      const kids = n.children;
      if (kids.length && sse(n) > tau) {
        if (kids.every((k) => this.nodes[k].state >= 2)) { kids.forEach(visit); return; }
        kids.forEach((k) => { if (this.nodes[k].state < 2) this.missing++; this.request(k, onLoaded); });
      }
      if (n.state === 2) draws.push(...n.tiles);
      else { if (n.state < 2) this.missing++; this.request(i, onLoaded); }
    };
    this.roots.forEach(visit);
    if (!draws.length) return;
    const count = Math.min(draws.length, this.max);
    draws.length = count;
    draws.forEach((t, k) => {
      this.offsetData[k * 4] = t.origin[0] - cam.x; this.offsetData[k * 4 + 1] = t.origin[1] - cam.y; this.offsetData[k * 4 + 2] = t.origin[2] - cam.z;
    });
    this.device.queue.writeBuffer(this.offsets, 0, this.offsetData, 0, count * 4);
    pass.setPipeline(clip ? this.clipPipe : this.pipe);
    pass.setBindGroup(0, this.group0);
    draws.forEach((t, k) => {
      if (!visible(t.center, t.radius)) return;
      pass.setBindGroup(1, t.group);
      pass.setVertexBuffer(0, t.vbuf);
      pass.setIndexBuffer(t.ibuf, 'uint32');
      pass.drawIndexed(t.count, 1, 0, 0, k);
      this.drawnTriangles += t.count / 3;
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const n of this.nodes) for (const t of n.tiles) { t.vbuf.destroy(); t.ibuf.destroy(); t.texture?.destroy(); }
    this.nodes.length = 0;
    this.ktx?.dispose();
    this.offsets.destroy(); this.blank.destroy();
  }
}
