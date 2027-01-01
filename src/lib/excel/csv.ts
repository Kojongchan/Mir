/** 쉼표·탭으로 나눈 글(CSV) → 칸. 한글 윈도 엑셀은 CP949 로 저장하므로 UTF-8 이 아니면 CP949 로 읽는다. */
export function csvCells(bytes: Uint8Array): string[][] {
  let s: string;
  try { s = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { s = new TextDecoder('euc-kr').decode(bytes); }
  s = s.replace(/^\ufeff/, '');
  const sep = (s.split('\n', 1)[0].match(/\t/g)?.length ?? 0) > 1 ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [], cur = '', quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) { if (ch !== '"') cur += ch; else if (s[i + 1] === '"') { cur += '"'; i++; } else quoted = false; }
    else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (ch !== '\r') cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
