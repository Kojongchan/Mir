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
import { BimViewCard } from '../model/BimViewCard';
import { TbmIcon, catIcon, type TbmIconName } from './TbmIcon';
import { WorkerView, type WorkerLang } from './WorkerView';
import type { TodayAct } from '../../lib/sim45d/today';
import type { PlanRow } from '../../lib/equip/plans';
import type { Post } from '../../lib/portal';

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
  /** 메뉴 연계 ④: 이 날 전 공사일보의 「내일 작업 예정」(다음 날 TBM 초안). */
  plan: { date: string; lines: string[] } | null;
  /** 메뉴 연계 ①: 이 날 공정(4D) 작업(계획 + 일보로 시작해 아직 안 끝난 것). */
  acts: { date: string; list: TodayAct[]; skipped: string[] } | null;
  /** 메뉴 연계 ⑥: 게시판 고정 공지. */
  notices: Post[];
  /** 이 날의 장비 운용 계획(D57) — 작업·출입 통제·크레인이 놓인 화면을 불러온다. */
  equips: PlanRow[];
  onUseEquip: (r: PlanRow) => void;
  /** 메뉴 연계 ⑤: 제보(확인 기록 id) → 만든 이슈 id. */
  reportIssues: Record<string, string>;
  /** 이슈를 만드는 중인 제보(확인 기록 id). */
  issueBusy: string | null;
  onMakeIssue: (a: TbmAck) => void;
  onOpenIssue: (issueId: string) => void;
}

const KIND_LABEL: Record<TbmLine['kind'], string> = { work: '금일 작업', rule: '위험·수칙', note: '전달 사항' };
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
  const [actsOpen, setActsOpen] = useState(false);
  const freshActs = (ctl.acts?.list ?? []).filter((a) => !cur.lines.some((l) => l.act?.setup === a.setup && l.act.code === a.code));
  const addActs = (list: TodayAct[]) => { patch({ lines: [...cur.lines, ...list.map((a) => ({ id: newLineId(), kind: 'work' as const, ko: a.text, act: { setup: a.setup, code: a.code } }))] }); setActsOpen(false); };
  const freshNotices = ctl.notices.filter((p) => !cur.lines.some((l) => l.post === p.id));
  const noticeText = (p: Post) => { const first = (p.body ?? '').split('\n').map((x) => x.trim()).find(Boolean) ?? ''; return `[공지] ${p.title}${first && first !== p.title ? ` — ${first.slice(0, 80)}${first.length > 80 ? '…' : ''}` : ''}`; };
  const addNotices = (list: Post[]) => patch({ lines: [...cur.lines, ...list.map((p) => ({ id: newLineId(), kind: 'note' as const, ko: noticeText(p), post: p.id }))] });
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
      {l.act && <span className="tbm-line__src" title={`공정(4D) 작업 ${l.act.code} — 연결 부재로 작업 위치를 표시하고, 공사일보 공정 실적과 연계됩니다`}>4D</span>}
      {l.equip && <span className="tbm-line__src" title="장비 운용 작업계획에서 불러옴">장비</span>}
      {l.post && <span className="tbm-line__src tbm-line__src--post" title="게시판 공지에서 불러옴">공지</span>}
      <span className="tbm-line__text">{l.ko}{extra}</span>
      {canEdit && <button type="button" className="tbm-x" onClick={() => removeLine(l.id)} aria-label="삭제"><TbmIcon name="x" size={14} /></button>}
    </li>
  );

  return (
    <div className="tbm-content">
      <div className="tbm-content__main">
        <Block icon="hardhat" title="금일 작업" count={work.length} hint="작업을 입력하면 관련 공종을 오른쪽에서 제안합니다">
          {canEdit && ctl.plan && (() => {
            const fresh = ctl.plan.lines.filter((t) => !work.some((w) => w.ko.trim() === t));
            return fresh.length ? (
              <div className="tbm-plan">
                <TbmIcon name="list" size={16} />
                <span><b>{ctl.plan.date.slice(5).replace('-', '월 ')}일 공사일보</b>의 「명일 작업계획」 {fresh.length}건 <small>{fresh.slice(0, 2).join(' / ')}{fresh.length > 2 ? ' …' : ''}</small></span>
                <button type="button" className="btn btn--sm" onClick={() => patch({ lines: [...cur.lines, ...fresh.map((t) => ({ id: newLineId(), kind: 'work' as const, ko: t }))] })}>금일 작업으로 불러오기</button>
              </div>
            ) : null;
          })()}
          {canEdit && freshActs.length > 0 && (
            <div className="tbm-plan tbm-plan--4d">
              <TbmIcon name="clock" size={16} />
              <span><b>공정(4D)</b> {ctl.acts!.date.slice(5).replace('-', '월 ')}일 작업 {freshActs.length}건{freshActs.some((a) => a.late) ? <em> · 계획 대비 지연 작업 {freshActs.filter((a) => a.late).length}</em> : null} <small>{freshActs.slice(0, 2).map((a) => a.name).join(' / ')}{freshActs.length > 2 ? ' …' : ''}</small></span>
              <button type="button" className="btn btn--sm" aria-expanded={actsOpen} onClick={() => setActsOpen((o) => !o)}>{actsOpen ? '닫기' : '선택하여 불러오기'}</button>
              <button type="button" className="btn btn--sm btn--primary" onClick={() => addActs(freshActs)}>모두 금일 작업에 추가</button>
            </div>
          )}
          {canEdit && ctl.equips.filter((r) => !cur.lines.some((l) => l.equip === r.id)).map((r) => (
            <div key={r.id} className="tbm-plan tbm-plan--equip">
              {r.image ? <img src={r.image} alt="" /> : <TbmIcon name="cat-lift" size={16} />}
              <span><b>장비 운용</b> {r.title} <small>{[r.result?.crane, r.result?.radius ? `작업반경 ${r.result.radius.toFixed(1)} m` : '', (r.result?.lifts?.length ?? 1) > 1 ? `부재 ${r.result!.lifts!.length}개 순차 인양` : '', r.result?.clear ? `출입통제구역 반경 ${Math.ceil(r.result.clear)} m` : ''].filter(Boolean).join(' · ')}</small></span>
              <button type="button" className="btn btn--sm btn--primary" title="작업 내용, 출입통제구역, 장비 배치 3D 화면을 한 번에 불러옵니다" onClick={() => ctl.onUseEquip(r)}>작업·위험요인·3D 불러오기</button>
            </div>
          ))}
          {actsOpen && freshActs.length > 0 && (
            <ul className="tbm-acts" aria-label="금일 공정 작업">
              {freshActs.map((a) => (
                <li key={`${a.setup}|${a.code}`}>
                  <button type="button" onClick={() => addActs([a])}>
                    <TbmIcon name="plus" size={14} />
                    <span><b>{a.where}</b> {a.name}<small>{a.code} · 계획 {a.plannedStart.slice(5)}~{a.plannedFinish.slice(5)}{a.late ? ' · 계획 대비 지연' : ''}{a.started ? ` · ${a.started.slice(5)} 시작(일보)` : ''} · {a.setupName}</small></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {work.length === 0 && <p className="tbm-empty-line">등록된 작업이 없습니다 — 금일 작업 내용을 한 줄씩 입력하세요.</p>}
          <ul className="tbm-lines">{work.map((l) => lineRow(l))}</ul>
          {canEdit && <AddRow placeholder="예: P4 교각 코핑 거푸집 설치" onAdd={(t) => addLine('work', t)} />}
        </Block>

        <Block icon="alert" title="위험요인·안전대책" count={rules.length} tone="warn" hint="공종을 선택하면 표준 문장(11개 언어 번역 포함)이 입력됩니다">
          {ruleGroups.length === 0 && <p className="tbm-empty-line">오른쪽 「위험 분류」에서 금일 공종을 선택하세요.</p>}
          {ruleGroups.map((g) => (
            <div key={g.key} className="tbm-rgroup">
              <div className="tbm-rgroup__head"><TbmIcon name={g.key === 'site' ? 'pen' : catIcon(g.key)} size={16} />{g.label}<span>{g.lines.length}</span></div>
              <ul className="tbm-lines">{g.lines.map((l) => lineRow(l))}</ul>
            </div>
          ))}
          {canEdit && <AddRow placeholder="현장 수칙 직접 추가 (예: 개구부 덮개 고정 상태 확인 후 작업)" onAdd={(t) => addLine('rule', t)} />}
        </Block>

        <Block icon="message" title="전달 사항" count={notes.length} hint="현장 은어는 번역할 때 표준어로 변경합니다">
          {canEdit && freshNotices.length > 0 && (
            <div className="tbm-plan tbm-plan--post">
              <TbmIcon name="message" size={16} />
              <span><b>게시판 공지</b> {freshNotices.length}건 <small>{freshNotices.slice(0, 2).map((p) => p.title).join(' / ')}{freshNotices.length > 2 ? ' …' : ''}</small></span>
              <button type="button" className="btn btn--sm" onClick={() => addNotices(freshNotices)}>전달 사항으로 불러오기</button>
            </div>
          )}
          <ul className="tbm-lines">
            {notes.map((l) => { const std = applyGlossary(l.ko, glossary); return lineRow(l, std !== l.ko ? <span className="tbm-std"> → 번역할 때: {std}</span> : null); })}
          </ul>
          {canEdit && <AddRow placeholder="예: 오후 2시 공구리 타설 — 펌프카 주변 접근 금지" onAdd={(t) => addLine('note', t)} />}
        </Block>
      </div>

      <aside className="tbm-content__side">
        <BimViewCard title="작업 위치 (BIM)" purpose="작업 구역" view={cur.area_view} image={ctl.areaImage} canEdit={canEdit} ready={ctl.bimReady}
          pickLabel="작업 내용으로 위치 검색"
          icon={<TbmIcon name="cat-bridge" size={18} />} onPick={ctl.onPickArea} onShow={ctl.onShowArea} onClear={ctl.onClearArea}
          hint={<>제목·작업 구역·작업 내용에 기재된 위치(<b>연제교 상선 P3~P5</b>, <b>41km600</b>, <b>환기구 #15</b> 등)를 모델 속성에서 검색해 <b>해당 구간만</b> 표시하고, 위험요인·안전수칙별로 <b>위험 위치와 내용</b>을 번호로 표시합니다. 진행 모드·근로자 휴대폰·일지에 동일한 화면이 표시됩니다.</>} />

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
          {heat.level > 0 ? <p className="tbm-weather__alert">{heat.text}</p> : <p className="tbm-weather__note">기온·습도로 기상청 산식대로 계산합니다(인증키 등록 시 예보 자동 반영).</p>}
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
          <ul>{glossary.map((g) => <li key={g.id}><b>{g.term}</b> → {g.standard}{canEdit && <button type="button" className="tbm-x" onClick={() => void deleteGlossary(g.id).then(ctl.refresh)} aria-label="삭제"><TbmIcon name="x" size={12} /></button>}</li>)}</ul>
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
        {cur.languages.length === 0 && <p className="muted">① 내용 탭에서 근로자 언어를 선택하세요.</p>}
      </div>

      {cur.languages.length > 0 && (
        <>
          <div className="tbm-trans__tools">
            <span className="tbm-trans__title"><b>{LANG_BY_CODE[lang].ko}</b> · 미번역 {st.total - st.filled} · 검수 {st.ok}/{st.total}</span>
            <span className="spacer" />
            {canEdit && browserTranslatorSupported() && avail[lang] !== 'unavailable' && (
              <button type="button" className="btn btn--sm" disabled={busy} onClick={() => onBrowser(lang)}><TbmIcon name="translate" size={16} />미번역 항목 브라우저 번역</button>
            )}
            {canEdit && <button type="button" className="btn btn--sm btn--primary" disabled={busy} onClick={onClaude}><TbmIcon name="sparkle" size={16} />Claude로 번역</button>}
            {canEdit && <button type="button" className="btn btn--sm btn--ghost" onClick={onConnect}>연결 설정</button>}
          </div>
          {claudeOn && (
            <p className="tbm-ai__log" aria-live="polite">
              <TbmIcon name="sparkle" size={14} /> Claude 진행: {claudeLog.length === 0 ? 'Claude 창에서 보내면 여기에 표시됩니다…' : claudeLog.map((r) => `${r.ok ? '✓' : '✕'} ${TOOL_LABEL[r.tool] ?? r.tool} ${clock(r.created_at)}${r.result ? ` (${r.result})` : ''}`).join(' · ')}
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
                            {c?.text || <span className="tbm-trow__need"><TbmIcon name="pen" size={14} />번역 필요 — 클릭하여 입력</span>}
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
          <p className="muted tbm-trans__foot">셀을 클릭해 수정하면 「직접」·검수됨이 됩니다. 표준 문장을 수정하거나 검수하면 현장 사전에 저장되어 다음 TBM에도 사용됩니다.</p>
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
          <h3>진행 모드로 TBM 실시</h3>
          <p>태블릿·노트북·TV 에 띄우고 스피커를 연결하세요. 한 장에 한 문장씩 <b>한국어와 근로자 언어(최대 4개)</b>를 함께 표시하고, 「읽기」를 클릭하면 한국어 → 각 언어 순서로 음성 안내합니다.</p>
          <ol className="tbm-run__steps">
            <li><b>1</b>표지의 QR 로 근로자 휴대폰을 연결</li>
            <li><b>2</b>문장별 음성 안내(자동 진행 가능) — ← → 키·스페이스로 조작</li>
            <li><b>3</b>마지막 장에서 확인·서명 인원 확인</li>
          </ol>
          {canEdit && <button type="button" className="btn btn--primary btn--lg" onClick={onPresent}><TbmIcon name="play" size={20} />진행 모드 시작</button>}
        </div>
        <div className="tbm-run__voices">
          <h4>이 기기의 음성 안내 지원 언어</h4>
          <ul>{voice.map((v) => <li key={v.code} className={v.ok ? 'is-ok' : ''}><TbmIcon name={v.ok ? 'speaker' : 'x'} size={15} />{v.name}<em>{v.ok ? '음성 있음' : '문자로 안내'}</em></li>)}</ul>
          <p className="muted">음성 지원 언어는 기기·브라우저에 따라 다릅니다(안드로이드 크롬은 대부분 지원). 미지원 언어는 화면 문자로 안내합니다.</p>
        </div>
      </section>

      <div className="tbm-run__grid">
        <section className="tbm-run__card">
          <h3><TbmIcon name="qr" size={18} />각자 휴대폰으로 (QR)</h3>
          {published ? (
            <div className="tbm-run__qr">
              {qr && <img src={qr} alt="근로자 화면 QR" />}
              <div>
                <p>근로자가 카메라로 QR 을 촬영하면 <b>앱 설치·가입 없이</b> 모국어로 내용을 확인하고 서명합니다. 작업일 기준 3일까지 열립니다.</p>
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
              <p>게시하면 QR 코드가 생성됩니다. 미번역 항목은 근로자 화면에 한국어로 표시됩니다.</p>
              {canEdit && <button type="button" className="btn btn--primary" onClick={onPublish}><TbmIcon name="qr" size={16} />게시 및 QR 생성</button>}
            </div>
          )}
        </section>
        <section className="tbm-run__card">
          <h3><TbmIcon name="pen" size={18} />반장 기기로 서명 받기</h3>
          <p>휴대폰이 없거나 QR 사용이 어려운 근로자는 이 기기에서 차례로 확인·서명합니다. 언어를 선택하면 그 언어로 안내합니다.</p>
          {canEdit && <button type="button" className="btn" onClick={onDeviceSign} disabled={!published}><TbmIcon name="users" size={16} />서명 받기 시작</button>}
          {!published && <p className="muted">게시 후 사용할 수 있습니다.</p>}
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
        {kpi('건강 이상', bad.length, bad.length ? 'danger' : 'muted', 'heart', bad.length ? bad.map((a) => a.worker_name).join(', ') : '없음')}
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
        {acks.length === 0 ? <p className="tbm-empty-line">확인한 근로자가 없습니다. ③ 진행 탭의 QR 또는 반장 기기 서명으로 확인을 받으세요.</p> : (
          <div className="tbm-table-wrap">
            <table className="tbm-roster">
              <thead><tr><th>이름</th><th>언어</th><th>몸 상태</th><th>보호구</th><th>이해</th><th>서명</th><th>질문·제보</th><th>시각</th>{canEdit && <th aria-label="삭제" />}</tr></thead>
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
                          {ctl.reportIssues[a.id]
                            ? <button type="button" className="btn btn--sm tbm-roster__issue is-made" onClick={() => ctl.onOpenIssue(ctl.reportIssues[a.id])}><TbmIcon name="check" size={14} />이슈 보기</button>
                            : canEdit && <button type="button" className="btn btn--sm tbm-roster__issue" title="안전 이슈로 등록 — 작업 위치(3D)가 함께 첨부됩니다" disabled={!!ctl.issueBusy} onClick={() => ctl.onMakeIssue(a)}><TbmIcon name="alert" size={14} />{ctl.issueBusy === a.id ? '만드는 중…' : '이슈로 만들기'}</button>}
                        </>
                      ) : <span className="muted">-</span>}
                    </td>
                    <td className="tabular">{clock(a.acked_at)}</td>
                    {canEdit && <td><button type="button" className="tbm-x" aria-label={`${a.worker_name} 삭제`} onClick={() => { if (window.confirm(`${a.worker_name} 의 확인 기록을 삭제할까요?`)) void deleteAck(a.id).then(onRefreshAcks); }}><TbmIcon name="trash" size={14} /></button></td>}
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
              <TbmIcon name="plus" size={15} />{uploading ? '업로드 중…' : '사진 추가'}
              <input type="file" accept="image/*" capture="environment" multiple hidden disabled={uploading} onChange={(e) => { if (e.target.files?.length) onAddPhotos(e.target.files); e.target.value = ''; }} />
            </label>
          )}
        </header>
        {cur.photos.length === 0 ? <p className="tbm-empty-line">TBM 실시 사진을 등록하면 TBM 일지에 함께 출력됩니다.</p> : (
          <div className="tbm-photos">
            {cur.photos.map((p) => (
              <figure key={p.path}>
                {photoUrls[p.path] ? <img src={photoUrls[p.path]} alt={p.name} /> : <span className="tbm-photos__ph" />}
                <figcaption>{clock(p.at)}{canEdit && <button type="button" className="tbm-x" aria-label="사진 삭제" onClick={() => onRemovePhoto(p.path)}><TbmIcon name="trash" size={13} /></button>}</figcaption>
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
        {last && <p className="tbm-devsign__ok"><TbmIcon name="check-circle" size={18} />{last} 확인됨 — 다음 근로자에게 기기를 전달하세요.</p>}
        <AckForm lang={lang} resetKey={k} onSubmit={async (v) => { await onSubmit(v, lang); setLast(v.name); setK((n) => n + 1); }} />
      </div>
    </div>
  );
}
