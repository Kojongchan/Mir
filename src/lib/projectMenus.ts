import { useEffect, useState } from 'react';
import { supabase } from './supabase';
import type { IconName } from '../components/icons/Icon';
import type { Device } from './device';

/**
 * 현장별 메뉴(0042 enabled_menus). 시스템 관리자가 현장마다 보일 메뉴를 고른다 —
 * 예: 현장 공유용 현장은 통합모델(3D)·게시판·자료 관리·구성원·권한만.
 * 저장값이 없으면(null) 전체 메뉴. 메뉴를 숨기는 것은 화면 구성일 뿐 데이터 권한은
 * 그대로다(RLS·역할이 따로 막는다).
 */
export interface ProjectMenu {
  /** projects.enabled_menus 에 저장되는 키. */
  key: string;
  /** /project/:id 아래 경로('' = 첫 화면). */
  path: string;
  label: string;
  icon: IconName;
  /** 멤버·역할 관리 권한이 있을 때만 보임. */
  manageOnly?: boolean;
  /** 시험 메뉴: 시스템 관리자가 그 현장 메뉴 설정에서 직접 켠 현장에만 보인다(「전체 메뉴」(null)에도 안 보임). */
  optIn?: boolean;
}

export const PROJECT_MENUS: readonly ProjectMenu[] = [
  { key: 'dashboard', path: '', label: '사업개요', icon: 'dashboard' },
  { key: 'schedule', path: 'schedule', label: '공정현황', icon: 'schedule' },
  { key: 'model', path: 'model', label: '통합모델 (3D)', icon: 'model-3d' },
  // 공정·공사비(4D/5D): 공정표·4D 와 물량·내역·공사비(5D)를 한 화면에서(D40). 키는 예전 「공정관리 (4D)」의 'viewer' 를 그대로 써서
  // 현장별 메뉴 설정이 이어진다. 예전 「물량 산출 (QTO)」(IFC 기반)은 이 화면의 「물량」 탭으로 옮겨 메뉴에서 뺐다(주소로는 열림).
  { key: 'viewer', path: '4d5d', label: '공정·공사비 (4D/5D)', icon: 'schedule-4d' },
  { key: 'clash', path: 'clash', label: '간섭검토', icon: 'clash' },
  { key: 'drawings', path: 'drawings', label: '도면 (2D)', icon: 'drawing' },
  { key: 'logs', path: 'logs', label: '공사일보', icon: 'daily-report' },
  { key: 'issues', path: 'issues', label: '협업 · 이슈', icon: 'issue' },
  { key: 'billing', path: 'billing', label: '기성내역', icon: 'billing' },
  { key: 'board', path: 'board', label: '게시판', icon: 'board' },
  { key: 'docs', path: 'docs', label: '자료 관리', icon: 'files' },
  { key: 'members', path: 'members', label: '구성원·권한', icon: 'members', manageOnly: true },
  // 신엔진 시험(D41): 같은 통합모델을 새 그리기 엔진(WebGPU·덩어리 단계)으로 — 기존 통합모델(3D)과 코드·상태·데이터가 따로.
  { key: 'lab', path: 'lab', label: '3D 시험 (신엔진)', icon: 'model-3d', optIn: true },
  // 안전·TBM 시험(D43): 오늘 작업·날씨로 TBM 을 만들고 외국인 근로자 언어로 번역·읽어주기(QR, 로그인 없음).
  { key: 'tbm', path: 'tbm', label: '안전·TBM (시험)', icon: 'issue-safety', optIn: true },
  // 장비 운용 시험(D57): 통합모델에서 부재를 고르면 맞는 크레인·세울 자리·하중·간섭을 찾아 돌려 보고 작업계획서까지.
  { key: 'equip', path: 'equip', label: '장비 운용 (시험)', icon: 'crane', optIn: true },
];

const OPT_IN = new Set(PROJECT_MENUS.filter((m) => m.optIn).map((m) => m.key));

/** null = 전체 메뉴(설정 전 기본값). */
export type EnabledMenus = readonly string[] | null;

export function isMenuOn(enabled: EnabledMenus, key: string): boolean {
  if (OPT_IN.has(key)) return !!enabled && enabled.includes(key);
  return !enabled || enabled.includes(key);
}

/** 「전체 메뉴」(null)일 때 켜진 것으로 보는 메뉴(시험 메뉴 제외). */
export function defaultMenuKeys(): string[] {
  return PROJECT_MENUS.filter((m) => !m.optIn).map((m) => m.key);
}

/** 이 사용자에게 보일 메뉴(카탈로그 순서). */
export function visibleMenus(enabled: EnabledMenus, canManage: boolean): ProjectMenu[] {
  return PROJECT_MENUS.filter((m) => isMenuOn(enabled, m.key) && (!m.manageOnly || canManage));
}

/** 왼쪽 메뉴 묶음(D50): 매일 보는 것 → 모델 → 공무 → 자료·관리. 메뉴를 더하면 여기에도 넣는다(테스트가 빠진 것을 잡는다). */
export const MENU_GROUPS: readonly { key: string; label: string; menus: readonly string[] }[] = [
  { key: 'today', label: '오늘', menus: ['dashboard', 'tbm', 'logs', 'issues'] },
  { key: 'model', label: '모델', menus: ['model', 'viewer', 'clash', 'equip', 'drawings', 'lab'] },
  { key: 'office', label: '공무', menus: ['schedule', 'billing'] },
  { key: 'files', label: '자료·관리', menus: ['docs', 'board', 'members'] },
];

export interface MenuGroup { key: string; label: string; items: ProjectMenu[] }

/** 보이는 메뉴를 묶음으로(빈 묶음은 뺀다). 묶음에 없는 메뉴는 마지막 묶음 뒤에 붙는다. */
export function groupMenus(menus: readonly ProjectMenu[]): MenuGroup[] {
  const out: MenuGroup[] = MENU_GROUPS.map((g) => ({
    key: g.key, label: g.label, items: g.menus.flatMap((k) => menus.filter((m) => m.key === k)),
  }));
  const placed = new Set(MENU_GROUPS.flatMap((g) => g.menus));
  out[out.length - 1].items.push(...menus.filter((m) => !placed.has(m.key)));
  return out.filter((g) => g.items.length > 0);
}

/** 묶음 메뉴를 쓰는 현장인가 — 시험(D43): 안전·TBM 시험 메뉴를 켠 현장만. 나머지는 지금까지의 한 줄 목록. */
export const menusGrouped = (enabled: EnabledMenus) => isMenuOn(enabled, 'tbm');

/** /project/:id 아래 경로 → 메뉴. 카탈로그에 없는 경로는 null(메뉴 설정과 무관). */
export function menuForPath(sub: string): ProjectMenu | null {
  const seg = sub.replace(/^\/+/, '').split('/')[0] ?? '';
  return PROJECT_MENUS.find((m) => m.path === seg) ?? null;
}

/** 꺼진 메뉴로 들어왔을 때 보낼 첫 메뉴 경로. 보일 메뉴가 없으면 null. */
export function firstMenuPath(enabled: EnabledMenus, canManage: boolean): string | null {
  const m = visibleMenus(enabled, canManage)[0];
  return m ? m.path : null;
}

/** 휴대폰·태블릿에서 쓰는 화면(D45). 나머지는 PC 화면 — 서랍 아래쪽에 두고 막지는 않는다. */
const FIELD_MENUS: Record<Exclude<Device, 'pc'>, readonly string[]> = {
  phone: ['model', 'lab'],
  tablet: ['model', 'viewer', 'lab'],
};

export function splitMenus(menus: readonly ProjectMenu[], device: Device): { main: ProjectMenu[]; rest: ProjectMenu[] } {
  if (device === 'pc') return { main: [...menus], rest: [] };
  const keys = FIELD_MENUS[device];
  return {
    main: keys.flatMap((k) => menus.filter((m) => m.key === k)),
    rest: menus.filter((m) => !keys.includes(m.key)),
  };
}

/** 현장을 골랐을 때 처음 여는 메뉴 경로(D45): 휴대폰·태블릿은 통합모델(3D) — 꺼져 있으면 null(사업개요 그대로). */
export function landingPath(enabled: EnabledMenus, device: Device): string | null {
  return device !== 'pc' && isMenuOn(enabled, 'model') ? 'model' : null;
}

/** 저장할 값으로 정리: 모르는 키 제거, 카탈로그 순서, 전부 켜면 null(나중에 생기는 메뉴도 보이게). */
export function normalizeMenus(keys: readonly string[]): string[] | null {
  const set = new Set(keys);
  const out = PROJECT_MENUS.filter((m) => set.has(m.key)).map((m) => m.key);
  // 기본 메뉴가 모두 켜지고 시험 메뉴가 하나도 없을 때만 null(전체) — 시험 메뉴를 켠 현장은 목록 그대로 저장.
  const std = defaultMenuKeys();
  return std.every((k) => set.has(k)) && !out.some((k) => OPT_IN.has(k)) ? null : out;
}

/** 현장의 메뉴 설정. 0042 미적용(컬럼 없음)·빈 배열은 전체 메뉴로 본다. */
export async function getProjectMenus(projectId: string): Promise<EnabledMenus> {
  const { data, error } = await supabase.from('projects').select('enabled_menus').eq('id', projectId).single();
  if (error || !data) return null;
  const v = (data as { enabled_menus?: unknown }).enabled_menus;
  return Array.isArray(v) && v.length > 0 ? (v as string[]) : null;
}

/** 메뉴 설정 저장(시스템 관리자 — projects update RLS). null = 전체 메뉴. */
export async function setProjectMenus(projectId: string, keys: readonly string[] | null): Promise<void> {
  const value = keys ? normalizeMenus(keys) : null;
  if (value && value.length === 0) throw new Error('메뉴를 하나 이상 켜야 합니다.');
  const { error } = await supabase.from('projects').update({ enabled_menus: value }).eq('id', projectId);
  if (error) {
    if (/enabled_menus/.test(error.message)) {
      throw new Error('DB에 메뉴 설정 항목이 아직 없습니다. Supabase에서 0042 마이그레이션을 먼저 실행하세요.');
    }
    throw error;
  }
  cache.set(projectId, value);
}

// 같은 현장 안에서 화면을 옮길 때 메뉴가 깜박이지 않도록 마지막 값을 기억한다.
const cache = new Map<string, EnabledMenus>();

export function useProjectMenus(projectId: string): { enabled: EnabledMenus; ready: boolean } {
  const cached = cache.has(projectId);
  const [state, setState] = useState<{ id: string; enabled: EnabledMenus; ready: boolean }>(() => ({
    id: projectId,
    enabled: cache.get(projectId) ?? null,
    ready: cached,
  }));
  useEffect(() => {
    let alive = true;
    if (!projectId) return;
    void getProjectMenus(projectId).then((enabled) => {
      cache.set(projectId, enabled);
      if (alive) setState({ id: projectId, enabled, ready: true });
    });
    return () => {
      alive = false;
    };
  }, [projectId]);
  if (state.id !== projectId) {
    return { enabled: cache.get(projectId) ?? null, ready: cache.has(projectId) };
  }
  return { enabled: state.enabled, ready: state.ready };
}
