import { useEffect, useMemo, useState } from 'react';
import { CATS, DEFAULT_GLOSSARY, PHRASES, PHRASE_BY_KEY } from '../../lib/tbm/phrases';
import { LANGS, LANG_BY_CODE, KO_TTS, type LangCode } from '../../lib/tbm/langs';
import {
  addGlossary, applyGlossary, browserTranslatorSupported, browserTranslateToKo, deleteAck, deleteGlossary, feelsLike, heatLevel,
  newLineId, snapshotTranslations, voicesFor,
  type GlossaryRow, type SitePhrase, type TbmAck, type TbmLine, type TbmPublic, type TbmSession, type TransCell, type Translations,
} from '../../lib/tbm/data';
import type { ToolLogRow } from '../../lib/aiActivity';
import { TOOL_LABEL } from '../../lib/aiActivity';
import { errMessage } from '../../lib/errors';
import { AckForm, type AckValue } from './AckForm';
import { TbmIcon, catIcon, type TbmIconName } from './TbmIcon';
import { WorkerView, type WorkerLang } from './WorkerView';

export interface TbmCtl {
  projectId: string;
  project: string;
  cur: TbmSession;
  canEdit: boolean;
  busy: boolean;
  patch: (p: Partial<TbmSession>) => void;
  cellOf: (line: TbmLine, lang: LangCode, tr: Translations) => TransCell | null;
  site: Map<string, SitePhrase>;
  glossary: GlossaryRow[];
  refresh: () => Promise<unknown>;
  setMsg: (m: string) => void;
  /** 작업 구역(BIM) 사진 — 고른 TBM 하나만 따로 읽는다. */
  areaImage: string | null;
  /** 이 현장이 자체 엔진 통합모델이면 true(Autodesk 뷰어 현장은 아직 작업 구역 지정 안 됨). */
  bimReady: boolean;
  onPickArea: () => void;
  onShowArea: () => void;
  onClearArea: () => void;
}

const KIND_LABEL: Record<TbmLine['kind'], string> = { work: '오늘 작업', rule: '위험·수칙', note: '전달 사항' };
const SRC_LABEL: Record<TransCell['src'], string> = { phrase: '표준 문장', browser: '브라우저 번역', claude: 'Claude', manual: '직접' };
const clock = (iso: string) => new Date(iso).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
const langKo = (c: string) => (c === 'ko' ? '한국어' : LANG_BY_CODE[c]?.ko ?? c);

/** 공종 하나의 표준 문장 줄. */
export const phraseLines = (cat: string): TbmLine[] => PHRASES.filter((p) => p.cat === cat).map((p) => ({ id: newLineId(), kind: 'rule', ko: p.ko, phraseKey: p.key, cat }));

function AddRow({ placeholder, onAdd, disabled }: { placeholder: string; onAdd: (t: string) => void; disabled?: boolean }) {
  const [v, setV] = useState('');
  const add = () => { if (v.trim()) { onAdd(v.trim()); setV(''); } };
  return (
    <div className="tbm-addrow">
      <TbmIcon name="plus" size={16} />
      <input value={v} placeholder={placeholder} disabled={disabled} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) add(); }} />
      <button type="button" className="btn btn--sm" disabled={disabled || !v.trim()} onClick={add}>추가</button>
    </div>
  );
}

function Block({ icon, title, count, hint, children, tone }: { icon: TbmIconName; title: string; count?: number; hint?: string; children: React.ReactNode; tone?: string }) {
  return (
    <section className={`tbm-block${tone ? ` tbm-block--${tone}` : ''}`}>
      <header className="tbm-block__head">
        <span className="tbm-block__icon"><TbmIcon name={icon} size={18} /></span>
        <h3>{title}</h3>
        {count != null && <span className="tbm-block__n">{count}</span>}
        {hint && <span className="tbm-block__hint">{hint}</span>}
      </header>
      {children}
    </section>
  );
}

// =====================================================================
// ① 내용 — 오늘 작업 · 위험요인·대책(공종 라이브러리) · 전달 사항 · 날씨 · 언어
// =====================================================================
export function ContentTab({ ctl }: { ctl: TbmCtl }) {
  const { cur, canEdit, patch, glossary } = ctl;
  const [gl, setGl] = useState({ term: '', standard: '' });
  const work = cur.lines.filter((l) => l.kind === 'work');
  const rules = cur.lines.filter((l) => l.kind === 'rule');
  const notes = cur.lines.filter((l) => l.kind === 'note');

  const addLine = (kind: TbmLine['kind'], text: string) => patch({ lines: [...cur.lines, { id: newLineId(), kind, ko: text }] });
  const removeLine = (id: string) => patch({ lines: cur.lines.filter((l) => l.id !== id) });
  const toggleCat = (cat: string) => {
    const on = cur.cats.includes(cat);
    const lines = on ? cur.lines.filter((l) => !(l.phraseKey && PHRASE_BY_KEY[l.phraseKey]?.cat === cat))
      : [...cur.lines, ...phraseLines(cat).filter((l) => !cur.lines.some((x) => x.phraseKey === l.phraseKey))];
    patch({ cats: on ? cur.cats.filter((c) => c !== cat) : [...cur.cats, cat], lines });
  };
  const setWeather = (k: 'temp' | 'humidity' | 'wind', v: string) => {
    const n = v === '' ? null : Number(v);
    const w = { ...cur.weather, [k]: n, source: 'manual' as const };
    w.feels = w.temp != null && w.humidity != null ? feelsLike(w.temp, w.humidity) : null;
    patch({ weather: w });
  };

  const suggested = useMemo(() => {
    const text = work.map((l) => l.ko).join(' ');
    const s = new Set<string>();
    for (const c of CATS) if (c.hints.some((h) => text.includes(h))) s.add(c.key);
    const f = cur.weather.feels;
    if (f != null && f >= 31) s.add('heat');
    if ((cur.weather.wind ?? 0) >= 10 || cur.weather.rain) s.add('weather');
    if (cur.weather.temp != null && cur.weather.temp <= 0) s.add('cold');
    return s;
  }, [work, cur.weather]);

  // 위험 줄을 공종별로 묶어 보여 준다(직접 쓴 수칙은 「현장 수칙」)
  const ruleGroups = useMemo(() => {
    const order = [...cur.cats, ...new Set(rules.map((r) => r.cat ?? 'site'))];
    const seen = new Set<string>();
    return order.filter((k) => !seen.has(k) && seen.add(k)).map((k) => ({ key: k, label: k === 'site' ? '현장 수칙' : CATS.find((c) => c.key === k)?.label ?? k, lines: rules.filter((r) => (r.cat ?? 'site') === k) })).filter((g) => g.lines.length);
  }, [cur.cats, rules]);

  const heat = heatLevel(cur.weather.feels);
  const lineRow = (l: TbmLine, extra?: React.ReactNode) => (
    <li key={l.id} className="tbm-line">
      <span className="tbm-line__text">{l.ko}{extra}</span>
      {canEdit && <button type="button" className="tbm-x" onClick={() => removeLine(l.id)} aria-label="빼기"><TbmIcon name="x" size={14} /></button>}
    </li>
  );

  return (
    <div className="tbm-content">
      <div className="tbm-content__main">
        <Block icon="hardhat" title="오늘 작업" count={work.length} hint="작업을 적으면 관련 공종을 오른쪽에서 제안합니다">
          {work.length === 0 && <p className="tbm-empty-line">아직 없습니다 — 오늘 이 작업반이 하는 일을 한 줄씩 적어 주세요.</p>}
          <ul className="tbm-lines">{work.map((l) => lineRow(l))}</ul>
          {canEdit && <AddRow placeholder="예: P4 교각 코핑 거푸집 설치" onAdd={(t) => addLine('work', t)} />}
        </Block>

        <Block icon="alert" title="위험요인·안전대책" count={rules.length} tone="warn" hint="공종을 고르면 표준 문장(11개 언어 번역 포함)이 들어옵니다">
          {ruleGroups.length === 0 && <p className="tbm-empty-line">오른쪽 「위험 분류」에서 오늘 공종을 골라 주세요.</p>}
          {ruleGroups.map((g) => (
            <div key={g.key} className="tbm-rgroup">
              <div className="tbm-rgroup__head"><TbmIcon name={g.key === 'site' ? 'pen' : catIcon(g.key)} size={16} />{g.label}<span>{g.lines.length}</span></div>
              <ul className="tbm-lines">{g.lines.map((l) => lineRow(l))}</ul>
            </div>
          ))}
          {canEdit && <AddRow placeholder="현장 수칙 직접 추가 (예: 개구부 덮개 고정 상태 확인 후 작업)" onAdd={(t) => addLine('rule', t)} />}
        </Block>

        <Block icon="message" title="전달 사항" count={notes.length} hint="현장 은어는 번역할 때 표준어로 바꿉니다">
          <ul className="tbm-lines">
            {notes.map((l) => { const std = applyGlossary(l.ko, glossary); return lineRow(l, std !== l.ko ? <span className="tbm-std"> → 번역할 때: {std}</span> : null); })}
          </ul>
          {canEdit && <AddRow placeholder="예: 오후 2시 공구리 타설 — 펌프카 주변 접근 금지" onAdd={(t) => addLine('note', t)} />}
        </Block>
      </div>

      <aside className="tbm-content__side">
        <section className="tbm-area">
          <header><TbmIcon name="cat-bridge" size={18} /><h3>작업 구역 (BIM)</h3>{cur.area_view && <span className="muted">부재 {cur.area_view.count}개</span>}</header>
          {cur.area_view ? (
            <>
              <button type="button" className="tbm-area__img" onClick={ctl.onShowArea} title="통합모델에서 이 시점으로 열기">
                {ctl.areaImage ? <img src={ctl.areaImage} alt="작업 구역 3D 화면" /> : <span className="tbm-area__ph"><TbmIcon name="cat-bridge" size={28} /></span>}
              </button>
              {cur.area_view.names.length > 0 && <p className="tbm-area__names">{cur.area_view.names.slice(0, 4).join(' · ')}{cur.area_view.count > 4 ? ` 외 ${cur.area_view.count - Math.min(4, cur.area_view.names.length)}개` : ''}</p>}
              <div className="tbm-area__btns">
                <button type="button" className="btn btn--sm" onClick={ctl.onShowArea}><TbmIcon name="monitor" size={15} />3D에서 보기</button>
                {canEdit && <button type="button" className="btn btn--sm" onClick={ctl.onPickArea}><TbmIcon name="refresh" size={15} />다시 지정</button>}
                {canEdit && <button type="button" className="btn btn--sm btn--ghost" onClick={ctl.onClearArea}>지우기</button>}
              </div>
            </>
          ) : ctl.bimReady ? (
            <div className="tbm-area__empty">
              <p>통합모델에서 오늘 작업할 곳의 시점과 부재를 고르면 <b>진행 모드·근로자 휴대폰·일지</b>에 그 화면이 함께 나옵니다. 장비 운용이 개발되면 같은 화면에 장비 배치도 겹쳐 보입니다.</p>
              {canEdit && <button type="button" className="btn btn--sm btn--primary" onClick={ctl.onPickArea}><TbmIcon name="cat-bridge" size={15} />3D 모델에서 지정</button>}
            </div>
          ) : <p className="tbm-area__empty muted">이 현장의 통합모델은 Autodesk 뷰어라 작업 구역 지정은 자체 엔진 현장부터 됩니다.</p>}
        </section>

        <section className={`tbm-weather tbm-weather--${heat.level}`}>
          <header><TbmIcon name="thermo" size={18} /><h3>날씨·폭염</h3><span className="tbm-weather__src">{cur.weather.source === 'api' ? '기상청' : '직접 입력'}</span></header>
          <div className="tbm-weather__body">
            <div className="tbm-weather__feels">
              <span>체감온도</span>
              <b className="tabular">{cur.weather.feels != null ? cur.weather.feels : '—'}<small>℃</small></b>
            </div>
            <div className="tbm-weather__inputs">
              <label>기온<input type="number" step="0.1" value={cur.weather.temp ?? ''} disabled={!canEdit} onChange={(e) => setWeather('temp', e.target.value)} /><em>℃</em></label>
              <label>습도<input type="number" step="1" value={cur.weather.humidity ?? ''} disabled={!canEdit} onChange={(e) => setWeather('humidity', e.target.value)} /><em>%</em></label>
              <label>바람<input type="number" step="0.1" value={cur.weather.wind ?? ''} disabled={!canEdit} onChange={(e) => setWeather('wind', e.target.value)} /><em>m/s</em></label>
              <label className="tbm-weather__rain"><input type="checkbox" checked={!!cur.weather.rain} disabled={!canEdit} onChange={(e) => patch({ weather: { ...cur.weather, rain: e.target.checked, source: 'manual' } })} />비</label>
            </div>
          </div>
          {heat.level > 0 ? <p className="tbm-weather__alert">{heat.text}</p> : <p className="tbm-weather__note">기온·습도로 기상청 산식대로 계산합니다(키를 넣으면 예보 자동).</p>}
        </section>

        <section className="tbm-lib">
          <header><TbmIcon name="list" size={18} /><h3>위험 분류</h3><span className="muted">{cur.cats.filter((c) => c !== 'common').length}개 선택</span></header>
          <div className="tbm-lib__grid">
            {CATS.filter((c) => c.key !== 'common').map((c) => {
              const on = cur.cats.includes(c.key);
              const sug = !on && suggested.has(c.key);
              return (
                <button key={c.key} type="button" disabled={!canEdit} className={`tbm-tile${on ? ' is-on' : ''}${sug ? ' is-suggest' : ''}`} onClick={() => toggleCat(c.key)} aria-pressed={on}>
                  <TbmIcon name={catIcon(c.key)} size={22} />
                  <span>{c.label}</span>
                  {on ? <i className="tbm-tile__mark"><TbmIcon name="check" size={12} /></i> : sug ? <i className="tbm-tile__sug">제안</i> : null}
                </button>
              );
            })}
          </div>
        </section>

        <section className="tbm-langs">
          <header><TbmIcon name="globe" size={18} /><h3>근로자 언어</h3><span className="muted">{cur.languages.length}개</span></header>
          <div className="tbm-langs__list">
            {LANGS.map((l) => {
              const on = cur.languages.includes(l.code);
              return (
                <button key={l.code} type="button" disabled={!canEdit} className={`tbm-langchip${on ? ' is-on' : ''}`} aria-pressed={on}
                  onClick={() => patch({ languages: on ? cur.languages.filter((x) => x !== l.code) : [...cur.languages, l.code] })}>
                  {on && <TbmIcon name="check" size={13} />}{l.ko}<em>{l.native}</em>
                </button>
              );
            })}
          </div>
        </section>

        <details className="tbm-gloss">
          <summary><TbmIcon name="translate" size={16} />현장 은어 사전 <span className="muted">{glossary.length + DEFAULT_GLOSSARY.length}개</span></summary>
          <ul>{glossary.map((g) => <li key={g.id}><b>{g.term}</b> → {g.standard}{canEdit && <button type="button" className="tbm-x" onClick={() => void deleteGlossary(g.id).then(ctl.refresh)} aria-label="지우기"><TbmIcon name="x" size={12} /></button>}</li>)}</ul>
          {canEdit && (
            <div className="tbm-gloss__add">
              <input value={gl.term} placeholder="은어 (예: 공구리)" onChange={(e) => setGl({ ...gl, term: e.target.value })} />
              <input value={gl.standard} placeholder="표준어 (예: 콘크리트)" onChange={(e) => setGl({ ...gl, standard: e.target.value })} />
              <button type="button" className="btn btn--sm" onClick={() => { if (gl.term.trim() && gl.standard.trim()) void addGlossary(ctl.projectId, gl.term, gl.standard).then(() => { setGl({ term: '', standard: '' }); return ctl.refresh(); }).catch((e) => ctl.setMsg(`사전 저장 실패: ${errMessage(e)}`)); }}>추가</button>
            </div>
          )}
          <p className="muted tbm-gloss__base">기본: {DEFAULT_GLOSSARY.map(([a, b]) => `${a}→${b}`).join(', ')}</p>
        </details>
      </aside>
    </div>
  );
}

// =====================================================================
// ② 번역 — 언어별 탭 + 문장 목록(칸 고침·검수) + 근로자 휴대폰 미리보기
// =====================================================================
export function TranslateTab({ ctl, lang, setLang, avail, onBrowser, onClaude, onConnect, claudeOn, claudeLog, onStopClaude, onCommit }: {
  ctl: TbmCtl;
  lang: LangCode;
  setLang: (l: LangCode) => void;
  avail: Partial<Record<LangCode, string>>;
  onBrowser: (l: LangCode) => void;
  onClaude: () => void;
  onConnect: () => void;
  claudeOn: boolean;
  claudeLog: ToolLogRow[];
  onStopClaude: () => void;
  onCommit: (line: TbmLine, lang: LangCode, v: { text?: string; ok: boolean }) => Promise<void>;
}) {
  const { cur, canEdit, busy, cellOf, glossary, site } = ctl;
  const [edit, setEdit] = useState<{ line: string; text: string } | null>(null);
  const stats = (l: LangCode) => {
    const cells = cur.lines.map((line) => cellOf(line, l, cur.translations));
    return { total: cur.lines.length, filled: cells.filter((c) => c?.text).length, ok: cells.filter((c) => c?.ok).length };
  };
  const preview: TbmPublic = useMemo(() => ({
    title: cur.title, area: cur.area, work_date: cur.work_date, lines: cur.lines, weather: cur.weather, languages: cur.languages,
    translations: snapshotTranslations(cur, site), project: ctl.project, acks: 0, leader: cur.leader, crew: cur.crew,
    area_view: cur.area_view ? { names: cur.area_view.names, count: cur.area_view.count, at: cur.area_view.at } : null, has_area_image: !!ctl.areaImage,
  }), [cur, site, ctl.project, ctl.areaImage]);
  const st = stats(lang);

  return (
    <div className="tbm-trans">
      <div className="tbm-trans__langs" role="tablist" aria-label="번역 언어">
        {cur.languages.map((l) => {
          const s = stats(l);
          return (
            <button key={l} type="button" role="tab" aria-selected={l === lang} className={`tbm-langtab${l === lang ? ' is-on' : ''}${s.filled < s.total ? ' has-gap' : ''}`} onClick={() => { setLang(l); setEdit(null); }}>
              <b>{LANG_BY_CODE[l].ko}</b><em>{LANG_BY_CODE[l].native}</em>
              <span className="tbm-langtab__bar"><i style={{ width: `${(s.filled / Math.max(1, s.total)) * 100}%` }} /><i className="is-ok" style={{ width: `${(s.ok / Math.max(1, s.total)) * 100}%` }} /></span>
              <span className="tbm-langtab__meta tabular">{s.filled}/{s.total}{s.ok ? ` · 검수 ${s.ok}` : ''}</span>
            </button>
          );
        })}
        {cur.languages.length === 0 && <p className="muted">① 내용 탭에서 근로자 언어를 골라 주세요.</p>}
      </div>

      {cur.languages.length > 0 && (
        <>
          <div className="tbm-trans__tools">
            <span className="tbm-trans__title"><b>{LANG_BY_CODE[lang].ko}</b> · 빈 칸 {st.total - st.filled} · 검수 {st.ok}/{st.total}</span>
            <span className="spacer" />
            {canEdit && browserTranslatorSupported() && avail[lang] !== 'unavailable' && (
              <button type="button" className="btn btn--sm" disabled={busy} onClick={() => onBrowser(lang)}><TbmIcon name="translate" size={16} />빈 칸 브라우저 번역</button>
            )}
            {canEdit && <button type="button" className="btn btn--sm btn--primary" disabled={busy} onClick={onClaude}><TbmIcon name="sparkle" size={16} />Claude로 번역</button>}
            {canEdit && <button type="button" className="btn btn--sm btn--ghost" onClick={onConnect}>연결 설정</button>}
          </div>
          {claudeOn && (
            <p className="tbm-ai__log" aria-live="polite">
              <TbmIcon name="sparkle" size={14} /> Claude 진행: {claudeLog.length === 0 ? 'Claude 창에서 보내면 여기에 뜹니다…' : claudeLog.map((r) => `${r.ok ? '✓' : '✕'} ${TOOL_LABEL[r.tool] ?? r.tool} ${clock(r.created_at)}${r.result ? ` (${r.result})` : ''}`).join(' · ')}
              {' '}<button type="button" className="btn btn--ghost btn--sm" onClick={onStopClaude}>그만 보기</button>
            </p>
          )}
          <div className="tbm-trans__body">
            <ol className="tbm-trows">
              {cur.lines.map((line) => {
                const c = cellOf(line, lang, cur.translations);
                const std = applyGlossary(line.ko, glossary);
                const editing = edit?.line === line.id;
                return (
                  <li key={line.id} className={`tbm-trow${c?.text ? '' : ' is-empty'}${c?.ok ? ' is-ok' : ''}`}>
                    <div className="tbm-trow__ko">
                      <span className={`tbm-kind tbm-kind--${line.kind}`}>{KIND_LABEL[line.kind]}</span>
                      <p>{line.ko}</p>
                      {std !== line.ko && <span className="tbm-std">→ {std}</span>}
                    </div>
                    <div className="tbm-trow__tr" lang={lang}>
                      {editing ? (
                        <div className="tbm-trow__edit">
                          <textarea value={edit.text} rows={3} autoFocus onChange={(e) => setEdit({ ...edit, text: e.target.value })} />
                          <span>
                            <button type="button" className="btn btn--sm btn--primary" onClick={() => { const t = edit.text.trim(); setEdit(null); void onCommit(line, lang, { text: t, ok: true }); }}>저장(검수)</button>
                            <button type="button" className="btn btn--sm" onClick={() => setEdit(null)}>취소</button>
                          </span>
                        </div>
                      ) : (
                        <>
                          <button type="button" className="tbm-trow__text" disabled={!canEdit} onClick={() => setEdit({ line: line.id, text: c?.text ?? '' })}>
                            {c?.text || <span className="tbm-trow__need"><TbmIcon name="pen" size={14} />번역 필요 — 눌러서 쓰기</span>}
                          </button>
                          {c?.text && (
                            <span className="tbm-trow__meta">
                              <span className={`tbm-src tbm-src--${c.src}`}>{SRC_LABEL[c.src]}</span>
                              {canEdit ? (
                                <label className={`tbm-ok${c.ok ? ' is-ok' : ''}`}><input type="checkbox" checked={!!c.ok} onChange={(e) => void onCommit(line, lang, { ok: e.target.checked })} />{c.ok ? '검수됨' : '검수'}</label>
                              ) : <span className={`tbm-ok${c.ok ? ' is-ok' : ''}`}>{c.ok ? '검수됨' : '검수 필요'}</span>}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
            <aside className="tbm-trans__preview" aria-label="근로자 화면 미리보기">
              <div className="tbm-phone"><div className="tbm-phone__screen">
                <WorkerView data={preview} lang={lang as WorkerLang} onLang={(l) => { if (l !== 'ko') setLang(l); }} preview areaImage={ctl.areaImage} />
              </div></div>
              <p className="muted">근로자 휴대폰 화면 미리보기 · {LANG_BY_CODE[lang].native}</p>
            </aside>
          </div>
          <p className="muted tbm-trans__foot">칸을 눌러 고치면 「직접」·검수됨이 됩니다. 표준 문장을 고치거나 검수하면 현장 사전에 남아 다음 TBM 에도 쓰입니다.</p>
        </>
      )}
    </div>
  );
}

// =====================================================================
// ③ 진행 — 큰 화면 진행 모드 · 각자 휴대폰(QR) · 반장 기기 서명
// =====================================================================
export function RunTab({ ctl, qr, url, onPresent, onPublish, onDeviceSign, onPrintQr }: {
  ctl: TbmCtl; qr: string; url: string | null; onPresent: () => void; onPublish: () => void; onDeviceSign: () => void; onPrintQr: () => void;
}) {
  const { cur, canEdit } = ctl;
  const [voicesReady, setVoicesReady] = useState(0);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (typeof speechSynthesis === 'undefined') return;
    const on = () => setVoicesReady((n) => n + 1);
    speechSynthesis.addEventListener('voiceschanged', on);
    on();
    return () => speechSynthesis.removeEventListener('voiceschanged', on);
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const voice = useMemo(() => [{ code: 'ko', name: '한국어', ok: voicesFor(KO_TTS).length > 0 }, ...cur.languages.map((l) => ({ code: l, name: LANG_BY_CODE[l].ko, ok: voicesFor(LANG_BY_CODE[l].tts).length > 0 }))], [cur.languages, voicesReady]);
  const published = cur.status === 'published' && !!cur.public_code;

  return (
    <div className="tbm-run">
      <section className="tbm-run__hero">
        <div className="tbm-run__copy">
          <span className="tbm-run__kicker"><TbmIcon name="monitor" size={16} />조회장 큰 화면</span>
          <h3>진행 모드로 TBM 하기</h3>
          <p>태블릿·노트북·TV 에 띄우고 스피커를 연결하세요. 한 장에 한 문장씩 <b>한국어와 근로자 언어(최대 4개)</b>를 함께 보여 주고, 「읽기」를 누르면 한국어 → 각 언어 순서로 읽어 줍니다.</p>
          <ol className="tbm-run__steps">
            <li><b>1</b>표지의 QR 로 근로자 휴대폰을 연결</li>
            <li><b>2</b>문장마다 읽기(자동 진행 가능) — ← → 키·스페이스로 조작</li>
            <li><b>3</b>마지막 장에서 확인·서명 인원 확인</li>
          </ol>
          {canEdit && <button type="button" className="btn btn--primary btn--lg" onClick={onPresent}><TbmIcon name="play" size={20} />진행 모드 시작</button>}
        </div>
        <div className="tbm-run__voices">
          <h4>이 기기에서 읽어 줄 수 있는 언어</h4>
          <ul>{voice.map((v) => <li key={v.code} className={v.ok ? 'is-ok' : ''}><TbmIcon name={v.ok ? 'speaker' : 'x'} size={15} />{v.name}<em>{v.ok ? '음성 있음' : '글자로 안내'}</em></li>)}</ul>
          <p className="muted">음성은 기기·브라우저마다 다릅니다(안드로이드 크롬은 대부분 됨). 없는 언어는 화면 글자로 보여 줍니다.</p>
        </div>
      </section>

      <div className="tbm-run__grid">
        <section className="tbm-run__card">
          <h3><TbmIcon name="qr" size={18} />각자 휴대폰으로 (QR)</h3>
          {published ? (
            <div className="tbm-run__qr">
              {qr && <img src={qr} alt="근로자 화면 QR" />}
              <div>
                <p>근로자가 카메라로 찍으면 <b>앱 설치·가입 없이</b> 자기 언어로 읽고 듣고, 확인·서명합니다. 작업일 기준 3일까지 열립니다.</p>
                {url && <p className="tbm-run__url">{url.replace(/^https?:\/\//, '')}</p>}
                <div className="tbm-run__btns">
                  {url && <button type="button" className="btn btn--sm" onClick={() => void navigator.clipboard?.writeText(url).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); })}><TbmIcon name="link" size={15} />{copied ? '복사됨' : '주소 복사'}</button>}
                  {url && <a className="btn btn--sm" href={url} target="_blank" rel="noreferrer"><TbmIcon name="phone" size={15} />근로자 화면 열기</a>}
                  <button type="button" className="btn btn--sm" onClick={onPrintQr}><TbmIcon name="printer" size={15} />QR 안내문 인쇄</button>
                </div>
              </div>
            </div>
          ) : (
            <div className="tbm-run__pending">
              <p>게시하면 QR 이 생깁니다. 번역 빈 칸은 근로자 화면에 한국어로 보입니다.</p>
              {canEdit && <button type="button" className="btn btn--primary" onClick={onPublish}><TbmIcon name="qr" size={16} />게시하고 QR 만들기</button>}
            </div>
          )}
        </section>
        <section className="tbm-run__card">
          <h3><TbmIcon name="pen" size={18} />반장 기기로 서명 받기</h3>
          <p>휴대폰이 없거나 QR 이 어려운 근로자는 이 기기에서 차례로 확인·서명합니다. 언어를 고르면 그 언어로 안내합니다.</p>
          {canEdit && <button type="button" className="btn" onClick={onDeviceSign} disabled={!published}><TbmIcon name="users" size={16} />서명 받기 시작</button>}
          {!published && <p className="muted">게시한 뒤에 쓸 수 있습니다.</p>}
        </section>
      </div>
    </div>
  );
}

// =====================================================================
// ④ 확인·기록 — 참석 요약 · 명단(몸 상태·보호구·서명·질문) · 현장 사진 · 일지 출력
// =====================================================================
export function RecordTab({ ctl, acks, onRefreshAcks, photoUrls, onAddPhotos, onRemovePhoto, onPrintLog, uploading }: {
  ctl: TbmCtl; acks: TbmAck[]; onRefreshAcks: () => void; photoUrls: Record<string, string>;
  onAddPhotos: (files: FileList) => void; onRemovePhoto: (path: string) => void; onPrintLog: () => void; uploading: boolean;
}) {
  const { cur, canEdit } = ctl;
  const [tr, setTr] = useState<Record<string, string>>({});
  const bad = acks.filter((a) => a.health === 'bad');
  const noPpe = acks.filter((a) => a.checks && a.checks.ppe === false);
  const comments = acks.filter((a) => a.comment);
  const byLang = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of acks) m.set(a.lang, (m.get(a.lang) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]);
  }, [acks]);
  const translate = async (a: TbmAck) => {
    if (!a.comment) return;
    if (a.lang === 'ko') { setTr((x) => ({ ...x, [a.id]: a.comment! })); return; }
    try { const t = await browserTranslateToKo(a.lang, a.comment); setTr((x) => ({ ...x, [a.id]: t })); }
    catch (e) { setTr((x) => ({ ...x, [a.id]: `번역 안 됨 — ${errMessage(e)}` })); }
  };
  const kpi = (label: string, value: number, tone: string, icon: TbmIconName, sub?: string) => (
    <div className={`tbm-kpi tbm-kpi--${tone}`}>
      <span className="tbm-kpi__icon"><TbmIcon name={icon} size={18} /></span>
      <span className="tbm-kpi__label">{label}</span>
      <b className="tbm-kpi__value tabular">{value}</b>
      {sub && <span className="tbm-kpi__sub">{sub}</span>}
    </div>
  );

  return (
    <div className="tbm-rec">
      <div className="tbm-kpis">
        {kpi('참석·서명', acks.length, 'brand', 'users', byLang.length ? byLang.map(([k, n]) => `${langKo(k)} ${n}`).join(' · ') : '아직 없음')}
        {kpi('몸 상태 나쁨', bad.length, bad.length ? 'danger' : 'muted', 'heart', bad.length ? bad.map((a) => a.worker_name).join(', ') : '없음')}
        {kpi('보호구 미확인', noPpe.length, noPpe.length ? 'warn' : 'muted', 'hardhat', noPpe.length ? noPpe.map((a) => a.worker_name).join(', ') : '없음')}
        {kpi('질문·위험 제보', comments.length, comments.length ? 'info' : 'muted', 'message', comments.length ? '아래 명단에서 확인' : '없음')}
      </div>

      <section className="tbm-card">
        <header className="tbm-card__head">
          <h3><TbmIcon name="list" size={18} />참석자 명단</h3>
          <span className="spacer" />
          <button type="button" className="btn btn--sm btn--ghost" onClick={onRefreshAcks}><TbmIcon name="refresh" size={15} />새로고침</button>
          <button type="button" className="btn btn--sm" onClick={onPrintLog}><TbmIcon name="printer" size={15} />TBM 일지 출력</button>
        </header>
        {acks.length === 0 ? <p className="tbm-empty-line">아직 확인한 사람이 없습니다. ③ 진행 탭의 QR 이나 반장 기기 서명으로 받습니다.</p> : (
          <div className="tbm-table-wrap">
            <table className="tbm-roster">
              <thead><tr><th>이름</th><th>언어</th><th>몸 상태</th><th>보호구</th><th>이해</th><th>서명</th><th>질문·제보</th><th>시각</th>{canEdit && <th aria-label="지우기" />}</tr></thead>
              <tbody>
                {acks.map((a) => (
                  <tr key={a.id} className={a.health === 'bad' ? 'is-bad' : ''}>
                    <td><b>{a.worker_name}</b>{a.team && <span className="muted"> · {a.team}</span>}{a.via === 'device' && <span className="tbm-via">반장 기기</span>}</td>
                    <td>{langKo(a.lang)}</td>
                    <td>{a.health === 'bad' ? <span className="tbm-pill tbm-pill--bad">나쁨</span> : a.health === 'good' ? <span className="tbm-pill tbm-pill--good">좋음</span> : <span className="muted">-</span>}</td>
                    <td>{a.checks?.ppe ? <TbmIcon name="check" size={16} className="tbm-yes" /> : <span className="muted">-</span>}</td>
                    <td>{a.checks?.understood ? <TbmIcon name="check" size={16} className="tbm-yes" /> : <span className="muted">-</span>}</td>
                    <td>{a.signature ? <img className="tbm-roster__sig" src={a.signature} alt={`${a.worker_name} 서명`} /> : <span className="muted">-</span>}</td>
                    <td className="tbm-roster__comment">
                      {a.comment ? (
                        <>
                          <span lang={a.lang}>{a.comment}</span>
                          {tr[a.id] ? <span className="tbm-roster__tr">→ {tr[a.id]}</span> : a.lang !== 'ko' && <button type="button" className="btn btn--ghost btn--sm" onClick={() => void translate(a)}><TbmIcon name="translate" size={14} />한국어로</button>}
                        </>
                      ) : <span className="muted">-</span>}
                    </td>
                    <td className="tabular">{clock(a.acked_at)}</td>
                    {canEdit && <td><button type="button" className="tbm-x" aria-label={`${a.worker_name} 지우기`} onClick={() => { if (window.confirm(`${a.worker_name} 의 확인 기록을 지울까요?`)) void deleteAck(a.id).then(onRefreshAcks); }}><TbmIcon name="trash" size={14} /></button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="tbm-card">
        <header className="tbm-card__head">
          <h3><TbmIcon name="camera" size={18} />현장 사진</h3>
          <span className="muted">TBM 실시 증빙(일지에 함께 인쇄)</span>
          <span className="spacer" />
          {canEdit && (
            <label className={`btn btn--sm${uploading ? ' is-busy' : ''}`}>
              <TbmIcon name="plus" size={15} />{uploading ? '올리는 중…' : '사진 추가'}
              <input type="file" accept="image/*" capture="environment" multiple hidden disabled={uploading} onChange={(e) => { if (e.target.files?.length) onAddPhotos(e.target.files); e.target.value = ''; }} />
            </label>
          )}
        </header>
        {cur.photos.length === 0 ? <p className="tbm-empty-line">TBM 하는 모습을 한두 장 찍어 두면 일지에 함께 나갑니다.</p> : (
          <div className="tbm-photos">
            {cur.photos.map((p) => (
              <figure key={p.path}>
                {photoUrls[p.path] ? <img src={photoUrls[p.path]} alt={p.name} /> : <span className="tbm-photos__ph" />}
                <figcaption>{clock(p.at)}{canEdit && <button type="button" className="tbm-x" aria-label="사진 지우기" onClick={() => onRemovePhoto(p.path)}><TbmIcon name="trash" size={13} /></button>}</figcaption>
              </figure>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// =====================================================================
// 반장 기기 서명(공용 기기) — 근로자가 차례로 언어를 고르고 확인·서명
// =====================================================================
export function DeviceSign({ cur, count, onSubmit, onClose }: { cur: TbmSession; count: number; onSubmit: (v: AckValue, lang: WorkerLang) => Promise<void>; onClose: () => void }) {
  const [lang, setLang] = useState<WorkerLang>('ko');
  const [k, setK] = useState(0);
  const [last, setLast] = useState<string | null>(null);
  return (
    <div className="tbm-modal-back" role="presentation" onClick={onClose}>
      <div className="tbm-modal tbm-devsign" role="dialog" aria-modal="true" aria-label="반장 기기로 서명 받기" onClick={(e) => e.stopPropagation()}>
        <header className="tbm-modal__head">
          <TbmIcon name="pen" size={18} /><b>반장 기기로 서명 받기</b><span className="tbm-devsign__count">확인 {count}명</span>
          <span className="spacer" />
          <button type="button" className="tbm-x" onClick={onClose} aria-label="닫기"><TbmIcon name="x" size={18} /></button>
        </header>
        <div className="tbm-devsign__langs">
          {(['ko', ...cur.languages] as WorkerLang[]).map((l) => (
            <button key={l} type="button" className={`tbm-langchip${lang === l ? ' is-on' : ''}`} onClick={() => setLang(l)}>{l === 'ko' ? '한국어' : LANG_BY_CODE[l].native}</button>
          ))}
        </div>
        {last && <p className="tbm-devsign__ok"><TbmIcon name="check-circle" size={18} />{last} 확인됨 — 다음 사람에게 기기를 넘겨 주세요.</p>}
        <AckForm lang={lang} resetKey={k} onSubmit={async (v) => { await onSubmit(v, lang); setLast(v.name); setK((n) => n + 1); }} />
      </div>
    </div>
  );
}
