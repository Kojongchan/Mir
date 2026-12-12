/**
 * 신엔진 시험(D41) — 덩어리(클러스터) 데이터 형식. scripts/lab/pack.mjs 가 쓰고 이 파일이 읽는다(둘을 함께 고칠 것).
 * 기존 3D 엔진(src/viewer2)과 코드·데이터를 공유하지 않는다.
 */
import { MeshoptDecoder } from 'meshoptimizer';

export const CLUSTER_WORDS = 18;
export const NO_PAGE = 0xffffffff;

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

/** 풀린 페이지. clusters 는 CLUSTER_WORDS 단어씩(엔진이 올리기 전에 위치·페이지 번호를 고쳐 쓴다). */
export type DecodedPage = {
  clusters: Uint32Array<ArrayBuffer>;
  /** 꼭짓점 5단어씩: [x | y<<16, z | 원본 타일<<16(v2), rgba, dbId, 감싸는 dbId] */
  vertices: Uint32Array<ArrayBuffer>;
  triangles: Uint32Array<ArrayBuffer>;
  clusterCount: number;
  vertexCount: number;
  triangleCount: number;
};

/** 'MLP1' 페이지 하나 풀기(meshopt 정점 압축 흐름 6개). */
export async function decodePage(bytes: Uint8Array): Promise<DecodedPage> {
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
  const rec = decode(nc, CLUSTER_WORDS * 4, take(lens[0]));
  const pos = decode(nv, 8, take(lens[1]));
  const col = decode(nv, 4, take(lens[2]));
  const ids = decode(nv, 4, take(lens[3]));
  const skin = decode(nv, 4, take(lens[4]));
  const tri = decode(nt, 4, take(lens[5]));
  // 꼭짓점 5단어로 섞기(GPU 가 한 번에 읽게).
  const p32 = new Uint32Array(pos.buffer), c32 = new Uint32Array(col.buffer), i32 = new Uint32Array(ids.buffer), s32 = new Uint32Array(skin.buffer);
  const vertices = new Uint32Array(nv * 5);
  for (let v = 0; v < nv; v++) {
    vertices[v * 5] = p32[v * 2];
    vertices[v * 5 + 1] = p32[v * 2 + 1];
    vertices[v * 5 + 2] = c32[v];
    vertices[v * 5 + 3] = i32[v];
    vertices[v * 5 + 4] = s32[v];
  }
  return { clusters: new Uint32Array(rec.buffer), vertices, triangles: new Uint32Array(tri.buffer), clusterCount: nc, vertexCount: nv, triangleCount: nt };
}
