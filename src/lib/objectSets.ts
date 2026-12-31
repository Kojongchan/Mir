/**
 * 저장 묶음(4단계, D50) — 자주 쓰는 부재 묶음(하부공·매설물…)을 이름 붙여 현장이 같이 쓴다(object_sets, 0058).
 * 부재 목록이 아니라 「찾는 방법」을 남긴다: 구조물 순 자리 · 파일 순 가지 · 검색식 · 손으로 고른 부재(GlobalId).
 * 모델이 새 버전으로 바뀌어도 그 모델에서 다시 찾으므로 새로 생긴 부재도 들어온다. 고르면 통합모델의 「선택」이 된다 —
 * 물량·부재 카드·TBM·공사일보·이슈가 그 선택을 그대로 쓰고, 간섭검토는 대상 A·B 로 쓴다.
 */
import { supabase } from './supabase';
import type { ModelTree } from '../viewer/ModelTree';
import type { StructureTree } from '../viewer/StructureTree';

export type SetPart =
  | { t: 'place'; path: string[] }
  | { t: 'node'; path: string[] }
  | { t: 'find'; q: string; value: boolean }
  | { t: 'ids'; ids: string[] };

export interface ObjectSet { id: string; name: string; note: string; parts: SetPart[]; count: number; author: string; updated_at: string }

/** 손으로 고른 부재는 이만큼까지(GlobalId 를 하나씩 읽고 저장한다). */
export const MAX_PICKED = 2000;
const MAX_PARTS = 200;

/** 저장값 다듬기 — 모르는 모양은 버린다. */
export function cleanParts(raw: unknown): SetPart[] {
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : []);
  return (Array.isArray(raw) ? raw : []).flatMap((p): SetPart[] => {
    if (!p || typeof p !== 'object') return [];
    const o = p as { t?: string; path?: unknown; q?: unknown; value?: unknown; ids?: unknown };
    if ((o.t === 'place' || o.t === 'node') && strs(o.path).length) return [{ t: o.t, path: strs(o.path) }];
    if (o.t === 'find' && typeof o.q === 'string' && o.q.trim()) return [{ t: 'find', q: o.q, value: !!o.value }];
    if (o.t === 'ids' && strs(o.ids).length) return [{ t: 'ids', ids: strs(o.ids) }];
    return [];
  });
}

/** 무엇으로 묶었나(목록에 보일 한 줄). */
export function partsText(parts: readonly SetPart[]): string {
  const out = parts.slice(0, 3).map((p) => (p.t === 'find' ? `검색 「${p.q}」` : p.t === 'ids' ? `선택한 부재 ${p.ids.length.toLocaleString()}개` : p.path.slice(-2).join(' › ')));
  return out.join(', ') + (parts.length > 3 ? ` 외 ${parts.length - 3}건` : '');
}

export interface ResolveCtx {
  tree: ModelTree;
  structure: () => Promise<StructureTree | null>;
  search: (q: string) => Promise<number[]>;
  findExternal: (ids: string[]) => Promise<ReadonlyMap<string, number>>;
}

/** 묶음 → 지금 모델의 객체(중복 없이). missed: 지금 모델에서 못 찾은 부분. */
export async function resolveParts(parts: readonly SetPart[], ctx: ResolveCtx): Promise<{ ids: number[]; missed: string[] }> {
  const out = new Set<number>(), missed: string[] = [];
  const structure = parts.some((p) => p.t === 'place') ? await ctx.structure() : null;
  for (const p of parts) {
    let ids: number[];
    if (p.t === 'place') { const at = structure?.find(p.path) ?? null; ids = at === null || !structure ? [] : structure.members(at); }
    else if (p.t === 'node') ids = ctx.tree.find(p.path);
    else if (p.t === 'find') ids = [...ctx.tree.search(p.q).ids, ...(p.value ? await ctx.search(p.q) : [])];
    else {
      const found = await ctx.findExternal(p.ids);
      ids = [...found.values()];
      const lost = p.ids.length - found.size;
      if (ids.length && lost > 0) missed.push(`선택한 부재 ${lost.toLocaleString()}개`);
    }
    ids = ids.filter((id) => !ctx.tree.isExcluded(id));
    if (!ids.length) missed.push(partsText([p]));
    for (const id of ids) out.add(id);
  }
  return { ids: [...out], missed };
}

/** 지금 선택이 어디서 왔나 — 구조물 순 묶음·검색 「모두 선택」이면 그 방법으로, 아니면 가지·부재로 남긴다. */
export interface SelectionSource { places?: readonly string[][]; find?: { q: string; value: boolean } | null }

export async function partsOfSelection(selection: readonly number[], source: SelectionSource, tree: ModelTree, externalOf: (id: number) => Promise<string | null>): Promise<SetPart[]> {
  if (source.places?.length) return checkSize(source.places.map((path) => ({ t: 'place', path: [...path] })));
  if (source.find) return [{ t: 'find', ...source.find }];
  const parts: SetPart[] = [], leaves: number[] = [];
  for (const id of selection) {
    // 파일·분류처럼 이름 길이 하나뿐인 가지는 그 길로. 부재(같은 이름이 여럿일 수 있다)는 GlobalId 로.
    const path = tree.childCount(id) > 1 && parts.length < MAX_PARTS ? tree.path(id).map((x) => tree.name(x)) : null;
    if (path && tree.find(path).length === 1) parts.push({ t: 'node', path }); else leaves.push(id);
  }
  if (leaves.length > MAX_PICKED) throw new Error(`직접 선택한 부재는 ${MAX_PICKED.toLocaleString()}개까지 저장됩니다(현재 ${leaves.length.toLocaleString()}개) — 「구조물별」 트리의 항목이나 「속성」 검색으로 선택하세요.`);
  const ids: string[] = [];
  for (let i = 0; i < leaves.length; i += 200) ids.push(...(await Promise.all(leaves.slice(i, i + 200).map(externalOf))).filter((x): x is string => !!x));
  if (leaves.length && !ids.length && !parts.length) throw new Error('선택한 부재의 고유 ID(GlobalId)를 읽지 못했습니다.');
  if (ids.length) parts.push({ t: 'ids', ids });
  return checkSize(parts);
}
function checkSize(parts: SetPart[]): SetPart[] {
  if (parts.length > MAX_PARTS) throw new Error(`한 세트에 ${MAX_PARTS}개 항목까지 저장됩니다 — 상위 단계 항목으로 선택하세요.`);
  return parts;
}

// --- 저장 ----------------------------------------------------------------------

const COLS = 'id, name, note, parts, count, author, updated_at';
const toSet = (r: Record<string, unknown>): ObjectSet => ({ ...(r as unknown as ObjectSet), parts: cleanParts(r.parts) });
const say = (e: { code?: string; message: string }) => (e.code === '23505' ? new Error('같은 이름의 선택세트가 이미 있습니다.') : new Error(e.message));

export async function listObjectSets(projectId: string): Promise<ObjectSet[]> {
  const { data, error } = await supabase.from('object_sets').select(COLS).eq('project_id', projectId).order('name');
  if (error) throw say(error);
  return (data ?? []).map(toSet);
}
export async function createObjectSet(projectId: string, s: Pick<ObjectSet, 'name' | 'parts' | 'count' | 'author'>): Promise<ObjectSet> {
  const { data, error } = await supabase.from('object_sets').insert({ project_id: projectId, ...s, name: s.name.trim() }).select(COLS).single();
  if (error) throw say(error);
  return toSet(data);
}
export async function updateObjectSet(id: string, patch: Partial<Pick<ObjectSet, 'name' | 'note' | 'parts' | 'count'>>): Promise<ObjectSet> {
  const { data, error } = await supabase.from('object_sets').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id).select(COLS).maybeSingle();
  if (error) throw say(error);
  if (!data) throw new Error('이 선택세트를 수정할 권한이 없거나 이미 삭제되었습니다.');
  return toSet(data);
}
export async function deleteObjectSet(id: string): Promise<void> {
  const { data, error } = await supabase.from('object_sets').delete().eq('id', id).select('id');
  if (error) throw say(error);
  if (!data?.length) throw new Error('이 선택세트를 삭제할 권한이 없거나 이미 삭제되었습니다.');
}
