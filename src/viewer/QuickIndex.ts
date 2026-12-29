/**
 * 미리 만든 작은 색인(사용자 12-30 「구조물 순 리스트가 너무 늦게 뜬다」).
 * 구조물 순 트리·모델 물량·4D 연결은 모델의 속성 조각 전부(통합모델 247개, 풀면 442 MB)를 이 브라우저가 읽고 색인해야 나왔다. 여기서 쓰는 것은
 * 그 가운데 아주 일부라, 색인을 만들 때 한 번 뽑아 두 파일로 둔다(scripts/build-meta-quick.mjs):
 *   cols.json — 요소 객체의 분류·구조물·공종·재료와 체적·면적·길이(PropSearchIndex.quantities 와 같은 값)
 *   find.json — 부재 열쇠(IfcGUID·UniqueId·모델 코드 A3) → 객체 번호. 글 대신 48비트 해시라 1 MB 안쪽
 * 파일이 없는 모델은 예전처럼 속성 조각으로 만든다(useModelIndex). 답은 두 길이 같다(tests/quick-index.test.mjs).
 * 스크립트가 이 파일을 그대로 불러 쓰므로(타입만 지우고 실행) 런타임 import 를 두지 않는다.
 */
import type { QtyColumns, QtyTextField, Shard } from './PropSearchIndex';

export interface QuickCols {
  v: 1; strings: string[]; fields: string[];
  /** 부재마다 객체 번호(차이) · 글 조합 번호 · 수치 조합 번호. 부재 11만 개여도 조합은 몇천 가지라 표로 뺀다. */
  ids: number[]; t: number[]; m: number[];
  /** 글 조합(fields 순, strings 번호 · -1 = 없음)과 수치 조합(체적 · 면적 · 길이, null = 없음)을 이어 붙인 것. */
  texts: number[]; nums: (number | null)[];
}
export interface QuickFindFile {
  v: 1; values: number;
  /** 값마다 6바이트 해시(base64) — 첫 객체 번호 순. */
  hash: string;
  /** 값마다 첫 객체(앞 값과의 차이). */
  first: number[];
  /** 객체가 둘 이상인 값: [값 번호 차이, 나머지 수, 객체 번호 차이 …] 를 이어 붙인 것. */
  more: number[];
  /** 외부 ID 가 모델 트리의 자리(0/3/12 — NWD)와 같으면 그 규칙과 예외. 아니면 없음(속성 조각에서 찾는다). */
  path?: { except: [number, string][] };
}

/** 빠른 길로 답하는 속성 항목(소문자, 이름 뒤 한 칸). 여기 없는 항목은 속성 조각에서 찾는다. */
const IDS = ['ifcguid ', 'uniqueid '], CODES = ['a3_wbs code (ips) ', 'a3_wbs code(ips) '];
/**
 * 항목 → 찾을 글. 이름은 대소문자를 가리지 않고, GUID 값은 가린다 — IfcGUID 는 대문자와 소문자가 다른 글자라(…JB 와 …Jb 는 서로 다른 부재)
 * 함께 소문자로 바꾸면 옆 부재와 섞인다(12-30 통합모델에서 확인). 빠른 길이 아니면 null.
 */
export function quickText(entry: string): string | null {
  const low = entry.toLowerCase(), id = IDS.find((k) => low.startsWith(k));
  return id ? id + entry.slice(id.length) : CODES.some((k) => low.startsWith(k)) ? low : null;
}

/** 48비트 해시(cyrb53 의 아래 48비트). */
export function quickHash(text: string): number {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (b & 0xffff) * 0x100000000 + (a >>> 0);
}

/** 객체마다 트리에서의 자리: 부모 아래 몇 번째인가. */
function positions(parent: ArrayLike<number>): Int32Array {
  const n = parent.length, at = new Int32Array(n), count = new Int32Array(n);
  for (let id = 1; id < n; id++) at[id] = count[parent[id]]++;
  return at;
}
function pathOf(parent: ArrayLike<number>, at: Int32Array, id: number): string {
  const out: number[] = [];
  for (let i = id, guard = 0; i > 0 && parent[i] > 0 && guard < 200; i = parent[i], guard++) out.push(at[i]);
  return out.reverse().join('/');
}

const deltas = (ids: ArrayLike<number>): number[] => { let last = 0; return Array.from(ids, (v) => { const d = v - last; last = v; return d; }); };

/** 물량 칸 → 파일. */
export function packCols(q: QtyColumns): QuickCols {
  const fields = Object.keys(q.text) as QtyTextField[], order = Array.from(q.ids.keys()).sort((a, b) => q.ids[a] - q.ids[b]);
  const t: number[] = [], m: number[] = [], texts: number[] = [], nums: (number | null)[] = [], seenT = new Map<string, number>(), seenM = new Map<string, number>();
  const num = (x: number) => (Number.isNaN(x) ? null : x);
  for (const i of order) {
    const row = fields.map((f) => q.text[f][i]), kt = row.join(), val = [num(q.vol[i]), num(q.area[i]), num(q.len[i])], km = val.join();
    let a = seenT.get(kt), b = seenM.get(km);
    if (a === undefined) { a = seenT.size; seenT.set(kt, a); texts.push(...row); }
    if (b === undefined) { b = seenM.size; seenM.set(km, b); nums.push(...val); }
    t.push(a); m.push(b);
  }
  return { v: 1, strings: q.strings, fields, ids: deltas(order.map((i) => q.ids[i])), t, m, texts, nums };
}
export function unpackCols(f: QuickCols): QtyColumns {
  if (f?.v !== 1 || !Array.isArray(f.ids) || f.t.length !== f.ids.length || f.m.length !== f.ids.length) throw new Error('색인 형식이 다릅니다.');
  const n = f.ids.length, ids = Int32Array.from(f.ids), w = f.fields.length;
  for (let i = 1; i < n; i++) ids[i] += ids[i - 1];
  const num = (k: number) => { const out = new Float64Array(n); for (let i = 0; i < n; i++) out[i] = f.nums[f.m[i] * 3 + k] ?? NaN; return out; };
  const text = (k: number) => { const out = new Int32Array(n); for (let i = 0; i < n; i++) out[i] = f.texts[f.t[i] * w + k]; return out; };
  return { ids, vol: num(0), area: num(1), len: num(2), text: Object.fromEntries(f.fields.map((name, k) => [name, text(k)])) as Record<QtyTextField, Int32Array>, strings: f.strings };
}

/** 속성 조각 → 열쇠 색인. 해시가 겹치면 만들지 않는다(null) — 틀린 답보다 느린 길이 낫다. */
export function buildFind(shards: Iterable<Shard>, parent: ArrayLike<number>): QuickFindFile | null {
  const byText = new Map<string, number[]>(), at = positions(parent);
  let external = 0, path = 0; const except: [number, string][] = [];
  for (const shard of shards) for (const [key, obj] of Object.entries(shard)) {
    const id = Number(key);
    if (!Number.isSafeInteger(id)) continue;
    const seen = new Set<string>();
    for (const [, label, value, unit] of obj.p) {
      const text = quickText(`${label} ${typeof value === 'number' ? value : String(value)}${unit ? ` ${unit}` : ''}`);
      if (text === null || seen.has(text)) continue;
      seen.add(text);
      const list = byText.get(text); if (list) list.push(id); else byText.set(text, [id]);
    }
    if (obj.x) { external++; if (pathOf(parent, at, id) === obj.x) path++; else if (except.length < 100) except.push([id, obj.x]); }
  }
  const values = [...byText].map(([text, ids]) => ({ h: quickHash(text), ids: ids.sort((a, b) => a - b) })).sort((a, b) => a.ids[0] - b.ids[0]);
  if (new Set(values.map((v) => v.h)).size !== values.length) return null;
  const bytes = new Uint8Array(values.length * 6), more: number[] = [];
  let last = 0;
  values.forEach((v, i) => {
    for (let k = 0, h = v.h; k < 6; k++, h = Math.floor(h / 256)) bytes[i * 6 + k] = h % 256;
    if (v.ids.length > 1) { more.push(i - last, v.ids.length - 1, ...deltas(v.ids).slice(1)); last = i; }
  });
  let text = ''; for (let i = 0; i < bytes.length; i += 0x6000) text += String.fromCharCode(...bytes.subarray(i, i + 0x6000));
  return { v: 1, values: values.length, hash: btoa(text), first: deltas(values.map((v) => v.ids[0])), more, ...(external && path + except.length === external ? { path: { except } } : {}) };
}

/** find.json 을 읽어 답한다. */
export class QuickFind {
  private readonly ids: Int32Array;
  private readonly start: Int32Array;
  private readonly slot = new Map<number, number>();
  private readonly at: Int32Array | null;
  private kids: { start: Int32Array; list: Int32Array } | null = null;
  private readonly byExcept = new Map<string, number>();
  private readonly exceptOf = new Map<number, string>();

  private readonly parent: ArrayLike<number>;

  constructor(f: QuickFindFile, parent: ArrayLike<number>) {
    this.parent = parent;
    if (f?.v !== 1 || !Array.isArray(f.first)) throw new Error('색인 형식이 다릅니다.');
    const n = f.values, raw = atob(f.hash);
    if (raw.length !== n * 6 || f.first.length !== n) throw new Error('색인이 잘렸습니다.');
    for (let i = 0; i < n; i++) { let h = 0; for (let k = 5; k >= 0; k--) h = h * 256 + raw.charCodeAt(i * 6 + k); this.slot.set(h, i); }
    const extra = new Int32Array(n);
    for (let i = 0, v = 0; i < f.more.length; i += 2 + f.more[i + 1]) { v += f.more[i]; extra[v] = f.more[i + 1]; }
    this.start = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) this.start[i + 1] = this.start[i] + 1 + extra[i];
    this.ids = new Int32Array(this.start[n]);
    for (let i = 0, id = 0; i < n; i++) { id += f.first[i]; this.ids[this.start[i]] = id; }
    for (let i = 0, v = 0; i < f.more.length; i += 2 + f.more[i + 1]) {
      v += f.more[i];
      for (let k = 0, at = this.start[v]; k < f.more[i + 1]; k++) this.ids[at + k + 1] = this.ids[at + k] + f.more[i + 2 + k];
    }
    this.at = f.path ? positions(parent) : null;
    for (const [id, x] of f.path?.except ?? []) { this.byExcept.set(x, id); this.exceptOf.set(id, x); }
  }

  /** 항목마다 그 값을 가진 객체. 빠른 길로 답할 수 없는 항목이 하나라도 있으면 null. */
  lookup(entries: readonly string[]): Record<string, number[]> | null {
    const out: Record<string, number[]> = {};
    for (const e of entries) {
      const text = quickText(e);
      if (text === null) return null;
      const i = this.slot.get(quickHash(text));
      out[e] = i === undefined ? [] : Array.from(this.ids.subarray(this.start[i], this.start[i + 1]));
    }
    return out;
  }

  /** 외부 ID → 객체(모델 트리의 자리로). 이 모델의 외부 ID 가 자리가 아니면 null. */
  external(ids: readonly string[]): Record<string, number[]> | null {
    if (!this.at) return null;
    const out: Record<string, number[]> = {};
    for (const x of ids) { const id = this.byExcept.get(x) ?? this.walk(x); if (id > 0) out[x] = [id]; }
    return out;
  }
  /** 객체 → 외부 ID. */
  externalOf(id: number): string | null {
    if (!this.at || !(id > 0 && id < this.parent.length)) return null;
    return this.exceptOf.get(id) ?? (pathOf(this.parent, this.at, id) || null);
  }

  private walk(x: string): number {
    if (!/^\d+(\/\d+)*$/.test(x)) return 0;
    const { start, list } = this.kids ??= this.children();
    // 뿌리(부모 0)는 자리에 적히지 않는다 — 뿌리가 하나일 때만 풀 수 있다.
    if (start[1] - start[0] !== 1) return 0;
    let cur = list[start[0]];
    for (const part of x.split('/')) {
      const k = Number(part);
      if (String(k) !== part || start[cur] + k >= start[cur + 1]) return 0;
      cur = list[start[cur] + k];
    }
    return this.exceptOf.has(cur) ? 0 : cur;
  }
  private children() {
    const n = this.parent.length, start = new Int32Array(n + 1);
    for (let id = 1; id < n; id++) start[this.parent[id] + 1]++;
    for (let i = 0; i < n; i++) start[i + 1] += start[i];
    const list = new Int32Array(Math.max(0, n - 1)), fill = start.slice(0, n);
    for (let id = 1; id < n; id++) list[fill[this.parent[id]]++] = id;
    return { start, list };
  }
}
