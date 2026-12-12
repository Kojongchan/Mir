/// <reference lib="webworker" />
/**
 * 신엔진 시험(D41) — 페이지 받기·풀기(화면 스레드를 막지 않게 따로). 한 번 받은 페이지는 이 브라우저의 저장소에 둔다.
 *   { id, url, start, end, key }        → { id, pages: [DecodedPage], bytes }   (파일의 한 구간 = 페이지 하나)
 *   { id, url, ranges: [[start, end]], key } → 파일 전체를 받아 여러 페이지로(처음 여는 roots.bin)
 */
import { decodePage, type DecodedPage } from './format';

// 저장소 이름(형식이 바뀌면 숫자를 올린다). v1 은 구간을 주소의 # 뒤에 붙였는데, 저장소는 # 뒤를 무시해
// 같은 파일의 다른 페이지가 먼저 받은 페이지로 바뀌어 나왔다 → 구간을 경로에 넣는다.
const CACHE = 'mir-lab-pages-v2';
let cleaned = false;

async function bytesOf(url: string, key: string, start?: number, end?: number): Promise<Uint8Array> {
  // 예전 형식 저장소는 지운다(한 번만, 실패해도 무시).
  if (!cleaned) { cleaned = true; try { void caches.delete('mir-lab-pages-v1').catch(() => {}); } catch { /* 저장소 없음 */ } }
  let cache: Cache | null;
  try { cache = await caches.open(CACHE); } catch { cache = null; }
  const id = `https://lab.invalid/${key}${start !== undefined ? `/@${start}-${end}` : ''}`;
  const hit = cache ? await cache.match(id).catch(() => undefined) : undefined;
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url, start !== undefined ? { headers: { Range: `bytes=${start}-${end}` } } : undefined);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  let buf = new Uint8Array(await res.arrayBuffer());
  if (res.status === 200 && start !== undefined && end !== undefined && buf.length > end - start + 1) buf = buf.slice(start, end + 1);
  if (cache) cache.put(id, new Response(buf.slice())).catch(() => {});
  return buf;
}

self.onmessage = async (e: MessageEvent) => {
  const { id, url, start, end, ranges, key } = e.data as { id: number; url: string; start?: number; end?: number; ranges?: [number, number][]; key: string };
  try {
    const buf = await bytesOf(url, key, start, end);
    const pages: DecodedPage[] = [];
    if (ranges) for (const [s, t] of ranges) pages.push(await decodePage(buf.subarray(s, t + 1)));
    else pages.push(await decodePage(buf));
    const transfer: Transferable[] = [];
    for (const p of pages) transfer.push(p.clusters.buffer, p.vertices.buffer, p.triangles.buffer);
    (self as unknown as Worker).postMessage({ id, pages, bytes: buf.length }, transfer);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: String(err) });
  }
};
