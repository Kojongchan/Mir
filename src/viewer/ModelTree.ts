/** Model tree from the index's tree.json (scripts/meta-index.mjs): parent/name/type per dbId. */
/**
 * 같은 모델이 원본(.rvt)과 캐시(.nwc)로 한 부모 아래 함께 붙은 통합모델(예: 「연제교 상선 전철주.rvt」·「….nwc」): .rvt 쪽을 뺀다
 * (사용자 12-09 「rvt 제거, 통합모델은 나중에 수정 요청」). 빠진 객체는 트리·검색·하위 펼치기에 없고, 화면에서는 늘 숨긴다(excluded).
 */
function duplicateFileKey(name: string): { base: string; ext: 'rvt' | 'nwc' } | null {
  const m = /^(.*)\.(rvt|nwc)$/i.exec((name || '').trim());
  return m ? { base: m[1].trim().toLowerCase(), ext: m[2].toLowerCase() as 'rvt' | 'nwc' } : null;
}

export type TreeData = { v: number; n: number; parent: number[]; name: string[]; type: number[]; types: string[] };

export class ModelTree {
  readonly n: number;
  readonly parent: Int32Array;
  readonly names: string[];
  readonly typeOf: Int32Array;
  readonly types: string[];
  /** Children in CSR form: children of id are childList[childStart[id] .. childStart[id + 1]). */
  private childStart: Int32Array;
  private childList: Int32Array;
  readonly roots: number[];
  private lowered: string[] | null = null;
  /** 중복 파일(.rvt 쪽)로 빠진 객체: 1 = 빠짐. 빠진 파일 이름은 excludedFiles. */
  private readonly excludedMark: Uint8Array;
  readonly excludedFiles: string[] = [];
  readonly excludedCount: number = 0;

  constructor(data: TreeData) {
    const n = data.n;
    if (!Number.isSafeInteger(n) || n < 1 || data.parent.length !== n || data.name.length !== n) throw new Error('Invalid model tree');
    this.n = n;
    this.parent = Int32Array.from(data.parent, p => (p > 0 && p < n ? p : 0));
    // Break any parent cycle (including self-parents) so walks and subtrees always terminate.
    const state = new Uint8Array(n); // 0 unvisited, 1 on current walk, 2 done
    for (let id = 1; id < n; id++) {
      const walk: number[] = [];
      let cur = id;
      while (cur > 0 && state[cur] === 0) { state[cur] = 1; walk.push(cur); cur = this.parent[cur]; }
      if (cur > 0 && state[cur] === 1) this.parent[walk[walk.length - 1]] = 0;
      for (const w of walk) state[w] = 2;
    }
    this.names = data.name;
    this.typeOf = Int32Array.from(data.type ?? new Array(n).fill(0));
    this.types = data.types ?? [''];
    const counts = new Int32Array(n + 1);
    for (let id = 1; id < n; id++) counts[this.parent[id]]++;
    this.childStart = new Int32Array(n + 1);
    for (let id = 0; id < n; id++) this.childStart[id + 1] = this.childStart[id] + counts[id];
    this.childList = new Int32Array(this.childStart[n]);
    const fill = this.childStart.slice(0, n);
    for (let id = 1; id < n; id++) this.childList[fill[this.parent[id]]++] = id;
    // 중복 파일(.rvt·.nwc 같은 이름): .rvt 쪽 하위를 표시하고 부모의 자식 목록에서 뺀다.
    this.excludedMark = new Uint8Array(n);
    const dropped: number[] = [];
    for (let p = 0; p < n; p++) {
      const kids = this.children(p);
      if (kids.length < 2) continue;
      const seen = new Map<string, { rvt?: number; nwc?: number }>();
      for (const k of kids) { const key = duplicateFileKey(this.names[k]); if (key) { const e = seen.get(key.base) ?? {}; e[key.ext] = k; seen.set(key.base, e); } }
      for (const e of seen.values()) if (e.rvt !== undefined && e.nwc !== undefined) dropped.push(e.rvt);
    }
    if (dropped.length) {
      let count = 0;
      for (const root of dropped) {
        this.excludedFiles.push(this.names[root]);
        for (const id of this.subtree(root)) if (!this.excludedMark[id]) { this.excludedMark[id] = 1; count++; }
      }
      this.excludedCount = count;
      const droppedSet = new Set(dropped);
      const keepCounts = new Int32Array(n + 1);
      for (let id = 1; id < n; id++) if (!droppedSet.has(id)) keepCounts[this.parent[id]]++;
      const start = new Int32Array(n + 1);
      for (let id = 0; id < n; id++) start[id + 1] = start[id] + keepCounts[id];
      const list = new Int32Array(start[n]);
      const at = start.slice(0, n);
      for (let id = 1; id < n; id++) if (!droppedSet.has(id)) list[at[this.parent[id]]++] = id;
      this.childStart = start;
      this.childList = list;
    }
    this.roots = Array.from(this.children(0));
  }

  /** 중복 파일로 빠진 객체인지. */
  isExcluded(id: number): boolean { return id > 0 && id < this.n && this.excludedMark[id] === 1; }
  /** 중복 파일로 빠진 객체 전부(화면에서 늘 숨김). */
  excludedIds(): number[] {
    const out: number[] = [];
    if (!this.excludedCount) return out;
    for (let id = 1; id < this.n; id++) if (this.excludedMark[id]) out.push(id);
    return out;
  }

  children(id: number): Int32Array {
    return this.childList.subarray(this.childStart[id], this.childStart[id + 1]);
  }

  childCount(id: number): number {
    return this.childStart[id + 1] - this.childStart[id];
  }

  name(id: number): string {
    return this.names[id] || `#${id}`;
  }

  type(id: number): string {
    return this.types[this.typeOf[id]] ?? '';
  }

  /** Root-to-object chain (excluding the virtual root 0). */
  path(id: number): number[] {
    const out: number[] = [];
    for (let cur = id, guard = 0; cur > 0 && guard < this.n; cur = this.parent[cur], guard++) out.push(cur);
    return out.reverse();
  }

  /** The object and everything below it. */
  subtree(id: number): number[] {
    const out: number[] = [];
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop()!;
      out.push(cur);
      const kids = this.children(cur);
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    }
    return out;
  }

  /** 뿌리부터의 이름 길에 맞는 객체 전부(같은 이름이 여럿이면 모두). */
  find(path: readonly string[]): number[] {
    let level: number[] = [...this.roots];
    path.forEach((want, i) => {
      if (i) level = level.flatMap((id) => Array.from(this.children(id)));
      level = level.filter((id) => this.name(id) === want);
    });
    return path.length ? level : [];
  }

  /**
   * Branches to hide so that only `keep` (each with everything below it) stays visible: every branch off the paths
   * from the roots to the kept objects, as few as possible (a file with nothing kept is one branch).
   */
  hideAllBut(keep: Iterable<number>): number[] {
    const kept = new Set<number>(), onPath = new Set<number>();
    for (const id of keep) {
      if (!(id > 0 && id < this.n)) continue;
      kept.add(id);
      for (let cur = id; cur > 0 && !onPath.has(cur); cur = this.parent[cur]) onPath.add(cur); // 이미 지난 길이면 위도 다 표시됨
    }
    const out: number[] = [];
    const stack = [...this.roots];
    while (stack.length) {
      const cur = stack.pop()!;
      if (kept.has(cur)) continue;
      if (!onPath.has(cur)) { out.push(cur); continue; }
      for (const child of this.children(cur)) stack.push(child); // no argument spread: a node can have 100 k children
    }
    return out;
  }

  /** 같은 것을 뜻하는 더 적은 가지: 자식이 모두 든 부모는 그 부모 하나로(터널 부재 11만 개 → 묶음 몇십 개). 뿌리는 남긴다. */
  compress(ids: Iterable<number>): number[] {
    const set = new Set<number>(), seen = new Map<number, number>();
    const queue: number[] = [];
    for (const id of ids) if (id > 0 && id < this.n && !set.has(id)) { set.add(id); queue.push(id); }
    while (queue.length) {
      const p = this.parent[queue.pop()!];
      if (!(p > 0) || !(this.parent[p] > 0) || set.has(p)) continue;
      const k = (seen.get(p) ?? 0) + 1;
      seen.set(p, k);
      if (k === this.childCount(p)) { set.add(p); queue.push(p); }
    }
    return [...set].filter((id) => !set.has(this.parent[id]));
  }

  /** 숨긴 가지들(hidden)에서 ids 가 보이게 — 위 가지가 통째로 숨겨져 있으면 ids 로 가는 길만 열고 나머지는 숨긴 채 둔다. */
  revealIn(hidden: ReadonlySet<number>, ids: readonly number[]): Set<number> {
    const next = new Set(hidden), keep = new Set(ids), open = new Set<number>();
    for (const id of ids) {
      const path = this.path(id);
      const at = path.findIndex((x) => next.has(x));
      if (at >= 0) for (const x of path.slice(at, -1)) open.add(x);
    }
    // 길 위의 가지를 열고, 길에서 벗어난 자식은 그대로 숨긴다(가려져 있던 상태 유지).
    for (const x of open) {
      next.delete(x);
      for (const kid of this.children(x)) if (!open.has(kid) && !keep.has(kid)) next.add(kid);
    }
    for (const id of ids) for (const d of this.subtree(id)) next.delete(d);
    return next;
  }

  /** Case-insensitive match on name or type; every term must match. Returns all matches in tree order. */
  search(query: string, limit = Number.POSITIVE_INFINITY): { total: number; ids: number[] } {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return { total: 0, ids: [] };
    this.lowered ??= this.names.map(s => (s || '').toLowerCase());
    const typeLower = this.types.map(t => t.toLowerCase());
    const ids: number[] = [];
    let total = 0;
    for (let id = 1; id < this.n; id++) {
      if (this.excludedMark[id]) continue;
      const name = this.lowered[id], type = typeLower[this.typeOf[id]];
      if (terms.every(t => name.includes(t) || type.includes(t))) {
        total++;
        if (ids.length < limit) ids.push(id);
      }
    }
    return { total, ids };
  }
}
