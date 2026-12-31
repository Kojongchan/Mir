/**
 * 하중표 읽기(D57) — 순수 계산. 표에 없는 자리는 늘 안전한 쪽: 두 줄 사이는 더 작은 값, 표 밖은 「못 든다」.
 * 하중표의 값(정격총하중)에는 훅 블록·와이어 같은 달기기구 무게가 들어 있으므로, 부재 무게 + 달기기구 무게와 견준다.
 */
import type { ChartColumn, Crane } from './machines';

/** 모델 각도의 반올림만큼(m). */
const SLACK = 0.05;

/** 이 붐 길이로 이 작업 반경에서 들 수 있는 무게 t — 표 밖이면 null. */
export function ratedAt(col: ChartColumn, radius: number): number | null {
  const { radii, loads } = col;
  if (!radii.length || radius < radii[0] - SLACK || radius > radii[radii.length - 1] + 1e-6) return null;
  const i = radii.findIndex((r) => r >= radius - 1e-6);
  if (i <= 0 || radii[i] - radius < 1e-6) return loads[Math.max(i, 0)];
  return Math.min(loads[i - 1], loads[i]);
}

/** 이 붐 길이로 이 무게를 들 수 있는 반경의 범위 — 없으면 null. */
export function reachOf(col: ChartColumn, need: number): { from: number; to: number } | null {
  const first = col.loads.findIndex((v) => v >= need);
  if (first < 0) return null;
  let last = first;
  while (last + 1 < col.loads.length && col.loads[last + 1] >= need) last++;
  return { from: col.radii[first], to: col.radii[last] };
}

/** 어떤 붐 길이로든 이 무게를 가장 멀리 들 수 있는 반경(없으면 0). */
export const farthest = (m: Crane, need: number): number => Math.max(0, ...m.chart.columns.map((c) => reachOf(c, need)?.to ?? 0));

/** 바닥에 그릴 하중 원: 반경마다 드는 무게. 서로 `gap` m 보다 가까운 줄은 건너뛰되 마지막 줄은 남긴다. */
export function rings(col: ChartColumn, need: number, gap: number): { radius: number; load: number; ok: boolean }[] {
  const out: { radius: number; load: number; ok: boolean }[] = [];
  col.radii.forEach((radius, i) => {
    const last = i === col.radii.length - 1;
    if (out.length && radius - out[out.length - 1].radius < gap) { if (!last) return; out.pop(); }
    out.push({ radius, load: col.loads[i], ok: col.loads[i] >= need });
  });
  return out;
}

/** 실제로 들어오는 장비의 하중표를 끼운 크레인: 붐 길이는 넣은 표대로, 모양과 붐 끝은 가장 가까운 길이의 것에 길이 차이만 더한다. */
export function withChart(m: Crane, name: string, columns: ChartColumn[]): Crane {
  const near = columns.map((c) => m.boom.lengths.reduce((b, l, i) => (Math.abs(l - c.length) < Math.abs(m.boom.lengths[b] - c.length) ? i : b), 0));
  return {
    ...m,
    boom: { ...m.boom, lengths: columns.map((c) => c.length), draw: near, head: near.map((k, i) => [m.boom.head[k][0] + columns[i].length - m.boom.lengths[k], m.boom.head[k][1]]) },
    bodies: m.bodies.map((b) => (b.slide ? { ...b, slide: near.map((k) => b.slide![k]) } : b)),
    chart: { setup: {}, source: name, url: null, consulted: '', columns },
  };
}

/**
 * 사람이 넣은 하중표(엑셀에서 붙여 넣기): 첫 줄은 붐 길이, 첫 칸은 작업 반경. 숫자가 아닌 칸(–, 빈칸)은 「없음」.
 * 실제로 들어오는 장비의 하중표로 바꿔 검토할 때 쓴다. 읽지 못하면 이유를 던진다.
 */
export function parseChart(text: string): ChartColumn[] {
  const rows = text.split(/\r?\n/).map((l) => l.split(l.includes('\t') ? '\t' : /[,;]|\s{2,}/).map((c) => c.trim())).filter((r) => r.some(Boolean));
  const num = (s: string | undefined) => { const v = Number((s ?? '').replace(/[^\d.-]/g, '')); return s && /\d/.test(s) && Number.isFinite(v) ? v : null; };
  if (rows.length < 2) throw new Error('첫 행에 붐 길이, 다음 행부터 작업반경과 정격총하중이 있어야 합니다.');
  const lengths = rows[0].slice(1).map(num);
  if (!lengths.some((v) => v !== null)) throw new Error('첫 행에서 붐 길이(m)를 읽지 못했습니다.');
  const columns = lengths.map((length) => ({ length: length ?? NaN, radii: [] as number[], loads: [] as number[] }));
  for (const r of rows.slice(1)) {
    const radius = num(r[0]);
    if (radius === null) continue;
    columns.forEach((c, i) => { const load = num(r[i + 1]); if (load !== null && load > 0) { c.radii.push(radius); c.loads.push(load); } });
  }
  const good = columns.filter((c) => Number.isFinite(c.length) && c.radii.length).sort((a, b) => a.length - b.length);
  if (!good.length) throw new Error('정격총하중 값을 읽지 못했습니다.');
  for (const c of good) {
    const order = c.radii.map((_, i) => i).sort((a, b) => c.radii[a] - c.radii[b]);
    [c.radii, c.loads] = [order.map((i) => c.radii[i]), order.map((i) => c.loads[i])];
    if (c.radii.some((r, i) => i > 0 && r === c.radii[i - 1])) throw new Error(`붐 ${c.length} m에 같은 작업반경이 중복되어 있습니다.`);
  }
  return good;
}
