import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getProject } from '../../lib/api';
import { sheetHtml } from '../../lib/equip/sheet';
import type { TilesViewer } from '../../viewer2/TilesViewer';
import { readUrl, type Equip } from './useEquip';

/** 작업계획서 미리보기 — 그대로 인쇄(PDF 저장). */
export function EquipSheet({ eq, viewer, projectId, model, author, onClose }: { eq: Equip; viewer: TilesViewer; projectId: string; model: string; author: string; onClose: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null), dialog = useRef<HTMLDialogElement>(null);
  const [site, setSite] = useState(''), [pics, setPics] = useState<{ view: string | null; planPic: string | null; sidePic: string | null } | null>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => { let alive = true; getProject(projectId).then((p) => { if (alive) setSite(p?.name ?? ''); }).catch(() => {}); return () => { alive = false; }; }, [projectId]);
  // 3D 화면 그대로 한 장, 그리고 위와 옆에서 곧게 본 두 장 — 그 크기에 맞는 타일을 받느라 몇 초 걸린다.
  const make = useRef(eq.drawings);
  useEffect(() => {
    let alive = true;
    void (async () => { const view = await viewer.snapshot(1400).then(readUrl).catch(() => null), two = await make.current(); if (alive) setPics({ view, ...two }); })();
    return () => { alive = false; };
  }, [viewer]);
  const { plan, crane, review, map } = eq;
  const html = useMemo(() => (pics && plan && crane && review && map && eq.member ? sheetHtml({
    site, title: eq.title.trim() || `${eq.member.name} 양중`, day: eq.day, member: eq.member.name, depth: eq.member.depth, rise: eq.member.rise, weightHow: eq.how, crane, plan, limits: eq.limits, checks: review.checks, routes: review.routes, map,
    planPic: pics.planPic, sidePic: pics.sidePic, view: pics.view, memo: eq.memo, model, credit: eq.credit.text, author,
  }) : ''), [pics, plan, crane, review, map, eq.member, eq.title, eq.day, eq.how, eq.limits, eq.memo, eq.credit, site, model, author]);
  // A4 가로가 창 폭에 맞게 보이도록 배율만(인쇄 크기는 그대로).
  const fit = useCallback(() => { const f = frame.current, root = f?.contentDocument?.documentElement; if (f && root) root.style.setProperty('--z', String(Math.min(1, (f.clientWidth - 30) / 1123))); }, []);
  useEffect(() => { const f = frame.current; if (!f) return; const w = new ResizeObserver(fit); w.observe(f); return () => w.disconnect(); }, [fit, html]);
  return (
    <dialog ref={dialog} className="equip-sheet" aria-label="크레인 작업계획서" onClose={onClose}>
      <header><strong>크레인 작업계획서</strong><span className="muted">A4 가로 2쪽</span><div className="spacer" />
        <button type="button" className="btn btn--sm btn--primary" disabled={!html} onClick={() => frame.current?.contentWindow?.print()}>인쇄 · PDF 저장</button>
        <button type="button" className="btn btn--sm" onClick={onClose}>닫기</button></header>
      {html ? <iframe ref={frame} title="작업계획서 미리보기" srcDoc={html} onLoad={fit} sandbox="allow-same-origin allow-modals" /> : <p className="muted" role="status"><i className="equip-spin" aria-hidden /> 크레인과 부재가 놓인 모습을 위·옆에서 그리는 중…</p>}
    </dialog>
  );
}
