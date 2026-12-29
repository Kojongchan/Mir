import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { errMessage, readApiJson } from '../lib/errors';
import { ModelTree, type TreeData } from './ModelTree';
import type { ObjectProps } from '../components/model/PropertyPanel';
import { openPropsCache, propsCacheOf, propsKey } from './propsCache';
import type { QtyColumns } from './PropSearchIndex';
import { QuickFind, unpackCols, type QuickCols, type QuickFindFile } from './QuickIndex';

/** Model index from the cache state (`meta`): tree URL and property shards (scripts/build-meta-index.mjs). */
export type MetaInfo = { tree: string; shardSize: number; shardCount: number; objects?: number; alias?: string;
  /** 미리 만든 작은 색인(QuickIndex.ts) — 있으면 구조물 순 트리·물량·4D 연결이 속성 조각 전부를 기다리지 않는다. */
  quick?: { cols: string; find: string } };
type Pending = {
  type: 'search' | 'external' | 'levels' | 'level' | 'lookup' | 'quantities'; query: string; ids?: string[]; key: string; onProgress: (done: number, total: number) => void;
  resolve: (answer: Answer) => void; reject: (e: Error) => void;
};
type Shard = Record<string, ObjectProps>;
type Answer = { ids?: number[]; found?: Record<string, number[]>; levels?: { value: string; count: number }[]; lookup?: Record<string, number[]>; quantities?: QtyColumns };
type MetaState = {
  urn: string; shardSize: number; shardCount: number; cacheName: string | null;
  /** Parsed shards in memory (the most recent PARSED_KEPT), and shards known to be in the browser cache. */
  shards: Map<number, Promise<Shard>>; stored: Set<number>;
  cache: Promise<Cache | null>;
  urls: { at: number; list: Promise<string[]> } | null;
  prefetching: boolean;
  tree: ModelTree | null;
  quick: MetaInfo['quick'] | null; cols?: Promise<QtyColumns | null>; find?: Promise<QuickFind | null>;
};

const authHeaders = async () => {
  const { data } = await supabase.auth.getSession();
  return { authorization: `Bearer ${data.session?.access_token ?? ''}` };
};

/** Shard URLs are signed for an hour (api/aps-convert.ts); sign again 10 minutes before. */
const URLS_FOR_MS = 50 * 60_000;
const PARSED_KEPT = 48;
const PREFETCH_JOBS = 2;

/**
 * Model tree, per-object properties and property-value search (a worker loads every shard once) for the open model.
 * Properties come in shards of 1,024 objects. A click used to wait for one API call (sign) and one download per new
 * shard of the object and of each of its parents; now the shard URLs are signed once per hour, shards stay in this
 * browser across visits, and `prefetch` downloads the rest in the background once the 3D view has settled, so a
 * click finds its shards locally (≈8 MB compressed for a 250,000-object model).
 */
export function useModelIndex() {
  const [tree, setTree] = useState<ModelTree | null>(null);
  const [note, setNote] = useState('');
  const [fast, setFast] = useState(false);
  const metaRef = useRef<MetaState | null>(null);
  const searchRef = useRef<{ worker: Worker; seq: number; pending: Map<number, Pending> } | null>(null);
  useEffect(() => () => { searchRef.current?.worker.terminate(); searchRef.current = null; }, []);

  const reset = useCallback(() => { metaRef.current = null; setTree(null); setNote(''); setFast(false); }, []);

  const open = useCallback(async (urn: string, meta: MetaInfo | undefined) => {
    if (!meta) { setNote('이 모델은 아직 모델 트리·속성 색인이 없습니다.'); return; }
    const state: MetaState = { urn, shardSize: meta.shardSize, shardCount: meta.shardCount, cacheName: propsCacheOf(meta.tree)?.name ?? null,
      shards: new Map(), stored: new Set(),
      cache: openPropsCache(meta.tree), urls: null, prefetching: false, tree: null, quick: meta.quick ?? null };
    metaRef.current = state;
    setNote('모델 트리 불러오는 중…');
    try {
      const r = await fetch(meta.tree);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const next = new ModelTree(await r.json() as TreeData);
      if (metaRef.current !== state) return;
      state.tree = next;
      setTree(next); setFast(!!meta.quick); setNote('');
    } catch (e) { if (metaRef.current === state) setNote(`모델 트리를 불러오지 못했습니다: ${errMessage(e)}`); }
  }, []);

  /** 작은 색인 파일 하나(이 브라우저에 보관). 없거나 못 읽으면 null — 부르는 쪽이 속성 조각으로 간다. */
  const quickFile = useCallback(async <T,>(state: MetaState, name: 'cols' | 'find'): Promise<T | null> => {
    const url = state.quick?.[name];
    if (!url) return null;
    try {
      const cache = await state.cache, key = propsKey(name), hit = cache && await cache.match(key).catch(() => undefined);
      if (hit) return await hit.json() as T;
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      cache?.put(key, r.clone()).catch(() => { /* 저장 공간이 없으면 다음에도 받는다 */ });
      return await r.json() as T;
    } catch { return null; }
  }, []);
  const quickCols = useCallback((state: MetaState) => state.cols ??= quickFile<QuickCols>(state, 'cols').then((f) => f && unpackCols(f)).catch(() => null), [quickFile]);
  const quickFind = useCallback((state: MetaState) => state.find ??= quickFile<QuickFindFile>(state, 'find').then((f) => (f && state.tree ? new QuickFind(f, state.tree.parent) : null)).catch(() => null), [quickFile]);

  /** Every shard's signed URL (one API call per hour). */
  const shardUrls = useCallback((state: MetaState, renew = false): Promise<string[]> => {
    if (!renew && state.urls && Date.now() - state.urls.at < URLS_FOR_MS) return state.urls.list;
    const list = (async () => {
      const r = await fetch(`/api/aps-convert?urn=${encodeURIComponent(state.urn)}&metaShards=all`, { headers: await authHeaders() });
      const j = await readApiJson<{ urls?: string[]; error?: string }>(r);
      if (!r.ok || !j.urls) throw new Error(j.error ?? '속성 조회 실패');
      return j.urls;
    })();
    const entry = { at: Date.now(), list };
    state.urls = entry;
    list.catch(() => { if (state.urls === entry) state.urls = null; });
    return list;
  }, []);

  /** Shard k from this browser's cache, else downloaded (and kept). `parse` false: only make sure it is cached. */
  const fetchShard = useCallback(async (state: MetaState, k: number, parse: boolean, priority: RequestPriority): Promise<Shard | null> => {
    const cache = await state.cache;
    const hit = cache && await cache.match(propsKey(k)).catch(() => undefined);
    if (hit) { state.stored.add(k); return parse ? hit.json() as Promise<Shard> : null; }
    let res = await fetch((await shardUrls(state))[k], { priority });
    if (res.status === 403) res = await fetch((await shardUrls(state, true))[k], { priority }); // signature expired
    if (res.status === 404) return {};
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (cache) cache.put(propsKey(k), res.clone()).then(() => { state.stored.add(k); }, () => {});
    return parse ? res.json() as Promise<Shard> : null;
  }, [shardUrls]);

  const loadProps = useCallback(async (dbId: number): Promise<ObjectProps | null> => {
    const state = metaRef.current;
    if (!state) return null;
    const k = Math.floor(dbId / state.shardSize);
    if (k < 0 || k >= state.shardCount) return null;
    let shard = state.shards.get(k);
    if (shard) { state.shards.delete(k); state.shards.set(k, shard); } // most recent last
    else {
      shard = fetchShard(state, k, true, 'high').then(s => s ?? {});
      state.shards.set(k, shard);
      shard.catch(() => state.shards.delete(k));
      while (state.shards.size > PARSED_KEPT) state.shards.delete(state.shards.keys().next().value!);
    }
    return (await shard)[dbId] ?? null;
  }, [fetchShard]);

  /**
   * Download every shard not yet in this browser, in the background (two at a time, low priority), so clicks do not
   * wait. Call once the 3D view has settled; skipped when the browser asks to save data.
   */
  const prefetch = useCallback(async () => {
    const state = metaRef.current;
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
    if (!state || state.prefetching || saveData || !(await state.cache)) return;
    state.prefetching = true;
    let next = 0;
    await Promise.all(Array.from({ length: PREFETCH_JOBS }, async () => {
      for (let k = next++; k < state.shardCount; k = next++) {
        if (metaRef.current !== state) return; // another model opened
        if (state.stored.has(k)) continue;
        try { await fetchShard(state, k, false, 'low'); } catch { /* a click fetches it again */ }
      }
    }));
  }, [fetchShard]);

  /** One question to the search worker (it loads every property shard once per model). */
  const ask = useCallback((meta: MetaState, type: Pending['type'], query: string, ids: string[] | undefined,
    onProgress: (done: number, total: number) => void) => {
    let w = searchRef.current;
    if (!w) {
      const worker = new Worker(new URL('./propSearch.worker.ts', import.meta.url), { type: 'module' });
      const state: NonNullable<typeof searchRef.current> = { worker, seq: 0, pending: new Map() };
      worker.onmessage = async (e: MessageEvent<Answer & { type: string; seq?: number; done?: number; total?: number; message?: string }>) => {
        const msg = e.data;
        if (msg.type === 'progress') { for (const p of state.pending.values()) p.onProgress(msg.done ?? 0, msg.total ?? 0); return; }
        const p = msg.seq === undefined ? undefined : state.pending.get(msg.seq);
        if (!p) return;
        if (msg.type === 'need-urls') {
          // The shard URLs signed for the property panel, and its browser cache (the worker reads and fills it too).
          try {
            const meta = metaRef.current;
            if (!meta || meta.urn !== p.key) throw new Error('다른 모델이 열렸습니다.');
            await meta.cache; // generation checked before the worker uses the cache
            worker.postMessage({ type: p.type, key: p.key, urls: await shardUrls(meta), cacheName: meta.cacheName, query: p.query, ids: p.ids, seq: msg.seq });
          } catch (err) { state.pending.delete(msg.seq!); p.reject(err as Error); }
          return;
        }
        state.pending.delete(msg.seq!);
        if (msg.type === 'result') p.resolve({ ids: msg.ids, found: msg.found, levels: msg.levels, lookup: msg.lookup, quantities: msg.quantities });
        else p.reject(new Error(msg.message ?? '검색 실패'));
      };
      worker.onerror = e => {
        for (const p of state.pending.values()) p.reject(new Error(e.message || '검색 작업자 오류'));
        state.pending.clear();
      };
      searchRef.current = w = state;
    }
    const seq = ++w.seq;
    return new Promise<Answer>((resolve, reject) => {
      w!.pending.set(seq, { type, query, ids, key: meta.urn, onProgress, resolve, reject });
      w!.worker.postMessage({ type, key: meta.urn, query, ids, seq });
    });
  }, [shardUrls]);

  const searchValues = useCallback(async (query: string, onProgress: (done: number, total: number) => void) => {
    const meta = metaRef.current;
    if (!meta) return [] as number[];
    return (await ask(meta, 'search', query, undefined, onProgress)).ids ?? [];
  }, [ask]);

  /**
   * External id (issue / clash anchor: Revit UniqueId, IFC GlobalId) → object of the open model, for the ids found.
   * The first call loads every property shard in the search worker (≈8 MB, kept in this browser).
   */
  const findExternal = useCallback(async (ids: string[], accept: (id: number) => boolean = () => true): Promise<Map<string, number>> => {
    const meta = metaRef.current;
    if (!meta || !ids.length) return new Map();
    const found = (await quickFind(meta))?.external(ids) ?? (await ask(meta, 'external', '', ids, () => {})).found ?? {};
    if (metaRef.current !== meta) return new Map();
    // 같은 외부 ID 가 둘 이상(같은 모델이 두 번 붙음): 보이는 쪽(accept)을 고른다.
    const out = new Map<string, number>();
    for (const [x, list] of Object.entries(found)) { const pick = list.find(accept) ?? list[0]; if (pick !== undefined) out.set(x, pick); }
    return out;
  }, [ask, quickFind]);

  /** 층 필터: level / storey values of the open model with object counts (loads every shard once, in the worker). */
  const levels = useCallback(async (onProgress: (done: number, total: number) => void = () => {}) => {
    const meta = metaRef.current;
    if (!meta) return [] as { value: string; count: number }[];
    return (await ask(meta, 'levels', '', undefined, onProgress)).levels ?? [];
  }, [ask]);
  const levelObjects = useCallback(async (value: string) => {
    const meta = metaRef.current;
    if (!meta) return [] as number[];
    return (await ask(meta, 'level', value, undefined, () => {})).ids ?? [];
  }, [ask]);

  /** 4D/5D: for each exact "label value" (e.g. 'IfcGUID 1YtB3…'), the objects that have it (links made on another model). */
  const lookupValues = useCallback(async (entries: string[], onProgress: (done: number, total: number) => void = () => {}) => {
    const meta = metaRef.current;
    if (!meta || !entries.length) return {} as Record<string, number[]>;
    return (await quickFind(meta))?.lookup(entries) ?? (await ask(meta, 'lookup', '', entries, onProgress)).lookup ?? {};
  }, [ask, quickFind]);

  /** 물량(QTO): 요소 객체의 분류·구조물·공종·부위·재료·체적·면적·길이(모든 속성 조각을 작업자에서 한 번 읽음). */
  const quantities = useCallback(async (onProgress: (done: number, total: number) => void = () => {}): Promise<QtyColumns | null> => {
    const meta = metaRef.current;
    if (!meta) return null;
    const q = (await quickCols(meta)) ?? (await ask(meta, 'quantities', '', undefined, onProgress)).quantities ?? null;
    return metaRef.current === meta ? q : null;
  }, [ask, quickCols]);

  /** The external id of one object (from its property shard), or null. */
  const externalOf = useCallback(async (dbId: number): Promise<string | null> => {
    const meta = metaRef.current;
    return (meta && (await quickFind(meta))?.externalOf(dbId)) ?? (await loadProps(dbId))?.x ?? null;
  }, [loadProps, quickFind]);

  return { tree, note, fast, open, reset, loadProps, searchValues, lookupValues, prefetch, findExternal, externalOf, levels, levelObjects, quantities };
}
