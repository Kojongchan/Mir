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
import { FRAME_WGSL } from './shaders';

export const TERRAIN_WGSL = /* wgsl */`
${FRAME_WGSL}
@group(0) @binding(1) var<storage, read> offsets: array<vec4f>;
@group(1) @binding(0) var photo: texture_2d<f32>;
@group(1) @binding(1) var samp: sampler;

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

export class TerrainLayer {
  private readonly tiles: TerrainTile[] = [];
  private readonly pipe: GPURenderPipeline;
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
    this.pipe = d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [layout0, this.texLayout] }),
      vertex: {
        module, entryPoint: 'vs',
        buffers: [{ arrayStride: 32, attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'float32x2' },
        ] }],
      },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm-srgb' }, { format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
      multisample: { count: samples },
    });
    this.offsetData = new Float32Array(max * 4);
    this.offsets = d.createBuffer({ size: this.offsetData.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.group0 = d.createBindGroup({ layout: layout0, entries: [{ binding: 0, resource: { buffer: frameBuf } }, { binding: 1, resource: { buffer: this.offsets } }] });
    this.sampler = d.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' });
    this.blank = d.createTexture({ size: [1, 1], format: 'rgba8unorm-srgb', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    d.queue.writeTexture({ texture: this.blank }, new Uint8Array([150, 150, 140, 255]), { bytesPerRow: 4 }, [1, 1]);
  }

  get count(): number { return this.tiles.length; }

  /** 지형 파일들을 받아 올린다(한 개씩 — 실패한 파일은 건너뜀). */
  async load(urls: string[], onError?: (m: string) => void): Promise<void> {
    const dev = this.device;
    const ktx = new KTX2Loader().setTranscoderPath('/basis/');
    const has = (f: string) => dev.features.has(f as GPUFeatureName);
    ktx.detectSupport({
      isWebGPURenderer: true,
      hasFeature: (name: string) => (name === 'texture-compression-bptc' ? has('texture-compression-bc') : has(name)),
    } as unknown as Parameters<KTX2Loader['detectSupport']>[0]);
    const gltf = new GLTFLoader().setKTX2Loader(ktx).setMeshoptDecoder(MeshoptDecoder);
    try {
      for (const url of urls.slice(0, this.max)) {
        if (this.disposed) return;
        try {
          const res = await fetch(url);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const g = await gltf.parseAsync(await res.arrayBuffer(), '');
          g.scene.updateMatrixWorld(true);
          g.scene.traverse((o) => { if ((o as Mesh).isMesh) this.add(o as Mesh); });
        } catch (e) {
          onError?.(`지형 파일을 읽지 못했습니다: ${String(e).slice(0, 120)}`);
        }
      }
    } finally {
      ktx.dispose();
    }
  }

  private add(mesh: Mesh): void {
    if (this.disposed || this.tiles.length >= this.max) return;
    const d = this.device, geo = mesh.geometry;
    const pos = geo.getAttribute('position'), nor = geo.getAttribute('normal'), uv = geo.getAttribute('uv');
    if (!pos || !uv) return;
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
    this.tiles.push({ origin, center: origin, radius, vbuf, ibuf, count: index.length, group, texture });
    geo.dispose();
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

  /** 그리기: 화면 밖 지형 조각은 뺀다. planes = 정규화된 평면 5개(카메라 기준 좌표). */
  draw(pass: GPURenderPassEncoder, cam: { x: number; y: number; z: number }, planes: number[][]): void {
    this.drawnTriangles = 0;
    if (!this.shown || !this.tiles.length) return;
    this.tiles.forEach((t, k) => {
      this.offsetData[k * 4] = t.origin[0] - cam.x; this.offsetData[k * 4 + 1] = t.origin[1] - cam.y; this.offsetData[k * 4 + 2] = t.origin[2] - cam.z;
    });
    this.device.queue.writeBuffer(this.offsets, 0, this.offsetData, 0, this.tiles.length * 4);
    pass.setPipeline(this.pipe);
    pass.setBindGroup(0, this.group0);
    this.tiles.forEach((t, k) => {
      const c = [t.center[0] - cam.x, t.center[1] - cam.y, t.center[2] - cam.z];
      for (const p of planes) if (p[0] * c[0] + p[1] * c[1] + p[2] * c[2] + p[3] < -t.radius) return;
      pass.setBindGroup(1, t.group);
      pass.setVertexBuffer(0, t.vbuf);
      pass.setIndexBuffer(t.ibuf, 'uint32');
      pass.drawIndexed(t.count, 1, 0, 0, k);
      this.drawnTriangles += t.count / 3;
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const t of this.tiles) { t.vbuf.destroy(); t.ibuf.destroy(); t.texture?.destroy(); }
    this.tiles.length = 0;
    this.offsets.destroy(); this.blank.destroy();
  }
}
