/**
 * 구조물 순 트리(방향 문서 1단계): 파일 이름 대신 공단 BIM 속성으로 — 구조물(A3_Level5) › 부위(6) › 구간(7) › 세부(8) › 부재 이름(A1_객체명칭) › 부재.
 * 묶음은 모델에 없는 가상 줄이고(id ≥ tree.n), 부재와 그 아래는 모델 트리의 객체 그대로다. 속성이 없는 것도 빠뜨리지 않는다:
 * 구조물 부재로 가는 길에 없는 가지를 원본 파일별로 「구조물 정보 없는 파일」에 둔다. 순수 계산 — 모델·속성은 바꾸지 않는다.
 */
import type { ModelTree } from './ModelTree';

type TextColumn = ArrayLike<number>;
/** 물량 색인(PropSearchIndex.quantities)에서 쓰는 칸. */
export interface StructureColumns {
  ids: ArrayLike<number>;
  text: { lv5: TextColumn; lv6: TextColumn; lv7: TextColumn; lv8: TextColumn; a1: TextColumn };
  strings: readonly string[];
}

interface Group { name: string; parent: number; kids: number[]; count: number; leaf: number[] }

export const NO_STRUCTURE = '구조물 정보 없는 파일';
const NO_SECTION = '구간 정보 없음';

/** 속성 값 다듬기: 줄이 나뉘어 같은 말이 두 번 든 값(「환기구 #16⏎환기구 #16」)은 한 번만, 빈칸은 하나로. */
export function tidyLevel(v: string): string {
  const lines = v.split(/[\r\n]+/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const seen = new Set<string>();
  return lines.filter((x) => { const k = squash(x); if (seen.has(k)) return false; seen.add(k); return true; }).join(' ');
}
/** 같은 묶음인지 볼 때는 빈칸을 무시한다(「환기구 #15」 = 「환기구#15」). */
const squash = (v: string) => v.replace(/\s+/g, '');
const byName = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
/** 이보다 많은 부재는 이름순으로 세우지 않는다(모델 순서 그대로 — 같은 이름이 수만 개라 뜻이 없다). */
const SORT_MAX = 5000;

export class StructureTree {
  readonly roots: number[] = [];
  /** 구조물 속성이 있는 부재 수. 0 이면 이 모델은 구조물 순으로 볼 수 없다. */
  readonly placed: number;
  private readonly groups: Group[] = [];
  /** 부재(또는 속성 없는 가지) → 들어 있는 묶음. */
  private readonly home = new Map<number, number>();
  private readonly labels = new Map<number, string>();

  constructor(private readonly tree: ModelTree, c: StructureColumns) {
    const n = c.ids.length, { lv5, lv6, lv7, lv8, a1 } = c.text;
    // 부재는 11만 개여도 속성 조합은 천여 가지 — 글 다루기는 문자열·조합마다 한 번만(현장 PC 에서 화면이 멈추지 않게).
    const cache = new Map<number, string>();
    const text = (s: number) => {
      if (!(s >= 0)) return '';
      let v = cache.get(s);
      if (v === undefined) { v = tidyLevel(c.strings[s] ?? ''); cache.set(s, v); }
      return v;
    };
    const base = c.strings.length + 1, slot = (s: number) => (s >= 0 ? s + 1 : 0);
    const parts = new Map<number, boolean>();
    for (let i = 0; i < n; i++) {
      const key = slot(lv5[i]) * base + slot(lv6[i]);
      if (!parts.get(key)) parts.set(key, !!text(lv5[i]) && !!text(lv7[i]));
    }
    const sectioned = new Set<string>();
    for (const [key, has] of parts) if (has) sectioned.add(`${squash(text(Math.floor(key / base) - 1))}|${squash(text((key % base) - 1))}`);

    const index = new Map<string, number>();
    const child = (parent: number, name: string): number => {
      const key = `${parent}|${squash(name)}`;
      let g = index.get(key);
      if (g === undefined) { g = this.addGroup(name, parent); index.set(key, g); }
      return g;
    };
    /** 속성 조합 → 묶음(구조물 속성이 없으면 0). */
    const groupFor = (i: number): number => {
      const top = text(lv5[i]);
      if (!top) return 0;
      const part = text(lv6[i]), detail = text(lv8[i]);
      const section = text(lv7[i]) || (!detail && sectioned.has(`${squash(top)}|${squash(part)}`) ? NO_SECTION : '');
      let g = 0, last = '';
      for (const name of [top, part, section, detail, text(a1[i])]) {
        if (!name || squash(name) === last) continue; // 빈 단계와 위와 같은 이름(상부공 › 상부공)은 건너뛴다
        g = child(g, name); last = squash(name);
      }
      return g;
    };
    const combos = new Map<number, Map<number, number>>();
    const placed: number[] = [];
    for (let i = 0; i < n; i++) {
      const id = c.ids[i];
      if (!(id > 0 && id < tree.n) || tree.isExcluded(id) || this.home.has(id)) continue;
      const k1 = (slot(lv5[i]) * base + slot(lv6[i])) * base + slot(lv7[i]), k2 = slot(lv8[i]) * base + slot(a1[i]);
      let inner = combos.get(k1);
      if (!inner) combos.set(k1, inner = new Map());
      let g = inner.get(k2);
      if (g === undefined) inner.set(k2, g = groupFor(i));
      if (!g) continue;
      this.groups[g - tree.n].leaf.push(id);
      this.home.set(id, g);
      placed.push(id);
    }
    this.placed = placed.length;
    this.addRest(placed);
    this.finish();
  }

  /** 묶음 하나(가상 id). parent 0 = 맨 위. */
  private addGroup(name: string, parent: number): number {
    const id = this.tree.n + this.groups.length;
    this.groups.push({ name, parent, kids: [], count: 0, leaf: [] });
    if (parent) this.groups[parent - this.tree.n].kids.push(id); else this.roots.push(id);
    return id;
  }

  /** 구조물 부재가 아닌 모든 것 — 파일 전체면 그 파일을, 일부면 「파일 — 나머지」 묶음 아래 가지들을. */
  private addRest(placed: readonly number[]): void {
    if (!placed.length) return;
    const rest = this.tree.hideAllBut(placed);
    if (!rest.length) return;
    const top = this.addGroup(NO_STRUCTURE, 0), byFile = new Map<number, number>();
    // 뿌리가 하나(통합모델)면 그 바로 아래가 파일, 아니면 뿌리들이 파일.
    const depth = this.tree.roots.length === 1 ? 1 : 0;
    for (const id of rest) {
      const file = this.tree.path(id)[depth] ?? id;
      let g = top;
      if (file !== id) {
        g = byFile.get(file) ?? 0;
        if (!g) { g = this.addGroup(`${this.tree.name(file)} — 나머지`, top); byFile.set(file, g); }
      }
      this.groups[g - this.tree.n].leaf.push(id);
      this.home.set(id, g);
    }
  }

  /**
   * 부재 하나뿐인 맨 끝 이름은 그 부재로 바꾸고(P21 › 코핑 P21 › 부재 1개 → P21 › 코핑 P21), 이름순으로 세우고, 부재 수를 센다.
   * 그 위 묶음(P21)은 부재가 하나여도 그대로 둔다 — 옆의 P22 와 같은 줄에 서게.
   */
  private finish(): void {
    const n = this.tree.n, ends = this.groups.map((g) => !g.kids.length);
    for (let k = this.groups.length - 1; k >= 0; k--) {
      const g = this.groups[k];
      const kids: number[] = [];
      for (const id of g.kids) {
        const sub = this.groups[id - n];
        if (ends[id - n] && sub.leaf.length === 1 && !sub.name.endsWith('— 나머지')) {
          const only = sub.leaf[0];
          this.labels.set(only, this.labels.get(only) ?? sub.name);
          this.home.set(only, k + n);
          g.leaf.push(only);
          sub.leaf = [];
        } else kids.push(id);
      }
      g.kids = kids;
      g.count = g.leaf.length + kids.reduce((s, id) => s + this.groups[id - n].count, 0);
    }
    const name = (id: number) => this.name(id);
    const sort = (ids: number[]) => ids.sort((a, b) => byName.compare(name(a), name(b)));
    for (const g of this.groups) { sort(g.kids); if (g.leaf.length <= SORT_MAX) sort(g.leaf); }
    // 「구조물 정보 없는 파일」은 늘 맨 아래.
    const last = this.roots.find((id) => this.groups[id - n].name === NO_STRUCTURE);
    sort(this.roots);
    if (last !== undefined) { this.roots.splice(this.roots.indexOf(last), 1); this.roots.push(last); }
  }

  isGroup(id: number): boolean { return id >= this.tree.n; }

  children(id: number): ArrayLike<number> {
    if (!this.isGroup(id)) return this.tree.children(id);
    const g = this.groups[id - this.tree.n];
    return g.leaf.length ? [...g.kids, ...g.leaf] : g.kids;
  }
  childCount(id: number): number {
    if (!this.isGroup(id)) return this.tree.childCount(id);
    const g = this.groups[id - this.tree.n];
    return g.kids.length + g.leaf.length;
  }
  /** 줄 오른쪽에 적는 수: 묶음은 아래 부재 수. */
  count(id: number): number { return this.isGroup(id) ? this.groups[id - this.tree.n].count : this.tree.childCount(id); }
  name(id: number): string { return this.isGroup(id) ? this.groups[id - this.tree.n].name : this.labels.get(id) ?? this.tree.name(id); }
  type(id: number): string { return this.isGroup(id) ? '' : this.tree.type(id); }
  parentOf(id: number): number { return this.isGroup(id) ? this.groups[id - this.tree.n].parent : this.home.get(id) ?? this.tree.parent[id]; }

  /** 맨 위 묶음 → 객체. 부재 아래 형상을 골라도 그 부재를 거쳐 온다. 트리에 없는 것(통합모델 뿌리 등)은 빈 배열. */
  path(id: number): number[] {
    const out: number[] = [];
    let cur = id;
    for (let guard = 0; cur > 0 && guard < 512; guard++) {
      out.push(cur);
      if (!this.isGroup(cur) && !this.home.has(cur) && !(this.tree.parent[cur] > 0)) return []; // 묶음에 닿지 못함
      cur = this.parentOf(cur);
    }
    return out.reverse();
  }

  /** 이 줄 아래의 부재(모델 트리의 객체). 부재 줄이면 자신. */
  members(id: number): number[] {
    if (!this.isGroup(id)) return [id];
    const out: number[] = [], stack = [id];
    while (stack.length) {
      const g = this.groups[stack.pop()! - this.tree.n];
      for (const x of g.leaf) out.push(x);
      for (let i = g.kids.length - 1; i >= 0; i--) stack.push(g.kids[i]);
    }
    return out;
  }

  /** 이름 길(구조물 › 부위 › 구간…)로 묶음이나 부재를 찾는다. 빈칸 차이는 무시. 없으면 null. */
  find(path: readonly string[]): number | null {
    let level: ArrayLike<number> = this.roots, at: number | null = null;
    for (const want of path) {
      const key = squash(want);
      at = null;
      for (let i = 0; i < level.length; i++) if (squash(this.name(level[i])) === key) { at = level[i]; break; }
      if (at === null) return null;
      level = this.children(at);
    }
    return at;
  }

  /** 묶음마다 숨은 부재 수(숨긴 가지 hidden 아래에 든 것). 숨긴 것이 없으면 null. */
  hiddenCounts(hidden: ReadonlySet<number>): Int32Array | null {
    if (!hidden.size) return null;
    const n = this.tree.n, out = new Int32Array(this.groups.length), state = new Uint8Array(n); // 1 = 보임, 2 = 숨음
    const isHidden = (id: number): boolean => {
      const walk: number[] = [];
      let cur = id, v = 1;
      for (; cur > 0; cur = this.tree.parent[cur]) { if (state[cur]) { v = state[cur]; break; } walk.push(cur); if (hidden.has(cur)) { v = 2; break; } }
      for (const x of walk) state[x] = v;
      return v === 2;
    };
    for (const [id, g] of this.home) if (isHidden(id)) out[g - n]++;
    // 아래 묶음의 수를 위로(아래 묶음의 번호가 늘 더 크다).
    for (let k = this.groups.length - 1; k >= 0; k--) { const p = this.groups[k].parent; if (p) out[p - n] += out[k]; }
    return out;
  }
  stateOf(id: number, counts: Int32Array | null): 'shown' | 'part' | 'hidden' {
    const k = counts ? counts[id - this.tree.n] : 0;
    return !k ? 'shown' : k >= this.count(id) ? 'hidden' : 'part';
  }

  /** 「연제교(상선) › 하부공 › P21」 — 그 줄(부재면 들어 있는 묶음)까지의 이름. */
  place(id: number): string {
    return this.path(id).filter((x) => this.isGroup(x)).map((x) => this.name(x)).join(' › ');
  }
}
