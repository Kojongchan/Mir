import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { LANGS, LANG_BY_CODE, KO_TTS, ui, type LangCode } from '../lib/tbm/langs';
import { ackPublicTbm, fetchPublicTbm, speak, stopSpeaking, voicesFor, type TbmLine, type TbmPublic as TbmData } from '../lib/tbm/data';

type Lang = LangCode | 'ko';
const KEY = 'mir.tbm.lang';
const loadLang = (): Lang | null => { try { return (localStorage.getItem(KEY) as Lang | null) ?? null; } catch { return null; } };
const keepLang = (l: Lang) => { try { localStorage.setItem(KEY, l); } catch { /* 저장 못 해도 동작 */ } };

/**
 * TBM 근로자 화면(로그인 없음, D43) — QR 로 열어 자기 언어로 읽고 듣고 「확인」.
 * 게시한 TBM 만 공개 코드로 읽는다(tbm_public). 읽어주기는 이 기기의 음성(브라우저).
 */
export function TbmPublic() {
  const { code = '' } = useParams();
  const [data, setData] = useState<TbmData | null | undefined>(undefined);
  const [lang, setLang] = useState<Lang | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [voicesReady, setVoicesReady] = useState(0);
  const [name, setName] = useState('');
  const [team, setTeam] = useState('');
  const [done, setDone] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    let alive = true;
    void fetchPublicTbm(code).then((d) => {
      if (!alive) return;
      setData(d);
      if (!d) return;
      const avail: Lang[] = ['ko', ...d.languages];
      const saved = loadLang();
      const nav = (navigator.languages ?? [navigator.language]).map((x) => x.split('-')[0]);
      const guess = (saved && avail.includes(saved) ? saved : nav.find((x) => avail.includes(x as Lang))) as Lang | undefined;
      if (guess) setLang(guess);
    }).catch(() => { if (alive) setData(null); });
    return () => { alive = false; };
  }, [code]);

  // 음성 목록은 늦게 온다
  useEffect(() => {
    if (typeof speechSynthesis === 'undefined') return;
    const on = () => setVoicesReady((n) => n + 1);
    speechSynthesis.addEventListener('voiceschanged', on);
    on();
    return () => { speechSynthesis.removeEventListener('voiceschanged', on); stopSpeaking(); };
  }, []);

  const L = lang ?? 'ko';
  const tts = L === 'ko' ? KO_TTS : LANG_BY_CODE[L]?.tts ?? KO_TTS;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const hasVoice = useMemo(() => voicesFor(tts).length > 0, [tts, voicesReady]);

  const textOf = (line: TbmLine): { text: string; translated: boolean } => {
    if (L === 'ko' || !data) return { text: line.ko, translated: L === 'ko' };
    const c = data.translations?.[L]?.[line.id];
    return c?.text ? { text: c.text, translated: true } : { text: line.ko, translated: false };
  };

  if (data === undefined) return <div className="tbm-pub"><p className="tbm-pub__loading">…</p></div>;
  if (!data) {
    return (
      <div className="tbm-pub">
        <p className="tbm-pub__closed">{ui('closed', 'ko')}</p>
        <p className="tbm-pub__closed muted">{LANGS.map((l) => ui('closed', l.code)).join(' / ')}</p>
      </div>
    );
  }

  const groups: { key: TbmLine['kind']; title: string }[] = [
    { key: 'work', title: ui('today', L) },
    { key: 'rule', title: ui('rules', L) },
    { key: 'note', title: ui('notes', L) },
  ];
  const all = data.lines.map((l) => textOf(l).text);
  const w = data.weather ?? {};

  const say = (id: string, texts: string[]) => {
    if (speakingId === id) { stopSpeaking(); setSpeakingId(null); return; }
    if (speak(texts, tts, () => setSpeakingId(null))) setSpeakingId(id);
  };

  const onAck = async () => {
    setErr('');
    if (!name.trim()) { setErr(ui('name', L)); return; }
    try { await ackPublicTbm(code, L, name.trim(), team.trim()); setDone(true); stopSpeaking(); }
    catch { setErr(ui('closed', L)); }
  };

  return (
    <div className="tbm-pub" lang={L === 'ko' ? 'ko' : L}>
      <header className="tbm-pub__head">
        <p className="tbm-pub__project">{data.project}</p>
        <h1>{data.title}</h1>
        <p className="tbm-pub__meta">{data.work_date}{data.area ? ` · ${data.area}` : ''}</p>
      </header>

      <section className="tbm-pub__langs" aria-label={ui('pick', L)}>
        <p className="tbm-pub__pick">{ui('pick', L)}</p>
        <div className="tbm-pub__langbtns">
          {(['ko', ...data.languages] as Lang[]).map((l) => (
            <button key={l} type="button" className={`tbm-pub__lang${L === l && lang ? ' is-on' : ''}`} onClick={() => { setLang(l); keepLang(l); stopSpeaking(); setSpeakingId(null); }}>
              {l === 'ko' ? '한국어' : LANG_BY_CODE[l]?.native ?? l}
            </button>
          ))}
        </div>
      </section>

      {lang && (
        <>
          {(w.temp != null || w.wind != null || w.rain) && (
            <section className="tbm-pub__weather">
              <b>{ui('weather', L)}</b>
              {w.temp != null && <span>{w.temp} ℃</span>}
              {w.feels != null && <span>{ui('feels', L)} {w.feels} ℃</span>}
              {w.wind != null && <span>{ui('wind', L)} {w.wind} m/s</span>}
              {w.rain && <span>☂</span>}
            </section>
          )}

          <div className="tbm-pub__bar">
            {hasVoice ? (
              <button type="button" className="tbm-pub__all" onClick={() => say('__all', all)}>{speakingId === '__all' ? ui('stop', L) : ui('listenAll', L)}</button>
            ) : <p className="tbm-pub__novoice">{ui('noVoice', L)}</p>}
          </div>

          {groups.map((g) => {
            const lines = data.lines.filter((l) => l.kind === g.key);
            if (!lines.length) return null;
            return (
              <section key={g.key} className={`tbm-pub__group tbm-pub__group--${g.key}`}>
                <h2>{g.title}</h2>
                <ol>
                  {lines.map((line) => {
                    const t = textOf(line);
                    return (
                      <li key={line.id}>
                        <p className="tbm-pub__text">{t.text}</p>
                        {L !== 'ko' && <p className="tbm-pub__ko">{line.ko}</p>}
                        {hasVoice && <button type="button" className="tbm-pub__say" onClick={() => say(line.id, [t.text])}>{speakingId === line.id ? ui('stop', L) : `🔊 ${ui('listen', L)}`}</button>}
                      </li>
                    );
                  })}
                </ol>
              </section>
            );
          })}

          <section className="tbm-pub__ack">
            {done ? <p className="tbm-pub__done">{ui('acked', L)}</p> : (
              <>
                <label>{ui('name', L)}<input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} autoComplete="name" /></label>
                <label>{ui('team', L)}<input value={team} maxLength={40} onChange={(e) => setTeam(e.target.value)} /></label>
                {err && <p className="tbm-pub__err">{err}</p>}
                <button type="button" className="tbm-pub__ackbtn" onClick={() => void onAck()}>{ui('ack', L)}</button>
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
}
