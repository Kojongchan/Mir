// 자료관리(ACC) 문서에서 AI 에 넘길 글을 뽑는다 — PDF 는 쪽별 글(텍스트 층, OCR 아님), 내역서는 시트 행.
// 문서는 브라우저에서만 읽고, AI 에는 고른 쪽·행만 보낸다.
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { accFileBlobUrl } from '../aps';
import { pageLines, parsePageRange, type PageText } from './pages';
import type { Cell } from './qtyTable';

export { boqLines, boqSections, boqTotal, guessBoqSection, type BoqLine } from './boq';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export { parsePageRange, type PageText } from './pages';

/**
 * ACC PDF 의 쪽 글. pages 를 주면 그 쪽만, keep 을 주면 그 글을 담은 쪽만 남긴다.
 */
export async function accPdfPages(
  accProjectId: string, accItemId: string,
  opts: { pages?: string; keep?: RegExp; onProgress?: (done: number, total: number) => void } = {},
): Promise<{ pages: PageText[]; total: number }> {
  const url = await accFileBlobUrl(accProjectId, accItemId);
  try {
    const doc = await pdfjsLib.getDocument({ url }).promise;
    const wanted = parsePageRange(opts.pages ?? '', doc.numPages) ?? Array.from({ length: doc.numPages }, (_, i) => i + 1);
    const out: PageText[] = [];
    for (let i = 0; i < wanted.length; i++) {
      const page = await doc.getPage(wanted[i]);
      const tc = await page.getTextContent();
      const text = pageLines(tc.items as { str: string; transform: number[] }[]).replace(/[ \t]{3,}/g, '  ');
      if (!opts.keep || opts.keep.test(text)) out.push({ page: wanted[i], text });
      opts.onProgress?.(i + 1, wanted.length);
    }
    await doc.destroy();
    return { pages: out, total: doc.numPages };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** AI 한 번에 보낼 만큼씩 쪽을 나눈다(글자 수 기준). */
export function chunkPages(pages: PageText[], maxChars = 200_000): PageText[][] {
  const out: PageText[][] = [];
  let cur: PageText[] = [], size = 0;
  for (const p of pages) {
    if (cur.length && size + p.text.length > maxChars) { out.push(cur); cur = []; size = 0; }
    cur.push(p); size += p.text.length;
  }
  if (cur.length) out.push(cur);
  return out;
}


/** ACC PDF 의 쪽 글을 위치와 함께(표 읽기: placeTable.ts). keep 에 맞는 글이 든 쪽만 — 두꺼운 산출서에서 집계표 쪽을 찾을 때. */
export async function accPdfCells(accProjectId: string, accItemId: string, keep: RegExp, onProgress?: (done: number, total: number) => void): Promise<{ page: number; cells: Cell[] }[]> {
  const url = await accFileBlobUrl(accProjectId, accItemId);
  try {
    const doc = await pdfjsLib.getDocument({ url }).promise;
    const out: { page: number; cells: Cell[] }[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const items = (await page.getTextContent()).items as { str: string; transform: number[]; width: number }[];
      // 제목은 쪽 위쪽에 있다 — 앞 조각만 이어 본다
      if (keep.test(items.slice(0, 40).map(i => i.str).join(' '))) {
        out.push({ page: n, cells: items.filter(i => i.str.trim()).map(i => [i.transform[4], i.transform[5], i.width, i.str] as Cell) });
      }
      page.cleanup();
      if (n % 20 === 0 || n === doc.numPages) onProgress?.(n, doc.numPages);
    }
    await doc.destroy();
    return out;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 산출내역서(xls/xlsx)의 '내역서' 시트 행(없으면 이름에 '내역'이 든 시트, 그것도 없으면 첫 시트). */
export async function accBoqSheet(accProjectId: string, accItemId: string): Promise<unknown[][]> {
  const url = await accFileBlobUrl(accProjectId, accItemId);
  try {
    const XLSX = await import('xlsx');
    const wb = XLSX.read(await (await fetch(url)).arrayBuffer(), { type: 'array' });
    const ws = wb.Sheets['내역서'] ?? wb.Sheets[wb.SheetNames.find(n => /내역/.test(n)) ?? wb.SheetNames[0]];
    return XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, blankrows: false });
  } finally {
    URL.revokeObjectURL(url);
  }
}
