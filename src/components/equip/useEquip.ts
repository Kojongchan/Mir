/**
 * 장비 운용(D57·D59)의 흐름. 작업 방식은 둘이고 사용자가 고른다.
 * · 부재 기준 — 부재를 고르면 → 무게·크기를 모델에서 읽고 → 둘레를 위에서 내려다본 높이 지도를 만들고 → 들어 올릴 자리를 잡고 → 작은 크레인부터
 *   세울 자리를 찾아(한 대로 안 되면 두 대로) → 가장 좋은 것을 세워 검토한다. 사람은 그다음 옮기고 바꾸면 된다.
 * · 장비 기준 — 크레인을 먼저 세워 고정하고 → 부재를 차례로 고르면(인양 순서) → 앞 순서의 부재는 거치된 것으로 보며 모두 검토하고, 이어서 재생한다.
 * 검토는 하나다(lib/equip/series — 부재 기준은 부재가 하나뿐인 순서). 사람이 고른 크레인과 옮긴 자리는 저절로 바꾸지 않는다.
 */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { BimMark, BimView } from '../../lib/bimView';
import { farthest, withChart } from '../../lib/equip/chart';
import { drivable, layingAt, type HeightMap } from '../../lib/equip/heights';
import { LIMITS, PAIR_SHARE, flat, footing, needOf, slingFor, timeline, worst, type Grade, type Job, type Limits, type LiftPlan, type PowerLine, type Review, type Spot, type Stand } from '../../lib/equip/lift';
import { isCrane, loadMachines, type ChartColumn, type Crane, type Machine, type Vec3 } from '../../lib/equip/machines';
import { stackOn, weightOf } from '../../lib/equip/member';
import { getPlan, listPlans, liftsOf, removePlan, savePlan, type PlanHead, type SavedPlan } from '../../lib/equip/plans';
import { headAt, rad } from '../../lib/equip/rig';
import { advance, facing, faults, fitLengths, fromBar, governing, headingAt, overall, placedOf, radiiOf, rateAt, siteOf, sits, yardBy, type Clock } from '../../lib/equip/series';
import { PLAN_MM, SIDE_MM, clearRadius, heaviest, planFrame, sideFrame, type SheetLift } from '../../lib/equip/sheet';
import { WHY_TEXT, areaFor, findYard, suggest, suggestCranes, type Found } from '../../lib/equip/suggest';
import { errMessage } from '../../lib/errors';
import { boxOf, elementsOf, freshShapes, readMembers, siblingsOf, type Element, type Member, type ModelHost } from './members';
import { EquipStage, type Scene } from './stage';

/** 통합모델 화면이 빌려 주는 것. */
export interface EquipHost extends ModelHost {
  projectId: string;
  author: string;
  selection: readonly number[];
  setSelection: (ids: number[]) => void;
  externalOf: (id: number) => Promise<string | null>;
  findExternal: (ids: string[]) => Promise<ReadonlyMap<string, number>>;
  /** 아직 없는 것으로 볼 객체 — 화면에서 숨긴다. */
  onHide: (ids: number[]) => void;
  /** 짚어 보일 객체(고른 부재). */
  onMark: (ids: number[] | null) => void;
  /** 객체마다의 색(rgba, 판정 색) — null 이면 원래대로. */
  onPaint: (paint: Uint8Array | null) => void;
  /** 사람이 숨긴 것이 바뀌면 달라지는 값 — 둘레를 다시 읽는다(보이는 것만 있는 것으로 본다). */
  hiddenKey: unknown;
  /** 이 객체를 (장비 운용이 아니라) 사람이 숨겼나. */
  isHidden: (id: number) => boolean;
  /** 3D 위의 다음 클릭을 가져간다 — 처리했으면 true. */
  clicks: MutableRefObject<((x: number, y: number) => boolean) | null>;
}

/** 작업 방식: 부재 기준(인양 부재 → 크레인 제안) · 장비 기준(크레인 배치 → 부재를 순서대로). */
export type Way = 'member' | 'crane';
/** 지금 3D 에서 무엇을 찍는 중인가. */
export type Picking = 'member' | 'yard' | 'stand' | 'line' | null;
export interface OwnChart { machine: string; name: string; columns: ChartColumn[] }
/** 둘레를 읽은 것: 높이 지도, 부재 위에 놓일 것(뺐다), 이 지도에서 「아직 없는 것」으로 뺀 인양 부재. */
interface Look { map: HeightMap; over: number[]; keys: ReadonlySet<string>; whole: boolean }
type Area = [number, number, number, number];

/** 부재가 이보다 길어야 두 대로 드는 것을 생각한다 m. */
const LONG = 8;
/** 한 번에(부재 기준) 묶어 들거나, 순서에(장비 기준) 넣을 수 있는 부재 수. */
const MOST = 40;
/** 트레일러 짐칸 높이, 바닥에 괸 받침목 높이 m. */
const DECK = 1.55, BLOCK = 0.2;
/** 높이 지도: 볼 곳에서 이만큼, 한 칸 m. 볼 곳이 지도 끝에서 KEEP 안으로 들어오면 다시 읽는다. */
const REACH = 72, CELL = 0.3, KEEP = 48;
/** 오른쪽 창 폭의 반만큼 장면을 왼쪽으로. 창 너비가 NARROW px 이하면 창이 아래에 있다(index.css). */
const SHIFT = 185, NARROW = 900;
/** 지반을 찍을 때 화면 1화소가 이보다 크면(m) 먼저 확대한다 · 그때 다가가는 거리 m. */
const GRAIN = 0.35, CLOSE = 120;
/** 장비 기준에서 처음 세울 크레인. */
const FIRST = 'mobile-200';
/** 상세 모델을 끝까지 받지 못했을 때 — 거친 단계의 지형·형상은 몇십 cm 에서 몇 m 까지 어긋난다. */
const LOOSE = '부재의 상세 형상을 모두 받지 못해 규격·위치가 실제와 다를 수 있습니다. 네트워크 상태를 확인하고 「주변 지형·구조물 다시 검토」를 클릭하세요.';
const ROUGH = '주변 지형·구조물의 상세 데이터를 모두 받지 못해 지반 고저차·이격거리가 실제와 다를 수 있습니다. 네트워크 상태를 확인하고 「주변 지형·구조물 다시 검토」를 클릭하세요.';
const NONE: Found[] = [], SETTLED: Clock = { k: 0, t: 1 };
const PAINT: Record<Grade | 'wait', readonly [number, number, number]> = { ok: [22, 163, 74], warn: [245, 158, 11], no: [220, 38, 38], wait: [38, 128, 255] };
const round1 = (v: number) => Math.round(v * 10) / 10;
/** 두 대로 들 때 달기점: 가운데에서(길이의 42 %). */
const armOf = (m: Member) => round1(m.size[0] * 0.42);
const pause = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
const WAY_KEY = 'mir.equip.way';
const lastWay = (): Way => { try { return localStorage.getItem(WAY_KEY) === 'crane' ? 'crane' : 'member'; } catch { return 'member'; } };

export function useEquip(host: EquipHost) {
  const { viewer, projectId, clicks, hiddenKey, selection } = host;
  const at = useRef(host);
  at.current = host;
  const [machines, setMachines] = useState<Machine[]>([]), [credit, setCredit] = useState({ text: '', home: '' });
  /** 진행 중인 일 · 잘못된 것 · 알려 둘 것(한 번 읽고 닫는다). */
  const [note, setNote] = useState(''), [error, setError] = useState(''), [tip, setTip] = useState('');
  const [way, setWayNow] = useState<Way>(lastWay), [picking, setPicking] = useState<Picking>(way === 'member' ? 'member' : 'stand');
  /** 인양 부재(장비 기준이면 인양 순서대로)와 그 중량. */
  const [members, setMembers] = useState<Member[]>([]), [weights, setWeights] = useState<Record<string, { t: number; how: string }>>({});
  /** 재생 위치 — 지금 보는 부재이기도 하다. */
  const [clock, setClock] = useState<Clock>(SETTLED), [playing, setPlaying] = useState(false);
  const [gear, setGear] = useState(1), [slings, setSlings] = useState({ one: 3, two: 2 });
  /** 부재 위에 놓일 것(바닥판·궤도 …)을 아직 없는 것으로 보고 숨기나. */
  const [hideAbove, setHideAbove] = useState(true), [onTruck, setOnTruck] = useState(true), [yard, setYard] = useState<Spot | null>(null);
  const [limits, setLimits] = useState<Limits>(LIMITS), [lines, setLines] = useState<PowerLine[]>([]);
  const [area, setArea] = useState<Area | null>(null), [look, setLook] = useState<Look | null>(null), [reading, setReading] = useState(false), [left, setLeft] = useState(0), [asked, setAsked] = useState(0);
  const [found, setFound] = useState(NONE), [finding, setFinding] = useState(false);
  const [craneId, setCraneId] = useState<string | null>(way === 'crane' ? FIRST : null), [pair, setPair] = useState(false), [stands, setStands] = useState<Stand[]>([]), [chart, setChart] = useState<OwnChart | null>(null);
  /** 붐 길이를 저절로 맞추나(장비 기준, 또는 부재 기준에서 크레인을 옮긴 뒤). */
  const [auto, setAuto] = useState(true);
  const [plans, setPlans] = useState<PlanHead[] | null>(null), [planId, setPlanId] = useState<string | null>(null), [title, setTitle] = useState(''), [day, setDay] = useState<string | null>(null), [memo, setMemo] = useState('');
  const [saving, setSaving] = useState(false), [dirty, setDirty] = useState(false);
  const [stage, setStage] = useState<EquipStage | null>(null), [active, setActive] = useState(0);
  /** 사람이 정한 것 — 크레인을 골랐나, 자리를 옮겼나, 인양 위치·달기구·줄걸이를 정했나. 저절로 찾은 것이 덮지 않게. */
  const kept = useRef({ crane: false, place: false, yard: false, gear: false, sling: false });
  /** 처음 세운 크레인(차체 방향을 아직 정하지 않음) — 둘레를 읽고 나서 고른 쪽으로 돌린다. */
  /** 아직 둘레를 읽지 못한 채 세운 크레인 · 사람이 차체 방향을 정한 크레인. */
  const fresh = useRef(new Set<number>()), turned = useRef(new Set<number>()), framed = useRef(false), ended = useRef(false), search = useRef<AbortController | null>(null);

  const cur = Math.min(clock.k, Math.max(0, members.length - 1)), member = members[cur] ?? null, time = clock.t, map = look?.map ?? null;
  const load = member ? weights[member.key]?.t ?? 0 : 0, how = member ? weights[member.key]?.how ?? '' : '';
  /** 비동기 일이 그때의 값을 보는 창. */
  const now = useRef({ members, stands, craneId, pair, way, look });
  now.current = { members, stands, craneId, pair, way, look };

  useEffect(() => { let alive = true; loadMachines().then((l) => { if (alive) { setMachines(l.machines); setCredit({ text: l.credit, home: l.home }); } }).catch((e) => { if (alive) setError(errMessage(e)); }); return () => { alive = false; }; }, []);
  useEffect(() => { const s = new EquipStage(viewer); setStage(s); return () => { setStage(null); s.dispose(); }; }, [viewer]);
  const reload = useCallback(() => { listPlans(projectId).then(setPlans).catch((e) => { setPlans([]); setError(`저장된 작업계획을 불러오지 못했습니다: ${errMessage(e)}`); }); }, [projectId]);
  useEffect(reload, [reload]);

  // ── 부재 ──────────────────────────────────────────────────────────────────────────────────────────────────────
  /** 그 사이 다른 일(새 계획·다른 계획 열기)을 시작하면 하던 읽기를 버린다. */
  const epoch = useRef(0), queue = useRef<Promise<void>>(Promise.resolve());
  /** 계획 하나에 딸린 것을 모두 비운다(작업 방식·검토 기준은 그대로). */
  const blank = useCallback(() => {
    kept.current = { crane: false, place: false, yard: false, gear: false, sling: false }; fresh.current.clear(); turned.current.clear(); framed.current = false; ended.current = false; search.current?.abort();
    setMembers([]); setWeights({}); setClock(SETTLED); setPlaying(false); setLook(null); setFound(NONE); setYard(null); setStands([]); setPair(false); setActive(0); setAuto(true); setChart(null); setLines([]);
    setPlanId(null); setTitle(''); setDay(null); setMemo(''); setDirty(false);
  }, []);
  /** 읽은 부재의 중량과, 달기구·줄걸이 높이의 처음 값(여럿이면 큰 쪽 — 같은 달기구로 차례로 든다). */
  const adopt = useCallback((got: readonly Member[], all: readonly Member[]) => {
    setWeights((w) => ({ ...w, ...Object.fromEntries(got.map((m) => [m.key, { t: round1(m.weight?.t ?? 0), how: m.weight?.how ?? '' }])) }));
    const known = all.filter((m) => m.weight);
    if (!kept.current.gear) setGear(known.length ? Math.max(0.5, ...known.map((m) => round1(m.weight!.t * 0.05))) : 1);
    if (!kept.current.sling) setSlings({ one: Math.max(...all.map((m) => slingFor(m.size[0], false))), two: Math.max(...all.map((m) => slingFor(m.size[0], true))) });
  }, []);
  /** 부재 기준: 고른 것(여럿이면 한 번에)을 들 부재로. */
  const takeOne = useCallback(async (picked: readonly number[]) => {
    const mine = ++epoch.current, live = () => mine === epoch.current;
    if (picked.length > MOST) { setError(`부재 ${picked.length.toLocaleString()}개를 선택했습니다. 1회에 인양할 부재만 선택하세요(최대 ${MOST}개).`); return; }
    setNote('부재 규격·중량 확인 중…'); setError('');
    try {
      const got = await readMembers(at.current, [await elementsOf(at.current, picked)], live);
      if (!got || !live()) return;
      blank(); setCraneId(null); setPicking(null); setMembers(got); adopt(got, got);
      if (got.some((m) => m.loose)) setError(LOOSE);
    } catch (e) { if (live()) setError(errMessage(e)); } finally { if (live()) setNote(''); }
  }, [blank, adopt]);
  /** 장비 기준: 고른 것을 하나씩 인양 순서 끝에. 이미 있는 부재를 고르면 그 부재를 본다. */
  const nearFirst = useRef(async (list: Element[]): Promise<Element[]> => list);
  const addMembers = useCallback((picked: readonly number[]): Promise<void> => {
    const mine = epoch.current, live = () => mine === epoch.current;
    return (queue.current = queue.current.then(async () => {
      if (!live()) return;
      setNote('부재 규격·중량 확인 중…'); setError(''); setTip('');
      try {
        const own = await elementsOf(at.current, picked, true), list = now.current.members, fresh_ = own.filter((e) => !list.some((m) => m.ids.includes(e.id)));
        // 모델 트리에서 유형을 골랐으면(여럿으로 펼쳐짐) 크레인이 닿는 것만, 거치 위치가 먼 것부터.
        const add = own.length > picked.length ? await nearFirst.current(fresh_) : fresh_;
        if (!live()) return;
        if (add.length < fresh_.length) setTip(add.length ? `작업반경을 벗어난 부재 ${fresh_.length - add.length}개는 제외하고 ${add.length}개를 추가했습니다.` : `선택한 부재 ${fresh_.length}개가 모두 크레인의 작업반경을 벗어나 추가하지 않았습니다.`);
        if (!add.length && fresh_.length) return;
        if (!add.length) { const k = list.findIndex((m) => own.some((e) => m.ids.includes(e.id))); if (k >= 0) { setPlaying(false); setClock({ k, t: 1 }); } return; }
        if (list.length + add.length > MOST) { setError(`인양 부재는 최대 ${MOST}개까지 추가할 수 있습니다(선택 ${add.length.toLocaleString()}개).`); return; }
        const got = await readMembers(at.current, add.map((e) => [e]), live);
        if (!got || !live()) return;
        const all = [...now.current.members, ...got];
        setMembers(all); adopt(got, all); setPlaying(false); setClock({ k: all.length - got.length, t: 1 }); setDirty(true);
        now.current = { ...now.current, members: all }; // 바로 이어지는 다음 추가가 보게
        if (got.some((m) => m.loose)) setError(LOOSE);
      } catch (e) { if (live()) setError(errMessage(e)); } finally { if (live()) setNote(''); }
    }));
  }, [adopt]);
  /** 상세 형상을 받지 못했던 부재만 다시 읽는다. */
  const reread = useCallback(async () => {
    const mine = epoch.current, live = () => mine === epoch.current, poor = now.current.members.filter((m) => m.loose);
    if (!poor.length) return;
    try {
      const got = await readMembers(at.current, await Promise.all(poor.map((m) => elementsOf(at.current, m.ids))), live, poor);
      if (!got || !live()) return;
      setMembers((list) => list.map((m) => got.find((g) => g.key === m.key) ?? m));
      if (got.some((m) => m.loose)) setError(LOOSE);
    } catch (e) { if (live()) setError(errMessage(e)); }
  }, []);
  // 부재를 고르는 중에는 3D 에서 누른 것이 곧 들 부재다.
  useEffect(() => {
    if (picking !== 'member' || !selection.length) return;
    at.current.setSelection([]);
    if (way === 'crane') void addMembers(selection); else void takeOne(selection);
  }, [picking, selection, way, takeOne, addMembers]);
  /** 인양 순서를 바꾼다 — 보던 부재는 계속 본다. */
  const reorder = useCallback((next: Member[]) => { const k = member ? next.indexOf(member) : -1; setMembers(next); setPlaying(false); setClock({ k: k < 0 ? Math.min(cur, Math.max(0, next.length - 1)) : k, t: 1 }); setDirty(true); }, [member, cur]);

  // ── 둘레 읽기(높이 지도): 숨긴 것·인양 부재·그 위에 올 것은 빼고 ──────────────────────────────────────────────
  // 볼 곳: 부재 기준이면 부재가 놓일 곳, 장비 기준이면 크레인. 조금 옮길 때마다 다시 읽지 않게, 지도 끝에 가까워질 때만 새로 잡는다.
  const focus = useMemo(() => (way === 'crane' ? stands : members.slice(0, 1).map((m) => m.place)).map((s) => s.at), [way, stands, members]);
  useEffect(() => {
    if (!focus.length) return;
    // 크레인 둘레는 훅과 부재 끝이 가는 데까지.
    const far = way === 'crane' ? Math.min(REACH - 4, Math.max(40, ...members.flatMap((m) => focus.map((p) => flat(p, m.place.at) + m.size[0] / 2 + 3)).filter((d) => d < REACH))) : KEEP;
    const inside = (a: Area, p: readonly number[], m: number) => p[0] > a[0] + m && p[0] < a[2] - m && p[1] > a[1] + m && p[1] < a[3] - m;
    if (area && focus.every((p) => inside(area, p, far)) && (!yard || inside(area, yard.at, REACH - KEEP))) return;
    const all = yard ? [...focus, yard.at] : focus, x = all.map((p) => p[0]), y = all.map((p) => p[1]), next = areaFor([Math.min(...x), Math.min(...y)], [Math.max(...x), Math.max(...y)], REACH);
    if (!area || next.some((v, i) => Math.abs(v - area[i]) > 0.5)) setArea(next);
  }, [area, focus, yard, way, members]);
  /** 지금 장비 운용이 숨겨 둔 객체. */
  const hid = useRef<number[]>([]);
  const setKey = useMemo(() => members.map((m) => m.key).sort().join('|'), [members]), needs = way === 'crane' ? stands.length > 0 : members.length > 0;
  useEffect(() => {
    if (!area || !needs) return;
    const stop = new AbortController();
    setReading(true);
    void (async () => {
      await pause(200);
      if (stop.signal.aborted) return;
      const list = now.current.members, own = new Set(list.flatMap((m) => [...m.all]));
      const shapes = (ids: ReadonlySet<number>) => { const g = viewer.objectMesh(ids); if (!g) return null; g.dispose(); return { points: g.getAttribute('position').array, ids: g.userData.ids as number[] }; };
      const box = [Infinity, Infinity, -Infinity, -Infinity];
      for (const { place: { at: [cx, cy], turn }, size } of list) { const half = size[0] / 2 + 1, hx = Math.abs(Math.cos(rad(turn))) * half + 6, hy = Math.abs(Math.sin(rad(turn))) * half + 6; box[0] = Math.min(box[0], cx - hx); box[1] = Math.min(box[1], cy - hy); box[2] = Math.max(box[2], cx + hx); box[3] = Math.max(box[3], cy + hy); }
      const d = await viewer.lookDown(area, CELL, {
        without: own, signal: stop.signal, onLeft: setLeft,
        // 앞서 읽고 숨긴 상부 부재는 다시 있는 것으로 보고 읽는다 — 안 그러면 두 번째에는 「상부에 없다」고 알고 화면에 되살아난다.
        reveal: () => hid.current.filter((id) => !at.current.isHidden(id)),
        peel: hideAbove && list.length ? { area: box as Area, find: (see) => { const g = shapes(own); return g ? stackOn(g.points, own, see, shapes) : []; } } : undefined,
      });
      if (stop.signal.aborted) return;
      if (d) setLook({ map: d.map, over: d.peeled, keys: new Set(list.map((m) => m.key)), whole: d.whole });
      if (d && !d.whole) setError(ROUGH); else if (!d) setError('주변 지형·구조물을 검토하지 못했습니다. 「주변 지형·구조물 다시 검토」를 클릭하세요.');
    })().catch((e) => { if (!stop.signal.aborted) setError(errMessage(e)); }).finally(() => { if (!stop.signal.aborted) { setReading(false); setLeft(0); } });
    return () => { stop.abort(); setReading(false); setLeft(0); };
  }, [viewer, area, needs, setKey, hideAbove, asked, hiddenKey]);
  /** 지도가 이 부재들을 모두 빼고 본 것인가 — 아니면 제 형상을 지장물로 볼 수 있어 검토를 미룬다. */
  const seen = !!look && members.every((m) => look.keys.has(m.key));
  /** 거친 단계의 지형·형상이 섞인 검토 — 다시 받을 때까지 화면과 작업계획서에 밝힌다. */
  const rough = (!!look && !look.whole) || members.some((m) => m.loose);
  const site = useMemo(() => (map ? siteOf(map, members.map((m) => ({ width: m.size[1], placed: way === 'crane' ? placedOf(m.ids[0], m.points, map) : null }))) : null), [map, members, way]);

  // ── 계획과 검토 ───────────────────────────────────────────────────────────────────────────────────────────────
  const pick = useMemo<Spot | null>(() => (yard ? { at: [yard.at[0], yard.at[1], yard.at[2] + (onTruck ? DECK : BLOCK)], turn: yard.turn } : null), [yard, onTruck]);
  const cranes = useMemo(() => machines.filter(isCrane).map((c) => (chart?.machine === c.id ? withChart(c, chart.name, chart.columns) : c)), [machines, chart]);
  const crane = useMemo<Crane | null>(() => cranes.find((m) => m.id === craneId) ?? null, [cranes, craneId]);
  const jobOf = useCallback((m: Member, two: boolean, from: Spot | null = pick): Job | null => { const t = weights[m.key]?.t ?? 0; return from && t > 0 ? { load: t, gear, size: m.size, sling: two ? slings.two : slings.one, pick: from, place: m.place, arm: two ? armOf(m) : undefined, lines } : null; }, [weights, pick, gear, slings, lines]);
  /** 이 크레인을 이 자리들에 세웠을 때 부재마다의 계획. */
  const plansFor = useCallback((c: Crane, on: readonly Stand[], from: Spot | null = pick): (LiftPlan | null)[] => members.map((m) => { const j = jobOf(m, on.length > 1, from); return j && { ...(way === 'crane' ? facing(j, on) : j), machine: c.id, stands: [...on] }; }), [members, jobOf, way, pick]);
  const nameOf = useCallback((id: number) => {
    // 형상 마디의 이름은 재료뿐이라(「@콘크리트」) 그 위 부재 이름으로.
    const t = at.current.tree, k = now.current.members.findIndex((m) => m.ids[0] === id), good = [...t.path(id)].reverse().find((n) => !/^[#@]|^솔리드$|^\d+$/.test(t.name(n)));
    return `${t.name(good ?? id)}${k >= 0 && now.current.way === 'crane' ? `(${k + 1}번)` : ''}`;
  }, []);
  const full = !!crane && stands.length === (pair ? 2 : 1) && stands.every((s) => s.length < crane.boom.lengths.length);
  const series = useMemo(() => (crane && full ? plansFor(crane, stands) : members.map(() => null)), [crane, full, stands, members, plansFor]);
  const reviews = useMemo<(Review | null)[]>(() => (crane && site && seen ? site.review(crane, series, limits, nameOf) : members.map(() => null)), [crane, site, seen, series, limits, nameOf, members]);
  const plan = series[cur] ?? null, review = reviews[cur] ?? null, grade = overall(reviews);
  /** 저장·작업계획서의 대표 부재: 장비 기준이면 가장 불리한 부재. */
  const main = way === 'crane' ? governing(reviews) : 0;
  const lifts = useMemo(() => members.map((m, k) => { const p = series[k] ?? null, r = reviews[k] ?? null; return { member: m, load: weights[m.key]?.t ?? 0, how: weights[m.key]?.how ?? '', plan: p, review: r, grade: r && worst(r.checks), radii: p && radiiOf(p) }; }), [members, series, reviews, weights]);
  const play = useMemo(() => (plan && crane && review ? timeline(crane, plan, review.routes) : null), [plan, crane, review]);
  /** 1 을 지나면 온 길을 빈 훅으로 되돌아간다. */
  const moment = useMemo(() => play?.at(time <= 1 ? time : 2 - time) ?? null, [play, time]), empty = time > 1;

  // ── 인양 위치 ─────────────────────────────────────────────────────────────────────────────────────────────────
  // 부재 기준: 처음에는 거치 위치에서 가까운 고른 땅으로.
  useEffect(() => {
    if (way !== 'member' || !map || !member || !seen || yard) return;
    const y = findYard(map, member.place, member.size);
    if (y) setYard(y); else setError('거치 위치 주변에서 인양 위치로 쓸 평탄한 지반을 찾지 못했습니다. 「인양 위치」를 3D에서 직접 지정하세요.');
  }, [way, map, member, seen, yard]);
  // 장비 기준: 고정한 크레인 가까이. 사람이 정하지 않았으면, 크레인을 옮겨 닿지 않거나 겹치게 됐을 때 다시 찾는다.
  const heavy = useMemo(() => members.reduce((b, m, k) => ((weights[m.key]?.t ?? 0) > (weights[members[b]?.key ?? '']?.t ?? 0) ? k : b), 0), [members, weights]);
  useEffect(() => {
    if (way !== 'crane' || !crane || !map || !site || !seen || !full || !members.length || kept.current.yard) return;
    const close = reviews[heavy]?.checks.some((c) => c.key === 'near' && c.grade === 'no'), reach = yard && rateAt(crane, series.flatMap((p) => (p ? [{ ...p, place: p.pick }] : [])), stands, limits).use;
    if (yard && !close && reach !== null && reach <= limits.use) return;
    const wait = setTimeout(() => {
      const job = jobOf(members[heavy], pair, { at: [0, 0, 0], turn: 0 });
      if (!job) return;
      const from = (g: Spot): Spot => ({ at: [g.at[0], g.at[1], g.at[2] + (onTruck ? DECK : BLOCK)], turn: g.turn }), only = (on: readonly Stand[], g: Spot) => site.review(crane, plansFor(crane, on, from(g)).map((p, k) => (k === heavy ? p : null)), limits, nameOf);
      const y = yardBy(map, crane, stands, job, onTruck ? DECK : BLOCK, limits, (g) => { const jobs = plansFor(crane, stands, from(g)).filter((p, k): p is LiftPlan => k === heavy && !!p), lengths = auto ? fitLengths(crane, jobs, stands, limits, (l) => only(stands.map((s, i) => ({ ...s, length: l[i] })), g)) : stands.map((s) => s.length); return overall(only(stands.map((s, i) => ({ ...s, length: lengths[i] })), g)) !== 'no'; });
      if (y) setYard((prev) => (prev && flat(prev.at, y.at) < 0.1 && prev.turn === y.turn ? prev : y)); else if (!yard) setError('크레인 주변에서 인양 위치로 쓸 평탄한 지반을 찾지 못했습니다. 「인양 위치」를 3D에서 직접 지정하세요.');
    }, 200);
    return () => clearTimeout(wait);
  }, [way, crane, map, site, seen, full, members, heavy, reviews, series, yard, stands, pair, onTruck, limits, auto, jobOf, plansFor, nameOf]);

  // ── 크레인 ────────────────────────────────────────────────────────────────────────────────────────────────────
  const apply = useCallback((f: Found) => {
    if (!f.best) return;
    setPair(f.two); setCraneId(f.crane.id); setStands(f.best.map((s) => ({ at: s.at, turn: s.turn, length: s.length }))); setActive(0); setAuto(true); setClock((c) => ({ k: c.k, t: 1 })); setPlaying(false);
  }, []);
  /** 후보 자리의 전체 검토(감점). */
  const check = useCallback((best: readonly Stand[], c: Crane): number => (site ? faults(site.review(c, plansFor(c, best), limits, nameOf)) : Infinity), [site, plansFor, limits, nameOf]);
  // 부재 기준: 한 대로 되는 크레인을 작은 것부터, 긴 부재면 두 대로 드는 것도 이어서 — 둘을 견줄 수 있게.
  useEffect(() => {
    if (way !== 'member') return;
    if (!member || !pick || !site || !seen || !cranes.length || !jobOf(member, false)) { setFound(NONE); return; }
    const stop = new AbortController();
    setFinding(true);
    void (async () => {
      // 값을 고치는 중에는 기다린다.
      await pause(300);
      if (stop.signal.aborted) return;
      setFound(NONE);
      const [ground] = site.grounds, ok = drivable(ground.map, [[pick.at[0], pick.at[1]]]);
      let done = kept.current.place;
      const mine = (f: Found) => f.crane.id === now.current.craneId && f.two === now.current.pair;
      for (const two of member.size[0] >= LONG ? [false, true] : [false]) {
        const j = jobOf(member, two)!, opts = { signal: stop.signal, enough: two ? 2 : 3, check };
        const show = (f: Found) => {
          if (stop.signal.aborted) return;
          setFound((v) => [...v, f]);
          if (f.best && !done && (!kept.current.crane || mine(f))) { done = true; apply(f); }
        };
        const list = await suggestCranes(cranes, j, ground, ok, limits, show, opts);
        // 사람이 고른 크레인이 거기 없으면(더 큰 것) 그것도 본다.
        const own = kept.current.crane && now.current.pair === two && !list.some(mine) ? cranes.find((c) => c.id === now.current.craneId) : undefined;
        if (own) show(await suggest(own, j, ground, ok, limits, opts));
      }
    })().catch((e) => { if (!stop.signal.aborted) setError(errMessage(e)); }).finally(() => { if (!stop.signal.aborted) setFinding(false); });
    return () => { stop.abort(); setFinding(false); };
  }, [way, jobOf, member, pick, site, seen, cranes, limits, apply, check]);
  const shown = useMemo(() => found.find((f) => f.crane.id === craneId && f.two === pair) ?? null, [found, pair, craneId]);
  // 장비 기준에서 찾아 둔 설치 가능 위치는 조건이 바뀌면 맞지 않는다.
  useEffect(() => { if (way === 'crane') { search.current?.abort(); setFound(NONE); } }, [way, members, weights, gear, slings, pick, limits, lines, craneId, pair, chart, map]);

  /** 같은 자리에 다른 기종·대수로(받침 높이만 다시). */
  const refit = useCallback((c: Crane, on: readonly Stand[]) => on.map((s): Stand => ({ at: [s.at[0], s.at[1], (map && footing(c, s.at[0], s.at[1], s.turn, map)?.z) ?? s.at[2]], turn: s.turn, length: Math.min(s.length, c.boom.lengths.length - 1) })), [map]);
  /**
   * 크레인을 고른다. 부재 기준이면 찾아 둔 자리가 있으면 거기, 없으면 이 크레인만 찾아보고, 그래도 없으면 부재 가까이에 세워 까닭을 보인다.
   * 장비 기준이면 자리는 그대로 두고 기종만 바꾼다. 2대가 되면 둘째 자리를 이어서 찍는다.
   */
  const chooseCrane = useCallback(async (id: string, two: boolean) => {
    const c = cranes.find((x) => x.id === id), mine = epoch.current;
    if (!c) return;
    setError(''); setDirty(true);
    if (way === 'crane') {
      kept.current.crane = true;
      setCraneId(id); setPair(two); setClock((v) => ({ k: v.k, t: 1 })); setPlaying(false);
      setStands((prev) => refit(c, prev.slice(0, two ? 2 : 1)));
      if (stands.length < (two ? 2 : 1)) { setActive(stands.length); setPicking('stand'); } else setActive(0);
      return;
    }
    kept.current = { ...kept.current, crane: true, place: false }; framed.current = false;
    const j = member && jobOf(member, two);
    let f = found.find((x) => x.crane.id === id && x.two === two);
    if (!f && j && site && seen && pick) {
      setFinding(true);
      try { const got = f = await suggest(c, j, site.grounds[0], drivable(site.grounds[0].map, [[pick.at[0], pick.at[1]]]), limits, { check }); setFound((v) => [...v.filter((x) => x.crane.id !== id || x.two !== two), got]); }
      catch (e) { setError(errMessage(e)); } finally { setFinding(false); }
      if (mine !== epoch.current) return; // 그 사이 다른 부재로 넘어갔다
    }
    if (f?.best) { apply(f); return; }
    setCraneId(id); setPair(two); setActive(0); setClock((v) => ({ k: v.k, t: 1 })); setPlaying(false);
    if (!member || !yard || !map) return;
    const side = (k: number): Stand => {
      const a = rad(yard.turn + 90), d = (c.tail ?? 4) + 4, x = yard.at[0] + Math.cos(a) * d + k * armOf(member) * Math.cos(rad(yard.turn)), y = yard.at[1] + Math.sin(a) * d + k * armOf(member) * Math.sin(rad(yard.turn));
      return { at: [x, y, footing(c, x, y, yard.turn, map)?.z ?? yard.at[2]], turn: yard.turn, length: Math.min(c.boom.lengths.length - 1, Math.floor(c.boom.lengths.length / 2)) };
    };
    setStands((prev) => (prev.length === (two ? 2 : 1) ? prev.map((s) => ({ ...s, length: Math.min(s.length, c.boom.lengths.length - 1) })) : two ? [side(1), side(-1)] : [side(0)]));
  }, [way, cranes, found, jobOf, site, seen, pick, limits, apply, member, yard, map, check, refit, stands]);
  // 고른 크레인에 맞는 자리가 하나도 없을 때(하중표를 바꾼 뒤 등)도 세워 두고 까닭을 보인다.
  useEffect(() => { if (way === 'member' && !finding && craneId && !stands.length && shown && !shown.best) void chooseCrane(craneId, pair); }, [way, finding, craneId, pair, stands, shown, chooseCrane]);
  /** 지금 자리가 추천 자리와 다른가 — 끌어 옮겼거나, 그렇게 저장한 계획을 다시 연 때. */
  const moved = !!shown?.best && stands.length > 0 && shown.best.some((b, i) => { const s = stands[i]; return !s || flat(s.at, b.at) > 0.1 || s.length !== b.length || Math.abs(Math.sin(rad(s.turn - b.turn) / 2)) > 0.005; });
  /** 추천 자리로 되돌리기. */
  const backToBest = useCallback(() => { if (!shown?.best) return; kept.current.place = false; setDirty(true); apply(shown); }, [shown, apply]);
  /** 장비 기준: 고른 기종을 한 번 설치해 인양 부재를 모두 들 수 있는 자리를 찾아 옮긴다. */
  const findSpot = useCallback(async () => {
    if (!crane || !site || !seen || !pick || !full) return;
    const jobs = plansFor(crane, stands).filter((p): p is LiftPlan => !!p), grounds = site.grounds.filter((_, k) => !!series[k]);
    if (!jobs.length) return;
    search.current?.abort();
    const stop = search.current = new AbortController();
    setFinding(true); setError(''); setTip('');
    try {
      const f = await suggest(crane, jobs, grounds, drivable(site.grounds[0].map, [[pick.at[0], pick.at[1]], ...stands.map((s): [number, number] => [s.at[0], s.at[1]])]), limits, { signal: stop.signal, check });
      if (stop.signal.aborted) return;
      setFound([f]);
      if (f.best) { setDirty(true); apply(f); setTip(`인양 부재 ${jobs.length}개를 모두 인양할 수 있는 위치로 크레인을 옮겼습니다(부하율 ${Math.round(Math.max(...f.best.map((s) => s.use)) * 100)} %).`); } else setError(`이 크레인으로는 한 위치에서 인양 부재 ${jobs.length}개를 모두 인양할 수 없습니다(${WHY_TEXT[f.why ?? 'load']}). 기종을 변경하거나 부재를 나누어 계획하세요.`);
    } catch (e) { if (!stop.signal.aborted) setError(errMessage(e)); } finally { if (search.current === stop) { search.current = null; setFinding(false); } }
  }, [crane, site, seen, pick, full, plansFor, stands, series, limits, check, apply]);
  // 붐 길이 자동: 자리나 부재가 바뀌고 잠깐 멈추면, 모두 인양할 수 있는 가장 짧은 길이로.
  useEffect(() => {
    if (!auto || !crane || !site || !seen || !full || (way === 'member' && !moved)) return;
    const jobs = series.filter((p): p is LiftPlan => !!p);
    if (!jobs.length) return;
    const wait = setTimeout(() => {
      const best = fitLengths(crane, jobs, stands, limits, (l) => site.review(crane, series.map((p) => p && { ...p, stands: stands.map((s, i) => ({ ...s, length: l[i] })) }), limits, nameOf));
      if (best.some((v, i) => v !== stands[i].length)) setStands((prev) => prev.map((s, i) => ({ ...s, length: best[i] ?? s.length })));
    }, 150);
    return () => clearTimeout(wait);
  }, [auto, crane, site, seen, full, way, moved, series, stands, limits, nameOf]);
  nearFirst.current = async (list) => {
    const boxes = crane && stands.length ? await at.current.boxes()?.catch(() => null) : null;
    if (!crane || !boxes) return list;
    // 상자와 중량으로 어림한다: 그 무게를 기준 부하율로 들 수 있는 가장 먼 반경 안인가(2대면 부재 가운데에서 달기점까지는 빼고 — 될 수 있는 것을 놓치지 않게).
    const rows = list.flatMap((e) => {
      const b = boxOf(boxes, at.current.tree.subtree(e.id)), t = weightOf(e.rows)?.t ?? 0;
      if (!b) return [];
      const d = Math.max(...stands.map((s) => flat(s.at, [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2]))), arm = pair ? Math.hypot(b[3] - b[0], b[4] - b[1]) * 0.42 : 0;
      return d - arm <= farthest(crane, t ? (t * (pair ? PAIR_SHARE : 1) + gear) / limits.use : 0) ? [{ e, d }] : [];
    });
    return rows.sort((a, b) => b.d - a.d).map((x) => x.e);
  };
  // 장비 기준에서 처음 세운 크레인: 둘레를 읽고 나면 받침 높이를 맞추고, 바닥이 고른 쪽으로 차체를 돌린다.
  useEffect(() => {
    if (way !== 'crane' || !map || !crane) return;
    const first = new Set(fresh.current);
    fresh.current.clear();
    setStands((prev) => {
      const next = prev.map((s, i): Stand => { const turn = first.has(i) ? headingAt(crane, s.at[0], s.at[1], map, s.turn) : s.turn, z = footing(crane, s.at[0], s.at[1], turn, map)?.z ?? s.at[2]; return turn === s.turn && Math.abs(z - s.at[2]) < 0.01 ? s : { ...s, at: [s.at[0], s.at[1], z], turn }; });
      return next.every((s, i) => s === prev[i]) ? prev : next;
    });
    // 지도나 기종이 바뀔 때만 — 끄는 동안의 높이는 moveStand 가 맞춘다.
  }, [way, map, crane]);
  // 차체 방향 자동(사람이 돌리기 전까지): 자리를 옮기거나 둘레가 바뀐 뒤 그 방향으로 앉을 수 없으면(지반 고저차·설치부 지장물) 나은 쪽으로 돌린다.
  useEffect(() => {
    if (way !== 'crane' || !map || !crane) return;
    const wait = setTimeout(() => setStands((prev) => {
      const next = prev.map((s, i): Stand => {
        const turn = turned.current.has(i) || sits(crane, s, map) ? s.turn : headingAt(crane, s.at[0], s.at[1], map, s.turn);
        return turn === s.turn ? s : { ...s, turn, at: [s.at[0], s.at[1], footing(crane, s.at[0], s.at[1], turn, map)?.z ?? s.at[2]] };
      });
      return next.every((s, i) => s === prev[i]) ? prev : next;
    }), 150);
    return () => clearTimeout(wait);
  }, [way, map, crane, stands]);
  /** 장비 기준: 기종마다 지금 위치에서의 부하율(가장 불리한 부재) — 끄는 동안에는 뒤따라 계산한다. */
  const calm = useDeferredValue(series);
  const compare = useMemo(() => { const jobs = way === 'crane' ? calm.filter((p): p is LiftPlan => !!p) : []; return jobs.length ? cranes.map((c) => ({ crane: c, ...rateAt(c, jobs, jobs[0].stands, limits) })) : []; }, [way, calm, cranes, limits]);
  /** 장비 기준: 작업반경 안의 같은 유형 부재 — 거치 위치가 먼 것부터. */
  const [kin, setKin] = useState<number[]>([]);
  useEffect(() => {
    const p = calm[cur], m = members[cur];
    if (way !== 'crane' || !crane || !p || !m || p.place.at !== m.place.at) { setKin((v) => (v.length ? [] : v)); return; }
    let alive = true;
    void at.current.boxes()?.then((boxes) => {
      if (!alive) return;
      const listed = new Set(members.flatMap((x) => x.ids)), mid = (q: readonly number[]) => Math.max(...p.stands.map((s) => flat(s.at, q)));
      const near = siblingsOf(at.current.tree, boxes, m.ids[0]).filter((s) => !listed.has(s.id) && mid(s.at) < REACH).filter((s) => { const r = rateAt(crane, [facing({ ...p, place: { at: s.at, turn: m.place.turn } }, p.stands)], p.stands, limits); return r.use !== null && r.use <= limits.use; });
      setKin(near.sort((a, b) => mid(b.at) - mid(a.at)).map((s) => s.id).slice(0, MOST - members.length));
    }).catch(() => { /* 상자를 못 받으면 하나씩 고르면 된다 */ });
    return () => { alive = false; };
  }, [way, crane, calm, cur, members, limits]);

  // ── 3D 무대 ───────────────────────────────────────────────────────────────────────────────────────────────────
  // 매단 부재를 그리는 동안 제자리의 부재는 감춘다(겹쳐 떨리지 않게). 부재 위에 올 것도, 인양 중이면 뒤 순서의 부재도 아직 없는 것으로.
  const lifted = !!moment && !empty, during = playing || time !== 1, over = look?.over;
  const hide = useMemo(() => (members.length ? [...(over ?? []), ...(lifted && member ? member.all : []), ...(way === 'crane' && during ? members.slice(cur + 1).flatMap((m) => [...m.all]) : [])] : []), [members, member, over, lifted, during, way, cur]);
  useEffect(() => { hid.current = hide; at.current.onHide(hide); }, [hide]);
  useEffect(() => { at.current.onMark(way === 'member' && member && !lifted ? [...member.all] : null); }, [way, member, lifted]);
  // 장비 기준: 부재마다 판정 색.
  const tint = way === 'crane' ? lifts.map((l) => l.grade ?? 'wait').join() : '';
  const paint = useMemo(() => {
    if (!tint) return null;
    const out = new Uint8Array(at.current.tree.n * 4);
    tint.split(',').forEach((g, k) => { for (const id of members[k]?.all ?? []) out.set([...PAINT[g as Grade | 'wait'], 255], id * 4); });
    return out;
  }, [tint, members]);
  useEffect(() => { at.current.onPaint(paint); }, [paint]);
  useEffect(() => () => { at.current.onHide([]); at.current.onMark(null); at.current.onPaint(null); }, []);
  const [ready, setReady] = useState(0);
  const count = stands.length, shape = useMemo(() => machines.filter(isCrane).find((m) => m.id === craneId) ?? null, [machines, craneId]);
  useEffect(() => {
    if (!stage) return;
    let alive = true;
    stage.setCrane(count ? shape : null, count).then((done) => { if (alive && done) setReady((n) => n + 1); }).catch((e) => { if (alive) setError(`장비 모델을 불러오지 못했습니다: ${errMessage(e)}`); });
    return () => { alive = false; };
  }, [stage, shape, count]);
  // 둘레를 읽고 나면 더 고운 형상이 들어와 있다 — 그때 다시 떼어 온다.
  useEffect(() => { stage?.setLoads(freshShapes(at.current, members).map((s, k) => ({ ...s, key: members[k].key, size: members[k].size, base: members[k].place })), pair ? 2 : 1); }, [stage, members, pair, map]);
  useEffect(() => { stage?.setTrailer(machines.find((m) => m.id === 'trailer') ?? null, onTruck && members.length ? yard : null).catch(() => { /* 트레일러 모양이 없어도 검토는 된다 */ }); }, [stage, machines, yard, onTruck, members]);
  useEffect(() => { stage?.setHeat(shown, map, limits); }, [stage, shown, map, limits]);
  useEffect(() => { stage?.setMarks(crane, stands, plan, review?.routes ?? [], map); }, [stage, crane, stands, plan, review, map]);
  const scene = useMemo<Scene>(() => ({ crane, stands, plan, moment, key: member?.key ?? null, empty }), [crane, stands, plan, moment, member, empty]);
  useEffect(() => { stage?.pose(scene); }, [stage, scene, ready, pair, map, members]);
  // 재생: 부재마다 실제 시간의 12배쯤(8~24초), 여러 부재를 이어서 볼 때는 더 빠르게. 인양할 수 없는 부재는 건너뛴다.
  const span = useRef(0.1);
  span.current = !play ? 0.1 : members.length > 1 ? Math.min(12, Math.max(6, play.seconds / 20)) : Math.min(24, Math.max(8, play.seconds / 12));
  const many = members.length;
  useEffect(() => {
    if (!playing || !many) return;
    let raf = 0, last = performance.now();
    const step = (t: number) => { const dt = Math.min(1, (t - last) / 1000); last = t; setClock((c) => advance(c, many, dt, () => span.current)); raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, many]);
  useEffect(() => { if (playing && cur >= many - 1 && time >= 1) { ended.current = true; setPlaying(false); } }, [playing, cur, many, time]);

  /** 크레인·부재·들 자리가 한 화면에 — 붐을 옆에서. */
  const frame = useCallback(() => {
    if (!member && !stands.length) return;
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], add = (x: number, y: number, z: number) => [x, y, z].forEach((v, i) => { box[i] = Math.min(box[i], v); box[i + 3] = Math.max(box[i + 3], v); });
    const ends = (s: Spot, m: Member) => { for (const k of [1, -1]) add(s.at[0] + (k * m.size[0] * Math.cos(rad(s.turn))) / 2, s.at[1] + (k * m.size[0] * Math.sin(rad(s.turn))) / 2, s.at[2] + (k > 0 ? m.size[2] : 0)); };
    for (const m of members) ends(m.place, m);
    if (pick && member) ends(pick, member);
    let axis: [number, number] | null = member && [Math.cos(rad(member.place.turn)), Math.sin(rad(member.place.turn))];
    if (crane) for (const [i, s] of stands.entries()) {
      const p = play?.at(1).cranes[i], top = headAt(crane, s.length, p?.angle ?? 60);
      add(s.at[0] - 5, s.at[1] - 5, s.at[2]); add(s.at[0] + 5, s.at[1] + 5, s.at[2] + top.height);
      if (member && stands.length === 1) { const d = flat(s.at, member.place.at) || 1; axis = [(member.place.at[0] - s.at[0]) / d, (member.place.at[1] - s.at[1]) / d]; }
    }
    viewer.frameSide(box, axis, 24, null, true, window.innerWidth > NARROW ? SHIFT : 0);
  }, [viewer, members, member, pick, stands, crane, play]);
  // 부재 기준: 처음 자리를 찾았을 때 한 번(그 뒤에는 보던 화면을 두고, 단추로). 장비 기준은 사람이 보던 곳에 세우므로 그대로 둔다.
  useEffect(() => { if (way === 'member' && !framed.current && plan && play) { framed.current = true; frame(); } }, [way, plan, play, frame]);
  // 저장한 시점으로 열었는데 이 화면에서는 크레인·부재가 오른쪽 창 뒤나 화면 밖이면(저장한 PC 와 화면 크기가 다름) 전체가 보이게.
  const opened = useRef(false);
  useEffect(() => {
    if (!opened.current || !play || !stands.length) return;
    opened.current = false;
    if (!viewer.inView([...stands, ...members.map((m) => m.place)].map((s) => s.at), window.innerWidth > NARROW ? 2 * SHIFT : 0)) frame();
  }, [viewer, play, stands, members, frame]);

  // ── 3D 에서 찍기 ──────────────────────────────────────────────────────────────────────────────────────────────
  const lineStart = useRef<Vec3 | null>(null), [lineKv, setLineKv] = useState(22.9), [lineHigh, setLineHigh] = useState(10);
  /** 크레인을 그 자리로 — 받침 높이에 맞춰 세운다. */
  const moveStand = useCallback((i: number, x: number, y: number, turn?: number) => {
    if (!map || !crane) return;
    kept.current = { ...kept.current, crane: true, place: true }; fresh.current.delete(i); setDirty(true);
    if (turn !== undefined) turned.current.add(i);
    setStands((prev) => prev.map((s, k) => { if (k !== i) return s; const t = turn ?? s.turn; return { ...s, at: [x, y, footing(crane, x, y, t, map)?.z ?? s.at[2]], turn: t }; }));
  }, [map, crane]);
  /** 장비 기준: 찍은 곳에 크레인을 세운다(둘레를 읽기 전일 수 있다). */
  const putStand = useCallback((i: number, p: Vec3) => {
    if (!crane) return;
    setDirty(true);
    const known = !!map && !!footing(crane, p[0], p[1], 0, map), old = turned.current.has(i) ? stands[i]?.turn : undefined, turn = old ?? (known ? headingAt(crane, p[0], p[1], map, (stands[i] ?? stands[0])?.turn ?? 0) : (stands[i] ?? stands[0])?.turn ?? 0);
    if (old === undefined && !known) fresh.current.add(i);
    setStands((prev) => { const next = [...prev]; next[Math.min(i, prev.length)] = { at: [p[0], p[1], (map && footing(crane, p[0], p[1], turn, map)?.z) ?? p[2]], turn, length: (prev[i] ?? prev[0])?.length ?? Math.floor(crane.boom.lengths.length / 3) }; return next; });
  }, [crane, stands, map]);
  const moveYard = useCallback((x: number, y: number, z: number, turn?: number) => {
    setDirty(true); kept.current.yard = true;
    const size = members[heavy]?.size ?? member?.size;
    setYard((prev) => { const t = turn ?? prev?.turn ?? member?.place.turn ?? 0, low = map && size ? layingAt(map, x, y, t, size[0], Math.max(2.5, size[1])) : NaN; return { at: [x, y, Number.isNaN(low) || Math.abs(low - z) > 3 ? z : low], turn: t }; });
  }, [map, member, members, heavy]);
  /** 멀리서 찍으면 위치가 몇 m 씩 어긋난다 — 그때는 놓지 않고 그곳으로 확대만 하고, 다시 찍게 한다. */
  const closer = useCallback((x: number, y: number, p: readonly number[]): boolean => {
    const a = viewer.rayAt(x, y), b = viewer.rayAt(x, y + 1), d = p.map((v, i) => a.from[i] - v);
    if (Math.hypot(...d) * Math.hypot(...a.dir.map((v, i) => v - b.dir[i])) < GRAIN) return false;
    const run = Math.hypot(d[0], d[1]) || 1, up = Math.min(rad(60), Math.max(rad(30), Math.atan2(d[2], run))), out = CLOSE * Math.cos(up);
    viewer.lookAt(viewer.modelToScene(p[0] + (d[0] / run) * out, p[1] + (d[1] / run) * out, p[2] + CLOSE * Math.sin(up)), viewer.modelToScene(p[0], p[1], p[2]), true, window.innerWidth > NARROW ? SHIFT : 0);
    setTip('클릭한 곳으로 확대했습니다. 이 화면에서 정확한 위치를 클릭하세요.');
    return true;
  }, [viewer]);
  useEffect(() => {
    clicks.current = picking && picking !== 'member' ? (x, y) => {
      const v = at.current.viewer, hit = v.pick(x, y);
      if (!hit) return true;
      const p = v.sceneToModel(hit.point.x, hit.point.y, hit.point.z);
      if (closer(x, y, p)) return true;
      setTip('');
      if (picking === 'yard') { moveYard(p[0], p[1], p[2]); setPicking(null); }
      else if (picking === 'stand' && way === 'crane') {
        const first = !full;
        putStand(active, p as Vec3);
        // 2대면 둘째 자리까지, 처음 세웠으면 이어서 부재를 고른다.
        if (pair && Math.max(stands.length, active + 1) < 2) setActive(active + 1); else setPicking(first && !members.length ? 'member' : null);
      } else if (picking === 'stand') { moveStand(active, p[0], p[1]); setPicking(null); }
      else {
        const q: Vec3 = [p[0], p[1], p[2] + lineHigh];
        if (!lineStart.current) { lineStart.current = q; setNote('가공전선 반대쪽 끝의 하부 지반을 클릭하세요.'); }
        else { const a = lineStart.current; lineStart.current = null; setNote(''); setDirty(true); setLines((l) => [...l, { a, b: q, kv: lineKv }]); setPicking(null); }
      }
      return true;
    } : null;
    return () => { clicks.current = null; };
  }, [clicks, picking, active, way, full, pair, stands, members, closer, putStand, moveStand, moveYard, lineKv, lineHigh]);
  useEffect(() => { if (picking !== 'line' && lineStart.current) { lineStart.current = null; setNote(''); } }, [picking]);
  // Esc: 찍기를 그만둔다(통합모델의 「선택 해제」보다 먼저). 부재 기준의 처음 화면에서는 부재를 고르는 것밖에 없으니 둔다.
  useEffect(() => {
    if (!picking || (picking === 'member' && way === 'member' && !member)) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); setPicking(null); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [picking, way, member]);

  // ── 작업 방식 ─────────────────────────────────────────────────────────────────────────────────────────────────
  /** 처음으로. */
  const start = useCallback((w: Way) => {
    epoch.current++; blank(); setWayNow(w); setCraneId(w === 'crane' ? FIRST : null); setPicking(w === 'crane' ? 'stand' : 'member'); setNote(''); setError(''); setTip(''); setReading(false);
    at.current.setSelection([]);
  }, [blank]);
  /**
   * 작업 방식을 바꾼다. 장비 기준으로 가면 지금 크레인·인양 위치를 그대로 고정하고 이 부재부터 순서에 넣는다.
   * 부재 기준으로 가면 보던 부재 하나만 남기고 크레인을 다시 제안한다.
   */
  const setWay = useCallback((w: Way) => {
    if (w === way) return;
    try { localStorage.setItem(WAY_KEY, w); } catch { /* 기억하지 못해도 된다 */ }
    if (!members.length) { start(w); return; }
    epoch.current++; search.current?.abort(); setFound(NONE); setPlaying(false); setDirty(true); setNote(''); setError(''); setWayNow(w); setAuto(true);
    if (w === 'crane') {
      // 크레인을 아직 찾지 못했으면 부재는 두고, 세울 자리부터 찍는다.
      const placed = stands.length > 0;
      kept.current = { ...kept.current, crane: true, place: true, yard: placed }; setClock(SETTLED); setPicking(placed ? 'member' : 'stand');
      if (!placed) { setYard(null); setPair(false); setActive(0); setCraneId((v) => v ?? FIRST); }
      return;
    }
    kept.current = { ...kept.current, crane: false, place: false, yard: false }; framed.current = false;
    setMembers([members[cur]]); setClock(SETTLED); setYard(null); setStands([]); setCraneId(null); setPair(false); setPicking(null);
  }, [way, members, stands, cur, start]);

  // ── 값 바꾸기 ─────────────────────────────────────────────────────────────────────────────────────────────────
  const change = <A extends unknown[]>(fn: (...a: A) => void) => (...a: A) => { setDirty(true); fn(...a); };
  /** 중량이 같고 크기도 같은 부재 — 하나를 고치면 같이 고친다. */
  const alike = member ? members.filter((m) => (weights[m.key]?.t ?? 0) === load && m.size.every((v, i) => Math.abs(v - member.size[i]) < 0.3)) : [];
  const set = {
    load: change((v: number) => setWeights((w) => ({ ...w, ...Object.fromEntries(alike.map((m) => [m.key, { t: v, how: '직접 입력' }])) }))),
    gear: change((v: number) => { kept.current.gear = true; setGear(v); }),
    sling: change((v: number) => { kept.current.sling = true; setSlings((s) => (pair ? { ...s, two: v } : { ...s, one: v })); }),
    limits: change(setLimits),
    /** 붐 길이 번호 — 음수면 자동. */
    length: change((i: number, n: number) => { if (n < 0) { setAuto(true); return; } kept.current = { ...kept.current, crane: true, place: true }; setAuto(false); setStands((prev) => prev.map((s, k) => (k === i ? { ...s, length: n } : s))); }),
    turn: (i: number, d: number) => { const s = stands[i]; if (s) moveStand(i, s.at[0], s.at[1], d); },
    yardTurn: (d: number) => { if (yard) moveYard(yard.at[0], yard.at[1], yard.at[2], d); },
    chart: change((c: OwnChart | null) => { setChart(c); setAuto(true); if (way === 'crane') { const own = c && crane ? withChart(crane, c.name, c.columns) : machines.filter(isCrane).find((m) => m.id === craneId); if (own) setStands((prev) => refit(own, prev)); return; } kept.current = { ...kept.current, crane: true, place: false }; setStands([]); }),
    onTruck: change(setOnTruck),
    hideAbove: change(setHideAbove),
    title: change(setTitle), day: change(setDay), memo: change(setMemo),
    dropLine: change((i: number) => setLines((l) => l.filter((_, k) => k !== i))),
    /** 인양 순서: 한 칸 옮기기 · 빼기 · 거치 작업반경이 큰 것부터. */
    move: (k: number, by: 1 | -1) => { const next = [...members], to = k + by; if (!next[k] || !next[to]) return; [next[k], next[to]] = [next[to], next[k]]; reorder(next); },
    drop: (k: number) => reorder(members.filter((_, i) => i !== k)),
    farFirst: () => { const far = (k: number) => Math.max(0, ...(lifts[k].radii ?? []).map((r) => r.place)); reorder(members.map((_, k) => k).sort((a, b) => far(b) - far(a)).map((k) => members[k])); },
  };

  /** 작업계획서에 넣을 것: 대표 부재의 계획과 검토, 장비 기준이고 부재가 둘 이상이면 부재마다의 것. */
  const sheet = useMemo(() => {
    const m = members[main], p = series[main], r = reviews[main];
    if (!m || !p || !r || !crane || !map) return null;
    const rows: SheetLift[] | undefined = way === 'crane' && lifts.length > 1 ? lifts.map((l) => ({ name: l.member.name, load: l.load, depth: l.member.depth, plan: l.plan, routes: l.review?.routes ?? [], checks: l.review?.checks ?? null, use: l.review?.use ?? null })) : undefined;
    // 2대에서 부재의 앞뒤를 뒤집어 적었으면 오르는 방향도 뒤집힌다.
    return { member: m.name, depth: m.depth, rise: Math.cos(rad(p.place.turn - m.place.turn)) < 0 ? -m.rise : m.rise, weightHow: weights[m.key]?.how ?? '', crane, plan: p, checks: r.checks, routes: r.routes, map, lifts: rows, main, rough };
  }, [members, main, series, reviews, crane, map, way, lifts, weights, rough]);
  /** 작업계획서의 그림 두 장: 대표 부재를 놓는 순간을 위에서, 붐 옆에서 — 3D 에 놓인 크레인과 부재 그대로(판정 색은 빼고). */
  const drawings = useCallback(async (): Promise<{ planPic: string | null; sidePic: string | null }> => {
    const v = at.current.viewer, end = sheet && timeline(sheet.crane, sheet.plan, sheet.routes)?.at(1);
    if (!stage || !sheet || !end) return { planPic: null, sidePic: null };
    const { plan: p } = sheet, top = planFrame(sheet, ...PLAN_MM), side = sideFrame(sheet, heaviest(sheet.routes), ...SIDE_MM), url = async (b: Blob | null) => (b ? readUrl(b) : null);
    const set: Scene = { crane: sheet.crane, stands: p.stands, plan: p, moment: end, key: members[main].key, empty: false };
    if (paint) v.setPaint(null);
    try {
      const planPic = await v.drawing({ at: [top.cx, top.cy, p.stands[0].at[2]], look: [0, 0, -1], up: [0, 1, 0], size: top.size, depth: [400, 200], px: PLAN_MM[0] * 9, staged: (draw) => stage.still(set, true, draw) }).then(url).catch(() => null);
      const sidePic = side && await v.drawing({ at: side.at, look: side.look, up: [0, 0, 1], size: side.size, depth: side.depth, px: SIDE_MM[0] * 12, clear: true, staged: (draw) => stage.still(set, false, draw) }).then(url).catch(() => null);
      return { planPic, sidePic };
    } finally { if (paint) v.setPaint(paint); }
  }, [stage, sheet, main, members, paint]);

  // ── 저장·열기 ─────────────────────────────────────────────────────────────────────────────────────────────────
  /** 크레인마다 출입 통제 원(번호, 부재가 여럿이면 가장 큰 것) — 저장하는 사진과 TBM·이슈의 위험 표시로 함께 쓴다. */
  const keepOut = useMemo<BimMark[]>(() => {
    const p0 = series.find(Boolean);
    return !p0 ? [] : p0.stands.flatMap((s, i) => {
      const reach = Math.max(0, ...series.map((p, k) => { const r = p && reviews[k]?.routes[i]; return p && r ? clearRadius(p, r) : 0; }));
      if (!reach) return [];
      const a = Math.atan2(s.at[1] - p0.place.at[1], s.at[0] - p0.place.at[0]), z = s.at[2] + 0.6;
      return [{ n: i + 1, cat: 'lift', shape: 'ring' as const, c: [s.at[0], s.at[1], z] as Vec3, r: reach, at: [s.at[0] + reach * Math.cos(a), s.at[1] + reach * Math.sin(a), z + 0.8] as Vec3, label: '양중', note: `출입통제구역 반경 ${Math.ceil(reach)} m`, refs: [] }];
    });
  }, [series, reviews]);
  /** 지금 화면의 사진(데이터 주소, 저장할 수 있는 크기 안). */
  const picture = useCallback(async (): Promise<string | null> => {
    for (const w of [1280, 880, 640]) {
      const blob = await at.current.viewer.snapshot(w), url = await readUrl(blob);
      if (url.length <= 560_000) return url;
    }
    return null;
  }, []);
  /** 저장할 수 있나: 대표 부재의 검토가 끝났고, 장비 기준이면 중량을 아는 부재가 모두 검토됐다. */
  const savable = !!crane && !!series[main] && !!reviews[main] && lifts.every((l) => !l.plan || l.review);
  const name0 = members.length ? `${members[0].name}${way === 'crane' && members.length > 1 ? ` 외 ${members.length - 1}개` : ''} 양중` : '';
  const save = useCallback(async (): Promise<string | null> => {
    const { viewer: v, externalOf, author } = at.current, p = series[main], r = reviews[main], m = members[main];
    if (!m || !p || !r || !crane || saving) return null;
    setSaving(true); setError('');
    try {
      const guidsOf = async (x: Member) => (await Promise.all(x.ids.map((id) => externalOf(id).catch(() => null)))).filter((g): g is string => !!g), guids = await Promise.all(members.map(guidsOf));
      const view: BimView = { engine: 'mir', ...v.getView(), objects: guids.flat(), names: [...new Set(members.map((x) => x.name))].slice(0, 5), count: members.reduce((n, x) => n + x.ids.length, 0), at: new Date().toISOString(), marks: keepOut };
      v.setMarks(keepOut);
      const image = await picture().finally(() => v.setMarks(null)), name = (title.trim() || name0).slice(0, 120);
      const body: SavedPlan = {
        member: { guids: guids[main], name: m.name }, weightHow: weights[m.key]?.how ?? '', machine: p.machine, stands: p.stands, limits, hideAbove, note: memo || undefined,
        job: { load: p.load, gear: p.gear, size: p.size, sling: p.sling, pick: p.pick, place: p.place, arm: p.arm, lines: p.lines },
        chart: chart ? { name: chart.name, columns: chart.columns } : null,
        ...(way === 'crane' ? { way, lifts: members.map((x, k) => ({ guids: guids[k], name: x.name, load: weights[x.key]?.t ?? 0, how: weights[x.key]?.how ?? '', size: x.size, place: x.place })) } : {}),
      };
      const id = await savePlan(projectId, { id: planId, title: name, work_date: day, view, image, author, plan: body, result: {
        checks: r.checks.map(({ key, grade: g, value, note: n, who }) => ({ key, grade: g, value, note: n, who })), use: r.use,
        crane: `${crane.name}${pair ? ' 2대' : ''}`, radius: Math.max(...lifts.flatMap((l) => l.radii?.map((x) => x.place) ?? [])), clear: Math.max(0, ...keepOut.map((x) => x.r ?? 0)),
        ...(way === 'crane' ? { lifts: lifts.map((l) => ({ name: l.member.name, load: l.load, use: l.review?.use ?? null, radius: l.radii ? Math.max(...l.radii.map((x) => x.place)) : null, grade: l.grade })) } : {}),
      } });
      setPlanId(id); setTitle(name); setDirty(false); reload();
      return id;
    } catch (e) { setError(`저장하지 못했습니다: ${errMessage(e)}`); return null; }
    finally { setSaving(false); }
  }, [series, reviews, main, members, crane, pair, way, lifts, weights, keepOut, saving, title, name0, day, planId, projectId, limits, hideAbove, chart, memo, picture, reload]);
  const open = useCallback(async (id: string) => {
    const mine = ++epoch.current, live = () => mine === epoch.current;
    setNote('작업계획을 여는 중…'); setError(''); setTip(''); setPicking(null);
    try {
      const row = await getPlan(id), p = row.plan, asked = liftsOf(p), where = await at.current.findExternal(asked.flatMap((l) => l.guids));
      const kept_ = asked.flatMap((l) => { const ids = l.guids.flatMap((g) => where.get(g) ?? []); return ids.length ? [{ ...l, ids }] : []; });
      if (!live()) return;
      if (!kept_.length) throw new Error('이 작업계획의 부재가 현재 모델에 없습니다.');
      at.current.setSelection([]);
      if (row.view) at.current.viewer.setView(row.view, true);
      const own = await Promise.all(kept_.map((l) => elementsOf(at.current, l.ids)));
      const got = await readMembers(at.current, own, live, kept_);
      if (!got || !live()) return;
      const base = p.stands[0]?.at[2] ?? p.job.pick.at[2], truck = p.job.pick.at[2] - base > 0.8, two = !!p.job.arm, crew: Way = p.way ?? 'member';
      blank(); setWayNow(crew);
      kept.current = { crane: true, place: true, yard: true, gear: true, sling: true }; framed.current = opened.current = true;
      setMembers(got); setWeights(Object.fromEntries(got.map((m, k) => [m.key, { t: kept_[k].load, how: kept_[k].how }])));
      setGear(p.job.gear); setLimits({ ...LIMITS, ...p.limits }); setLines(p.job.lines ?? []); setHideAbove(p.hideAbove); setOnTruck(truck);
      setSlings(two ? { one: slingFor(p.job.size[0], false), two: p.job.sling } : { one: p.job.sling, two: slingFor(p.job.size[0], true) });
      setYard({ at: [p.job.pick.at[0], p.job.pick.at[1], p.job.pick.at[2] - (truck ? DECK : BLOCK)], turn: p.job.pick.turn });
      setPair(two); setChart(p.chart ? { machine: p.machine, ...p.chart } : null); setCraneId(p.machine); setStands(p.stands); setAuto(false); turned.current = new Set(p.stands.keys());
      setPlanId(row.id); setTitle(row.title); setDay(row.work_date); setMemo(p.note ?? '');
      const lost = asked.length - kept_.length, shifted = got.some((m, k) => Math.hypot(...m.place.at.map((v, i) => v - kept_[k].place.at[i])) > 0.3);
      if (got.some((m) => m.loose)) setError(LOOSE);
      else if (lost) setError(`인양 부재 ${lost}개가 현재 모델에 없어 제외했습니다. 검토 결과를 다시 확인하세요.`);
      else if (shifted) setError('저장 이후 모델에서 부재의 위치가 변경되었습니다. 검토 결과를 다시 확인하세요.');
    } catch (e) { if (live()) setError(errMessage(e)); } finally { if (live()) setNote(''); }
  }, [blank]);
  const remove = useCallback(async (id: string) => { try { await removePlan(id); setPlans((l) => l?.filter((x) => x.id !== id) ?? l); setPlanId((v) => (v === id ? null : v)); } catch (e) { setError(`삭제하지 못했습니다: ${errMessage(e)}`); } }, []);

  return {
    way, setWay, members, lifts, cur, main, kin, compare, alike, savable, name0, sheet,
    addKin: () => void addMembers(kin), look: (k: number) => { ended.current = false; setPlaying(false); setClock({ k, t: 1 }); },
    cranes, credit, note, error, setError, tip, setTip, reading, left, rough, picking, setPicking,
    member, load, gear, how, sling: pair ? slings.two : slings.one, over: over ?? [], hideAbove, onTruck, yard, pair, limits, lines, map, drawings,
    found, finding, shown, crane, stands, chart, moved, auto, chooseCrane, backToBest, findSpot, full,
    plan, review, grade, play, moment, clock, playing, frame,
    setBar: (v: number) => { ended.current = false; setPlaying(false); setClock(fromBar(v, Math.max(1, members.length))); },
    setPlaying: (v: boolean) => { if (v && time >= 1) setClock({ k: ended.current ? 0 : cur, t: 0 }); if (v) ended.current = false; setPlaying(v); },
    active, setActive, moveStand, moveYard, lineKv, setLineKv, lineHigh, setLineHigh, set, again: () => { setError(''); setAsked((n) => n + 1); void reread(); },
    plans, planId, title, day, memo, dirty, saving, save, open, remove, reset: () => start(way),
  };
}
export type Equip = ReturnType<typeof useEquip>;
export type LiftRow = Equip['lifts'][number];

export const readUrl = (blob: Blob): Promise<string> => new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(String(f.result)); f.onerror = () => no(new Error('그림을 읽지 못했습니다.')); f.readAsDataURL(blob); });
/** 총 인양하중(크레인 1대 분담)이 가장 큰 계획의 값 — 붐 길이 목록의 작업반경 범위에. */
export const mostNeed = (rows: readonly LiftRow[]): number => Math.max(0, ...rows.map((l) => (l.plan ? needOf(l.plan) : 0)));
