/**
 * 장비 운용(D57)의 흐름: 부재를 고르면 → 무게·크기를 모델에서 읽고 → 둘레를 위에서 내려다본 높이 지도를 만들고 → 들어 올릴 자리를 잡고
 * → 작은 크레인부터 세울 자리를 찾아(한 대로 안 되면 두 대로) → 가장 좋은 것을 세워 검토한다. 사람은 그다음 옮기고 바꾸면 된다.
 * 바뀔 때마다 앞의 계산은 그만두고 새로 한다.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { BimView } from '../../lib/bimView';
import { drivable, type HeightMap } from '../../lib/equip/heights';
import { LIMITS, checkLift, footing, groundOf, slingFor, timeline, worst, type Ground, type Limits, type LiftPlan, type PowerLine, type Spot, type Stand } from '../../lib/equip/lift';
import { isCrane, loadMachines, type ChartColumn, type Crane, type Machine, type Vec3 } from '../../lib/equip/machines';
import { above, planBox, weightOf, type PropRow, type Weight } from '../../lib/equip/member';
import { getPlan, listPlans, removePlan, savePlan, type PlanHead, type SavedPlan } from '../../lib/equip/plans';
import { areaFor, findYard, suggest, suggestCranes, type Found } from '../../lib/equip/suggest';
import { errMessage } from '../../lib/errors';
import type { ModelTree } from '../../viewer/ModelTree';
import type { TilesViewer } from '../../viewer2/TilesViewer';
import type { ObjectProps } from '../model/PropertyPanel';
import { EquipStage } from './stage';

export interface EquipHost {
  viewer: TilesViewer | null;
  tree: ModelTree | null;
  projectId: string;
  author: string;
  selection: readonly number[];
  setSelection: (ids: number[]) => void;
  boxes: () => Promise<Float32Array> | null;
  loadProps: (id: number) => Promise<ObjectProps | null>;
  externalOf: (id: number) => Promise<string | null>;
  findExternal: (ids: string[]) => Promise<ReadonlyMap<string, number>>;
  /** 아직 없는 것으로 볼 객체(화면에서 숨긴다). */
  onHide: (ids: number[]) => void;
  /** 다음 클릭을 가져간다(3D 위 한 점) — 처리했으면 true. */
  clicks: MutableRefObject<((x: number, y: number) => boolean) | null>;
}

/** 고른 부재. */
export interface Member {
  /** 모델의 요소(속성이 있는 마디)와 그 아래 형상 전부. */
  ids: number[];
  all: Set<number>;
  name: string;
  size: Vec3;
  place: Spot;
  weight: Weight | null;
  /** 부재 위에 놓일 것(바닥판·궤도 …). */
  over: number[];
}

/** 지금 3D 에서 무엇을 찍는 중인가. */
export type Picking = 'member' | 'yard' | 'stand' | 'line' | null;
export type PairMode = 'auto' | 'one' | 'two';

/** 부재 하나가 이보다 길어야 두 대로 드는 것을 생각한다 m. */
const LONG = 8;
/** 트레일러 짐칸 높이 m. */
const DECK = 1.55;
const REACH = 72, CELL = 0.3;
const round1 = (v: number) => Math.round(v * 10) / 10;

export function useEquip(host: EquipHost) {
  const { viewer, tree, projectId } = host;
  const at = useRef(host);
  at.current = host;
  const [machines, setMachines] = useState<Machine[]>([]);
  const [credit, setCredit] = useState('');
  const [note, setNote] = useState(''), [error, setError] = useState('');
  const [picking, setPicking] = useState<Picking>('member');
  const [member, setMember] = useState<Member | null>(null);
  const [load, setLoad] = useState(0), [gear, setGear] = useState(1), [sling, setSling] = useState(3), [how, setHow] = useState('');
  const [hideAbove, setHideAbove] = useState(true), [onTruck, setOnTruck] = useState(true);
  const [yard, setYard] = useState<Spot | null>(null);
  const [pairMode, setPairMode] = useState<PairMode>('auto'), [pair, setPair] = useState(false);
  const [limits, setLimits] = useState<Limits>(LIMITS);
  const [lines, setLines] = useState<PowerLine[]>([]);
  const [map, setMap] = useState<HeightMap | null>(null), [photo, setPhoto] = useState<Blob | null>(null);
  const [found, setFound] = useState<Found[]>([]), [finding, setFinding] = useState(false), [asked, setAsked] = useState(0);
  const [craneId, setCraneId] = useState<string | null>(null), [stands, setStands] = useState<Stand[]>([]);
  const [chart, setChart] = useState<{ name: string; columns: ChartColumn[] } | null>(null);
  const [time, setTime] = useState(1), [playing, setPlaying] = useState(false);
  const [plans, setPlans] = useState<PlanHead[]>([]), [planId, setPlanId] = useState<string | null>(null), [title, setTitle] = useState(''), [day, setDay] = useState<string | null>(null), [memo, setMemo] = useState('');
  const [saving, setSaving] = useState(false), [dirty, setDirty] = useState(false);
  const stage = useRef<EquipStage | null>(null);
  const [stageOn, setStageOn] = useState(false);
  /** 사람이 크레인을 고르거나 옮겼다 — 자리 찾기가 끝나도 그대로 둔다. */
  const mine = useRef(false);

  useEffect(() => { let alive = true; loadMachines().then((l) => { if (alive) { setMachines(l.machines); setCredit(l.credit); } }).catch((e) => { if (alive) setError(errMessage(e)); }); return () => { alive = false; }; }, []);
  useEffect(() => {
    if (!viewer) return;
    const s = new EquipStage(viewer);
    stage.current = s; setStageOn(true);
    return () => { stage.current = null; setStageOn(false); s.dispose(); };
  }, [viewer]);
  const reload = useCallback(() => { listPlans(projectId).then(setPlans).catch((e) => setError(`저장한 계획을 읽지 못했습니다: ${errMessage(e)}`)); }, [projectId]);
  useEffect(reload, [reload]);

  // ── ① 부재 ────────────────────────────────────────────────────────────────────────────────────────────────────
  const reading = useRef(0);
  /** 3D 에서 고른 것 → 속성이 있는 부재로 올라가 이름·크기·무게를 읽는다. */
  const readMember = useCallback(async (picked: readonly number[], keep?: SavedPlan) => {
    const { viewer: v, tree: t } = at.current, seq = ++reading.current;
    if (!v || !t || !picked.length) return;
    setNote('부재의 크기와 무게를 읽는 중…'); setError('');
    try {
      const ids: number[] = [], rows: PropRow[][] = [];
      for (const id of picked.slice(0, 40)) {
        // 형상 마디에는 재료만 있고 체적은 그 위 요소에 있다 — 가까운 것부터 올라가며 모은다.
        const chain = [...t.path(id)].reverse(), own: PropRow[] = [];
        let element = id;
        for (const n of chain.slice(0, 5)) {
          const p = await at.current.loadProps(n);
          own.push(...((p?.p ?? []) as PropRow[]));
          if ((p?.p ?? []).some(([, l]) => /^(체적|volume)$/i.test(l) || /^IfcGUID$/i.test(l))) { element = n; break; }
        }
        if (!ids.includes(element)) { ids.push(element); rows.push(own); }
      }
      if (seq !== reading.current) return;
      const all = new Set(ids.flatMap((id) => Array.from(t.subtree(id))));
      let geo = v.objectMesh(all);
      if (!geo) { await v.settle(6000); geo = v.objectMesh(all); }
      if (seq !== reading.current) return;
      const boxes = await at.current.boxes();
      let points: ArrayLike<number> | null = geo ? geo.getAttribute('position').array : null;
      geo?.dispose();
      if (!points && boxes) { const out: number[] = []; for (const id of all) { const b = boxes.subarray(id * 6, id * 6 + 6); if (b.length === 6 && Number.isFinite(b[0])) for (const x of [0, 3]) for (const y of [1, 4]) for (const z of [2, 5]) out.push(b[x], b[y], b[z]); } points = out; }
      const box = points ? planBox(points) : null;
      if (!box) throw new Error('이 부재의 위치를 읽지 못했습니다.');
      const weights = rows.map((r) => weightOf(r)), known = weights.filter((w): w is Weight => !!w);
      const weight: Weight | null = known.length ? { t: known.reduce((s, w) => s + w.t, 0), how: ids.length === 1 ? known[0].how : `부재 ${ids.length}개 합계${known.length < ids.length ? ` — ${ids.length - known.length}개는 체적이 없어 빠짐` : ''}` } : null;
      const size: Vec3 = [Math.max(0.1, box.size[0]), Math.max(0.1, box.size[1]), Math.max(0.1, box.size[2])], place: Spot = { at: box.at, turn: box.turn };
      const next: Member = { ids, all, name: `${t.name(ids[0])}${ids.length > 1 ? ` 외 ${ids.length - 1}개` : ''}`, size, place, weight, over: boxes ? above(boxes, { ...place, size }, all) : [] };
      setMember(next);
      setMap(null); setPhoto(null); setFound([]); setChart(keep?.chart ?? null);
      if (keep) return;
      mine.current = false;
      setYard(null); setStands([]); setCraneId(null); setPlanId(null); setTitle(''); setDirty(false); setMemo(''); setLines([]);
      setPair(false); setPairMode('auto');
      setLoad(weight ? round1(weight.t) : 0); setHow(weight?.how ?? '');
      setGear(weight ? Math.max(0.5, round1(weight.t * 0.05)) : 1);
      setSling(slingFor(size[0], false));
      setPicking(null);
    } catch (e) { if (seq === reading.current) setError(errMessage(e)); }
    finally { if (seq === reading.current) setNote(''); }
  }, []);
  // 부재를 고르는 중에는 3D 에서 누른 것이 곧 들 부재다.
  const lastPick = useRef<readonly number[]>([]);
  useEffect(() => {
    if (picking !== 'member' || !host.selection.length || host.selection === lastPick.current) return;
    lastPick.current = host.selection;
    void readMember(host.selection);
  }, [picking, host.selection, readMember]);

  // 부재 위에 놓일 것은 아직 없는 것으로(끄면 다시 보인다). 옮기는 모습을 볼 때는 제자리의 부재도 감춘다.
  const moving = !!member && stands.length > 0 && time < 1;
  useEffect(() => { at.current.onHide([...(member && hideAbove ? member.over : []), ...(moving && member ? member.all : [])]); }, [member, hideAbove, moving]);
  useEffect(() => () => at.current.onHide([]), []);

  // ── ② 둘레 읽기(높이 지도) ─────────────────────────────────────────────────────────────────────────────────────
  const area = useMemo(() => {
    if (!member) return null;
    const p = yard?.at ?? member.place.at;
    // 들 자리가 가까우면 놓을 자리 둘레 하나로 충분하다 — 조금 옮길 때마다 다시 읽지 않게.
    const far = Math.max(Math.abs(p[0] - member.place.at[0]), Math.abs(p[1] - member.place.at[1])) > REACH - 24;
    return areaFor(far ? p : member.place.at, member.place.at, REACH);
  }, [member, yard]);
  const areaKey = area ? area.map((v) => v.toFixed(1)).join() : '';
  useEffect(() => {
    if (!viewer || !area || !member) return;
    const stop = new AbortController();
    setNote('둘레의 땅과 구조물을 읽는 중…');
    void (async () => {
      // 숨김이 화면에 먼저 적용된 뒤에.
      await new Promise((r) => { setTimeout(r, 60); });
      const d = await viewer.lookDown(area, CELL, { without: member.all, photo: 0.1, signal: stop.signal });
      if (stop.signal.aborted) return;
      if (!d) { setNote(''); setError('둘레를 읽지 못했습니다. 잠시 뒤 다시 해 보세요.'); return; }
      setMap(d.map); setPhoto(d.photo); setNote('');
    })().catch((e) => { if (!stop.signal.aborted) { setNote(''); setError(errMessage(e)); } });
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, areaKey, member, hideAbove, asked]);
  const width = member?.size[1] ?? 1;
  const ground = useMemo<Ground | null>(() => (map ? groundOf(map, width) : null), [map, width]);
  // 들어 올릴 자리: 처음에는 가까운 고른 땅으로.
  useEffect(() => {
    if (!map || !member || yard) return;
    const y = findYard(map, member.place, member.size);
    if (y) setYard(y); else { setNote(''); setError('부재를 내려놓을 고른 땅을 가까이에서 찾지 못했습니다. 「들어 올릴 자리」를 직접 찍어 주세요.'); }
  }, [map, member, yard]);

  // ── ③ 크레인 찾기 ─────────────────────────────────────────────────────────────────────────────────────────────
  const pick = useMemo<Spot | null>(() => (yard ? { at: [yard.at[0], yard.at[1], yard.at[2] + (onTruck ? DECK : 0.2)], turn: yard.turn } : null), [yard, onTruck]);
  const arm = pair && member ? round1(member.size[0] * 0.42) : undefined;
  const cranes = useMemo(() => machines.filter(isCrane), [machines]);
  const crane = useMemo<Crane | null>(() => {
    const c = cranes.find((m) => m.id === craneId) ?? null;
    if (!c || !chart) return c;
    // 사람이 넣은 하중표: 같은 붐 길이가 없으면 가장 가까운 길이의 붐 모양을 쓴다.
    const idx = chart.columns.map((x) => c.boom.lengths.reduce((b, l, i) => (Math.abs(l - x.length) < Math.abs(c.boom.lengths[b] - x.length) ? i : b), 0));
    const pickBy = <T,>(a: readonly T[]) => idx.map((i) => a[i]);
    return { ...c, boom: { ...c.boom, lengths: chart.columns.map((x) => x.length), head: pickBy(c.boom.head).map((h, i) => [h[0] + chart.columns[i].length - c.boom.lengths[idx[i]], h[1]] as [number, number]) }, bodies: c.bodies.map((b) => (b.slide ? { ...b, slide: pickBy(b.slide) } : b)), chart: { ...c.chart, columns: chart.columns, source: chart.name, url: null } };
  }, [cranes, craneId, chart]);
  const job = useMemo(() => (member && pick && load > 0 ? { load, gear, size: member.size, sling, pick, place: member.place, arm, lines } : null), [member, pick, load, gear, sling, arm, lines]);
  const plan = useMemo<LiftPlan | null>(() => (job && crane && stands.length === (job.arm ? 2 : 1) ? { ...job, machine: crane.id, stands } : null), [job, crane, stands]);
  const applyFound = useCallback((f: Found) => { if (!f.best) return; setCraneId(f.crane.id); setStands(f.best.map((s) => ({ at: s.at, turn: s.turn, length: s.length }))); setTime(1); setPlaying(false); }, []);

  useEffect(() => {
    if (!member || !pick || !ground || !(load > 0) || !cranes.length) { setFound([]); return; }
    const stop = new AbortController(), ok = drivable(ground.map, [[pick.at[0], pick.at[1]]]);
    setFinding(true); setFound([]);
    void (async () => {
      // 값을 고치는 중에는 기다린다.
      await new Promise((r) => { setTimeout(r, 350); });
      if (stop.signal.aborted) return;
      const base = { load, gear, size: member.size, sling, pick, place: member.place, lines };
      const run = async (two: boolean) => {
        let first = true;
        const list = await suggestCranes(cranes, two ? { ...base, arm: round1(member.size[0] * 0.42), sling: slingFor(member.size[0], true) } : base, ground, ok, limits, (f) => {
          if (stop.signal.aborted) return;
          setFound((prev) => [...prev, f]);
          if (f.best && first && !mine.current) { first = false; if (two) { setPair(true); setSling(slingFor(member.size[0], true)); } applyFound(f); }
        }, { signal: stop.signal });
        return list.some((f) => f.best);
      };
      const two = pairMode === 'two' || (pairMode === 'auto' && pair);
      const done = await run(two);
      if (!done && pairMode === 'auto' && !two && member.size[0] >= LONG && !stop.signal.aborted) { setFound([]); await run(true); }
    })().catch((e) => { if (!stop.signal.aborted) setError(errMessage(e)); }).finally(() => { if (!stop.signal.aborted) setFinding(false); });
    return () => stop.abort();
    // pair 는 찾는 중에 바뀌므로(한 대 → 두 대) 여기서 보지 않는다 — 다시 찾기는 pairMode 로.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [member, pick, ground, load, gear, sling === slingFor(member?.size[0] ?? 0, true) ? 'pair' : sling, limits, lines, cranes, pairMode, applyFound]);

  const shown = useMemo(() => found.find((f) => f.crane.id === craneId) ?? null, [found, craneId]);

  // ── ④ 검토 ────────────────────────────────────────────────────────────────────────────────────────────────────
  const nameOf = useCallback((id: number) => {
    const t = at.current.tree;
    if (!t) return '구조물';
    // 형상 마디의 이름은 재료뿐이라(「@콘크리트」) 그 위 부재 이름으로.
    const chain = [...t.path(id)].reverse(), good = chain.find((n) => !/^[#@]|^솔리드$|콘크리트|강철|^\d+$/.test(t.name(n)));
    return t.name(good ?? id);
  }, []);
  const review = useMemo(() => (plan && crane && ground ? checkLift(crane, plan, ground, limits, nameOf) : null), [plan, crane, ground, limits, nameOf]);
  const play = useMemo(() => (plan && crane && review ? timeline(crane, plan, review.routes) : null), [plan, crane, review]);
  const moment = useMemo(() => play?.at(time) ?? null, [play, time]);
  const grade = review ? worst(review.checks) : null;

  // ── 3D 무대 ───────────────────────────────────────────────────────────────────────────────────────────────────
  const [ready, setReady] = useState(0);
  const count = plan?.stands.length ?? 0, baseCrane = useMemo(() => cranes.find((m) => m.id === craneId) ?? null, [cranes, craneId]);
  useEffect(() => { let alive = true; void stage.current?.setCrane(count ? baseCrane : null, count).then((done) => { if (alive && done) setReady((n) => n + 1); }).catch((e) => setError(`장비 모양을 받지 못했습니다: ${errMessage(e)}`)); return () => { alive = false; }; }, [baseCrane, count, stageOn]);
  useEffect(() => { const s = stage.current; if (!s || !viewer) return; if (!member) { s.clearLoad(); return; } s.setLoad(viewer.objectMesh(member.all), member.size, member.place, pair ? 2 : 1); }, [viewer, member, pair, stageOn, map]);
  useEffect(() => { void stage.current?.setTrailer(machines.find((m) => m.id === 'trailer') ?? null, onTruck ? yard : null).catch(() => {}); }, [machines, yard, onTruck, stageOn]);
  useEffect(() => { stage.current?.setHeat(shown, map, limits); }, [shown, map, limits, stageOn]);
  useEffect(() => { stage.current?.setMarks(plan, crane, review?.routes ?? [], map); }, [plan, crane, review, map, stageOn]);
  useEffect(() => { stage.current?.pose(plan, crane, moment); }, [plan, crane, moment, ready, stageOn, member, pair, map]);
  useEffect(() => {
    if (!playing || !play) return;
    // 실제 시간의 12배로, 길어도 24초.
    const span = Math.min(24, Math.max(8, play.seconds / 12)) * 1000;
    let raf = 0, last = performance.now();
    const step = (now: number) => {
      const dt = now - last; last = now;
      setTime((t) => { const n = Math.min(1, t + dt / span); if (n >= 1) setPlaying(false); return n; });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, play]);

  // ── 3D 에서 찍기 ──────────────────────────────────────────────────────────────────────────────────────────────
  const [active, setActive] = useState(0);
  const lineStart = useRef<Vec3 | null>(null);
  const [lineKv, setLineKv] = useState(22.9), [lineHigh, setLineHigh] = useState(10);
  /** 크레인을 그 자리로 — 받침 높이에 맞춰 세운다. */
  const moveStand = useCallback((i: number, x: number, y: number, turn?: number) => {
    if (!map || !crane) return;
    mine.current = true; setDirty(true);
    setStands((prev) => prev.map((s, k) => { if (k !== i) return s; const t = turn ?? s.turn, f = footing(crane, x, y, t, map); return { ...s, at: [x, y, f?.z ?? s.at[2]], turn: t }; }));
  }, [map, crane]);
  const moveYard = useCallback((x: number, y: number, z: number, turn?: number) => { setDirty(true); mine.current = false; setYard((prev) => ({ at: [x, y, z], turn: turn ?? prev?.turn ?? member?.place.turn ?? 0 })); }, [member]);
  useEffect(() => {
    const ref = host.clicks;
    ref.current = picking && picking !== 'member' ? (x, y) => {
      const v = at.current.viewer, hit = v?.pick(x, y);
      if (!v || !hit) return true;
      const p = v.sceneToModel(hit.point.x, hit.point.y, hit.point.z);
      if (picking === 'yard') { moveYard(p[0], p[1], p[2]); setPicking(null); }
      else if (picking === 'stand') { moveStand(active, p[0], p[1]); setPicking(null); }
      else {
        const q: Vec3 = [p[0], p[1], p[2] + lineHigh];
        if (!lineStart.current) { lineStart.current = q; setNote('전선의 다른 쪽 끝 아래를 누르세요.'); }
        else { const a = lineStart.current; lineStart.current = null; setNote(''); setDirty(true); setLines((l) => [...l, { a, b: q, kv: lineKv }]); setPicking(null); }
      }
      return true;
    } : null;
    return () => { ref.current = null; };
  }, [host.clicks, picking, active, moveStand, moveYard, lineKv, lineHigh]);
  useEffect(() => { if (picking !== 'line') lineStart.current = null; }, [picking]);

  // ── 저장·열기 ─────────────────────────────────────────────────────────────────────────────────────────────────
  const setters = {
    load: (v: number) => { setLoad(v); setHow('직접 입력'); setDirty(true); mine.current = false; },
    gear: (v: number) => { setGear(v); setDirty(true); mine.current = false; },
    sling: (v: number) => { setSling(v); setDirty(true); mine.current = false; },
    limits: (v: Limits) => { setLimits(v); setDirty(true); },
    crane: (id: string) => {
      setDirty(true); mine.current = true;
      const f = found.find((x) => x.crane.id === id);
      if (f?.best) { applyFound(f); return; }
      const next = cranes.find((c) => c.id === id);
      if (!next) return;
      // 찾은 자리가 없는 크레인도 세워 볼 수 있다: 지금 자리나 부재 곁에.
      setCraneId(id); setTime(1);
      setStands((prev): Stand[] => (prev.length ? prev : pair && member ? [1, -1].map((k) => ({ at: [member.place.at[0], member.place.at[1] + k * 12, yard?.at[2] ?? 0] as Vec3, turn: 0, length: 0 })) : [{ at: (yard ? [yard.at[0] + 12, yard.at[1], yard.at[2]] : [0, 0, 0]) as Vec3, turn: 0, length: 0 }]).map((s) => ({ ...s, length: Math.min(s.length, next.boom.lengths.length - 1) })));
    },
    length: (i: number, n: number) => { mine.current = true; setDirty(true); setStands((prev) => prev.map((s, k) => (k === i ? { ...s, length: n } : s))); },
    turn: (i: number, d: number) => { const s = stands[i]; if (s) moveStand(i, s.at[0], s.at[1], d); },
    yardTurn: (d: number) => { mine.current = false; setDirty(true); setYard((prev) => prev && { ...prev, turn: d }); },
    pair: (m: PairMode) => { mine.current = false; setDirty(true); setPairMode(m); const two = m === 'two'; setPair(two); setStands([]); setCraneId(null); if (member) setSling(slingFor(member.size[0], two)); },
    chart: (c: { name: string; columns: ChartColumn[] } | null) => { mine.current = true; setDirty(true); setChart(c); setStands((prev) => prev.map((s) => ({ ...s, length: 0 }))); },
    onTruck: (v: boolean) => { mine.current = false; setDirty(true); setOnTruck(v); },
    hideAbove: (v: boolean) => { setDirty(true); setHideAbove(v); },
    title: (v: string) => { setTitle(v); setDirty(true); }, day: (v: string | null) => { setDay(v); setDirty(true); }, memo: (v: string) => { setMemo(v); setDirty(true); },
    dropLine: (i: number) => { setDirty(true); setLines((l) => l.filter((_, k) => k !== i)); },
  };
  /** 이 크레인으로만 다시 찾기(다른 붐·자리로 되돌리기). */
  const refind = useCallback(async () => {
    if (!job || !crane || !ground || !pick) return;
    setFinding(true);
    try {
      const f = await suggest(crane, job, ground, drivable(ground.map, [[pick.at[0], pick.at[1]]]), limits);
      setFound((prev) => [...prev.filter((x) => x.crane.id !== crane.id), f]);
      if (f.best) { mine.current = false; applyFound(f); } else setError('이 크레인으로는 세울 자리를 찾지 못했습니다.');
    } catch (e) { setError(errMessage(e)); } finally { setFinding(false); }
  }, [job, crane, ground, pick, limits, applyFound]);

  /** 지금 화면의 사진(데이터 주소, 저장 크기 안). */
  const picture = useCallback(async (width = 1280): Promise<string | null> => {
    const v = at.current.viewer;
    if (!v) return null;
    for (const w of [width, 880, 640]) {
      const blob = await v.snapshot(w), url = await new Promise<string>((ok, no) => { const f = new FileReader(); f.onload = () => ok(String(f.result)); f.onerror = () => no(new Error('사진 변환 실패')); f.readAsDataURL(blob); });
      if (url.length <= 560_000) return url;
    }
    return null;
  }, []);
  const save = useCallback(async (): Promise<string | null> => {
    const { viewer: v, externalOf, author } = at.current;
    if (!member || !plan || !review || !v || saving) return null;
    setSaving(true); setError('');
    try {
      const guids = (await Promise.all(member.ids.map((id) => externalOf(id).catch(() => null)))).filter((x): x is string => !!x);
      const seen = v.getView(), view: BimView = { engine: 'mir', ...seen, objects: guids, names: [member.name], count: member.ids.length, at: new Date().toISOString() };
      const name = title.trim() || `${member.name} 양중`;
      const id = await savePlan(projectId, {
        id: planId, title: name.slice(0, 120), work_date: day, view, image: await picture(), author,
        plan: { member: { guids, name: member.name }, job: { load: plan.load, gear: plan.gear, size: plan.size, sling: plan.sling, pick: plan.pick, place: plan.place, arm: plan.arm, lines: plan.lines }, weightHow: how, machine: plan.machine, stands: plan.stands, limits, hideAbove, chart, note: memo },
        result: { checks: review.checks.map(({ key, grade: g, value, note: n, who }) => ({ key, grade: g, value, note: n, who })), use: review.use },
      });
      setPlanId(id); setTitle(name); setDirty(false); reload();
      return id;
    } catch (e) { setError(`저장 실패: ${errMessage(e)}`); return null; }
    finally { setSaving(false); }
  }, [member, plan, review, saving, title, day, planId, projectId, how, limits, hideAbove, chart, memo, picture, reload]);

  const open = useCallback(async (id: string) => {
    const { viewer: v, findExternal, setSelection } = at.current;
    if (!v) return;
    setNote('계획을 여는 중…'); setError('');
    try {
      const row = await getPlan(id), p = row.plan, ids = [...(await findExternal(p.member.guids)).values()];
      if (!ids.length) throw new Error('이 계획의 부재가 지금 모델에 없습니다.');
      mine.current = true;
      setPicking(null); setSelection([]);
      if (row.view) v.setView(row.view, true);
      await readMember(ids, p);
      const truck = p.job.pick.at[2] - (p.stands[0]?.at[2] ?? 0) > 0.8;
      setLoad(p.job.load); setGear(p.job.gear); setSling(p.job.sling); setHow(p.weightHow); setLimits({ ...LIMITS, ...p.limits }); setLines(p.job.lines ?? []); setHideAbove(p.hideAbove); setOnTruck(truck);
      setYard({ at: [p.job.pick.at[0], p.job.pick.at[1], p.job.pick.at[2] - (truck ? DECK : 0.2)], turn: p.job.pick.turn });
      setPair(!!p.job.arm); setPairMode(p.job.arm ? 'two' : 'one'); setChart(p.chart ?? null); setCraneId(p.machine); setStands(p.stands); setTime(1); setPlaying(false);
      setPlanId(row.id); setTitle(row.title); setDay(row.work_date); setMemo(p.note ?? ''); setDirty(false);
      mine.current = true;
    } catch (e) { setError(errMessage(e)); } finally { setNote(''); }
  }, [readMember]);
  const remove = useCallback(async (id: string) => { try { await removePlan(id); setPlans((l) => l.filter((x) => x.id !== id)); setPlanId((v) => (v === id ? null : v)); } catch (e) { setError(`지우지 못했습니다: ${errMessage(e)}`); } }, []);
  /** 처음부터: 부재 고르기로. */
  const reset = useCallback(() => { reading.current++; lastPick.current = at.current.selection; mine.current = false; setMember(null); setMap(null); setFound([]); setStands([]); setCraneId(null); setYard(null); setPlanId(null); setTitle(''); setDay(null); setMemo(''); setChart(null); setLines([]); setPair(false); setPairMode('auto'); setPicking('member'); setNote(''); setError(''); setDirty(false); at.current.setSelection([]); }, []);

  return {
    machines, cranes, credit, note, error, setError, picking, setPicking, member, load, gear, sling, how, hideAbove, onTruck, yard, pick, pairMode, pair, limits, lines, map, photo, found, finding, crane, baseCrane, stands, chart,
    plan, review, grade, play, moment, time, setTime: (v: number) => { setPlaying(false); setTime(v); }, playing, setPlaying: (v: boolean) => { if (v) setTime((t) => (t >= 1 ? 0 : t)); setPlaying(v); },
    active, setActive, moveStand, moveYard, lineKv, setLineKv, lineHigh, setLineHigh, set: setters, refind, again: () => setAsked((n) => n + 1),
    plans, planId, title, day, memo, dirty, saving, save, open, remove, reset, picture, tree,
  };
}
export type Equip = ReturnType<typeof useEquip>;
