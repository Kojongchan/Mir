/**
 * 장비 운용(D57)의 흐름: 부재를 고르면 → 무게·크기를 모델에서 읽고 → 둘레를 위에서 내려다본 높이 지도를 만들고 → 들어 올릴 자리를 잡고
 * → 작은 크레인부터 세울 자리를 찾아(한 대로 안 되면 두 대로) → 가장 좋은 것을 세워 검토한다. 사람은 그다음 옮기고 바꾸면 된다.
 * 바뀔 때마다 앞의 계산은 그만두고 새로 하되, 사람이 고른 크레인과 옮긴 자리는 그대로 둔다.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { BimMark, BimView } from '../../lib/bimView';
import { withChart } from '../../lib/equip/chart';
import { drivable, layingAt, type HeightMap } from '../../lib/equip/heights';
import { LIMITS, checkLift, flat, footing, groundOf, slingFor, timeline, worst, type Ground, type Limits, type LiftPlan, type PowerLine, type Spot, type Stand } from '../../lib/equip/lift';
import { isCrane, loadMachines, type ChartColumn, type Crane, type Machine, type Vec3 } from '../../lib/equip/machines';
import { lieOf, planBox, stackOn, weightOf, type PropRow, type Weight } from '../../lib/equip/member';
import { getPlan, listPlans, removePlan, savePlan, type PlanHead, type SavedPlan } from '../../lib/equip/plans';
import { headAt, rad } from '../../lib/equip/rig';
import { PLAN_MM, SIDE_MM, clearRadius, heaviest, planFrame, sideFrame } from '../../lib/equip/sheet';
import { areaFor, findYard, suggest, suggestCranes, type Found } from '../../lib/equip/suggest';
import { errMessage } from '../../lib/errors';
import type { ModelTree } from '../../viewer/ModelTree';
import type { TilesViewer } from '../../viewer2/TilesViewer';
import type { ObjectProps } from '../model/PropertyPanel';
import { EquipStage } from './stage';

/** 통합모델 화면이 빌려 주는 것. */
export interface EquipHost {
  viewer: TilesViewer;
  tree: ModelTree;
  projectId: string;
  author: string;
  selection: readonly number[];
  setSelection: (ids: number[]) => void;
  boxes: () => Promise<Float32Array> | null;
  loadProps: (id: number) => Promise<ObjectProps | null>;
  externalOf: (id: number) => Promise<string | null>;
  findExternal: (ids: string[]) => Promise<ReadonlyMap<string, number>>;
  /** 아직 없는 것으로 볼 객체 — 화면에서 숨긴다. */
  onHide: (ids: number[]) => void;
  /** 짚어 보일 객체(고른 부재). */
  onMark: (ids: number[] | null) => void;
  /** 사람이 숨긴 것이 바뀌면 달라지는 값 — 둘레를 다시 읽는다(보이는 것만 있는 것으로 본다). */
  hiddenKey: unknown;
  /** 3D 위의 다음 클릭을 가져간다 — 처리했으면 true. */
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
  /** 단면 높이와, 길이 방향으로 오르는 높이 m(비탈지게 놓인 부재 — size[2] 는 둘을 합친 높이). */
  depth: number;
  rise: number;
}

/** 지금 3D 에서 무엇을 찍는 중인가. */
export type Picking = 'member' | 'yard' | 'stand' | 'line' | null;
export interface OwnChart { machine: string; name: string; columns: ChartColumn[] }

/** 부재가 이보다 길어야 두 대로 드는 것을 생각한다 m. */
const LONG = 8;
/** 한 번에 묶어 들 수 있는 부재 수. */
const MOST = 40;
/** 트레일러 짐칸 높이, 바닥에 괸 받침목 높이 m. */
const DECK = 1.55, BLOCK = 0.2;
/** 높이 지도: 놓을 자리에서 이만큼, 한 칸 m. */
const REACH = 72, CELL = 0.3;
/** 오른쪽 창 폭의 반만큼 장면을 왼쪽으로. */
const SHIFT = 185;
const NONE: Found[] = [];
const round1 = (v: number) => Math.round(v * 10) / 10;
/** 두 대로 들 때 달기점: 가운데에서(길이의 42 %). */
const armOf = (m: Member) => round1(m.size[0] * 0.42);

export function useEquip(host: EquipHost) {
  const { viewer, projectId, clicks, hiddenKey, selection } = host;
  const at = useRef(host);
  at.current = host;
  const [machines, setMachines] = useState<Machine[]>([]), [credit, setCredit] = useState({ text: '', home: '' });
  const [note, setNote] = useState(''), [error, setError] = useState('');
  const [picking, setPicking] = useState<Picking>('member');
  const [member, setMember] = useState<Member | null>(null);
  const [load, setLoad] = useState(0), [gear, setGear] = useState(1), [how, setHow] = useState(''), [slings, setSlings] = useState({ one: 3, two: 2 });
  /** 부재 위에 놓일 것(바닥판·궤도 …) — 아직 없는 것으로 보고 숨긴다. */
  const [over, setOver] = useState<number[]>([]), [hideAbove, setHideAbove] = useState(true), [onTruck, setOnTruck] = useState(true), [yard, setYard] = useState<Spot | null>(null);
  const [limits, setLimits] = useState<Limits>(LIMITS), [lines, setLines] = useState<PowerLine[]>([]);
  const [map, setMap] = useState<HeightMap | null>(null), [reading, setReading] = useState(false), [asked, setAsked] = useState(0);
  const [found, setFound] = useState(NONE), [finding, setFinding] = useState(false);
  const [craneId, setCraneId] = useState<string | null>(null), [pair, setPair] = useState(false), [stands, setStands] = useState<Stand[]>([]), [chart, setChart] = useState<OwnChart | null>(null);
  const [time, setTime] = useState(1), [playing, setPlaying] = useState(false);
  const [plans, setPlans] = useState<PlanHead[] | null>(null), [planId, setPlanId] = useState<string | null>(null), [title, setTitle] = useState(''), [day, setDay] = useState<string | null>(null), [memo, setMemo] = useState('');
  const [saving, setSaving] = useState(false), [dirty, setDirty] = useState(false);
  const [stage, setStage] = useState<EquipStage | null>(null);
  /** 사람이 정한 것 — 크레인을 골랐나, 자리를 옮겼나. 자리 찾기가 끝나도 그대로 둔다. */
  const kept = useRef({ crane: false, place: false });
  const craneNow = useRef({ id: craneId, pair });
  craneNow.current = { id: craneId, pair };

  useEffect(() => { let alive = true; loadMachines().then((l) => { if (alive) { setMachines(l.machines); setCredit({ text: l.credit, home: l.home }); } }).catch((e) => { if (alive) setError(errMessage(e)); }); return () => { alive = false; }; }, []);
  useEffect(() => { const s = new EquipStage(viewer); setStage(s); return () => { setStage(null); s.dispose(); }; }, [viewer]);
  const reload = useCallback(() => { listPlans(projectId).then(setPlans).catch((e) => { setPlans([]); setError(`저장된 작업계획을 불러오지 못했습니다: ${errMessage(e)}`); }); }, [projectId]);
  useEffect(reload, [reload]);

  // ── ① 부재 ────────────────────────────────────────────────────────────────────────────────────────────────────
  const seq = useRef(0), framed = useRef(false);
  /** 3D 에서 고른 것 → 속성이 있는 부재로 올라가 이름·크기·무게를 읽는다. `keep` 은 여는 중인 저장한 계획. */
  const readMember = useCallback(async (picked: readonly number[], keep?: SavedPlan): Promise<boolean> => {
    const { viewer: v, tree: t } = at.current, mine = ++seq.current;
    if (!picked.length) return false;
    if (picked.length > MOST) { setError(`부재 ${picked.length.toLocaleString()}개를 선택했습니다. 1회에 인양할 부재만 선택하세요(최대 ${MOST}개).`); return false; }
    setNote('부재 규격·중량 확인 중…'); setError('');
    try {
      const ids: number[] = [], rows: PropRow[][] = [];
      for (const id of picked) {
        // 형상 마디에는 재료만 있고 체적은 그 위 요소에 있다 — 가까운 것부터 올라가며 모은다.
        const own: PropRow[] = [];
        let element = id;
        for (const n of [...t.path(id)].reverse().slice(0, 5)) {
          const p = ((await at.current.loadProps(n))?.p ?? []) as PropRow[];
          own.push(...p);
          if (p.some(([, l]) => /^(체적|volume|IfcGUID)$/i.test(l.trim()))) { element = n; break; }
        }
        if (!ids.includes(element)) { ids.push(element); rows.push(own); }
      }
      const all = new Set(ids.flatMap((id) => Array.from(t.subtree(id))));
      // 막 옮겨 온 화면이면 그 부재의 타일이 올 때까지 기다린다.
      let geo = v.objectMesh(all);
      for (let i = 0; !geo && i < 4 && mine === seq.current; i++) { await v.settle(6000); geo = v.objectMesh(all); }
      const boxes = geo || keep ? null : await at.current.boxes();
      if (mine !== seq.current) { geo?.dispose(); return false; }
      let points: ArrayLike<number> | null = geo ? geo.getAttribute('position').array : null;
      geo?.dispose();
      // 형상을 아직 못 받았으면 객체 상자로 어림한다.
      if (!points && boxes) { const out: number[] = []; for (const id of all) { const b = boxes.subarray(id * 6, id * 6 + 6); if (b.length === 6 && Number.isFinite(b[0])) for (const x of [0, 3]) for (const y of [1, 4]) for (const z of [2, 5]) out.push(b[x], b[y], b[z]); } points = out; }
      const was = keep && { at: keep.job.place.at, turn: keep.job.place.turn, size: keep.job.size }, now = points ? planBox(points) : null, box = now ?? was, lie = now ? lieOf(points!, now) : box && { depth: box.size[2], rise: 0 };
      if (was && now && Math.hypot(...was.at.map((x, i) => x - now.at[i])) > 0.3) setError('저장 이후 모델에서 이 부재의 위치가 변경되었습니다. 검토 결과를 다시 확인하세요.');
      if (!box || !lie) throw new Error('이 부재의 위치를 읽지 못했습니다.');
      const weights = rows.map((r) => weightOf(r)), known = weights.filter((w): w is Weight => !!w);
      const weight: Weight | null = known.length ? { t: known.reduce((s, w) => s + w.t, 0), how: ids.length === 1 ? known[0].how : `부재 ${ids.length}개 합계${known.length < ids.length ? ` — ${ids.length - known.length}개는 체적 정보가 없어 제외` : ''}` } : null;
      const size: Vec3 = [Math.max(0.1, box.size[0]), Math.max(0.1, box.size[1]), Math.max(0.1, box.size[2])], place: Spot = { at: box.at, turn: box.turn };
      setMember({ ids, all, name: `${t.name(ids[0])}${ids.length > 1 ? ` 외 ${ids.length - 1}개` : ''}`, size, place, weight, depth: lie.depth, rise: lie.rise });
      setMap(null); setOver([]); setFound(NONE); setPicking(null); setPlaying(false); setTime(1);
      framed.current = !!keep;
      if (keep) return true;
      kept.current = { crane: false, place: false };
      setYard(null); setStands([]); setCraneId(null); setChart(null); setLines([]); setPair(false);
      setPlanId(null); setTitle(''); setDay(null); setMemo(''); setDirty(false);
      setLoad(weight ? round1(weight.t) : 0); setHow(weight?.how ?? ''); setGear(weight ? Math.max(0.5, round1(weight.t * 0.05)) : 1);
      setSlings({ one: slingFor(size[0], false), two: slingFor(size[0], true) });
      return true;
    } catch (e) { if (mine === seq.current) setError(errMessage(e)); return false; }
    finally { if (mine === seq.current) setNote(''); }
  }, []);
  // 부재를 고르는 중에는 3D 에서 누른 것이 곧 들 부재다.
  useEffect(() => {
    if (picking !== 'member' || !selection.length) return;
    at.current.setSelection([]);
    void readMember(selection);
  }, [picking, selection, readMember]);

  // 둘레 읽기가 쓰는 구역: 들 자리가 가까우면 놓을 자리 둘레 하나로 — 조금 옮길 때마다 다시 읽지 않게.
  const area = useMemo(() => {
    if (!member) return null;
    const p = yard?.at ?? member.place.at, far = Math.max(Math.abs(p[0] - member.place.at[0]), Math.abs(p[1] - member.place.at[1])) > REACH - 24;
    return areaFor(far ? p : member.place.at, member.place.at, REACH);
  }, [member, yard]);
  const areaKey = area?.map((v) => v.toFixed(1)).join() ?? '';
  // ── 둘레 읽기(높이 지도): 숨긴 것·놓을 부재·그 위에 올 것은 빼고 ──────────────────────────────────────────────
  useEffect(() => {
    if (!area || !member) return;
    const stop = new AbortController();
    setReading(true);
    void (async () => {
      await new Promise((r) => { setTimeout(r, 200); });
      if (stop.signal.aborted) return;
      const { at: [cx, cy], turn } = member.place, half = member.size[0] / 2 + 1, hx = Math.abs(Math.cos(rad(turn))) * half + 6, hy = Math.abs(Math.sin(rad(turn))) * half + 6;
      const shapes = (ids: ReadonlySet<number>) => { const g = viewer.objectMesh(ids); if (!g) return null; g.dispose(); return { points: g.getAttribute('position').array, ids: g.userData.ids as number[] }; };
      const d = await viewer.lookDown(area, CELL, {
        without: member.all, signal: stop.signal,
        peel: hideAbove ? { area: [cx - hx, cy - hy, cx + hx, cy + hy], find: (look) => { const own = shapes(member.all); return own ? stackOn(own.points, member.all, look, shapes) : []; } } : undefined,
      });
      if (stop.signal.aborted) return;
      if (d) { setMap(d.map); setOver(d.peeled); } else setError('주변 지형·구조물을 검토하지 못했습니다. 「주변 지형·구조물 다시 검토」를 눌러 주세요.');
    })().catch((e) => { if (!stop.signal.aborted) setError(errMessage(e)); }).finally(() => { if (!stop.signal.aborted) setReading(false); });
    return () => stop.abort();
    // area 는 값이 같으면 다시 읽지 않는다(areaKey).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, areaKey, member, hideAbove, asked, hiddenKey]);
  const width = member?.size[1] ?? 1;
  const ground = useMemo<Ground | null>(() => (map ? groundOf(map, width) : null), [map, width]);
  // 들어 올릴 자리: 처음에는 가까운 고른 땅으로.
  useEffect(() => {
    if (!map || !member || yard) return;
    const y = findYard(map, member.place, member.size);
    if (y) setYard(y); else setError('거치 위치 주변에서 인양 위치로 쓸 평탄한 지반을 찾지 못했습니다. 「인양 위치」를 3D에서 직접 지정하세요.');
  }, [map, member, yard]);

  // ── ② 크레인 찾기 ─────────────────────────────────────────────────────────────────────────────────────────────
  const pick = useMemo<Spot | null>(() => (yard ? { at: [yard.at[0], yard.at[1], yard.at[2] + (onTruck ? DECK : BLOCK)], turn: yard.turn } : null), [yard, onTruck]);
  const cranes = useMemo(() => machines.filter(isCrane).map((c) => (chart?.machine === c.id ? withChart(c, chart.name, chart.columns) : c)), [machines, chart]);
  const crane = useMemo<Crane | null>(() => cranes.find((m) => m.id === craneId) ?? null, [cranes, craneId]);
  const jobFor = useCallback((two: boolean) => (member && pick && load > 0 ? { load, gear, size: member.size, sling: two ? slings.two : slings.one, pick, place: member.place, arm: two ? armOf(member) : undefined, lines } : null), [member, pick, load, gear, slings, lines]);
  const job = useMemo(() => jobFor(pair), [jobFor, pair]);
  const plan = useMemo<LiftPlan | null>(() => (job && crane && stands.length === (job.arm ? 2 : 1) ? { ...job, machine: crane.id, stands } : null), [job, crane, stands]);
  const apply = useCallback((f: Found) => {
    if (!f.best) return;
    setPair(f.two); setCraneId(f.crane.id); setStands(f.best.map((s) => ({ at: s.at, turn: s.turn, length: s.length }))); setActive(0); setTime(1); setPlaying(false);
  }, []);
  // 한 대로 되는 크레인을 작은 것부터, 긴 부재면 두 대로 드는 것도 이어서 — 둘을 견줄 수 있게.
  useEffect(() => {
    if (!jobFor(false) || !member || !pick || !ground || !cranes.length) { setFound(NONE); return; }
    const stop = new AbortController();
    setFinding(true);
    void (async () => {
      // 값을 고치는 중에는 기다린다.
      await new Promise((r) => { setTimeout(r, 300); });
      if (stop.signal.aborted) return;
      setFound(NONE);
      const ok = drivable(ground.map, [[pick.at[0], pick.at[1]]]);
      let done = kept.current.place;
      const mine = (f: Found) => f.crane.id === craneNow.current.id && f.two === craneNow.current.pair;
      for (const two of member.size[0] >= LONG ? [false, true] : [false]) {
        const j = jobFor(two)!, opts = { signal: stop.signal, enough: two ? 2 : 3 };
        const show = (f: Found) => {
          if (stop.signal.aborted) return;
          setFound((v) => [...v, f]);
          if (f.best && !done && (!kept.current.crane || mine(f))) { done = true; apply(f); }
        };
        const list = await suggestCranes(cranes, j, ground, ok, limits, show, opts);
        // 사람이 고른 크레인이 거기 없으면(더 큰 것) 그것도 본다.
        const own = kept.current.crane && craneNow.current.pair === two && !list.some(mine) ? cranes.find((c) => c.id === craneNow.current.id) : undefined;
        if (own) show(await suggest(own, j, ground, ok, limits, opts));
      }
    })().catch((e) => { if (!stop.signal.aborted) setError(errMessage(e)); }).finally(() => { if (!stop.signal.aborted) setFinding(false); });
    return () => { stop.abort(); setFinding(false); };
  }, [jobFor, member, pick, ground, cranes, limits, apply]);
  const shown = useMemo(() => found.find((f) => f.crane.id === craneId && f.two === pair) ?? null, [found, pair, craneId]);

  /** 크레인을 고른다 — 찾아 둔 자리가 있으면 거기, 없으면 이 크레인만 찾아보고, 그래도 없으면 부재 가까이에 세워 까닭을 보인다. */
  const chooseCrane = useCallback(async (id: string, two: boolean) => {
    const c = cranes.find((x) => x.id === id), j = jobFor(two), mine = seq.current;
    if (!c) return;
    kept.current = { crane: true, place: false }; setDirty(true); setError(''); framed.current = false;
    let f = found.find((x) => x.crane.id === id && x.two === two);
    if (!f && j && ground && pick) {
      setFinding(true);
      try { const got = f = await suggest(c, j, ground, drivable(ground.map, [[pick.at[0], pick.at[1]]]), limits); setFound((v) => [...v.filter((x) => x.crane.id !== id || x.two !== two), got]); }
      catch (e) { setError(errMessage(e)); } finally { setFinding(false); }
      if (mine !== seq.current) return; // 그 사이 다른 부재로 넘어갔다
    }
    if (f?.best) { apply(f); return; }
    setCraneId(id); setPair(two); setActive(0); setTime(1); setPlaying(false);
    if (!member || !yard || !map) return;
    const side = (k: number): Stand => {
      const a = rad(yard.turn + 90), d = (c.tail ?? 4) + 4, x = yard.at[0] + Math.cos(a) * d + k * armOf(member) * Math.cos(rad(yard.turn)), y = yard.at[1] + Math.sin(a) * d + k * armOf(member) * Math.sin(rad(yard.turn));
      return { at: [x, y, footing(c, x, y, yard.turn, map)?.z ?? yard.at[2]], turn: yard.turn, length: Math.min(c.boom.lengths.length - 1, Math.floor(c.boom.lengths.length / 2)) };
    };
    setStands((prev) => (prev.length === (two ? 2 : 1) ? prev.map((s) => ({ ...s, length: Math.min(s.length, c.boom.lengths.length - 1) })) : two ? [side(1), side(-1)] : [side(0)]));
  }, [cranes, found, jobFor, ground, pick, limits, apply, member, yard, map]);
  // 고른 크레인에 맞는 자리가 하나도 없을 때(하중표를 바꾼 뒤 등)도 세워 두고 까닭을 보인다.
  useEffect(() => { if (!finding && craneId && !stands.length && shown && !shown.best) void chooseCrane(craneId, pair); }, [finding, craneId, pair, stands, shown, chooseCrane]);
  /** 지금 자리가 추천 자리와 다른가 — 끌어 옮겼거나, 그렇게 저장한 계획을 다시 연 때. */
  const moved = !!shown?.best && stands.length > 0 && shown.best.some((b, i) => { const s = stands[i]; return !s || flat(s.at, b.at) > 0.1 || s.length !== b.length || Math.abs(Math.sin(rad(s.turn - b.turn) / 2)) > 0.005; });
  /** 추천 자리로 되돌리기. */
  const backToBest = useCallback(() => { if (!shown?.best) return; kept.current.place = false; setDirty(true); apply(shown); }, [shown, apply]);

  // ── ③ 검토 ────────────────────────────────────────────────────────────────────────────────────────────────────
  const nameOf = useCallback((id: number) => {
    // 형상 마디의 이름은 재료뿐이라(「@콘크리트」) 그 위 부재 이름으로.
    const t = at.current.tree, good = [...t.path(id)].reverse().find((n) => !/^[#@]|^솔리드$|^\d+$/.test(t.name(n)));
    return t.name(good ?? id);
  }, []);
  const review = useMemo(() => (plan && crane && ground ? checkLift(crane, plan, ground, limits, nameOf) : null), [plan, crane, ground, limits, nameOf]);
  const play = useMemo(() => (plan && crane && review ? timeline(crane, plan, review.routes) : null), [plan, crane, review]);
  const moment = useMemo(() => play?.at(time) ?? null, [play, time]);
  const grade = review ? worst(review.checks) : null;

  // ── 3D 무대 ───────────────────────────────────────────────────────────────────────────────────────────────────
  // 매단 부재를 그리는 동안 제자리의 부재는 감춘다(겹쳐 떨리지 않게). 부재 위에 올 것도 아직 없는 것으로.
  const lifted = !!moment;
  useEffect(() => { at.current.onHide(member ? [...over, ...(lifted ? member.all : [])] : []); }, [member, over, lifted]);
  useEffect(() => { at.current.onMark(member && !lifted ? [...member.all] : null); }, [member, lifted]);
  useEffect(() => () => { at.current.onHide([]); at.current.onMark(null); }, []);
  const [ready, setReady] = useState(0);
  const count = plan?.stands.length ?? 0, shape = useMemo(() => machines.filter(isCrane).find((m) => m.id === craneId) ?? null, [machines, craneId]);
  useEffect(() => {
    if (!stage) return;
    let alive = true;
    stage.setCrane(count ? shape : null, count).then((done) => { if (alive && done) setReady((n) => n + 1); }).catch((e) => { if (alive) setError(`장비 모델을 불러오지 못했습니다: ${errMessage(e)}`); });
    return () => { alive = false; };
  }, [stage, shape, count]);
  // 둘레를 읽고 나면 더 고운 형상이 들어와 있다 — 그때 다시 떼어 온다.
  useEffect(() => { if (!stage) return; if (member) stage.setLoad(viewer.objectMesh(member.all), member.size, member.place, pair ? 2 : 1); else stage.clearLoad(); }, [stage, viewer, member, pair, map]);
  useEffect(() => { stage?.setTrailer(machines.find((m) => m.id === 'trailer') ?? null, onTruck && member ? yard : null).catch(() => { /* 트레일러 모양이 없어도 검토는 된다 */ }); }, [stage, machines, yard, onTruck, member]);
  useEffect(() => { stage?.setHeat(shown, map, limits); }, [stage, shown, map, limits]);
  useEffect(() => { stage?.setMarks(plan, crane, review?.routes ?? [], map); }, [stage, plan, crane, review, map]);
  useEffect(() => { stage?.pose(plan, crane, moment); }, [stage, plan, crane, moment, ready, member, pair, map]);
  useEffect(() => {
    if (!playing || !play) return;
    // 실제 시간의 12배쯤, 8~24초.
    const span = Math.min(24, Math.max(8, play.seconds / 12)) * 1000;
    let raf = 0, last = performance.now();
    const step = (now: number) => {
      const dt = now - last; last = now;
      setTime((t) => Math.min(1, t + dt / span));
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, play]);
  useEffect(() => { if (playing && time >= 1) setPlaying(false); }, [playing, time]);

  /** 크레인·부재·들 자리가 한 화면에 — 붐을 옆에서. */
  const frame = useCallback(() => {
    if (!member) return;
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], add = (x: number, y: number, z: number) => [x, y, z].forEach((v, i) => { box[i] = Math.min(box[i], v); box[i + 3] = Math.max(box[i + 3], v); });
    const ends = (s: Spot) => { for (const k of [1, -1]) add(s.at[0] + (k * member.size[0] * Math.cos(rad(s.turn))) / 2, s.at[1] + (k * member.size[0] * Math.sin(rad(s.turn))) / 2, s.at[2] + (k > 0 ? member.size[2] : 0)); };
    ends(member.place); if (pick) ends(pick);
    let axis: [number, number] = [Math.cos(rad(member.place.turn)), Math.sin(rad(member.place.turn))];
    if (plan && crane) for (const [i, s] of plan.stands.entries()) {
      const p = play?.at(1).cranes[i], top = headAt(crane, s.length, p?.angle ?? 60);
      add(s.at[0] - 5, s.at[1] - 5, s.at[2]); add(s.at[0] + 5, s.at[1] + 5, s.at[2] + top.height);
      if (plan.stands.length === 1) { const d = flat(s.at, member.place.at) || 1; axis = [(member.place.at[0] - s.at[0]) / d, (member.place.at[1] - s.at[1]) / d]; }
    }
    viewer.frameSide(box, axis, 24, null, true, SHIFT);
  }, [viewer, member, pick, plan, crane, play]);
  // 처음 자리를 찾았을 때 한 번(그 뒤에는 보던 화면을 두고, 단추로).
  useEffect(() => { if (!framed.current && plan && play) { framed.current = true; frame(); } }, [plan, play, frame]);

  // ── 3D 에서 찍기 ──────────────────────────────────────────────────────────────────────────────────────────────
  const [active, setActive] = useState(0);
  const lineStart = useRef<Vec3 | null>(null), [lineKv, setLineKv] = useState(22.9), [lineHigh, setLineHigh] = useState(10);
  /** 크레인을 그 자리로 — 받침 높이에 맞춰 세운다. */
  const moveStand = useCallback((i: number, x: number, y: number, turn?: number) => {
    if (!map || !crane) return;
    kept.current = { crane: true, place: true }; setDirty(true);
    setStands((prev) => prev.map((s, k) => { if (k !== i) return s; const t = turn ?? s.turn; return { ...s, at: [x, y, footing(crane, x, y, t, map)?.z ?? s.at[2]], turn: t }; }));
  }, [map, crane]);
  const moveYard = useCallback((x: number, y: number, z: number, turn?: number) => {
    setDirty(true);
    setYard((prev) => { const t = turn ?? prev?.turn ?? member?.place.turn ?? 0, low = map && member ? layingAt(map, x, y, t, member.size[0], Math.max(2.5, member.size[1])) : NaN; return { at: [x, y, Number.isNaN(low) || Math.abs(low - z) > 3 ? z : low], turn: t }; });
  }, [map, member]);
  useEffect(() => {
    clicks.current = picking && picking !== 'member' ? (x, y) => {
      const v = at.current.viewer, hit = v.pick(x, y);
      if (!hit) return true;
      const p = v.sceneToModel(hit.point.x, hit.point.y, hit.point.z);
      if (picking === 'yard') { moveYard(p[0], p[1], p[2]); setPicking(null); }
      else if (picking === 'stand') { moveStand(active, p[0], p[1]); setPicking(null); }
      else {
        const q: Vec3 = [p[0], p[1], p[2] + lineHigh];
        if (!lineStart.current) { lineStart.current = q; setNote('가공전선 반대쪽 끝의 하부 지반을 클릭하세요.'); }
        else { const a = lineStart.current; lineStart.current = null; setNote(''); setDirty(true); setLines((l) => [...l, { a, b: q, kv: lineKv }]); setPicking(null); }
      }
      return true;
    } : null;
    return () => { clicks.current = null; };
  }, [clicks, picking, active, moveStand, moveYard, lineKv, lineHigh]);
  useEffect(() => { if (picking !== 'line' && lineStart.current) { lineStart.current = null; setNote(''); } }, [picking]);
  // Esc: 찍기를 그만둔다(통합모델의 「선택 해제」보다 먼저).
  useEffect(() => {
    if (!picking || (picking === 'member' && !member)) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); setPicking(null); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [picking, member]);

  // ── 값 바꾸기 ─────────────────────────────────────────────────────────────────────────────────────────────────
  const change = <A extends unknown[]>(fn: (...a: A) => void) => (...a: A) => { setDirty(true); fn(...a); };
  const set = {
    load: change((v: number) => { setLoad(v); setHow('직접 입력'); }),
    gear: change(setGear),
    sling: change((v: number) => setSlings((s) => (pair ? { ...s, two: v } : { ...s, one: v }))),
    limits: change(setLimits),
    length: change((i: number, n: number) => { kept.current = { crane: true, place: true }; setStands((prev) => prev.map((s, k) => (k === i ? { ...s, length: n } : s))); }),
    turn: (i: number, d: number) => { const s = stands[i]; if (s) moveStand(i, s.at[0], s.at[1], d); },
    yardTurn: (d: number) => { if (yard) moveYard(yard.at[0], yard.at[1], yard.at[2], d); },
    chart: change((c: OwnChart | null) => { kept.current = { crane: true, place: false }; setChart(c); setStands([]); }),
    onTruck: change(setOnTruck),
    hideAbove: change(setHideAbove),
    title: change(setTitle), day: change(setDay), memo: change(setMemo),
    dropLine: change((i: number) => setLines((l) => l.filter((_, k) => k !== i))),
  };

  /** 작업계획서의 그림 두 장: 부재를 놓는 순간을 위에서, 붐 옆에서 — 3D 에 놓인 크레인과 부재 그대로. */
  const drawings = useCallback(async (): Promise<{ planPic: string | null; sidePic: string | null }> => {
    const v = at.current.viewer, end = play?.at(1);
    if (!stage || !plan || !crane || !review || !map || !end) return { planPic: null, sidePic: null };
    const d = { crane, plan, routes: review.routes, map }, top = planFrame(d, ...PLAN_MM), side = sideFrame(d, heaviest(review.routes), ...SIDE_MM), url = async (b: Blob | null) => (b ? readUrl(b) : null);
    const planPic = await v.drawing({ at: [top.cx, top.cy, plan.stands[0].at[2]], look: [0, 0, -1], up: [0, 1, 0], size: top.size, depth: [400, 200], px: PLAN_MM[0] * 9, staged: (draw) => stage.still(plan, crane, end, true, draw) }).then(url).catch(() => null);
    const sidePic = side && await v.drawing({ at: side.at, look: side.look, up: [0, 0, 1], size: side.size, depth: side.depth, px: SIDE_MM[0] * 12, clear: true, staged: (draw) => stage.still(plan, crane, end, false, draw) }).then(url).catch(() => null);
    return { planPic, sidePic };
  }, [stage, plan, crane, review, map, play]);

  // ── 저장·열기 ─────────────────────────────────────────────────────────────────────────────────────────────────
  /** 크레인마다 출입 통제 원(번호) — 저장하는 사진과 TBM·이슈의 위험 표시로 함께 쓴다. */
  const keepOut = useMemo<BimMark[]>(() => (plan && review ? plan.stands.flatMap((s, i) => {
    const r = review.routes[i];
    if (!r) return [];
    const reach = clearRadius(plan, r), a = Math.atan2(s.at[1] - plan.place.at[1], s.at[0] - plan.place.at[0]), z = s.at[2] + 0.6;
    return [{ n: i + 1, cat: 'lift', shape: 'ring' as const, c: [s.at[0], s.at[1], z] as Vec3, r: reach, at: [s.at[0] + reach * Math.cos(a), s.at[1] + reach * Math.sin(a), z + 0.8] as Vec3, label: '양중', note: `출입통제구역 반경 ${Math.ceil(reach)} m`, refs: [] }];
  }) : []), [plan, review]);
  /** 지금 화면의 사진(데이터 주소, 저장할 수 있는 크기 안). */
  const picture = useCallback(async (): Promise<string | null> => {
    for (const w of [1280, 880, 640]) {
      const blob = await at.current.viewer.snapshot(w), url = await readUrl(blob);
      if (url.length <= 560_000) return url;
    }
    return null;
  }, []);
  const save = useCallback(async (): Promise<string | null> => {
    const { viewer: v, externalOf, author } = at.current;
    if (!member || !plan || !review || saving) return null;
    setSaving(true); setError('');
    try {
      const guids = (await Promise.all(member.ids.map((id) => externalOf(id).catch(() => null)))).filter((x): x is string => !!x);
      const view: BimView = { engine: 'mir', ...v.getView(), objects: guids, names: [member.name], count: member.ids.length, at: new Date().toISOString(), marks: keepOut };
      v.setMarks(keepOut);
      const image = await picture().finally(() => v.setMarks(null));
      const name = (title.trim() || `${member.name} 양중`).slice(0, 120);
      const body: SavedPlan = {
        member: { guids, name: member.name }, weightHow: how, machine: plan.machine, stands: plan.stands, limits, hideAbove, note: memo || undefined,
        job: { load: plan.load, gear: plan.gear, size: plan.size, sling: plan.sling, pick: plan.pick, place: plan.place, arm: plan.arm, lines: plan.lines },
        chart: chart ? { name: chart.name, columns: chart.columns } : null,
      };
      const id = await savePlan(projectId, { id: planId, title: name, work_date: day, view, image, author, plan: body, result: {
        checks: review.checks.map(({ key, grade: g, value, note: n, who }) => ({ key, grade: g, value, note: n, who })), use: review.use,
        crane: `${crane!.name}${pair ? ' 2대' : ''}`, radius: Math.max(...review.routes.map((r) => r?.frames[r.frames.length - 1].radius ?? 0)), clear: Math.max(0, ...keepOut.map((m) => m.r ?? 0)),
      } });
      setPlanId(id); setTitle(name); setDirty(false); reload();
      return id;
    } catch (e) { setError(`저장하지 못했습니다: ${errMessage(e)}`); return null; }
    finally { setSaving(false); }
  }, [member, plan, crane, pair, review, keepOut, saving, title, day, planId, projectId, how, limits, hideAbove, chart, memo, picture, reload]);
  const open = useCallback(async (id: string) => {
    setNote('작업계획을 여는 중…'); setError('');
    try {
      const row = await getPlan(id), p = row.plan, ids = [...(await at.current.findExternal(p.member.guids)).values()];
      if (!ids.length) throw new Error('이 작업계획의 부재가 현재 모델에 없습니다.');
      at.current.setSelection([]);
      if (row.view) at.current.viewer.setView(row.view, true);
      if (!(await readMember(ids, p))) return;
      const base = p.stands[0]?.at[2] ?? p.job.pick.at[2], truck = p.job.pick.at[2] - base > 0.8, two = !!p.job.arm;
      kept.current = { crane: true, place: true };
      setLoad(p.job.load); setGear(p.job.gear); setHow(p.weightHow); setLimits({ ...LIMITS, ...p.limits }); setLines(p.job.lines ?? []); setHideAbove(p.hideAbove); setOnTruck(truck);
      setSlings(two ? { one: slingFor(p.job.size[0], false), two: p.job.sling } : { one: p.job.sling, two: slingFor(p.job.size[0], true) });
      setYard({ at: [p.job.pick.at[0], p.job.pick.at[1], p.job.pick.at[2] - (truck ? DECK : BLOCK)], turn: p.job.pick.turn });
      setPair(two); setChart(p.chart ? { machine: p.machine, ...p.chart } : null); setCraneId(p.machine); setStands(p.stands); setActive(0);
      setPlanId(row.id); setTitle(row.title); setDay(row.work_date); setMemo(p.note ?? ''); setDirty(false);
    } catch (e) { setError(errMessage(e)); } finally { setNote(''); }
  }, [readMember]);
  const remove = useCallback(async (id: string) => { try { await removePlan(id); setPlans((l) => l?.filter((x) => x.id !== id) ?? l); setPlanId((v) => (v === id ? null : v)); } catch (e) { setError(`삭제하지 못했습니다: ${errMessage(e)}`); } }, []);
  /** 처음(부재 고르기)으로. */
  const reset = useCallback(() => {
    seq.current++; kept.current = { crane: false, place: false };
    setMember(null); setMap(null); setOver([]); setFound(NONE); setStands([]); setCraneId(null); setYard(null); setChart(null); setLines([]); setPair(false); setPlaying(false);
    setPlanId(null); setTitle(''); setDay(null); setMemo(''); setPicking('member'); setNote(''); setError(''); setDirty(false); setReading(false);
    at.current.setSelection([]);
  }, []);

  return {
    cranes, credit, note, error, setError, reading, picking, setPicking,
    member, load, gear, how, sling: pair ? slings.two : slings.one, over, hideAbove, onTruck, yard, pair, limits, lines, map, drawings,
    found, finding, shown, crane, stands, chart, moved, chooseCrane, backToBest,
    plan, review, grade, play, moment, time, playing, frame,
    setTime: (v: number) => { setPlaying(false); setTime(v); },
    setPlaying: (v: boolean) => { if (v) setTime((t) => (t >= 1 ? 0 : t)); setPlaying(v); },
    active, setActive, moveStand, moveYard, lineKv, setLineKv, lineHigh, setLineHigh, set, again: () => setAsked((n) => n + 1),
    plans, planId, title, day, memo, dirty, saving, save, open, remove, reset,
  };
}
export type Equip = ReturnType<typeof useEquip>;

export const readUrl = (blob: Blob): Promise<string> => new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(String(f.result)); f.onerror = () => no(new Error('그림을 읽지 못했습니다.')); f.readAsDataURL(blob); });
