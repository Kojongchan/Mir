import type { MetaInfo } from '../viewer/useModelIndex';

/**
 * A tileset's signed file list (the tiles3d answer of /api/aps-convert) kept in this browser per user, viewer and
 * model, so the model opens again within the URLs' validity (9 h, a working day — user decision) without waiting for
 * the server: signing the 3,682 files took 2.8–6.5 s of every open. The page fetches a fresh list behind it (a newer
 * build replaces the view). Cleared on sign-out; the URLs themselves stop working when they expire.
 */
export type SignedTiles = {
  run?: string; builtAt?: string; urls: Record<string, string>; meta?: MetaInfo;
  /** ms since 1970 when the URLs stop working. */
  expiresAt: number;
  /** ms since 1970 when the server signed this list (older entries have none). */
  fetchedAt?: number;
};

/**
 * Lists being fetched now, by scope: the warm-up on the project page and the 3D page ask for the same list when
 * 통합모델 is opened a few seconds after the project page — the page waits for that answer instead of a second
 * signing round (≈ 1 s).
 */
const pending = new Map<string, Promise<SignedTiles | null>>();

/** Registers a list fetch for `scope` while it runs; returns the same promise. */
export function shareSignedTiles(scope: string, fetching: Promise<SignedTiles | null>): Promise<SignedTiles | null> {
  pending.set(scope, fetching);
  void fetching.catch(() => null).finally(() => { if (pending.get(scope) === fetching) pending.delete(scope); });
  return fetching;
}

/** The list for `scope` that is being fetched now, if any (null when it fails). */
export function pendingSignedTiles(scope: string): Promise<SignedTiles | null> | null {
  const p = pending.get(scope);
  return p ? p.catch(() => null) : null;
}

const CACHE = 'mir-signed-tiles';
const keyOf = (scope: string) => `https://signed-tiles.mir.invalid/${encodeURIComponent(scope)}`;

export async function readSignedTiles(scope: string): Promise<SignedTiles | null> {
  try {
    if (typeof caches === 'undefined') return null;
    const hit = await (await caches.open(CACHE)).match(keyOf(scope));
    const value = hit ? ((await hit.json()) as SignedTiles) : null;
    return value && typeof value.expiresAt === 'number' && value.urls?.['tileset.json'] ? value : null;
  } catch { return null; } // storage blocked (private mode), or a damaged entry
}

export async function saveSignedTiles(scope: string, value: SignedTiles): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    await (await caches.open(CACHE)).put(keyOf(scope), new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } }));
  } catch { /* quota or private mode: the next open waits for the server */ }
}

export async function clearSignedTiles(): Promise<void> {
  try { if (typeof caches !== 'undefined') await caches.delete(CACHE); } catch { /* nothing kept */ }
}

/**
 * Which tiles the precise screens (통합모델·4D/5D) open: the lightened ones (tiles3d-lite — the same shape with fewer
 * triangles; the server answers with the svf tileset where a model has none), unless this browser chose the svf ones
 * for comparison (?tiles=svf on the model page).
 */
export function svfTilesChoice(): 'lite' | 'svf' {
  try { return localStorage.getItem('mir.viewer2.tiles') === 'svf' ? 'svf' : 'lite'; } catch { return 'lite'; }
}
