import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  drawingFileUrl,
  listPins,
  createPin,
  updatePin,
  deletePin,
  saveDrawingCalibration,
  type Drawing,
  type DrawingCalib,
  type DrawingPin,
} from '../lib/drawings';
import { renderDxfToCanvas } from '../lib/dxfRender';
import { createIssue } from '../lib/issues';
import { errMessage } from '../lib/errors';
import { UiIcon } from './icons/UiIcon';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

interface Props {
  drawing: Drawing;
  projectId: string;
  canEdit: boolean;
  authorName: string | null;
  /** 겹쳐 비교할 수 있는 다른 도면(같은 현장). */
  others?: Drawing[];
  /** 축척을 저장하면 목록의 도면도 고친다. */
  onCalibrated?: (calibration: Record<string, DrawingCalib>) => void;
}

type Tool = 'none' | 'pin' | 'dist' | 'area' | 'calib';
type Pt = { x: number; y: number };
type Measure = { kind: 'dist' | 'area'; pts: Pt[] };

/** 정규화 좌표(0..1) 두 점 사이 길이 — 세로는 도면 비율(aspect = 높이/폭)로 맞춰 「폭 = 1」 단위로. */
const normDist = (a: Pt, b: Pt, aspect: number) => Math.hypot(b.x - a.x, (b.y - a.y) * aspect);
/** 다각형 넓이(정규화², 폭 = 1). */
const normArea = (pts: Pt[], aspect: number) => {
  let s = 0;
  for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; s += a.x * b.y * aspect - b.x * a.y * aspect; }
  return Math.abs(s) / 2;
};
const fmtLen = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(3)} km` : m >= 1 ? `${m.toFixed(2)} m` : `${(m * 1000).toFixed(0)} mm`);
const fmtArea = (m2: number) => `${m2.toLocaleString('ko-KR', { maximumFractionDigits: 2 })} m²`;

/** 두 도면을 겹친 비교 그림: 둘 다 있는 선 = 회색, 이 도면에만 = 파랑(추가), 비교 도면에만 = 빨강(지워짐). */
function overlayDiff(base: ImageData, other: ImageData): ImageData {
  const out = new ImageData(base.width, base.height);
  const a = base.data, b = other.data, o = out.data;
  for (let i = 0; i < a.length; i += 4) {
    const la = a[i + 3] < 10 ? 255 : (a[i] * 0.299 + a[i + 1] * 0.587 + a[i + 2] * 0.114);
    const lb = b[i + 3] < 10 ? 255 : (b[i] * 0.299 + b[i + 1] * 0.587 + b[i + 2] * 0.114);
    const da = la < 200, db = lb < 200;
    const c = da && db ? [120, 120, 120] : da ? [37, 99, 235] : db ? [220, 38, 38] : [255, 255, 255];
    o[i] = c[0]; o[i + 1] = c[1]; o[i + 2] = c[2]; o[i + 3] = 255;
  }
  return out;
}

interface View {
  scale: number;
  tx: number;
  ty: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * 2D 도면 뷰어 — PDF(pdf.js) / DXF(자체 렌더)를 캔버스에 그리고, 캔버스+핀 레이어를
 * 함께 CSS 변환(휠 줌·드래그 팬)한다. 핀은 캔버스 정규화 좌표(0..1)로 저장돼 줌/팬과
 * 무관하게 정합. admin 은 '핀 추가'로 좌표를 찍고 라벨/이슈를 연결할 수 있다(D11).
 */
export function DrawingSheet({ drawing, projectId, canEdit, authorName, others = [], onCalibrated }: Props) {
  const navigate = useNavigate();
  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);

  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [view, setView] = useState<View>({ scale: 1, tx: 0, ty: 0 });
  const [pins, setPins] = useState<DrawingPin[]>([]);
  const [tool, setTool] = useState<Tool>('none');
  const addMode = tool === 'pin';
  const [sel, setSel] = useState<DrawingPin | null>(null);
  // 측정: 그리는 중인 점, 끝난 측정(이 쪽, 이번 열람 동안), 축척(쪽별, DB), 원본 크기(축척 1:N 계산용).
  const [pts, setPts] = useState<Pt[]>([]);
  const [measures, setMeasures] = useState<Measure[]>([]);
  const [calibs, setCalibs] = useState<Record<string, DrawingCalib>>(drawing.calibration ?? {});
  const [paper, setPaper] = useState<{ widthM: number; kind: 'pdf' | 'dxf' } | null>(null);
  const [calibOpen, setCalibOpen] = useState(false);
  const [canvasSize, setCanvasSize] = useState<{ w: number; h: number }>({ w: 1, h: 1 });
  // 비교: 고른 다른 도면을 같은 크기로 그려 겹친다(원본 그림은 baseRef 에 보관).
  const baseRef = useRef<ImageData | null>(null);
  const [compareId, setCompareId] = useState('');
  const [comparing, setComparing] = useState(false);

  // 캔버스 콘텐츠를 뷰포트에 맞춰 초기 스케일/중앙정렬.
  const fit = useCallback(() => {
    const vp = viewportRef.current;
    const cv = canvasRef.current;
    if (!vp || !cv || !cv.width) return;
    const s = Math.min(vp.clientWidth / cv.width, vp.clientHeight / cv.height) * 0.95;
    const scale = clamp(s || 1, 0.02, 20);
    setView({
      scale,
      tx: (vp.clientWidth - cv.width * scale) / 2,
      ty: (vp.clientHeight - cv.height * scale) / 2,
    });
  }, []);

  // 도면/페이지 로드 → 캔버스 렌더.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setNote('');
    (async () => {
      try {
        const url = await drawingFileUrl(drawing.storage_path);
        if (cancelled) return;
        if (drawing.kind === 'pdf') {
          if (!pdfDocRef.current) {
            pdfDocRef.current = await pdfjsLib.getDocument({ url }).promise;
          }
          const pdf = pdfDocRef.current;
          const pg = await pdf.getPage(page);
          if (cancelled) return;
          const scale = Math.min(2, window.devicePixelRatio || 1) * 1.5;
          const viewport = pg.getViewport({ scale });
          const cv = canvasRef.current!;
          cv.width = viewport.width;
          cv.height = viewport.height;
          const ctx = cv.getContext('2d')!;
          await pg.render({ canvasContext: ctx, viewport }).promise;
          // PDF 1pt = 1/72 inch — 종이 폭(m). 축척 1:N 이면 실제 = 종이 × N.
          setPaper({ widthM: (pg.getViewport({ scale: 1 }).width / 72) * 0.0254, kind: 'pdf' });
        } else {
          const res = await fetch(url);
          const text = await res.text();
          if (cancelled) return;
          const r = renderDxfToCanvas(text, canvasRef.current!);
          if (!r.ok) {
            setError(r.error);
          } else {
            // DXF 는 도면 단위(보통 mm) 그대로 — 축척 창에서 단위만 고른다.
            setPaper({ widthM: r.unitsWidth, kind: 'dxf' });
            const skips = Object.entries(r.skipped);
            if (skips.length > 0) {
              const n = skips.reduce((a, [, v]) => a + v, 0);
              setNote(`일부 요소 미표시(${n}): ${skips.map(([k, v]) => `${k}×${v}`).join(', ')} — INSERT/SPLINE 등은 MVP 미지원`);
            }
          }
        }
        if (!cancelled) {
          const cv = canvasRef.current!;
          setCanvasSize({ w: cv.width, h: cv.height });
          try { baseRef.current = cv.getContext('2d')!.getImageData(0, 0, cv.width, cv.height); } catch { baseRef.current = null; }
          setCompareId(''); setComparing(false); setPts([]); setMeasures([]);
          fit();
          const all = await listPins(drawing.id);
          if (!cancelled) setPins(all);
        }
      } catch (e) {
        if (!cancelled) setError(errMessage(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [drawing.id, drawing.storage_path, drawing.kind, page, fit]);

  // 도면이 바뀌면 PDF 문서 캐시 해제.
  useEffect(() => {
    return () => {
      pdfDocRef.current?.destroy();
      pdfDocRef.current = null;
    };
  }, [drawing.id]);

  // 비교 도면을 같은 크기로 그려 겹친다. 비교를 끄면 원본으로.
  useEffect(() => {
    const cv = canvasRef.current, base = baseRef.current;
    if (!cv || !base) return;
    const ctx = cv.getContext('2d')!;
    if (!compareId) { ctx.putImageData(base, 0, 0); return; }
    const other = others.find((d) => d.id === compareId);
    if (!other) return;
    let cancelled = false;
    setComparing(true);
    (async () => {
      try {
        const url = await drawingFileUrl(other.storage_path);
        const off = document.createElement('canvas');
        off.width = cv.width; off.height = cv.height;
        const octx = off.getContext('2d')!;
        octx.fillStyle = '#fff'; octx.fillRect(0, 0, off.width, off.height);
        if (other.kind === 'pdf') {
          const doc = await pdfjsLib.getDocument({ url }).promise;
          const pg = await doc.getPage(Math.min(page, doc.numPages));
          const vp = pg.getViewport({ scale: cv.width / pg.getViewport({ scale: 1 }).width });
          await pg.render({ canvasContext: octx, viewport: vp }).promise;
          await doc.destroy();
        } else {
          const tmp = document.createElement('canvas');
          const r = renderDxfToCanvas(await (await fetch(url)).text(), tmp);
          if (!r.ok) throw new Error(r.error);
          octx.drawImage(tmp, 0, 0, cv.width, (tmp.height * cv.width) / tmp.width);
        }
        if (cancelled) return;
        ctx.putImageData(overlayDiff(base, octx.getImageData(0, 0, off.width, off.height)), 0, 0);
        setNote(`비교: 파랑 = 이 도면에만 있는 선(추가) · 빨강 = 「${other.name}」에만 있는 선(삭제됨) · 회색 = 같음. 용지 크기·위치가 동일한 것으로 보고 중첩합니다.`);
      } catch (e) {
        if (!cancelled) { setNote(`비교 실패: ${errMessage(e)}`); ctx.putImageData(base, 0, 0); }
      } finally {
        if (!cancelled) setComparing(false);
      }
    })();
    return () => { cancelled = true; };
    // others 는 목록이 바뀔 때만 — 비교 대상·쪽이 바뀔 때 다시 그린다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compareId, page]);

  // 측정 축척(이 쪽): k = 실제 m ÷ 정규화 길이.
  const calib = calibs[String(page)] ?? null;
  const aspect = canvasSize.h / canvasSize.w;
  const lengthOf = (m: Measure | { kind: 'dist' | 'area'; pts: Pt[] }) => {
    if (m.kind === 'dist') {
      let d = 0;
      for (let i = 1; i < m.pts.length; i++) d += normDist(m.pts[i - 1], m.pts[i], aspect);
      return calib ? fmtLen(d * calib.k) : '축척 없음';
    }
    return calib ? fmtArea(normArea(m.pts, aspect) * calib.k * calib.k) : '축척 없음';
  };
  const saveCalib = async (c: DrawingCalib | null) => {
    setCalibs((m) => { const n = { ...m }; if (c) n[String(page)] = c; else delete n[String(page)]; return n; });
    setCalibOpen(false);
    if (!canEdit) { setNote(c ? `축척 ${c.how} — 저장 권한이 없어 이번 열람에만 사용합니다.` : '축척을 삭제했습니다.'); return; }
    try {
      const saved = await saveDrawingCalibration({ ...drawing, calibration: calibs }, page, c);
      onCalibrated?.(saved);
      setNote(c ? `축척 ${c.how} 을(를) 이 도면 ${page}쪽에 저장했습니다(모두에게 적용).` : '축척을 삭제했습니다.');
    } catch (e) { setNote(`축척 저장 실패: ${errMessage(e)}`); }
  };
  const finishMeasure = () => {
    if (tool === 'dist' && pts.length >= 2) setMeasures((m) => [...m, { kind: 'dist', pts }]);
    if (tool === 'area' && pts.length >= 3) setMeasures((m) => [...m, { kind: 'area', pts }]);
    setPts([]);
  };
  useEffect(() => {
    if (tool === 'none' || tool === 'pin') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setPts([]); setTool('none'); }
      if (e.key === 'Enter') finishMeasure();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // finishMeasure 는 지금 점·도구로 — 매번 새로
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, pts]);
  const measureNote = useMemo(() => {
    if (tool === 'dist') return '거리: 점을 차례로 클릭(여러 점 = 꺾은선) · 더블클릭 또는 Enter로 종료 · Esc 취소';
    if (tool === 'area') return '면적: 꼭짓점을 차례로 클릭 · 더블클릭 또는 Enter 로 닫기 · Esc 취소';
    if (tool === 'calib') return '축척 보정: 실제 길이를 아는 두 점을 클릭하세요(예: 치수선 양 끝)';
    return '';
  }, [tool]);

  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const vp = viewportRef.current!;
    const rect = vp.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    setView((v) => {
      const ns = clamp(v.scale * (e.deltaY < 0 ? 1.12 : 1 / 1.12), 0.02, 20);
      const k = ns / v.scale;
      return { scale: ns, tx: mx - (mx - v.tx) * k, ty: my - (my - v.ty) * k };
    });
  };

  // 빈 곳 드래그 = 팬.
  const panRef = useRef<{ sx: number; sy: number; tx: number; ty: number } | null>(null);
  const onPanDown = (e: React.MouseEvent) => {
    if (tool !== 'none') return; // 핀·측정 중에는 클릭 = 점
    panRef.current = { sx: e.clientX, sy: e.clientY, tx: view.tx, ty: view.ty };
  };
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const p = panRef.current;
      if (!p) return;
      setView((v) => ({ ...v, tx: p.tx + (e.clientX - p.sx), ty: p.ty + (e.clientY - p.sy) }));
    };
    const onUp = () => (panRef.current = null);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const pageOf = (p: DrawingPin) => p.page === page;

  // 캔버스 위 클릭 → 정규화 좌표(줌/팬 무관, 캔버스 화면 사각형 기준).
  const onSheetClick = async (e: React.MouseEvent) => {
    const cv = canvasRef.current;
    if (!cv) return;
    const r = cv.getBoundingClientRect();
    const x = clamp((e.clientX - r.left) / r.width, 0, 1);
    const y = clamp((e.clientY - r.top) / r.height, 0, 1);
    if (tool === 'dist' || tool === 'area') {
      if (e.detail >= 2) { finishMeasure(); return; } // 더블클릭 = 끝(두 번째 클릭 점은 이미 들어감)
      setPts((p) => [...p, { x, y }]);
      return;
    }
    if (tool === 'calib') {
      const next = [...pts, { x, y }];
      if (next.length < 2) { setPts(next); return; }
      setPts([]);
      setTool('none');
      const d = normDist(next[0], next[1], aspect);
      const v = window.prompt('두 점 사이의 실제 길이(m)를 입력하세요', '');
      const L = Number(String(v ?? '').replace(/,/g, ''));
      if (!(L > 0) || !(d > 0)) { setNote('축척을 보정하지 않았습니다(길이 미입력).'); return; }
      void saveCalib({ k: L / d, how: `두 점 ${L} m` });
      return;
    }
    if (!addMode || !canEdit) return;
    try {
      const pin = await createPin({ drawingId: drawing.id, projectId, page, x, y });
      setPins((ps) => [...ps, pin]);
      setSel(pin);
      setTool('none');
    } catch (err) {
      setNote(`핀 추가 실패: ${errMessage(err)}`);
    }
  };

  const onSaveLabel = async (label: string) => {
    if (!sel) return;
    await updatePin(sel.id, { label: label || null });
    setPins((ps) => ps.map((p) => (p.id === sel.id ? { ...p, label: label || null } : p)));
    setSel((s) => (s ? { ...s, label: label || null } : s));
  };

  const onCreateIssue = async () => {
    if (!sel) return;
    const title = (sel.label || `도면 핀 (${drawing.name})`).slice(0, 120);
    try {
      const issueId = await createIssue(
        projectId,
        { title, description: `도면: ${drawing.name} (p.${sel.page})`, priority: 'normal' },
        authorName,
      );
      await updatePin(sel.id, { issue_id: issueId });
      setPins((ps) => ps.map((p) => (p.id === sel.id ? { ...p, issue_id: issueId } : p)));
      setSel((s) => (s ? { ...s, issue_id: issueId } : s));
      setNote('이슈가 생성되어 핀에 연결되었습니다.');
    } catch (err) {
      setNote(`이슈 생성 실패: ${errMessage(err)}`);
    }
  };

  const onDeletePin = async () => {
    if (!sel) return;
    try {
      await deletePin(sel.id);
      setPins((ps) => ps.filter((p) => p.id !== sel.id));
      setSel(null);
    } catch (err) {
      setNote(`핀 삭제 실패: ${errMessage(err)}`);
    }
  };

  const goToIssue = (issueId: string) =>
    navigate(`/project/${projectId}/issues`, { state: { focusIssueId: issueId } });

  return (
    <div className="draw-sheet-wrap">
      <div className="draw-toolbar">
        <span className="draw-title" title={drawing.name}>
          {drawing.kind.toUpperCase()} · {drawing.name}
        </span>
        {drawing.kind === 'pdf' && drawing.page_count > 1 && (
          <span className="draw-pager">
            <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1}>
              ‹
            </button>
            <span className="muted">
              {page} / {drawing.page_count}
            </span>
            <button
              onClick={() => setPage((p) => Math.min(drawing.page_count, p + 1))}
              disabled={page >= drawing.page_count}
            >
              ›
            </button>
          </span>
        )}
        <span className="spacer" />
        <button onClick={fit} title="화면에 맞춤">
          ⤢ 맞춤
        </button>
        {canEdit && (
          <button
            className={addMode ? 'primary' : ''}
            onClick={() => { setPts([]); setTool((t) => (t === 'pin' ? 'none' : 'pin')); }}
            title="클릭하여 도면 위에 핀 추가"
          >
            <UiIcon name="pin" size={16} className="ui-inline" />{addMode ? '핀 추가 중…' : '핀 추가'}
          </button>
        )}
        <span className="draw-pincount muted">핀 {pins.filter(pageOf).length}</span>
        <span className="mir-seg draw-tools" role="group" aria-label="측정">
          <button type="button" className={`btn btn--sm${tool === 'dist' ? ' btn--primary' : ''}`} aria-pressed={tool === 'dist'}
            onClick={() => { setPts([]); setTool((t) => (t === 'dist' ? 'none' : 'dist')); }} title="거리 측정(축척 필요)">거리</button>
          <button type="button" className={`btn btn--sm${tool === 'area' ? ' btn--primary' : ''}`} aria-pressed={tool === 'area'}
            onClick={() => { setPts([]); setTool((t) => (t === 'area' ? 'none' : 'area')); }} title="면적 측정(축척 필요)">면적</button>
          <button type="button" className={`btn btn--sm${calibOpen || tool === 'calib' ? ' btn--primary' : ''}`} aria-pressed={calibOpen}
            onClick={() => setCalibOpen((o) => !o)} title="측정 축척: 1:N 또는 길이를 아는 두 점">축척{calib ? ` ${calib.how}` : ''}</button>
        </span>
        {measures.length > 0 && <button type="button" className="btn btn--sm" onClick={() => setMeasures([])}>측정 삭제</button>}
        {others.length > 0 && (
          <select className="draw-compare" value={compareId} onChange={(e) => setCompareId(e.target.value)} aria-label="다른 도면과 비교" disabled={comparing}>
            <option value="">다른 도면과 비교…</option>
            {others.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        )}
      </div>
      {calibOpen && (
        <CalibPanel paper={paper} current={calib} canEdit={canEdit}
          onSave={(c) => void saveCalib(c)} onPick={() => { setCalibOpen(false); setPts([]); setTool('calib'); }} onClose={() => setCalibOpen(false)} />
      )}
      {measureNote && <div className="draw-measure-note">{measureNote}{!calib && tool !== 'calib' && ' — 축척이 없어 길이를 못 냅니다(「축척」에서 먼저 맞추세요)'}</div>}

      <div
        ref={viewportRef}
        className={`draw-viewport${tool !== 'none' ? ' is-adding' : ''}`}
        onWheel={onWheel}
        onMouseDown={onPanDown}
      >
        {loading && <div className="draw-loading muted">도면 불러오는 중…</div>}
        {error && <div className="draw-error">도면을 열 수 없습니다: {error}</div>}
        <div
          className="draw-sheet"
          style={{ transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})` }}
        >
          <canvas ref={canvasRef} className="draw-canvas" onClick={onSheetClick} />
          {(measures.length > 0 || pts.length > 0) && (
            <svg className="draw-measure" viewBox={`0 0 ${canvasSize.w} ${canvasSize.h}`} width={canvasSize.w} height={canvasSize.h} aria-hidden>
              {[...measures, ...(pts.length && tool !== 'calib' ? [{ kind: tool === 'area' ? 'area' : 'dist', pts } as Measure] : []), ...(tool === 'calib' && pts.length ? [{ kind: 'dist', pts } as Measure] : [])].map((m, i) => {
                const P = m.pts.map((p) => `${p.x * canvasSize.w},${p.y * canvasSize.h}`).join(' ');
                const last = m.pts[m.pts.length - 1];
                const sw = 2 / view.scale, fs = 13 / view.scale;
                return (
                  <g key={i}>
                    {m.kind === 'area' ? <polygon points={P} fill="rgba(37,99,235,0.15)" stroke="#2563eb" strokeWidth={sw} /> : <polyline points={P} fill="none" stroke="#dc2626" strokeWidth={sw} />}
                    {m.pts.map((p, k) => <circle key={k} cx={p.x * canvasSize.w} cy={p.y * canvasSize.h} r={3 / view.scale} fill={m.kind === 'area' ? '#2563eb' : '#dc2626'} />)}
                    {m.pts.length >= (m.kind === 'area' ? 3 : 2) && (
                      <text x={last.x * canvasSize.w + 6 / view.scale} y={last.y * canvasSize.h - 6 / view.scale} fontSize={fs} className="draw-measure__label">{lengthOf(m)}</text>
                    )}
                  </g>
                );
              })}
            </svg>
          )}
          <div className="draw-pins">
            {pins.filter(pageOf).map((p) => (
              <button
                key={p.id}
                className={`draw-pin${p.issue_id ? ' has-issue' : ''}${sel?.id === p.id ? ' is-sel' : ''}`}
                style={{
                  left: `${p.x * 100}%`,
                  top: `${p.y * 100}%`,
                  transform: `translate(-50%, -50%) scale(${1 / view.scale})`,
                }}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setSel(p);
                }}
                title={p.label || (p.issue_id ? '이슈 연결됨' : '핀')}
              >
                {p.issue_id ? '!' : '•'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {note && <div className="draw-note muted">{note}</div>}

      {sel && (
        <PinEditor
          pin={sel}
          canEdit={canEdit}
          onClose={() => setSel(null)}
          onSaveLabel={onSaveLabel}
          onCreateIssue={onCreateIssue}
          onDelete={onDeletePin}
          onGoIssue={goToIssue}
        />
      )}
    </div>
  );
}

function PinEditor({
  pin,
  canEdit,
  onClose,
  onSaveLabel,
  onCreateIssue,
  onDelete,
  onGoIssue,
}: {
  pin: DrawingPin;
  canEdit: boolean;
  onClose: () => void;
  onSaveLabel: (label: string) => void | Promise<void>;
  onCreateIssue: () => void | Promise<void>;
  onDelete: () => void | Promise<void>;
  onGoIssue: (issueId: string) => void;
}) {
  const [label, setLabel] = useState(pin.label ?? '');
  useEffect(() => setLabel(pin.label ?? ''), [pin.id, pin.label]);

  return (
    <div className="draw-pin-editor">
      <div className="draw-pin-editor-head">
        <strong><UiIcon name="pin" size={16} className="ui-inline" />핀</strong>
        <button className="clash-x" onClick={onClose} title="닫기">
          ✕
        </button>
      </div>
      <label className="clash-field">
        <span>라벨</span>
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="예: 슬리브 누락"
          disabled={!canEdit}
          onBlur={() => canEdit && void onSaveLabel(label)}
        />
      </label>
      <div className="draw-pin-actions">
        {pin.issue_id ? (
          <button className="primary" onClick={() => onGoIssue(pin.issue_id!)}>
            이슈로 이동 →
          </button>
        ) : (
          canEdit && (
            <button className="primary" onClick={() => void onCreateIssue()}>
              이슈 생성
            </button>
          )
        )}
        {canEdit && (
          <button className="danger" onClick={() => void onDelete()}>
            핀 삭제
          </button>
        )}
      </div>
    </div>
  );
}

/** 측정 축척: 도면 축척 1:N(PDF 는 종이 크기 기준), DXF 는 도면 단위, 또는 길이를 아는 두 점. */
function CalibPanel({ paper, current, canEdit, onSave, onPick, onClose }: {
  paper: { widthM: number; kind: 'pdf' | 'dxf' } | null;
  current: DrawingCalib | null;
  canEdit: boolean;
  onSave: (c: DrawingCalib | null) => void;
  onPick: () => void;
  onClose: () => void;
}) {
  const [n, setN] = useState('500');
  const [unit, setUnit] = useState<'mm' | 'cm' | 'm'>('mm');
  const UNIT_M = { mm: 0.001, cm: 0.01, m: 1 } as const;
  return (
    <div className="draw-calib" role="dialog" aria-label="측정 축척">
      <strong>측정 축척</strong>{current && <span className="muted"> — 지금: {current.how}</span>}
      {paper?.kind === 'pdf' && (
        <div className="draw-calib__row">
          <label>도면 축척 1:<input type="number" min={1} value={n} onChange={(e) => setN(e.target.value)} aria-label="축척 분모" /></label>
          <button type="button" className="btn btn--sm btn--primary" disabled={!(Number(n) > 0)}
            onClick={() => onSave({ k: paper.widthM * Number(n), how: `1:${Number(n)}` })}>적용</button>
          <span className="muted">PDF 원래 종이 크기 기준(축소 인쇄본이면 두 점으로 맞추세요)</span>
        </div>
      )}
      {paper?.kind === 'dxf' && (
        <div className="draw-calib__row">
          <label>도면 단위
            <select value={unit} onChange={(e) => setUnit(e.target.value as 'mm' | 'cm' | 'm')}>
              <option value="mm">mm</option><option value="cm">cm</option><option value="m">m</option>
            </select>
          </label>
          <button type="button" className="btn btn--sm btn--primary" onClick={() => onSave({ k: paper.widthM * UNIT_M[unit], how: `DXF ${unit}` })}>적용</button>
          <span className="muted">DXF 좌표 그대로(실척) — 단위만 선택합니다</span>
        </div>
      )}
      <div className="draw-calib__row">
        <button type="button" className="btn btn--sm" onClick={onPick}>길이를 아는 두 점으로 맞추기</button>
        {current && <button type="button" className="btn btn--sm" onClick={() => onSave(null)}>축척 삭제</button>}
        <span className="spacer" />
        <button type="button" className="btn btn--sm" onClick={onClose}>닫기</button>
      </div>
      {!canEdit && <p className="muted">저장 권한이 없어 이번 열람에만 사용합니다.</p>}
    </div>
  );
}
