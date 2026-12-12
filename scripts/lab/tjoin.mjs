// 신엔진 시험(D41) v3 빌더 부품 — 부재 사이 T자 이음 고치기(잎 하나 안에서).
//
// 사면 조각·소단처럼 한 면이 여러 부재로 나뉜 곳은 경계선에서 꼭짓점을 함께 쓰지 않는다: 한 부재의 경계 꼭짓점이 다른 부재 경계 변의
// 중간에 닿아 있다(T자). 그러면 두 부재를 따로 줄일 때 경계가 서로 다르게 움직여 멀리서 1~2화소 틈이 벌어진다(확인: 남은 틈 화소 모두 다른 부재 사이).
// 고치기: 그 점에서 상대 변을 나눈다(새 꼭짓점 = 그 점의 원본 위치, 상대 부재의 색·번호). 그러면 두 부재 경계가 같은 점·같은 변을 쓰게 되고
// (dag.mjs 의 「부재 이음」), 단순화가 두 부재의 경계를 함께 움직여 틈이 생기지 않는다. 면 모양은 그대로(점이 원래 변 위 6 mm 안).
// 한 부재 안의 T자는 건드리지 않는다(시험에서 틈으로 나타나지 않음).
import { forCellsAlong, forCellsNear, segParam, ckey, WELD } from './blocklib.mjs';

const CELL = 1; // 열린 변 격자(m)

/**
 * @param {number} nt 삼각형 수(잎의 자기 + 테두리)
 * @param {Uint32Array} triV 삼각형 꼭짓점(잎 꼭짓점 번호)
 * @param {Uint8Array} triFlag 삼각형 표시(1 투명, 2 테두리)
 * @param {ArrayLike<number>} vObj 꼭짓점의 부재 번호
 * @param {Int32Array} cpOf 꼭짓점 → 같은 점 번호
 * @param {Float64Array} cpPos 같은 점 위치(x, y, z)
 * @returns {{ tris: number[], cls: number[], newVerts: { src: number, cp: number }[], splitEdges: number, splitPoints: number }}
 *   tris/cls = 자기 삼각형(나눈 뒤, 잎 꼭짓점 번호 — 새 꼭짓점은 nv + k), newVerts[k] = 새 꼭짓점(색·번호는 src 꼭짓점, 위치는 같은 점 cp)
 */
export function joinTContacts(nt, nv, triV, triFlag, vObj, cpOf, cpPos, tol = WELD, eligible = null) {
  // 1) 부재마다 변 세기(같은 점 번호로) → 열린 변(그 부재 삼각형 하나만 쓰는 변)
  const edges = new Map(); // `${obj}|${lo}|${hi}` → { n, obj, a, b }
  for (let t = 0; t < nt; t++) {
    const obj = vObj[triV[t * 3]];
    if (eligible && !eligible.has(obj)) continue; // 이음 처리 대상 부재만(큰 삼각형으로 된 면 — dag.mjs)
    for (let j = 0; j < 3; j++) {
      const a = cpOf[triV[t * 3 + j]], b = cpOf[triV[t * 3 + ((j + 1) % 3)]];
      if (a === b) continue;
      const lo = a < b ? a : b, hi = a < b ? b : a, k = `${obj}|${lo}|${hi}`;
      const e = edges.get(k);
      if (e) e.n++; else edges.set(k, { n: 1, obj, a: lo, b: hi });
    }
  }
  // 나눌 변 최소 길이(LAB_TJMIN, m): 멀리서 틈이 보이는 곳은 사면·포장처럼 긴 경계선 — 작은 부품끼리의 짧은 이음까지 다 함께 줄이면 비싸다
  const minLen = Number(process.env.LAB_TJMIN || 0);
  const open = [];
  for (const e of edges.values()) {
    if (e.n !== 1) continue;
    if (minLen > 0) { const A = e.a * 3, B = e.b * 3; e.short = Math.hypot(cpPos[B] - cpPos[A], cpPos[B + 1] - cpPos[A + 1], cpPos[B + 2] - cpPos[A + 2]) < minLen; }
    open.push(e);
  }
  if (!open.length) return passThrough(nt, triV, triFlag);
  // 2) 열린 변을 격자에(지나는 칸)
  const grid = new Map();
  open.forEach((e, i) => {
    if (e.short) return; // 짧은 변은 나누지 않는다(점으로는 쓴다)
    const A = e.a * 3, B = e.b * 3;
    forCellsAlong(cpPos[A], cpPos[A + 1], cpPos[A + 2], cpPos[B], cpPos[B + 1], cpPos[B + 2], CELL, (k) => { const l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]); });
  });
  // 3) 열린 점(부재마다) → 다른 부재 열린 변 위(끝점 아님)면 나눌 자리
  const openPts = new Map(); // `${obj}|${cp}` → [obj, cp]
  for (const e of open) { openPts.set(`${e.obj}|${e.a}`, [e.obj, e.a]); openPts.set(`${e.obj}|${e.b}`, [e.obj, e.b]); }
  const splits = new Map(); // 열린 변 번호 → [{ s, cp }]
  let splitPoints = 0;
  const seen = new Set();
  for (const [obj, p] of openPts.values()) {
    const P = p * 3, x = cpPos[P], y = cpPos[P + 1], z = cpPos[P + 2];
    seen.clear();
    let hit = false;
    forCellsNear(x, y, z, tol, CELL, (k) => {
      const l = grid.get(k);
      if (!l) return;
      for (const i of l) {
        if (seen.has(i)) continue;
        seen.add(i);
        const e = open[i];
        if (e.obj === obj || e.a === p || e.b === p) continue;
        const A = e.a * 3, B = e.b * 3;
        const r = segParam(x, y, z, cpPos[A], cpPos[A + 1], cpPos[A + 2], cpPos[B], cpPos[B + 1], cpPos[B + 2]);
        const s = r[0], d = r[1];
        if (d > tol) continue;
        const L = Math.hypot(cpPos[B] - cpPos[A], cpPos[B + 1] - cpPos[A + 1], cpPos[B + 2] - cpPos[A + 2]);
        if (s * L <= tol || (1 - s) * L <= tol) continue; // 끝점 가까이 = 이미 같은 점(맞붙이기)
        const l2 = splits.get(i);
        if (l2) { if (!l2.some((q) => q.cp === p)) l2.push({ s, cp: p }); } else splits.set(i, [{ s, cp: p }]);
        hit = true;
      }
    });
    if (hit) splitPoints++;
  }
  if (!splits.size) return passThrough(nt, triV, triFlag);
  // 변 열쇠 → 나눌 점들(변 a→b 방향 s 순)
  const splitOf = new Map();
  for (const [i, l] of splits) { const e = open[i]; l.sort((u, v) => u.s - v.s); splitOf.set(`${e.obj}|${e.a}|${e.b}`, { a: e.a, pts: l }); }
  // 4) 자기 삼각형 나누기: 변 위 점 하나에서 마주 보는 꼭짓점까지 잘라 둘로, 남은 점이 없을 때까지(넓이 0 삼각형 없이, 감김 방향 그대로)
  const tris = [], cls = [], newVerts = [], newOf = new Map();
  const vertFor = (src, cp) => {
    const k = `${src}|${cp}`;
    let v = newOf.get(k);
    if (v === undefined) { v = nv + newVerts.length; newVerts.push({ src, cp }); newOf.set(k, v); }
    return v;
  };
  // sa = 변 a→b 위 점(a 쪽부터), sb = b→c, sc = c→a
  const emit = (a, b, c, sa, sb, sc, k) => {
    if (sa.length) {
      const m = sa.length >> 1, p = sa[m];
      emit(a, p, c, sa.slice(0, m), [], sc, k);
      emit(p, b, c, sa.slice(m + 1), sb, [], k);
    } else if (sb.length) emit(b, c, a, sb, sc, sa, k);
    else if (sc.length) emit(c, a, b, sc, sa, sb, k);
    else { tris.push(a, b, c); cls.push(k); }
  };
  for (let t = 0; t < nt; t++) {
    if (triFlag[t] & 2) continue;
    const k = triFlag[t] & 1, v = [triV[t * 3], triV[t * 3 + 1], triV[t * 3 + 2]];
    const obj = vObj[v[0]];
    const on = [[], [], []];
    let any = false;
    for (let j = 0; j < 3; j++) {
      const x = v[j], y = v[(j + 1) % 3], a = cpOf[x], b = cpOf[y];
      if (a === b) continue;
      const sp = splitOf.get(`${obj}|${a < b ? a : b}|${a < b ? b : a}`);
      if (!sp) continue;
      any = true;
      const pts = sp.a === a ? sp.pts : sp.pts.slice().reverse(); // x 쪽부터
      for (const q of pts) on[j].push(vertFor(x, q.cp));
    }
    if (!any) { tris.push(v[0], v[1], v[2]); cls.push(k); continue; }
    emit(v[0], v[1], v[2], on[0], on[1], on[2], k);
  }
  return { tris, cls, newVerts, splitEdges: splits.size, splitPoints };
}

function passThrough(nt, triV, triFlag) {
  const tris = [], cls = [];
  for (let t = 0; t < nt; t++) { if (triFlag[t] & 2) continue; tris.push(triV[t * 3], triV[t * 3 + 1], triV[t * 3 + 2]); cls.push(triFlag[t] & 1); }
  return { tris, cls, newVerts: [], splitEdges: 0, splitPoints: 0 };
}

export { ckey };
