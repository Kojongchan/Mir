import { hazardStyle } from '../../lib/bimHazard';
import { TbmIcon, catIcon } from './TbmIcon';

export interface LegendItem { n: number; cat: string; label: string; note?: string; refs: string[] }

/**
 * 작업 위치 사진의 위험 번호 범례(D44) — 사진의 ①②와 같은 번호·색, 그 위험의 수칙 줄.
 * 근로자 화면은 이름(한국어) 대신 그림 표시 + 자기 언어 수칙(showLabel=false).
 */
export function HazardLegend({ items, textOf, subOf, showLabel = true, className = '' }: {
  items: readonly LegendItem[];
  /** 수칙 줄 id → 보일 글(없으면 빠짐). */
  textOf: (id: string) => string | null;
  /** 둘째 줄(번역 등). */
  subOf?: (id: string) => string | null;
  showLabel?: boolean;
  className?: string;
}) {
  if (!items.length) return null;
  return (
    <ol className={`tbm-legend ${className}`}>
      {items.map((m) => {
        const ids = m.refs.filter((id) => textOf(id));
        return (
          <li key={m.n}>
            <i className="tbm-legend__n" style={{ background: hazardStyle(m.cat).color }}>{m.n}</i>
            <div className="tbm-legend__body">
              <b><TbmIcon name={catIcon(m.cat)} size={16} />{showLabel ? <>{m.label}{m.note ? <small> — {m.note}</small> : null}</> : null}</b>
              {ids.slice(0, 3).map((id) => (
                <span key={id}>{textOf(id)}{subOf?.(id) ? <em>{subOf(id)}</em> : null}</span>
              ))}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
