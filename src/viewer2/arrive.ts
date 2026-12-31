/**
 * 계산에 쓸 형상이 다 올라왔는지(장비 운용의 지반 높이·부재 규격) — 카메라 하나가 보는 구역만 본다. 화면이 따로 받고 있는 다른 곳의 타일은 상관없다.
 * 다 오기 전에는 오차가 몇 m 까지 나는 거친 단계가 대신 그려져 있어, 그것으로 잰 지반 고저차·이격거리는 받는 도중에 달라진다.
 * 받은 것이 아니라 **지금 그려지는 것**을 본다: 라이브러리(3d-tiles-renderer traverseFunctions.js)는 같은 위 타일 아래의 것이 모두 와야 한꺼번에 바꿔 그린다.
 */

/** 내용까지 풀려 그릴 수 있는 상태(3d-tiles-renderer core/renderer/constants.js — 타입 선언에 없다). */
const LOADED = 4;

export interface TileNode {
  geometricError: number;
  refine?: string;
  children?: TileNode[];
  /** 라이브러리가 처음 훑기 전에는 없다. */
  internal?: { loadingState: number; hasContent: boolean; hasUnrenderableContent: boolean };
  /** 마지막으로 훑은 결과: 그려지고 있나 · 이 단계에서 멈추려 하나. */
  traversal?: { visible: boolean; isLeaf: boolean };
  engineData?: { boundingVolume?: { intersectsFrustum(frustum: unknown): boolean } };
}

/** `frustum` 안에 충분히 고운(`fine` — 타일의 오차 m) 형상만, 더 고운 단계가 없으면 그 타일로 그려져 있나. */
export function settled(root: TileNode | null, frustum: unknown, fine: (geometricError: number) => boolean): boolean {
  const inside = (t: TileNode) => t.engineData?.boundingVolume?.intersectsFrustum(frustum) ?? true;
  const walk = (tile: TileNode): boolean => {
    const { internal, traversal, children = [] } = tile;
    if (!internal) return false;
    const kids = children.filter(inside), shown = !!traversal?.visible;
    // 다른 타일셋을 가리키는 마디: 그 목록이 와야 아래를 안다.
    if (internal.hasUnrenderableContent) return internal.loadingState === LOADED && kids.every(walk);
    // ADD: 위 타일과 아래 타일을 함께 그린다.
    if (tile.refine === 'ADD') return (shown || !internal.hasContent) && (fine(tile.geometricError) || kids.every(walk));
    if (shown) return fine(tile.geometricError) || !kids.length;
    if (kids.length) return kids.every(walk);
    // 이 구역에는 내려갈 것이 없는데 그려지지 않는다. 빈 타일이거나, 테두리만 걸친 타일(더 고운 아래 것은 모두 구역 밖 — 라이브러리도 그리지 않는다)이면 됐고,
    // 이 단계에서 그리려는 것이면 아직 오지 않은 것이다.
    return !internal.hasContent || (children.length > 0 && (!fine(tile.geometricError) || !traversal?.isLeaf));
  };
  return !!root && walk(root);
}
