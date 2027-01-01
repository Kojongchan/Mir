import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * 손서명 칸(손가락·펜·마우스). 획을 그릴 때마다 PNG data URL 로 알려 준다(가로 480px 이하로 줄여 수십 KB 안).
 * DB 제약(0052): 60,000자 이하·'data:image/png;base64,' 로 시작.
 */
export function SignaturePad({ hint, clearLabel, onChange, resetKey }: { hint: string; clearLabel: string; onChange: (png: string | null) => void; resetKey?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [empty, setEmpty] = useState(true);

  const onChangeRef = useRef(onChange);
  useEffect(() => { onChangeRef.current = onChange; });
  const fit = useCallback(() => {
    const c = ref.current;
    if (!c) return;
    const r = c.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.max(1, Math.round(r.width * dpr));
    c.height = Math.max(1, Math.round(r.height * dpr));
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.lineWidth = 2.6; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#111827';
  }, []);
  // 처음·다음 사람(resetKey)마다 비운다
  useEffect(() => { fit(); setEmpty(true); onChangeRef.current(null); }, [fit, resetKey]);
  useEffect(() => {
    const on = () => { if (empty) fit(); };
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, [empty, fit]);

  const pos = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const exportPng = () => {
    const c = ref.current!;
    const w = Math.min(480, c.width);
    const out = document.createElement('canvas');
    out.width = w; out.height = Math.round((c.height * w) / c.width);
    out.getContext('2d')!.drawImage(c, 0, 0, out.width, out.height);
    let url = out.toDataURL('image/png');
    if (url.length > 59000) { out.width = Math.round(w / 2); out.height = Math.round(out.height / 2); out.getContext('2d')!.drawImage(c, 0, 0, out.width, out.height); url = out.toDataURL('image/png'); }
    onChange(url);
  };

  return (
    <div className={`tbm-sign${empty ? ' is-empty' : ''}`}>
      <canvas ref={ref} className="tbm-sign__pad" aria-label={hint}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drawing.current = true; last.current = pos(e); const g = ref.current!.getContext('2d')!; g.beginPath(); g.arc(last.current.x, last.current.y, 1.2, 0, Math.PI * 2); g.fillStyle = '#111827'; g.fill(); }}
        onPointerMove={(e) => {
          if (!drawing.current || !last.current) return;
          const p = pos(e); const g = ref.current!.getContext('2d')!;
          g.beginPath(); g.moveTo(last.current.x, last.current.y); g.lineTo(p.x, p.y); g.stroke(); last.current = p;
          if (empty) setEmpty(false);
        }}
        onPointerUp={() => { if (!drawing.current) return; drawing.current = false; last.current = null; setEmpty(false); exportPng(); }}
        onPointerCancel={() => { drawing.current = false; last.current = null; }} />
      {empty && <span className="tbm-sign__hint">{hint}</span>}
      {!empty && <button type="button" className="tbm-sign__clear" onClick={() => { fit(); setEmpty(true); onChange(null); }}>{clearLabel}</button>}
    </div>
  );
}
