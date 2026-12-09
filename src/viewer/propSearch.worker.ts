/// <reference lib="webworker" />
// Property-value search off the main thread: loads every property shard once (≈8 MB for 250k objects),
// then answers searches from the in-memory index (src/viewer/PropSearchIndex.ts). Shards come from this browser's
// cache when the property panel already stored them, and what is downloaded here is stored for it.
import { PropSearchIndex, type Shard } from './PropSearchIndex';
import { propsKey } from './propsCache';

/**
 * 'search': objects whose properties match `query`; 'external': the objects of the external ids in `ids`;
 * 'levels': level / storey values with counts; 'level': the objects on level `query`;
 * 'lookup': for each exact "label value" of `entries`, its objects (4D/5D);
 * 'quantities': 물량(QTO) 칸 — 분류·구조물·공종·부위·재료와 체적·면적·길이(4D/5D 물량 탭).
 */
type Request = { type: 'search' | 'external' | 'levels' | 'level' | 'lookup' | 'quantities'; key: string; urls?: string[]; cacheName?: string | null; query?: string; ids?: string[]; entries?: string[]; seq: number };
let index: PropSearchIndex | null = null;
let indexKey = '';
let loading: Promise<void> | null = null;

/** A shard download: tried three times (network error, 5xx, or no answer in 30 s), else the search fails. */
async function download(url: string): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (r.status < 500 || attempt === 3) return r;
    } catch (err) { if (attempt === 3) throw err; }
    await new Promise(resolve => setTimeout(resolve, 500 * attempt));
  }
}

async function load(urls: string[], key: string, cacheName: string | null | undefined) {
  const cache = cacheName && typeof caches !== 'undefined' ? await caches.open(cacheName).catch(() => null) : null;
  const next = new PropSearchIndex();
  let done = 0, k = 0;
  const worker = async () => {
    for (let i = k++; i < urls.length; i = k++) {
      let r = cache ? await cache.match(propsKey(i)).catch(() => undefined) : undefined;
      if (!r) {
        r = await download(urls[i]);
        if (r.ok && cache) cache.put(propsKey(i), r.clone()).catch(() => {});
      }
      if (r.ok) next.addShard(await r.json() as Shard);
      else if (r.status !== 404) throw new Error(`HTTP ${r.status}`);
      done++;
      if (done % 10 === 0 || done === urls.length) postMessage({ type: 'progress', done, total: urls.length });
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker)); // on a failure the other loops finish their shards unused
  next.seal();
  index = next; indexKey = key;
}

self.onmessage = async (e: MessageEvent<Request>) => {
  const { type, key, urls, cacheName, query, ids, entries, seq } = e.data;
  try {
    if (indexKey !== key || !index) {
      if (!urls) { postMessage({ type: 'need-urls', seq }); return; }
      loading ??= load(urls, key, cacheName).finally(() => { loading = null; });
      await loading;
    }
    if (type === 'external') postMessage({ type: 'result', seq, found: index!.findExternal(ids ?? []), objects: index!.size });
    else if (type === 'levels') postMessage({ type: 'result', seq, levels: index!.levels(), objects: index!.size });
    else if (type === 'level') postMessage({ type: 'result', seq, ids: index!.levelObjects(query ?? ''), objects: index!.size });
    else if (type === 'lookup') postMessage({ type: 'result', seq, lookup: index!.lookup(entries ?? ids ?? []), objects: index!.size });
    else if (type === 'quantities') {
      const q = index!.quantities();
      postMessage({ type: 'result', seq, quantities: q, objects: index!.size },
        [q.ids.buffer, q.vol.buffer, q.area.buffer, q.len.buffer, ...Object.values(q.text).map(a => a.buffer)]);
    }
    else postMessage({ type: 'result', seq, ids: index!.search(query ?? ''), objects: index!.size });
  } catch (err) {
    postMessage({ type: 'error', seq, message: (err as Error).message });
  }
};
