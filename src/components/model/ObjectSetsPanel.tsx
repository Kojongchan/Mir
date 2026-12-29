import { useState } from 'react';
import { confirmDialog } from '../../lib/dialogs';
import { errMessage } from '../../lib/errors';
import { partsText, type ObjectSet, type SetPart } from '../../lib/objectSets';
import { UiIcon } from '../icons/UiIcon';
import type { ObjectSetsApi } from './useObjectSets';

/**
 * 왼쪽 창 「저장 묶음」 — 이름을 누르면 그 부재들이 선택된다(물량·부재 정보·TBM·일보·이슈가 이 선택을 쓴다).
 * 묶음은 「찾는 방법」이라(구조물 자리·검색식·고른 부재) 모델이 바뀌면 다시 찾는다 — 수가 달라졌으면 알려 준다.
 */
export function ObjectSetsPanel({ api, canEdit, selected, naming, onNaming, makeParts, author, resolve, onPick, onOnly }: {
  api: ObjectSetsApi;
  canEdit: boolean;
  /** 지금 선택한 객체 수. */
  selected: number;
  /** 새 묶음 이름 적는 중(선택 막대의 「묶음 저장」이 연다). */
  naming: boolean;
  onNaming: (on: boolean) => void;
  /** 지금 선택 → 찾는 방법. */
  makeParts: () => Promise<SetPart[]>;
  author: string;
  resolve: (s: ObjectSet) => Promise<{ ids: number[]; missed: string[] }>;
  onPick: (ids: number[]) => void;
  onOnly: (ids: number[]) => void;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  /** 이번 모델에서 찾은 결과. */
  const [found, setFound] = useState<ReadonlyMap<string, { n: number; missed: string[] }>>(new Map());
  const { sets, error } = api;

  const run = async (id: string, job: () => Promise<string | void>) => {
    if (busy) return;
    setBusy(id); setNote('');
    try { setNote((await job()) ?? ''); } catch (e) { setNote(errMessage(e)); } finally { setBusy(''); }
  };
  const find = async (s: ObjectSet) => {
    const r = await resolve(s);
    setFound((m) => new Map(m).set(s.id, { n: r.ids.length, missed: r.missed }));
    if (!r.ids.length) throw new Error(`「${s.name}」의 부재를 지금 모델에서 찾지 못했습니다.`);
    return r;
  };
  const pick = (s: ObjectSet, only: boolean) => void run(s.id, async () => { const r = await find(s); (only ? onOnly : onPick)(r.ids); });
  const save = () => void run('new', async () => {
    const parts = await makeParts();
    if (!parts.length) throw new Error('먼저 부재를 고르세요.');
    const made = await api.create({ name, parts, count: 0, author });
    const r = await find(made); // 다시 찾아 수를 맞춰 둔다 — 저장한 방법으로 같은 부재가 나오는지 확인도 된다
    await api.update(made.id, { count: r.ids.length });
    setName(''); onNaming(false);
    return `「${made.name}」을 저장했습니다(${r.ids.length.toLocaleString()}개).`;
  });
  const replace = (s: ObjectSet) => void run(s.id, async () => {
    const parts = await makeParts();
    if (!parts.length) throw new Error('먼저 부재를 고르세요.');
    if (!await confirmDialog(`「${s.name}」의 부재를 지금 선택한 ${selected.toLocaleString()}개로 바꿉니다.`, { title: '묶음 바꾸기', confirmLabel: '바꾸기' })) return;
    const r = await find(await api.update(s.id, { parts }));
    await api.update(s.id, { count: r.ids.length });
    setEditing(null);
    return `「${s.name}」을 바꿨습니다(${r.ids.length.toLocaleString()}개).`;
  });

  return (
    <div className="obj-sets">
      {canEdit && (naming ? (
        <form className="obj-sets__new" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save(); }}>
          <input value={name} maxLength={80} autoFocus placeholder="묶음 이름(예: 하부공)" aria-label="묶음 이름" onChange={(e) => setName(e.target.value)} />
          <div>
            <span className="muted">선택 {selected.toLocaleString()}개</span>
            <button type="button" className="btn btn--sm" onClick={() => onNaming(false)}>취소</button>
            <button type="submit" className="btn btn--sm btn--primary" disabled={!name.trim() || !selected || !!busy}>{busy === 'new' ? '저장 중…' : '저장'}</button>
          </div>
        </form>
      ) : (
        <button type="button" className="btn btn--sm obj-sets__add" disabled={!selected} onClick={() => onNaming(true)}
          title={selected ? '지금 선택한 부재를 이름 붙여 저장합니다' : '먼저 트리·검색·3D 에서 부재를 고르세요'}>
          ＋ 지금 선택을 묶음으로 저장{selected ? ` (${selected.toLocaleString()}개)` : ''}
        </button>
      ))}
      {(note || error) && <p className="obj-sets__note" role="status">{note || error}</p>}
      {sets && !sets.length && !naming && (
        <p className="muted obj-sets__empty">저장한 묶음이 없습니다. 「구조물 순」 트리에서 하부공처럼 자주 쓰는 묶음을 고르거나 「속성」에서 검색해 모두 선택한 뒤 저장하면, 간섭검토·물량·TBM 에서 이름만 눌러 다시 씁니다.</p>
      )}
      <ul>
        {(sets ?? []).map((s) => {
          const f = found.get(s.id), changed = f && s.count > 0 && f.n !== s.count;
          return (
            <li key={s.id} className={busy === s.id ? 'is-busy' : ''}>
              {editing?.id === s.id ? (
                <form className="obj-sets__new" onSubmit={(e) => { e.preventDefault(); const v = editing.name.trim(); if (v) void run(s.id, async () => { await api.update(s.id, { name: v }); setEditing(null); }); }}>
                  <input value={editing.name} maxLength={80} autoFocus aria-label="묶음 이름 바꾸기" onChange={(e) => setEditing({ id: s.id, name: e.target.value })} />
                  <div>
                    <button type="button" className="btn btn--sm btn--ghost" onClick={() => void run(s.id, async () => {
                      if (!await confirmDialog(`「${s.name}」 묶음을 지웁니다. 모델의 부재는 그대로입니다.`, { title: '묶음 지우기', confirmLabel: '지우기' })) return;
                      await api.remove(s.id); setEditing(null);
                    })}>지우기</button>
                    <button type="button" className="btn btn--sm" disabled={!selected} onClick={() => replace(s)} title="묶음의 부재를 지금 선택한 것으로 바꿉니다">지금 선택으로</button>
                    <button type="submit" className="btn btn--sm btn--primary" disabled={!editing.name.trim()}>이름 저장</button>
                  </div>
                </form>
              ) : (
                <>
                  <button type="button" className="obj-sets__pick" disabled={!!busy} onClick={() => pick(s, false)} title={`${partsText(s.parts)}${s.author ? ` · ${s.author}` : ''}\n누르면 선택하고 그 자리로 갑니다`}>
                    <strong>{s.name}</strong>
                    <span className="muted">{busy === s.id ? '찾는 중…' : `${(f?.n ?? s.count).toLocaleString()}개 · ${partsText(s.parts)}`}</span>
                    {changed && <span className="obj-sets__diff">저장할 때 {s.count.toLocaleString()}개</span>}
                    {!!f?.missed.length && <span className="obj-sets__diff">못 찾음: {f.missed.slice(0, 2).join(', ')}{f.missed.length > 2 ? ` 외 ${f.missed.length - 2}` : ''}</span>}
                  </button>
                  <button type="button" className="ic-only" disabled={!!busy} onClick={() => pick(s, true)} title="이 묶음만 보기(나머지 숨김)" aria-label={`${s.name}만 보기`}><UiIcon name="eye" size={16} /></button>
                  {canEdit && <button type="button" className="ic-only" onClick={() => setEditing({ id: s.id, name: s.name })} title="고치기" aria-label={`${s.name} 고치기`}><UiIcon name="edit" size={16} /></button>}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
