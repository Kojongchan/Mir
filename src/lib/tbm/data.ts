/**
 * 다국어 TBM(D43) — 데이터층(0051 표·함수) + 계산(체감온도) + 번역 보조(은어 바꾸기·브라우저 내장 번역) + 읽어주기.
 */
import { supabase } from '../supabase';
import { DEFAULT_GLOSSARY, PHRASE_BY_KEY, type Phrase } from './phrases';
import { LANG_BY_CODE, type LangCode } from './langs';

export type LineKind = 'work' | 'rule' | 'note';
export interface TbmLine { id: string; kind: LineKind; ko: string; phraseKey?: string; cat?: string }
export type TransSrc = 'phrase' | 'browser' | 'claude' | 'manual';
export interface TransCell { text: string; src: TransSrc; ok?: boolean }
export type Translations = Partial<Record<LangCode, Record<string, TransCell>>>;
export interface TbmWeather { temp?: number | null; humidity?: number | null; feels?: number | null; wind?: number | null; rain?: boolean; source?: 'manual' | 'api' }

export interface TbmSession {
  id: string;
  project_id: string;
  work_date: string;
  title: string;
  area: string | null;
  lines: TbmLine[];
  cats: string[];
  weather: TbmWeather;
  languages: LangCode[];
  translations: Translations;
  public_code: string | null;
  status: 'draft' | 'published' | 'closed';
  created_by: string | null;
  created_at: string;
  updated_at: string;
}
export interface TbmAck { id: string; session_id: string; lang: string; worker_name: string; team: string | null; acked_at: string }
export interface SitePhrase { id: string; base_key: string | null; category: string; ko: string; translations: Partial<Record<LangCode, string>>; reviewed: Partial<Record<LangCode, boolean>> }
export interface GlossaryRow { id: string; term: string; standard: string; note: string | null }

const COLS = 'id, project_id, work_date, title, area, lines, cats, weather, languages, translations, public_code, status, created_by, created_at, updated_at';

export async function listTbm(projectId: string): Promise<TbmSession[]> {
  const { data, error } = await supabase.from('tbm_sessions').select(COLS).eq('project_id', projectId).order('work_date', { ascending: false }).order('created_at', { ascending: false }).limit(60);
  if (error) throw error;
  return (data ?? []) as TbmSession[];
}

export async function createTbm(projectId: string, init: Partial<TbmSession>): Promise<TbmSession> {
  const { data: sess } = await supabase.auth.getSession();
  const row = { project_id: projectId, created_by: sess.session?.user.id ?? null, ...pick(init) };
  const { data, error } = await supabase.from('tbm_sessions').insert(row).select(COLS).single();
  if (error) throw error;
  return data as TbmSession;
}

export async function saveTbm(id: string, patch: Partial<TbmSession>): Promise<TbmSession> {
  const { data, error } = await supabase.from('tbm_sessions').update({ ...pick(patch), updated_at: new Date().toISOString() }).eq('id', id).select(COLS).single();
  if (error) throw error;
  return data as TbmSession;
}

export async function deleteTbm(id: string): Promise<void> {
  const { error } = await supabase.from('tbm_sessions').delete().eq('id', id);
  if (error) throw error;
}

function pick(p: Partial<TbmSession>) {
  const o: Record<string, unknown> = {};
  for (const k of ['work_date', 'title', 'area', 'lines', 'cats', 'weather', 'languages', 'translations', 'public_code', 'status'] as const) if (p[k] !== undefined) o[k] = p[k];
  return o;
}

export async function listAcks(sessionId: string): Promise<TbmAck[]> {
  const { data, error } = await supabase.from('tbm_acks').select('id, session_id, lang, worker_name, team, acked_at').eq('session_id', sessionId).order('acked_at');
  if (error) throw error;
  return (data ?? []) as TbmAck[];
}

export async function listSitePhrases(projectId: string): Promise<SitePhrase[]> {
  const { data, error } = await supabase.from('safety_phrases').select('id, base_key, category, ko, translations, reviewed').eq('project_id', projectId);
  if (error) throw error;
  return (data ?? []) as SitePhrase[];
}

/** 표준 문장 한 줄을 현장 문장으로 저장(번역 고침·검수). 같은 base_key 가 있으면 덮어씀. */
export async function upsertSitePhrase(projectId: string, base: Phrase, patch: { translations: Partial<Record<LangCode, string>>; reviewed: Partial<Record<LangCode, boolean>> }): Promise<void> {
  const { data: sess } = await supabase.auth.getSession();
  const { error } = await supabase.from('safety_phrases').upsert({
    project_id: projectId, base_key: base.key, category: base.cat, ko: base.ko,
    translations: patch.translations, reviewed: patch.reviewed, updated_by: sess.session?.user.id ?? null, updated_at: new Date().toISOString(),
  }, { onConflict: 'project_id,base_key' });
  if (error) throw error;
}

export async function listGlossary(projectId: string): Promise<GlossaryRow[]> {
  const { data, error } = await supabase.from('site_glossary').select('id, term, standard, note').eq('project_id', projectId).order('term');
  if (error) throw error;
  return (data ?? []) as GlossaryRow[];
}
export async function addGlossary(projectId: string, term: string, standard: string): Promise<void> {
  const { error } = await supabase.from('site_glossary').upsert({ project_id: projectId, term: term.trim(), standard: standard.trim() }, { onConflict: 'project_id,term' });
  if (error) throw error;
}
export async function deleteGlossary(id: string): Promise<void> {
  const { error } = await supabase.from('site_glossary').delete().eq('id', id);
  if (error) throw error;
}

// ---------- 근로자 화면(로그인 없음) ----------

export interface TbmPublic {
  title: string; area: string | null; work_date: string; lines: TbmLine[]; weather: TbmWeather;
  languages: LangCode[]; translations: Translations; project: string; acks: number;
}
export async function fetchPublicTbm(code: string): Promise<TbmPublic | null> {
  const { data, error } = await supabase.rpc('tbm_public', { p_code: code });
  if (error) throw error;
  return (data ?? null) as TbmPublic | null;
}
export async function ackPublicTbm(code: string, lang: string, name: string, team: string): Promise<number> {
  const { data, error } = await supabase.rpc('tbm_ack', { p_code: code, p_lang: lang, p_name: name, p_team: team });
  if (error) throw error;
  return Number(data ?? 0);
}

// ---------- 계산·보조 ----------

/** 공개 코드: 영문·숫자 16자(추측 불가). */
export function newPublicCode(): string {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const r = new Uint32Array(16);
  crypto.getRandomValues(r);
  return Array.from(r, (v) => abc[v % abc.length]).join('');
}

export const newLineId = (): string => Math.random().toString(36).slice(2, 10);

/** 근로자 화면 주소. */
export const publicUrl = (code: string): string => `${window.location.origin}/tbm/${code}`;

/**
 * 여름철 체감온도(기상청 산식) — 기온(℃)·상대습도(%)로. 습구온도는 Stull(2011) 근사.
 * 기상청 체감온도 API 가 2026-05-11 종료돼 직접 계산한다.
 */
export function feelsLike(ta: number, rh: number): number {
  const tw = ta * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) + Math.atan(ta + rh) - Math.atan(rh - 1.67633)
    + 0.00391838 * rh ** 1.5 * Math.atan(0.023101 * rh) - 4.686035;
  const v = -0.2442 + 0.55399 * tw + 0.45535 * ta - 0.0022 * tw * tw + 0.00278 * tw * ta + 3.0;
  return Math.round(v * 10) / 10;
}

/** 폭염 단계(고용노동부 기준) — TBM 경보 줄. */
export function heatLevel(feels: number | null | undefined): { level: 0 | 1 | 2 | 3 | 4; text: string } {
  if (feels == null || Number.isNaN(feels)) return { level: 0, text: '' };
  if (feels >= 38) return { level: 4, text: '체감 38 ℃ 이상 — 긴급 작업 외 옥외작업 중지' };
  if (feels >= 35) return { level: 3, text: '체감 35 ℃ 이상 — 오후 2~5시 옥외작업 중지 권고, 2시간마다 20분 휴식' };
  if (feels >= 33) return { level: 2, text: '체감 33 ℃ 이상 — 2시간마다 20분 이상 휴식(의무)' };
  if (feels >= 31) return { level: 1, text: '체감 31 ℃ 이상 — 폭염작업(물·그늘·휴식 준비)' };
  return { level: 0, text: '' };
}

/** 번역 전에 현장 은어를 표준어로(긴 말부터). */
export function applyGlossary(text: string, site: GlossaryRow[]): string {
  const pairs = new Map<string, string>(DEFAULT_GLOSSARY.map(([a, b]) => [a, b]));
  for (const g of site) pairs.set(g.term, g.standard);
  let out = text;
  for (const [a, b] of [...pairs.entries()].sort((x, y) => y[0].length - x[0].length)) if (a) out = out.split(a).join(b);
  return out;
}

/** 표준 문장의 번역(현장이 고친 값 우선)과 검수 여부. */
export function phraseText(key: string, lang: LangCode, site: Map<string, SitePhrase>): { text: string; ok: boolean } | null {
  const base = PHRASE_BY_KEY[key];
  if (!base) return null;
  const s = site.get(key);
  const text = s?.translations?.[lang] || base.t[lang];
  if (!text) return null;
  return { text, ok: !!s?.reviewed?.[lang] };
}

// ---------- 브라우저 내장 번역(크롬 Translator API — 기기 안, 무료) ----------

interface TranslatorLike { translate(text: string): Promise<string>; destroy?: () => void }
interface TranslatorStatic {
  availability(o: { sourceLanguage: string; targetLanguage: string }): Promise<'unavailable' | 'downloadable' | 'downloading' | 'available'>;
  create(o: { sourceLanguage: string; targetLanguage: string }): Promise<TranslatorLike>;
}
const T = (): TranslatorStatic | null => (globalThis as unknown as { Translator?: TranslatorStatic }).Translator ?? null;

export const browserTranslatorSupported = (): boolean => !!T();

/** 이 브라우저에서 ko → lang 번역이 되는지(받아야 하면 'downloadable'). */
export async function browserTranslateAvailability(lang: LangCode): Promise<'unavailable' | 'downloadable' | 'downloading' | 'available'> {
  const t = T();
  if (!t) return 'unavailable';
  try { return await t.availability({ sourceLanguage: 'ko', targetLanguage: lang }); } catch { return 'unavailable'; }
}

/** 여러 문장을 한 언어로 — 사용자 클릭 안에서 불러야 모델 내려받기가 허락된다. */
export async function browserTranslate(lang: LangCode, texts: string[]): Promise<string[]> {
  const t = T();
  if (!t) throw new Error('이 브라우저에는 내장 번역이 없습니다(크롬 최신 데스크톱에서 됩니다).');
  const tr = await t.create({ sourceLanguage: 'ko', targetLanguage: lang });
  try {
    const out: string[] = [];
    for (const s of texts) out.push(await tr.translate(s));
    return out;
  } finally { tr.destroy?.(); }
}

// ---------- 읽어주기(브라우저 음성 합성) ----------

export function voicesFor(tag: string): SpeechSynthesisVoice[] {
  if (typeof speechSynthesis === 'undefined') return [];
  const base = tag.split('-')[0].toLowerCase();
  return speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().replace('_', '-').split('-')[0] === base);
}

export function speak(texts: string[], tag: string, onEnd?: () => void): boolean {
  if (typeof speechSynthesis === 'undefined') return false;
  speechSynthesis.cancel();
  const voice = voicesFor(tag)[0];
  if (!voice) return false;
  texts.forEach((t, i) => {
    const u = new SpeechSynthesisUtterance(t);
    u.lang = voice.lang; u.voice = voice; u.rate = 0.95;
    if (i === texts.length - 1 && onEnd) u.onend = onEnd;
    speechSynthesis.speak(u);
  });
  return true;
}

export function stopSpeaking(): void { if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); }

export const langName = (c: string): string => LANG_BY_CODE[c]?.ko ?? c;
