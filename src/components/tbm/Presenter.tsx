import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LANG_BY_CODE, KO_TTS, ui, type LangCode } from '../../lib/tbm/langs';
import { CATS } from '../../lib/tbm/phrases';
import { heatLevel, listAcks, speakSequence, stopSpeaking, voicesFor, type TbmAck, type TbmLine, type TbmSession } from '../../lib/tbm/data';
import { TbmIcon, catIcon, type TbmIconName } from './TbmIcon';
import { HazardLegend } from './HazardLegend';

type Slide = { t: 'cover' } | { t: 'area' } | { t: 'line'; line: TbmLine; n: number; total: number } | { t: 'close' };
const KIND: Record<TbmLine['kind'], { label: string; icon: TbmIconName }> = {
  work: { label: '오늘 작업', icon: 'hardhat' },
  rule: { label: '위험요인·대책', icon: 'alert' },
  note: { label: '전달 사항', icon: 'message' },
};
const MAX_SHOWN = 4;
const ACK_POLL_MS = 5000;

/**
 * TBM 진행 모드 — 태블릿·노트북·TV 로 아침 조회장에서 띄우는 큰 화면(시중 서비스의 「다국어 동시 출력·전광판 자막」).
 * 한 장에 한 문장: 한국어 + 고른 언어(최대 4개)를 함께 보여 주고, 「읽기」는 한국어 → 각 언어 순서로 이 기기 음성으로 읽는다.
 * 자동 진행을 켜면 다 읽고 다음 장으로 넘어간다. 표지·마지막 장에 QR 과 실시간 확인 인원.
 */
export function Presenter({ session, textOf, qr, url, onClose, areaImage }: {
  session: TbmSession;
  /** 그 언어의 번역(없으면 null). */
  textOf: (line: TbmLine, lang: LangCode) => string | null;
  qr: string;
  url: string | null;
  onClose: () => void;
  /** 작업 구역(BIM) 사진 — 있으면 표지 다음에 「작업 구역」 장. 장비 운용이 개발되면 이 장에 장비 배치가 겹친다. */
  areaImage?: string | null;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [idx, setIdx] = useState(0);
  const [shown, setShown] = useState<LangCode[]>(() => session.languages.slice(0, MAX_SHOWN));
  const [reading, setReading] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [auto, setAuto] = useState(true);
  const [acks, setAcks] = useState<TbmAck[]>([]);
  const [voicesReady, setVoicesReady] = useState(0);
  const [full, setFull] = useState(false);

  const slides = useMemo<Slide[]>(() => {
    const out: Slide[] = [{ t: 'cover' }];
    if (areaImage) out.push({ t: 'area' });
    for (const k of ['work', 'rule', 'note'] as const) {
      const ls = session.lines.filter((l) => l.kind === k);
      ls.forEach((line, i) => out.push({ t: 'line', line, n: i + 1, total: ls.length }));
    }
    out.push({ t: 'close' });
    return out;
  }, [session.lines, areaImage]);

  // 다시 그릴 때 묵은 값으로 읽지 않게
  const live = useRef({ slides, shown, auto });
  useEffect(() => { live.current = { slides, shown, auto }; }, [slides, shown, auto]);
  const stopRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (typeof speechSynthesis === 'undefined') return;
    const on = () => setVoicesReady((n) => n + 1);
    speechSynthesis.addEventListener('voiceschanged', on);
    on();
    return () => speechSynthesis.removeEventListener('voiceschanged', on);
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const voiceOk = useMemo(() => Object.fromEntries([['ko', voicesFor(KO_TTS).length > 0], ...session.languages.map((l) => [l, voicesFor(LANG_BY_CODE[l].tts).length > 0])]) as Record<string, boolean>, [session.languages, voicesReady]);

  // 실시간 확인 인원
  useEffect(() => {
    let alive = true;
    const tick = () => void listAcks(session.id).then((a) => { if (alive) setAcks(a); }).catch(() => {});
    tick();
    const t = window.setInterval(tick, ACK_POLL_MS);
    return () => { alive = false; window.clearInterval(t); };
  }, [session.id]);

  // 전체 화면(여는 클릭 안에서 요청 — 막히면 창 안에서)
  useEffect(() => {
    const el = root.current;
    void el?.requestFullscreen?.().catch(() => {});
    const on = () => setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', on);
    return () => {
      document.removeEventListener('fullscreenchange', on);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      stopRef.current?.(); stopSpeaking();
    };
  }, []);

  const itemsFor = (s: Slide, langs: LangCode[]) => {
    const tag = (l: LangCode) => LANG_BY_CODE[l].tts;
    if (s.t === 'line') return [{ key: 'ko', text: s.line.ko, tag: KO_TTS }, ...langs.map((l) => ({ key: l, text: textOf(s.line, l) ?? '', tag: tag(l) }))];
    if (s.t === 'close') return [{ key: 'ko', text: ui('closing', 'ko'), tag: KO_TTS }, ...langs.map((l) => ({ key: l, text: ui('closing', l), tag: tag(l) }))];
    if (s.t === 'area') {
      const where = session.area ?? session.title;
      return [{ key: 'ko', text: `오늘 작업 위치는 ${where} 입니다.`, tag: KO_TTS }, ...langs.map((l) => ({ key: l, text: `${ui('where', l)}: ${where}`, tag: tag(l) }))];
    }
    return [{ key: 'ko', text: `${session.title}. ${ui('qrHint', 'ko')}`, tag: KO_TTS }, ...langs.map((l) => ({ key: l, text: ui('qrHint', l), tag: tag(l) }))];
  };

  const stop = useCallback(() => { stopRef.current?.(); stopRef.current = null; setPlaying(false); setReading(null); }, []);
  const play = (i: number) => {
    stopRef.current?.();
    setPlaying(true);
    const { slides: ss, shown: langs } = live.current;
    stopRef.current = speakSequence(itemsFor(ss[i], langs), setReading, (finished) => {
      stopRef.current = null;
      const { slides: s2, auto: a2 } = live.current;
      if (finished && a2 && i < s2.length - 1) { setIdx(i + 1); window.setTimeout(() => play(i + 1), 450); }
      else setPlaying(false);
    });
  };
  const go = (d: number) => { stop(); setIdx((i) => Math.max(0, Math.min(slides.length - 1, i + d))); };

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input, textarea')) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); go(1); }
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); go(-1); }
      else if (e.key === ' ') { e.preventDefault(); if (playing) stop(); else play(idx); }
      else if (e.key === 'Escape' && !document.fullscreenElement) onClose();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });

  const s = slides[idx];
  const heat = heatLevel(session.weather.feels);
  const w = session.weather;
  const toggleLang = (l: LangCode) => {
    stop();
    setShown((cur) => (cur.includes(l) ? cur.filter((x) => x !== l) : cur.length >= MAX_SHOWN ? cur : session.languages.filter((x) => x === l || cur.includes(x))));
  };
  const lastNames = acks.slice(-6).map((a) => a.worker_name).join(' · ');

  return (
    <div ref={root} className="tbmp" role="dialog" aria-modal="true" aria-label="TBM 진행 모드">
      <header className="tbmp-top">
        <div className="tbmp-top__title">
          <span className="tbmp-kicker">TBM · 작업 전 안전점검회의</span>
          <b>{session.title}</b>
          <span className="tbmp-top__meta">{session.work_date}{session.area ? ` · ${session.area}` : ''}{session.leader ? ` · 진행 ${session.leader}` : ''}</span>
        </div>
        <div className="tbmp-top__right">
          {w.temp != null && <span className={`tbmp-chip${heat.level >= 2 ? ' is-hot' : ''}`}><TbmIcon name="thermo" size={18} />{w.temp}℃{w.feels != null ? ` · 체감 ${w.feels}℃` : ''}</span>}
          <span className="tbmp-chip tbmp-chip--acks" title={lastNames}><TbmIcon name="users" size={18} />확인 <b>{acks.length}</b>명</span>
          <button type="button" className="tbmp-icon" onClick={() => (full ? void document.exitFullscreen().catch(() => {}) : void root.current?.requestFullscreen?.().catch(() => {}))} aria-label="전체 화면"><TbmIcon name="expand" size={20} /></button>
          <button type="button" className="tbmp-icon" onClick={onClose} aria-label="진행 모드 닫기"><TbmIcon name="x" size={22} /></button>
        </div>
      </header>

      <main className="tbmp-stage" key={idx}>
        {s.t === 'cover' && (
          <div className="tbmp-cover">
            <div className="tbmp-cover__info">
              <h1>{session.title}</h1>
              <p className="tbmp-cover__meta">{session.work_date}{session.area ? ` · ${session.area}` : ''}</p>
              {(session.leader || session.crew) && <p className="tbmp-cover__meta">{session.leader ? `진행 ${session.leader}` : ''}{session.leader && session.crew ? ' · ' : ''}{session.crew ?? ''}</p>}
              {heat.level > 0 && <p className={`tbmp-heat tbmp-heat--${heat.level}`}><TbmIcon name="thermo" size={22} />{heat.text}</p>}
              <div className="tbmp-cover__count">
                {(['work', 'rule', 'note'] as const).map((k) => {
                  const n = session.lines.filter((l) => l.kind === k).length;
                  return n ? <span key={k}><TbmIcon name={KIND[k].icon} size={18} />{KIND[k].label} {n}</span> : null;
                })}
              </div>
              <button type="button" className="tbmp-start" onClick={() => { setIdx(1); play(1); }}><TbmIcon name="play" size={24} />시작하기(읽기)</button>
            </div>
            {qr && (
              <div className="tbmp-cover__qr">
                <img src={qr} alt="근로자 화면 QR" />
                <ul>{(['ko', ...shown] as const).map((l) => <li key={l} lang={l}>{ui('qrHint', l)}</li>)}</ul>
                {url && <span className="tbmp-cover__url">{url.replace(/^https?:\/\//, '')}</span>}
              </div>
            )}
          </div>
        )}

        {s.t === 'area' && areaImage && (
          <div className="tbmp-area">
            <figure className={`tbmp-area__img${reading ? ' is-reading' : ''}`}><img src={areaImage} alt="작업 구역 3D 화면" /></figure>
            <div className="tbmp-area__info">
              <div className="tbmp-line__chip"><TbmIcon name="cat-bridge" size={20} />작업 구역 · BIM</div>
              <h2>{session.area ?? session.title}</h2>
              {session.area_view?.place && <p className="tbmp-area__place">{session.area_view.place}</p>}
              {session.area_view?.marks?.length ? (
                <HazardLegend className="tbmp-area__legend" items={session.area_view.marks}
                  textOf={(id) => session.lines.find((l) => l.id === id)?.ko ?? null}
                  subOf={(id) => { const l = session.lines.find((x) => x.id === id); return l && shown[0] ? textOf(l, shown[0]) : null; }} />
              ) : null}
              {!session.area_view?.marks?.length && session.area_view?.names?.length ? (
                <p className="tbmp-area__names">{session.area_view.names.slice(0, 6).join(' · ')}{session.area_view.count > 6 ? ` 외 ${session.area_view.count - Math.min(6, session.area_view.names.length)}개` : ''}</p>
              ) : null}
              <ul className="tbmp-area__work">
                {session.lines.filter((l) => l.kind === 'work').map((l) => (
                  <li key={l.id}><b>{l.ko}</b>{shown[0] && textOf(l, shown[0]) ? <span lang={shown[0]}>{textOf(l, shown[0])}</span> : null}</li>
                ))}
              </ul>
              <div className="tbmp-area__langs">{shown.map((l) => <span key={l} lang={l} className={reading === l ? 'is-reading' : ''}>{ui('where', l)}</span>)}</div>
            </div>
          </div>
        )}

        {s.t === 'line' && (
          <div className="tbmp-line">
            <div className="tbmp-line__chip">
              <TbmIcon name={s.line.kind === 'rule' ? catIcon(s.line.cat) : KIND[s.line.kind].icon} size={20} />
              {KIND[s.line.kind].label}{s.line.kind === 'rule' && s.line.cat ? ` · ${CATS.find((c) => c.key === s.line.cat)?.label ?? ''}` : ''}
              <span className="tbmp-line__n">{s.n} / {s.total}</span>
            </div>
            <p className={`tbmp-line__ko${reading === 'ko' ? ' is-reading' : ''}`} lang="ko">{s.line.ko}</p>
            {shown.length > 0 && (
              <div className={`tbmp-grid tbmp-grid--${shown.length}`}>
                {shown.map((l) => {
                  const t = textOf(s.line, l);
                  return (
                    <div key={l} className={`tbmp-tr${reading === l ? ' is-reading' : ''}${t ? '' : ' is-missing'}`} lang={l}>
                      <span className="tbmp-tr__lang">{LANG_BY_CODE[l].native}<em>{LANG_BY_CODE[l].ko}</em>{!voiceOk[l] && <small>음성 없음</small>}{reading === l && <TbmIcon name="speaker" size={16} />}</span>
                      <p>{t ?? '번역 없음 — 한국어로 안내'}</p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {s.t === 'close' && (
          <div className="tbmp-close">
            <p className={`tbmp-close__ko${reading === 'ko' ? ' is-reading' : ''}`}>{ui('closing', 'ko')}</p>
            {shown.length > 0 && (
              <div className={`tbmp-grid tbmp-grid--${shown.length}`}>
                {shown.map((l) => <div key={l} className={`tbmp-tr${reading === l ? ' is-reading' : ''}`} lang={l}><span className="tbmp-tr__lang">{LANG_BY_CODE[l].native}</span><p>{ui('closing', l)}</p></div>)}
              </div>
            )}
            <div className="tbmp-close__acks">
              {qr && <img src={qr} alt="근로자 화면 QR" />}
              <div>
                <b className="tabular">{acks.length}<small>명 확인</small></b>
                <span>{lastNames || '휴대폰으로 QR 을 찍어 확인·서명하세요'}</span>
              </div>
            </div>
          </div>
        )}
      </main>

      <footer className="tbmp-bar">
        <div className="tbmp-bar__nav">
          <button type="button" className="tbmp-icon" disabled={idx === 0} onClick={() => go(-1)} aria-label="이전"><TbmIcon name="chev-left" size={26} /></button>
          <button type="button" className={`tbmp-play${playing ? ' is-on' : ''}`} onClick={() => (playing ? stop() : play(idx))}>
            <TbmIcon name={playing ? 'pause' : 'speaker'} size={22} />{playing ? '멈추기' : '읽기'}
          </button>
          <button type="button" className="tbmp-icon" disabled={idx === slides.length - 1} onClick={() => go(1)} aria-label="다음"><TbmIcon name="chev-right" size={26} /></button>
          <span className="tbmp-bar__count tabular">{idx + 1} / {slides.length}</span>
        </div>
        <div className="tbmp-progress" aria-hidden><span style={{ width: `${((idx + 1) / slides.length) * 100}%` }} /></div>
        <div className="tbmp-bar__opts">
          <label className="tbmp-toggle"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />자동 진행</label>
          <span className="tbmp-bar__langs" title="화면에 함께 보일 언어(최대 4개)">
            {session.languages.map((l) => (
              <button key={l} type="button" className={`tbmp-lang${shown.includes(l) ? ' is-on' : ''}`} onClick={() => toggleLang(l)} disabled={!shown.includes(l) && shown.length >= MAX_SHOWN}>
                {LANG_BY_CODE[l].native}
              </button>
            ))}
          </span>
        </div>
      </footer>
    </div>
  );
}
