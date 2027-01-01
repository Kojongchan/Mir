import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { EmptyState } from '../components/EmptyState';
import { LoadingRows } from '../components/LoadingRows';
import { errMessage } from '../lib/errors';
import { useProjectRole } from '../auth/useProjectRole';
import { getProject } from '../lib/api';
import {
  addDailyLog,
  deleteDailyLog,
  formatDate,
  listDailyLogs,
  todayISO,
  updateDailyLog,
  type CrewLine,
  type DailyLog,
  type DailyLogInput,
  type DailySafety,
  type EquipLine,
} from '../lib/dashboard';
import { Attachments } from '../components/Attachments';
import { copyToAttachment, listAttachments } from '../lib/attachments';
import { isMenuOn, useProjectMenus } from '../lib/projectMenus';
import { getTbm, getTbmAreaImage, listAcksFor, listTbmOnDate } from '../lib/tbm/data';
import { dailyFromTbm, mergeContent, mergeCrews, type DailyFromTbm } from '../lib/tbm/daily';
import { openBimView } from '../lib/bimView';
import { cleanProgress, mergeProgress, progressLines, type ActRef, type DayProgress, type SpanGroup, type TodayAct } from '../lib/sim45d/today';
import { baseCode } from '../lib/sim45d/spans';
import { DayProgressRows } from '../components/progress/DayProgressRows';
import { todayActs } from '../lib/sim45d/todayData';

type Form = {
  log_date: string;
  weather: string;
  content: string;
  crews: CrewLine[];
  equipments: EquipLine[];
  /** 상세 줄이 없을 때 직접 넣는 합계. */
  manpower: number;
  equipment: number;
  /** TBM 에서 불러온 안전 기록 · 내일 작업 예정 · 저장할 때 첨부로 복사할 TBM 사진(메뉴 연계 ②④). */
  safety: DailySafety | null;
  tomorrow: string;
  photos: { path: string; name: string }[];
  /** 공정 실적(4D 작업 진행·완료) — 메뉴 연계 ③. */
  progress: DayProgress[];
};

const emptyForm = (date = todayISO()): Form => ({ log_date: date, weather: '', content: '', crews: [], equipments: [], manpower: 0, equipment: 0, safety: null, tomorrow: '', photos: [], progress: [] });
const sumOf = (rows: { count: number }[]) => rows.reduce((t, r) => t + (Number(r.count) || 0), 0);
const cleanCrews = (rows: CrewLine[]) => rows.filter((r) => r.trade.trim() || r.company.trim() || r.count).map((r) => ({ trade: r.trade.trim(), company: r.company.trim(), count: Number(r.count) || 0 }));
const cleanEquips = (rows: EquipLine[]) => rows.filter((r) => r.name.trim() || r.spec.trim() || r.count).map((r) => ({ name: r.name.trim(), spec: r.spec.trim(), count: Number(r.count) || 0 }));

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

/** 일보 한 장을 A4 양식으로 새 창에 띄워 인쇄(→ PDF 저장)한다. 안전 기록(TBM)·작업 위치 사진·내일 작업이 있으면 함께. */
function printLog(log: DailyLog, projectName: string, w: Window | null = window.open('', '_blank'), areas: { title: string; place: string; img: string }[] = []) {
  const crews = log.crews ?? [], equips = log.equipments ?? [];
  const rows = (cells: string[][], cols: number) => cells.length
    ? cells.map((c) => `<tr>${c.map((v, i) => `<td${i === c.length - 1 ? ' class="n"' : ''}>${esc(v)}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${cols}" class="muted">—</td></tr>`;
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>공사일보 ${esc(log.log_date)}</title>
<style>
  @page { size: A4; margin: 16mm; }
  body { font-family: 'Pretendard', 'Malgun Gothic', sans-serif; color: #111; font-size: 12px; }
  h1 { text-align: center; font-size: 22px; letter-spacing: 8px; margin: 0 0 4px; }
  .sub { text-align: center; color: #555; margin-bottom: 14px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 12px; }
  th, td { border: 1px solid #444; padding: 5px 7px; vertical-align: top; }
  th { background: #f1f3f5; font-weight: 600; width: 16%; text-align: left; }
  thead th { text-align: center; width: auto; }
  td.n { text-align: right; white-space: nowrap; }
  .muted { color: #888; text-align: center; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .content { white-space: pre-wrap; min-height: 160px; }
  .areas { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 12px; }
  .areas figure { margin: 0; } .areas img { width: 100%; border: 1px solid #444; } .areas figcaption { font-size: 11px; color: #333; }
  .sign { width: 40%; margin-left: auto; }
  .sign td { height: 46px; text-align: center; }
</style></head><body>
<h1>공 사 일 보</h1>
<div class="sub">${esc(projectName)}</div>
<table>
  <tr><th>일자</th><td>${esc(formatDate(log.log_date))}</td><th>날씨</th><td>${esc(log.weather || '—')}</td></tr>
  <tr><th>투입 인원</th><td>${log.manpower} 명</td><th>투입 장비</th><td>${log.equipment} 대</td></tr>
</table>
<div class="grid">
  <table><thead><tr><th>공종</th><th>업체</th><th>인원(명)</th></tr></thead><tbody>
    ${rows(crews.map((c) => [c.trade, c.company, String(c.count)]), 3)}
    <tr><th colspan="2">계</th><td class="n">${sumOf(crews) || log.manpower}</td></tr></tbody></table>
  <table><thead><tr><th>장비</th><th>규격</th><th>대수</th></tr></thead><tbody>
    ${rows(equips.map((e) => [e.name, e.spec, String(e.count)]), 3)}
    <tr><th colspan="2">계</th><td class="n">${sumOf(equips) || log.equipment}</td></tr></tbody></table>
</div>
<table><tr><th>작업 내용</th></tr><tr><td class="content">${esc(log.content || '')}</td></tr></table>
${log.progress?.length ? `<table><thead><tr><th>공정 실적 (4D 작업)</th><th style="width:16%">작업 코드</th><th style="width:12%">진도율(누계)</th></tr></thead><tbody>${progressLines(log.progress).map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.code)}</td><td>${p.text}</td></tr>`).join('')}</tbody></table>` : ''}
${log.safety ? `<table><tr><th colspan="4">안전 관리 (TBM ${log.safety.tbm.length}건 · 확인 서명 ${log.safety.attendees}명${log.safety.bad.length ? ` · 건강 이상 ${log.safety.bad.length}명` : ''})</th></tr>
  <tr><th>TBM</th><th>작업반·반장</th><th>작업 위치·위험</th><th>서명</th></tr>
  ${log.safety.tbm.map((t) => `<tr><td>${esc(t.title)}</td><td>${esc([t.crew, t.leader].filter(Boolean).join(' · ') || '—')}</td><td>${esc([t.place, t.hazards.join('·')].filter(Boolean).join(' / ') || '—')}</td><td class="n">${t.acks}명${t.bad ? ` (건강 이상 ${t.bad})` : ''}</td></tr>`).join('')}
  ${log.safety.heat ? `<tr><th>폭염</th><td colspan="3">${esc(log.safety.heat)}</td></tr>` : ''}
  ${log.safety.reports.length ? `<tr><th>근로자 제보</th><td colspan="3">${log.safety.reports.map((r) => `${esc(r.name)}: ${esc(r.text)}`).join('<br>')}</td></tr>` : ''}
</table>` : ''}
${areas.length ? `<div class="areas">${areas.map((a) => `<figure><img src="${a.img}" alt=""><figcaption>${esc(a.title)}${a.place ? ` — ${esc(a.place)}` : ''}</figcaption></figure>`).join('')}</div>` : ''}
${log.tomorrow ? `<table><tr><th>명일 작업계획</th></tr><tr><td class="content" style="min-height:0">${esc(log.tomorrow)}</td></tr></table>` : ''}
<table class="sign"><thead><tr><th>작성</th><th>검토</th><th>승인</th></tr></thead><tbody><tr><td></td><td></td><td></td></tr></tbody></table>
<script>window.onload = () => { window.print(); };</script>
</body></html>`;
  if (!w) { window.alert('팝업이 막혀 인쇄 창을 열지 못했습니다. 이 사이트의 팝업을 허용해 주세요.'); return; }
  w.document.open();
  w.document.write(html);
  w.document.close();
}

/** 공사일보 — 일자별 인원(공종·업체)·장비·날씨·작업 내용·현장 사진. 합계는 사업개요 인력/장비 그림에 쓰인다. */
export function DailyLogs() {
  const { projectId = '' } = useParams();
  // 일보 등록·수정·삭제·첨부 = 실무자(editor) 이상. RLS(0023)와 일치.
  const { canEdit } = useProjectRole(projectId);
  const [logs, setLogs] = useState<DailyLog[]>([]);
  // 통합모델(3D) 부재 카드의 이력에서 누르고 들어오면 그날 일보를 펼친다.
  const linked = useLocation().state as { openLogId?: string; addProgress?: DayProgress[]; addSpans?: string[] } | null;
  const linkedLogId = linked?.openLogId ?? null;
  const [openId, setOpenId] = useState<string | null>(linkedLogId);
  const linkedRow = useRef<HTMLTableRowElement>(null);
  useEffect(() => { linkedRow.current?.scrollIntoView({ block: 'center' }); }, [linkedLogId, logs]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<Form>(() => emptyForm());
  const [projectName, setProjectName] = useState('');
  const navigate = useNavigate();
  // 메뉴 연계 ②④(D43 — 안전·TBM 시험 메뉴가 켜진 현장만): 그날 TBM 에서 불러오기 · 안전 기록 · 내일 작업.
  const { enabled: menus } = useProjectMenus(projectId);
  const tbmOn = isMenuOn(menus, 'tbm');
  const [tbmDay, setTbmDay] = useState<{ date: string; count: number; acks: number; fill: DailyFromTbm } | null>(null);
  const [tbmOpen, setTbmOpen] = useState(false);
  const [pick, setPick] = useState({ weather: true, content: true, crews: true, safety: true, photos: true, progress: true });
  // 메뉴 연계 ③: 그날 공정(4D) 작업 — 일보 공정 실적으로 더해 4D 실적이 된다.
  const [acts, setActs] = useState<{ date: string; list: TodayAct[]; others: TodayAct[]; skipped: string[]; spans: SpanGroup[]; lastPct: (ref: ActRef) => number | null } | null>(null);
  const [openSpans, setOpenSpans] = useState<string[]>([]);
  const [actsOpen, setActsOpen] = useState(false);
  const [find, setFind] = useState<string | null>(null);
  useEffect(() => {
    setActs(null); setActsOpen(false); setFind(null);
    if (!tbmOn || !form.log_date) return;
    let live = true;
    void todayActs(projectId, form.log_date).then((r) => { if (live) setActs({ date: form.log_date, list: r.acts, others: r.others, skipped: r.skipped, spans: r.spans, lastPct: r.lastPct }); }).catch(() => {});
    return () => { live = false; };
  }, [tbmOn, projectId, form.log_date]);
  const [thumbs, setThumbs] = useState<Record<string, string | null>>({});
  useEffect(() => {
    if (!tbmOn || !form.log_date) { setTbmDay(null); return; }
    let live = true;
    void (async () => {
      try {
        const sessions = await listTbmOnDate(projectId, form.log_date);
        const acks = await listAcksFor(sessions.map((s) => s.id));
        if (live) setTbmDay({ date: form.log_date, count: sessions.length, acks: acks.length, fill: dailyFromTbm({ sessions, acks }) });
      } catch { if (live) setTbmDay(null); }
    })();
    return () => { live = false; };
  }, [tbmOn, projectId, form.log_date]);

  const [logsReady, setLogsReady] = useState(false);
  const refresh = () => listDailyLogs(projectId).then(setLogs).catch(() => setLogs([])).finally(() => setLogsReady(true));
  useEffect(() => {
    void refresh();
    void getProject(projectId).then((p) => setProjectName(p?.name ?? ''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const detailed = form.crews.length > 0 || form.equipments.length > 0;
  const totals = useMemo(() => ({
    manpower: form.crews.length ? sumOf(form.crews) : Number(form.manpower) || 0,
    equipment: form.equipments.length ? sumOf(form.equipments) : Number(form.equipment) || 0,
  }), [form]);
  const sameDay = !editingId ? logs.find((l) => l.log_date === form.log_date) : undefined;

  const input = (): DailyLogInput => ({
    log_date: form.log_date,
    manpower: totals.manpower,
    equipment: totals.equipment,
    weather: form.weather.trim() || undefined,
    content: form.content.trim() || undefined,
    crews: cleanCrews(form.crews),
    equipments: cleanEquips(form.equipments),
    // TBM 시험 메뉴가 없는 현장은 이 칸을 모른다 — 넘기지 않아 그대로 둔다.
    ...(tbmOn ? { safety: form.safety, tomorrow: form.tomorrow.trim() || null, progress: cleanProgress(form.progress) } : {}),
  });

  /** 그날 TBM 에서 고른 것만 채운다(저장 전 — 확인하고 「등록」). */
  const applyTbm = () => {
    if (!tbmDay) return;
    const f = tbmDay.fill;
    setForm((cur) => ({
      ...cur,
      weather: pick.weather && f.weather ? f.weather : cur.weather,
      content: pick.content && f.content.length ? mergeContent(cur.content, f.content) : cur.content,
      crews: pick.crews && f.crews.length ? mergeCrews(cur.crews, f.crews) : cur.crews,
      safety: pick.safety ? f.safety : cur.safety,
      photos: pick.photos ? f.photos.filter((p) => !cur.photos.some((x) => x.path === p.path)).concat(cur.photos) : cur.photos,
      progress: pick.progress && f.progress.length ? mergeProgress(cur.progress, f.progress) : cur.progress,
    }));
    setTbmOpen(false);
    setMsg(`TBM ${tbmDay.count}건에서 불러왔습니다 — 확인하고 「${editingId ? '수정 저장' : '등록'}」을 클릭하세요.`);
  };

  const onSave = async () => {
    if (!form.log_date || busy) return;
    if (sameDay && !window.confirm(`${formatDate(form.log_date)} 일보가 이미 있습니다. 하나 더 등록할까요? (수정하려면 목록의 「수정」)`)) return;
    setBusy(true);
    try {
      let id = editingId;
      if (editingId) await updateDailyLog(editingId, input());
      else id = await addDailyLog(projectId, input());
      // TBM 사진 → 일보 첨부(복사본). 고칠 때 다시 불러왔으면 이미 붙은 같은 이름은 건너뛴다(두 번 붙지 않게).
      let copied = 0;
      const have = id && editingId && form.photos.length ? new Set((await listAttachments('daily_log', id).catch(() => [])).map((a) => a.name)) : new Set<string>();
      const toCopy = form.photos.filter((ph) => !have.has(ph.name));
      if (id) for (const ph of toCopy) { try { await copyToAttachment(projectId, 'daily_log', id, ph.path, ph.name); copied++; } catch { /* 하나 실패해도 나머지 */ } }
      const photoNote = toCopy.length ? ` 현장 사진 ${copied}/${toCopy.length}장을 첨부했습니다.` : form.photos.length ? ' 현장 사진은 이미 첨부되어 있습니다.' : '';
      setMsg((editingId ? `${formatDate(form.log_date)} 일보를 수정했습니다.` : `${formatDate(form.log_date)} 일보를 등록했습니다.`) + photoNote);
      setEditingId(null);
      setForm(emptyForm());
      await refresh();
    } catch (e) {
      setMsg(`${editingId ? '수정' : '등록'} 실패: ${errMessage(e)}`);
    }
    setBusy(false);
  };

  const startEdit = (l: DailyLog) => {
    setEditingId(l.id);
    setForm({
      log_date: l.log_date, weather: l.weather ?? '', content: l.content ?? '',
      crews: (l.crews ?? []).map((c) => ({ ...c })), equipments: (l.equipments ?? []).map((e) => ({ ...e })),
      manpower: l.manpower, equipment: l.equipment,
      safety: l.safety ?? null, tomorrow: l.tomorrow ?? '', photos: [], progress: cleanProgress(l.progress),
    });
    setMsg('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  // 공정현황 「확인할 작업」에서 온 작업: 오늘 일보(있으면 그 일보를 고치는 상태)에 더해 둔다 — 진도율은 사람이 적는다.
  const progRef = useRef<HTMLDivElement>(null);
  const wanted = useRef(linked?.addProgress || linked?.addSpans ? { rows: linked.addProgress ?? [], spans: linked.addSpans ?? [] } : null);
  useEffect(() => {
    if (!wanted.current || !logsReady || !tbmOn || !canEdit) return;
    const add = cleanProgress(wanted.current.rows), open = wanted.current.spans;
    wanted.current = null;
    const today = logs.find((l) => l.log_date === todayISO());
    if (today) startEdit(today);
    setForm((f) => ({ ...f, progress: mergeProgress(f.progress, add) }));
    setOpenSpans((v) => [...new Set([...v, ...open])]);
    setMsg(`작업 ${add.length + open.length}건을 금일 일보에 추가했습니다. ${[add.length ? '진도율(%)을 입력하고' : '', open.length ? '완료한 경간을 선택하고' : ''].filter(Boolean).join(', ')} ${today ? '저장' : '등록'}하세요.`);
    navigate('.', { replace: true, state: null });
    requestAnimationFrame(() => progRef.current?.scrollIntoView({ block: 'center' }));
    // 들어온 작업은 한 번만 더한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [logsReady, tbmOn, canEdit]);
  const cancelEdit = () => { setEditingId(null); setForm(emptyForm()); setOpenSpans([]); };

  /** 고른 일자 바로 전 일보의 인원·장비 구성과 날씨를 불러온다(작업 내용은 비움). */
  const copyPrevious = () => {
    const prev = logs.filter((l) => l.log_date < form.log_date).sort((a, b) => b.log_date.localeCompare(a.log_date))[0];
    if (!prev) { setMsg('이전 일보가 없습니다.'); return; }
    setForm((f) => ({
      ...f,
      crews: (prev.crews ?? []).map((c) => ({ ...c })),
      equipments: (prev.equipments ?? []).map((e) => ({ ...e })),
      manpower: prev.manpower, equipment: prev.equipment,
    }));
    setMsg(`${formatDate(prev.log_date)} 일보의 인원·장비 구성을 불러왔습니다. 금일 수치로 수정하세요.`);
  };

  const onDelete = async (l: DailyLog) => {
    if (!window.confirm(`${formatDate(l.log_date)} 일보를 삭제할까요? 첨부 사진도 함께 삭제됩니다.`)) return;
    try { await deleteDailyLog(l.id); await refresh(); if (editingId === l.id) cancelEdit(); }
    catch (e) { setMsg(`삭제 실패: ${errMessage(e)}`); }
  };

  // 상세를 열면 그 일보의 TBM 작업 위치 사진(TBM 에 있는 것 — 두 번 저장하지 않는다).
  useEffect(() => {
    const l = logs.find((x) => x.id === openId);
    const want = (l?.safety?.tbm ?? []).filter((t) => t.area && !(t.id in thumbs)).map((t) => t.id);
    if (!want.length) return;
    let live = true;
    void Promise.all(want.map(async (id) => [id, await getTbmAreaImage(id).catch(() => null)] as const)).then((pairs) => {
      if (live) setThumbs((m) => ({ ...m, ...Object.fromEntries(pairs) }));
    });
    return () => { live = false; };
  }, [openId, logs, thumbs]);
  const printWithAreas = (l: DailyLog) => {
    const w = window.open('', '_blank'); // 팝업 막힘을 피하려고 누른 즉시 연다
    const ts = (l.safety?.tbm ?? []).filter((t) => t.area);
    void Promise.all(ts.map(async (t) => ({ title: t.title, place: t.place ?? '', img: (thumbs[t.id] ?? await getTbmAreaImage(t.id).catch(() => null)) ?? '' })))
      .then((areas) => printLog(l, projectName, w, areas.filter((a) => a.img)));
  };
  const showTbmArea = async (id: string) => {
    const t = await getTbm(id).catch(() => null);
    if (t?.area_view) openBimView(navigate, projectId, t.area_view);
    else setMsg('이 TBM 의 작업 위치를 찾지 못했습니다.');
  };

  const addActs = (list: TodayAct[]) => {
    setForm((f) => ({ ...f, progress: mergeProgress(f.progress, list.map((a) => ({ setup: a.setup, code: a.code, name: a.text, state: 'work' as const }))) }));
    setActsOpen(false);
  };
  const notYet = (a: TodayAct) => !form.progress.some((p) => p.setup === a.setup && p.code === a.code);
  const freshActs = (acts?.list ?? []).filter(notYet);
  // 경간으로 펼친 작업(거더 거치·공동구): 찾기에서는 한 줄로, 고르면 경간을 눌러 적는다.
  const spanKey = (g: { setup: string; of: string }) => `${g.setup}|${g.of}`;
  const spanRows = (acts?.spans ?? []).filter((g) => openSpans.includes(spanKey(g)) || form.progress.some((p) => p.setup === g.setup && baseCode(p.code) === g.of));
  const closeSpan = (g: SpanGroup) => { setOpenSpans((v) => v.filter((k) => k !== spanKey(g))); setForm((f) => ({ ...f, progress: f.progress.filter((p) => p.setup !== g.setup || baseCode(p.code) !== g.of) })); };
  // 다른 작업 찾기: 띄어 쓴 말이 모두 든 작업(이름·위치·코드).
  const words = (find ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const foundSpans = words.length ? (acts?.spans ?? []).filter((g) => !spanRows.includes(g) && g.items.some((x) => !x.done) && words.every((w) => `${g.name} ${g.of} ${g.items.map((x) => x.id).join(' ')}`.toLowerCase().includes(w))) : [];
  const found = words.length ? (acts?.others ?? []).filter((a) => baseCode(a.code) === a.code && notYet(a) && words.every((w) => `${a.text} ${a.code}`.toLowerCase().includes(w))) : [];
  const actButton = (a: TodayAct) => (
    <button key={`${a.setup}|${a.code}`} type="button" className="daily-prog__act" onClick={() => addActs([a])}>
      <b>{a.where}</b> {a.name}
      <small>{a.code} · 계획 {a.plannedStart.slice(2)}~{a.plannedFinish.slice(2)}{a.late ? ' · 계획 대비 지연' : ''}{a.started ? ` · ${a.started.slice(5)} 시작` : ''}</small>
    </button>
  );

  const setCrew = (i: number, patch: Partial<CrewLine>) => setForm((f) => ({ ...f, crews: f.crews.map((c, k) => (k === i ? { ...c, ...patch } : c)) }));
  const setEquip = (i: number, patch: Partial<EquipLine>) => setForm((f) => ({ ...f, equipments: f.equipments.map((c, k) => (k === i ? { ...c, ...patch } : c)) }));

  return (
    <div className="dash">
      <div className="dash-head">
        <h1 className="dash-h1">공사일보</h1>
      </div>

      {!canEdit && <p className="muted dash-msg">읽기 전용입니다. 입력·수정은 실무자 이상만 가능합니다.</p>}
      {canEdit && (
      <section className={`card dash-edit daily-form${editingId ? ' is-editing' : ''}`}>
        <h3>{editingId ? `일보 수정 — ${formatDate(form.log_date)}` : '일보 등록'}</h3>
        <div className="dash-edit-row">
          <label>일자<input type="date" value={form.log_date} onChange={(e) => setForm({ ...form, log_date: e.target.value })} /></label>
          <label>날씨<input value={form.weather} placeholder="예: 맑음 3~12℃" onChange={(e) => setForm({ ...form, weather: e.target.value })} /></label>
          <label>투입 인원(명)
            <input type="number" min={0} value={form.crews.length ? totals.manpower : form.manpower} disabled={form.crews.length > 0}
              title={form.crews.length ? '아래 공종별 인원의 합' : undefined}
              onChange={(e) => setForm({ ...form, manpower: Number(e.target.value) })} />
          </label>
          <label>투입 장비(대)
            <input type="number" min={0} value={form.equipments.length ? totals.equipment : form.equipment} disabled={form.equipments.length > 0}
              title={form.equipments.length ? '아래 장비별 대수의 합' : undefined}
              onChange={(e) => setForm({ ...form, equipment: Number(e.target.value) })} />
          </label>
          {!editingId && <button type="button" className="btn btn--sm" onClick={copyPrevious} title="직전 일보의 인원·장비 구성을 불러옵니다">전일 투입현황 불러오기</button>}
        </div>

        {tbmOn && (
          <div className={`daily-tbm${tbmDay?.count ? '' : ' is-empty'}`}>
            <div className="daily-tbm__bar">
              <span className="daily-tbm__tag">TBM 연계</span>
              {tbmDay?.count ? (
                <span>당일 TBM <b>{tbmDay.count}</b>건 · 확인 서명 <b>{tbmDay.acks}</b>명{tbmDay.fill.photos.length ? <> · 사진 <b>{tbmDay.fill.photos.length}</b>장</> : null}
                  {tbmDay.fill.safety.bad.length ? <> · <em>건강 이상 {tbmDay.fill.safety.bad.length}명</em></> : null}</span>
              ) : <span className="muted">당일 TBM이 없습니다 — TBM을 실시하면 날씨·작업·서명 인원·안전 기록을 여기서 불러올 수 있습니다.</span>}
              {!!tbmDay?.count && <button type="button" className="btn btn--sm btn--primary" aria-expanded={tbmOpen} onClick={() => setTbmOpen((o) => !o)}>TBM에서 불러오기</button>}
              {form.safety && <span className="daily-tbm__done">안전 기록 반영됨 ✓</span>}
            </div>
            {tbmOpen && tbmDay && (
              <div className="daily-tbm__pick" role="group" aria-label="TBM에서 불러올 항목">
                {([
                  ['weather', '날씨', tbmDay.fill.weather ?? '—', !!tbmDay.fill.weather, form.weather ? `현재: ${form.weather}` : ''],
                  ['content', '작업 내용', `${tbmDay.fill.content.length}건 추가`, tbmDay.fill.content.length > 0, tbmDay.fill.content.slice(0, 3).join(' / ')],
                  ['crews', '공종·업체별 인원', `${tbmDay.fill.crews.length}건 · 계 ${tbmDay.fill.crews.reduce((t, c) => t + c.count, 0)}명 (TBM 확인 서명 기준)`, tbmDay.fill.crews.length > 0, tbmDay.fill.crews.map((c) => `${c.trade || '공종?'} ${c.company} ${c.count}명`).join(' · ')],
                  ['safety', '안전 기록', `TBM ${tbmDay.count}건 · 서명 ${tbmDay.fill.safety.attendees}명 · 건강 이상 ${tbmDay.fill.safety.bad.length}명 · 제보 ${tbmDay.fill.safety.reports.length}건`, true, tbmDay.fill.safety.tbm.filter((t) => t.place).map((t) => `작업 위치: ${t.place}`).join(' / ')],
                  ['photos', '현장 사진', `${tbmDay.fill.photos.length}장 — 저장할 때 일보 첨부로 복사`, tbmDay.fill.photos.length > 0, ''],
                  ['progress', '공정 실적 (4D)', `${tbmDay.fill.progress.length}건 — TBM에서 공정으로 불러온 작업을 「금일 진행」으로`, tbmDay.fill.progress.length > 0, tbmDay.fill.progress.map((p) => p.name).slice(0, 3).join(' / ')],
                ] as const).map(([k, label, value, has, sub]) => (
                  <label key={k} className={has ? '' : 'is-off'}>
                    <input type="checkbox" disabled={!has} checked={has && pick[k]} onChange={(e) => setPick((p) => ({ ...p, [k]: e.target.checked }))} />
                    <span><b>{label}</b> {value}{sub ? <small>{sub}</small> : null}</span>
                  </label>
                ))}
                <div className="daily-tbm__act">
                  <button type="button" className="btn btn--sm" onClick={() => setTbmOpen(false)}>닫기</button>
                  <button type="button" className="btn btn--sm btn--primary" onClick={applyTbm}>선택 항목 반영</button>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="daily-form__grid">
          <div className="daily-form__block">
            <div className="daily-form__h">
              <strong>공종·업체별 인원</strong>
              <span className="muted">계 {sumOf(form.crews)}명</span>
              <button type="button" className="btn btn--sm" onClick={() => setForm((f) => ({ ...f, crews: [...f.crews, { trade: '', company: '', count: 0 }] }))}>＋ 행 추가</button>
            </div>
            {form.crews.length === 0 ? <p className="muted daily-form__empty">행을 추가하면 공종·업체별로 입력되며, 합계가 투입 인원으로 반영됩니다.</p> : (
              <table className="daily-form__table">
                <thead><tr><th>공종</th><th>업체</th><th className="right">인원</th><th /></tr></thead>
                <tbody>
                  {form.crews.map((c, i) => (
                    <tr key={i}>
                      <td><input value={c.trade} placeholder="예: 철근" aria-label={`인원 ${i + 1} 공종`} onChange={(e) => setCrew(i, { trade: e.target.value })} /></td>
                      <td><input value={c.company} placeholder="업체" aria-label={`인원 ${i + 1} 업체`} onChange={(e) => setCrew(i, { company: e.target.value })} /></td>
                      <td><input type="number" min={0} className="right" value={c.count} aria-label={`인원 ${i + 1} 인원`} onChange={(e) => setCrew(i, { count: Number(e.target.value) })} /></td>
                      <td><button type="button" className="ic-only" aria-label={`인원 ${i + 1} 행 삭제`} onClick={() => setForm((f) => ({ ...f, crews: f.crews.filter((_, k) => k !== i) }))}>✕</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <div className="daily-form__block">
            <div className="daily-form__h">
              <strong>장비</strong>
              <span className="muted">계 {sumOf(form.equipments)}대</span>
              <button type="button" className="btn btn--sm" onClick={() => setForm((f) => ({ ...f, equipments: [...f.equipments, { name: '', spec: '', count: 0 }] }))}>＋ 행 추가</button>
            </div>
            {form.equipments.length === 0 ? <p className="muted daily-form__empty">행을 추가하면 장비·규격별로 입력되며, 합계가 투입 장비로 반영됩니다.</p> : (
              <table className="daily-form__table">
                <thead><tr><th>장비</th><th>규격</th><th className="right">대수</th><th /></tr></thead>
                <tbody>
                  {form.equipments.map((c, i) => (
                    <tr key={i}>
                      <td><input value={c.name} placeholder="예: 굴착기" aria-label={`장비 ${i + 1} 이름`} onChange={(e) => setEquip(i, { name: e.target.value })} /></td>
                      <td><input value={c.spec} placeholder="예: 0.8㎥" aria-label={`장비 ${i + 1} 규격`} onChange={(e) => setEquip(i, { spec: e.target.value })} /></td>
                      <td><input type="number" min={0} className="right" value={c.count} aria-label={`장비 ${i + 1} 대수`} onChange={(e) => setEquip(i, { count: Number(e.target.value) })} /></td>
                      <td><button type="button" className="ic-only" aria-label={`장비 ${i + 1} 행 삭제`} onClick={() => setForm((f) => ({ ...f, equipments: f.equipments.filter((_, k) => k !== i) }))}>✕</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

        <label className="daily-form__content">작업 내용
          <textarea rows={4} value={form.content} placeholder={'금일 작업 내용 (1줄에 1건)\n예: P12 교각 코핑 철근 조립'} onChange={(e) => setForm({ ...form, content: e.target.value })} />
        </label>
        {tbmOn && (
          <div className="daily-prog" ref={progRef}>
            <div className="daily-form__h">
              <strong>공정 실적 (4D)</strong>
              <span className="muted">해당일까지의 누계 진도율(%). 4D와 공정현황의 공정률 산정에 사용됩니다</span>
              {freshActs.length > 0 && <button type="button" className="btn btn--sm" aria-expanded={actsOpen} onClick={() => setActsOpen((o) => !o)}>금일 공정에서 추가 ({freshActs.length})</button>}
              {(acts?.others.length ?? 0) > 0 && <button type="button" className="btn btn--sm" aria-expanded={find !== null} onClick={() => setFind((v) => (v === null ? '' : null))}>다른 작업 검색</button>}
            </div>
            {find !== null && (
              <div className="daily-prog__pick" role="group" aria-label="다른 작업 검색">
                <input type="search" autoFocus value={find} onChange={(e) => setFind(e.target.value)} placeholder="구조물·작업 이름·코드 (예: 거더 S1)" aria-label="작업 찾기" />
                {words.length > 0 && !found.length && !foundSpans.length && <p className="muted daily-prog__blank">해당 작업이 없습니다(완료 처리된 작업은 표시되지 않습니다).</p>}
                {foundSpans.map((g) => (
                  <button key={spanKey(g)} type="button" className="daily-prog__act" onClick={() => setOpenSpans((v) => [...v, spanKey(g)])}>
                    <b>{g.name}</b> — 경간 선택 입력<small>{g.of} · 잔여 경간 {g.items.filter((x) => !x.done).length}/{g.items.length}</small>
                  </button>
                ))}
                {found.slice(0, 12).map(actButton)}
                {found.length > 12 && <p className="muted daily-prog__blank">{found.length - 12}건이 더 있습니다. 검색어를 추가해 범위를 줄이세요.</p>}
              </div>
            )}
            {actsOpen && (
              <div className="daily-prog__pick" role="group" aria-label="금일 공정 작업">
                {freshActs.map(actButton)}
                <div className="daily-tbm__act">
                  <button type="button" className="btn btn--sm" onClick={() => setActsOpen(false)}>닫기</button>
                  <button type="button" className="btn btn--sm btn--primary" onClick={() => addActs(freshActs)}>모두 추가</button>
                </div>
              </div>
            )}
            {form.progress.length === 0 && spanRows.length === 0 ? (
              <p className="muted daily-form__empty">{acts && !acts.list.length ? (acts.skipped.length ? `해당일 공정 작업이 없습니다(「${acts.skipped.join('·')}」의 공정표 파일을 읽지 못했습니다).` : '해당일 계획된 공정(4D) 작업이 없습니다.') : '금일 시공한 작업을 추가하고 진도율을 입력하면 공정률이 자동 계산됩니다.'}</p>
            ) : (
              <DayProgressRows rows={form.progress} date={form.log_date} acts={[...(acts?.list ?? []), ...(acts?.others ?? [])]} lastPct={acts?.lastPct ?? (() => null)} spans={spanRows} onCloseSpan={closeSpan}
                onChange={(progress) => setForm((f) => ({ ...f, progress }))} />
            )}
          </div>
        )}
        {tbmOn && (
          <label className="daily-form__content"><span>명일 작업계획 <small className="muted">— 명일 TBM의 「금일 작업」으로 불러옵니다</small></span>
            <textarea rows={2} value={form.tomorrow} placeholder={'1줄에 1건\n예: 연제교 상선 P6~P8 코핑 거푸집 설치'} onChange={(e) => setForm({ ...form, tomorrow: e.target.value })} />
          </label>
        )}
        <div className="daily-form__actions">
          {sameDay && <span className="muted">이 일자 일보가 이미 있습니다 — 수정하려면 목록의 「수정」.</span>}
          {editingId && <button type="button" className="btn" onClick={cancelEdit}>취소</button>}
          <button type="button" className="btn btn--primary" onClick={() => void onSave()} disabled={busy || !form.log_date}>
            {editingId ? '수정 저장' : '등록'}
          </button>
        </div>
        {detailed && <p className="muted daily-form__note">투입 인원·장비는 상세 행의 합계로 저장됩니다(사업개요 그래프에 사용).</p>}
      </section>
      )}

      <section className="card">
        <div className="cde-table-wrap" style={{ padding: 0 }}>
          <table className="cde-table">
            <thead>
              <tr>
                <th>일자</th>
                <th className="right">인원</th>
                <th className="right">장비</th>
                <th>날씨</th>
                <th>작업 내용</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {logs.map((l) => (
                <Fragment key={l.id}>
                  <tr className={editingId === l.id ? 'is-active' : undefined} ref={l.id === linkedLogId ? linkedRow : undefined}>
                    <td className="nowrap">{formatDate(l.log_date)}</td>
                    <td className="right">{l.manpower}</td>
                    <td className="right">{l.equipment}</td>
                    <td>{l.weather || '—'}</td>
                    <td className="daily-content">{l.safety ? <span className="daily-tbm-badge" title={`TBM ${l.safety.tbm.length}건 · 확인 서명 ${l.safety.attendees}명`}>TBM {l.safety.tbm.length}</span> : null}{l.progress?.length ? <span className="daily-tbm-badge daily-tbm-badge--4d" title={`공정 실적 ${l.progress.length}건(완료 ${l.progress.filter((p) => p.state === 'done').length})`}>4D {l.progress.length}</span> : null}{l.content || '—'}</td>
                    <td className="right nowrap">
                      <button onClick={() => setOpenId(openId === l.id ? null : l.id)} aria-expanded={openId === l.id}>
                        {openId === l.id ? '상세 ▾' : '상세 ▸'}
                      </button>
                      <button onClick={() => printWithAreas(l)} title="A4 양식으로 인쇄(PDF 로 저장 가능)">인쇄</button>
                      {canEdit && <button onClick={() => startEdit(l)}>수정</button>}
                      {canEdit && <button className="danger" onClick={() => void onDelete(l)}>삭제</button>}
                    </td>
                  </tr>
                  {openId === l.id && (
                    <tr className="issue-detail-row">
                      <td colSpan={6}>
                        <div className="daily-detail">
                          <div>
                            <strong>공종·업체별 인원</strong>
                            {(l.crews ?? []).length ? (
                              <table className="daily-form__table"><thead><tr><th>공종</th><th>업체</th><th className="right">인원</th></tr></thead>
                                <tbody>{(l.crews ?? []).map((c, i) => <tr key={i}><td>{c.trade}</td><td>{c.company}</td><td className="right">{c.count}</td></tr>)}</tbody></table>
                            ) : <p className="muted">상세 없음(합계 {l.manpower}명)</p>}
                          </div>
                          <div>
                            <strong>장비</strong>
                            {(l.equipments ?? []).length ? (
                              <table className="daily-form__table"><thead><tr><th>장비</th><th>규격</th><th className="right">대수</th></tr></thead>
                                <tbody>{(l.equipments ?? []).map((c, i) => <tr key={i}><td>{c.name}</td><td>{c.spec}</td><td className="right">{c.count}</td></tr>)}</tbody></table>
                            ) : <p className="muted">상세 없음(합계 {l.equipment}대)</p>}
                          </div>
                        </div>
                        {l.safety && (
                          <div className="daily-safety">
                            <strong>안전 관리 — TBM {l.safety.tbm.length}건 · 확인 서명 {l.safety.attendees}명{l.safety.bad.length ? ` · 건강 이상 ${l.safety.bad.length}명(${l.safety.bad.join(', ')})` : ''}</strong>
                            {l.safety.heat && <p className="daily-safety__heat">{l.safety.heat}</p>}
                            <ul className="daily-safety__list">
                              {l.safety.tbm.map((t) => (
                                <li key={t.id}>
                                  {t.area && (thumbs[t.id]
                                    ? <button type="button" className="daily-safety__img" title="통합모델에서 이 작업 위치 보기" onClick={() => void showTbmArea(t.id)}><img src={thumbs[t.id]!} alt={`${t.title} 작업 위치`} /></button>
                                    : <span className="daily-safety__img is-ph" />)}
                                  <div>
                                    <Link to={`/project/${projectId}/tbm?open=${t.id}`}>{t.title}</Link>
                                    <span className="muted">{[t.crew, t.leader ? `반장 ${t.leader}` : ''].filter(Boolean).join(' · ')}</span>
                                    {t.place && <span>작업 위치: {t.place}{t.hazards.length ? ` · 위험 ${t.hazards.map((h, i) => `${i + 1} ${h}`).join(' ')}` : ''}</span>}
                                    <span>확인 서명 {t.acks}명{t.bad ? ` · 건강 이상 ${t.bad}명` : ''}</span>
                                  </div>
                                </li>
                              ))}
                            </ul>
                            {l.safety.reports.length > 0 && (
                              <div className="daily-safety__reports"><b>근로자 질문·위험 제보</b>{l.safety.reports.map((r, i) => <span key={i}>{r.name}: {r.text}</span>)}</div>
                            )}
                          </div>
                        )}
                        {(l.progress ?? []).length > 0 && (
                          <div className="daily-prog daily-prog--view">
                            <strong>공정 실적 (4D) — {(l.progress ?? []).length}건</strong>
                            <ul className="daily-prog__list">
                              {progressLines(l.progress ?? []).map((p) => (
                                <li key={p.key}><span className="daily-prog__name">{p.name}<small>{p.code}</small></span><span className={`daily-prog__badge${p.done ? ' is-done' : ''}`}>{p.text}</span></li>
                              ))}
                            </ul>
                            <Link to={`/project/${projectId}/4d5d`} className="daily-prog__link">공정·공사비(4D)에서 보기 →</Link>
                          </div>
                        )}
                        {l.tomorrow && <p className="daily-tomorrow"><b>명일 작업계획</b>{l.tomorrow}</p>}
                        <Attachments projectId={projectId} targetType="daily_log" targetId={l.id} canEdit={canEdit} label="현장 사진" />
                        {l.updated_at && <p className="muted daily-detail__meta">마지막 수정 {new Date(l.updated_at).toLocaleString('ko-KR')}</p>}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
              {!logsReady && <tr><td colSpan={6}><LoadingRows label="공사일보 불러오는 중" /></td></tr>}
              {logsReady && logs.length === 0 && (
                <tr><td colSpan={6}><EmptyState compact title="등록된 일보가 없습니다" desc="공사일보를 등록하면 여기에 표시됩니다." /></td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {msg && <p className="muted dash-msg" role="status">{msg}</p>}
    </div>
  );
}
