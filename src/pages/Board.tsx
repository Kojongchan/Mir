import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { EmptyState } from '../components/EmptyState';
import { LoadingRows } from '../components/LoadingRows';
import { errMessage } from '../lib/errors';
import { useAuth } from '../auth/AuthProvider';
import { useProjectRole } from '../auth/useProjectRole';
import {
  addPostComment, countPostComments, createPost, deletePost, deletePostComment, listPostComments, listPostReads, listPosts,
  markPostRead, updatePost, type Post, type PostComment,
} from '../lib/portal';
import { listProjectMembers, type ProjectMember } from '../lib/members';
import { formatDate } from '../lib/dashboard';
import { Attachments } from '../components/Attachments';
import { UiIcon } from '../components/icons/UiIcon';

type Form = { title: string; body: string; pinned: boolean };
const EMPTY: Form = { title: '', body: '', pinned: false };

/** 게시판 / 공지 — 현장 공지·알림 글. 글 수정·댓글, 공지(상단 고정)는 누가 읽었는지(읽음 n/m). */
export function Board() {
  const { projectId = '' } = useParams();
  const { profile, session } = useAuth();
  // 게시글 작성·수정·삭제·댓글·첨부 = 실무자(editor) 이상. RLS(0023·0046)와 일치. 읽음 표시는 구성원 누구나(본인).
  const { canEdit } = useProjectRole(projectId);
  const authorName = profile?.full_name ?? profile?.username ?? null;
  const me = session?.user.id ?? null;

  const [posts, setPosts] = useState<Post[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState<'new' | string | null>(null); // 'new' | 고치는 글 id
  const [form, setForm] = useState<Form>(EMPTY);
  const [msg, setMsg] = useState('');
  const [reads, setReads] = useState<Map<string, Set<string>>>(new Map());
  const [members, setMembers] = useState<ProjectMember[]>([]);
  const [commentCounts, setCommentCounts] = useState<Map<string, number>>(new Map());
  const [comments, setComments] = useState<PostComment[]>([]);
  const [draft, setDraft] = useState('');
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    const [p, r, c] = await Promise.all([
      listPosts(projectId).catch(() => [] as Post[]),
      listPostReads(projectId).catch(() => new Map<string, Set<string>>()),
      countPostComments(projectId).catch(() => new Map<string, number>()),
    ]);
    setPosts(p); setReads(r); setCommentCounts(c); setLoaded(true);
  }, [projectId]);
  useEffect(() => {
    void refresh();
    listProjectMembers(projectId).then(setMembers).catch(() => setMembers([]));
  }, [projectId, refresh]);

  // 글을 펼치면: 댓글을 불러오고, 읽음을 남긴다.
  useEffect(() => {
    setComments([]); setDraft('');
    if (!open) return;
    let alive = true;
    void listPostComments(open).then((c) => { if (alive) setComments(c); }).catch(() => {});
    if (me && !reads.get(open)?.has(me)) {
      void markPostRead(projectId, open).then(() => {
        if (!alive) return;
        setReads((m) => { const n = new Map(m); const s = new Set(n.get(open) ?? []); s.add(me); n.set(open, s); return n; });
      }).catch(() => {});
    }
    return () => { alive = false; };
    // reads 는 읽음 표시 판단에만 — 펼칠 때 한 번
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, projectId, me]);

  const onSave = async () => {
    if (!form.title.trim()) { setMsg('제목을 입력하세요'); return; }
    try {
      if (formOpen && formOpen !== 'new') await updatePost(formOpen, { title: form.title.trim(), body: form.body, pinned: form.pinned });
      else await createPost(projectId, { title: form.title.trim(), body: form.body, pinned: form.pinned }, authorName);
      setMsg(formOpen === 'new' ? '게시글을 등록했습니다.' : '게시글을 수정했습니다.');
      setForm(EMPTY); setFormOpen(null);
      await refresh();
    } catch (e) {
      setMsg(`${formOpen === 'new' ? '등록' : '수정'} 실패: ${errMessage(e)}`);
    }
  };

  const startEdit = (p: Post) => {
    setForm({ title: p.title, body: p.body ?? '', pinned: p.pinned });
    setFormOpen(p.id);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const onDelete = async (p: Post) => {
    if (!window.confirm(`「${p.title}」을 삭제할까요? 댓글·첨부도 함께 삭제됩니다.`)) return;
    try { await deletePost(p.id); if (open === p.id) setOpen(null); await refresh(); }
    catch (e) { setMsg(`삭제 실패: ${errMessage(e)}`); }
  };

  const onComment = async (postId: string) => {
    const body = draft.trim();
    if (!body) return;
    try {
      await addPostComment(projectId, postId, body, authorName);
      setDraft('');
      setComments(await listPostComments(postId));
      setCommentCounts((m) => new Map(m).set(postId, (m.get(postId) ?? 0) + 1));
    } catch (e) { setMsg(`댓글 실패: ${errMessage(e)}`); }
  };
  const onDeleteComment = async (c: PostComment) => {
    if (!window.confirm('이 댓글을 삭제할까요?')) return;
    try {
      await deletePostComment(c.id);
      setComments((l) => l.filter((x) => x.id !== c.id));
      setCommentCounts((m) => new Map(m).set(c.post_id, Math.max(0, (m.get(c.post_id) ?? 1) - 1)));
    } catch (e) { setMsg(`삭제 실패: ${errMessage(e)}`); }
  };

  const memberIds = new Set(members.map((m) => m.id));
  const readInfo = (p: Post) => {
    const set = reads.get(p.id) ?? new Set<string>();
    const readers = members.filter((m) => set.has(m.id));
    const unread = members.filter((m) => !set.has(m.id));
    const n = [...set].filter((id) => memberIds.has(id)).length;
    return { n, total: members.length, readers, unread };
  };

  return (
    <div className="dash">
      <div className="dash-head">
        <h1 className="dash-h1">게시판 · 공지</h1>
        {canEdit && (
          <button className="primary" onClick={() => { setForm(EMPTY); setFormOpen((f) => (f ? null : 'new')); }}>
            {formOpen ? '취소' : '＋ 글쓰기'}
          </button>
        )}
      </div>

      {formOpen && (
        <section className="card dash-edit board-form">
          <h3>{formOpen === 'new' ? '새 게시글' : '게시글 수정'}</h3>
          <div className="dash-edit-row">
            <label className="grow">제목<input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
            <label className="dash-check" title="상단에 고정하고, 누가 읽었는지(읽음 n/m) 표시합니다">
              <input type="checkbox" checked={form.pinned} onChange={(e) => setForm({ ...form, pinned: e.target.checked })} /> 공지(상단 고정)
            </label>
          </div>
          <label className="board-form__body">내용
            <textarea rows={6} value={form.body} placeholder="공지·알림 내용" onChange={(e) => setForm({ ...form, body: e.target.value })} />
          </label>
          <div className="board-form__actions">
            <button className="btn" onClick={() => { setFormOpen(null); setForm(EMPTY); }}>취소</button>
            <button className="btn btn--primary" onClick={() => void onSave()}>{formOpen === 'new' ? '등록' : '수정 저장'}</button>
          </div>
        </section>
      )}

      <section className="board-list">
        {posts.map((p) => {
          const r = p.pinned ? readInfo(p) : null;
          const nComments = commentCounts.get(p.id) ?? 0;
          const unreadMe = !!me && !(reads.get(p.id)?.has(me));
          return (
            <article key={p.id} className={`card board-item${p.pinned ? ' is-pinned' : ''}`}>
              <button type="button" className="board-head" onClick={() => setOpen(open === p.id ? null : p.id)} aria-expanded={open === p.id}>
                <span className="board-title">
                  {p.pinned && <span className="board-pin" title="맨 위 고정"><UiIcon name="bookmark" size={15} /></span>}
                  {p.title}
                  {nComments > 0 && <span className="board-count" title="댓글">댓글 {nComments}</span>}
                  {unreadMe && <span className="board-new" title="아직 읽지 않은 글">새 글</span>}
                </span>
                <span className="muted board-meta">
                  {r && r.total > 0 && <span className="board-reads" title={r.unread.length ? `안 읽음: ${r.unread.map((m) => m.name).join(', ')}` : '모두 읽음'}>읽음 {r.n}/{r.total} · </span>}
                  {p.author_name || '—'} · {formatDate(p.created_at)}{p.updated_at ? ' (수정됨)' : ''}
                </span>
              </button>
              {open === p.id && (
                <div className="board-body">
                  {p.body ? <p className="board-text">{p.body}</p> : <p className="muted">(내용 없음)</p>}
                  <Attachments projectId={projectId} targetType="post" targetId={p.id} canEdit={canEdit} label="첨부" />
                  {r && r.total > 0 && (
                    <p className="muted board-readers">
                      읽음 {r.n}/{r.total}{r.unread.length ? ` — 안 읽음: ${r.unread.map((m) => m.name).join(', ')}` : ' — 모두 읽음'}
                    </p>
                  )}
                  <div className="board-comments">
                    <strong>댓글 {comments.length}</strong>
                    <ul>
                      {comments.map((c) => (
                        <li key={c.id}>
                          <span className="board-comment__meta">{c.author_name || '—'} · {new Date(c.created_at).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })}</span>
                          <span className="board-comment__body">{c.body}</span>
                          {canEdit && <button type="button" className="ic-only" aria-label="댓글 삭제" onClick={() => void onDeleteComment(c)}>✕</button>}
                        </li>
                      ))}
                    </ul>
                    {canEdit && (
                      <div className="board-comment__new">
                        <input value={draft} placeholder="댓글 쓰기" aria-label="댓글" onChange={(e) => setDraft(e.target.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void onComment(p.id); }} />
                        <button type="button" className="btn btn--sm btn--primary" onClick={() => void onComment(p.id)} disabled={!draft.trim()}>등록</button>
                      </div>
                    )}
                  </div>
                  {canEdit && (
                    <div className="board-actions">
                      <button onClick={() => startEdit(p)}>수정</button>
                      <button className="danger" onClick={() => void onDelete(p)}>삭제</button>
                    </div>
                  )}
                </div>
              )}
            </article>
          );
        })}
        {!loaded && <LoadingRows label="게시글 불러오는 중" />}
        {loaded && posts.length === 0 && <EmptyState icon={<UiIcon name="clipboard" size={26} />} title="게시글이 없습니다" desc="공지·알림 글을 등록하면 여기에 표시됩니다." />}
      </section>

      {msg && <p className="muted dash-msg" role="status">{msg}</p>}
    </div>
  );
}
