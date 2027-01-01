import type { SheetReader, SheetRows, SheetWant } from './readSheets.js';

/** 사무용 PC 에서 수십 MB 내역서도 이 안에 끝난다 — 넘으면 비정상 파일로 본다. */
const LIMIT_MS = 120_000;

export type WorkerReply = { sheets: SheetRows[] } | { problem: string };

/** 브라우저: 파일 하나에 작업자 하나 — 읽고 나면 버린다. 작업자 파일 자체를 못 받으면 fallback. */
export function readInWorker(bytes: Uint8Array, want: SheetWant, fallback: SheetReader): Promise<SheetRows[]> {
  return new Promise((resolve, reject) => {
    let w: Worker;
    try { w = new Worker(new URL('./sheet.worker.ts', import.meta.url), { type: 'module' }); } catch { resolve(fallback(bytes, want)); return; }
    const end = (then: () => void) => { window.clearTimeout(timer); w.terminate(); then(); };
    const timer = window.setTimeout(() => end(() => reject(new Error('엑셀 파일을 읽는 데 2분이 넘어 중단했습니다. 파일이 손상되었거나 너무 큽니다.'))), LIMIT_MS);
    w.onmessage = (e: MessageEvent<WorkerReply>) => end(() => ('sheets' in e.data ? resolve(e.data.sheets) : reject(new Error(e.data.problem))));
    w.onerror = (e) => { e.preventDefault(); end(() => resolve(fallback(bytes, want))); };
    w.postMessage({ bytes, want });
  });
}
