/**
 * 위험 표시 자리 정하기(D44 깊은 연계): 찾은 작업 부재의 상자(모델 좌표, Z 위)와 위험 종류 → 번호 붙은 표시(BimMark).
 *  · 고소·추락: 작업 부재 윗면 테두리(단부) — 빨강 선
 *  · 낙하·비래: 작업 부재 아래 바닥 구역(높이의 1/4, 3~12 m 여유) — 출입 통제
 *  · 양중·크레인 / 장비·차량: 작업 구역 둘레 원(인양 반경·장비 작업 반경)
 *  · 굴착·사면: 바닥 둘레(굴착면 가장자리)
 *  · 화기·용접: 작업 높이에서 반경 11 m 원(불티 비산 — 그 안 가연물 제거)
 *  · 전기·밀폐·터널·교량·철근콘크리트: 번호만(자리 표시)
 * 폭염·한랭·강풍·공통·정리정돈은 현장 전체라 표시 없이 범례에만 둔다. 순수 함수.
 */
import type { BimMark } from './bimView';

export type Box6 = [number, number, number, number, number, number];

type Shape = BimMark['shape'] | 'none';
/** 위험 종류별 이름·색·모양·설명 — 범례(2D)와 3D 표시가 같이 쓴다. */
export const HAZARD_STYLE: Record<string, { label: string; color: string; shape: Shape; note: string }> = {
  fall: { label: '추락', color: '#dc2626', shape: 'edge', note: '단부·개구부 — 안전대 체결' },
  bridge: { label: '교량 상부', color: '#db2777', shape: 'pin', note: '거더 상부 이동 — 안전대 부착설비 사용' },
  falling: { label: '낙하물', color: '#e11d48', shape: 'zone', note: '하부 출입 통제' },
  lift: { label: '인양', color: '#ea580c', shape: 'ring', note: '작업반경 — 인양물 하부 출입 금지' },
  equip: { label: '장비', color: '#d97706', shape: 'ring', note: '장비 작업반경 — 접근 금지' },
  excav: { label: '굴착면', color: '#ca8a04', shape: 'edge', note: '굴착면 단부 — 자재 적치 금지' },
  fire: { label: '화기', color: '#c2410c', shape: 'ring', note: '반경 11 m 가연물 제거' },
  elec: { label: '감전', color: '#7c3aed', shape: 'pin', note: '감전 주의 — 전선·분전반' },
  confined: { label: '밀폐', color: '#0891b2', shape: 'pin', note: '산소·유해가스 농도 측정 후 출입' },
  tunnel: { label: '막장', color: '#0d9488', shape: 'pin', note: '막장 접근 금지·환기 확인' },
  concrete: { label: '거푸집', color: '#2563eb', shape: 'pin', note: '거푸집·동바리 상태 확인' },
  heat: { label: '폭염', color: '#f97316', shape: 'none', note: '' },
  cold: { label: '한랭', color: '#0284c7', shape: 'none', note: '' },
  weather: { label: '강풍·우천', color: '#475569', shape: 'none', note: '' },
  common: { label: '공통', color: '#475569', shape: 'none', note: '' },
  tidy: { label: '정리정돈', color: '#475569', shape: 'none', note: '' },
};
export const hazardStyle = (cat: string) => HAZARD_STYLE[cat] ?? { label: '위험', color: '#dc2626', shape: 'pin' as Shape, note: '' };
/** 3D 에 자리를 표시하는 위험인가(현장 전체 위험은 범례에만). */
export const isPlaced = (cat: string) => hazardStyle(cat).shape !== 'none';

const union = (bs: readonly Box6[]): Box6 => {
  const u: Box6 = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const b of bs) for (let a = 0; a < 3; a++) { u[a] = Math.min(u[a], b[a]); u[a + 3] = Math.max(u[a + 3], b[a + 3]); }
  return u;
};
const rect = (b: Box6, z: number, m = 0) => [b[0] - m, b[1] - m, z, b[3] + m, b[1] - m, z, b[3] + m, b[4] + m, z, b[0] - m, b[4] + m, z];
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export interface HazardGeometry {
  /** 작업 부재 묶음(교각마다 등)의 상자. */
  clusters: Box6[];
  /** 바닥 높이(추정). */
  ground: number;
  /** 땅속(터널·갱) — 장비·인양 반경 원은 구간 전체를 덮어 뜻이 없어 번호만. */
  underground?: boolean;
}

/**
 * 위험 종류(나온 순서)마다 번호 표시 하나. 같은 종류는 한 번호로 묶는다(refs 에 항목 id 모두).
 * 현장 전체 위험(폭염 등)은 번호 없이 빠진다.
 */
export function placeHazards(specs: readonly { cat: string; refs: readonly string[] }[], g: HazardGeometry): BimMark[] {
  if (!g.clusters.length) return [];
  const U = union(g.clusters);
  const ground = Number.isFinite(g.ground) ? g.ground : U[2];
  const cx = (U[0] + U[3]) / 2, cy = (U[1] + U[4]) / 2;
  const half = Math.hypot(U[3] - U[0], U[4] - U[1]) / 2;
  const height = Math.max(1, U[5] - ground);
  const merged = new Map<string, string[]>();
  for (const s of specs) if (isPlaced(s.cat)) merged.set(s.cat, [...(merged.get(s.cat) ?? []), ...s.refs]);
  const marks: BimMark[] = [];
  // 같은 자리에 번호가 겹치지 않게 원 둘레·모서리를 돌아가며 쓴다.
  let pinCorner = 0, ringTurn = 0;
  const corners: [number, number][] = [[U[3], U[4]], [U[0], U[4]], [U[3], U[1]], [U[0], U[1]]];
  const mid = g.clusters[Math.floor(g.clusters.length / 2)];
  for (const [cat, refs] of merged) {
    const st = hazardStyle(cat);
    const base = { n: marks.length + 1, cat, label: st.label, note: st.note, refs: [...new Set(refs)] };
    if (cat === 'fall') {
      marks.push({ ...base, shape: 'edge', polys: g.clusters.map(b => rect(b, b[5] + 0.15)), at: [(mid[0] + mid[3]) / 2, (mid[1] + mid[4]) / 2, mid[5] + 1.2] });
    } else if (cat === 'excav') {
      marks.push({ ...base, shape: 'edge', polys: [rect(U, ground + 0.6, 1.5)], at: [U[3] + 1.5, U[1] - 1.5, ground + 1.2] });
    } else if (cat === 'falling') {
      const m = clamp(height * 0.25, 3, 12);
      marks.push({ ...base, shape: 'zone', polys: [rect(U, ground + 0.6, m)], at: [cx, cy, ground + 1.2] });
    } else if (st.shape === 'ring' && !(g.underground && cat !== 'fire')) {
      const r = cat === 'fire' ? 11 : cat === 'lift' ? Math.max(half + 5, 12) : Math.max(half + 10, 15);
      const z = cat === 'fire' ? U[5] : ground + 0.6;
      const ang = [Math.PI / 4, (5 * Math.PI) / 4, (3 * Math.PI) / 4, (7 * Math.PI) / 4][ringTurn++ % 4];
      marks.push({ ...base, shape: 'ring', c: [cx, cy, z], r, at: [cx + Math.cos(ang) * r, cy + Math.sin(ang) * r, z + 0.8] });
    } else {
      // 땅속(터널·갱)은 잘라 낸 안쪽에 — 긴 방향을 따라 나란히(위쪽 모서리는 잘려 나가 화면 밖).
      if (g.underground) {
        const t = [0.5, 0.3, 0.7, 0.15, 0.85][pinCorner++ % 5], long = U[3] - U[0] >= U[4] - U[1];
        const x = long ? U[0] + (U[3] - U[0]) * t : cx, y = long ? cy : U[1] + (U[4] - U[1]) * t;
        marks.push({ ...base, shape: 'pin', at: [x, y, U[2] + (U[5] - U[2]) * 0.45] });
        continue;
      }
      const inside = cat === 'tunnel' || cat === 'confined';
      const [x, y] = inside ? [cx, cy] : corners[pinCorner++ % corners.length];
      marks.push({ ...base, shape: 'pin', at: [x, y, inside ? (U[2] + U[5]) / 2 : U[5] + 1.5] });
    }
  }
  return marks;
}

/** 표시까지 들어가게 화면에 맞출 상자(반경 원은 일부만 — 작업 부재가 작아지지 않게). */
export function marksBox(work: Box6, marks: readonly BimMark[]): Box6 {
  const u: Box6 = [...work];
  for (const m of marks) {
    for (const p of m.polys ?? []) for (let i = 0; i + 2 < p.length; i += 3) {
      u[0] = Math.min(u[0], p[i]); u[1] = Math.min(u[1], p[i + 1]); u[2] = Math.min(u[2], p[i + 2]);
      u[3] = Math.max(u[3], p[i]); u[4] = Math.max(u[4], p[i + 1]); u[5] = Math.max(u[5], p[i + 2]);
    }
    for (let a = 0; a < 3; a++) { u[a] = Math.min(u[a], m.at[a]); u[a + 3] = Math.max(u[a + 3], m.at[a]); }
  }
  return u;
}
