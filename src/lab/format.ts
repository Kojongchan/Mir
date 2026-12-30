/**
 * 신엔진 시험(D41) — 덩어리(클러스터) 데이터 형식. scripts/lab/pack.mjs 가 쓰고 이 파일이 읽는다(둘을 함께 고칠 것).
 * 기존 3D 엔진(src/viewer2)과 코드·데이터를 공유하지 않는다.
 *
 * 받은 쪽(파일 형식 18단어·꼭짓점 20 B)은 작업자에서 화면용(덩어리 21단어·꼭짓점 8 B + 색번호표)으로 바꿔 올린다 — 좌표는 원본
 * 16비트 값 그대로라 형상은 달라지지 않고, 그래픽 메모리는 절반이 된다(전체 모델을 띄워 둘 수 있는 까닭).
 */
import { MeshoptDecoder } from 'meshoptimizer';

/** 파일의 덩어리 기록 단어 수. */
export const FILE_WORDS = 18;
/** 화면용 덩어리 기록 단어 수(shaders.ts 의 W 와 같아야 한다). */
export const CLUSTER_WORDS = 21;
/** 화면용 꼭짓점 단어 수: [x | y<<16, z | 색번호<<16]. */
export const VERTEX_WORDS = 2;
/** 색번호표 한 줄: [원본 타일, rgba, 부재 dbId, 감싸는 부재 dbId]. */
export const ATTR_WORDS = 4;
export const NO_PAGE = 0xffffffff;
/** 마지막(가장 굵은) 묶음의 부모 오차는 +∞ — 셰이더 계산이 넘치지 않게 이 값으로. */
const HUGE_ERROR = 1e30;

export type LabPage = {
  /** 덩어리·꼭짓점·삼각형 수 */
  c: number; v: number; t: number;
  /** 이 페이지의 그룹이 줄어 만든 덩어리(부모)가 든 페이지들 — 타일 안 번호. 먼저 올라와 있어야 한다. */
  deps: number[];
  /** 덩어리들을 감싸는 상자 [x0, y0, z0, x1, y1, z1](타일셋 좌표, m) */
  box: number[];
  /** 그룹 오차 범위(m) */
  err: [number, number];
  /** 파일 안 위치·길이 */
  file?: string; off: number; len: number;
};

export type LabTile = {
  /** glTF 노드 이동·배율: (X, Y, Z) = t + s · int16/32767, 타일셋 (x, y, z) = (X, −Z, Y) */
  t: [number, number, number];
  s: [number, number, number];
  /** v1 만: 타일 = 페이지 묶음(파일·페이지, 페이지 기댐은 타일 안 번호). v2 는 이동·배율만(꼭짓점마다 원본 타일 번호). */
  uri?: string;
  file?: string;
  pages?: LabPage[];
};

/** v2: 공간 블록(8분할 나무 칸) — 페이지 묶음. 페이지 기댐은 전역 번호, 덩어리 기록 14 는 블록 안 번호 또는 (전역 | 0x80000000). */
export type LabNode = {
  file: string; cell?: number[]; pages: LabPage[];
  /** 이 블록 페이지의 전역 시작 번호(빌더가 블록이 끝난 순서로 매김). 없으면 블록 순서대로 이어 붙인 번호. */
  base?: number;
};

export type LabIndex = {
  v: number;
  kind: 'mir-lab-clusters';
  createdAt: string;
  totals: { triangles: number; dagTriangles: number; clusters: number; pages: number; bytes: number; rootBytes: number; tiles: number };
  tiles: LabTile[];
  /** v2: 공간 블록들과 처음 받을 페이지(전역 번호, roots.bin). */
  nodes?: LabNode[];
  roots?: number[];
  /**
   * 지형(항공사진) — 덩어리로 바꾸지 않고 파일 그대로. 단계 트리(너비 우선, parent = 위 단계 번호, box = 3D Tiles 상자)
   * 또는 예전 형식(원본 단계 파일 이름만).
   */
  terrain?: (string | LabTerrainNode)[];
};

export type LabTerrainNode = { file: string; error: number; parent: number; box: number[] | null };

/** 화면용으로 바꾼 쪽. 덩어리 기록의 15·16·18 은 쪽 안 번호(엔진이 올릴 때 풀 번호로 고친다), 14 는 전역 쪽 번호. */
export type PackedPage = {
  clusters: Uint32Array<ArrayBuffer>;
  vertices: Uint32Array<ArrayBuffer>;
  triangles: Uint32Array<ArrayBuffer>;
  attrs: Uint32Array<ArrayBuffer>;
  clusterCount: number;
  vertexCount: number;
  triangleCount: number;
  attrCount: number;
  /**
   * 이 쪽의 덩어리를 더 곱게 할 묶음들: 묶음마다 [x, y, z, 반지름, 오차] 와 그 묶음이 든 쪽(전역). 묶음마다 따로 둔다 — 예전엔 같은
   * 쪽을 가리키는 구를 하나로 합쳐, 카메라가 그 큰 구 안에 들기만 해도 필요 없는 쪽까지 받았다(한 시점 140 MB).
   */
  fine: Float32Array<ArrayBuffer>;
  finePage: Uint32Array<ArrayBuffer>;
  /** fine 을 모두 감싸는 구 + 가장 큰 오차(이 쪽을 통째로 건너뛸지 먼저 보려고). */
  fineBound: Float32Array<ArrayBuffer>;
  /** 부모 단계 구를 모두 감싸는 구 + 가장 큰 오차 — 셰이더의 쪽 거르기(PAGES). */
  parentBound: Float32Array<ArrayBuffer>;
};

/** 타일 이동·배율 표(타일마다 6칸: tx, ty, tz, sx, sy, sz). */
export function tileTable(tiles: LabTile[]): Float64Array<ArrayBuffer> {
  const out = new Float64Array(tiles.length * 6);
  tiles.forEach((t, i) => { out.set(t.t, i * 6); out.set(t.s, i * 6 + 3); });
  return out;
}

/** 구 a([x, y, z, r, e])를 구 b 까지 감싸게 키운다(오차는 큰 쪽). r < 0 이면 빈 구. */
export function growSphere(a: Float32Array | number[], x: number, y: number, z: number, r: number, e: number): void {
  if (!(a[3] >= 0)) { a[0] = x; a[1] = y; a[2] = z; a[3] = r; a[4] = e; return; }
  const dx = x - a[0], dy = y - a[1], dz = z - a[2], d = Math.hypot(dx, dy, dz);
  if (d + r > a[3]) {
    if (d + a[3] <= r) { a[0] = x; a[1] = y; a[2] = z; a[3] = r; }
    else {
      const R = (d + a[3] + r) / 2, k = (R - a[3]) / d;
      a[0] += dx * k; a[1] += dy * k; a[2] += dz * k; a[3] = R;
    }
  }
  a[4] = Math.max(a[4], e);
}

const HASH = 1 << 16;
let slots: Int32Array | null = null;

export type PageContext = {
  /** tileTable() */
  tiles: Float64Array;
  /** 이 쪽이 든 블록(타일)의 전역 시작 번호 — 기록 14 의 블록 안 번호를 전역으로. */
  base: number;
  /** v1(타일마다 따로): 그 타일 번호, v2 는 −1(꼭짓점마다 타일). */
  tile: number;
};

/** 'MLP1' 페이지 하나를 풀어(meshopt 정점 압축 흐름 6개) 화면용으로 바꾼다. */
export async function decodePage(bytes: Uint8Array, ctx: PageContext): Promise<PackedPage> {
  await MeshoptDecoder.ready;
  const head = new DataView(bytes.buffer, bytes.byteOffset, 56);
  if (head.getUint32(0, true) !== 0x31504c4d) throw new Error('페이지 형식 오류');
  const nc = head.getUint32(4, true), nv = head.getUint32(8, true), nt = head.getUint32(12, true);
  const lens = [0, 1, 2, 3, 4, 5].map((i) => head.getUint32(32 + i * 4, true));
  let at = 56;
  const take = (len: number) => { const s = bytes.subarray(at, at + len); at += len; return s; };
  const decode = (count: number, size: number, src: Uint8Array) => {
    const out = new Uint8Array(count * size);
    if (count > 0) MeshoptDecoder.decodeVertexBuffer(out, count, size, src);
    return out;
  };
  const rec = decode(nc, FILE_WORDS * 4, take(lens[0]));
  const pos = decode(nv, 8, take(lens[1]));
  const col = decode(nv, 4, take(lens[2]));
  const ids = decode(nv, 4, take(lens[3]));
  const skin = decode(nv, 4, take(lens[4]));
  const tri = decode(nt, 4, take(lens[5]));
  return packPage({
    rec: new Uint32Array(rec.buffer), pos: new Uint16Array(pos.buffer), col: new Uint32Array(col.buffer),
    ids: new Uint32Array(ids.buffer), skin: new Uint32Array(skin.buffer), tri: new Uint32Array(tri.buffer),
  }, ctx);
}

export type RawPage = { rec: Uint32Array<ArrayBuffer>; pos: Uint16Array; col: Uint32Array; ids: Uint32Array; skin: Uint32Array; tri: Uint32Array<ArrayBuffer> };

/** 파일 형식 → 화면용(형상·색·부재 번호는 그대로, 담는 방법만). */
export function packPage(raw: RawPage, ctx: PageContext): PackedPage {
  const { rec, pos, col, ids, skin, tri } = raw;
  const nc = rec.length / FILE_WORDS, nv = pos.length / 4, nt = tri.length;
  const vertices = new Uint32Array(nv * VERTEX_WORDS);
  // (타일, 색, 부재, 감싸는 부재) 조합 → 색번호표. 이웃 꼭짓점은 거의 같은 조합이라 바로 앞 것부터 본다.
  slots ??= new Int32Array(HASH);
  slots.fill(-1);
  let attrs = new Uint32Array(1024 * ATTR_WORDS), na = 0, last = -1;
  const same = (k: number, t: number, c: number, d: number, s: number) => attrs[k * 4] === t && attrs[k * 4 + 1] === c && attrs[k * 4 + 2] === d && attrs[k * 4 + 3] === s;
  for (let v = 0; v < nv; v++) {
    const t = ctx.tile >= 0 ? ctx.tile : pos[v * 4 + 3], c = col[v], d = ids[v], s = skin[v];
    if (last < 0 || !same(last, t, c, d, s)) {
      let h = Math.imul(Math.imul(Math.imul(t ^ 0x9e3779b9, 0x85ebca6b) ^ c, 0xc2b2ae35) ^ d, 0x27d4eb2f) ^ s;
      h = (h ^ (h >>> 15)) & (HASH - 1);
      while (slots[h] >= 0 && !same(slots[h], t, c, d, s)) h = (h + 1) & (HASH - 1);
      if (slots[h] < 0) {
        if (na === attrs.length / 4) { const more = new Uint32Array(attrs.length * 2); more.set(attrs); attrs = more; }
        attrs[na * 4] = t; attrs[na * 4 + 1] = c; attrs[na * 4 + 2] = d; attrs[na * 4 + 3] = s;
        slots[h] = na++;
      }
      last = slots[h];
    }
    vertices[v * 2] = pos[v * 4] | (pos[v * 4 + 1] << 16);
    vertices[v * 2 + 1] = pos[v * 4 + 2] | (last << 16);
  }
  const u = new Uint32Array(nc * CLUSTER_WORDS), f = new Float32Array(u.buffer);
  const fineAt = new Map<string, number>(), fine: number[] = [], finePage: number[] = [];
  const fineBound = new Float32Array([0, 0, 0, -1, 0]), parentBound = new Float32Array([0, 0, 0, -1, 0]);
  const T = ctx.tiles, p16 = new Int16Array(pos.buffer, pos.byteOffset, pos.length);
  const q = (x: number) => Math.max(x / 32767, -1);
  for (let k = 0; k < nc; k++) {
    const i = k * FILE_WORDS, o = k * CLUSTER_WORDS;
    u.set(rec.subarray(i, i + FILE_WORDS), o);
    if (!(f[o + 13] < HUGE_ERROR)) f[o + 13] = HUGE_ERROR;
    if (!(f[o + 8] < HUGE_ERROR)) f[o + 8] = HUGE_ERROR;
    const local = rec[i + 14];
    if (local !== NO_PAGE) {
      const page = (local & 0x80000000) !== 0 ? local & 0x7fffffff : ctx.base + local;
      u[o + 14] = page;
      const key = `${page},${u[o + 4]},${u[o + 5]},${u[o + 6]},${u[o + 7]},${u[o + 8]}`;
      if (!fineAt.has(key)) {
        fineAt.set(key, finePage.length);
        fine.push(f[o + 4], f[o + 5], f[o + 6], f[o + 7], f[o + 8]);
        finePage.push(page);
        growSphere(fineBound, f[o + 4], f[o + 5], f[o + 6], f[o + 7], f[o + 8]);
      }
    }
    growSphere(parentBound, f[o + 9], f[o + 10], f[o + 11], f[o + 12], f[o + 13]);
    const vw = rec[i + 15], tw = rec[i + 16], v0 = vw & 0xffffff, vc = vw >>> 24, tc = tw >>> 24;
    u[o + 15] = v0; u[o + 16] = tw & 0xffffff;
    u[o + 17] = (vc << 11) | (tc << 19) | ((rec[i + 17] >>> 31) << 27);
    u[o + 18] = 0;
    // 가림 시험용 상자: 화면 밖 제외 구를 감싼 정육면체 안에서 8비트(바깥쪽으로 반올림 — 상자가 실제보다 작아지지 않게).
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let v = v0; v < v0 + vc; v++) {
      const t = (ctx.tile >= 0 ? ctx.tile : pos[v * 4 + 3]) * 6;
      const x = T[t] + T[t + 3] * q(p16[v * 4]), y = -(T[t + 2] + T[t + 5] * q(p16[v * 4 + 2])), z = T[t + 1] + T[t + 4] * q(p16[v * 4 + 1]);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    const box = boxBits([f[o], f[o + 1], f[o + 2]], f[o + 3], [x0, y0, z0], [x1, y1, z1]);
    u[o + 19] = box[0]; u[o + 20] = box[1];
  }
  return {
    clusters: u, vertices, triangles: tri, attrs: attrs.slice(0, na * 4), clusterCount: nc, vertexCount: nv, triangleCount: nt, attrCount: na,
    fine: new Float32Array(fine), finePage: new Uint32Array(finePage), fineBound, parentBound,
  };
}

/** 구(가운데 c, 반지름 r)를 감싼 정육면체 안에서 상자 [lo, hi] 를 8비트씩 — 아래쪽은 내림, 위쪽은 올림. LATE 셰이더와 같은 식. */
export function boxBits(c: ArrayLike<number>, r: number, lo: ArrayLike<number>, hi: ArrayLike<number>): [number, number] {
  const R = r * 1.00001 + 0.005, k = 255 / (2 * R);
  const down = (a: number) => Math.max(0, Math.min(255, Math.floor((lo[a] - 0.002 - (c[a] - R)) * k))) || 0;
  const up = (a: number) => { const v = Math.ceil((hi[a] + 0.002 - (c[a] - R)) * k); return Number.isFinite(v) ? Math.max(0, Math.min(255, v)) : 255; };
  return [(down(0) | (down(1) << 8) | (down(2) << 16) | (up(0) << 24)) >>> 0, up(1) | (up(2) << 8)];
}
