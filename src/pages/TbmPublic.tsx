import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ackPublicTbm, fetchPublicTbm, fetchPublicTbmImage, fetchPublicTbmStamp, stopSpeaking, type TbmPublic as TbmData } from '../lib/tbm/data';
import { WorkerClosed, WorkerView, type WorkerLang } from '../components/tbm/WorkerView';

const LANG_KEY = 'mir.tbm.lang';
const POLL_MS = 15_000;
const load = <T,>(k: string): T | null => { try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : null; } catch { return null; } };
const keep = (k: string, v: unknown) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 못 해도 동작 */ } };

/**
 * TBM 근로자 화면(로그인 없음, D43) — QR 로 열어 자기 언어로 읽고 듣고 확인·서명.
 * 게시한 TBM 만 공개 코드로 읽는다(tbm_public). 화면이 보이는 동안 15초마다 「고친 시각」만 묻고(tbm_public_stamp),
 * 바뀌었을 때만 전체를 다시 읽어 반장이 진행 중에 더한 내용을 보여 준다. 작업 구역 사진은 한 번만(바뀌면 다시).
 */
export function TbmPublic() {
  const { code = '' } = useParams();
  const [data, setData] = useState<TbmData | null | undefined>(undefined);
  const [lang, setLang] = useState<WorkerLang | null>(null);
  const [newIds, setNewIds] = useState<Set<string>>(new Set());
  const ackKey = `mir.tbm.acked.${code}`;
  const [acked, setAcked] = useState<{ name: string; at: string; health: string | null } | null>(() => load(ackKey));
  const [areaImage, setAreaImage] = useState<string | null>(null);
  const seen = useRef<Set<string> | null>(null);
  const stamp = useRef<string | null | undefined>(undefined);
  const areaAt = useRef<string | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    let toast = 0;
    const pull = async (first: boolean) => {
      if (!first) {
        if (document.hidden) return;
        const st = await fetchPublicTbmStamp(code).catch(() => undefined);
        if (!alive || st === undefined || st === null || st === stamp.current) return;
        stamp.current = st;
      }
      const [d, st0] = await Promise.all([
        fetchPublicTbm(code).catch(() => (first ? null : undefined)),
        first ? fetchPublicTbmStamp(code).catch(() => undefined) : Promise.resolve(undefined),
      ]);
      if (!alive || d === undefined) return;
      if (!d) { if (first) setData(null); return; }
      if (first) stamp.current = st0;
      // 작업 구역 사진: 처음·다시 지정했을 때만 받는다
      const at = d.has_area_image ? d.area_view?.at ?? 'y' : undefined;
      if (at !== areaAt.current) {
        areaAt.current = at;
        if (at) void fetchPublicTbmImage(code).then((img) => { if (alive) setAreaImage(img); }).catch(() => {});
        else setAreaImage(null);
      }
      const ids = new Set(d.lines.map((l) => l.id));
      if (seen.current) {
        const fresh = new Set([...ids].filter((id) => !seen.current!.has(id)));
        if (fresh.size) { setNewIds(fresh); window.clearTimeout(toast); toast = window.setTimeout(() => setNewIds(new Set()), 8000); }
      }
      seen.current = ids;
      setData(d);
      if (first) {
        const avail: WorkerLang[] = ['ko', ...d.languages];
        const saved = load<WorkerLang>(LANG_KEY);
        const nav = (navigator.languages ?? [navigator.language]).map((x) => x.split('-')[0]);
        const guess = (saved && avail.includes(saved) ? saved : nav.find((x) => x !== 'ko' && avail.includes(x as WorkerLang))) as WorkerLang | undefined;
        if (guess) setLang(guess);
      }
    };
    void pull(true);
    const t = window.setInterval(() => void pull(false), POLL_MS);
    return () => { alive = false; window.clearInterval(t); window.clearTimeout(toast); stopSpeaking(); };
  }, [code]);

  if (data === undefined) return <div className="tbmw tbmw--loading"><span className="tbmw-spinner" aria-label="loading" /></div>;
  if (!data) return <WorkerClosed />;

  return (
    <WorkerView
      data={data}
      lang={lang}
      onLang={(l) => { setLang(l); keep(LANG_KEY, l); }}
      newIds={newIds}
      areaImage={areaImage}
      acked={acked}
      onAgain={() => { setAcked(null); keep(ackKey, null); }}
      onAck={async (v) => {
        await ackPublicTbm(code, { ...v, lang: lang ?? 'ko', via: 'qr' });
        const a = { name: v.name, at: new Date().toISOString(), health: v.health };
        setAcked(a); keep(ackKey, a);
        window.setTimeout(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }), 50);
      }}
    />
  );
}
