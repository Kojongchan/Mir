/**
 * 통합모델이 열리며 「글에 적힌 작업 위치」를 찾아 그 구간만 맞춘다(D44 깊은 연계 — 모델 전체가 아니라).
 *  1) 속성 칸(물량 칸과 같은 것 — 구조물·부위·구간·세부·객체명칭)으로 위치 묶음을 만들고 글과 맞춘다(bimLocate).
 *  2) 교각 번호로 찾았으면 교각 사이 상부를 공간으로 고르고(거더·슬래브 작업), 교각 전체 높이(기초~코핑)가 보이게 한다.
 *  3) 작업 부재를 고르고 옆에서(다리가 뻗은 쪽에 수직, 쌍둥이 구조물 반대쪽) 맞춘다. 땅속(터널·갱)은 지형을 끄고 위를 잘라 안을 보인다.
 *  4) 위험(TBM 위험·수칙 줄의 종류)마다 번호 표시를 그 자리에 그린다(bimHazard).
 *  공정(4D)에서 불러온 작업이면(locate.entries) 그 작업에 연결된 부재를 속성 색인에서 바로 찾아 1)을 건너뛴다(정확).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Box3 } from 'three';
import type { QtyColumns } from '../../viewer/PropSearchIndex';
import { buildLocIndex, resolveLocation, resolveObjects, type LocIndex, type LocResult } from '../../lib/bimLocate';
import { marksBox, placeHazards, type Box6 } from '../../lib/bimHazard';
import type { BimMark, BimPick } from '../../lib/bimView';
import type { TilesViewer } from '../../viewer2/TilesViewer';

export interface Located {
  place: string;
  found: string[];
  /** 구간 없이 구조물 이름만 맞음(넓다). */
  broad: boolean;
  count: number;
  alts: { label: string }[];
  marks: BimMark[];
  clip?: number[];
  terrain?: boolean;
  /** 'links' = 공정(4D) 작업에 연결된 부재로 찾음. */
  via?: 'links';
}

interface Deps {
  locate: BimPick['locate'] | null;
  /** 트리·화면이 준비됨. */
  ready: boolean;
  getViewer: () => TilesViewer | null;
  loadColumns: (onProgress: (done: number, total: number) => void) => Promise<QtyColumns | null>;
  loadBoxes: () => Promise<Float32Array> | null;
  expand: (ids: Iterable<number>) => number[];
  isExcluded: (id: number) => boolean;
  select: (ids: number[]) => void;
  setStatus: (s: string) => void;
  /** 단면 상자(장면 좌표)를 켜고 단면 버튼 상태도 맞춘다. */
  showClip: (box: Box3) => void;
  setTerrain: (on: boolean) => void;
  /** 속성 색인에서 'label value' 항목들의 객체 찾기(4D 작업 연결 부재). */
  lookup?: (entries: string[]) => Promise<Record<string, number[]>>;
}

type Pt = [number, number];
const EMPTY: Box6 = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
const grow = (u: Box6, b: ArrayLike<number>) => { for (let a = 0; a < 3; a++) { u[a] = Math.min(u[a], b[a]); u[a + 3] = Math.max(u[a + 3], b[a + 3]); } return u; };
const ok = (b: Box6) => b.every(Number.isFinite);
const centre = (b: Box6): Pt => [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2];

/** 2D 점들의 주축(길게 뻗은 방향). 점이 모자라거나 둥글면 null. */
function principalAxis(pts: Pt[]): Pt | null {
  if (pts.length < 2) return null;
  const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length, my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y] of pts) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); }
  if (sxx + syy < 1) return null;
  const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return [Math.cos(ang), Math.sin(ang)];
}

/** 상자끼리 3 m 안이면 한 묶음(교각마다 따로). 많으면(1500 넘음) 하나로. */
function clusters(boxes: Box6[], gap = 3): Box6[] {
  if (boxes.length > 1500) return [boxes.reduce((u, b) => grow(u, b), [...EMPTY] as Box6)];
  const parent = boxes.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const near = (a: Box6, b: Box6) => [0, 1, 2].every(k => a[k] - gap <= b[k + 3] && b[k] - gap <= a[k + 3]);
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (near(boxes[i], boxes[j])) parent[find(i)] = find(j);
  const out = new Map<number, Box6>();
  boxes.forEach((b, i) => { const r = find(i); out.set(r, grow(out.get(r) ?? ([...EMPTY] as Box6), b)); });
  return [...out.values()];
}

export function useBimLocate(d: Deps) {
  const [located, setLocated] = useState<Located | null>(null);
  const [missed, setMissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const indexRef = useRef<LocIndex | null>(null);
  const textRef = useRef({ text: '', extra: '' });
  const ran = useRef(false);
  const dRef = useRef(d);
  useEffect(() => { dRef.current = d; });

  /** 찾은 위치를 화면에 — 고르기·맞추기·자르기·위험 표시. */
  const apply = useCallback(async (res: LocResult) => {
    const { getViewer, loadBoxes, expand, isExcluded, select, showClip, setTerrain, locate } = dRef.current;
    const viewer = getViewer();
    const boxes = await loadBoxes();
    if (!viewer || !boxes) return false;
    const boxOf = (ids: Iterable<number>): Box6 => {
      const u = [...EMPTY] as Box6;
      for (const id of expand(ids)) { if (id * 6 + 5 >= boxes.length || Number.isNaN(boxes[id * 6])) continue; grow(u, boxes.subarray(id * 6, id * 6 + 6)); }
      return u;
    };
    let work = res.ids.filter(id => !isExcluded(id));
    // 교각: 번호순 가운데점 → 다리 방향·교각 사이 상부.
    const pierKeys = Object.keys(res.deck?.piers ?? {}).sort((a, b) => Number(a.replace(/^.*\|[A-Z]/, '')) - Number(b.replace(/^.*\|[A-Z]/, '')));
    const pierBoxes = pierKeys.map(k => boxOf(res.deck!.piers[k])).filter(ok);
    let axis: Pt | null = principalAxis(pierBoxes.map(centre));
    if (res.deck) {
      const sample = res.deck.ids.length > 600 ? res.deck.ids.filter((_, i) => i % Math.ceil(res.deck!.ids.length / 600) === 0) : res.deck.ids;
      const deckBoxes = sample.map(id => boxOf([id])).filter(ok);
      if (!axis) axis = principalAxis(deckBoxes.map(centre));
      if (res.deck.want && axis && pierBoxes.length) {
        const o = centre(pierBoxes[0]);
        const ts = pierBoxes.map(b => { const c = centre(b); return (c[0] - o[0]) * axis![0] + (c[1] - o[1]) * axis![1]; });
        const lo = Math.min(...ts) - (pierBoxes.length === 1 ? 15 : 1), hi = Math.max(...ts) + (pierBoxes.length === 1 ? 15 : 1);
        const between = res.deck.ids.filter(id => {
          const b = boxOf([id]);
          if (!ok(b)) return false;
          const c = centre(b), t = (c[0] - o[0]) * axis![0] + (c[1] - o[1]) * axis![1];
          const lat = Math.abs((c[0] - o[0]) * axis![1] - (c[1] - o[1]) * axis![0]);
          return t >= lo && t <= hi && lat <= 15;
        }).filter(id => !isExcluded(id));
        work = [...new Set([...work, ...between])];
      }
    }
    if (!work.length) return false;
    const each = work.length <= 1500 ? work.map(id => boxOf([id])).filter(ok) : [boxOf(work)];
    const workBox = each.reduce((u, b) => grow(u, b), [...EMPTY] as Box6);
    if (!ok(workBox)) return false;
    if (!axis) axis = principalAxis(each.map(centre));
    // 바닥: 땅 위 구조물은 작업 부재 둘레에서 아래로 재 본 실제 지면(지형·도로 — 기초·말뚝은 땅속이라 쓰지 않는다).
    // 못 재면 교각의 가장 긴 부재(기둥) 아래, 땅속이면 바닥 조금 위, 아니면 맨 아래.
    let ground = workBox[2];
    const cl = clusters(each);
    const probes: number[] = [];
    if (!res.underground) {
      for (const b of cl.slice(0, 8)) {
        const [cx, cy] = centre(b), hx = (b[3] - b[0]) / 2 + 4, hy = (b[4] - b[1]) / 2 + 4;
        for (const [dx, dy] of [[hx, 0], [-hx, 0], [0, hy], [0, -hy]]) {
          const z = viewer.groundAt(cx + dx, cy + dy, b[2] + (b[5] - b[2]) * 0.6);
          if (z !== null && z < b[5] - 0.5) probes.push(z);
        }
      }
    }
    if (probes.length >= 2) {
      probes.sort((a, b) => a - b);
      ground = probes[Math.floor(probes.length / 2)];
    } else if (pierKeys.length) {
      const gs = pierKeys.map(k => {
        const ms = res.deck!.piers[k].map(id => boxOf([id])).filter(ok);
        const tall = ms.sort((a, b) => (b[5] - b[2]) - (a[5] - a[2]))[0];
        return tall ? tall[2] : NaN;
      }).filter(Number.isFinite).sort((a, b) => a - b);
      if (gs.length) ground = gs[Math.floor(gs.length / 2)];
    } else if (res.underground) ground = workBox[2] + 0.3;
    // 위험 표시(구조물 전체로 넓으면 자리가 의미 없어 그리지 않는다).
    const marks = res.broad || !locate ? [] : placeHazards(locate.hazards, { clusters: cl, ground, underground: res.underground });
    // 화면 맞춤: 작업 부재 + 교각 전체 높이 + 표시.
    const frame = [...workBox] as Box6;
    for (const b of pierBoxes) grow(frame, b);
    // 땅속 기초·말뚝까지 맞추면 멀고 낮아진다 — 땅 위는 지면 조금 아래까지만.
    if (!res.underground) frame[2] = Math.max(frame[2], Math.min(ground - 2, workBox[2]));
    const fit = marksBox(frame, marks);
    const twinBox = res.twin.length ? boxOf(res.twin) : null;
    const away: [number, number, number] | null = twinBox && ok(twinBox) ? [...centre(twinBox), (twinBox[2] + twinBox[5]) / 2] : null;
    let clip: number[] | undefined, terrain: boolean | undefined;
    if (res.underground) {
      // 땅속: 지형을 끄고 위쪽을 잘라(천장 40 %) 안을 보인다.
      clip = [workBox[0] - 8, workBox[1] - 8, workBox[2] - 3, workBox[3] + 8, workBox[4] + 8, workBox[2] + 0.62 * (workBox[5] - workBox[2])];
      terrain = false;
      setTerrain(false);
      showClip(viewer.sceneBoxOf(clip));
    }
    select(work);
    viewer.setMarks(marks);
    viewer.frameSide(fit, axis, res.underground ? 55 : 25, away);
    setLocated({ place: res.place, found: res.found, broad: res.broad, count: work.length, alts: res.alts.map(a => ({ label: a.label })), marks, clip, terrain, via: res.via });
    return true;
  }, []);

  const ensureIndex = useCallback(async () => {
    if (indexRef.current) return indexRef.current;
    const { loadColumns, setStatus } = dRef.current;
    setStatus('작업 위치를 찾는 중… 모델 속성을 읽습니다');
    const cols = await loadColumns((done, total) => setStatus(`작업 위치를 찾는 중… 모델 속성 ${done}/${total}`));
    if (!cols) throw new Error('모델 속성을 읽지 못했습니다.');
    indexRef.current = buildLocIndex(cols);
    return indexRef.current;
  }, []);

  const run = useCallback(async (text: string, extra = '', entries?: string[], label = '') => {
    const { setStatus, lookup } = dRef.current;
    setBusy(true); setMissed(false);
    try {
      const index = await ensureIndex();
      textRef.current = { text, extra };
      // 공정(4D) 작업에 연결된 부재로 먼저(정확) — 못 찾으면 글로.
      if (entries?.length && lookup) {
        setStatus('4D 공정에 연결된 부재를 찾는 중…');
        const found = await lookup(entries);
        const ids = [...new Set(Object.values(found).flat())];
        const byObj = resolveObjects(index, ids, label);
        if (byObj && await apply(byObj)) { setStatus(`작업 위치(4D 공정 연결 부재 ${byObj.ids.length}개): ${byObj.place}`); return; }
      }
      const res = resolveLocation(index, text, extra);
      if (!res || !(await apply(res))) {
        setMissed(true); setLocated(null);
        setStatus('글에서 작업 위치를 찾지 못했습니다 — 부재를 직접 고르세요.');
        return;
      }
      setStatus(res.broad ? '구간이 글에 없어 구조물 전체를 보여 줍니다.' : `작업 위치: ${res.place}`);
    } catch (e) {
      setMissed(true);
      setStatus(`작업 위치를 찾지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(false); }
  }, [apply, ensureIndex]);

  useEffect(() => {
    if (!d.locate || !d.ready || ran.current) return;
    ran.current = true;
    void run(d.locate.text, d.locate.extra ?? '', d.locate.entries, d.locate.label ?? '');
  }, [d.locate, d.ready, run]);

  /** 다른 후보(상선만·하선만…) — 글에 그 말을 더해 다시 찾는다. */
  const chooseAlt = useCallback((label: string) => {
    void run(`${textRef.current.text} ${label.replace(/만$/, '')}`, textRef.current.extra);
  }, [run]);

  return { located, missed, busy, chooseAlt };
}

/** 저장된 화면을 다시 열 때(「3D에서 보기」): 단면 상자·지형·위험 표시를 되살린다. */
export function restoreBimView(viewer: TilesViewer, v: { clip?: number[]; terrain?: boolean; marks?: BimMark[] }, showClip: (box: Box3) => void, setTerrain: (on: boolean) => void): void {
  if (v.terrain === false) setTerrain(false);
  if (v.clip?.length === 6 && v.clip.every(Number.isFinite)) showClip(viewer.sceneBoxOf(v.clip));
  if (v.marks?.length) viewer.setMarks(v.marks);
}

