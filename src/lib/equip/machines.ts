/**
 * 장비 목록(D57) — public/equipment/machines.json(scripts/equipment/build.mjs 가 OpenAEC Library 에서 만든다, CC BY 4.0).
 * 좌표는 장비 기준: X 앞(선회 0°에서 붐이 뻗는 쪽) · Y 왼쪽 · Z 위, 바닥이 0, 선회 중심이 원점. 길이 m, 무게 t, 각도 °.
 */

/** 자리: 축 세 개(x·y·z 열)와 옮김 — 아홉 + 셋. */
export type Place = readonly number[];
export type Vec3 = [number, number, number];

export interface Body {
  id: string;
  parent: string | null;
  /** 바깥 몸체 안에서의 자리(움직임 전). */
  place: Place;
  /** 붐 길이마다의 옮김 — 접었다 펴는 마디. null = 그 길이에는 없는 몸체. */
  slide?: (Vec3 | null)[];
  /** 메시가 붐 길이마다 따로(`id@길이 번호`). */
  vary?: boolean;
}

/** 와이어·실린더 한 끝: a 앞 몸체에 붙음 · b 뒤 몸체에 붙음 · A/B 두 끝을 잇는 축 위 거리(앞/뒤에서). 길이마다 다르면 배열. */
export interface LineEnd { on: 'a' | 'b' | 'A' | 'B'; at: Vec3 | Vec3[] }
export interface Link {
  from: { body: string | null; at: Vec3 };
  to: { body: string | null; at: Vec3 };
  lines: { d: number; colour: Vec3; from: LineEnd; to: LineEnd }[];
}

export interface Boom {
  body: string;
  slew: string;
  hook: string;
  /** 붐이 도는 축(선회체 안). */
  pivot: Vec3;
  /** 가장 낮은·높은 붐 각도. */
  angle: [number, number];
  /** 하중표에 있는 붐 길이. */
  lengths: number[];
  /** 길이마다 [붐 방향, 붐에 수직(위)] — 축에서 훅 줄이 내려오는 점까지. */
  head: [number, number][];
  /** 붐 끝에서 훅까지 가장 짧은 거리. */
  hookMin: number;
  /** 붐 중심선에서 위·아래·옆으로 가장 두꺼운 곳. */
  size: { up: number; down: number; side: number };
  /** 사람이 넣은 하중표를 쓸 때: 그 붐 길이 번호 → 그릴 모양의 길이 번호(withChart). */
  draw?: number[];
}

export interface ChartColumn { length: number; radii: number[]; loads: number[] }
export interface LoadChart {
  /** 하중표의 조건(무게추·받침) — ko 는 화면용, en·nl 은 원문. */
  setup: { ko?: string; nl?: string; en?: string };
  source: string;
  url: string | null;
  consulted: string;
  columns: ChartColumn[];
}

export interface Arm { body: string; min: number; max: number; value: number; zero: number; per: number }

export type MachineKind = 'mobile' | 'crawler' | 'pump' | 'digger' | 'prop';

export interface Machine {
  id: string;
  kind: MachineKind;
  name: string;
  /** 하중표를 가져온 기종(LTM 1100-5.1 …). */
  model: string | null;
  source: { name: string; url: string | null; family: string };
  bodies: Body[];
  links?: Link[];
  boom?: Boom;
  chart?: LoadChart;
  /** 후미(무게추) 회전 반경. */
  tail?: number;
  /** 받침 자리와 받침판 지름. */
  feet?: { x: number; y: number; d: number }[];
  /** 붐·훅을 뺀 차체의 상자. */
  body: { lo: Vec3; hi: Vec3 };
  /** 펌프카: 마디와 도달 거리. */
  slew?: string;
  arms?: Arm[];
  /** 붐 끝과 거기 곧게 늘어진 호스(선회 0°에서의 방향). */
  tip?: { body: string; at: Vec3; hose: string; upright: number[] } | null;
  reach?: { across: number; up?: number; unfold?: number };
  triangles: number;
  bytes: number;
}

export interface Crane extends Machine { boom: Boom; chart: LoadChart }
export const isCrane = (m: Machine): m is Crane => !!m.boom && !!m.chart;

export interface MachineList { version: number; credit: string; home: string; machines: Machine[] }

export const MACHINE_ROOT = '/equipment/';
let list: Promise<MachineList> | null = null;

/** 장비 목록 — 한 번만 받는다(실패하면 다음에 다시). */
export function loadMachines(): Promise<MachineList> {
  list ??= fetch(`${MACHINE_ROOT}machines.json`).then(async (r) => {
    if (!r.ok) throw new Error(`장비 목록을 불러오지 못했습니다(${r.status}).`);
    return (await r.json()) as MachineList;
  }).catch((e) => { list = null; throw e; });
  return list;
}

/** 목록에 보일 최대 하중(t) — 하중표에서 가장 큰 값. */
export const maxLoad = (m: Crane): number => Math.max(...m.chart.columns.map((c) => Math.max(...c.loads)));
