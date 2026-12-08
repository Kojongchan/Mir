import { supabase } from './supabase';

// =====================================================================
// 포털 모듈 확장 데이터층 (Phase 13 / S23): 게시판 · 하도급 · 기성(도급액).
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

// ---------- 하도급(협력사) -------------------------------------------

export type SubStatus = 'active' | 'done' | 'terminated';
export const SUB_STATUS_LABEL: Record<SubStatus, string> = {
  active: '진행중',
  done: '완료',
  terminated: '해지',
};

export interface Subcontract {
  id: string;
  project_id: string;
  company: string;
  trade: string | null;
  contract_amount: number;
  paid_amount: number;
  start_date: string | null;
  end_date: string | null;
  status: SubStatus;
  note: string | null;
}

export async function listSubcontracts(projectId: string): Promise<Subcontract[]> {
  const { data, error } = await supabase
    .from('subcontracts')
    .select('id, project_id, company, trade, contract_amount, paid_amount, start_date, end_date, status, note')
    .eq('project_id', projectId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data ?? []) as Subcontract[];
}

export async function createSubcontract(
  projectId: string,
  input: Omit<Subcontract, 'id' | 'project_id'>,
): Promise<void> {
  const { error } = await supabase.from('subcontracts').insert({ project_id: projectId, ...input });
  if (error) throw error;
}

export async function updateSubcontract(id: string, input: Omit<Subcontract, 'id' | 'project_id'>): Promise<void> {
  const { error } = await supabase.from('subcontracts').update(input).eq('id', id);
  if (error) throw error;
}

// ---------- 하도급 지급 이력(0046) — 지급액 합계를 subcontracts.paid_amount 에 맞춘다 ----------

export interface SubPayment { id: string; subcontract_id: string; paid_on: string; amount: number; note: string | null }

export async function listSubPayments(projectId: string): Promise<SubPayment[]> {
  const { data, error } = await supabase.from('subcontract_payments')
    .select('id, subcontract_id, paid_on, amount, note').eq('project_id', projectId).order('paid_on');
  if (error) throw error;
  return (data ?? []).map((r) => ({ ...r, amount: Number(r.amount) })) as SubPayment[];
}

async function syncPaid(subcontractId: string): Promise<number> {
  const { data, error } = await supabase.from('subcontract_payments').select('amount').eq('subcontract_id', subcontractId);
  if (error) throw error;
  const total = (data ?? []).reduce((t, r) => t + Number(r.amount), 0);
  const up = await supabase.from('subcontracts').update({ paid_amount: total }).eq('id', subcontractId);
  if (up.error) throw up.error;
  return total;
}

/** 지급 한 건 추가 → 기지급액 = 지급 이력 합계. */
export async function addSubPayment(projectId: string, subcontractId: string, p: { paid_on: string; amount: number; note?: string | null }): Promise<number> {
  const { error } = await supabase.from('subcontract_payments').insert({ project_id: projectId, subcontract_id: subcontractId, paid_on: p.paid_on, amount: p.amount, note: p.note ?? null });
  if (error) throw error;
  return syncPaid(subcontractId);
}

export async function deleteSubPayment(p: SubPayment): Promise<number> {
  const { error } = await supabase.from('subcontract_payments').delete().eq('id', p.id);
  if (error) throw error;
  return syncPaid(p.subcontract_id);
}

export async function deleteSubcontract(id: string): Promise<void> {
  const { error } = await supabase.from('subcontracts').delete().eq('id', id);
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
