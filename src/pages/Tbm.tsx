import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { useProjectRole } from '../auth/useProjectRole';
import { errMessage } from '../lib/errors';
import { openClaude } from '../lib/claudePopup';
import { listToolLog, TOOL_LABEL, type ToolLogRow } from '../lib/aiActivity';
import { McpConnect } from '../components/sim45d/McpConnect';
import { CATS, PHRASES, PHRASE_BY_KEY, DEFAULT_GLOSSARY } from '../lib/tbm/phrases';
import { LANGS, LANG_BY_CODE, type LangCode } from '../lib/tbm/langs';
import {
  addGlossary, applyGlossary, browserTranslate, browserTranslateAvailability, browserTranslatorSupported, claudeTodo, createTbm, deleteGlossary,
  deleteTbm, effectiveCell, feelsLike, getTbm, heatLevel, listAcks, listGlossary, listSitePhrases, listTbm, mergeClaudeCells, newLineId, newPublicCode,
  saveTbm, snapshotTranslations, tbmClaudeRequest, upsertSitePhrase, publicUrl,
  type GlossaryRow, type SitePhrase, type TbmAck, type TbmLine, type TbmSession, type TransCell, type Translations,
} from '../lib/tbm/data';

const todayKst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const SRC_LABEL: Record<TransCell['src'], string> = { phrase: '표준 문장', browser: '브라우저 번역', claude: 'Claude', manual: '직접' };
const KIND_LABEL: Record<TbmLine['kind'], string> = { work: '오늘 작업', rule: '위험·수칙', note: '전달 사항' };
const CLAUDE_POLL_MS = 4000;
const CLAUDE_WATCH_MS = 30 * 60_000;
const clock = (iso: string) => new Date(iso).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** 표준 문장 줄 하나(공종의 문장 전부). */
const phraseLines = (cat: string): TbmLine[] => PHRASES.filter((p) => p.cat === cat).map((p) => ({ id: newLineId(), kind: 'rule', ko: p.ko, phraseKey: p.key, cat }));

/**
 * 안전·TBM (시험) — D43. 오늘 작업·날씨·공종으로 TBM 을 만들고, 근로자 언어로 번역해 QR 로 보여 준다.
 * 근로자는 /tbm/<코드> 에서 자기 언어로 읽고 듣고 「확인」을 남긴다(로그인 없음).
 */
export function Tbm() {
  const { projectId = '' } = useParams();
  const { canEdit } = useProjectRole(projectId);
  const [list, setList] = useState<TbmSession[]>([]);
  const [cur, setCur] = useState<TbmSession | null>(null);
  const [dirty, setDirty] = useState(false);
  const [site, setSite] = useState<Map<string, SitePhrase>>(new Map());
  const [glossary, setGlossary] = useState<GlossaryRow[]>([]);
  const [acks, setAcks] = useState<TbmAck[]>([]);
  const [qr, setQr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [avail, setAvail] = useState<Partial<Record<LangCode, string>>>({});
  const [workDraft, setWorkDraft] = useState('');
  const [noteDraft, setNoteDraft] = useState('');
  const [edit, setEdit] = useState<{ line: string; lang: LangCode; text: string } | null>(null);
  const [gl, setGl] = useState({ term: '', standard: '' });
  const [mcpOpen, setMcpOpen] = useState(false);
  /** 「Claude로 번역」을 누른 시각 — 그 뒤의 MIR 연결 도구 기록을 본다(30분). */
  const [claudeSince, setClaudeSince] = useState<string | null>(null);
  const [claudeLog, setClaudeLog] = useState<ToolLogRow[]>([]);
  // 기록을 몇 초마다 볼 때 화면의 최신 상태(묵은 값으로 덮지 않게)
  const curRef = useRef(cur); const dirtyRef = useRef(dirty); const siteRef = useRef(site);
  useEffect(() => { curRef.current = cur; dirtyRef.current = dirty; siteRef.current = site; }, [cur, dirty, site]);

  const refresh = useCallback(async () => {
    const [l, s, g] = await Promise.all([
      listTbm(projectId).catch(() => [] as TbmSession[]),
      listSitePhrases(projectId).catch(() => [] as SitePhrase[]),
      listGlossary(projectId).catch(() => [] as GlossaryRow[]),
    ]);
    setList(l);
    setSite(new Map(s.filter((p) => p.base_key).map((p) => [p.base_key as string, p])));
    setGlossary(g);
    return l;
  }, [projectId]);
  useEffect(() => { void refresh(); }, [refresh]);

  // 고른 TBM 의 확인 현황·QR
  useEffect(() => {
    setAcks([]); setQr('');
    if (!cur?.id) return;
    void listAcks(cur.id).then(setAcks).catch(() => {});
    if (cur.public_code) void QRCode.toDataURL(publicUrl(cur.public_code), { width: 640, margin: 1 }).then(setQr).catch(() => setQr(''));
  }, [cur?.id, cur?.public_code]);

  // 브라우저 내장 번역 가능 여부(언어별)
  useEffect(() => {
    if (!browserTranslatorSupported()) return;
    let alive = true;
    void Promise.all(LANGS.map(async (l) => [l.code, await browserTranslateAvailability(l.code)] as const)).then((r) => { if (alive) setAvail(Object.fromEntries(r)); });
    return () => { alive = false; };
  }, []);

  const patch = (p: Partial<TbmSession>) => { setCur((c) => (c ? { ...c, ...p } : c)); setDirty(true); };

  /** 칸마다 실제로 보일 번역: 저장한 칸(직접·브라우저·Claude) > 표준 문장(현장 고침 우선) — 서버(MIR 연결)와 같은 규칙(core.ts). */
  const cellOf = useCallback((line: TbmLine, lang: LangCode, tr: Translations): TransCell | null => effectiveCell(line, lang, tr, site), [site]);

  /** 저장·게시 때 근로자 화면용 번역을 한 묶음으로(표준 문장 칸도 그때 값으로). */
  const snapshot = (s: TbmSession): Translations => snapshotTranslations(s, site);

  const startNew = async () => {
    setMsg('');
    try {
      const last = list[0];
      const d = todayKst();
      const [, mm, dd] = d.split('-');
      const created = await createTbm(projectId, {
        work_date: d, title: `${Number(mm)}월 ${Number(dd)}일 TBM`, area: last?.area ?? null,
        lines: phraseLines('common'), cats: ['common'], weather: {}, languages: last?.languages?.length ? last.languages : ['zh', 'vi', 'en'],
        translations: {}, status: 'draft',
      });
      await refresh();
      setCur(created); setDirty(false);
    } catch (e) { setMsg(`만들기 실패: ${errMessage(e)}`); }
  };

  const onSave = async (extra?: Partial<TbmSession>): Promise<TbmSession | null> => {
    if (!cur) return null;
    setBusy(true); setMsg('');
    try {
      let next = { ...cur, ...extra };
      // 그사이 Claude(MIR 연결)가 DB 에 저장한 번역 칸을 덮어 지우지 않게 합친다 — 사람이 고친 칸·검수한 칸은 화면 값 그대로
      const remote = await getTbm(cur.id).catch(() => null);
      if (remote) next = { ...next, translations: mergeClaudeCells(next, remote.translations, site).translations };
      const saved = await saveTbm(cur.id, { ...next, translations: snapshot(next) });
      setCur(saved); setDirty(false);
      await refresh();
      return saved;
    } catch (e) { setMsg(`저장 실패: ${errMessage(e)}`); return null; }
    finally { setBusy(false); }
  };

  const onPublish = async () => {
    if (!cur) return;
    const missing = cur.languages.filter((l) => cur.lines.some((line) => !cellOf(line, l, cur.translations)?.text));
    if (missing.length && !window.confirm(`번역이 빈 칸이 있는 언어: ${missing.map((l) => LANG_BY_CODE[l].ko).join(', ')}\n빈 칸은 근로자 화면에 한국어로 보입니다. 게시할까요?`)) return;
    const s = await onSave({ status: 'published', public_code: cur.public_code ?? newPublicCode() });
    if (s) setMsg('게시했습니다. QR 을 인쇄하거나 화면에 띄워 근로자가 열게 하세요.');
  };

  const onClose = async () => { const s = await onSave({ status: 'closed' }); if (s) setMsg('마감했습니다. 근로자 화면이 닫혔습니다.'); };

  const onDelete = async () => {
    if (!cur || !window.confirm(`「${cur.title}」을 지울까요? 확인 기록도 함께 지워집니다.`)) return;
    try { await deleteTbm(cur.id); setCur(null); await refresh(); } catch (e) { setMsg(`삭제 실패: ${errMessage(e)}`); }
  };

  const toggleCat = (cat: string) => {
    if (!cur) return;
    const on = cur.cats.includes(cat);
    const lines = on ? cur.lines.filter((l) => !(l.phraseKey && PHRASE_BY_KEY[l.phraseKey]?.cat === cat)) : [...cur.lines, ...phraseLines(cat).filter((l) => !cur.lines.some((x) => x.phraseKey === l.phraseKey))];
    patch({ cats: on ? cur.cats.filter((c) => c !== cat) : [...cur.cats, cat], lines });
  };

  const addLine = (kind: 'work' | 'note', text: string) => {
    if (!cur || !text.trim()) return;
    patch({ lines: [...cur.lines, { id: newLineId(), kind, ko: text.trim() }] });
    if (kind === 'work') setWorkDraft(''); else setNoteDraft('');
  };
  const removeLine = (id: string) => { if (cur) patch({ lines: cur.lines.filter((l) => l.id !== id) }); };

  const setWeather = (k: 'temp' | 'humidity' | 'wind', v: string) => {
    if (!cur) return;
    const n = v === '' ? null : Number(v);
    const w = { ...cur.weather, [k]: n, source: 'manual' as const };
    w.feels = w.temp != null && w.humidity != null ? feelsLike(w.temp, w.humidity) : null;
    patch({ weather: w });
  };

  const fillBrowser = async (lang: LangCode) => {
    if (!cur) return;
    const todo = cur.lines.filter((l) => !cellOf(l, lang, cur.translations)?.text);
    if (!todo.length) { setMsg(`${LANG_BY_CODE[lang].ko}: 빈 칸이 없습니다.`); return; }
    setBusy(true); setMsg(`${LANG_BY_CODE[lang].ko} 번역 중… (처음이면 브라우저가 번역 모델을 내려받습니다)`);
    try {
      const out = await browserTranslate(lang, todo.map((l) => applyGlossary(l.ko, glossary)));
      const tr: Translations = { ...cur.translations, [lang]: { ...(cur.translations[lang] ?? {}) } };
      todo.forEach((l, i) => { tr[lang]![l.id] = { text: out[i], src: 'browser', ok: false }; });
      patch({ translations: tr });
      setMsg(`${LANG_BY_CODE[lang].ko}: ${todo.length}줄 번역했습니다(검수 필요).`);
    } catch (e) { setMsg(`브라우저 번역 실패: ${errMessage(e)}`); }
    finally { setBusy(false); }
  };

  /** 칸 고치기: 표준 문장이면 현장 문장(사전)으로 저장 — 다음 TBM 에도 쓰인다. */
  const commitEdit = async (okOnly?: { line: TbmLine; lang: LangCode; ok: boolean }) => {
    if (!cur) return;
    const target = okOnly ? { line: okOnly.line, lang: okOnly.lang } : edit ? { line: cur.lines.find((l) => l.id === edit.line)!, lang: edit.lang } : null;
    if (!target?.line) return;
    const { line, lang } = target;
    const curCell = cellOf(line, lang, cur.translations);
    const text = okOnly ? curCell?.text ?? '' : edit!.text.trim();
    const ok = okOnly ? okOnly.ok : true;
    setEdit(null);
    if (line.phraseKey && PHRASE_BY_KEY[line.phraseKey]) {
      const base = PHRASE_BY_KEY[line.phraseKey];
      const s = site.get(base.key);
      try {
        await upsertSitePhrase(projectId, base, {
          translations: { ...(s?.translations ?? {}), [lang]: text },
          reviewed: { ...(s?.reviewed ?? {}), [lang]: ok },
        });
        const fresh = await listSitePhrases(projectId);
        setSite(new Map(fresh.filter((p) => p.base_key).map((p) => [p.base_key as string, p])));
        // 이 TBM 의 저장 칸은 표준 문장 값을 따르게 비운다
        const tr: Translations = { ...cur.translations, [lang]: { ...(cur.translations[lang] ?? {}) } };
        delete tr[lang]![line.id];
        patch({ translations: tr });
      } catch (e) { setMsg(`표준 문장 저장 실패: ${errMessage(e)}`); }
      return;
    }
    const tr: Translations = { ...cur.translations, [lang]: { ...(cur.translations[lang] ?? {}) } };
    tr[lang]![line.id] = { text, src: okOnly ? curCell?.src ?? 'manual' : 'manual', ok };
    patch({ translations: tr });
  };

  /** Claude 가 저장한 번역을 화면으로: 안 고친 화면이면 DB 그대로, 고치는 중이면 Claude 칸만 합친다(저장은 사람이). */
  const pullClaude = useCallback(async () => {
    const c = curRef.current;
    if (!c) return;
    const fresh = await getTbm(c.id).catch(() => null);
    if (!fresh) return;
    if (!dirtyRef.current) {
      setCur((x) => (x && x.id === fresh.id ? fresh : x));
      setMsg('Claude 가 번역을 저장했습니다 — 「Claude」 표시 칸을 확인하고 「검수」를 눌러 주세요.');
      void refresh();
      return;
    }
    const n = mergeClaudeCells(c, fresh.translations, siteRef.current).merged;
    if (!n) return;
    setCur((x) => (x && x.id === c.id ? { ...x, translations: mergeClaudeCells(x, fresh.translations, siteRef.current).translations } : x));
    setMsg(`Claude 번역 ${n}칸을 화면에 합쳤습니다 — 고치던 내용과 함께 「저장」을 눌러 주세요.`);
  }, [refresh]);

  // 「Claude로 번역」 뒤 30분: MIR 연결 도구 기록(ai_tool_log)을 몇 초마다 보고, 번역 저장이 보이면 표를 다시 읽는다
  useEffect(() => {
    if (!claudeSince) return;
    let alive = true;
    const seen = new Set<number>();
    const stopAt = Date.now() + CLAUDE_WATCH_MS;
    const tick = async () => {
      if (document.hidden) return;
      if (Date.now() > stopAt) { setClaudeSince(null); return; }
      const rows = await listToolLog(projectId, claudeSince).catch(() => null);
      if (!alive || !rows) return;
      const mine = rows.filter((r) => r.tool.startsWith('tbm_'));
      const fresh = mine.filter((r) => !seen.has(r.id));
      for (const r of mine) seen.add(r.id);
      setClaudeLog(mine.slice(0, 4));
      if (fresh.some((r) => r.ok && r.tool === 'tbm_save_translation')) await pullClaude();
    };
    void tick();
    const t = window.setInterval(() => void tick(), CLAUDE_POLL_MS);
    return () => { alive = false; window.clearInterval(t); };
  }, [claudeSince, projectId, pullClaude]);

  /** 내 Claude(각자 구독) 창에 요청문을 넣는다 — 팝업 차단을 피하려고 저장보다 먼저 연다(Claude 는 보낸 뒤에야 읽는다). */
  const askClaude = () => {
    if (!cur) return;
    const n = Object.values(claudeTodo(cur, site)).reduce((k, ids) => k + (ids?.length ?? 0), 0);
    if (!n) { setMsg('Claude 가 채울 칸이 없습니다(빈 칸·검수 안 된 기계 번역이 없음).'); return; }
    const { opened, copied } = openClaude(tbmClaudeRequest(cur, cur.languages.map((l) => LANG_BY_CODE[l].ko), n));
    if (dirty) void onSave();
    setClaudeSince(new Date(Date.now() - 5_000).toISOString());
    setClaudeLog([]);
    setMsg(opened
      ? 'Claude 창에 요청문을 넣었습니다 — 보내면 번역이 저장되는 대로 이 표가 바뀝니다. 처음이면 「연결 설정」에서 내 Claude 에 MIR 연결을 먼저 등록하세요.'
      : '팝업이 막혔습니다 — 주소창 오른쪽에서 이 사이트의 팝업을 허용한 뒤 다시 눌러 주세요.');
    void copied.then((ok) => { if (!ok && opened) setMsg('Claude 창을 열었습니다. 요청문이 안 들어가 있으면 한 번 더 눌러 주세요(클립보드 권한 없음).'); });
  };

  const suggested = useMemo(() => {
    if (!cur) return [] as string[];
    const work = cur.lines.filter((l) => l.kind === 'work').map((l) => l.ko).join(' ');
    const s = new Set<string>();
    for (const c of CATS) if (c.hints.some((h) => work.includes(h))) s.add(c.key);
    const f = cur.weather.feels;
    if (f != null && f >= 31) s.add('heat');
    if ((cur.weather.wind ?? 0) >= 10 || cur.weather.rain) s.add('weather');
    if (cur.weather.temp != null && cur.weather.temp <= 0) s.add('cold');
    return [...s].filter((k) => !cur.cats.includes(k));
  }, [cur]);

  const heat = heatLevel(cur?.weather.feels);
  const ackByLang = useMemo(() => {
    const m = new Map<string, TbmAck[]>();
    for (const a of acks) { const l = m.get(a.lang) ?? []; l.push(a); m.set(a.lang, l); }
    return m;
  }, [acks]);

  return (
    <div className="dash tbm">
      <div className="dash-head">
        <h1 className="dash-h1">안전·TBM <span className="tbm-test">시험</span></h1>
        {canEdit && <button className="primary" onClick={() => void startNew()}>+ 새 TBM</button>}
      </div>
      <p className="muted tbm-intro">
        오늘 작업·날씨·공종으로 TBM 을 만들고 근로자 언어로 번역해 QR 로 보여 줍니다. 근로자는 휴대폰으로 자기 언어로 읽고 듣고 「확인」을 남깁니다(로그인 없음).
        표준 문장 번역은 초안이라 국적별 반장이 확인하면 「검수」를 눌러 주세요 — 현장 사전에 남아 다음 TBM 에도 쓰입니다.
      </p>
      {msg && <p className="tbm-msg" role="status">{msg}</p>}

      <div className="tbm-layout">
        <aside className="card tbm-list">
          <h3>TBM 목록</h3>
          {list.length === 0 && <p className="muted">아직 없습니다.</p>}
          {list.map((s) => (
            <button key={s.id} type="button" className={`tbm-item${cur?.id === s.id ? ' is-on' : ''}`}
              onClick={() => { if (dirty && !window.confirm('저장하지 않은 변경이 있습니다. 넘어갈까요?')) return; setCur(s); setDirty(false); setEdit(null); }}>
              <span className="tbm-item__title">{s.title || '(제목 없음)'}</span>
              <span className={`tbm-status tbm-status--${s.status}`}>{s.status === 'published' ? '게시됨' : s.status === 'closed' ? '마감' : '작성 중'}</span>
              <span className="muted tbm-item__meta">{s.work_date} · {s.languages.map((l) => LANG_BY_CODE[l]?.native ?? l).join(' · ')}</span>
            </button>
          ))}
        </aside>

        {!cur ? <section className="card tbm-empty"><p className="muted">왼쪽에서 TBM 을 고르거나 「새 TBM」을 누르세요.</p></section> : (
          <section className="tbm-editor">
            <div className="card tbm-sec">
              <div className="tbm-row">
                <label>날짜<input type="date" value={cur.work_date} disabled={!canEdit} onChange={(e) => patch({ work_date: e.target.value })} /></label>
                <label className="grow">제목<input value={cur.title} disabled={!canEdit} onChange={(e) => patch({ title: e.target.value })} /></label>
                <label className="grow">작업 구역<input value={cur.area ?? ''} disabled={!canEdit} placeholder="예: 연제교 P3~P5" onChange={(e) => patch({ area: e.target.value || null })} /></label>
              </div>
            </div>

            <div className="card tbm-sec">
              <h3>오늘 작업</h3>
              <ul className="tbm-lines">
                {cur.lines.filter((l) => l.kind === 'work').map((l) => (
                  <li key={l.id}>{l.ko}{canEdit && <button className="btn btn--ghost btn--sm" onClick={() => removeLine(l.id)} aria-label="빼기">✕</button>}</li>
                ))}
              </ul>
              {canEdit && (
                <div className="tbm-add">
                  <input value={workDraft} placeholder="예: P4 교각 코핑 거푸집 설치" onChange={(e) => setWorkDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addLine('work', workDraft); }} />
                  <button className="btn btn--sm" onClick={() => addLine('work', workDraft)}>추가</button>
                </div>
              )}
              <p className="muted tbm-hint">4D 공정표의 오늘 작업 불러오기는 다음 단계에서 붙입니다.</p>
            </div>

            <div className="card tbm-sec">
              <h3>날씨</h3>
              <div className="tbm-row">
                <label>기온(℃)<input type="number" step="0.1" value={cur.weather.temp ?? ''} disabled={!canEdit} onChange={(e) => setWeather('temp', e.target.value)} /></label>
                <label>습도(%)<input type="number" step="1" value={cur.weather.humidity ?? ''} disabled={!canEdit} onChange={(e) => setWeather('humidity', e.target.value)} /></label>
                <label>바람(m/s)<input type="number" step="0.1" value={cur.weather.wind ?? ''} disabled={!canEdit} onChange={(e) => setWeather('wind', e.target.value)} /></label>
                <label className="dash-check"><input type="checkbox" checked={!!cur.weather.rain} disabled={!canEdit} onChange={(e) => patch({ weather: { ...cur.weather, rain: e.target.checked, source: 'manual' } })} />비</label>
                <span className="tbm-feels">체감온도 <b>{cur.weather.feels != null ? `${cur.weather.feels} ℃` : '—'}</b></span>
              </div>
              {heat.level > 0 && <p className={`tbm-heat tbm-heat--${heat.level}`}>{heat.text}</p>}
              <p className="muted tbm-hint">체감온도는 기온·습도로 기상청 산식대로 계산합니다. 공공데이터포털 인증키를 넣으면 예보·특보를 자동으로 채웁니다.</p>
            </div>

            <div className="card tbm-sec">
              <h3>위험 분류(공종)</h3>
              <div className="tbm-chips">
                {CATS.filter((c) => c.key !== 'common').map((c) => (
                  <button key={c.key} type="button" disabled={!canEdit} className={`tbm-chip${cur.cats.includes(c.key) ? ' is-on' : ''}${suggested.includes(c.key) ? ' is-suggest' : ''}`} onClick={() => toggleCat(c.key)}>
                    {c.label}{suggested.includes(c.key) ? ' · 제안' : ''}
                  </button>
                ))}
              </div>
              <h3>위험 요인·안전 수칙</h3>
              <ul className="tbm-lines">
                {cur.lines.filter((l) => l.kind === 'rule').map((l) => (
                  <li key={l.id}><span className="tbm-cat">{CATS.find((c) => c.key === l.cat)?.label ?? ''}</span>{l.ko}
                    {canEdit && <button className="btn btn--ghost btn--sm" onClick={() => removeLine(l.id)} aria-label="빼기">✕</button>}</li>
                ))}
              </ul>
              <h3>전달 사항</h3>
              <ul className="tbm-lines">
                {cur.lines.filter((l) => l.kind === 'note').map((l) => {
                  const std = applyGlossary(l.ko, glossary);
                  return (
                    <li key={l.id}>{l.ko}{std !== l.ko && <span className="muted tbm-std"> → 번역할 때: {std}</span>}
                      {canEdit && <button className="btn btn--ghost btn--sm" onClick={() => removeLine(l.id)} aria-label="빼기">✕</button>}</li>
                  );
                })}
              </ul>
              {canEdit && (
                <div className="tbm-add">
                  <input value={noteDraft} placeholder="예: 오후 2시 공구리 타설 — 펌프카 주변 접근 금지" onChange={(e) => setNoteDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addLine('note', noteDraft); }} />
                  <button className="btn btn--sm" onClick={() => addLine('note', noteDraft)}>추가</button>
                </div>
              )}
            </div>

            <div className="card tbm-sec">
              <h3>언어</h3>
              <div className="tbm-chips">
                {LANGS.map((l) => (
                  <button key={l.code} type="button" disabled={!canEdit} className={`tbm-chip${cur.languages.includes(l.code) ? ' is-on' : ''}`}
                    onClick={() => patch({ languages: cur.languages.includes(l.code) ? cur.languages.filter((x) => x !== l.code) : [...cur.languages, l.code] })}
                    title={avail[l.code] ? `이 브라우저 번역: ${avail[l.code] === 'available' ? '바로 됨' : avail[l.code] === 'unavailable' ? '안 됨' : '내려받으면 됨'}` : undefined}>
                    {l.ko} <span className="muted">{l.native}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="card tbm-sec">
              <h3>번역표</h3>
              <p className="muted tbm-hint">
                칸을 눌러 고칩니다. 표준 문장 칸을 고치거나 「검수」하면 현장 사전에 남아 다음 TBM 에도 쓰입니다.
                {browserTranslatorSupported() ? ' 「브라우저 번역」은 이 PC 안에서 무료로 번역합니다(크롬).' : ' 이 브라우저에는 내장 번역이 없습니다 — 크롬 최신 데스크톱에서 「브라우저 번역」이 됩니다.'}
              </p>
              {canEdit && (
                <div className="tbm-ai">
                  <button type="button" className="btn btn--sm btn--primary" disabled={busy} onClick={askClaude}>Claude로 번역</button>
                  <button type="button" className="btn btn--sm btn--ghost" onClick={() => setMcpOpen(true)}>연결 설정</button>
                  <span className="muted">내 Claude(각자 구독, 추가 비용 없음)가 MIR 연결로 빈 칸·검수 안 된 기계 번역만 채웁니다. 사람이 고친 칸·검수한 칸은 그대로입니다.</span>
                </div>
              )}
              {claudeSince && (
                <p className="muted tbm-ai__log" aria-live="polite">
                  Claude 진행: {claudeLog.length === 0 ? 'Claude 창에서 보내면 여기에 뜹니다…' : claudeLog.map((r) => `${r.ok ? '✓' : '✕'} ${TOOL_LABEL[r.tool] ?? r.tool} ${clock(r.created_at)}${r.result ? ` (${r.result})` : ''}`).join(' · ')}
                  {' '}<button type="button" className="btn btn--ghost btn--sm" onClick={() => setClaudeSince(null)}>그만 보기</button>
                </p>
              )}
              <div className="tbm-table-wrap">
                <table className="tbm-table">
                  <thead>
                    <tr>
                      <th>한국어</th>
                      {cur.languages.map((lang) => (
                        <th key={lang}>
                          {LANG_BY_CODE[lang].ko}
                          {canEdit && browserTranslatorSupported() && avail[lang] !== 'unavailable' && (
                            <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void fillBrowser(lang)}>빈 칸 브라우저 번역</button>
                          )}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {cur.lines.map((line) => (
                      <tr key={line.id}>
                        <td><span className="tbm-kind">{KIND_LABEL[line.kind]}</span>{line.ko}</td>
                        {cur.languages.map((lang) => {
                          const c = cellOf(line, lang, cur.translations);
                          const editing = edit?.line === line.id && edit.lang === lang;
                          return (
                            <td key={lang} className={`tbm-cell${c?.text ? '' : ' is-empty'}`}>
                              {editing ? (
                                <span className="tbm-cell__edit">
                                  <textarea value={edit.text} rows={3} autoFocus onChange={(e) => setEdit({ ...edit, text: e.target.value })} />
                                  <span><button className="btn btn--sm btn--primary" onClick={() => void commitEdit()}>저장(검수)</button> <button className="btn btn--sm" onClick={() => setEdit(null)}>취소</button></span>
                                </span>
                              ) : (
                                <>
                                  <button type="button" className="tbm-cell__text" disabled={!canEdit} onClick={() => setEdit({ line: line.id, lang, text: c?.text ?? '' })}>
                                    {c?.text || '번역 필요'}
                                  </button>
                                  {c?.text && (
                                    <span className="tbm-cell__meta">
                                      <span className={`tbm-src tbm-src--${c.src}`}>{SRC_LABEL[c.src]}</span>
                                      {canEdit ? (
                                        <label className={`tbm-ok${c.ok ? ' is-ok' : ''}`}><input type="checkbox" checked={!!c.ok} onChange={(e) => void commitEdit({ line, lang, ok: e.target.checked })} />{c.ok ? '검수됨' : '검수'}</label>
                                      ) : <span className={`tbm-ok${c.ok ? ' is-ok' : ''}`}>{c.ok ? '검수됨' : '검수 필요'}</span>}
                                    </span>
                                  )}
                                </>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {canEdit && (
              <div className="card tbm-sec tbm-actions">
                <button className="btn" disabled={busy || !dirty} onClick={() => void onSave()}>{dirty ? '저장' : '저장됨'}</button>
                {cur.status !== 'published' && <button className="btn btn--primary" disabled={busy} onClick={() => void onPublish()}>게시하기(QR)</button>}
                {cur.status === 'published' && <button className="btn btn--primary" disabled={busy} onClick={() => void onSave()}>고친 내용 다시 게시</button>}
                {cur.status === 'published' && <button className="btn" disabled={busy} onClick={() => void onClose()}>마감</button>}
                <button className="btn btn--danger" disabled={busy} onClick={() => void onDelete()}>삭제</button>
              </div>
            )}

            {cur.status === 'published' && cur.public_code && (
              <div className="card tbm-sec tbm-qr">
                <div className="tbm-qr__img">{qr && <img src={qr} alt="근로자 화면 QR" />}</div>
                <div>
                  <h3>근로자 화면</h3>
                  <p><a href={publicUrl(cur.public_code)} target="_blank" rel="noreferrer">{publicUrl(cur.public_code)}</a></p>
                  <p className="muted">게시한 TBM 은 작업일 기준 3일까지 열립니다. 휴대폰 카메라로 QR 을 찍으면 언어를 골라 읽고 들을 수 있습니다.</p>
                  <button className="btn btn--sm" onClick={() => window.print()}>QR 인쇄</button>
                </div>
              </div>
            )}

            {cur.status !== 'draft' && (
              <div className="card tbm-sec">
                <h3>확인 현황 <span className="muted">({acks.length}명)</span> <button className="btn btn--ghost btn--sm" onClick={() => void listAcks(cur.id).then(setAcks)}>새로고침</button></h3>
                {acks.length === 0 ? <p className="muted">아직 확인한 사람이 없습니다.</p> : (
                  <ul className="tbm-acks">
                    {[...ackByLang.entries()].map(([lang, rows]) => (
                      <li key={lang}><b>{LANG_BY_CODE[lang]?.ko ?? (lang === 'ko' ? '한국어' : lang)}</b> {rows.length}명 — {rows.map((r) => `${r.worker_name}${r.team ? `(${r.team})` : ''}`).join(', ')}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <details className="card tbm-sec">
              <summary>현장 은어 사전 <span className="muted">— 번역 전에 표준어로 바꿉니다</span></summary>
              <ul className="tbm-gloss">
                {glossary.map((g) => (
                  <li key={g.id}><b>{g.term}</b> → {g.standard}{canEdit && <button className="btn btn--ghost btn--sm" onClick={() => void deleteGlossary(g.id).then(refresh)}>✕</button>}</li>
                ))}
              </ul>
              {canEdit && (
                <div className="tbm-add">
                  <input value={gl.term} placeholder="은어(예: 공구리)" onChange={(e) => setGl({ ...gl, term: e.target.value })} />
                  <input value={gl.standard} placeholder="표준어(예: 콘크리트)" onChange={(e) => setGl({ ...gl, standard: e.target.value })} />
                  <button className="btn btn--sm" onClick={() => { if (gl.term.trim() && gl.standard.trim()) void addGlossary(projectId, gl.term, gl.standard).then(() => { setGl({ term: '', standard: '' }); return refresh(); }).catch((e) => setMsg(`사전 저장 실패: ${errMessage(e)}`)); }}>추가</button>
                </div>
              )}
              <p className="muted tbm-hint">기본: {DEFAULT_GLOSSARY.map(([a, b]) => `${a}→${b}`).join(', ')}</p>
            </details>

            {cur.status === 'published' && cur.public_code && (
              <div className="tbm-print" aria-hidden>
                <h1>{cur.title}</h1>
                <p>{cur.work_date}{cur.area ? ` · ${cur.area}` : ''}</p>
                {qr && <img src={qr} alt="" />}
                <p className="tbm-print__langs">{cur.languages.map((l) => LANG_BY_CODE[l].native).join(' · ')}</p>
                <p>{publicUrl(cur.public_code)}</p>
                <ol>{cur.lines.map((l) => <li key={l.id}>{l.ko}</li>)}</ol>
              </div>
            )}
          </section>
        )}
      </div>
      {mcpOpen && <McpConnect projectId={projectId} example={'"오늘 TBM 번역 채워줘"'} onClose={() => setMcpOpen(false)} />}
    </div>
  );
}
