/**
 * The 통합모델 made ready while the user is elsewhere in the project (user 12-10: on a site PC the first 3D screen —
 * the 「통합모델을 여는 중」 box — stayed ≈11 s, ≈3 s after visiting another menu and coming back). Measured with the CPU
 * four times slower: the 3D page's code ≈3 s, the server signing the tile list ≈5 s, the first tiles ≈2.5 s. When the
 * browser is idle on a project page, those are fetched now — the page's code, the model's signed tile list (kept as
 * the page keeps it, signedTiles.ts), tileset.json and the coarsest tiles into the tile cache — so the first open is
 * like the second. Not on phones and tablets or with data saving on; once per project in a tab.
 */
import { supabase } from '../lib/supabase';
import { getProjectAcc, getProjectViewer } from '../lib/api';
import { readSignedTiles, saveSignedTiles, shareSignedTiles, svfTilesChoice, type SignedTiles } from './signedTiles';
import { runOf, tileCachePlugin } from './tileCache';
import { firstFiles } from './prefetch';

const phoneOrTablet = () => {
  const ua = navigator.userAgent;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (/Macintosh/.test(ua) && (navigator.maxTouchPoints ?? 0) > 1);
};
const saveData = () => !!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;

/** Fetch what the project's 통합모델 opens with, in the background (see above). Safe to call on every project page. */
export function warmProjectModel(projectId: string): void {
  if (!projectId || typeof window === 'undefined' || typeof caches === 'undefined' || phoneOrTablet() || saveData()) return;
  const flag = `mir.viewer2.warm:${projectId}`;
  try { if (sessionStorage.getItem(flag)) return; sessionStorage.setItem(flag, '1'); } catch { return; }
  const idle = (fn: () => void) => (typeof window.requestIdleCallback === 'function'
    ? window.requestIdleCallback(fn, { timeout: 4000 }) : setTimeout(fn, 2000));
  idle(() => { void warm(projectId).catch(() => { /* the page loads it itself */ }); });
}

async function warm(projectId: string): Promise<void> {
  // The 3D page opens the model itself: nothing to get ready there.
  if (/\/(model|4d5d|clash)(\/|$)/.test(window.location.pathname)) return;
  if ((await getProjectViewer(projectId)) === 'aps') return;
  void import('../pages/ThreeDTest2'); // the page's code (three.js, the tiles renderer), fetched and compiled now
  const acc = await getProjectAcc(projectId);
  let urn: string | null = null;
  try { urn = localStorage.getItem(`mir.viewer2.lastOpened:${projectId}:model`); } catch { /* storage off */ }
  urn ||= acc.acc_default_urn;
  if (!urn || !acc.acc_project_id) return;
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) return;
  const tilesQuery = `tiles3d=1&variant=${svfTilesChoice()}`;
  const scope = `${data.session?.user.id ?? ''}|${tilesQuery}|${urn}`;
  let kept: SignedTiles | null = await readSignedTiles(scope);
  if (!kept || kept.expiresAt - Date.now() < 30 * 60_000) {
    const project = acc.acc_project_id;
    // Shared with the 3D page: opened meanwhile, it waits for this answer instead of signing the list again.
    kept = await shareSignedTiles(scope, (async () => {
      const r = await fetch(`/api/aps-convert?urn=${encodeURIComponent(urn)}&${tilesQuery}&project=${encodeURIComponent(project)}`,
        { headers: { authorization: `Bearer ${token}` } });
      if (!r.ok) return null;
      const tiles = await r.json() as { run?: string; builtAt?: string; urls?: Record<string, string>; expiresIn?: number; meta?: SignedTiles['meta'] };
      if (!tiles.urls?.['tileset.json'] || !tiles.meta) return null;
      const list: SignedTiles = { run: tiles.run, builtAt: tiles.builtAt, urls: tiles.urls, meta: tiles.meta,
        expiresAt: Date.now() + (tiles.expiresIn ?? 14400) * 1000, fetchedAt: Date.now() };
      await saveSignedTiles(scope, list);
      return list;
    })());
    if (!kept) return;
  }
  const urls = kept.urls, run = runOf(urls['tileset.json']);
  if (!run) return;
  // The viewer's own cache (same keys): tileset.json from it when there, else fetched and kept.
  const cache = tileCachePlugin(run.model, run.run, urls, url => (url === urls['tileset.json'] ? 'tileset.json' : null));
  const tileset = await (await cache.fetchData(urls['tileset.json'])).json().catch(() => null) as Parameters<typeof firstFiles>[0];
  for (const path of firstFiles(tileset)) if (urls[path] && !(await cache.has(path))) await cache.store(path, urls[path]);
}
