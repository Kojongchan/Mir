/**
 * Property-value search over the model index's property shards. Values repeat heavily across objects
 * (same material, family, level…), so entries are kept once in a vocabulary of "label value" strings
 * and each object holds a list of vocabulary ids: a search scans the vocabulary per term, then keeps the
 * objects that have a matching entry for every term.
 */
export type Shard = Record<string, { p: [string, string, unknown, string?][]; x?: string }>;

/** Properties that name an object's level / storey (Revit·IFC·NWD, Korean and English). */
const LEVEL_LABEL = /^(level|레벨|층|참조 레벨|기준 레벨|base level|reference level|base constraint|기준 구속조건|schedule level|일정 레벨|building ?storey|storey)$/i;

/** 물량(QTO) 칸: 문자열 칸은 strings 의 번호(-1 = 없음), 수치는 SI(m³·m²·m, NaN = 없음). */
/** a1 = A1_객체명칭(상선_거더_S04 — 경간 번호 등, 작업 위치 찾기). */
export const QTY_TEXT_FIELDS = ['cat', 'fam', 'type', 'lv5', 'lv6', 'lv7', 'lv8', 'mat', 'level', 'code', 'a1'] as const;
export type QtyTextField = typeof QTY_TEXT_FIELDS[number];
export interface QtyColumns {
  ids: Int32Array;
  vol: Float64Array;
  area: Float64Array;
  len: Float64Array;
  text: Record<QtyTextField, Int32Array>;
  strings: string[];
}

const GUID_LABEL = /^(ifcguid|uniqueid)$/i, GUID_ENTRY = /^(ifcguid|uniqueid) (.*)$/i;
const ELEMENT_GROUP = /^(요소|element|item 요소)$/i;
const QTY_LABEL: Record<string, QtyTextField> = {
  '범주': 'cat', 'category': 'cat', '패밀리': 'fam', 'family': 'fam', '유형': 'type', 'type': 'type',
  'a3_level5': 'lv5', 'a3_level6': 'lv6', 'a3_level7': 'lv7', 'a3_level8': 'lv8',
  'a3_wbs code (ips)': 'code', 'a1_객체재료': 'mat', 'a1_객체명칭': 'a1',
};
const MATERIAL_LABEL = /^(구조 재료|structural material|재료|material)$/i;
const VOL_LABEL = /^(체적|volume)$/i, AREA_LABEL = /^(면적|area)$/i, LEN_LABEL = /^(길이|length)$/i;
const UNIT_SCALE: [RegExp, number][] = [
  [/^(m\^?3|m³|㎥|cubic meters?)$/i, 1], [/^(ft\^?3|ft³|cu ?ft)$/i, 0.028316846592], [/^(mm\^?3|mm³)$/i, 1e-9], [/^(cm\^?3|cm³)$/i, 1e-6],
  [/^(m\^?2|m²|㎡|square meters?)$/i, 1], [/^(ft\^?2|ft²|sq ?ft)$/i, 0.09290304], [/^(mm\^?2|mm²)$/i, 1e-6], [/^(cm\^?2|cm²)$/i, 1e-4],
  [/^(m|meters?)$/i, 1], [/^(mm)$/i, 0.001], [/^(cm)$/i, 0.01], [/^(ft|feet)$/i, 0.3048], [/^(in|inch)$/i, 0.0254],
];
/** "3.59 m^3" 또는 (3.59, 'm^3') → SI 값. 단위를 모르면 그대로(이미 SI 로 봄), 숫자가 아니면 NaN. */
export function siValue(value: unknown, unit?: string): number {
  let num: number, u = (unit ?? '').trim();
  if (typeof value === 'number') num = value;
  else {
    const m = /^\s*(-?[\d,]*\.?\d+(?:e[-+]?\d+)?)\s*(.*)$/i.exec(String(value ?? ''));
    if (!m) return NaN;
    num = Number(m[1].replace(/,/g, ''));
    if (!u) u = m[2].trim();
  }
  if (!Number.isFinite(num)) return NaN;
  if (!u) return num;
  for (const [re, k] of UNIT_SCALE) if (re.test(u)) return num * k;
  return num;
}
/** 'Material "콘크리트 35MPa", #195232' → '콘크리트 35MPa'. */
const materialName = (v: unknown) => { const t = String(v ?? '').trim(); const m = /^Material\s+"(.*)"/i.exec(t); return m ? m[1] : t; };

export class PropSearchIndex {
  private vocab: string[] = [];
  private vocabIds: Map<string, number> | null = new Map();
  private objects: number[] | Int32Array = [];
  private starts: number[] | Int32Array = [0];
  private entries: number[] | Int32Array = [];
  /** GUID 는 대소문자가 다르면 다른 부재라 따로 원래 글자로 둔다(위 vocab 은 검색용으로 소문자). 'ifcguid 1YtB…' → 객체. */
  private guids = new Map<string, number[]>();
  /** External id (Revit UniqueId / IFC GlobalId — what issues and clashes are anchored to) → object. */
  private externals = new Map<string, number[]>();
  /** Level / storey value → objects (층 필터). */
  private levelMap = new Map<string, number[]>();
  /** 물량(QTO): 요소 속성이 있는 객체만(잎 객체). */
  private qIds: number[] = [];
  private qNum: number[][] = [[], [], []];
  private qText: Record<QtyTextField, number[]> = Object.fromEntries(QTY_TEXT_FIELDS.map(f => [f, []])) as unknown as Record<QtyTextField, number[]>;
  private qStrings: string[] = [];
  private qStringIds = new Map<string, number>();

  /** Add one shard (objects must be added once, all before `seal`). */
  addShard(shard: Shard): void {
    const vocabIds = this.vocabIds;
    if (!vocabIds) throw new Error('Index is sealed');
    const entries = this.entries as number[], objects = this.objects as number[], starts = this.starts as number[];
    const entry = (text: string) => {
      let v = vocabIds.get(text);
      if (v === undefined) { v = this.vocab.length; this.vocab.push(text); vocabIds.set(text, v); }
      return v;
    };
    for (const [key, obj] of Object.entries(shard)) {
      const id = Number(key);
      if (!Number.isSafeInteger(id)) continue;
      const seen = new Set<number>();
      let level: string | null = null;
      let isElement = false, vol = NaN, area = NaN, len = NaN;
      const text: Partial<Record<QtyTextField, string>> = {};
      for (const [group, label, value, unit] of obj.p) {
        const v = entry(`${label} ${typeof value === 'number' ? value : String(value)}${unit ? ` ${unit}` : ''}`.toLowerCase());
        if (!seen.has(v)) { seen.add(v); entries.push(v); }
        const lab = String(label).trim();
        if (level === null && LEVEL_LABEL.test(lab) && value !== '' && value != null) level = String(value).trim();
        if (value === '' || value == null) continue;
        if (GUID_LABEL.test(lab)) { const g = `${lab.toLowerCase()} ${String(value)}`, l = this.guids.get(g); if (!l) this.guids.set(g, [id]); else if (l[l.length - 1] !== id) l.push(id); }
        const inElement = ELEMENT_GROUP.test(String(group).trim());
        if (inElement) {
          isElement = true;
          if (Number.isNaN(vol) && VOL_LABEL.test(lab)) vol = siValue(value, unit);
          else if (Number.isNaN(area) && AREA_LABEL.test(lab)) area = siValue(value, unit);
          else if (Number.isNaN(len) && LEN_LABEL.test(lab)) len = siValue(value, unit);
        }
        const f = QTY_LABEL[lab.toLowerCase()];
        // 범주·패밀리·유형은 요소 칸의 것만(패밀리 묶음 노드의 「범주」는 패밀리 이름이라 쓰지 않음).
        if (f && !text[f] && (inElement || !['cat', 'fam', 'type'].includes(f))) text[f] = String(value).trim();
        else if (!text.mat && MATERIAL_LABEL.test(lab)) text.mat = materialName(value);
      }
      if (isElement) {
        if (level) text.level = level;
        this.qIds.push(id);
        this.qNum[0].push(vol); this.qNum[1].push(area); this.qNum[2].push(len);
        for (const f of QTY_TEXT_FIELDS) {
          const t = text[f];
          let n = -1;
          if (t && t !== 'YYYY-MM-DD') { n = this.qStringIds.get(t) ?? -1; if (n < 0) { n = this.qStrings.length; this.qStrings.push(t); this.qStringIds.set(t, n); } }
          this.qText[f].push(n);
        }
      }
      if (level) { const list = this.levelMap.get(level); if (list) list.push(id); else this.levelMap.set(level, [id]); }
      if (obj.x) { entries.push(entry(`external id ${obj.x}`.toLowerCase())); const l = this.externals.get(obj.x); if (l) l.push(id); else this.externals.set(obj.x, [id]); }
      objects.push(id);
      starts.push(entries.length);
    }
  }

  /** After the last shard: drop the build-time lookup and pack the lists (≈12M entries for 250k objects). */
  seal(): void {
    this.vocabIds = null;
    this.objects = Int32Array.from(this.objects);
    this.starts = Int32Array.from(this.starts);
    this.entries = Int32Array.from(this.entries);
  }

  get size(): number { return this.objects.length; }

  /** 물량(QTO) 칸 — 요소 속성이 있는 객체마다 분류·구조물·공종·부위·재료·층·IPS 코드와 체적·면적·길이(SI). */
  quantities(): QtyColumns {
    return {
      ids: Int32Array.from(this.qIds),
      vol: Float64Array.from(this.qNum[0]), area: Float64Array.from(this.qNum[1]), len: Float64Array.from(this.qNum[2]),
      text: Object.fromEntries(QTY_TEXT_FIELDS.map(f => [f, Int32Array.from(this.qText[f])])) as unknown as Record<QtyTextField, Int32Array>,
      strings: this.qStrings,
    };
  }

  /** Level / storey values with their object counts, in natural order. */
  levels(): { value: string; count: number }[] {
    return [...this.levelMap.entries()].map(([value, ids]) => ({ value, count: ids.length }))
      .sort((a, b) => a.value.localeCompare(b.value, undefined, { numeric: true, sensitivity: 'base' }));
  }

  /** The objects on one level. */
  levelObjects(value: string): number[] { return [...(this.levelMap.get(value) ?? [])]; }

  /**
   * The objects of these external ids (ids not in the model are left out). One external id can have several objects when
   * the same model is attached twice (a .rvt and its .nwc) — all of them, in dbId order; the page picks the one it shows.
   */
  findExternal(ids: readonly string[]): Record<string, number[]> {
    const out: Record<string, number[]> = {};
    for (const x of ids) { const l = this.externals.get(x); if (l) out[x] = l; }
    return out;
  }

  /**
   * Objects having one of these exact "label value" entries (case-insensitive, but GUID values by exact case), per entry — e.g. 'IfcGUID 1YtB3…' to find the
   * objects of another model's links (4D/5D) in this one.
   */
  lookup(wanted: string[]): Record<string, number[]> {
    const out: number[][] = wanted.map(() => []), pos = new Map<string, number[]>();
    wanted.forEach((w, i) => {
      const g = GUID_ENTRY.exec(w), low = w.toLowerCase();
      if (g) out[i] = [...(this.guids.get(`${g[1].toLowerCase()} ${g[2]}`) ?? [])];
      else { const l = pos.get(low); if (l) l.push(i); else pos.set(low, [i]); }
    });
    const slot = new Int32Array(this.vocab.length).fill(-1);
    for (let v = 0; v < this.vocab.length; v++) { const l = pos.get(this.vocab[v]); if (l) slot[v] = l[0]; }
    for (let o = 0; o < this.objects.length; o++) {
      for (let i = this.starts[o]; i < this.starts[o + 1]; i++) { const k = slot[this.entries[i]]; if (k >= 0) out[k].push(this.objects[o]); }
    }
    for (const l of pos.values()) for (const i of l.slice(1)) out[i] = out[l[0]]; // 대소문자만 다른 같은 물음
    return Object.fromEntries(wanted.map((w, i) => [w, out[i]]));
  }

  /** Objects whose properties contain every term (case-insensitive substring of "label value"). */
  search(query: string): number[] {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const hit = terms.map(t => {
      const marks = new Uint8Array(this.vocab.length);
      let any = false;
      for (let v = 0; v < this.vocab.length; v++) if (this.vocab[v].includes(t)) { marks[v] = 1; any = true; }
      return any ? marks : null;
    });
    if (hit.some(m => m === null)) return [];
    const out: number[] = [];
    for (let o = 0; o < this.objects.length; o++) {
      const from = this.starts[o], to = this.starts[o + 1];
      let all = true;
      for (const marks of hit as Uint8Array[]) {
        let found = false;
        for (let i = from; i < to; i++) if (marks[this.entries[i]]) { found = true; break; }
        if (!found) { all = false; break; }
      }
      if (all) out.push(this.objects[o]);
    }
    return out.sort((a, b) => a - b);
  }
}
