// 경간별로 나누기(사용자 12-29 「경간별로 나눠서 진행해」): 실제 P6 는 거더 거치·공동구가 노선마다 작업 하나라 다리 공사비의 절반이 한 작업에 있다.
// 확정 공정표를 읽은 뒤 그 작업을 경간 작업으로 펼친다 — 코드 '원작업#S12', 이름 'WPC거더 거치 S12'. 그다음은 모두 보통 작업처럼 돈다:
// 수량분개(경간 길이가 맞는 거더), 공사일보(끝낸 경간), 공정률, 4D 색칠, 기성(거더 본수), 부재 정보.
// P6 파일은 바꾸지 않는다. 모델·P6 로 내보내는 코드는 늘 원작업 코드(baseCode). 계획 날짜는 경간 번호 순으로 길이에 비례해 나눈다(P6 에 순서가 없어 가정).
// 순수 함수.
import { partOf, placeOf, spanOf, spansOfName } from './autolink.js';
import type { P6Activity, P6Schedule } from '../p6/schedule';
import type { Cell } from './qtyTable';

export interface SpanItem { id: string; length: number }
export interface SpanPlan {
  /** 경간 길이의 출처(산출서 쪽 또는 모델). */
  source: string;
  items: SpanItem[];
  /** 펼칠 작업 → 그 작업이 맡는 경간. */
  acts: Record<string, string[]>;
}

const SEP = '#';
export const spanCode = (code: string, span: string) => `${code}${SEP}${span}`;
/** 경간 작업 코드 → P6 의 작업 코드(보통 코드는 그대로). */
export const baseCode = (code: string) => { const i = code.lastIndexOf(`${SEP}S`); return i > 0 ? code.slice(0, i) : code; };
export const spanIdOf = (code: string): string | null => { const i = code.lastIndexOf(`${SEP}S`); return i > 0 ? code.slice(i + 1) : null; };
const spanNo = (id: string) => Number(id.replace(/^S/i, ''));
/** 이어진 번호를 줄여서: S3~S12 · S15. */
export function spanRange(ids: readonly string[]): string {
  const n = [...new Set(ids.map(spanNo))].sort((a, b) => a - b), out: string[] = [];
  for (let i = 0; i < n.length; i++) { let j = i; while (n[j + 1] === n[j] + 1) j++; out.push(j > i ? `S${n[i]}~S${n[j]}` : `S${n[i]}`); i = j; }
  return out.join(' · ');
}

/** 경간 작업만 여럿이고 원작업이 하나면 한 이름으로: 「거더 거치 S3~S47」. 아니면 ''. */
export function spansTitle(acts: readonly { code: string; name: string }[]): string {
  const ids = acts.map((a) => spanIdOf(a.code));
  if (acts.length < 2 || ids.some((x) => !x) || new Set(acts.map((a) => baseCode(a.code))).size > 1) return '';
  return `${acts[0].name.slice(0, -ids[0]!.length).trim()} ${spanRange(ids as string[])}`;
}

const pad = (n: number) => String(n).padStart(2, '0');
const parse = (s: string | null) => { const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(s ?? ''); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0)) : null; };
const text = (t: number) => { const d = new Date(t); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
/** 기간의 a~b(0~1) 토막. */
function slice(start: string | null, finish: string | null, a: number, b: number): [string | null, string | null] {
  const s = parse(start), f = parse(finish);
  if (s === null || f === null) return [start, finish];
  return [text(s + (f - s) * a), text(s + (f - s) * b)];
}

/** 확정 공정표의 작업을 경간 작업으로 펼친다. 계획이 없거나 맞는 작업이 없으면 그대로. */
export function expandSpans(s: P6Schedule, plan: SpanPlan | null | undefined): P6Schedule {
  if (!plan) return s;
  const len = new Map(plan.items.map((x) => [x.id, x.length])), kids = new Map<string, string[]>();
  const activities = s.activities.flatMap((a): P6Activity[] => {
    const ids = (plan.acts[a.code] ?? []).filter((id) => (len.get(id) ?? 0) > 0);
    if (ids.length < 2 || a.taskType !== 'TT_Task') return [a];
    const total = ids.reduce((n, id) => n + len.get(id)!, 0);
    let at = 0;
    kids.set(a.code, ids);
    return ids.map((id): P6Activity => {
      const share = len.get(id)! / total, from = at, to = at + share;
      at = to;
      const [plannedStart, plannedFinish] = slice(a.plannedStart, a.plannedFinish, from, to);
      const [start, finish] = a.actualStart ? [a.start, a.finish] : slice(a.start, a.finish, from, to);
      return { ...a, taskId: `${a.taskId}${SEP}${id}`, code: spanCode(a.code, id), name: `${a.name} ${id}`, plannedStart, plannedFinish, start, finish,
        durationDays: Math.round(a.durationDays * share * 100) / 100, remainingDays: Math.round(a.remainingDays * share * 100) / 100,
        // 금액 칸(계약금액 등)은 길이대로 나눈다 — 합은 그대로
        udfs: Object.fromEntries(Object.entries(a.udfs).map(([k, v]) => [k, typeof v === 'number' && /금액|공사비/.test(k) ? v * share : v])),
        span: { id, length: len.get(id)!, of: a.code } };
    });
  });
  if (!kids.size) return s;
  const end = (code: string, last: boolean) => { const ids = kids.get(code); return ids ? spanCode(code, last ? ids[ids.length - 1] : ids[0]) : code; };
  const relations = s.relations.map((r) => ({ ...r, pred: end(r.pred, r.type === 'FS' || r.type === 'FF'), succ: end(r.succ, r.type === 'FF' || r.type === 'SF') }));
  for (const [code, ids] of kids) for (let i = 1; i < ids.length; i++) relations.push({ pred: spanCode(code, ids[i - 1]), succ: spanCode(code, ids[i]), type: 'FS', lagDays: 0 });
  return { ...s, activities, relations };
}

/**
 * 원작업에 적어 둔 실적(펼치기 전 일보)을 경간마다 같은 값으로 — 합이 그대로다. 경간에 따로 적은 것이 있으면 그것.
 * 진도율 없이 시작만 적은 것은 옮기지 않는다: 어느 경간인지 모르므로 모든 경간이 시작된 것으로 보일 뿐이다.
 */
export function spreadBase<T extends { finish: string | null; marks?: readonly unknown[] }>(byCode: ReadonlyMap<string, T>, codes: Iterable<string>): Map<string, T> {
  const out = new Map(byCode);
  for (const c of codes) { const b = baseCode(c), v = b !== c && !out.has(c) ? byCode.get(b) : undefined; if (v && (v.finish || v.marks?.length)) out.set(c, v); }
  return out;
}

/** 산출서에서 경간 길이를 읽을 쪽(받침 집계표의 구분 칸 「S12 L= 35.0 m」). */
export const SPAN_PAGE = /받침\s*(?:수량|철근)?\s*집계표|교좌면\s*철근/;

/** 경간 길이 표들: 번호가 되돌아가면 새 표. */
export function parseSpanLengths(pages: readonly { page: number; cells: Cell[] }[]): { from: number; to: number; items: SpanItem[] }[] {
  const out: { from: number; to: number; items: SpanItem[] }[] = [];
  let last = Infinity;
  for (const p of pages) {
    const line = [...p.cells].sort((a, b) => b[1] - a[1] || a[0] - b[0]).reduce<{ y: number; s: string }[]>((rows, c) => {
      const r = rows[rows.length - 1];
      if (r && Math.abs(r.y - c[1]) <= 2.5) r.s += ` ${c[3]}`; else rows.push({ y: c[1], s: c[3] });
      return rows;
    }, []).map((r) => r.s).join('\n');
    for (const m of line.matchAll(/(?:^|[^A-Za-z0-9])S\s*(\d{1,3})\s*L\s*=\s*([\d.]+)\s*m/g)) {
      const no = Number(m[1]), length = Number(m[2]);
      if (!(length > 0)) continue;
      if (no <= last) out.push({ from: p.page, to: p.page, items: [] });
      const t = out[out.length - 1];
      if (!t.items.some((x) => x.id === `S${no}`)) t.items.push({ id: `S${no}`, length });
      t.to = p.page; last = no;
    }
  }
  return out;
}

/** 내역의 거더 길이 → 이 대상 본수. */
export type GirderNeed = ReadonlyMap<number, number>;
const NEAR = 1; // 산출서는 L=27.7 거더를 27.5 로 센다
const lengthKey = (need: GirderNeed, length: number) => [...need.keys()].filter((l) => Math.abs(l - length) <= NEAR).sort((a, b) => Math.abs(a - length) - Math.abs(b - length))[0];

/**
 * 이 대상의 경간 표: 경간마다 거더 k본(정수)일 때 길이별 본수가 내역과 모두 맞는 표. 거더 길이가 아닌 경간(사재교·하로교)은 거더 경간에서 뺀다.
 */
export function pickSpans(tables: readonly { items: SpanItem[] }[], need: GirderNeed): { index: number; girders: string[]; perSpan: number } | null {
  if (!need.size) return null;
  for (const [index, t] of tables.entries()) {
    const count = new Map<number, string[]>();
    for (const x of t.items) { const l = lengthKey(need, x.length); if (l !== undefined) (count.get(l) ?? count.set(l, []).get(l)!).push(x.id); }
    const ks = [...need].map(([l, q]) => q / (count.get(l)?.length ?? 0));
    const k = Math.round(ks[0]);
    if (k >= 1 && ks.every((v) => Math.abs(v - k) < 0.02)) return { index, perSpan: k, girders: t.items.filter((x) => lengthKey(need, x.length) !== undefined).map((x) => x.id) };
  }
  return null;
}

/** 특수 경간(사재교·하로교) 작업이 하나면 그 코드. */
export const specialAct = (activities: readonly { code: string; name: string }[]) => { const hit = activities.filter((a) => /사재교|하로교/.test(a.name)); return hit.length === 1 ? hit[0].code : null; };

/** 펼칠 작업: 이름에 경간이 없고 그 종류의 작업이 하나뿐인 거더 거치(거더 경간) · 공동구(모든 경간). */
export function spanActs(activities: readonly { code: string; name: string }[], all: readonly string[], girders: readonly string[]): Record<string, string[]> {
  const one = (re: RegExp, not?: RegExp) => { const hit = activities.filter((a) => re.test(a.name) && !not?.test(a.name)); return hit.length === 1 && !spansOfName(hit[0].name) ? hit[0].code : null; };
  const erect = one(/거치/, /제작장|제작\s*\(/), deck = one(/공동구|슬래브|상판/);
  return { ...(erect && girders.length > 1 ? { [erect]: [...girders] } : {}), ...(deck && all.length > 1 ? { [deck]: [...all] } : {}) };
}

interface SpanObject { id: number | string; label?: string; name?: string; type?: string; comment?: string; center?: readonly [number, number] }
/**
 * 객체의 경간: 이름(객체명칭·주석)에 있으면 그것. 없으면 위치로 — 교대·교각의 평면 위치를 번호 순으로 잇고, 객체가 놓인 토막(P2~P3 = S3).
 * 위치는 형상 계산을 한 모델만 있다(build-model-volumes).
 */
export function objectSpans(objects: readonly SpanObject[]): Map<string, { id: string; by: 'name' | 'place' }> {
  const out = new Map<string, { id: string; by: 'name' | 'place' }>();
  // 교각 위치는 기둥 → 코핑 → 교대 → 기초 순으로 믿는다(말뚝 이름의 교각 번호가 틀린 모델이 있었다)
  const TRUST = ['pier', 'coping', 'abutment', 'foundation'];
  const at = new Map<string, { x: number; y: number; n: number; rank: number }>();
  for (const o of objects) {
    const place = [o.label, o.comment, o.type, o.name].map((t) => placeOf(t)).find(Boolean), rank = TRUST.indexOf([o.label, o.name, o.type, o.comment].map((t) => partOf(t)).find(Boolean) ?? '');
    if (!place || !o.center || rank < 0) continue;
    let c = at.get(place);
    if (!c || rank < c.rank) at.set(place, c = { x: 0, y: 0, n: 0, rank }); else if (rank > c.rank) continue;
    c.x += o.center[0]; c.y += o.center[1]; c.n++;
  }
  const piers = [...at].filter(([p]) => p[0] === 'P').map(([p, c]) => ({ no: Number(p.slice(1)), x: c.x / c.n, y: c.y / c.n })).sort((a, b) => a.no - b.no);
  const last = piers.at(-1)?.no ?? 0;
  const line = [...(at.has('A1') ? [{ no: 0, x: at.get('A1')!.x / at.get('A1')!.n, y: at.get('A1')!.y / at.get('A1')!.n }] : []), ...piers,
    ...(at.has('A2') ? [{ no: last + 1, x: at.get('A2')!.x / at.get('A2')!.n, y: at.get('A2')!.y / at.get('A2')!.n }] : [])];
  // 교대가 모델에 없으면(상선 끝) 마지막 교각 너머도 그 다음 경간으로 본다
  const place = ([x, y]: readonly [number, number]): number | null => {
    let best: number | null = null, d = Infinity;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      if (b.no !== a.no + 1) continue;
      const vx = b.x - a.x, vy = b.y - a.y, t = ((x - a.x) * vx + (y - a.y) * vy) / Math.max(1e-9, vx * vx + vy * vy);
      const over = t < 0 ? -t : t > 1 ? t - 1 : 0, k = Math.min(1, Math.max(0, t));
      const dist = Math.hypot(x - (a.x + vx * k), y - (a.y + vy * k));
      if (dist < d) { d = dist; best = over > 0.05 && i === line.length - 1 && t > 1 && !at.has('A2') ? b.no + 1 : over > 0.05 && i === 1 && t < 0 ? Math.max(1, a.no) : b.no; }
    }
    return d < 200 ? best : null;
  };
  for (const o of objects) {
    const named = spanOf(o.label) ?? spanOf(o.comment);
    if (named !== null) { out.set(String(o.id), { id: `S${named}`, by: 'name' }); continue; }
    const n = o.center && line.length > 1 ? place(o.center) : null;
    if (n !== null) out.set(String(o.id), { id: `S${n}`, by: 'place' });
  }
  return out;
}

/**
 * 저장한 BIM 연결을 경간 작업으로(또는 계획이 없어졌으면 원작업으로) 옮긴다. 그 작업이 맡지 않는 경간의 부재(사재교·하로교의 받침)는
 * special(특수 경간 작업)로. 경간을 모르는 객체는 원작업 코드로 남아 연결되지 않은 것으로 보인다.
 */
export function spanLinks<L extends { ext: string; ifcGuid: string; code: string }>(links: readonly L[], objects: readonly (SpanObject & { ext: string; ifcGuid: string })[], plan: SpanPlan | null, special?: string | null): { links: L[]; unknown: number } {
  const spans = objectSpans(objects), byKey = new Map<string, string>();
  for (const o of objects) { const s = spans.get(String(o.id)); if (!s) continue; if (o.ifcGuid) byKey.set(`g:${o.ifcGuid}`, s.id); if (o.ext) byKey.set(`e:${o.ext}`, s.id); }
  let unknown = 0;
  const out = links.map((l) => {
    const code = baseCode(l.code), ids = plan?.acts[code];
    if (!ids) return code === l.code ? l : { ...l, code };
    const id = byKey.get(`g:${l.ifcGuid}`) ?? byKey.get(`e:${l.ext}`);
    if (id && !ids.includes(id) && special) return { ...l, code: special };
    if (!id || !ids.includes(id)) { unknown++; return { ...l, code }; }
    return { ...l, code: spanCode(code, id) };
  });
  return { links: out, unknown };
}

const lengthIn = (s: string) => { const m = /(\d+(?:\.\d+)?)\s*m\b/i.exec(s.replace(/_/g, ' ')) ?? /L\s?(\d+(?:\.\d+)?)/.exec(s); return m ? Number(m[1]) : null; };
/** 모델에서 경간 길이(거더 이름 'WPC_40m_우_1' · 'WPC_B6.0L27.7') — 산출서에 표가 없을 때. */
function modelSpans(objects: readonly SpanObject[]): SpanItem[] {
  const spans = objectSpans(objects), len = new Map<string, number>();
  for (const o of objects) {
    const id = spans.get(String(o.id))?.id;
    if (!id || !/WPC|PSC|거더/i.test(`${o.name} ${o.type}`) || /가로보/.test(`${o.name}`)) continue;
    const l = lengthIn(o.name ?? '') ?? lengthIn(o.type ?? '');
    if (l && l > 5) len.set(id, l);
  }
  return [...len].map(([id, length]) => ({ id, length })).sort((a, b) => spanNo(a.id) - spanNo(b.id));
}

/** 경간 계획 만들기: 산출서의 경간 길이(내역 본수와 맞는 표) → 없으면 모델의 거더 이름. 맞는 것이 없거나 펼칠 작업이 없으면 null. */
export function buildSpanPlan(x: { tables: readonly { from: number; to: number; items: SpanItem[] }[]; file: string; need: GirderNeed; activities: readonly { code: string; name: string }[]; objects?: readonly SpanObject[] }): SpanPlan | null {
  const hit = pickSpans(x.tables, x.need), t = hit && x.tables[hit.index];
  const items = t ? t.items : pickSpans([{ items: modelSpans(x.objects ?? []) }], x.need) ? modelSpans(x.objects ?? []) : [];
  const girders = hit ? hit.girders : items.map((i) => i.id);
  const acts = spanActs(x.activities, items.map((i) => i.id), girders);
  if (!Object.keys(acts).length) return null;
  return { source: t ? `${x.file} ${t.from}~${t.to}쪽 경간 길이` : '모델의 거더 이름', items, acts };
}

/** 경간 작업을 원작업으로 되돌린 목록(모델·P6 로 내보낼 때): 코드·이름은 원작업, 기간은 전체. */
export function p6Activities(s: Pick<P6Schedule, 'activities'>): { code: string; name: string; start: string | null; finish: string | null }[] {
  const out = new Map<string, { code: string; name: string; start: string | null; finish: string | null }>();
  for (const a of s.activities) {
    const code = a.span?.of ?? a.code, cur = out.get(code);
    if (!cur) { out.set(code, { code, name: a.span ? a.name.slice(0, -a.span.id.length).trim() : a.name, start: a.start, finish: a.finish }); continue; }
    if (a.start && (!cur.start || a.start < cur.start)) cur.start = a.start;
    if (a.finish && (!cur.finish || a.finish > cur.finish)) cur.finish = a.finish;
  }
  return [...out.values()];
}
