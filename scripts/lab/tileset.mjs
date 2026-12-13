// 신엔진 시험(D41) — tileset.json 읽기(v1 build.mjs · v2 blocks.mjs 공용, 작업자 코드 없음).

/**
 * tileset.json → 지형(항공사진) 단계 트리: 내용이 있는 지형 노드를 너비 우선으로 [{ uri, error, parent, box }].
 * 지형은 덩어리로 바꾸지 않고 파일 그대로 그린다(기존 화면과 같은 지형·같은 단계: 전체 → 구역 → 원본).
 */
export function terrainTree(tileset) {
  const out = [];
  const queue = [{ n: tileset.root, kind: 'root', parent: -1 }];
  while (queue.length) {
    const { n, kind, parent } = queue.shift();
    const k = n.extras?.mir ?? kind;
    let me = parent;
    if (k === 'terrain' && n.content?.uri) {
      me = out.length;
      out.push({ uri: n.content.uri, error: +n.geometricError || 0, parent, box: n.boundingVolume?.box ?? null });
    }
    for (const c of n.children ?? []) queue.push({ n: c, kind: k, parent: me });
  }
  return out;
}

/** tileset.json → 원본 단계(오차 0) 구조물 타일 목록(지형 제외), 트리 순서. */
export function structureLeaves(tileset) {
  const out = [];
  const visit = (n, kind) => {
    const k = n.extras?.mir ?? kind;
    const uri = n.content?.uri;
    if (uri && +n.geometricError === 0 && k !== 'terrain') out.push(uri);
    for (const c of n.children ?? []) visit(c, k);
  };
  visit(tileset.root, 'root');
  return out;
}

