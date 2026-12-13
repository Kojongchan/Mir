/**
 * 다국어 TBM(D43) — 데이터층(0051 표·함수) + 계산(체감온도) + 번역 보조(은어 바꾸기·브라우저 내장 번역) + 읽어주기.
 */
import { supabase } from '../supabase';
import type { Phrase } from './phrases';
import { LANG_BY_CODE, type LangCode } from './langs';
import type { GlossaryRow, SitePhrase, TbmLine, TbmWeather, Translations } from './core';
import type { BimView } from '../bimView';

// 순수 계산(체감온도·은어·칸 우선순위·Claude 칸 규칙)은 서버와 같이 쓰도록 core.ts 에 — 여기서 그대로 다시 내보낸다.
export * from './core';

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
  /** 진행자(반장·관리감독자)·작업반 — 0052. */
  leader: string | null;
  crew: string | null;
  /** 현장 사진(docs 버킷 경로) — 0052. */
  photos: TbmPhoto[];
  /** 통합모델에서 고른 작업 구역(카메라·작업 부재) — 0053. 사진(area_image)은 무거워 따로 읽는다(getTbmAreaImage). */
  area_view: TbmAreaView | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}
export interface TbmPhoto { path: string; name: string; at: string }
/** 작업 구역(BIM) — 통합모델 화면 하나(공용 BimView, D44). 장비 운용이 개발되면 같은 화면에 장비 배치를 이어 붙인다. */
export type TbmAreaView = BimView;
export type Health = 'good' | 'bad';
export interface AckChecks { ppe?: boolean; understood?: boolean }
export interface TbmAck {
  id: string; session_id: string; lang: string; worker_name: string; team: string | null; acked_at: string;
  /** 0052: 몸 상태·확인 항목·손서명(PNG data URL)·질문/위험 제보(근로자 언어)·확인 방식. */
  health: Health | null; checks: AckChecks; signature: string | null; comment: string | null; via: 'qr' | 'device';
}

const COLS = 'id, project_id, work_date, title, area, lines, cats, weather, languages, translations, public_code, status, leader, crew, photos, area_view, created_by, created_at, updated_at';

export async function projectName(projectId: string): Promise<string> {
  const { data } = await supabase.from('projects').select('name').eq('id', projectId).maybeSingle();
  return (data?.name as string | undefined) ?? '';
}

export async function listTbm(projectId: string): Promise<TbmSession[]> {
  const { data, error } = await supabase.from('tbm_sessions').select(COLS).eq('project_id', projectId).order('work_date', { ascending: false }).order('created_at', { ascending: false }).limit(60);
  if (error) throw error;
  return (data ?? []) as TbmSession[];
}

/** TBM 하나를 DB 에서 다시(Claude 가 번역을 저장했을 때). */
export async function getTbm(id: string): Promise<TbmSession | null> {
  const { data, error } = await supabase.from('tbm_sessions').select(COLS).eq('id', id).maybeSingle();
  if (error) throw error;
  return (data ?? null) as TbmSession | null;
}

/** 작업 구역 사진(JPEG data URL) — 고른 TBM 하나만. */
export async function getTbmAreaImage(id: string): Promise<string | null> {
  const { data, error } = await supabase.from('tbm_sessions').select('area_image').eq('id', id).maybeSingle();
  if (error) throw error;
  return (data?.area_image as string | null | undefined) ?? null;
}

/** 통합모델에서 고른 작업 구역 저장(사진 포함) — 3D 화면이 부른다. null 이면 지운다. */
export async function saveTbmArea(id: string, view: TbmAreaView | null, image: string | null): Promise<void> {
  const { error } = await supabase.from('tbm_sessions').update({ area_view: view, area_image: image, updated_at: new Date().toISOString() }).eq('id', id);
  if (error) throw error;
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
  for (const k of ['work_date', 'title', 'area', 'lines', 'cats', 'weather', 'languages', 'translations', 'public_code', 'status', 'leader', 'crew', 'photos'] as const) if (p[k] !== undefined) o[k] = p[k];
  return o;
}

/** 그날 TBM 들(공사일보 「TBM에서 불러오기」). */
export async function listTbmOnDate(projectId: string, date: string): Promise<TbmSession[]> {
  const { data, error } = await supabase.from('tbm_sessions').select(COLS).eq('project_id', projectId).eq('work_date', date).order('created_at');
  if (error) throw error;
  return (data ?? []) as TbmSession[];
}

/** 여러 TBM 의 확인(서명 그림은 빼고 — 일보에는 이름·소속·몸 상태·제보만). */
export async function listAcksFor(sessionIds: string[]): Promise<TbmAck[]> {
  if (!sessionIds.length) return [];
  const { data, error } = await supabase.from('tbm_acks').select('id, session_id, lang, worker_name, team, acked_at, health, checks, comment, via').in('session_id', sessionIds).order('acked_at');
  if (error) throw error;
  return (data ?? []).map((a) => ({ ...a, signature: null })) as TbmAck[];
}

/** 이 날짜 전의 가장 가까운 일보의 「내일 작업」(다음 날 TBM 초안 — 메뉴 연계 ④). */
export async function lastDailyPlan(projectId: string, before: string): Promise<{ date: string; tomorrow: string } | null> {
  const { data, error } = await supabase.from('daily_logs').select('log_date, tomorrow').eq('project_id', projectId).lt('log_date', before)
    .not('tomorrow', 'is', null).order('log_date', { ascending: false }).limit(1);
  if (error) throw error;
  const r = (data ?? [])[0] as { log_date: string; tomorrow: string | null } | undefined;
  return r?.tomorrow?.trim() ? { date: r.log_date, tomorrow: r.tomorrow } : null;
}

export async function listAcks(sessionId: string): Promise<TbmAck[]> {
  const { data, error } = await supabase.from('tbm_acks').select('id, session_id, lang, worker_name, team, acked_at, health, checks, signature, comment, via').eq('session_id', sessionId).order('acked_at');
  if (error) throw error;
  return (data ?? []) as TbmAck[];
}

export async function deleteAck(id: string): Promise<void> {
  const { error } = await supabase.from('tbm_acks').delete().eq('id', id);
  if (error) throw error;
}

// ---------- 현장 사진(docs 버킷 '<project>/tbm/<TBM>/<id>.jpg' — 읽기 멤버·쓰기 실무자, 0023 정책 그대로) ----------

const PHOTO_BUCKET = 'docs';

/** 긴 변 1600px JPEG 로 줄여 올린다(현장 사진 몇 MB → 수백 KB). */
async function shrinkImage(file: File, max = 1600): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    return await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('사진 변환 실패'))), 'image/jpeg', 0.82));
  } catch { return file; }
}

export async function uploadTbmPhoto(projectId: string, sessionId: string, file: File): Promise<TbmPhoto> {
  const blob = await shrinkImage(file);
  const path = `${projectId}/tbm/${sessionId}/${crypto.randomUUID()}.jpg`;
  const { error } = await supabase.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false });
  if (error) throw error;
  return { path, name: file.name, at: new Date().toISOString() };
}

export async function removeTbmPhoto(path: string): Promise<void> {
  const { error } = await supabase.storage.from(PHOTO_BUCKET).remove([path]);
  if (error) throw error;
}

export async function photoUrls(paths: string[]): Promise<Record<string, string>> {
  if (!paths.length) return {};
  const { data, error } = await supabase.storage.from(PHOTO_BUCKET).createSignedUrls(paths, 3600);
  if (error) throw error;
  const out: Record<string, string> = {};
  for (const d of data ?? []) if (d.signedUrl && d.path) out[d.path] = d.signedUrl;
  return out;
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

/** 작업 위치 사진의 위험 번호 범례(① 추락 …) — 해당 위험·수칙 줄 id(refs). */
export interface TbmLegend { n: number; cat: string; label: string; note?: string; refs: string[] }
export interface TbmPublic {
  title: string; area: string | null; work_date: string; lines: TbmLine[]; weather: TbmWeather;
  languages: LangCode[]; translations: Translations; project: string; acks: number;
  /** 0052 */
  leader?: string | null; crew?: string | null; updated_at?: string;
  /** 0053 — 작업 구역(이름·부재 수)과 사진 유무(사진은 fetchPublicTbmImage 로 한 번만). */
  area_view?: { names?: string[]; count?: number; at?: string; place?: string | null; legend?: TbmLegend[] | null } | null;
  has_area_image?: boolean;
}
export interface AckInput { lang: string; name: string; team: string; health: Health | null; checks: AckChecks; signature: string | null; comment: string; via: 'qr' | 'device' }
export async function fetchPublicTbm(code: string): Promise<TbmPublic | null> {
  const { data, error } = await supabase.rpc('tbm_public', { p_code: code });
  if (error) throw error;
  return (data ?? null) as TbmPublic | null;
}
export async function fetchPublicTbmImage(code: string): Promise<string | null> {
  const { data, error } = await supabase.rpc('tbm_public_image', { p_code: code });
  if (error) throw error;
  return (data ?? null) as string | null;
}

/** 근로자 화면의 15초 확인 — 고친 시각만(바뀌었을 때만 전체를 다시 읽는다). 닫혔으면 null. */
export async function fetchPublicTbmStamp(code: string): Promise<string | null> {
  const { data, error } = await supabase.rpc('tbm_public_stamp', { p_code: code });
  if (error) throw error;
  return (data ?? null) as string | null;
}

export async function ackPublicTbm(code: string, a: AckInput): Promise<number> {
  const { data, error } = await supabase.rpc('tbm_ack', {
    p_code: code, p_lang: a.lang, p_name: a.name, p_team: a.team, p_health: a.health, p_checks: a.checks,
    p_signature: a.signature, p_comment: a.comment, p_via: a.via,
  });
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
  // 일부 브라우저(헤드리스 등)는 답을 주지 않는다 — 4초 넘으면 「안 됨」으로.
  const ask = t.availability({ sourceLanguage: 'ko', targetLanguage: lang }).catch(() => 'unavailable' as const);
  return Promise.race([ask, new Promise<'unavailable'>((r) => setTimeout(() => r('unavailable'), 4000))]);
}

/** 근로자가 모국어로 남긴 질문·제보를 한국어로(브라우저 내장 번역). 안 되면 오류. */
export async function browserTranslateToKo(source: string, text: string): Promise<string> {
  const t = T();
  if (!t) throw new Error('이 브라우저에는 내장 번역이 없습니다(크롬 최신 데스크톱에서 됩니다).');
  const tr = await t.create({ sourceLanguage: source, targetLanguage: 'ko' });
  try { return await tr.translate(text); } finally { tr.destroy?.(); }
}

/**
 * 기다리지 않는 한국어 번역(이슈 제목 등): 이 브라우저에 그 언어 모델이 이미 있을 때만, `ms` 안에. 아니면 null
 * (모델을 내려받아야 하면 create 가 오래 걸리거나 멈출 수 있다).
 */
export async function browserTranslateToKoQuick(source: string, text: string, ms = 6000): Promise<string | null> {
  const t = T();
  if (!t) return null;
  const work = (async () => {
    if ((await t.availability({ sourceLanguage: source, targetLanguage: 'ko' })) !== 'available') return null;
    return await browserTranslateToKo(source, text);
  })().catch(() => null);
  // 확인(availability)부터 답이 없을 수 있어 전체를 시간으로 자른다.
  return Promise.race([work, new Promise<null>((r) => setTimeout(() => r(null), ms))]);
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

/**
 * 여러 언어를 차례로 읽기(진행 모드: 한국어 → 베트남어 → 중국어 …). 이 기기에 음성이 없는 언어는 건너뛴다.
 * onItem(열쇠) 로 지금 읽는 칸을 알려 주고, 끝나면 onDone(true), 중간에 멈추면 onDone(false). 돌려준 함수로 멈춘다.
 */
export function speakSequence(items: { key: string; text: string; tag: string }[], onItem: (key: string | null) => void, onDone: (finished: boolean) => void, rate = 0.95): () => void {
  if (typeof speechSynthesis === 'undefined') { onDone(true); return () => {}; }
  speechSynthesis.cancel();
  let stopped = false;
  const queue = items.filter((it) => it.text.trim() && voicesFor(it.tag).length);
  const next = (i: number) => {
    if (stopped) return;
    if (i >= queue.length) { onItem(null); onDone(true); return; }
    const it = queue[i];
    const voice = voicesFor(it.tag)[0];
    const u = new SpeechSynthesisUtterance(it.text);
    u.lang = voice.lang; u.voice = voice; u.rate = rate;
    u.onstart = () => { if (!stopped) onItem(it.key); };
    u.onend = () => next(i + 1);
    u.onerror = () => next(i + 1);
    speechSynthesis.speak(u);
  };
  next(0);
  return () => { stopped = true; speechSynthesis.cancel(); onItem(null); onDone(false); };
}

export const langName = (c: string): string => LANG_BY_CODE[c]?.ko ?? c;

// ---------- 메뉴 연계 ⑤: 근로자 질문·위험 제보 → 이슈 ----------
/** 이 TBM 에서 만든 이슈(제보 id → 이슈 id) — 이슈 meta.tbm 으로 찾는다. */
export async function tbmReportIssues(projectId: string, tbmId: string): Promise<Record<string, string>> {
  const { data, error } = await supabase.from('issues').select('id, meta').eq('project_id', projectId).eq('meta->tbm->>id', tbmId);
  if (error) return {};
  const out: Record<string, string> = {};
  for (const r of (data ?? []) as { id: string; meta: { tbm?: { ack?: string } } | null }[]) { const ack = r.meta?.tbm?.ack; if (ack) out[ack] = r.id; }
  return out;
}
