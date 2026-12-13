import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MirViewHost } from './viewHost';
import { MarkupOverlay, type MarkupTool } from '../MarkupOverlay';
import {
  REDLINE_COLORS, addMirViewpoint, bakeMarkup, deleteViewpoint, getMirHome, listMirViewpoints, renameMirViewpoint, setMirHome,
  type MarkupShape, type MirView, type MirViewScope, type MirViewpoint, type RedlineColor,
} from '../../lib/viewpoints';

// =====================================================================
// 통합모델(3D) 자체 엔진 도구 — 기존 Autodesk 뷰어의 홈뷰·관측점·측정·마크업을 옮긴 것.
// 홈뷰·관측점은 현장 공유(DB, 0045 — 실무자 이상 저장, 구성원 모두 보기). 예전에 이 브라우저에만 저장한 것은
// 창에서 「현장 공유로 올리기」로 옮긴다.
// =====================================================================

export type { MirView } from '../../lib/viewpoints';
type LocalViewpoint = { id: string; name: string; view: MirView; thumbnail: string | null; created_at: string };

const HOME_KEY = (key: string) => `mir.own.homeview.${key}`;
const VP_KEY = (key: string) => `mir.own.viewpoints.${key}`;
const read = <T,>(key: string, fallback: T): T => { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) as T : fallback; } catch { return fallback; } };
const write = (key: string, value: unknown) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };

/** 화면을 열 때의 시작 시점: 현장 공유 홈뷰 → 없으면 예전에 이 브라우저에 저장한 홈뷰. */
export async function loadHomeView(projectId: string, scope: MirViewScope): Promise<MirView | null> {
  const shared = await getMirHome(projectId, scope).catch(() => null);
  return shared ?? read<MirView | null>(HOME_KEY(`${projectId}:${scope}`), null);
}

async function thumbnailOf(viewer: MirViewHost): Promise<string | null> {
  try {
    const blob = await viewer.snapshot(240);
    return await new Promise(resolve => { const r = new FileReader(); r.onload = () => resolve(typeof r.result === 'string' ? r.result : null); r.onerror = () => resolve(null); r.readAsDataURL(blob); });
  } catch { return null; }
}

/** 홈뷰(이 화면을 열면 처음 보이는 시점)와 관측점(이름 붙인 시점) 창 — 현장 공유. */
export function MirViewpointPanel({ viewer, projectId, scope, canEdit, canSetHome = canEdit, authorName, onClose, onStatus }: {
  viewer: MirViewHost; projectId: string; scope: MirViewScope; canEdit: boolean; authorName: string | null;
  /** 홈뷰 지정·초기화(기본 = canEdit). 3D 시험(신엔진)은 같은 관측점을 쓰되 통합모델의 시작 시점은 바꾸지 않는다. */
  canSetHome?: boolean;
  onClose: () => void; onStatus: (text: string) => void;
}) {
  const localKey = `${projectId}:${scope}`;
  const [list, setList] = useState<MirViewpoint[] | null>(null);
  const [local, setLocal] = useState<LocalViewpoint[]>(() => read<LocalViewpoint[]>(VP_KEY(localKey), []));
  const [home, setHome] = useState<MirView | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);

  const reload = useCallback(async () => {
    try {
      const [l, h] = await Promise.all([listMirViewpoints(projectId, scope), getMirHome(projectId, scope)]);
      setList(l); setHome(h);
    } catch (e) { setList([]); onStatus(`관측점을 불러오지 못했습니다: ${(e as Error).message}`); }
  }, [projectId, scope, onStatus]);
  useEffect(() => { void reload(); }, [reload]);

  const add = async () => {
    if (busy || !canEdit) return;
    setBusy(true);
    try {
      const vp = await addMirViewpoint({ projectId, scope, name: name.trim() || `관측점 ${(list?.length ?? 0) + 1}`, view: viewer.getView(), thumbnail: await thumbnailOf(viewer), authorName });
      setList(l => [vp, ...(l ?? [])]);
      setName('');
    } catch (e) { onStatus(`관측점 저장 실패: ${(e as Error).message}`); }
    setBusy(false);
  };
  const remove = async (vp: MirViewpoint) => {
    if (!window.confirm(`관측점 「${vp.name}」을 지울까요? 현장의 모두에게서 사라집니다.`)) return;
    try { await deleteViewpoint(vp.id); setList(l => (l ?? []).filter(x => x.id !== vp.id)); }
    catch (e) { onStatus(`삭제 실패: ${(e as Error).message}`); }
  };
  const rename = async () => {
    if (!editing) return;
    const next = editing.name.trim();
    setEditing(null);
    if (!next) return;
    try { await renameMirViewpoint(editing.id, next); setList(l => (l ?? []).map(x => (x.id === editing.id ? { ...x, name: next } : x))); }
    catch (e) { onStatus(`이름 바꾸기 실패: ${(e as Error).message}`); }
  };
  const saveHome = async (view: MirView | null) => {
    try {
      await setMirHome(projectId, scope, view, authorName);
      setHome(view);
      write(HOME_KEY(localKey), null); // 예전 이 브라우저 홈뷰는 공유 홈뷰로 대체
      onStatus(view ? '지금 시점을 현장 홈뷰로 저장했습니다. 이 화면을 여는 모두가 이 시점에서 시작합니다.' : '홈뷰를 지웠습니다(처음엔 현장 전체).');
    } catch (e) { onStatus(`홈뷰 저장 실패: ${(e as Error).message}`); }
  };
  /** 예전에 이 브라우저에만 저장한 관측점을 현장 공유로 옮긴다. */
  const uploadLocal = async () => {
    if (busy || !canEdit || !local.length) return;
    setBusy(true);
    const left: LocalViewpoint[] = [];
    for (const vp of [...local].reverse()) {
      try { await addMirViewpoint({ projectId, scope, name: vp.name, view: vp.view, thumbnail: vp.thumbnail, authorName }); }
      catch { left.unshift(vp); }
    }
    write(VP_KEY(localKey), left.length ? left : null);
    setLocal(left);
    await reload();
    onStatus(left.length ? `${local.length - left.length}개를 올렸고 ${left.length}개는 실패했습니다.` : `이 브라우저의 관측점 ${local.length}개를 현장 공유로 올렸습니다.`);
    setBusy(false);
  };

  return (
    <aside className="mir-vp" aria-label="홈뷰·관측점">
      <div className="threed-test__panel-h">
        <strong>홈뷰·관측점</strong>
        <span className="muted mir-vp__shared">현장 공유</span>
        <div className="spacer" />
        <button type="button" className="ic-only" onClick={onClose} aria-label="닫기">✕</button>
      </div>
      <div className="mir-vp__body">
        <div className="mir-vp__home">
          <button type="button" className="btn btn--sm" onClick={() => { if (home) viewer.setView(home); else viewer.frameAll(); }}>홈뷰로</button>
          {canSetHome && <button type="button" className="btn btn--sm" onClick={() => void saveHome(viewer.getView())}>지금 시점을 홈뷰로</button>}
          {canSetHome && home && <button type="button" className="btn btn--sm" onClick={() => void saveHome(null)}>홈뷰 초기화</button>}
        </div>
        {canEdit ? (
          <div className="mir-vp__add">
            <input value={name} onChange={e => setName(e.target.value)} placeholder="관측점 이름 (예: P12 교각 하부)" onKeyDown={e => { if (e.key === 'Enter') void add(); }} />
            <button type="button" className="btn btn--sm btn--primary" onClick={() => void add()} disabled={busy}>지금 시점 추가</button>
          </div>
        ) : <p className="muted mir-vp__empty">관측점 저장·홈뷰 지정은 실무자 이상이 할 수 있습니다. 저장된 관측점은 눌러서 이동하세요.</p>}
        {canEdit && local.length > 0 && (
          <div className="mir-vp__local">
            <span>이 브라우저에만 있는 관측점 {local.length}개</span>
            <button type="button" className="btn btn--sm" onClick={() => void uploadLocal()} disabled={busy}>현장 공유로 올리기</button>
          </div>
        )}
        {list === null ? <p className="muted mir-vp__empty">불러오는 중…</p>
          : list.length === 0 && <p className="muted mir-vp__empty">저장한 관측점이 없습니다. 저장하면 현장의 모두가 함께 씁니다.</p>}
        <ul className="mir-vp__list">
          {(list ?? []).map(vp => (
            <li key={vp.id}>
              {editing?.id === vp.id ? (
                <input className="mir-vp__rename" autoFocus value={editing.name} aria-label="관측점 이름"
                  onChange={e => setEditing({ id: vp.id, name: e.target.value })}
                  onKeyDown={e => { if (e.key === 'Enter') void rename(); if (e.key === 'Escape') setEditing(null); }}
                  onBlur={() => void rename()} />
              ) : (
                <button type="button" className="mir-vp__item" onClick={() => viewer.setView(vp.view)}
                  title={`${vp.name}로 이동${vp.author_name ? ` · ${vp.author_name}` : ''} · ${new Date(vp.created_at).toLocaleDateString('ko-KR')}`}>
                  {vp.thumbnail ? <img src={vp.thumbnail} alt="" /> : <span className="mir-vp__noimg" />}
                  <span className="mir-vp__name">{vp.name}{vp.author_name && <small className="muted"> · {vp.author_name}</small>}</span>
                </button>
              )}
              {canEdit && editing?.id !== vp.id && <>
                <button type="button" className="ic-only" onClick={() => setEditing({ id: vp.id, name: vp.name })} aria-label={`${vp.name} 이름 바꾸기`} title="이름 바꾸기">✎</button>
                <button type="button" className="ic-only" onClick={() => void remove(vp)} aria-label={`${vp.name} 삭제`} title="삭제">✕</button>
              </>}
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}

/** 측정 종류: 거리(두 점)·각도(세 점, 가운데가 꼭짓점)·면적(여러 점, 첫 점을 다시 누르거나 Enter 로 닫음). */
export type MeasureKind = 'distance' | 'angle' | 'area';
/** 거리 측정 방향: 자유(두 점) · 수평 · 수직(첫 점에서 그 방향으로). */
export type MeasureAxis = 'free' | 'h' | 'v';
/** 측정 한 건: 장면 좌표 점들과 각 점의 모델 높이(Z), 거리의 방향 제한(수평 h · 수직 v). */
export type Measure = { kind: MeasureKind; pts: [number, number, number][]; zs: number[]; axis?: 'h' | 'v' };
type P3 = [number, number, number];
const sub = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (v: P3) => Math.hypot(v[0], v[1], v[2]);
const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** 한 건의 결과 문구. */
export function measureLabel(m: Measure): string {
  if (m.kind === 'distance') {
    const v = sub(m.pts[1], m.pts[0]), d = len(v), dz = m.zs[1] - m.zs[0];
    if (m.axis === 'h') return `수평 ${d.toFixed(3)} m`;
    if (m.axis === 'v') return `수직 ${Math.abs(dz).toFixed(3)} m`;
    // 장면은 y 가 위: 수평 성분 = x·z.
    const h = Math.hypot(v[0], v[2]);
    return `${d.toFixed(3)} m${Math.abs(dz) >= 0.001 ? ` · 수평 ${h.toFixed(3)} · 높이차 ${dz >= 0 ? '+' : ''}${dz.toFixed(3)} m` : ''}`;
  }
  if (m.kind === 'angle') {
    const u = sub(m.pts[0], m.pts[1]), v = sub(m.pts[2], m.pts[1]);
    const c = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / Math.max(1e-9, len(u) * len(v));
    return `${(Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI).toFixed(2)}°`;
  }
  // 면적: 다각형(3D, 평면에 가깝다고 보고) 법선 방향 넓이 = |Σ pᵢ × pᵢ₊₁| / 2, 둘레 함께.
  let s: P3 = [0, 0, 0], perimeter = 0;
  for (let i = 0; i < m.pts.length; i++) {
    const a = m.pts[i], b = m.pts[(i + 1) % m.pts.length];
    const c = cross(a, b); s = [s[0] + c[0], s[1] + c[1], s[2] + c[2]];
    perimeter += len(sub(b, a));
  }
  return `${(len(s) / 2).toFixed(3)} m² · 둘레 ${perimeter.toFixed(2)} m`;
}

/** 측정선·결과 표시(카메라를 따라 다시 그린다). `pending`: 그리는 중인 점들. */
export function MirMeasureLayer({ viewer, measures, pending, kind, hover }: {
  viewer: MirViewHost; measures: Measure[]; pending: P3[]; kind: MeasureKind;
  /** 마우스 아래 스냅 미리보기: 점(□ 꼭짓점 · ◇ 모서리 · ○ 면). 그리는 중이면 마지막 점에서 고무줄 선. */
  hover?: { p: P3; kind: 'vertex' | 'edge' | 'face' } | null;
}) {
  const [, setTick] = useState(0);
  const redraw = useCallback(() => setTick(t => t + 1), []);
  useEffect(() => viewer.onViewChange(redraw), [viewer, redraw]);
  const scr = (p: P3) => viewer.sceneToScreen(p[0], p[1], p[2]);
  const shape = (pts: P3[], closed: boolean, key: string, label: string | null) => {
    const s = pts.map(scr);
    if (s.some(p => !p)) return null;
    const xy = s as { x: number; y: number }[];
    const path = xy.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join(' ') + (closed ? ' Z' : '');
    const anchor = closed ? { x: xy.reduce((a, p) => a + p.x, 0) / xy.length, y: xy.reduce((a, p) => a + p.y, 0) / xy.length }
      : xy.length === 3 ? xy[1] : { x: (xy[0].x + xy[xy.length - 1].x) / 2, y: (xy[0].y + xy[xy.length - 1].y) / 2 };
    return (
      <g key={key}>
        <path d={path} className={`mir-measure__line${closed ? ' is-area' : ''}`} />
        {xy.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={4} className="mir-measure__dot" />)}
        {label && <text x={anchor.x} y={anchor.y - 10} className="mir-measure__label" textAnchor="middle">{label}</text>}
      </g>
    );
  };
  return (
    <svg className="mir-measure" aria-label="측정">
      {measures.map((m, i) => shape(m.pts, m.kind === 'area', `m${i}`, measureLabel(m)))}
      {pending.length > 0 && shape(pending, false, 'pending', kind === 'area' && pending.length >= 3 ? measureLabel({ kind, pts: pending, zs: pending.map(() => 0) }) : null)}
      {hover && (() => {
        const h = scr(hover.p), last = pending.length ? scr(pending[pending.length - 1]) : null;
        if (!h) return null;
        const r = 7;
        return (
          <g className={`mir-snap is-${hover.kind}`}>
            {last && <line x1={last.x} y1={last.y} x2={h.x} y2={h.y} className="mir-snap__rubber" />}
            {hover.kind === 'vertex' ? <rect x={h.x - r} y={h.y - r} width={2 * r} height={2 * r} className="mir-snap__mark" />
              : hover.kind === 'edge' ? <path d={`M${h.x},${h.y - r - 1} L${h.x + r + 1},${h.y} L${h.x},${h.y + r + 1} L${h.x - r - 1},${h.y} Z`} className="mir-snap__mark" />
                : <circle cx={h.x} cy={h.y} r={4} className="mir-snap__mark" />}
          </g>
        );
      })()}
    </svg>
  );
}

const TOOLS: { tool: MarkupTool; label: string }[] = [
  { tool: 'arrow', label: '화살표' }, { tool: 'line', label: '선' }, { tool: 'rect', label: '사각형' }, { tool: 'text', label: '글자' }, { tool: 'select', label: '선택·이동' },
];

/** 마크업: 지금 화면 위에 도형·글자를 그려 PNG 로 저장. */
export function MirMarkupEditor({ image, fileName, onClose }: { image: string; fileName: string; onClose: () => void }) {
  const [shapes, setShapes] = useState<MarkupShape[]>([]);
  const [tool, setTool] = useState<MarkupTool>('arrow');
  const [color, setColor] = useState<RedlineColor>('red');
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      const url = await bakeMarkup(image, shapes);
      const a = document.createElement('a');
      a.href = url; a.download = fileName; a.click();
    } finally { setBusy(false); }
  };
  return (
    <div className="mir-markup" role="dialog" aria-label="마크업">
      <div className="mir-markup__bar">
        <strong>마크업</strong>
        {TOOLS.map(t => <button key={t.tool} type="button" className={`btn btn--sm${tool === t.tool ? ' btn--primary' : ''}`} onClick={() => setTool(t.tool)}>{t.label}</button>)}
        <span className="mir-markup__colors">
          {REDLINE_COLORS.map(c => <button key={c} type="button" className={`mir-markup__color${color === c ? ' is-on' : ''}`} style={{ background: `var(--redline-${c})` }} onClick={() => setColor(c)} aria-label={c} />)}
        </span>
        {selected !== null && <button type="button" className="btn btn--sm" onClick={() => { setShapes(s => s.filter((_, i) => i !== selected)); setSelected(null); }}>선택 삭제</button>}
        <button type="button" className="btn btn--sm" disabled={!shapes.length} onClick={() => { setShapes(s => s.slice(0, -1)); setSelected(null); }}>되돌리기</button>
        <span className="muted mir-markup__note">마크업 중에는 다른 도구가 잠깁니다(단면·숨기기 등은 켠 상태 그대로 찍힘)</span>
        <div className="spacer" />
        <button type="button" className="btn btn--sm btn--primary" onClick={() => void download()} disabled={busy}>{busy ? '저장 중…' : 'PNG 저장'}</button>
        <button type="button" className="btn btn--sm" onClick={onClose}>닫기</button>
      </div>
      <div className="mir-markup__stage">
        <div className="mir-markup__frame">
          <img src={image} alt="마크업할 3D 화면" />
          <MarkupOverlay shapes={shapes} onChange={setShapes} active tool={tool} color={color} selected={selected} onSelect={setSelected} />
        </div>
      </div>
    </div>
  );
}

/**
 * 미니맵: 구조물 평면 배치(객체 상자 중심)와 카메라 위치·바라보는 방향. 긴 노선도 칸을 채우도록 배치의 주 방향을
 * 가로로 돌려 그리고, 누르면 그곳으로 시점을 옮긴다. 화면 밖 카메라는 테두리에 화살표로.
 */
export function MirMinimap({ viewer, boxes, onClose }: {
  viewer: MirViewHost; boxes: Float32Array; onClose: () => void;
}) {
  const W = 300, H = 150, PAD = 10;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const baseRef = useRef<HTMLCanvasElement | null>(null);
  // Object centres, the main horizontal direction (principal axis) and the rotated extent — once per model.
  const frame = useMemo(() => {
    const xs: number[] = [], ys: number[] = [];
    for (let id = 1; id * 6 + 5 < boxes.length; id++) {
      const o = id * 6;
      if (Number.isNaN(boxes[o])) continue;
      xs.push((boxes[o] + boxes[o + 3]) / 2); ys.push((boxes[o + 1] + boxes[o + 4]) / 2);
    }
    const n = Math.max(1, xs.length);
    const mx = xs.reduce((a, v) => a + v, 0) / n, my = ys.reduce((a, v) => a + v, 0) / n;
    let sxx = 0, syy = 0, sxy = 0;
    for (let i = 0; i < xs.length; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
    const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const c = Math.cos(angle), sn = Math.sin(angle);
    const rot = (x: number, y: number) => [(x - mx) * c + (y - my) * sn, -(x - mx) * sn + (y - my) * c] as const;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    const pts = new Float32Array(xs.length * 2);
    for (let i = 0; i < xs.length; i++) {
      const [u, v] = rot(xs[i], ys[i]); pts[i * 2] = u; pts[i * 2 + 1] = v;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    const scale = Math.min((W - PAD * 2) / Math.max(1e-6, u1 - u0), (H - PAD * 2) / Math.max(1e-6, v1 - v0));
    const ox = PAD + ((W - PAD * 2) - (u1 - u0) * scale) / 2, oy = PAD + ((H - PAD * 2) - (v1 - v0) * scale) / 2;
    const toPx = (x: number, y: number) => { const [u, v] = rot(x, y); return { x: ox + (u - u0) * scale, y: H - (oy + (v - v0) * scale) }; };
    const fromPx = (px: number, py: number) => {
      const u = u0 + (px - ox) / scale, v = v0 + (H - py - oy) / scale;
      return { x: mx + u * c - v * sn, y: my + u * sn + v * c };
    };
    return { pts, u0, v0, scale, ox, oy, toPx, fromPx };
  }, [boxes]);
  const draw = useCallback(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== W * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
    const g = cv.getContext('2d');
    if (!g) return;
    if (!baseRef.current) {
      const b = document.createElement('canvas');
      b.width = W * dpr; b.height = H * dpr;
      const bg = b.getContext('2d')!;
      bg.setTransform(dpr, 0, 0, dpr, 0, 0);
      bg.fillStyle = 'rgba(60,72,88,0.85)';
      const { pts, u0, v0, scale, ox, oy } = frame;
      for (let i = 0; i < pts.length; i += 2) bg.fillRect(ox + (pts[i] - u0) * scale - 1, H - (oy + (pts[i + 1] - v0) * scale) - 1, 2, 2);
      baseRef.current = b;
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, cv.width, cv.height);
    g.drawImage(baseRef.current, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cam = viewer.camera.position, t = viewer.target;
    const pc = viewer.sceneToModel(cam.x, cam.y, cam.z), pt = viewer.sceneToModel(t.x, t.y, t.z);
    const a = frame.toPx(pc[0], pc[1]), b = frame.toPx(pt[0], pt[1]);
    const inside = (p: { x: number; y: number }) => p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H;
    const clamp = (p: { x: number; y: number }) => ({ x: Math.min(W - 6, Math.max(6, p.x)), y: Math.min(H - 6, Math.max(6, p.y)) });
    // The view target (circle) and the camera (dot, or an arrow on the border when it is off the map).
    g.strokeStyle = '#dc2626'; g.lineWidth = 2;
    const ca = inside(a) ? a : clamp(a), cb = clamp(b);
    g.beginPath(); g.moveTo(ca.x, ca.y); g.lineTo(cb.x, cb.y); g.stroke();
    g.fillStyle = '#dc2626';
    g.beginPath(); g.arc(ca.x, ca.y, inside(a) ? 4.5 : 3, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#dc2626'; g.lineWidth = 2;
    g.beginPath(); g.arc(cb.x, cb.y, 4, 0, Math.PI * 2); g.stroke();
  }, [viewer, frame]);
  useEffect(() => { baseRef.current = null; draw(); }, [draw]);
  useEffect(() => viewer.onViewChange(draw), [viewer, draw]);
  const onClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const p = frame.fromPx(e.clientX - r.left, e.clientY - r.top);
    const t = viewer.target, cur = viewer.sceneToModel(t.x, t.y, t.z);
    const next = viewer.modelToScene(p.x, p.y, cur[2]);
    viewer.lookAt(viewer.camera.position.clone().add(next.clone().sub(t)), next);
  };
  return (
    <div className="mir-minimap" aria-label="미니맵">
      <div className="mir-minimap__head">
        <strong>미니맵</strong><span className="muted">빨간 점 = 카메라 · 원 = 보는 곳 · 누르면 이동</span>
        <button type="button" className="ic-only" onClick={onClose} aria-label="미니맵 닫기">✕</button>
      </div>
      <canvas ref={canvasRef} style={{ width: W, height: H }} onClick={onClick} title="누르면 그곳으로 시점을 옮깁니다" />
    </div>
  );
}

/** 층 필터: 객체 속성의 층(레벨) 값 목록 — 누르면 그 층만 보이기. */
export function MirLevelPanel({ load, onPick, onShowAll, onClose }: {
  load: (onProgress: (done: number, total: number) => void) => Promise<{ value: string; count: number }[]>;
  onPick: (value: string) => void;
  onShowAll: () => void;
  onClose: () => void;
}) {
  const [levels, setLevels] = useState<{ value: string; count: number }[] | null>(null);
  const [progress, setProgress] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    load((done, total) => { if (alive) setProgress(`속성 색인 읽는 중 ${done}/${total}`); })
      .then(list => { if (alive) setLevels(list); })
      .catch(e => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [load]);
  return (
    <aside className="mir-vp mir-levels" aria-label="층 필터">
      <div className="threed-test__panel-h">
        <strong>층 필터</strong>
        <div className="spacer" />
        {picked && <button type="button" className="btn btn--sm" onClick={() => { setPicked(null); onShowAll(); }}>모두 보이기</button>}
        <button type="button" className="ic-only" onClick={onClose} aria-label="닫기">✕</button>
      </div>
      <div className="mir-vp__body">
        {error && <p className="muted">층 정보를 읽지 못했습니다: {error}</p>}
        {!levels && !error && <p className="muted">{progress || '층 정보 읽는 중…'}</p>}
        {levels && levels.length === 0 && <p className="muted">이 모델에는 층(레벨) 속성이 없습니다. 토목 모델은 보통 층 대신 「단면」이나 모델 트리로 나눠 봅니다.</p>}
        {levels && levels.length > 0 && (
          <ul className="mir-vp__list">
            {levels.map(l => (
              <li key={l.value}>
                <button type="button" className={`mir-vp__item${picked === l.value ? ' is-on' : ''}`} onClick={() => { setPicked(l.value); onPick(l.value); }}>
                  <span className="mir-vp__name">{l.value}</span>
                  <span className="muted">{l.count.toLocaleString()}개</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
