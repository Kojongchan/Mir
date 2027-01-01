/**
 * 신엔진 시험(D41) — 한 번 받은 파일 조각을 이 브라우저의 저장소에 둔다(다음에 열 때 다시 받지 않게). 작업자와 화면 양쪽에서 쓴다.
 * 이름은 파일의 내용 해시로 짓는다(LabOptions.cacheKeyOf) → 데이터를 다시 만들어도 안 바뀐 파일은 그대로 쓴다.
 */
// 저장소 이름(형식이 바뀌면 숫자를 올린다). v1 은 구간을 주소의 # 뒤에 붙였는데, 저장소는 # 뒤를 무시해
// 같은 파일의 다른 페이지가 먼저 받은 페이지로 바뀌어 나왔다 → 구간을 경로에 넣는다.
const CACHE = 'mir-lab-pages-v2';
let opened: Promise<Cache | null> | null = null;
function store(): Promise<Cache | null> {
  opened ??= (async () => {
    try { void caches.delete('mir-lab-pages-v1').catch(() => {}); return await caches.open(CACHE); } catch { return null; } // 저장소를 못 쓰는 브라우저(사생활 보호 등)
  })();
  return opened;
}
const nameOf = (key: string, start?: number, end?: number) => `https://lab.invalid/${key}${start !== undefined ? `/@${start}-${end}` : ''}`;

export async function cached(key: string, start?: number, end?: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const hit = await (await store())?.match(nameOf(key, start, end)).catch(() => undefined);
  return hit ? new Uint8Array(await hit.arrayBuffer()) : null;
}
export async function keep(bytes: Uint8Array<ArrayBuffer>, key: string, start?: number, end?: number): Promise<void> {
  try { await (await store())?.put(nameOf(key, start, end), new Response(bytes.slice())); } catch { /* 자리가 없으면 이번만 쓰고 만다 */ }
}

/** 파일의 한 구간(또는 전체) — 저장된 것이 있으면 그것, 없으면 받아서 저장. */
export async function bytesOf(url: string, key: string, start?: number, end?: number, low = false): Promise<Uint8Array<ArrayBuffer>> {
  return (await cached(key, start, end)) ?? (await (async () => { const b = await download(url, start, end, low); void keep(b, key, start, end); return b; })());
}
export async function download(url: string, start?: number, end?: number, low = false): Promise<Uint8Array<ArrayBuffer>> {
  const init: RequestInit & { priority?: 'high' | 'low' | 'auto' } = { priority: low ? 'low' : 'high' };
  if (start !== undefined) init.headers = { Range: `bytes=${start}-${end}` };
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  // 구간을 무시하고 전체를 준 서버
  return res.status === 200 && start !== undefined && end !== undefined && buf.length > end - start + 1 ? buf.slice(start, end + 1) : buf;
}

/** 예전 데이터의 조각 지우기: 이름이 stale 중 하나로 시작하는 것만(다른 현장 것은 건드리지 않는다). */
export async function sweep(stale: readonly string[]): Promise<number> {
  const c = await store();
  if (!c || !stale.length) return 0;
  const old = new Set(stale.map((k) => nameOf(k)));
  let n = 0;
  for (const r of await c.keys()) {
    const u = r.url, cut = u.indexOf('/@');
    if (old.has(cut < 0 ? u : u.slice(0, cut))) { await c.delete(r).catch(() => false); n++; }
  }
  return n;
}

/** 이 현장의 데이터를 다시 만들었으면(이름 = 내용 해시) 이제 안 쓰는 파일의 조각을 지운다 — 저장소가 예전 데이터로 차지 않게. */
export async function dropOld(project: string, names: readonly string[]): Promise<number> {
  const at = `mir.lab.files:${project}`;
  try {
    const now = new Set(names), before = JSON.parse(localStorage.getItem(at) ?? '[]') as string[];
    localStorage.setItem(at, JSON.stringify(names));
    return await sweep(before.filter((n) => !now.has(n)));
  } catch { return 0; } // 저장소를 못 쓰는 브라우저
}
