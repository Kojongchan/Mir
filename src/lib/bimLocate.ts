/**
 * 글(작업·위험 내용)에 적힌 위치 → BIM 속성으로 그 구간의 부재 (D44 깊은 연계 — 모델 전체가 아니라 그 구간만).
 *
 * 모델 속성(철도공단 BIM 표준 분류)을 쓴다:
 *   A3_Level5 구조물(연제교(상선)·용와터널·토공1구간…) › Level6 부위(상부공·하부공·본선터널·환기구 #15…)
 *   › Level7 구간(P3·A1·「NATM 단선(상) 1구간(41km608~41km708)…」) › Level8 세부(코핑 P3·교량받침…), A1_객체명칭(상선_거더_S04…).
 * 글에서 교각·교대·경간 번호(P3~P5·A1·S4), 측점(41km600·42+400~500), n구간, #번호, 상선·하선, 부재 낱말(코핑·거더…)과
 * 구조물·구간 이름 낱말을 찾아 맞는 묶음을 고른다. 순수 함수(브라우저·노드 테스트 공용).
 */

/** 물량 칸(QtyColumns)의 위치 관련 칸 — 문자열 칸은 strings 번호(-1 = 없음). */
export interface LocColumns {
  ids: ArrayLike<number>;
  text: { lv5: ArrayLike<number>; lv6: ArrayLike<number>; lv7: ArrayLike<number>; lv8: ArrayLike<number>; a1?: ArrayLike<number>; cat: ArrayLike<number>; fam: ArrayLike<number>; type: ArrayLike<number> };
  strings: readonly string[];
}

export interface LocGroup {
  lv5: string; lv6: string; lv7: string; lv8: string; a1: string;
  /** 구조물 이름(괄호 뺌, 띄어쓰기 없앰) — 연제교(상선) → 연제교. */
  base: string;
  /** 상선 '상' · 하선 '하' · 모름 ''. */
  side: '' | '상' | '하';
  /** 교각·교대·경간·#번호(P3·A1·S4·#15). */
  codes: string[];
  /** 측점 구간(m) — 41km608~41km708 → [41608, 41708]. */
  sta: [number, number] | null;
  /** 「n구간」 번호(Level7). */
  sec: number | null;
  /** 부재 낱말을 찾는 글(Level6~A1·유형·패밀리·범주, 소문자·띄어쓰기 없음). */
  hay: string;
  /** 이름 낱말(구조물·구간·세부 이름을 나눈 것) — 글과 맞춰 본다. */
  tokens: string[];
  ids: number[];
}
export interface LocIndex { groups: LocGroup[]; idf: Map<string, number> }

const squash = (s: string) => s.normalize('NFKC').replace(/[∼〜～]/g, '~').replace(/[‐‑‒–—―]/g, '-').replace(/\s+/g, '').toLowerCase();
const tidy = (s: string) => s.normalize('NFKC').replace(/[∼〜～]/g, '~').replace(/[‐‑‒–—―]/g, '-');

/** 교각·교대·경간·#번호 — 「P01」→P1. 글자 바로 뒤(PT-4·PA1-1·WPC)는 번호가 아니다. */
export function codesIn(s: string): string[] {
  const out = new Set<string>();
  const t = tidy(s).replace(/([PASpas])\s+(\d)/g, '$1$2');
  for (const m of t.matchAll(/(?<![A-Za-z0-9])([PASpas])0*(\d{1,3})(?!\d)/g)) out.add(`${m[1].toUpperCase()}${Number(m[2])}`);
  for (const m of t.matchAll(/#\s*0*(\d{1,3})(?!\d)/g)) out.add(`#${Number(m[1])}`);
  return [...out];
}

/** 측점 → m. 41km608 · 41k608 · 41+608 · STA.41+608. */
const STA_RE = /(?:sta\.?\s*)?(\d{1,3})\s*(?:km|k|\+)\s*(\d{1,3}(?:\.\d+)?)(?![\d.])/gi;
/** 글의 측점 구간들(m). 하나만 있으면 ±20 m. 「42+400~500」처럼 뒤가 m 만이면 같은 km(작으면 다음 km). */
export function stationsIn(s: string): [number, number][] {
  const t = tidy(s);
  const hits: { at: number; end: number; km: number; m: number }[] = [];
  for (const m of t.matchAll(STA_RE)) {
    const km = Number(m[1]), mm = Number(m[2]);
    // 「600m/2,202m」·「L=100m」 같은 길이는 측점이 아니다(km·k·+ 가 있어야 하고 m 은 1000 미만).
    if (mm >= 1000) continue;
    hits.push({ at: m.index ?? 0, end: (m.index ?? 0) + m[0].length, km, m: mm });
  }
  const out: [number, number][] = [];
  for (let i = 0; i < hits.length; i++) {
    const a = hits[i], va = a.km * 1000 + a.m;
    const rest = t.slice(a.end);
    const b = hits[i + 1];
    if (b && /^\s*[~-]\s*$/.test(t.slice(a.end, b.at))) {
      const vb = b.km * 1000 + b.m;
      out.push([Math.min(va, vb), Math.max(va, vb)]); i++; continue;
    }
    const bare = /^\s*~\s*(\d{1,3}(?:\.\d+)?)(?![\d.]|\s*(?:km|k|\+|m\b))/i.exec(rest);
    if (bare) {
      const m2 = Number(bare[1]);
      const vb = (m2 < a.m ? a.km + 1 : a.km) * 1000 + m2;
      out.push([Math.min(va, vb), Math.max(va, vb)]); continue;
    }
    out.push([va - 20, va + 20]);
  }
  return out;
}

/** 묶음(Level7)의 측점 구간 — 「(41km608~41km708)」. */
function stationOf(lv7: string): [number, number] | null {
  const r = stationsIn(lv7).filter(([a, b]) => b - a > 40 || /~/.test(lv7));
  if (!r.length) return null;
  return [Math.min(...r.map(x => x[0])), Math.max(...r.map(x => x[1]))];
}

const sideOf = (...xs: string[]): '' | '상' | '하' => {
  const t = xs.join(' ');
  if (/상선|상행|\(상\)/.test(t)) return '상';
  if (/하선|하행|\(하\)/.test(t)) return '하';
  return '';
};

/** 이름 낱말로 쓰지 않는 것(너무 흔하거나 다른 칸이 맡는 것). */
// 상선·하선은 side 가, TBM 은 「Tool Box Meeting」과 헷갈려서 뺀다.
const STOP = new Set(['구간', '공사', '노반', '본선', '부대공', '상부공', '하부공', '공', '및', 'natm', 'tbm', 'l', 'm', '굴착및보조공법', '구조물', '시공', '상선', '하선', '상행', '하행', '상', '하']);
/** 이름 낱말로 쓸 만한가 — 번호(P3·#5)·숫자·길이·n구간은 다른 칸이 맡는다. */
const wordOk = (t: string) => t.length >= 2 && t.length <= 24 && !STOP.has(t) && !/^[\d.,~+-]+(m|km)?$/.test(t)
  && !/^[pas]\d+$/.test(t) && !/^#\d+$/.test(t) && !/^\d+구간$/.test(t);
function tokensOf(...xs: string[]): string[] {
  const out = new Set<string>();
  for (const x of xs) {
    if (!x) continue;
    const whole = squash(x).replace(/\(.*?\)/g, '');
    if (wordOk(whole)) out.add(whole);
    for (const p of tidy(x).split(/[\s_/(),·=]+/)) { const t = squash(p); if (wordOk(t)) out.add(t); }
  }
  return [...out];
}

/** 물량 칸 → 위치 묶음(같은 구조물·부위·구간·세부·객체명칭). */
export function buildLocIndex(c: LocColumns): LocIndex {
  const S = (k: ArrayLike<number> | undefined, i: number) => { const n = k ? k[i] : -1; return n >= 0 ? (c.strings[n] ?? '') : ''; };
  const map = new Map<string, LocGroup>();
  for (let i = 0; i < c.ids.length; i++) {
    const lv5 = S(c.text.lv5, i);
    if (!lv5) continue;
    const lv6 = S(c.text.lv6, i), lv7 = S(c.text.lv7, i), lv8 = S(c.text.lv8, i), a1 = S(c.text.a1, i);
    const key = `${lv5}\u0001${lv6}\u0001${lv7}\u0001${lv8}\u0001${a1}`;
    let g = map.get(key);
    if (!g) {
      const secM = /(\d{1,3})\s*구간/.exec(lv7);
      g = {
        lv5, lv6, lv7, lv8, a1,
        base: squash(lv5.replace(/\(.*?\)/g, '')),
        side: sideOf(lv5, lv7, a1),
        codes: [...new Set([...codesIn(lv7), ...codesIn(lv8), ...codesIn(a1), ...codesIn(lv6)])],
        sta: stationOf(lv7),
        sec: secM ? Number(secM[1]) : null,
        hay: squash([lv6, lv7, lv8, a1, S(c.text.type, i), S(c.text.fam, i), S(c.text.cat, i)].join(' ')),
        tokens: tokensOf(lv5, lv6, lv7, lv8, a1),
        ids: [],
      };
      map.set(key, g);
    }
    g.ids.push(c.ids[i]);
  }
  const groups = [...map.values()];
  // 낱말 무게: 드문 낱말일수록 크다(묶음 수 기준).
  const df = new Map<string, number>();
  for (const g of groups) for (const t of g.tokens) df.set(t, (df.get(t) ?? 0) + 1);
  const idf = new Map<string, number>();
  for (const [t, n] of df) idf.set(t, Math.log(1 + groups.length / n));
  return { groups, idf };
}

/** 부재 낱말 — 글의 낱말 → 묶음 글(hay)에서 찾을 모양. */
export const MEMBERS: readonly { word: string; q: RegExp; hay: RegExp; deck?: boolean }[] = [
  { word: '코핑', q: /코핑/, hay: /코핑/ },
  { word: '교각', q: /교각|기둥/, hay: /교각/ },
  { word: '기초', q: /기초|푸팅|확대기초/, hay: /기초|푸팅/ },
  { word: '말뚝', q: /말뚝|파일|pile|천공/i, hay: /말뚝|pile/i },
  { word: '교대', q: /교대/, hay: /교대/ },
  { word: '거더', q: /거더|wpc|psc|강박스|가로보/i, hay: /거더|wpc|psc|가로보/i, deck: true },
  { word: '슬래브', q: /슬래브|상판|바닥판/, hay: /슬래브|상판|바닥판/, deck: true },
  { word: '받침', q: /받침|교좌|베어링/, hay: /받침|교좌/, deck: true },
  { word: '방호벽', q: /방호벽|난간|공동구/, hay: /방호벽|공동구/, deck: true },
  { word: '라이닝', q: /라이닝/, hay: /라이닝|마감벽/ },
  { word: '록볼트', q: /록볼트|락볼트/, hay: /록볼트/ },
  { word: '강지보', q: /강지보/, hay: /강지보/ },
  { word: '훠폴링', q: /훠폴링|포어폴링|훠어폴링/, hay: /훠폴링/ },
  { word: '그라우팅', q: /그라우팅/, hay: /그라우팅/ },
  { word: '인버트', q: /인버트/, hay: /인버트/ },
  { word: '방수', q: /방수|배수/, hay: /방수|배수/ },
  { word: '굴착', q: /굴착|막장|발파|숏크리트/, hay: /굴착/ },
];

export interface LocQuery {
  codes: string[]; stations: [number, number][]; secs: number[]; side: '' | '상' | '하';
  members: string[]; deck: boolean; text: string;
}

/** 교각 번호 구간 펼치기: P3~P5 · P3~5 · 교각 3~5 · 3~5번 교각 · 제4경간. */
export function parseLocation(text: string): LocQuery {
  const t = tidy(text);
  const codes = new Set(codesIn(t));
  const range = (L: string, a: number, b: number) => { if (b >= a && b - a <= 60) for (let k = a; k <= b; k++) codes.add(`${L}${k}`); };
  for (const m of t.matchAll(/(?<![A-Za-z0-9])([PASpas])\s*0*(\d{1,3})\s*(?:~|-|부터|에서)\s*([PASpas])?\s*0*(\d{1,3})(?!\d)/g)) {
    const L = m[1].toUpperCase();
    if (m[3] && m[3].toUpperCase() !== L) continue;
    range(L, Number(m[2]), Number(m[4]));
  }
  for (const m of t.matchAll(/교각\s*0*(\d{1,3})\s*번?\s*(?:[~-]\s*0*(\d{1,3}))?/g)) range('P', Number(m[1]), Number(m[2] ?? m[1]));
  for (const m of t.matchAll(/0*(\d{1,3})\s*(?:[~-]\s*0*(\d{1,3}))?\s*번\s*교각/g)) range('P', Number(m[1]), Number(m[2] ?? m[1]));
  for (const m of t.matchAll(/교대\s*([12])(?!\d)/g)) codes.add(`A${m[1]}`);
  for (const m of t.matchAll(/(?:제\s*)?0*(\d{1,3})\s*경간/g)) codes.add(`S${Number(m[1])}`);
  const secs = [...t.matchAll(/(\d{1,3})\s*구간/g)].map(m => Number(m[1]));
  const members = MEMBERS.filter(x => x.q.test(t));
  return {
    codes: [...codes], stations: stationsIn(t), secs, side: sideOf(t),
    members: members.map(x => x.word), deck: members.some(x => x.deck) || /상부/.test(t), text: squash(t),
  };
}

export interface LocResult {
  /** 고른 작업 부재(dbId). */
  ids: number[];
  /** 사람이 읽는 위치 — 「연제교(상선) · 하부공 P3~P5 · 코핑」. */
  place: string;
  /** 글에서 찾은 위치 낱말. */
  found: string[];
  /** 구간 없이 구조물·부위 이름만 맞음(넓다). */
  broad: boolean;
  /** 다른 후보(상선만·하선만·다른 구조물). */
  alts: { label: string; ids: number[] }[];
  /** 교각 번호로 찾았을 때 그 구조물의 상부(거더·슬래브…) — 교각 사이만 공간으로 골라 보여 준다. */
  deck: { ids: number[]; want: boolean; piers: Record<string, number[]> } | null;
  /** 터널·갱(땅속) — 지형을 끄고 잘라서 안을 보인다. */
  underground: boolean;
  /** 같은 번호의 쌍둥이 구조물(상선을 찾았으면 하선 P3~P5) — 앞을 가리지 않게 그 반대쪽에서 본다. */
  twin: number[];
  /** 'links' = 공정(4D) 작업에 연결된 부재로 찾음(글이 아니라). */
  via?: 'links';
}

/** 번호 목록 → 「P3~P5·A1」. */
export function compactCodes(codes: readonly string[]): string {
  const by = new Map<string, number[]>();
  for (const c of codes) { const m = /^([A-Z#])(\d+)$/.exec(c); if (!m) continue; (by.get(m[1]) ?? by.set(m[1], []).get(m[1])!).push(Number(m[2])); }
  const parts: string[] = [];
  for (const L of ['P', 'A', 'S', '#']) {
    const ns = [...new Set(by.get(L) ?? [])].sort((a, b) => a - b);
    for (let i = 0; i < ns.length;) {
      let j = i;
      while (j + 1 < ns.length && ns[j + 1] === ns[j] + 1) j++;
      parts.push(j > i ? `${L}${ns[i]}~${L}${ns[j]}` : `${L}${ns[i]}`);
      i = j + 1;
    }
  }
  return parts.join('·');
}

const UNDER = /터널|갱|수직구|환기구|집수정/;

/**
 * 글 → 위치. 번호(P·A·S·#)·측점·n구간이 있으면 그것으로, 없으면 구간·세부 이름 낱말로, 그것도 없으면 구조물 이름만(broad).
 * `extra`(위험·수칙처럼 위치가 있을 수도 있는 글)는 번호·측점·구간·구조물 이름에만 쓰고, 부재 낱말·좁히기에는 쓰지 않는다
 * (「코핑 단부 안전난간 설치」의 「난간」이 방호벽 작업으로 잡히지 않게). 아무것도 못 찾으면 null.
 */
export function resolveLocation(index: LocIndex, text: string, extra = ''): LocResult | null {
  const prim = parseLocation(text);
  const all = extra.trim() ? parseLocation(`${text}\n${extra}`) : prim;
  const q: LocQuery = { ...all, members: prim.members, deck: prim.deck };
  const groups = index.groups;
  // 1) 구조물: 이름이 글에 있는 것(연제천처럼 줄기만 있으면 그 줄기의 구조물 모두).
  const bases = [...new Set(groups.map(g => g.base))];
  let structs = bases.filter(b => b.length >= 2 && q.text.includes(b));
  if (!structs.length) structs = bases.filter(b => { const stem = b.replace(/\d*(교|터널|구간)$/, ''); return stem.length >= 2 && q.text.includes(stem); });
  if (!structs.length && /터널|갱|막장/.test(q.text)) structs = bases.filter(b => /터널/.test(b));
  if (!structs.length && /교량|다리/.test(q.text)) structs = bases.filter(b => /교$/.test(b));
  const inStruct = (g: LocGroup) => !structs.length || structs.includes(g.base);
  const sideOk = (g: LocGroup) => !q.side || !g.side || g.side === q.side;
  const found: string[] = [];
  if (structs.length) found.push(...structs);
  if (q.side) found.push(q.side === '상' ? '상선' : '하선');

  let pick: LocGroup[] = [];
  let broad = false;
  const codeSet = new Set(q.codes);
  if (codeSet.size) {
    pick = groups.filter(g => inStruct(g) && sideOk(g) && g.codes.some(c => codeSet.has(c)));
    if (pick.length) found.push(compactCodes(q.codes));
  }
  if (!pick.length && q.stations.length) {
    pick = groups.filter(g => inStruct(g) && sideOk(g) && g.sta && q.stations.some(([a, b]) => g.sta![0] <= b && a <= g.sta![1]));
    if (pick.length) found.push(...q.stations.map(([a, b]) => (b - a === 40 ? fmtSta(a + 20) : `${fmtSta(a)}~${fmtSta(b)}`)));
  }
  if (!pick.length && q.secs.length && structs.length) {
    pick = groups.filter(g => inStruct(g) && sideOk(g) && g.sec !== null && q.secs.includes(g.sec));
    if (pick.length) found.push(...q.secs.map(n => `${n}구간`));
  }
  if (!pick.length) {
    // 이름 낱말: 구간·세부 이름(경사갱 #5·환기구 #15·길내기·급전구분소…)이 글에 있는 묶음 — 가장 잘 맞는 것.
    let best = 0;
    const scored: [LocGroup, number][] = [];
    for (const g of groups) {
      if (!inStruct(g) || !sideOk(g)) continue;
      let sc = 0;
      for (const t of g.tokens) if (t !== g.base && t.length >= 2 && q.text.includes(t)) sc += index.idf.get(t) ?? 1;
      if (codeSet.size && g.codes.some(c => codeSet.has(c))) sc += 2;
      if (sc > 0) { scored.push([g, sc]); best = Math.max(best, sc); }
    }
    pick = scored.filter(([, sc]) => sc >= best * 0.999).map(([g]) => g);
    if (pick.length) {
      const words = new Set<string>();
      for (const g of pick) for (const t of g.tokens) if (t !== g.base && q.text.includes(t)) words.add(t);
      found.push(...[...words].slice(0, 4));
    }
  }
  if (!pick.length && structs.length) {
    pick = groups.filter(g => inStruct(g) && sideOk(g));
    broad = true;
  }
  if (!pick.length) return null;

  // 2) 이름 낱말로 한 번 더(번호·측점으로 고른 것 안에서 「집수정굴착」처럼 더 맞는 묶음이 있으면 그것만).
  if (!broad && pick.length > 1) {
    const score = (g: LocGroup) => { let sc = 0; for (const t of g.tokens) if (t !== g.base && !g.base.includes(t) && prim.text.includes(t)) sc += index.idf.get(t) ?? 1; return sc; };
    const sc = pick.map(score), best = Math.max(...sc);
    if (best > 0) pick = pick.filter((_, i) => sc[i] >= best * 0.999);
  }
  // 3) 부재 낱말로 좁히기(맞는 게 있을 때만) — 낱말을 모두 가진 묶음 먼저(「교대 A1 말뚝」), 없으면 하나라도.
  const want = MEMBERS.filter(m => q.members.includes(m.word));
  const narrow = (list: LocGroup[]) => {
    const all = list.filter(g => want.every(m => m.hay.test(g.hay)));
    if (all.length) return all;
    const any = list.filter(g => want.some(m => m.hay.test(g.hay)));
    return any.length ? any : list;
  };
  let members: string[] = [];
  if (want.length && pick.length) {
    pick = narrow(pick);
    members = want.filter(m => pick.some(g => m.hay.test(g.hay))).map(m => m.word);
    found.push(...members);
  }

  // 4) 교각 번호로 찾았으면 같은 구조물의 상부(교각 사이는 화면에서 공간으로 고른다).
  let deck: LocResult['deck'] = null;
  const pierCodes = q.codes.filter(c => c[0] === 'P' || c[0] === 'A');
  if (pierCodes.length && pick.some(g => g.codes.some(c => pierCodes.includes(c)))) {
    const lv5s = new Set(pick.map(g => g.lv5));
    const piers: Record<string, number[]> = {};
    for (const g of groups) {
      if (!lv5s.has(g.lv5) || !/하부/.test(g.lv6)) continue;
      for (const c of g.codes) if (pierCodes.includes(c)) (piers[`${g.lv5}|${c}`] ??= []).push(...g.ids);
    }
    let deckGroups = groups.filter(g => lv5s.has(g.lv5) && /상부/.test(g.lv6));
    const deckWords = want.filter(m => m.deck);
    if (deckWords.length) { const n = deckGroups.filter(g => deckWords.some(m => m.hay.test(g.hay))); if (n.length) deckGroups = n; }
    if (deckGroups.length) {
      deck = { ids: deckGroups.flatMap(g => g.ids), want: q.deck, piers };
      // 상부를 하는 작업(거더·슬래브…)이면 교각은 위치 기준으로만 쓰고 작업 부재는 교각 사이 상부(화면에서).
      if (q.deck && pick.every(g => /하부/.test(g.lv6))) {
        pick = [];
        members = [...new Set([...members, ...deckWords.map(m => m.word)])];
      }
    }
  }

  const ids = [...new Set(pick.flatMap(g => g.ids))];
  // 5) 위치 이름 — 「연제교(상선) · 하부공 P3~P5 · 코핑」.
  const named = pick.length ? pick : groups.filter(g => deck?.piers && Object.keys(deck.piers).some(k => k.startsWith(`${g.lv5}|`)));
  const lv5s = [...new Set(named.map(g => g.lv5))];
  const lv6s = [...new Set(pick.map(g => g.lv6).filter(Boolean))];
  const placeParts = [lv5s.slice(0, 3).join('·') + (lv5s.length > 3 ? ` 외 ${lv5s.length - 3}` : '')];
  const pickedCodes = [...new Set(pick.flatMap(g => g.codes))].filter(c => codeSet.has(c));
  const shown = pickedCodes.length ? pickedCodes : q.codes;
  const hashNames = [...new Set(pick.flatMap(g => [g.lv7, g.lv8]).filter(x => x && shown.some(c => c[0] === '#' && codesIn(x).includes(c))))];
  if (hashNames.length && hashNames.length <= 2) placeParts.push(hashNames.join('·'));
  else if (codeSet.size) placeParts.push(`${lv6s.length === 1 && pick.length ? `${lv6s[0]} ` : ''}${compactCodes(shown)}`);
  else if (q.stations.length && pick.some(g => g.sta)) placeParts.push(found.filter(f => /km/.test(f)).join('·'));
  else if (!broad) {
    const l7 = [...new Set(pick.map(g => g.lv7).filter(Boolean))];
    const l8 = [...new Set(pick.map(g => g.lv8).filter(Boolean))];
    if (l7.length === 1) placeParts.push(l7[0]); else if (l8.length === 1) placeParts.push(l8[0]); else if (lv6s.length === 1) placeParts.push(lv6s[0]);
  }
  if (members.length) placeParts.push(members.join('·'));
  if (deck?.want && !members.some(w => MEMBERS.find(m => m.word === w)?.deck)) placeParts.push('상부');

  // 5) 다른 후보: 상선·하선 둘 다 걸렸으면 하나씩, 구조물이 여럿이면 하나씩.
  const alts: LocResult['alts'] = [];
  const bySide = new Map<string, number[]>();
  for (const g of pick) if (g.side) (bySide.get(g.side) ?? bySide.set(g.side, []).get(g.side)!).push(...g.ids);
  if (!q.side && bySide.size > 1) for (const [s, xs] of bySide) alts.push({ label: s === '상' ? '상선만' : '하선만', ids: [...new Set(xs)] });
  const byStruct = new Map<string, number[]>();
  for (const g of pick) (byStruct.get(g.lv5) ?? byStruct.set(g.lv5, []).get(g.lv5)!).push(...g.ids);
  const same = (a: number[], b: number[]) => a.length === b.length && a.every(x => b.includes(x));
  if (byStruct.size > 1 && byStruct.size <= 6) for (const [s, xs] of byStruct) {
    const u = [...new Set(xs)];
    if (!alts.some(a => same(a.ids, u))) alts.push({ label: `${s}만`, ids: u });
  }

  const pickBases = new Set(named.map(g => g.base));
  const twin = q.side && codeSet.size
    ? groups.filter(g => pickBases.has(g.base) && g.side && g.side !== q.side && g.codes.some(c => codeSet.has(c))).flatMap(g => g.ids)
    : [];
  return {
    ids, place: placeParts.filter(Boolean).join(' · '), found: [...new Set(found)], broad, alts, deck, twin,
    underground: pick.length > 0 && pick.every(g => UNDER.test(`${g.lv5} ${g.lv6} ${g.lv7}`)),
  };
}

export const fmtSta = (v: number) => `${Math.floor(v / 1000)}km${String(Math.round(v % 1000)).padStart(3, '0')}`;

/**
 * 메뉴 연계 ①: 공정(4D) 작업에 연결된 부재(이미 고른 dbId)로 위치 결과를 만든다 — 글로 찾지 않아 정확하다.
 * 위치 이름은 그 부재들이 든 묶음(구조물·번호)으로, 땅속 여부·쌍둥이 구조물(상선↔하선)도 묶음에서.
 */
export function resolveObjects(index: LocIndex, ids: readonly number[], label = ''): LocResult | null {
  const want = new Set(ids);
  if (!want.size) return null;
  const hit = index.groups.filter(g => g.ids.some(id => want.has(id)));
  const structs = [...new Set(hit.map(g => g.lv5).filter(Boolean))];
  const parts = [...new Set(hit.map(g => g.lv6).filter(Boolean))];
  const codes = compactCodes([...new Set(hit.flatMap(g => g.codes))]);
  const where = [structs.slice(0, 2).join('·') + (structs.length > 2 ? ' 외' : ''), parts.length === 1 ? parts[0] : '', codes].filter(Boolean).join(' · ');
  const sides = new Set(hit.map(g => g.side).filter(Boolean));
  const twin = sides.size === 1
    ? index.groups.filter(g => g.side && !sides.has(g.side) && hit.some(h => h.base === g.base && h.codes.some(c => g.codes.includes(c)))).flatMap(g => g.ids)
    : [];
  return {
    ids: [...want], place: [where, label].filter(Boolean).join(' — ') || label, found: [], via: 'links',
    broad: false, alts: [], deck: null,
    underground: hit.length > 0 && hit.every(g => UNDER.test(`${g.lv5} ${g.lv6} ${g.lv7}`)),
    twin,
  };
}
