/**
 * BIM 연계 공용(D44 — 「모든 기능은 BIM 과 연계, 단순히 뷰라도」). 어느 메뉴든 통합모델(자체 엔진)의 화면 하나를
 * 붙이고(고르기) 다시 연다(보기). 메뉴마다 3D 화면을 새로 만들지 않고 이 세 가지만 쓴다:
 *  · startBimPick — 통합모델로 넘어가 「이 화면을 ○○로」 막대(BimPickBar)에서 시점·부재를 고르게 한다.
 *    고른 결과는 이 탭 안에서 넘겨받고(takeBimPicked) 각 메뉴가 자기 표에 저장한다(통합모델 화면은 메뉴의 DB 를 모른다).
 *  · openBimView — 저장한 시점으로 통합모델을 열고 그 부재를 선택한다.
 *  · BimViewCard — 저장한 화면 사진·부재 이름·「3D에서 보기」·「다시 지정」 카드.
 * 부재는 GlobalId 로 남긴다(모델을 다시 만들어도 같은 부재를 찾는 열쇠). 사진은 휴대폰·인쇄용(JPEG data URL).
 * 「모델 전체」가 아니라 그 구간: 글(작업·위험 내용)에 적힌 위치를 BIM 속성으로 찾아(bimLocate) 그 구간만 맞춰 보여 주고,
 * 어디가 어떻게 위험한지 번호 표시(marks — bimHazard)를 그 화면에 그린다. 장비 운용이 개발되면 같은 화면에 장비 배치를 잇는다.
 */
import type { NavigateFunction } from 'react-router-dom';

export interface BimView {
  engine: 'mir';
  position: [number, number, number];
  target: [number, number, number];
  /** 고른 부재의 GlobalId(최대 300). */
  objects: string[];
  /** 부재 이름 몇 개(화면·인쇄 표시용). */
  names: string[];
  /** 고른 부재 수. */
  count: number;
  at: string;
  /** 글에서 찾은 위치 이름(예: 「연제교(상선) · 하부공 P3~P5 · 코핑」). */
  place?: string;
  /** 그 구간만 남기는 단면 상자(모델 좌표 [x0,y0,z0,x1,y1,z1]) — 터널처럼 땅속이면 위를 잘라 안을 보인다. */
  clip?: number[];
  /** false = 지형(항공사진) 끔(땅속 구간). */
  terrain?: boolean;
  /** 위험 표시(번호·모양, 모델 좌표). */
  marks?: BimMark[];
  /** 장비 운용 계획(D57)의 화면이면 그 id — 「3D에서 보기」가 크레인까지 놓인 장비 운용으로 연다. */
  equip?: string;
}

/**
 * 위험 표시 하나 — 번호(①②…)는 메뉴의 범례와 같다. 모양: edge(테두리 선 — 단부·굴착면), zone(바닥 구역 — 낙하물 통제),
 * ring(원 — 장비·인양·화기 반경), pin(번호만).
 */
export interface BimMark {
  n: number;
  /** 위험 종류(fall·falling·equip·lift·excav·elec·fire·confined·tunnel·bridge·concrete). */
  cat: string;
  shape: 'edge' | 'zone' | 'ring' | 'pin';
  /** edge·zone: 닫힌 다각형들(꼭짓점 x,y,z …, 모델 좌표). */
  polys?: number[][];
  /** ring: 가운데(x,y,z)·반지름(m). */
  c?: [number, number, number];
  r?: number;
  /** 번호 표시 자리. */
  at: [number, number, number];
  /** 짧은 이름(추락·낙하…) · 그림 아래 설명(하부 출입 통제…). */
  label: string;
  note: string;
  /** 메뉴의 항목 id(예: TBM 위험·수칙 줄). */
  refs: string[];
}

/**
 * 부재 묶음 색(기성 현황도: 이번 회차 · 지난 회차까지 · 아직). entries 는 속성 항목('IfcGUID …' 등)이라 모델이 바뀌어도 같은 부재를 찾는다.
 * 한 부재가 여러 묶음에 들면 앞 묶음이 이긴다. focus = 화면을 맞추고 「고른 부재」로 셀 묶음.
 */
export interface BimPaint { label: string; rgb: [number, number, number]; entries: string[]; focus?: boolean }

/** 어느 메뉴의 무엇에 붙일지 — 고른 뒤 returnTo 로 돌아간다. */
export interface BimPick {
  /** 메뉴 종류(예: 'tbm', 'daily_log', 'post'). */
  kind: string;
  /** 그 메뉴의 대상 id. */
  id: string;
  /** 막대에 보일 이름(예: TBM 「12월 13일 TBM」 작업 구역). */
  title: string;
  /** 무엇으로 지정하는지(예: '작업 구역', '작업 위치'). */
  purpose: string;
  /** 돌아갈 주소(앱 안 경로). */
  returnTo: string;
  /**
   * 글에서 위치 찾기(있으면 통합모델이 열리며 그 구간을 찾아 맞추고 위험 표시를 그린다).
   * text: 위치를 찾을 글(제목·작업 구역·작업 내용 — 표준 문장은 빼고), extra: 위치가 있을 수도 있는 글(직접 쓴 위험·수칙 —
   * 번호·측점만 쓴다), hazards: 위험 종류별 항목 id.
   */
  locate?: {
    text: string; extra?: string; hazards: { cat: string; refs: string[] }[];
    /**
     * 메뉴 연계 ①: 공정(4D)에서 불러온 작업에 연결된 부재를 찾을 속성 항목('IfcGUID …'·'UniqueId …'·모델 코드) — 있으면
     * 글보다 먼저 이것으로 정확히 고른다(못 찾으면 글로). label: 위치 이름에 붙일 작업 이름.
     */
    entries?: string[]; label?: string;
  };
  /** 부재 묶음을 색으로(있으면 선택 강조 대신 이 색이 사진에 남는다). */
  paint?: BimPaint[];
}

export interface BimPicked { pick: BimPick; view: BimView; image: string | null }

const KEY = 'mir.bimPicked';
/** 같은 탭 안 이동(앱 안 경로)이라 모듈 변수로 넘긴다 — 새로고침에 대비해 sessionStorage 에도. */
let pending: BimPicked | null = null;

/** 「○○로/으로」 — 마지막 글자 받침으로 조사를 고른다(받침 없음·ㄹ 받침 → 로). 한글이 아니면 「(으)로」. */
export function withRo(word: string): string {
  const last = word.trim().slice(-1);
  const code = last ? last.charCodeAt(0) - 0xac00 : -1;
  if (code < 0 || code > 11171) return `${word}(으)로`;
  const jong = code % 28;
  return `${word}${jong === 0 || jong === 8 ? '로' : '으로'}`;
}

export function startBimPick(navigate: NavigateFunction, projectId: string, pick: BimPick): void {
  navigate(`/project/${projectId}/model`, { state: { bimPick: pick } });
}

export function openBimView(navigate: NavigateFunction, projectId: string, view: Pick<BimView, 'position' | 'target' | 'objects' | 'clip' | 'terrain' | 'marks' | 'place' | 'equip'> & { paint?: BimPaint[] }): void {
  if (view.equip) { navigate(`/project/${projectId}/equip?plan=${encodeURIComponent(view.equip)}`); return; }
  navigate(`/project/${projectId}/model`, {
    state: {
      applyApsState: { engine: 'mir', position: view.position, target: view.target },
      bimShow: { objects: view.objects, clip: view.clip, terrain: view.terrain, marks: view.marks, place: view.place, paint: view.paint },
    },
  });
}

/** 통합모델 화면(BimPickBar)이 고른 결과를 둔다. */
export function putBimPicked(p: BimPicked): void {
  pending = p;
  try { sessionStorage.setItem(KEY, JSON.stringify(p)); } catch { /* 저장 못 해도 같은 탭 이동은 된다 */ }
}

/** 메뉴가 돌아와서 자기 대상의 결과를 가져간다(한 번만). 없으면 null. */
export function takeBimPicked(kind: string, id: string): BimPicked | null {
  let p = pending;
  if (!p) { try { const v = sessionStorage.getItem(KEY); p = v ? (JSON.parse(v) as BimPicked) : null; } catch { p = null; } }
  if (!p || p.pick.kind !== kind || p.pick.id !== id) return null;
  pending = null;
  try { sessionStorage.removeItem(KEY); } catch { /* 없음 */ }
  return p;
}
