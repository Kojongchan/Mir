import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { useProjectRole } from '../auth/useProjectRole';
import { useAuth } from '../auth/AuthProvider';
import { createIssue } from '../lib/issues';
import { errMessage } from '../lib/errors';
import { getProjectViewer } from '../lib/api';
import { openBimView, startBimPick, takeBimPicked } from '../lib/bimView';
import { openClaude } from '../lib/claudePopup';
import { listToolLog, type ToolLogRow } from '../lib/aiActivity';
import { McpConnect } from '../components/sim45d/McpConnect';
import { PHRASE_BY_KEY } from '../lib/tbm/phrases';
import { tbmLocate } from '../lib/tbm/locate';
import { planLines } from '../lib/tbm/daily';
import { equipForTbm } from '../lib/tbm/equip';
import { plansOn, type PlanRow } from '../lib/equip/plans';
import { isMenuOn, useProjectMenus } from '../lib/projectMenus';
import { actLocateEntries, todayActs } from '../lib/sim45d/todayData';
import type { TodayAct } from '../lib/sim45d/today';
import { listPosts, type Post } from '../lib/portal';
import { LANGS, LANG_BY_CODE, type LangCode } from '../lib/tbm/langs';
import {
  ackPublicTbm, applyGlossary, browserTranslate, browserTranslateAvailability, browserTranslatorSupported, claudeTodo, createTbm,
  deleteTbm, effectiveCell, getTbm, getTbmAreaImage, heatLevel, saveTbmArea, listAcks, listGlossary, listSitePhrases, listTbm, mergeClaudeCells, newLineId, newPublicCode,
  photoUrls as signPhotoUrls, projectName, publicUrl, removeTbmPhoto, saveTbm, snapshotTranslations, tbmClaudeRequest, upsertSitePhrase, uploadTbmPhoto,
  type GlossaryRow, type SitePhrase, type TbmAck, type TbmLine, type TbmSession, type TransCell, type Translations, lastDailyPlan,
  browserTranslateToKoQuick, tbmReportIssues,
} from '../lib/tbm/data';
import { ContentTab, DeviceSign, phraseLines, RecordTab, RunTab, TranslateTab, type TbmCtl } from '../components/tbm/TbmTabs';
import { Presenter } from '../components/tbm/Presenter';
import { TbmPrint } from '../components/tbm/TbmPrint';
import { TbmIcon, type TbmIconName } from '../components/tbm/TbmIcon';

type Tab = 'content' | 'translate' | 'run' | 'record';
const TABS: { key: Tab; label: string; icon: TbmIconName }[] = [
  { key: 'content', label: '내용', icon: 'list' },
  { key: 'translate', label: '번역', icon: 'translate' },
  { key: 'run', label: '진행', icon: 'monitor' },
  { key: 'record', label: '확인·기록', icon: 'users' },
];
const STATUS_LABEL: Record<TbmSession['status'], string> = { draft: '작성 중', published: '게시됨', closed: '마감' };
const todayKst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const dayLabel = (d: string) => {
  const t = todayKst();
  const y = new Date(Date.parse(`${t}T00:00:00Z`) - 86400e3).toISOString().slice(0, 10);
  return d === t ? '오늘' : d === y ? '어제' : d;
};
const CLAUDE_POLL_MS = 4000;
const CLAUDE_WATCH_MS = 30 * 60_000;
const ACK_POLL_MS = 8000;

/**
 * 안전·TBM (시험) — D43. 시중 스마트안전 TBM 서비스의 실제 흐름(아침 조회장 10분)에 맞춘 단계 화면:
 * ① 내용(오늘 작업·공종별 위험·날씨·언어) → ② 번역(언어별·검수·근로자 화면 미리보기·Claude) →
 * ③ 진행(큰 화면 진행 모드·QR·반장 기기 서명) → ④ 확인·기록(몸 상태·보호구·서명·질문·사진·일지 출력).
 */
export function Tbm() {
  const { projectId = '' } = useParams();
  const { canEdit } = useProjectRole(projectId);
  const [list, setList] = useState<TbmSession[]>([]);
  // 읽는 중·읽지 못함을 「없음」과 구분한다.
  const [listState, setListState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [cur, setCur] = useState<TbmSession | null>(null);
  const [dirty, setDirty] = useState(false);
  const [site, setSite] = useState<Map<string, SitePhrase>>(new Map());
  const [glossary, setGlossary] = useState<GlossaryRow[]>([]);
  const [acks, setAcks] = useState<TbmAck[]>([]);
  const [qr, setQr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [avail, setAvail] = useState<Partial<Record<LangCode, string>>>({});
  const [tab, setTab] = useState<Tab>('content');
  const [transLang, setTransLang] = useState<LangCode | null>(null);
  const [project, setProject] = useState('');
  const [presenting, setPresenting] = useState(false);
  const [signing, setSigning] = useState(false);
  const [printMode, setPrintMode] = useState<'log' | 'qr'>('log');
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [more, setMore] = useState(false);
  const [areaImage, setAreaImage] = useState<string | null>(null);
  const [bimReady, setBimReady] = useState(true);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  /** 「Claude로 번역」을 누른 시각 — 그 뒤의 MIR 연결 도구 기록을 본다(30분). */
  const [claudeSince, setClaudeSince] = useState<string | null>(null);
  const [claudeLog, setClaudeLog] = useState<ToolLogRow[]>([]);
  // 기록을 몇 초마다 볼 때 화면의 최신 상태(묵은 값으로 덮지 않게)
  const curRef = useRef(cur); const dirtyRef = useRef(dirty); const siteRef = useRef(site);
  useEffect(() => { curRef.current = cur; dirtyRef.current = dirty; siteRef.current = site; }, [cur, dirty, site]);

  const refresh = useCallback(async () => {
    let failed = false;
    const [l, s, g] = await Promise.all([
      listTbm(projectId).catch(() => { failed = true; return [] as TbmSession[]; }),
      listSitePhrases(projectId).catch(() => [] as SitePhrase[]),
      listGlossary(projectId).catch(() => [] as GlossaryRow[]),
    ]);
    setList(l); setListState(failed ? 'error' : 'ready');
    setSite(new Map(s.filter((p) => p.base_key).map((p) => [p.base_key as string, p])));
    setGlossary(g);
    return l;
  }, [projectId]);
  useEffect(() => { void refresh(); void projectName(projectId).then(setProject).catch(() => {}); }, [refresh, projectId]);
  useEffect(() => { void getProjectViewer(projectId).then((e) => setBimReady(e !== 'aps')).catch(() => {}); }, [projectId]);
  // 3D 화면에서 작업 구역을 지정하고 돌아오면(?open=<TBM>) 그 TBM 을 다시 읽어 연다
  const openId = params.get('open');
  useEffect(() => {
    if (!openId) return;
    let alive = true;
    void (async () => {
      // 통합모델에서 고른 BIM 화면(D44 공용 넘겨받기)이 있으면 이 TBM 의 작업 구역으로 저장
      const picked = takeBimPicked('tbm', openId);
      if (picked) await saveTbmArea(openId, picked.view, picked.image).catch((e) => setMsg(`작업 구역 저장 실패: ${errMessage(e)}`));
      const s = await getTbm(openId).catch(() => null);
      if (!alive) return;
      if (s) { setCur(s); setDirty(false); setTab('content'); if (picked && s.area_view) setMsg('작업 구역을 저장했습니다 — 진행 모드·근로자 화면·일지에 함께 표시됩니다.'); }
      void refresh();
      setParams((p) => { const n = new URLSearchParams(p); n.delete('open'); return n; }, { replace: true });
    })();
    return () => { alive = false; };
  }, [openId, refresh, setParams]);

  const url = cur?.public_code ? publicUrl(cur.public_code) : null;
  // 고른 TBM 의 확인 현황·QR·사진 주소
  const reloadAcks = useCallback(() => { const id = curRef.current?.id; if (id) void listAcks(id).then((a) => { if (curRef.current?.id === id) setAcks(a); }).catch(() => {}); }, []);
  useEffect(() => {
    setAcks([]); setQr('');
    if (!cur?.id) return;
    reloadAcks();
    if (cur.public_code) void QRCode.toDataURL(publicUrl(cur.public_code), { width: 640, margin: 1 }).then(setQr).catch(() => setQr(''));
  }, [cur?.id, cur?.public_code, reloadAcks]);
  // 게시 중이면 확인 인원을 몇 초마다(아침 TBM 동안 서명이 들어온다)
  useEffect(() => {
    if (!cur?.id || cur.status !== 'published' || presenting) return;
    const t = window.setInterval(() => { if (!document.hidden) reloadAcks(); }, ACK_POLL_MS);
    return () => window.clearInterval(t);
  }, [cur?.id, cur?.status, presenting, reloadAcks]);
  // 작업 구역 사진(무거워 고른 TBM 하나만)
  const areaKey = cur?.area_view ? `${cur.id}|${cur.area_view.at}` : '';
  useEffect(() => {
    setAreaImage(null);
    const id = areaKey.split('|')[0];
    if (!id) return;
    let alive = true;
    void getTbmAreaImage(id).then((img) => { if (alive) setAreaImage(img); }).catch(() => {});
    return () => { alive = false; };
  }, [areaKey]);
  const photoKey = (cur?.photos ?? []).map((p) => p.path).join('|');
  useEffect(() => {
    const paths = photoKey ? photoKey.split('|') : [];
    if (!paths.length) { setPhotoUrls({}); return; }
    void signPhotoUrls(paths).then(setPhotoUrls).catch(() => {});
  }, [photoKey]);

  // 브라우저 내장 번역 가능 여부(언어별)
  useEffect(() => {
    if (!browserTranslatorSupported()) return;
    let alive = true;
    void Promise.all(LANGS.map(async (l) => [l.code, await browserTranslateAvailability(l.code)] as const)).then((r) => { if (alive) setAvail(Object.fromEntries(r)); });
    return () => { alive = false; };
  }, []);

  const patch = (p: Partial<TbmSession>) => { setCur((c) => (c ? { ...c, ...p } : c)); setDirty(true); };
  const cellOf = useCallback((line: TbmLine, lang: LangCode, tr: Translations): TransCell | null => effectiveCell(line, lang, tr, site), [site]);
  const snapshot = (s: TbmSession): Translations => snapshotTranslations(s, site);
  const lang = cur && transLang && cur.languages.includes(transLang) ? transLang : cur?.languages[0] ?? null;

  const select = (s: TbmSession | null) => {
    if (dirty && !window.confirm('저장하지 않은 변경 사항이 있습니다. 저장하지 않고 이동할까요?')) return false;
    setCur(s); setDirty(false); setMore(false); setMsg('');
    return true;
  };

  const startNew = async (copyFrom?: TbmSession) => {
    if (dirty && !window.confirm('저장하지 않은 변경 사항이 있습니다. 새 TBM 을 작성할까요?')) return;
    setMsg('');
    try {
      const d = todayKst();
      const [, mm, dd] = d.split('-');
      const last = copyFrom ?? list[0];
      const created = await createTbm(projectId, copyFrom ? {
        work_date: d, title: `${Number(mm)}월 ${Number(dd)}일 TBM`, area: copyFrom.area, leader: copyFrom.leader, crew: copyFrom.crew,
        lines: copyFrom.lines, cats: copyFrom.cats, languages: copyFrom.languages, translations: copyFrom.translations, weather: {}, status: 'draft', photos: [],
      } : {
        work_date: d, title: `${Number(mm)}월 ${Number(dd)}일 TBM`, area: last?.area ?? null, leader: last?.leader ?? null, crew: last?.crew ?? null,
        lines: phraseLines('common'), cats: ['common'], weather: {}, languages: last?.languages?.length ? last.languages : ['zh', 'vi', 'en'],
        translations: {}, status: 'draft', photos: [],
      });
      await refresh();
      setCur(created); setDirty(false); setTab('content');
      setMsg(copyFrom ? `「${copyFrom.title}」을 금일 일자로 복사했습니다 — 변경된 작업만 수정하세요.` : '');
    } catch (e) { setMsg(`작성 실패: ${errMessage(e)}`); }
  };

  const onSave = async (extra?: Partial<TbmSession>): Promise<TbmSession | null> => {
    if (!cur) return null;
    setBusy(true); setMsg('');
    try {
      let next = { ...cur, ...extra };
      // 그사이 Claude(MIR 연결)가 DB 에 저장한 번역 칸을 덮어 지우지 않게 합친다 — 사람이 고친 칸·검수한 칸은 화면 값 그대로
      const remote = await getTbm(cur.id).catch(() => null);
      if (remote) next = { ...next, translations: mergeClaudeCells(next, remote.translations, site).translations, photos: remote.photos ?? next.photos };
      const saved = await saveTbm(cur.id, { ...next, translations: snapshot(next) });
      setCur(saved); setDirty(false);
      await refresh();
      return saved;
    } catch (e) { setMsg(`저장 실패: ${errMessage(e)}`); return null; }
    finally { setBusy(false); }
  };

  const publish = async (): Promise<TbmSession | null> => {
    if (!cur) return null;
    const missing = cur.languages.filter((l) => cur.lines.some((line) => !cellOf(line, l, cur.translations)?.text));
    if (missing.length && !window.confirm(`미번역 항목이 있는 언어: ${missing.map((l) => LANG_BY_CODE[l].ko).join(', ')}\n미번역 항목은 근로자 화면에 한국어로 표시됩니다. 게시할까요?`)) return null;
    const s = await onSave({ status: 'published', public_code: cur.public_code ?? newPublicCode() });
    if (s) setMsg('게시했습니다. QR 을 화면에 표시하거나 인쇄해 근로자가 휴대폰으로 접속하도록 안내하세요.');
    return s;
  };

  const present = async () => {
    if (!cur) return;
    if (cur.status !== 'published' || dirty) {
      if (cur.status !== 'published' && !window.confirm('진행하려면 TBM 을 게시합니다(근로자 QR 이 열립니다). 게시할까요?')) return;
      const s = cur.status === 'published' ? await onSave() : await publish();
      if (!s) return;
    }
    setPresenting(true);
  };

  const onDelete = async () => {
    if (!cur || !window.confirm(`「${cur.title}」을 삭제할까요? 확인·서명 기록도 함께 삭제됩니다.`)) return;
    try {
      for (const p of cur.photos) await removeTbmPhoto(p.path).catch(() => {});
      await deleteTbm(cur.id); setCur(null); setDirty(false); await refresh();
    } catch (e) { setMsg(`삭제 실패: ${errMessage(e)}`); }
  };

  /** 인쇄: 이 화면에서 누를 때만 TBM 인쇄 모양(body.tbm-printing) — 다른 화면 인쇄에는 영향 없음. */
  const doPrint = (mode: 'log' | 'qr') => {
    setPrintMode(mode); setMore(false);
    window.setTimeout(() => {
      const done = () => { document.body.classList.remove('tbm-printing'); window.removeEventListener('afterprint', done); };
      document.body.classList.add('tbm-printing');
      window.addEventListener('afterprint', done);
      window.print();
    }, 150);
  };

  const fillBrowser = async (l: LangCode) => {
    if (!cur) return;
    const todo = cur.lines.filter((x) => !cellOf(x, l, cur.translations)?.text);
    if (!todo.length) { setMsg(`${LANG_BY_CODE[l].ko}: 미번역 항목이 없습니다.`); return; }
    setBusy(true); setMsg(`${LANG_BY_CODE[l].ko} 번역 중… (처음이면 브라우저가 번역 모델을 내려받습니다)`);
    try {
      const out = await browserTranslate(l, todo.map((x) => applyGlossary(x.ko, glossary)));
      const tr: Translations = { ...cur.translations, [l]: { ...(cur.translations[l] ?? {}) } };
      todo.forEach((x, i) => { tr[l]![x.id] = { text: out[i], src: 'browser', ok: false }; });
      patch({ translations: tr });
      setMsg(`${LANG_BY_CODE[l].ko}: ${todo.length}건을 번역했습니다(검수 필요).`);
    } catch (e) { setMsg(`브라우저 번역 실패: ${errMessage(e)}`); }
    finally { setBusy(false); }
  };

  /** 칸 고치기·검수: 표준 문장이면 현장 문장(사전)으로 저장 — 다음 TBM 에도 쓰인다. */
  const commitCell = async (line: TbmLine, l: LangCode, v: { text?: string; ok: boolean }) => {
    if (!cur) return;
    const curCell = cellOf(line, l, cur.translations);
    const text = v.text ?? curCell?.text ?? '';
    if (line.phraseKey && PHRASE_BY_KEY[line.phraseKey]) {
      const base = PHRASE_BY_KEY[line.phraseKey];
      const s = site.get(base.key);
      try {
        await upsertSitePhrase(projectId, base, { translations: { ...(s?.translations ?? {}), [l]: text }, reviewed: { ...(s?.reviewed ?? {}), [l]: v.ok } });
        const fresh = await listSitePhrases(projectId);
        setSite(new Map(fresh.filter((p) => p.base_key).map((p) => [p.base_key as string, p])));
        const tr: Translations = { ...cur.translations, [l]: { ...(cur.translations[l] ?? {}) } };
        delete tr[l]![line.id];
        patch({ translations: tr });
      } catch (e) { setMsg(`표준 문장 저장 실패: ${errMessage(e)}`); }
      return;
    }
    const tr: Translations = { ...cur.translations, [l]: { ...(cur.translations[l] ?? {}) } };
    tr[l]![line.id] = { text, src: v.text !== undefined ? 'manual' : curCell?.src ?? 'manual', ok: v.ok };
    patch({ translations: tr });
  };

  // ---------- Claude(MIR 연결) 번역 ----------
  const pullClaude = useCallback(async () => {
    const c = curRef.current;
    if (!c) return;
    const fresh = await getTbm(c.id).catch(() => null);
    if (!fresh) return;
    if (!dirtyRef.current) {
      setCur((x) => (x && x.id === fresh.id ? fresh : x));
      setMsg('Claude 가 번역을 저장했습니다 — 「Claude」 표시 칸을 확인하고 「검수」를 클릭하세요.');
      void refresh();
      return;
    }
    const n = mergeClaudeCells(c, fresh.translations, siteRef.current).merged;
    if (!n) return;
    setCur((x) => (x && x.id === c.id ? { ...x, translations: mergeClaudeCells(x, fresh.translations, siteRef.current).translations } : x));
    setMsg(`Claude 번역 ${n}건을 화면에 반영했습니다 — 수정 중인 내용과 함께 「저장」을 클릭하세요.`);
  }, [refresh]);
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
  const askClaude = () => {
    if (!cur) return;
    const n = Object.values(claudeTodo(cur, site)).reduce((k, ids) => k + (ids?.length ?? 0), 0);
    if (!n) { setMsg('Claude로 번역할 항목이 없습니다(미번역·미검수 항목 없음).'); return; }
    const { opened, copied } = openClaude(tbmClaudeRequest(cur, cur.languages.map((l) => LANG_BY_CODE[l].ko), n));
    if (dirty) void onSave();
    setClaudeSince(new Date(Date.now() - 5_000).toISOString());
    setClaudeLog([]);
    setMsg(opened
      ? 'Claude 창에 요청문을 입력했습니다 — 보내면 번역이 저장되는 대로 이 표가 변경됩니다. 처음이면 「연결 설정」에서 내 Claude 에 MIR 연결을 먼저 등록하세요.'
      : '팝업이 막혔습니다 — 주소창 오른쪽에서 이 사이트의 팝업을 허용한 뒤 다시 클릭하세요.');
    void copied.then((ok) => { if (!ok && opened) setMsg('Claude 창을 열었습니다. 요청문이 입력되지 않은 경우 한 번 더 클릭하세요(클립보드 권한 없음).'); });
  };

  // ---------- 사진 ----------
  const addPhotos = async (files: FileList) => {
    if (!cur) return;
    setUploading(true);
    try {
      const added = [];
      for (const f of [...files].slice(0, 6)) added.push(await uploadTbmPhoto(projectId, cur.id, f));
      const fresh = await getTbm(cur.id);
      const photos = [...(fresh?.photos ?? cur.photos), ...added];
      const saved = await saveTbm(cur.id, { photos });
      setCur((c) => (c && c.id === saved.id ? { ...c, photos: saved.photos, updated_at: saved.updated_at } : c));
    } catch (e) { setMsg(`사진 업로드 실패: ${errMessage(e)}`); }
    finally { setUploading(false); }
  };
  const removePhoto = async (path: string) => {
    if (!cur || !window.confirm('이 사진을 삭제할까요?')) return;
    try {
      await removeTbmPhoto(path).catch(() => {});
      const saved = await saveTbm(cur.id, { photos: cur.photos.filter((p) => p.path !== path) });
      setCur((c) => (c && c.id === saved.id ? { ...c, photos: saved.photos, updated_at: saved.updated_at } : c));
    } catch (e) { setMsg(`사진 삭제 실패: ${errMessage(e)}`); }
  };

  // ---------- 메뉴 연계 ④: 전 공사일보의 「내일 작업 예정」 → 오늘 작업 초안 ----------
  const [plan, setPlan] = useState<{ date: string; lines: string[] } | null>(null);
  const planDate = cur?.work_date ?? '';
  useEffect(() => {
    if (!planDate) { setPlan(null); return; }
    let live = true;
    void lastDailyPlan(projectId, planDate).then((p) => {
      if (live) setPlan(p ? { date: p.date, lines: planLines(p.tomorrow) } : null);
    }).catch(() => { if (live) setPlan(null); });
    return () => { live = false; };
  }, [projectId, planDate]);

  // ---------- 메뉴 연계 ①: 그날 공정(4D) 작업 → 오늘 작업 줄 ----------
  const [acts, setActs] = useState<{ date: string; list: TodayAct[]; skipped: string[] } | null>(null);
  useEffect(() => {
    setActs(null);
    if (!planDate) return;
    let live = true;
    void todayActs(projectId, planDate).then((r) => { if (live) setActs({ date: planDate, list: r.acts, skipped: r.skipped }); }).catch(() => {});
    return () => { live = false; };
  }, [projectId, planDate]);

  // ---------- 장비 운용 계획(D57) → 오늘 작업·출입 통제·작업 위치 화면 ----------
  const { enabled: menusOn } = useProjectMenus(projectId), equipOn = isMenuOn(menusOn, 'equip');
  const [equips, setEquips] = useState<PlanRow[]>([]);
  useEffect(() => {
    setEquips([]);
    if (!planDate || !equipOn) return;
    let live = true;
    void plansOn(projectId, planDate).then((r) => { if (live) setEquips(r); }).catch(() => {});
    return () => { live = false; };
  }, [projectId, planDate, equipOn]);
  const takeEquipPlan = async (row: PlanRow) => {
    if (!cur) return;
    const e = equipForTbm(row, [newLineId(), newLineId()]), add = [e.work, e.keepOut, ...(cur.cats.includes('lift') ? [] : phraseLines('lift').filter((l) => !cur.lines.some((x) => x.phraseKey === l.phraseKey)))];
    patch({ lines: [...cur.lines, ...add], cats: cur.cats.includes('lift') ? cur.cats : [...cur.cats, 'lift'] });
    if (!e.view || !row.image || (cur.area_view && !window.confirm('현재 작업 위치 화면을 장비 배치 화면으로 교체할까요?'))) return;
    try { await saveTbmArea(cur.id, e.view, row.image); setCur((c) => (c && c.id === cur.id ? { ...c, area_view: e.view } : c)); setMsg('장비 운용 작업계획의 작업 내용·출입통제구역·3D 화면을 불러왔습니다. 저장하면 진행 모드와 근로자 화면에 표시됩니다.'); }
    catch (err) { setMsg(`작업 위치 화면 저장 실패: ${errMessage(err)}`); }
  };

  // ---------- 메뉴 연계 ⑥: 게시판 공지 → 전달 사항 ----------
  const [notices, setNotices] = useState<Post[]>([]);
  useEffect(() => {
    let live = true;
    void listPosts(projectId).then((ps) => { if (live) setNotices(ps.filter((p) => p.pinned)); }).catch(() => {});
    return () => { live = false; };
  }, [projectId]);

  // ---------- 메뉴 연계 ⑤: 근로자 질문·위험 제보 → 이슈(안전, 작업 위치 BIM 화면을 함께) ----------
  const { profile } = useAuth();
  const [reportIssues, setReportIssues] = useState<Record<string, string>>({});
  useEffect(() => {
    setReportIssues({});
    if (!cur?.id) return;
    let live = true;
    void tbmReportIssues(projectId, cur.id).then((m) => { if (live) setReportIssues(m); });
    return () => { live = false; };
  }, [projectId, cur?.id]);
  const [issueBusy, setIssueBusy] = useState<string | null>(null);
  const makeIssue = async (a: TbmAck) => {
    if (!cur || !a.comment || issueBusy) return;
    setIssueBusy(a.id);
    const ko: string | null = a.lang === 'ko' ? a.comment : await browserTranslateToKoQuick(a.lang, a.comment);
    const langName = a.lang === 'ko' ? '한국어' : LANG_BY_CODE[a.lang as LangCode]?.ko ?? a.lang;
    const head = (ko ?? a.comment).replace(/\s+/g, ' ').trim();
    const place = cur.area_view?.place ?? cur.area ?? '';
    try {
      const id = await createIssue(projectId, {
        title: `[TBM 제보] ${head.length > 60 ? `${head.slice(0, 60)}…` : head}`,
        description: [
          `${a.worker_name}${a.team ? `(${a.team})` : ''}이(가) ${cur.work_date} TBM 「${cur.title}」에서 남긴 질문·위험 제보입니다.`,
          `원문(${langName}): ${a.comment}`,
          ko && a.lang !== 'ko' ? `한국어(브라우저 번역 — 확인 필요): ${ko}` : '',
          place ? `작업 위치: ${place}` : '',
        ].filter(Boolean).join('\n'),
        type: 'safety', priority: 'high',
        meta: {
          hazard: head.slice(0, 120),
          tbm: { id: cur.id, title: cur.title, date: cur.work_date, ack: a.id, worker: a.worker_name, lang: a.lang },
          ...(cur.area_view ? { bim: cur.area_view } : {}),
        },
      }, profile?.full_name ?? profile?.username ?? null);
      setReportIssues((m) => ({ ...m, [a.id]: id }));
      setMsg(`${a.worker_name} 의 제보를 안전 이슈로 등록했습니다${cur.area_view ? ' — 작업 위치(3D)가 함께 첨부되었습니다' : ''}${ko || a.lang === 'ko' ? '' : ' (이 브라우저에 번역 모델이 없어 제목은 원문입니다 — 「한국어로」로 번역해 이슈를 수정할 수 있습니다)'}.`);
    } catch (e) { setMsg(`이슈 등록 실패: ${errMessage(e)}`); }
    finally { setIssueBusy(null); }
  };

  // ---------- 작업 구역(BIM) ----------
  const pickArea = async () => {
    if (!cur) return;
    let s: TbmSession | null = cur;
    if (dirty) s = await onSave();
    if (!s) return;
    // 글(제목·작업 구역·직접 적은 줄)에 적힌 위치를 모델 속성으로 찾아 그 구간을 맞추고, 위험·수칙 줄의 종류마다 번호 표시(D44).
    // 공정(4D)에서 불러온 작업이 있으면 그 작업에 연결된 부재로 정확히 고른다(못 찾으면 글로).
    const refs = s.lines.filter((l) => l.kind === 'work' && l.act).map((l) => l.act!);
    const entries = refs.length ? await actLocateEntries(projectId, refs).catch(() => [] as string[]) : [];
    const label = refs.length ? s.lines.filter((l) => l.act).map((l) => l.ko.split(' ').slice(-2).join(' ')).slice(0, 3).join(' · ') : '';
    startBimPick(navigate, projectId, {
      kind: 'tbm', id: s.id, title: `TBM 「${s.title}」`, purpose: '작업 구역', returnTo: `/project/${projectId}/tbm?open=${s.id}`,
      locate: { ...tbmLocate(s), ...(entries.length ? { entries, label: `4D 공정: ${label}` } : {}) },
    });
  };
  const showArea = () => {
    const v = cur?.area_view;
    if (!v) return;
    if (dirty && !window.confirm('저장하지 않은 변경 사항이 있습니다. 저장하지 않고 3D 화면으로 이동할까요?')) return;
    openBimView(navigate, projectId, v);
  };
  const clearArea = async () => {
    if (!cur || !window.confirm('작업 구역(3D 화면)을 삭제할까요?')) return;
    try {
      await saveTbmArea(cur.id, null, null);
      const fresh = await getTbm(cur.id);
      if (fresh) setCur((c) => (c && c.id === fresh.id ? { ...c, area_view: null, updated_at: fresh.updated_at } : c));
    } catch (e) { setMsg(`작업 구역 삭제 실패: ${errMessage(e)}`); }
  };

  const grouped = useMemo(() => {
    const m = new Map<string, TbmSession[]>();
    for (const s of list) { const k = dayLabel(s.work_date); m.set(k, [...(m.get(k) ?? []), s]); }
    return [...m];
  }, [list]);

  const ctl: TbmCtl | null = cur ? {
    projectId, project, cur, canEdit, busy, patch, cellOf, site, glossary, refresh, setMsg,
    areaImage, bimReady, onPickArea: () => void pickArea(), onShowArea: showArea, onClearArea: () => void clearArea(), plan, acts, notices, equips, onUseEquip: (r) => void takeEquipPlan(r),
    reportIssues, issueBusy, onMakeIssue: (a) => void makeIssue(a), onOpenIssue: (id) => navigate(`/project/${projectId}/issues`, { state: { focusIssueId: id } }),
  } : null;
  const gaps = cur ? cur.languages.reduce((n, l) => n + cur.lines.filter((line) => !cellOf(line, l, cur.translations)?.text).length, 0) : 0;
  const heat = heatLevel(cur?.weather.feels);
  const textOf = (line: TbmLine, l: LangCode) => (cur ? cellOf(line, l, cur.translations)?.text ?? null : null);

  return (
    <div className="dash tbm">
      <div className="tbm-top">
        <div className="tbm-top__title">
          <h1 className="dash-h1">안전·TBM <span className="tbm-test">시험</span></h1>
          <p className="muted">작업 전 안전점검회의 — 금일 작업과 위험요인을 근로자 언어로 표시하고 음성으로 안내하며, 휴대폰으로 확인·서명을 받습니다.</p>
        </div>
        {canEdit && (
          <div className="tbm-top__actions">
            <button type="button" className="btn" disabled={!list.length} onClick={() => void startNew(list[0])} title="최근 TBM 을 금일 일자로 복사(작업·위험요인·언어·번역)"><TbmIcon name="copy" size={16} />최근 TBM 복사</button>
            <button type="button" className="btn btn--primary" onClick={() => void startNew()}><TbmIcon name="plus" size={16} />새 TBM</button>
          </div>
        )}
      </div>
      {msg && <p className="tbm-msg" role="status">{msg}<button type="button" className="tbm-x" onClick={() => setMsg('')} aria-label="닫기"><TbmIcon name="x" size={14} /></button></p>}

      <div className="tbm-layout">
        <aside className="tbm-list" aria-label="TBM 목록">
          {listState === 'loading' && <div className="tbm-list__wait" role="status" aria-label="TBM 목록 불러오는 중">{[0, 1, 2].map((i) => <div key={i} className="skeleton" />)}</div>}
          {listState === 'error' && <p className="muted tbm-list__empty">TBM 목록을 불러오지 못했습니다. <button type="button" className="cde-link" onClick={() => { setListState('loading'); void refresh(); }}>다시 시도</button></p>}
          {listState === 'ready' && list.length === 0 && <p className="muted tbm-list__empty">작성된 TBM 이 없습니다. 「새 TBM」으로 시작하세요.</p>}
          {grouped.map(([day, items]) => (
            <div key={day} className="tbm-list__group">
              <h4>{day}</h4>
              {items.map((s) => (
                <button key={s.id} type="button" className={`tbm-item${cur?.id === s.id ? ' is-on' : ''}`} onClick={() => select(s)}>
                  <span className={`tbm-dot tbm-dot--${s.status}`} aria-hidden />
                  <span className="tbm-item__title">{s.title || '(제목 없음)'}</span>
                  <span className="tbm-item__meta">{[s.crew, s.area].filter(Boolean).join(' · ') || s.work_date}</span>
                  <span className="tbm-item__langs">{s.languages.map((l) => LANG_BY_CODE[l]?.native ?? l).join(' · ')}</span>
                </button>
              ))}
            </div>
          ))}
        </aside>

        {!cur || !ctl ? (
          <section className="tbm-blank">
            <span className="tbm-blank__icon"><TbmIcon name="hardhat" size={36} /></span>
            <h3>금일 TBM을 시작하세요</h3>
            <p>① 금일 작업과 위험요인 선택 → ② 근로자 언어로 번역·검수 → ③ 조회장 큰 화면으로 진행, QR 로 근로자 휴대폰 연결 → ④ 확인·서명과 사진을 TBM 일지로 저장</p>
            {canEdit && <button type="button" className="btn btn--primary" onClick={() => void startNew()}><TbmIcon name="plus" size={16} />새 TBM</button>}
          </section>
        ) : (
          <section className="tbm-main">
            <div className="tbm-head">
              <div className="tbm-head__row">
                <input className="tbm-head__title" value={cur.title} disabled={!canEdit} onChange={(e) => patch({ title: e.target.value })} aria-label="제목" />
                <span className={`tbm-status tbm-status--${cur.status}`}>{STATUS_LABEL[cur.status]}</span>
                {heat.level >= 2 && <span className="tbm-status tbm-status--hot"><TbmIcon name="thermo" size={13} />폭염</span>}
                <span className="spacer" />
                {canEdit && (
                  <div className="tbm-head__actions">
                    <button type="button" className="btn" disabled={busy || !dirty} onClick={() => void onSave()}>{dirty ? '저장' : '저장됨'}</button>
                    {cur.status !== 'published' ? (
                      <button type="button" className="btn" disabled={busy} onClick={() => void publish()}><TbmIcon name="qr" size={16} />게시</button>
                    ) : dirty ? (
                      <button type="button" className="btn" disabled={busy} onClick={() => void onSave()}><TbmIcon name="refresh" size={16} />수정 내용 게시</button>
                    ) : null}
                    <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void present()}><TbmIcon name="monitor" size={16} />진행 모드</button>
                    <div className="tbm-more">
                      <button type="button" className="btn btn--ghost" aria-label="더 보기" aria-expanded={more} onClick={() => setMore((v) => !v)}>⋯</button>
                      {more && (
                        <div className="tbm-more__menu" role="menu">
                          <button type="button" role="menuitem" onClick={() => doPrint('log')}><TbmIcon name="printer" size={15} />TBM 일지 출력</button>
                          {cur.public_code && <button type="button" role="menuitem" onClick={() => doPrint('qr')}><TbmIcon name="qr" size={15} />QR 안내문 출력</button>}
                          <button type="button" role="menuitem" onClick={() => void startNew(cur)}><TbmIcon name="copy" size={15} />금일 일자로 복사</button>
                          {cur.status === 'published' && <button type="button" role="menuitem" onClick={() => { setMore(false); void onSave({ status: 'closed' }).then((s) => { if (s) setMsg('마감했습니다. 근로자 화면이 닫혔습니다.'); }); }}><TbmIcon name="clock" size={15} />마감</button>}
                          <button type="button" role="menuitem" className="is-danger" onClick={() => { setMore(false); void onDelete(); }}><TbmIcon name="trash" size={15} />삭제</button>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
              <div className="tbm-head__fields">
                <label><span>작업일</span><input type="date" value={cur.work_date} disabled={!canEdit} onChange={(e) => patch({ work_date: e.target.value })} /></label>
                <label><span>작업 구역</span><input value={cur.area ?? ''} disabled={!canEdit} placeholder="예: 연제교 P3~P5" onChange={(e) => patch({ area: e.target.value || null })} /></label>
                <label><span>진행자</span><input value={cur.leader ?? ''} maxLength={40} disabled={!canEdit} placeholder="반장·관리감독자" onChange={(e) => patch({ leader: e.target.value || null })} /></label>
                <label><span>작업반</span><input value={cur.crew ?? ''} maxLength={60} disabled={!canEdit} placeholder="예: 철근 2반" onChange={(e) => patch({ crew: e.target.value || null })} /></label>
              </div>
            </div>

            <nav className="tbm-tabs" role="tablist" aria-label="TBM 단계">
              {TABS.map((t, i) => {
                const badge = t.key === 'translate' ? (gaps ? `미번역 ${gaps}` : cur.languages.length ? '완료' : '') : t.key === 'record' ? (acks.length ? `${acks.length}명` : '') : t.key === 'run' ? (cur.status === 'published' ? 'QR 열림' : '') : `${cur.lines.length}건`;
                return (
                  <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={`tbm-tab${tab === t.key ? ' is-on' : ''}`} onClick={() => setTab(t.key)}>
                    <span className="tbm-tab__no">{i + 1}</span>
                    <TbmIcon name={t.icon} size={16} />
                    <span className="tbm-tab__label">{t.label}</span>
                    {badge && <span className={`tbm-tab__badge${t.key === 'translate' && gaps ? ' is-warn' : ''}`}>{badge}</span>}
                  </button>
                );
              })}
            </nav>

            <div className="tbm-panel" role="tabpanel">
              {tab === 'content' && <ContentTab ctl={ctl} />}
              {tab === 'translate' && lang && (
                <TranslateTab ctl={ctl} lang={lang} setLang={setTransLang} avail={avail} onBrowser={(l) => void fillBrowser(l)} onClaude={askClaude}
                  onConnect={() => setMcpOpen(true)} claudeOn={!!claudeSince} claudeLog={claudeLog} onStopClaude={() => setClaudeSince(null)} onCommit={commitCell} />
              )}
              {tab === 'translate' && !lang && <p className="tbm-empty-line">① 내용 탭에서 근로자 언어를 선택하세요.</p>}
              {tab === 'run' && <RunTab ctl={ctl} qr={qr} url={url} onPresent={() => void present()} onPublish={() => void publish()} onDeviceSign={() => setSigning(true)} onPrintQr={() => doPrint('qr')} />}
              {tab === 'record' && <RecordTab ctl={ctl} acks={acks} onRefreshAcks={reloadAcks} photoUrls={photoUrls} onAddPhotos={(f) => void addPhotos(f)} onRemovePhoto={(p) => void removePhoto(p)} onPrintLog={() => doPrint('log')} uploading={uploading} />}
            </div>
          </section>
        )}
      </div>

      {presenting && cur && <Presenter session={cur} textOf={textOf} qr={qr} url={url} areaImage={areaImage} onClose={() => { setPresenting(false); reloadAcks(); }} />}
      {signing && cur?.public_code && (
        <DeviceSign cur={cur} count={acks.length} onClose={() => { setSigning(false); reloadAcks(); }}
          onSubmit={async (v, l) => { await ackPublicTbm(cur.public_code!, { ...v, lang: l, via: 'device' }); reloadAcks(); }} />
      )}
      {mcpOpen && <McpConnect projectId={projectId} example={'"오늘 TBM 번역 채워줘"'} onClose={() => setMcpOpen(false)} />}
      {cur && <TbmPrint mode={printMode} session={cur} project={project} acks={acks} qr={qr} url={url} photoUrls={photoUrls} areaImage={areaImage} />}
    </div>
  );
}
