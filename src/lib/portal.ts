import { supabase } from './supabase';
import { deleteAttachmentsOf } from './attachments';

// =====================================================================
// 포털 모듈 확장 데이터층 (Phase 13 / S23): 게시판 · 기성(도급액). (하도급은 D42 로 삭제)
// 기성 월별 데이터는 lib/dashboard.ts 의 monthly_records 를 재사용한다.
// =====================================================================

// ---------- 게시판 / 공지 --------------------------------------------

export interface Post {
  id: string;
  project_id: string;
  title: string;
  body: string | null;
  pinned: boolean;
  author_name: string | null;
  created_at: string;
  updated_at?: string | null;
}

export async function listPosts(projectId: string): Promise<Post[]> {
  const { data, error } = await supabase
    .from('posts')
    .select('id, project_id, title, body, pinned, author_name, created_at, updated_at')
    .eq('project_id', projectId)
    .order('pinned', { ascending: false })
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function createPost(
  projectId: string,
  input: { title: string; body?: string; pinned?: boolean },
  authorName: string | null,
): Promise<void> {
  const { data: userData } = await supabase.auth.getUser();
  const { error } = await supabase.from('posts').insert({
    project_id: projectId,
    title: input.title,
    body: input.body ?? null,
    pinned: input.pinned ?? false,
    author_name: authorName,
    created_by: userData.user?.id ?? null,
  });
  if (error) throw error;
}

export async function deletePost(id: string): Promise<void> {
  await deleteAttachmentsOf('post', id); // 첨부는 외래키가 없어 따로(예전에는 남았다)
  const { error } = await supabase.from('posts').delete().eq('id', id);
  if (error) throw error;
}

export async function updatePost(id: string, input: { title: string; body?: string; pinned?: boolean }): Promise<void> {
  const { error } = await supabase.from('posts').update({
    title: input.title, body: input.body ?? null, pinned: input.pinned ?? false, updated_at: new Date().toISOString(),
  }).eq('id', id);
  if (error) throw error;
}

// ---------- 게시판 댓글·공지 읽음(0046) -------------------------------

export interface PostComment { id: string; post_id: string; body: string; author_name: string | null; created_by: string | null; created_at: string }

export async function listPostComments(postId: string): Promise<PostComment[]> {
  const { data, error } = await supabase.from('post_comments')
    .select('id, post_id, body, author_name, created_by, created_at').eq('post_id', postId).order('created_at');
  if (error) throw error;
  return data ?? [];
}

/** 글별 댓글 수(목록 표시). */
export async function countPostComments(projectId: string): Promise<Map<string, number>> {
  const { data, error } = await supabase.from('post_comments').select('post_id').eq('project_id', projectId);
  if (error) throw error;
  const out = new Map<string, number>();
  for (const r of data ?? []) out.set(r.post_id, (out.get(r.post_id) ?? 0) + 1);
  return out;
}

export async function addPostComment(projectId: string, postId: string, body: string, authorName: string | null): Promise<void> {
  const { error } = await supabase.from('post_comments').insert({ project_id: projectId, post_id: postId, body, author_name: authorName });
  if (error) throw error;
}

export async function deletePostComment(id: string): Promise<void> {
  const { error } = await supabase.from('post_comments').delete().eq('id', id);
  if (error) throw error;
}

/** 글별 읽은 사람(user id) — 공지 「읽음 n/m」. */
export async function listPostReads(projectId: string): Promise<Map<string, Set<string>>> {
  const { data, error } = await supabase.from('post_reads').select('post_id, user_id').eq('project_id', projectId);
  if (error) throw error;
  const out = new Map<string, Set<string>>();
  for (const r of data ?? []) { const set = out.get(r.post_id) ?? new Set<string>(); set.add(r.user_id); out.set(r.post_id, set); }
  return out;
}

/** 이 글을 읽었다고 남긴다(이미 있으면 그대로). */
export async function markPostRead(projectId: string, postId: string): Promise<void> {
  const { data: sess } = await supabase.auth.getSession();
  const userId = sess.session?.user.id;
  if (!userId) return;
  const { error } = await supabase.from('post_reads').upsert({ project_id: projectId, post_id: postId, user_id: userId }, { onConflict: 'post_id,user_id', ignoreDuplicates: true });
  if (error) throw error;
}

// ---------- 도급액(기성률 계산) --------------------------------------
// project_info 의 contract_amount 만 따로 읽고/저장한다(대시보드 select 와 분리해
// 0008 미적용 환경에서도 대시보드가 깨지지 않도록 한다).

export async function getContractAmount(projectId: string): Promise<number> {
  const { data, error } = await supabase
    .from('project_info')
    .select('contract_amount')
    .eq('project_id', projectId)
    .maybeSingle();
  if (error) throw error;
  return data ? Number(data.contract_amount) : 0;
}

export async function saveContractAmount(projectId: string, amount: number): Promise<void> {
  const { error } = await supabase
    .from('project_info')
    .upsert(
      { project_id: projectId, contract_amount: amount, updated_at: new Date().toISOString() },
      { onConflict: 'project_id' },
    );
  if (error) throw error;
}

// ---------- 기성 공종별 상세 -----------------------------------------

export interface BillingItem {
  id: string;
  project_id: string;
  category: string;
  contract_amount: number;
  prev_amount: number;
  current_amount: number;
  sort_order: number;
}

export async function listBillingItems(projectId: string): Promise<BillingItem[]> {
  const { data, error } = await supabase
    .from('billing_items')
    .select('id, project_id, category, contract_amount, prev_amount, current_amount, sort_order')
    .eq('project_id', projectId)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data ?? []) as BillingItem[];
}

type BillingInput = Pick<BillingItem, 'category' | 'contract_amount' | 'prev_amount' | 'current_amount'>;

export async function createBillingItem(
  projectId: string,
  input: BillingInput,
  sortOrder: number,
): Promise<void> {
  const { error } = await supabase
    .from('billing_items')
    .insert({ project_id: projectId, sort_order: sortOrder, ...input });
  if (error) throw error;
}

export async function updateBillingItem(id: string, patch: BillingInput): Promise<void> {
  const { error } = await supabase.from('billing_items').update(patch).eq('id', id);
  if (error) throw error;
}

export async function deleteBillingItem(id: string): Promise<void> {
  const { error } = await supabase.from('billing_items').delete().eq('id', id);
  if (error) throw error;
}
