import { useEffect, useMemo, useRef, useState } from 'react';
import { STRIP_PART_LABEL, bridgeStrip, spanSlot, type Strip, type StripPart } from '../../lib/sim45d/bridgeStrip';
import { WORK_STATUS_LABEL, WORK_STATUS_ORDER, donePct, statusAt, type StatusBook, type WorkStatus } from '../../lib/sim45d/workStatus';
import type { P6Schedule } from '../../lib/p6/schedule';
import { fmtDay } from './ProgressChart';
import type { Sim45d } from './useSim45d';

/** 부위마다 세로 자리와 높이(px). 옆에서 본 다리: 위부터 상판·공동구, 거더, 코핑, 기둥, 기초. */
const ROWS: Record<StripPart, { y: number; h: number }> = { deck: { y: 4, h: 5 }, girder: { y: 11, h: 9 }, coping: { y: 22, h: 5 }, pier: { y: 27, h: 14 }, found: { y: 41, h: 7 } };
const PARTS = Object.keys(ROWS) as StripPart[];
const HEIGHT = 63, LEFT = 14, RIGHT = 14;

interface Cell { key: string; place: string; part: StripPart; x: number; w: number; slot: number; codes: readonly string[]; status: WorkStatus }

export function useBridgeStrip(schedule: P6Schedule | null): Strip | null {
  return useMemo(() => (schedule ? bridgeStrip(schedule) : null), [schedule]);
}

/** 다리 띠(D55): 다리 전체를 옆에서 본 한 줄 그림. 색은 3D 와 같은 기준일 상태, 누르면 그 부재로 간다. */
export function BridgeStrip({ strip, sim, onPick, onClose }: { strip: Strip; sim: Sim45d; onPick: (codes: string[]) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const [at, setAt] = useState<string | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { book, time, selected } = sim;
  const n = strip.supports.length, pitch = (width - LEFT - RIGHT) / Math.max(1, n - 1);
  const cells = useMemo(() => {
    const out: Cell[] = [];
    if (!book) return out;
    const add = (place: string, part: StripPart, slot: number, x: number, w: number) => {
      const codes = strip.cells.get(`${place}|${part}`);
      if (codes) out.push({ key: `${place}|${part}`, place, part, x, w, slot, codes, status: worst(book, codes, time) });
    };
    strip.supports.forEach((p, i) => {
      const cx = LEFT + i * pitch;
      for (const [part, wide] of [['coping', Math.min(pitch * 0.72, 18)], ['pier', Math.min(pitch * (p[0] === 'A' ? 0.6 : 0.32), p[0] === 'A' ? 14 : 8)], ['found', Math.min(pitch * 0.8, 20)]] as const) add(p, part, i, cx - wide / 2, wide);
    });
    for (const s of strip.spans) { const i = spanSlot(strip, s), x = LEFT + i * pitch; for (const part of ['deck', 'girder'] as const) add(`S${s}`, part, i, x + 1, Math.max(2, pitch - 2)); }
    return out;
  }, [strip, book, time, pitch]);
  const byKey = useMemo(() => new Map(cells.map((c) => [c.key, c])), [cells]);
  const chosen = useMemo(() => new Set(cells.filter((c) => c.codes.some((x) => selected.has(x))).map((c) => c.key)), [cells, selected]);
  const hot = at ? byKey.get(at) ?? null : null;

  /** 가리킨 곳에서 가장 가까운 칸 — 칸이 작아 바로 위가 아니어도 잡는다. */
  const near = (e: React.PointerEvent | React.MouseEvent): string | null => {
    const r = box.current!.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    let best: Cell | null = null, d = 18;
    for (const c of cells) {
      const row = ROWS[c.part], dx = Math.max(c.x - x, 0, x - c.x - c.w), dy = Math.max(row.y - y, 0, y - row.y - row.h), v = dx + dy;
      if (v < d) { d = v; best = c; }
    }
    return best?.key ?? null;
  };
  const move = (dx: number, dy: number) => {
    const c = hot ?? cells[0];
    if (!c) return;
    if (dy) { const parts = PARTS.slice(PARTS.indexOf(c.part)).slice(1), up = PARTS.slice(0, PARTS.indexOf(c.part)).reverse(); const to = (dy > 0 ? parts : up).map((p) => cells.find((x) => x.part === p && Math.abs(x.slot - c.slot) <= 1)).find(Boolean); if (to) setAt(to.key); return; }
    const row = cells.filter((x) => x.part === c.part).sort((a, b) => a.slot - b.slot), i = row.findIndex((x) => x.key === c.key), to = row[i + dx];
    if (to) setAt(to.key);
  };
  const tipX = hot ? Math.min(width - 130, Math.max(130, hot.x + hot.w / 2)) : 0;
  return (
    <section className="sim-strip" aria-label="교량 시공현황도">
      <div className="sim-strip__box" ref={box} tabIndex={0} role="application" aria-label={`교량 시공현황도: 방향키로 개소·부위를 이동하고 Enter로 3D에서 확인합니다${hot ? ` — ${hot.place} ${STRIP_PART_LABEL[hot.part]} ${WORK_STATUS_LABEL[hot.status]}` : ''}`}
        onPointerMove={(e) => setAt(near(e))} onPointerLeave={() => setAt(null)}
        onClick={(e) => { const k = near(e), c = k ? byKey.get(k) : null; if (c) onPick([...c.codes]); }}
        onKeyDown={(e) => {
          const go = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
          if (go) { e.preventDefault(); move(go[0], go[1]); } else if (e.key === 'Enter' && hot) { e.preventDefault(); onPick([...hot.codes]); }
        }}>
        <svg width={width} height={HEIGHT} aria-hidden>
          {cells.map((c) => (
            <rect key={c.key} x={c.x} y={ROWS[c.part].y} width={c.w} height={ROWS[c.part].h} rx={c.part === 'girder' || c.part === 'deck' ? 1.5 : 1}
              className={`sim-strip__cell is-${c.status}${chosen.has(c.key) ? ' is-chosen' : ''}${at === c.key ? ' is-hot' : ''}`} />
          ))}
          {strip.supports.map((p, i) => {
            const no = Number(p.slice(1)), own = hot && (hot.place === p || (hot.place[0] === 'S' && hot.slot === i));
            return p && (p[0] === 'A' || no % 5 === 0 || pitch > 34 || own)
              ? <text key={p} x={LEFT + i * pitch} y={HEIGHT - 4} className={own ? 'is-hot' : undefined}>{p}</text> : null;
          })}
        </svg>
        {hot && book && (
          <div className="sim-strip__tip" style={{ left: tipX }} role="presentation">
            <strong>{hot.place} {STRIP_PART_LABEL[hot.part]}</strong>
            {hot.codes.slice(0, 4).map((code) => {
              const a = book.byCode.get(code);
              if (!a) return null;
              const s = statusAt(book, a, time), pct = donePct(book, a, time);
              return <span key={code}><i className={`sim-dot is-${s}`} />{a.name} · {WORK_STATUS_LABEL[s]}{pct !== null && s !== 'done' && ` ${pct}%`}<small>계획 {fmtDay(a.planStart)} ~ {fmtDay(a.planEnd)}</small></span>;
            })}
          </div>
        )}
      </div>
      <button type="button" className="sim-strip__x" onClick={onClose} aria-label="시공현황도 접기" title="시공현황도 접기 — 「더보기」에서 다시 표시합니다">✕</button>
    </section>
  );
}

function worst(book: StatusBook, codes: readonly string[], time: number): WorkStatus {
  let at = WORK_STATUS_ORDER.length - 1;
  for (const c of codes) { const a = book.byCode.get(c); if (a) at = Math.min(at, WORK_STATUS_ORDER.indexOf(statusAt(book, a, time))); }
  return WORK_STATUS_ORDER[at];
}
