import { useEffect, useMemo, useState } from 'react';
import { errMessage } from '../../../lib/errors';
import { sheetGrids } from '../../../lib/p6/sheetFile';
import { SHEET_ROLES, mapFor, readSheet, type SheetGrid, type SheetMap, type SheetRole } from '../../../lib/p6/sheet';
import { uploadedBytes } from '../../../lib/sim45d/confirmedLoad';
import { wbsScope } from '../../../lib/sim45d/wbsScope';
import type { SetupData, SetupFile } from '../../../lib/sim45d/setup';

/**
 * 엑셀 공정표 열 맞춤 — 어느 열이 작업명·시작·완료인지 짐작한 것을 보여 주고 사람이 고친다. 오른쪽에 지금 맞춤으로 읽은 작업이 바로 나온다.
 * 저장하지 않으면 짐작한 대로 읽는다(표가 단순하면 손댈 것이 없다).
 */
const MAIN: readonly SheetRole[] = ['name', 'start', 'finish', 'duration', 'actualStart', 'actualFinish', 'pct', 'amount', 'code', 'pred'];

export function SheetMapPanel({ file, data, canEdit, onSave }: { file: SetupFile; data: SetupData; canEdit: boolean; onSave: (map: SheetMap) => void }) {
  const [grids, setGrids] = useState<SheetGrid[] | null>(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<SheetMap | null>(null);
  const [more, setMore] = useState(false);

  useEffect(() => {
    let live = true;
    setGrids(null); setError(''); setDraft(null);
    uploadedBytes(file).then(b => sheetGrids(b, file.name)).then(g => { if (live) setGrids(g); }, e => { if (live) setError(errMessage(e)); });
    return () => { live = false; };
  }, [file]);

  const saved = data.p6Sheet ?? null;
  const read = useMemo(() => (grids ? readSheet(grids, file.name, draft ?? saved) : null), [grids, file.name, draft, saved]);
  const paths = useMemo(() => {
    const by = new Map((read?.schedule ? wbsScope(read.schedule, 99).nodes : []).map(n => [n.id, n.path.slice(1).join(' › ')]));
    return (id: string) => by.get(id) ?? '';
  }, [read]);

  if (error) return <p className="sim-warn">엑셀 파일을 열지 못했습니다 — {error}</p>;
  if (!grids || !read) return <p className="muted">엑셀 공정표를 읽는 중…</p>;

  const map = read.map, s = read.schedule;
  const edit = (next: Partial<SheetMap>) => setDraft({ ...map, ...next });
  const setRole = (k: SheetRole, v: string) => edit({ cols: { ...map.cols, [k]: v }, groups: map.groups.filter(g => g !== v) });
  const pickHeader = (header: number, headerRows: 1 | 2) => {
    const g = grids.find(x => x.name === map.sheet);
    if (g && header >= 0 && header < g.rows.length) setDraft({ ...mapFor(g, header, headerRows), dataDate: map.dataDate });
  };
  const roles = SHEET_ROLES.filter(r => more || MAIN.includes(r.key) || !!map.cols[r.key]);
  const free = read.columns.filter(c => !map.groups.includes(c.label) && c.label !== map.cols.name);
  const acts = s?.activities ?? [];
  const span = acts.reduce<[string, string]>((m, a) => [a.start && a.start < m[0] ? a.start : m[0], a.finish && a.finish > m[1] ? a.finish : m[1]], ['9999', '']);
  const done = acts.filter(a => a.actualFinish).length, going = acts.filter(a => a.actualStart && !a.actualFinish).length;

  return (
    <div className="sheet-map">
      <div className="sheet-map__cols">
        <div className="sheet-map__head">
          <label>시트
            <select value={map.sheet} disabled={!canEdit} onChange={e => { const g = grids.find(x => x.name === e.target.value); if (g) setDraft(mapFor(g)); }}>
              {grids.map(g => <option key={g.name} value={g.name}>{g.name}</option>)}
            </select>
          </label>
          <label>제목 행
            <span className="sheet-map__line">
              <input type="number" min={1} value={map.header + 1} disabled={!canEdit} onChange={e => pickHeader(Number(e.target.value) - 1, map.headerRows)} aria-label="제목이 기재된 엑셀 행 번호" />
              <select value={map.headerRows} disabled={!canEdit} onChange={e => pickHeader(map.header, e.target.value === '2' ? 2 : 1)} aria-label="제목 행 수">
                <option value={1}>1행</option><option value={2}>2행</option>
              </select>
            </span>
          </label>
          <label>진도율 기준일
            <input type="date" value={map.dataDate ?? ''} disabled={!canEdit || !!read.fileDate} title={read.fileDate ? '표에 기재된 기준일' : '진도율(%) 실적 기준일'}
              onChange={e => edit({ dataDate: e.target.value || undefined })} />
          </label>
        </div>
        <table className="sheet-map__table">
          <thead><tr><th>항목</th><th>엑셀 열</th><th>첫 값</th></tr></thead>
          <tbody>
            <tr>
              <td>상위 공종</td>
              <td colSpan={2}>
                <span className="sheet-map__groups">
                  {map.groups.map(g => (
                    <button key={g} type="button" className="chip" disabled={!canEdit} title="제외" onClick={() => edit({ groups: map.groups.filter(x => x !== g) })}>{g} ×</button>
                  ))}
                  {canEdit && (
                    <select value="" onChange={e => { if (e.target.value) edit({ groups: [...map.groups, e.target.value] }); }} aria-label="상위 공종 열 추가">
                      <option value="">{map.groups.length ? '＋ 열 추가' : '열에 없음(제목 행·들여쓰기로 인식) — 추가'}</option>
                      {free.map(c => <option key={c.label} value={c.label}>{c.label}</option>)}
                    </select>
                  )}
                </span>
              </td>
            </tr>
            {roles.map(r => (
              <tr key={r.key}>
                <td title={r.hint}>{r.label}</td>
                <td>
                  <select value={map.cols[r.key] ?? ''} disabled={!canEdit} onChange={e => setRole(r.key, e.target.value)} aria-label={`${r.label} 열`}>
                    <option value="">없음</option>
                    {read.columns.map(c => <option key={c.label} value={c.label}>{c.label}</option>)}
                  </select>
                </td>
                <td className="muted">{map.cols[r.key] ? read.columns.find(c => c.label === map.cols[r.key])?.sample || '(공란)' : r.hint}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!more && <button type="button" className="btn btn--sm btn--ghost" onClick={() => setMore(true)}>항목 더 보기</button>}
      </div>

      <div className="sheet-map__result">
        {read.problem ? <p className="sim-warn">{read.problem}</p> : (
          <>
            <p className="sheet-map__sum">
              <strong>작업 {acts.length.toLocaleString()}개</strong>
              <span>{span[0].slice(0, 10)} ~ {span[1].slice(0, 10)}</span>
              <span>선행 {s!.relations.length.toLocaleString()}개</span>
              <span>완료{done.toLocaleString()} · 진행 {going.toLocaleString()}</span>
            </p>
            <div className="sim-table-wrap">
              <table className="sim-table">
                <thead><tr><th>상위 공종</th><th>작업</th><th>시작</th><th>완료</th><th>실적</th></tr></thead>
                <tbody>
                  {acts.slice(0, 60).map(a => (
                    <tr key={a.code}>
                      <td className="muted">{paths(a.wbsId)}</td><td title={a.code}>{a.name}</td>
                      <td>{a.plannedStart?.slice(2, 10)}</td><td>{a.plannedFinish?.slice(2, 10)}</td>
                      <td>{a.actualFinish ? `완료 ${a.actualFinish.slice(5, 10)}` : a.marks?.length ? `${a.marks[a.marks.length - 1].pct}%` : a.actualStart ? `시작 ${a.actualStart.slice(5, 10)}` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {acts.length > 60 && <p className="muted">60건까지 표시합니다.</p>}
          </>
        )}
        {read.notes.map((n, i) => <p key={i} className="muted sheet-map__note">{n}</p>)}
        {canEdit && (
          <div className="sim-step__actions">
            <button type="button" className="btn btn--sm btn--primary" disabled={!s || (!draft && !!saved)} onClick={() => { onSave(map); setDraft(null); }}>
              {saved && !draft ? '저장한 맞춤' : '이 설정으로 읽기'}
            </button>
            {draft && <button type="button" className="btn btn--sm" onClick={() => setDraft(null)}>수정 취소</button>}
            {!saved && !draft && <span className="muted">열을 자동으로 지정했습니다. 확인 후 저장하세요 — 이후 수정한 공정표를 등록해도 같은 설정으로 읽습니다.</span>}
          </div>
        )}
      </div>
    </div>
  );
}
