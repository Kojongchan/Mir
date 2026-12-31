import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { STATUS_LABEL, type IssueStatus } from '../../lib/issues';
import { ACTUAL_SOURCE_LABEL, MEMBER_STATE_LABEL, planNote, type MemberAct, type MemberEvent } from '../../lib/memberCard';
import type { ModelTree } from '../../viewer/ModelTree';
import type { MemberInfo } from './useMemberCard';
import { won } from '../sim45d/ProgressChart';

const EVENT_LABEL: Record<MemberEvent['kind'], string> = { log: '일보', tbm: 'TBM', issue: '이슈' };
/** 처음 보이는 개수 — 파일 하나를 통째로 고르면 작업이 수백 개. */
const FIRST = 5;
const day = (iso: string | null) => (iso ? iso.slice(2).replace(/-/g, '.') : '—');

/**
 * 부재 카드(방향 문서 1단계): 3D 에서 고른 부재의 공정·공사비·이력(일보·TBM·이슈)·기준 자료를 한 곳에서.
 * 모두 이미 있는 자료를 모아 보여 줄 뿐, 여기서 새로 입력하지 않는다(D46).
 */
export function MemberCard({ info, tree, selection, count, place, projectId, modelNote, today, onIssue, part }: {
  info: MemberInfo; tree: ModelTree; selection: readonly number[]; projectId: string;
  /** 고른 부재 수(selection 은 같은 뜻의 적은 가지일 수 있다)와 BIM 위치(구조물 › 부위 › 구간, 모르면 빈 글). */
  count: number; place: string;
  /** 열린 모델의 이름·버전. */
  modelNote: string; today: string; onIssue: (id: string) => void;
  /** 새 배치(D55)의 탭 하나만: 공정·공사비 또는 기록(이력·기준 자료). 제목은 바깥 창이 단다. */
  part?: 'work' | 'log';
}) {
  const [all, setAll] = useState<{ acts: boolean; events: boolean; of: readonly number[] }>({ acts: false, events: false, of: selection });
  const open = all.of === selection ? all : { acts: false, events: false, of: selection };
  const { acts, events } = info;
  const files = useMemo(() => {
    // 통합모델 뿌리 바로 아래가 부재가 들어 있는 원본 파일.
    const names = selection.map((id) => { const p = tree.path(id); return p.length > 1 ? tree.name(p[1]) : p.length ? tree.name(p[0]) : ''; });
    return [...new Set(names.filter(Boolean))];
  }, [selection, tree]);
  const setups = info.setups.filter((s) => acts.some((a) => a.setup === s.id));

  if (!selection.length) {
    return (
      <div className="member-card member-card--empty">
        <p>3D에서 부재를 선택하면 해당 부재의 공정·공사비·공사일보·TBM·이슈를 한곳에 표시합니다.</p>
      </div>
    );
  }
  const title = count === 1 ? tree.name(selection[0]) : `부재 ${count.toLocaleString()}개`;
  return (
    <div className="member-card">
      {!part && <header className="member-card__head">
        <strong>{place || (acts.length ? acts[0].where || acts[0].name : title)}</strong>
        <span className="muted">{place || acts.length ? title : count === 1 ? tree.type(selection[0]) : ''}{acts.length > 1 && ` · 작업 ${acts.length}개`}</span>
      </header>}

      {part !== 'log' && <section aria-label="공정">
        {!part && <h4>공정 · 공사비</h4>}
        {info.error ? <p className="member-card__none">공정 자료를 읽지 못했습니다: {info.error}</p>
          : info.loading ? <div className="member-card__wait" aria-busy="true"><span className="skeleton" /><span className="skeleton" /><span className="muted">공정·공사일보·TBM 조회 중…</span></div>
            : !acts.length ? (
              <p className="member-card__none">
                {!info.setups.length ? '확정 공정표가 없습니다. 공정·공사비(4D/5D)에서 작성하면 표시됩니다.'
                  : info.linked ? '이 부재에 연결된 작업이 없습니다.' : '이 모델에 연결된 공정이 없습니다(다른 모델로 연결한 공정표).'}
              </p>
            ) : (
              <>
                <ul className="member-card__acts">
                  {(open.acts ? acts : acts.slice(0, FIRST)).map((a) => <ActRow key={a.key} a={a} today={today} projectId={projectId} />)}
                </ul>
                {info.modelFailed && <p className="member-card__none">모델 속성의 실적 일자를 읽지 못해 해당 실적은 제외하고 표시합니다.</p>}
                {!open.acts && acts.length > FIRST && <button type="button" className="btn btn--sm" onClick={() => setAll({ ...open, acts: true })}>작업 {acts.length - FIRST}개 더 보기</button>}
              </>
            )}
      </section>}

      {part !== 'work' && <section aria-label="이력">
        <h4>이력</h4>
        {info.loading ? null : !events.length ? <p className="member-card__none">이 부재의 일보·TBM·이슈 기록이 없습니다.</p> : (
          <>
            <ul className="member-card__events">
              {(open.events ? events : events.slice(0, FIRST)).map((e) => (
                <li key={`${e.kind}-${e.id}`}>
                  <time dateTime={e.date}>{day(e.date)}</time>
                  <span className={`member-card__kind member-card__kind--${e.kind}`}>{EVENT_LABEL[e.kind]}</span>
                  <EventTitle e={e} projectId={projectId} onIssue={onIssue} />
                </li>
              ))}
            </ul>
            {!open.events && events.length > FIRST && <button type="button" className="btn btn--sm" onClick={() => setAll({ ...open, events: true })}>기록 {events.length - FIRST}개 더 보기</button>}
          </>
        )}
      </section>}

      {part !== 'work' && <section aria-label="기준 자료">
        <h4>기준 자료</h4>
        <dl className="member-card__source">
          <dt>모델</dt><dd>{modelNote || '—'}</dd>
          {files.length > 0 && <><dt>원본 파일</dt><dd>{files.slice(0, 3).join(', ')}{files.length > 3 && ` 외 ${files.length - 3}개`}</dd></>}
          {setups.map((s) => (
            <FragmentRow key={s.id} label="공정표" value={`${s.source}${setups.length > 1 ? ` — ${s.name}` : ''}`}
              note={s.linkedAt ? `BIM 연결 ${day(s.linkedAt.slice(0, 10))}` : ''} />
          ))}
        </dl>
      </section>}
    </div>
  );
}

function FragmentRow({ label, value, note }: { label: string; value: string; note: string }) {
  return <><dt>{label}</dt><dd>{value}{note && <span className="muted"> · {note}</span>}</dd></>;
}

function ActRow({ a, today, projectId }: { a: MemberAct; today: string; projectId: string }) {
  const note = planNote(a, today);
  return (
    <li className="member-card__act">
      <div className="member-card__act-h">
        <Link to={`/project/${projectId}/4d5d`} state={{ simFocus: { setup: a.setup, code: a.code } }} title="공정·공사비(4D/5D)에서 이 작업 보기">{a.name}</Link>
        <span className={`member-card__state member-card__state--${a.state}`}>{MEMBER_STATE_LABEL[a.state]}</span>
      </div>
      <dl className="member-card__dates">
        <dt>계획</dt><dd>{day(a.planStart)} ~ {day(a.planFinish)}{note && <span className={a.state === 'late' ? 'member-card__over' : 'muted'}> · {note}</span>}</dd>
        <dt>실적</dt>
        <dd>
          {!a.sources.length && <span className="muted">기록 없음</span>}
          {a.sources.map((s) => <div key={s.from}>{day(s.start)} ~ {s.finish ? day(s.finish) : s.from === 'log' && a.pct !== null ? `진행 중 ${a.pct}%` : '진행 중'}<span className="muted"> · {ACTUAL_SOURCE_LABEL[s.from]}</span></div>)}
        </dd>
        {a.cost !== null && a.cost > 0 && (
          <><dt>공사비</dt><dd>{won(a.cost)}원 <span className="muted">작업 전체{a.members > 1 && ` · 부재 ${a.members.toLocaleString()}개`}</span></dd></>
        )}
      </dl>
    </li>
  );
}

function EventTitle({ e, projectId, onIssue }: { e: MemberEvent; projectId: string; onIssue: (id: string) => void }) {
  const note = e.kind === 'issue' ? STATUS_LABEL[e.note as IssueStatus] ?? e.note : e.note;
  const text = <>{e.title}{note && <span className="muted"> · {note}</span>}</>;
  if (e.kind === 'issue') return <button type="button" className="member-card__link" onClick={() => onIssue(e.id)}>{text}</button>;
  if (e.kind === 'tbm') return <Link className="member-card__link" to={`/project/${projectId}/tbm?open=${e.id}`}>{text}</Link>;
  return <Link className="member-card__link" to={`/project/${projectId}/logs`} state={{ openLogId: e.id }}>{text}</Link>;
}
