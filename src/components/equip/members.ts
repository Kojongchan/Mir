/**
 * 모델에서 인양 부재 읽기(D57·D59): 고른 객체 → 속성이 있는 부재(요소) → 이름·규격·위치·중량·형상. 화면(React)과 따로 — useEquip 이 쓴다.
 */
import type { Spot } from '../../lib/equip/lift';
import type { Vec3 } from '../../lib/equip/machines';
import { lieOf, matches, planBox, weightOf, type PropRow, type Weight } from '../../lib/equip/member';
import type { ModelTree } from '../../viewer/ModelTree';
import type { TilesViewer } from '../../viewer2/TilesViewer';
import type { ObjectProps } from '../model/PropertyPanel';

export interface ModelHost {
  viewer: TilesViewer;
  tree: ModelTree;
  boxes: () => Promise<Float32Array> | null;
  loadProps: (id: number) => Promise<ObjectProps | null>;
}

/** 인양 부재 하나(한 번에 함께 드는 것). */
export interface Member {
  key: string;
  /** 모델의 요소(속성이 있는 마디)와 그 아래 형상 전부. */
  ids: number[];
  all: Set<number>;
  name: string;
  size: Vec3;
  place: Spot;
  weight: Weight | null;
  /** 단면 높이와, 길이 방향으로 오르는 높이 m(비탈지게 놓인 부재 — size[2] 는 둘을 합친 높이). */
  depth: number;
  rise: number;
  /** 거치된 형상(모델 좌표): 세모꼴의 점과 색. */
  points: Float32Array;
  colours: Float32Array;
  /** 상세 형상을 끝까지 받지 못했다 — 규격·위치가 어림이다. */
  loose: boolean;
}

/** 요소와 그 속성 줄(가까운 마디부터). */
export interface Element { id: number; rows: PropRow[] }

const IS_ELEMENT = /^(체적|volume|IfcGUID)$/i;
/** 트리의 큰 마디를 골랐을 때 펼쳐 볼 형상 마디 수. */
const SPREAD = 400;
/** 상세 형상을 한 번에 받아 올 구역의 크기 m, 그때의 형상 오차 m. 화면에 와 있는 형상이 원본의 상자(objects.bin)와 SAME m 넘게 다르면 아직 거친 단계다. */
const PATCH = 90, FINE = 0.04, SAME = 0.05;

/** 형상 마디에는 재료만 있고 체적은 그 위 요소에 있다 — 가까운 것부터 올라가며 모은다. 요소를 못 찾으면 `found` 가 거짓. */
async function climb(host: ModelHost, id: number): Promise<Element & { found: boolean }> {
  const rows: PropRow[] = [];
  for (const n of [...host.tree.path(id)].reverse().slice(0, 5)) {
    const p = ((await host.loadProps(n))?.p ?? []) as PropRow[];
    rows.push(...p);
    if (p.some(([, l]) => IS_ELEMENT.test(l.trim()))) return { id: n, rows, found: true };
  }
  return { id, rows, found: false };
}

/** 고른 객체들 → 요소들(겹치지 않게). `spread` 면 유형·파일 같은 묶음 마디를 그 아래 요소들로 펼친다. */
export async function elementsOf(host: ModelHost, picked: readonly number[], spread = false): Promise<Element[]> {
  const out = new Map<number, Element>();
  for (const id of picked) {
    const e = await climb(host, id);
    if (e.found || !spread || !host.tree.childCount(id)) { if (!out.has(e.id)) out.set(e.id, e); continue; }
    const leaves = host.tree.subtree(id).filter((n) => !host.tree.childCount(n) && !host.tree.isExcluded(n));
    if (leaves.length > SPREAD) throw new Error('선택 범위가 넓습니다. 인양할 부재 또는 부재 유형을 선택하세요.');
    for (const leaf of leaves) { const x = await climb(host, leaf); if (x.found && !out.has(x.id)) out.set(x.id, x); }
  }
  return [...out.values()];
}

/** 객체 상자(objects.bin)를 합친 것. 없으면 null. */
export function boxOf(boxes: Float32Array, ids: Iterable<number>): number[] | null {
  const u = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const id of ids) {
    const b = boxes.subarray(id * 6, id * 6 + 6);
    if (b.length < 6 || !Number.isFinite(b[0])) continue;
    for (let a = 0; a < 3; a++) { u[a] = Math.min(u[a], b[a]); u[a + 3] = Math.max(u[a + 3], b[a + 3]); }
  }
  return u[0] < Infinity ? u : null;
}
const BOX_FACES = [[0, 1, 2, 0, 2, 3], [4, 5, 6, 4, 6, 7]];
/** 상자의 밑면·윗면 세모꼴 — 형상을 못 받았을 때. */
const boxPoints = (b: readonly number[]): number[] => { const c = [[0, 1, 2], [3, 1, 2], [3, 4, 2], [0, 4, 2], [0, 1, 5], [3, 1, 5], [3, 4, 5], [0, 4, 5]].map((i) => i.map((k) => b[k])); return BOX_FACES.flat().flatMap((i) => c[i]); };

type Shape = { points: number[]; colours: number[] };
/** 화면(받아 둔 타일)의 형상을 묶음마다 나눈다. */
function shapesOf(host: ModelHost, sets: readonly ReadonlySet<number>[], geo = host.viewer.objectMesh(new Set(sets.flatMap((s) => [...s])))): Shape[] {
  const out = sets.map((): Shape => ({ points: [], colours: [] })), of = new Map<number, number>();
  sets.forEach((s, k) => { for (const id of s) of.set(id, k); });
  if (!geo) return out;
  const p = geo.getAttribute('position').array, c = geo.getAttribute('color').array;
  (geo.userData.ids as number[]).forEach((id, t) => { const o = out[of.get(id) ?? -1]; if (o) for (let i = t * 9; i < t * 9 + 9; i++) { o.points.push(p[i]); o.colours.push(c[i]); } });
  geo.dispose();
  return out;
}

/** 부재 묶음마다의 지금 형상(더 고운 타일이 왔을 수 있다) — 없으면 처음 읽은 것. */
export function freshShapes(host: ModelHost, members: readonly Member[]): { points: Float32Array; colours: Float32Array }[] {
  return shapesOf(host, members.map((m) => m.all)).map((s, k) => (s.points.length >= members[k].points.length ? { points: new Float32Array(s.points), colours: new Float32Array(s.colours) } : members[k]));
}

/**
 * 요소 묶음마다 부재 하나를 읽는다. `live` 가 거짓이 되면(그 사이 다른 일을 시작함) null. `was` 는 저장된 계획의 위치 — 모델에서 못 읽을 때 쓴다.
 * 규격은 원본과 같은 형상으로만 잰다: 화면 밖이거나 멀어서 거친 단계로 와 있는 부재는 그 자리를 위에서 보며 상세 형상을 받아 온다.
 */
export async function readMembers(host: ModelHost, groups: readonly (readonly Element[])[], live: () => boolean, was?: readonly { place: Spot; size: Vec3 }[]): Promise<Member[] | null> {
  const { viewer, tree } = host, sets = groups.map((g) => new Set(g.flatMap((e) => tree.subtree(e.id)))), shapes = shapesOf(host, sets), loose = new Set<number>();
  const boxes = await host.boxes()?.catch(() => null) ?? null, real = sets.map((s) => (boxes ? boxOf(boxes, s) : null));
  if (!live()) return null;
  const poor = (k: number) => { const { points } = shapes[k], b = real[k]; return !points.length || (!!b && !matches(points, b, SAME)); };
  if (boxes) {
    // 가까운 것끼리 묶어 한 구역씩 — 멀리 떨어진 부재를 한꺼번에 덮는 큰 구역을 곱게 받지 않게.
    const gone = real.flatMap((b, k) => (b && poor(k) ? [{ k, b }] : [])).sort((a, b) => a.b[0] - b.b[0] || a.b[1] - b.b[1]), patches: { of: number[]; b: number[] }[] = [];
    for (const { k, b } of gone) {
      const fits = patches.find((p) => Math.max(p.b[2], b[3]) - Math.min(p.b[0], b[0]) <= PATCH && Math.max(p.b[3], b[4]) - Math.min(p.b[1], b[1]) <= PATCH);
      if (fits) { fits.of.push(k); fits.b = [Math.min(fits.b[0], b[0]), Math.min(fits.b[1], b[1]), Math.max(fits.b[2], b[3]), Math.max(fits.b[3], b[4])]; } else patches.push({ of: [k], b: [b[0], b[1], b[3], b[4]] });
    }
    for (const { of, b } of patches) {
      const some = of.map((k) => sets[k]), got = await viewer.objectMeshIn([b[0] - 2, b[1] - 2, b[2] + 2, b[3] + 2], new Set(some.flatMap((s) => [...s])), FINE);
      if (!live()) { got?.mesh?.dispose(); return null; }
      if (got?.mesh) shapesOf(host, some, got.mesh).forEach((s, i) => { if (s.points.length) shapes[of[i]] = s; });
      if (!got?.whole) for (const k of of) if (poor(k)) loose.add(k);
    }
    real.forEach((b, k) => { if (b && !shapes[k].points.length && !was?.[k]) { const points = boxPoints(b); shapes[k] = { points, colours: points.map(() => 0.6) }; } });
  }
  return groups.map((own, k): Member => {
    const { points, colours } = shapes[k], now = points.length ? planBox(points) : null, old = was?.[k], box = now ?? (old && { at: old.place.at, turn: old.place.turn, size: old.size }), lie = now ? lieOf(points, now) : box && { depth: box.size[2], rise: 0 };
    if (!box || !lie) throw new Error('이 부재의 위치를 읽지 못했습니다.');
    const known = own.map((e) => weightOf(e.rows)).filter((w): w is Weight => !!w), ids = own.map((e) => e.id);
    return {
      key: ids.join(), ids, all: sets[k], name: `${tree.name(ids[0])}${ids.length > 1 ? ` 외 ${ids.length - 1}개` : ''}`,
      size: box.size.map((v) => Math.max(0.1, v)) as Vec3, place: { at: box.at, turn: box.turn }, depth: lie.depth, rise: lie.rise, points: new Float32Array(points), colours: new Float32Array(colours), loose: loose.has(k),
      weight: known.length ? { t: known.reduce((s, w) => s + w.t, 0), how: ids.length === 1 ? known[0].how : `부재 ${ids.length}개 합계${known.length < ids.length ? ` — ${ids.length - known.length}개는 체적 정보가 없어 제외` : ''}` } : null,
    };
  });
}

/** 같은 유형의 다른 부재 — 모델 트리에서 같은 유형 마디 바로 아래에 있는 것. 상자 가운데의 밑면을 함께. */
export function siblingsOf(tree: ModelTree, boxes: Float32Array, element: number): { id: number; at: Vec3 }[] {
  return Array.from(tree.children(tree.parent[element])).flatMap((id) => {
    const b = id === element || tree.isExcluded(id) ? null : boxOf(boxes, tree.subtree(id));
    return b ? [{ id, at: [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, b[2]] as Vec3 }] : [];
  });
}
