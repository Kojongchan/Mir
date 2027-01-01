import { useEffect, useMemo, useState } from 'react';
import { csvCells } from '../../lib/excel/csv';
import { readSheets } from '../../lib/excel/readSheets';
import type { FileRecord } from '../../lib/files';

interface Sheet {
  name: string;
  rows: string[][];
}

/**
 * 표 미리보기(시트마다 탭). CSV 는 우리 해석기로(한글 엑셀의 CP949 포함), 엑셀은 화면과 떼어 낸 곳에서 읽는다(lib/excel/readSheets.ts).
 * 지금은 CSV 만 여기로 온다 — 엑셀은 Office Online(lib/files.ts viewerKindFor).
 */
export function SheetViewer({ url, file }: { url: string; file: FileRecord }) {
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const csv = /\.csv$/i.test(file.name);

  useEffect(() => {
    let cancelled = false;
    setSheets(null);
    setError(null);
    (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        const parsed: Sheet[] = csv
          ? [{ name: 'CSV', rows: csvCells(bytes) }]
          : (await readSheets(bytes, { text: true, blank: '' })).map((s) => ({ name: s.name, rows: s.rows as string[][] }));
        if (!cancelled) {
          setSheets(parsed);
          setActive(0);
        }
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [url, csv]);

  const current = useMemo(() => (sheets ? sheets[active] : null), [sheets, active]);

  if (error) return <div className="doc-stage"><p className="doc-error">스프레드시트를 열 수 없습니다: {error}</p></div>;
  if (!sheets) return <div className="doc-stage"><p className="muted doc-loading">스프레드시트 불러오는 중…</p></div>;

  return (
    <div className="doc-stage doc-stage--scroll">
      {sheets.length > 1 && (
        <div className="doc-sheet-tabs">
          {sheets.map((s, i) => (
            <button
              key={s.name}
              className={i === active ? 'doc-sheet-tab is-active' : 'doc-sheet-tab'}
              onClick={() => setActive(i)}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
      <div className="doc-sheet-wrap">
        <table className="doc-sheet-table">
          <tbody>
            {current?.rows.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (
                  <td key={c}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {current && current.rows.length === 0 && <p className="muted">빈 시트입니다.</p>}
      </div>
    </div>
  );
}
