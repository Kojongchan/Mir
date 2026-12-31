import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { ratedAt } from '../../lib/equip/chart';
import { rayHit } from '../../lib/equip/heights';
import { CHECK_NAME, bearing, needOf, norm, spotOf, type Check } from '../../lib/equip/lift';
import type { Vec3 } from '../../lib/equip/machines';
import { headAt, rad } from '../../lib/equip/rig';
import type { TilesViewer } from '../../viewer2/TilesViewer';
import type { Equip } from './useEquip';

/** 끌 때 지금 높이보다 이만큼 높은 면(다리 위 등)은 지나친다 m. */
const STEP_UP = 3;
const STEP_PX = 12;

/** 3D 위의 손잡이(크레인·드는 자리 — 끌어 옮기고 둥근 손잡이로 돌린다)와 걸리는 곳 표시. */
export function EquipPins({ eq, viewer, canMove = true, onLook }: { eq: Equip; viewer: TilesViewer; canMove?: boolean; onLook: (c: Check) => void }) {
  const [, tick] = useState(0);
  useEffect(() => viewer.onViewChange(() => tick((n) => n + 1)), [viewer]);
  const layer = useRef<HTMLDivElement>(null), drag = useRef<{ what: 'move' | 'turn'; id: string; dx: number; dy: number } | null>(null), queued = useRef(0), next = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelAnimationFrame(queued.current), []);
  /** 한 화면에 한 번만 계산(끄는 동안 이벤트가 몰린다). */
  const soon = useCallback((fn: () => void) => { next.current = fn; if (!queued.current) queued.current = requestAnimationFrame(() => { queued.current = 0; next.current?.(); next.current = null; }); }, []);
  const { map, member, yard, stands, crane } = eq;
  if (!member) return null;
  const at = (p: readonly number[]) => viewer.toScreen(p[0], p[1], p[2]);
  const style = (s: { x: number; y: number }): CSSProperties => ({ transform: `translate(${Math.round(s.x)}px, ${Math.round(s.y)}px)` });
  const groundAt = (x: number, y: number, z: number) => { const r = viewer.rayAt(x, y); return map ? rayHit(map, r.from, r.dir, z + STEP_UP) : null; };
  const flatAt = (x: number, y: number, z: number): [number, number] | null => { const { from, dir } = viewer.rayAt(x, y); if (dir[2] > -1e-3) return null; const t = (z - from[2]) / dir[2]; return [from[0] + dir[0] * t, from[1] + dir[1] * t]; };
  /** 손잡이 한 벌: 옮기는 핀 + 돌리는 손잡이. */
  const handle = (id: string, label: string, p: Vec3, turn: number, knob: number, cls: string, move: (x: number, y: number, z: number) => void, spin: (deg: number) => void, on?: () => void) => {
    const s = at(p), k: Vec3 = [p[0] + knob * Math.cos(rad(turn)), p[1] + knob * Math.sin(rad(turn)), p[2]], ks = at(k);
    const start = (what: 'move' | 'turn', from: { x: number; y: number }) => (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); on?.();
      const r = layer.current!.getBoundingClientRect();
      drag.current = { what, id, dx: e.clientX - r.left - from.x, dy: e.clientY - r.top - from.y };
    };
    const go = (e: PointerEvent<HTMLElement>) => {
      const d = drag.current, r = layer.current?.getBoundingClientRect();
      if (!d || d.id !== id || !r) return;
      const x = e.clientX - r.left - d.dx, y = e.clientY - r.top - d.dy, snap = !e.altKey;
      soon(() => {
        if (d.what === 'move') { const g = groundAt(x, y, p[2]); if (g) move(g[0], g[1], g[2]); }
        else { const q = flatAt(x, y, p[2]); if (q) { const a = norm(bearing(p, q)); spin(snap ? Math.round(a / 5) * 5 : Math.round(a)); } }
      });
    };
    const end = () => { drag.current = null; };
    const key = (e: KeyboardEvent) => {
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!step || !s) return;
      e.preventDefault();
      if (e.shiftKey) { spin(norm(turn + (step[0] || -step[1]) * 5)); return; }
      const g = groundAt(s.x + step[0] * STEP_PX, s.y + step[1] * STEP_PX, p[2]);
      if (g) move(g[0], g[1], g[2]);
    };
    const events = { onPointerMove: go, onPointerUp: end, onPointerCancel: end };
    return [
      s && ks && canMove && <i key={`${id}-arm`} className="equip-arm" style={{ ...style(s), width: Math.hypot(ks.x - s.x, ks.y - s.y), rotate: `${Math.atan2(ks.y - s.y, ks.x - s.x)}rad` }} aria-hidden />,
      s && <button key={id} type="button" className={`equip-pin ${cls}`} style={style(s)} disabled={!canMove} title={`${label} — 드래그로 이동(방향키 이동, Shift+방향키 회전)`} onPointerDown={start('move', s)} onKeyDown={key} {...events}>{label}</button>,
      ks && canMove && <button key={`${id}-turn`} type="button" className={`equip-knob ${cls}`} style={style(ks)} aria-label={`${label} 회전`} title={`${label} 회전 — 드래그(5° 단위, Alt 1° 단위)`} onPointerDown={start('turn', ks)} {...events} />,
    ];
  };
  const trouble = eq.review && map ? eq.review.checks.filter((c) => c.grade !== 'ok' && c.cell !== undefined && c.cell >= 0) : [];
  return (
    <div className="equip-pins" ref={layer}>
      {yard && handle('yard', '인양 위치', yard.at, yard.turn, member.size[0] / 2 + 2, 'is-yard', eq.moveYard, eq.set.yardTurn)}
      {crane && eq.plan && stands.map((s, i) => handle(`crane${i}`, stands.length > 1 ? `크레인 ${i + 1}호기` : '크레인', s.at, s.turn, crane.body.hi[0] + 1.5, `is-crane${stands.length > 1 && eq.active === i ? ' is-on' : ''}`, (x, y) => eq.moveStand(i, x, y), (d) => eq.set.turn(i, d), () => eq.setActive(i)))}
      {trouble.map((c) => { const p = spotOf(map!, c.cell!), s = p && at(p); return s && <button key={c.key} type="button" className={`equip-flag is-${c.grade}`} style={style(s)} title={c.note} onClick={() => onLook(c)}>{CHECK_NAME[c.key]} {c.value}</button>; })}
    </div>
  );
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** 아래 가운데: 인양 → 선회 → 거치를 돌려 보고, 그때의 작업반경·붐 각도·부하율을 함께. */
export function EquipPlayer({ eq }: { eq: Equip }) {
  const { play, moment, plan, crane } = eq;
  if (!play || !moment || !plan || !crane) return null;
  const need = needOf(plan), phases = [['인양', play.marks.up], ['선회·이동', play.marks.down - play.marks.up], ['거치', 1 - play.marks.down]] as const;
  return (
    <div className="equip-player" role="group" aria-label="양중 시뮬레이션">
      <button type="button" className="equip-player__go" aria-label={eq.playing ? '일시정지' : '재생'} onClick={() => eq.setPlaying(!eq.playing)}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden><path d={eq.playing ? 'M7 5h4v14H7zM13 5h4v14h-4z' : 'M8 5l11 7-11 7z'} fill="currentColor" /></svg>
      </button>
      <div className="equip-player__track">
        <div className="equip-player__phases" aria-hidden>{phases.map(([name, w]) => <span key={name} style={{ flexGrow: Math.max(w, 0.12) }}>{name}</span>)}</div>
        <input type="range" min={0} max={1000} value={Math.round(eq.time * 1000)} aria-label="양중 진행" aria-valuetext={`${{ up: '인양', move: '선회·이동', down: '거치' }[moment.phase]} ${clock(eq.time * play.seconds)}`} onChange={(e) => eq.setTime(Number(e.target.value) / 1000)}
          style={{ '--up': `${play.marks.up * 100}%`, '--down': `${play.marks.down * 100}%` } as CSSProperties} />
      </div>
      <dl className="equip-player__now tabular">
        {moment.cranes.map((c, i) => {
          const s = plan.stands[i], can = ratedAt(crane.chart.columns[s.length], c.radius), use = can ? need / can : null;
          return (
            <div key={i}>{moment.cranes.length > 1 && <dt>{i + 1}호기</dt>}
              <dd title="선회 중심에서 훅 중심까지의 수평거리">작업반경 {c.radius.toFixed(1)} m</dd><dd>붐 각도 {Math.round(c.angle)}°</dd>
              <dd className={use === null || use > 1 ? 'is-no' : use > eq.limits.use ? 'is-warn' : undefined} title={can ? `총 인양하중 ${need.toFixed(1)} t / 정격총하중 ${can.toFixed(1)} t` : '정격총하중표 범위를 벗어난 작업반경'}>부하율 {use === null ? '정격 밖' : `${Math.round(use * 100)} %`}</dd>
              {moment.cranes.length === 1 && <dd title="훅 높이 / 최대 양정(크레인 설치 지반 기준)">훅 높이 {(moment.hook - s.at[2]).toFixed(1)} / {(headAt(crane, s.length, c.angle).height - crane.boom.hookMin).toFixed(1)} m</dd>}
            </div>
          );
        })}
      </dl>
      <button type="button" className="btn btn--sm" title="크레인·부재·인양 위치가 모두 보이게" onClick={eq.frame}>전체 보기</button>
    </div>
  );
}
