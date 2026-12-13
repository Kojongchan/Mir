/**
 * BIM 연계 공용(D44 — 「모든 기능은 BIM 과 연계, 단순히 뷰라도」). 어느 메뉴든 통합모델(자체 엔진)의 화면 하나를
 * 붙이고(고르기) 다시 연다(보기). 메뉴마다 3D 화면을 새로 만들지 않고 이 세 가지만 쓴다:
 *  · startBimPick — 통합모델로 넘어가 「이 화면을 ○○로」 막대(BimPickBar)에서 시점·부재를 고르게 한다.
 *    고른 결과는 이 탭 안에서 넘겨받고(takeBimPicked) 각 메뉴가 자기 표에 저장한다(통합모델 화면은 메뉴의 DB 를 모른다).
 *  · openBimView — 저장한 시점으로 통합모델을 열고 그 부재를 선택한다.
 *  · BimViewCard — 저장한 화면 사진·부재 이름·「3D에서 보기」·「다시 지정」 카드.
 * 부재는 GlobalId 로 남긴다(모델을 다시 만들어도 같은 부재를 찾는 열쇠). 사진은 휴대폰·인쇄용(JPEG data URL).
 * 장비 운용이 개발되면 같은 화면에 장비 배치를 이어 붙인다.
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
}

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

export function openBimView(navigate: NavigateFunction, projectId: string, view: Pick<BimView, 'position' | 'target' | 'objects'>): void {
  navigate(`/project/${projectId}/model`, {
    state: { applyApsState: { engine: 'mir', position: view.position, target: view.target }, bimShow: { objects: view.objects } },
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
