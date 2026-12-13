import { useEffect, useMemo, useRef, useState } from 'react';
import { LANGS, LANG_BY_CODE, KO_TTS, ui, type LangCode } from '../../lib/tbm/langs';
import { CATS } from '../../lib/tbm/phrases';
import { heatLevel, speak, speakSequence, stopSpeaking, voicesFor, type TbmLine, type TbmPublic } from '../../lib/tbm/data';
import { AckForm, type AckValue } from './AckForm';
import { TbmIcon, catIcon, type TbmIconName } from './TbmIcon';
import { HazardLegend } from './HazardLegend';

export type WorkerLang = LangCode | 'ko';

/**
 * TBM 근로자 화면(휴대폰) — 근로자 화면 주소(/tbm/<코드>)와 관리자 「근로자 화면 미리보기」가 같이 쓴다.
 * 언어 고르기(그 나라 글자) → 카드로 읽기·듣기(아래 고정 재생 막대) → 「확인하고 서명하기」(몸 상태·보호구·이해·서명·질문).
 */
export function WorkerView({ data, lang, onLang, onAck, preview, newIds, acked, onAgain, areaImage }: {
  data: TbmPublic;
  lang: WorkerLang | null;
  onLang: (l: WorkerLang) => void;
  /** 미리보기면 없음(제출 안 함). */
  onAck?: (v: AckValue) => Promise<void>;
  preview?: boolean;
  /** 방금 추가된 줄(관리자가 진행 중에 더한 것). */
  newIds?: Set<string>;
  /** 이 기기에서 확인한 사람(이름·시각). */
  acked?: { name: string; at: string; health: string | null } | null;
  onAgain?: () => void;
  /** 작업 구역(BIM) 사진 — 있으면 맨 위에 「작업 위치」 카드. */
  areaImage?: string | null;
}) {
  const [picking, setPicking] = useState(false);
  const [speaking, setSpeaking] = useState<string | null>(null);
  const [voicesReady, setVoicesReady] = useState(0);
  const [sheet, setSheet] = useState(false);
  const [zoom, setZoom] = useState(false);
  const stopRef = useRef<(() => void) | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof speechSynthesis === 'undefined') return;
    const on = () => setVoicesReady((n) => n + 1);
    speechSynthesis.addEventListener('voiceschanged', on);
    on();
    return () => { speechSynthesis.removeEventListener('voiceschanged', on); stopRef.current?.(); stopSpeaking(); };
  }, []);

  const L: WorkerLang = lang ?? 'ko';
  const tts = L === 'ko' ? KO_TTS : LANG_BY_CODE[L]?.tts ?? KO_TTS;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const hasVoice = useMemo(() => voicesFor(tts).length > 0, [tts, voicesReady]);
  const avail = useMemo(() => ['ko', ...data.languages] as WorkerLang[], [data.languages]);

  const textOf = (line: TbmLine): { text: string; translated: boolean } => {
    if (L === 'ko') return { text: line.ko, translated: true };
    const c = data.translations?.[L]?.[line.id];
    return c?.text ? { text: c.text, translated: true } : { text: line.ko, translated: false };
  };

  const stopAll = () => { stopRef.current?.(); stopRef.current = null; stopSpeaking(); setSpeaking(null); };
  const sayOne = (line: TbmLine) => {
    if (speaking === line.id) { stopAll(); return; }
    stopAll();
    if (speak([textOf(line).text], tts, () => setSpeaking(null))) setSpeaking(line.id);
  };
  const ordered = useMemo(() => (['work', 'rule', 'note'] as const).flatMap((k) => data.lines.filter((l) => l.kind === k)), [data.lines]);
  const sayAll = () => {
    if (speaking) { stopAll(); return; }
    stopRef.current = speakSequence(ordered.map((l) => ({ key: l.id, text: textOf(l).text, tag: tts })), (k) => {
      setSpeaking(k);
      if (k) root.current?.querySelector(`[data-line="${k}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, () => { stopRef.current = null; setSpeaking(null); });
  };
  const playingIdx = speaking ? ordered.findIndex((l) => l.id === speaking) : -1;

  if (!lang || picking) {
    return (
      <div className="tbmw tbmw--pick" ref={root}>
        <div className="tbmw-pick">
          <span className="tbmw-pick__icon"><TbmIcon name="globe" size={30} /></span>
          <h1>{lang ? ui('pick', L) : 'Choose your language'}</h1>
          <p className="tbmw-pick__sub">{lang ? data.title : '언어를 고르세요 · 请选择语言 · Chọn ngôn ngữ'}</p>
          <div className="tbmw-pick__grid">
            {avail.map((l) => (
              <button key={l} type="button" className={`tbmw-pick__btn${lang === l ? ' is-on' : ''}`} onClick={() => { stopAll(); onLang(l); setPicking(false); }}>
                <b>{l === 'ko' ? '한국어' : LANG_BY_CODE[l]?.native ?? l}</b>
                <span>{l === 'ko' ? 'Korean' : LANG_BY_CODE[l]?.ko}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const w = data.weather ?? {};
  const heat = heatLevel(w.feels);
  const groups: { key: TbmLine['kind']; title: string; icon: TbmIconName }[] = [
    { key: 'work', title: ui('today', L), icon: 'hardhat' },
    { key: 'rule', title: ui('rules', L), icon: 'alert' },
    { key: 'note', title: ui('notes', L), icon: 'message' },
  ];

  return (
    <div className={`tbmw${preview ? ' tbmw--preview' : ''}`} lang={L} ref={root}>
      <header className="tbmw-head">
        <div className="tbmw-head__top">
          <span className="tbmw-head__project">{data.project}</span>
          <button type="button" className="tbmw-langbtn" onClick={() => { stopAll(); setPicking(true); }} aria-label={ui('lang', L)}>
            <TbmIcon name="globe" size={16} />{L === 'ko' ? '한국어' : LANG_BY_CODE[L]?.native}
          </button>
        </div>
        <h1>{data.title}</h1>
        <p className="tbmw-head__meta">
          {data.work_date}{data.area ? ` · ${data.area}` : ''}{data.leader ? ` · ${ui('leader', L)} ${data.leader}` : ''}{data.crew ? ` · ${data.crew}` : ''}
        </p>
        {(w.temp != null || w.wind != null || w.rain) && (
          <div className={`tbmw-weather${heat.level >= 2 ? ' is-hot' : ''}`}>
            {w.temp != null && <span><TbmIcon name="thermo" size={16} />{w.temp}℃</span>}
            {w.feels != null && <span>{ui('feels', L)} <b>{w.feels}℃</b></span>}
            {w.wind != null && <span><TbmIcon name="wind" size={16} />{w.wind} m/s</span>}
            {w.rain && <span><TbmIcon name="umbrella" size={16} /></span>}
          </div>
        )}
      </header>

      {!!newIds?.size && <div className="tbmw-toast" role="status"><TbmIcon name="refresh" size={16} />{ui('newContent', L)}</div>}
      {!hasVoice && <p className="tbmw-novoice"><TbmIcon name="speaker" size={16} />{ui('noVoice', L)}</p>}

      {areaImage && (
        <section className="tbmw-sec tbmw-where">
          <h2><span className="tbmw-sec__icon"><TbmIcon name="cat-bridge" size={18} /></span>{ui('where', L)}</h2>
          <button type="button" className="tbmw-where__img" onClick={() => setZoom(true)} aria-label={ui('tapZoom', L)}>
            <img src={areaImage} alt={ui('where', L)} />
            <span className="tbmw-where__hint">{ui('tapZoom', L)}</span>
          </button>
          {(data.area || data.area_view?.place || data.area_view?.names?.length) && (
            <p className="tbmw-where__cap">{data.area ?? ''}{data.area && (data.area_view?.place || data.area_view?.names?.length) ? ' · ' : ''}{data.area_view?.place ?? data.area_view?.names?.slice(0, 3).join(' · ') ?? ''}</p>
          )}
          {data.area_view?.legend?.length ? (
            <HazardLegend className="tbmw-where__legend" items={data.area_view.legend} showLabel={false}
              textOf={(id) => { const l = data.lines.find((x) => x.id === id); return l ? textOf(l).text : null; }} />
          ) : null}
        </section>
      )}
      {zoom && areaImage && (
        <div className="tbmw-zoom" role="dialog" aria-modal="true" onClick={() => setZoom(false)}>
          <img src={areaImage} alt={ui('where', L)} />
          <button type="button" className="tbmw-zoom__x" aria-label={ui('back', L)}><TbmIcon name="x" size={22} /></button>
        </div>
      )}

      {groups.map((g) => {
        const lines = data.lines.filter((l) => l.kind === g.key);
        if (!lines.length) return null;
        return (
          <section key={g.key} className={`tbmw-sec tbmw-sec--${g.key}`}>
            <h2><span className="tbmw-sec__icon"><TbmIcon name={g.icon} size={18} /></span>{g.title}<span className="tbmw-sec__n">{lines.length}</span></h2>
            <ol className="tbmw-cards">
              {lines.map((line) => {
                const t = textOf(line);
                const cat = line.cat ? CATS.find((c) => c.key === line.cat) : null;
                return (
                  <li key={line.id} data-line={line.id} className={`tbmw-card${speaking === line.id ? ' is-speaking' : ''}${newIds?.has(line.id) ? ' is-new' : ''}`}>
                    {g.key === 'rule' && <span className="tbmw-card__cat" title={cat?.label}><TbmIcon name={catIcon(line.cat)} size={18} /></span>}
                    <div className="tbmw-card__body">
                      <p className="tbmw-card__text">{t.text}</p>
                      {L !== 'ko' && t.translated && <p className="tbmw-card__ko">{line.ko}</p>}
                      {!t.translated && <span className="tbmw-card__tag">{ui('koOnly', L)}</span>}
                    </div>
                    {hasVoice && (
                      <button type="button" className="tbmw-card__play" onClick={() => sayOne(line)} aria-label={speaking === line.id ? ui('stop', L) : ui('listen', L)}>
                        <TbmIcon name={speaking === line.id ? 'pause' : 'speaker'} size={20} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>
          </section>
        );
      })}

      {acked && (
        <section className="tbmw-done" role="status">
          <span className="tbmw-done__icon"><TbmIcon name="check-circle" size={44} /></span>
          <p className="tbmw-done__title">{ui('acked', L)}</p>
          <p className="tbmw-done__who">{acked.name} · {new Date(acked.at).toLocaleTimeString(L === 'ko' ? 'ko-KR' : L, { hour: '2-digit', minute: '2-digit' })}</p>
          {acked.health === 'bad' && <p className="tbmw-done__warn">{ui('badTip', L)}</p>}
          {onAgain && <button type="button" className="tbmw-done__again" onClick={onAgain}><TbmIcon name="users" size={16} />{ui('again', L)}</button>}
        </section>
      )}

      <div className="tbmw-dock">
        {hasVoice && (
          <button type="button" className={`tbmw-dock__listen${speaking ? ' is-on' : ''}`} onClick={sayAll}>
            <TbmIcon name={speaking ? 'pause' : 'play'} size={18} />
            {speaking ? `${ui('stop', L)}${playingIdx >= 0 ? ` · ${playingIdx + 1}/${ordered.length}` : ''}` : ui('listenAll', L)}
          </button>
        )}
        {!acked && <button type="button" className="tbmw-dock__cta" disabled={preview} onClick={() => { stopAll(); setSheet(true); }}><TbmIcon name="pen" size={18} />{ui('start', L)}</button>}
      </div>

      {sheet && onAck && (
        <div className="tbmw-sheet" role="dialog" aria-modal="true" aria-label={ui('start', L)}>
          <div className="tbmw-sheet__panel">
            <header className="tbmw-sheet__head">
              <button type="button" className="tbmw-sheet__back" onClick={() => setSheet(false)} aria-label={ui('back', L)}><TbmIcon name="chev-left" size={20} /></button>
              <b>{ui('start', L)}</b>
            </header>
            <AckForm lang={L} onSubmit={async (v) => { await onAck(v); setSheet(false); }} />
          </div>
        </div>
      )}
    </div>
  );
}

/** 근로자 화면이 닫혀 있을 때(모든 언어로). */
export function WorkerClosed() {
  return (
    <div className="tbmw tbmw--closed">
      <span className="tbmw-pick__icon"><TbmIcon name="clock" size={30} /></span>
      <p className="tbmw-closed__ko">{ui('closed', 'ko')}</p>
      <ul className="tbmw-closed__all">{LANGS.map((l) => <li key={l.code} lang={l.code}>{ui('closed', l.code)}</li>)}</ul>
    </div>
  );
}
