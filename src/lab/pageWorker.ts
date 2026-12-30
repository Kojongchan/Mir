/// <reference lib="webworker" />
/**
 * 신엔진 시험(D41) — 쪽 받기·풀기·화면용으로 바꾸기(화면 스레드를 막지 않게 따로).
 *   { kind: 'init', tiles }                                    타일 이동·배율 표
 *   { id, url, key, low, pages: [{ q, off, len, base, tile }] }  한 파일에서 잇달아 있는 쪽들 → 쪽마다 { id, q, page, bytes, cached }, 끝에 { id, done }
 * 저장은 쪽마다 따로 한다 — 다음에 다른 묶음으로 받아도 그대로 쓰게.
 */
import { decodePage, type PackedPage } from './format';
import { cached, download, keep } from './pageCache';

export type WorkerPage = { q: number; off: number; len: number; base: number; tile: number };
export type WorkerJob = { id: number; url: string; key: string; low: boolean; pages: WorkerPage[] };
export type WorkerReply = { id: number; q?: number; page?: PackedPage; bytes?: number; cached?: boolean; done?: true; error?: string };

let tiles = new Float64Array(0);
const post = (m: WorkerReply, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

self.onmessage = async (e: MessageEvent) => {
  if (e.data.kind === 'init') { tiles = e.data.tiles; return; }
  const { id, url, key, low, pages } = e.data as WorkerJob;
  const send = async (p: WorkerPage, bytes: Uint8Array, hit: boolean) => {
    const page = await decodePage(bytes, { tiles, base: p.base, tile: p.tile });
    post({ id, q: p.q, page, bytes: hit ? 0 : p.len, cached: hit },
      [page.clusters.buffer, page.vertices.buffer, page.triangles.buffer, page.attrs.buffer, page.fine.buffer, page.finePage.buffer]);
  };
  try {
    const have = await Promise.all(pages.map((p) => cached(key, p.off, p.off + p.len - 1)));
    const missing = pages.filter((_, i) => !have[i]);
    for (let i = 0; i < pages.length; i++) { const b = have[i]; if (b) await send(pages[i], b, true); }
    if (missing.length) {
      const from = Math.min(...missing.map((p) => p.off)), to = Math.max(...missing.map((p) => p.off + p.len));
      const all = await download(url, from, to - 1, low);
      for (const p of missing) {
        const b = all.slice(p.off - from, p.off - from + p.len);
        void keep(b, key, p.off, p.off + p.len - 1);
        await send(p, b, false);
      }
    }
    post({ id, done: true });
  } catch (err) {
    post({ id, error: String(err) });
  }
};
