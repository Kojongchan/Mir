import { useMemo, useState } from 'react';
import { STATUS_LABEL, type Issue } from '../../lib/issues';
import { UiIcon, type UiIconName } from '../icons/UiIcon';

export type RailKey = 'tree' | 'sets' | 'find' | 'issues';
const ITEMS: readonly { key: RailKey; icon: UiIconName; label: string; title: string }[] = [
  { key: 'tree', icon: 'tree', label: '트리', title: '모델 트리: 구조물별 · 파일별' },
  { key: 'sets', icon: 'layers', label: '선택세트', title: '선택세트: 자주 쓰는 부재 모음' },
  { key: 'find', icon: 'search', label: '검색', title: '이름 · 유형 · 속성 값으로 부재 검색' },
  { key: 'issues', icon: 'pin', label: '이슈', title: '이 모델의 이슈와 위치' },
];

/** 3D 왼쪽의 떠 있는 단추(D55): 누르면 그 창 하나만 열리고, 다시 누르면 닫힌다. */
export function ModelRail({ open, show, issues, onToggle }: { open: RailKey | null; show: readonly RailKey[]; issues: number; onToggle: (key: RailKey) => void }) {
  return (
    <nav className="view-rail" aria-label="모델 창">
      {ITEMS.filter((i) => show.includes(i.key)).map((i) => (
        <button key={i.key} type="button" aria-pressed={open === i.key} title={i.title} onClick={() => onToggle(i.key)}>
          <UiIcon name={i.icon} size={20} /><span>{i.label}</span>
          {i.key === 'issues' && issues > 0 && <b className="tabular" title={`미해결 ${issues}건`}>{issues}</b>}
        </button>
      ))}
    </nav>
  );
}

const OPEN = new Set(['open', 'in_progress']);

/** 왼쪽 「이슈」 창: 미해결 이슈 목록 — 누르면 그 부재로 가고 요약이 열린다. 핀 켜고 끄기, 새 이슈. */
export function IssueListPanel({ issues, anchors, pinsOn, onPins, onPick, onNew, newHint }: {
  issues: readonly Issue[]; anchors: ReadonlyMap<string, number>; pinsOn: boolean; onPins: (on: boolean) => void;
  onPick: (issue: Issue) => void;
  /** 고른 부재에 새 이슈(없으면 못 만든다 — newHint 가 까닭). */
  onNew?: () => void; newHint: string;
}) {
  const [all, setAll] = useState(false);
  const rows = useMemo(() => {
    const no = new Map([...issues].sort((a, b) => a.created_at.localeCompare(b.created_at)).map((x, i) => [x.id, i + 1]));
    return issues.filter((x) => all || OPEN.has(x.status)).map((x) => ({ x, no: no.get(x.id)!, here: !!x.global_id && anchors.has(x.global_id) }))
      .sort((a, b) => Number(b.here) - Number(a.here) || b.no - a.no);
  }, [issues, anchors, all]);
  return (
    <div className="view-issues">
      <div className="view-issues__bar">
        <label><input type="checkbox" checked={pinsOn} onChange={(e) => onPins(e.target.checked)} /> 핀 표시</label>
        <label><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> 해결된 이슈 포함</label>
        <div className="spacer" />
        <button type="button" className="btn btn--sm" disabled={!onNew} title={newHint} onClick={onNew}>＋ 이슈</button>
      </div>
      {!rows.length ? <p className="muted">{all ? '이슈가 없습니다.' : '미해결 이슈가 없습니다.'} 부재를 선택하고 「＋ 이슈」를 클릭하면 해당 위치에 이슈를 등록합니다.</p> : (
        <ul>
          {rows.slice(0, 200).map(({ x, no, here }) => (
            <li key={x.id}><button type="button" disabled={!here} title={here ? '해당 부재로 이동' : '이 모델에서 위치를 찾지 못한 이슈(협업·이슈 메뉴에서 확인)'} onClick={() => onPick(x)}>
              <b className={`tabular${OPEN.has(x.status) ? '' : ' is-done'}`}>{no}</b><span>{x.title}</span><small>{here ? STATUS_LABEL[x.status] : '위치 없음'}</small>
            </button></li>
          ))}
        </ul>
      )}
    </div>
  );
}
