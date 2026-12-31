import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { heatLevel, listAcksFor, listTbmOnDate, type TbmAck, type TbmSession } from '../lib/tbm/data';
import { todayActs } from '../lib/sim45d/todayData';
import { progressText, type TodayAct } from '../lib/sim45d/today';
import { openBimView } from '../lib/bimView';
import type { DailyLog } from '../lib/dashboard';

interface Day { tbm: TbmSession[]; acks: TbmAck[]; acts: TodayAct[] }

/**
 * 사업개요 「오늘 현장」(메뉴 연계 ⑦ — 안전·TBM 시험 메뉴가 켜진 현장만): 오늘 공정(4D) 작업 · 아침 TBM(서명·몸 상태·제보·폭염)
 * · 공사일보(작성 여부·공정 실적)를 한 줄로, 경고를 먼저. 경고·작업 위치를 누르면 그 TBM·그 위치의 3D(D44).
 */
export function TodaySite({ projectId, date, logs }: { projectId: string; date: string; logs: DailyLog[] }) {
  const navigate = useNavigate();
  const [day, setDay] = useState<Day | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      const [tbm, acts] = await Promise.all([
        listTbmOnDate(projectId, date).catch(() => [] as TbmSession[]),
        todayActs(projectId, date).then((r) => r.acts).catch(() => [] as TodayAct[]),
      ]);
      const acks = await listAcksFor(tbm.map((s) => s.id)).catch(() => [] as TbmAck[]);
      if (live) setDay({ tbm, acks, acts });
    })();
    return () => { live = false; };
  }, [projectId, date]);

  const log = logs.find((l) => l.log_date === date) ?? null;
  // 오늘 일보에 「완료」로 적은 공정(4D) 작업
  const doneToday = new Set((log?.progress ?? []).filter((p) => p.state === 'done').map((p) => `${p.setup}|${p.code}`));
  if (!day) return <section className="today-site card is-loading" aria-busy="true"><span className="muted">금일 현장 현황을 불러오는 중…</span></section>;

  const bad = day.acks.filter((a) => a.health === 'bad');
  const reports = day.acks.filter((a) => (a.comment ?? '').trim());
  const feels = Math.max(-99, ...day.tbm.map((s) => s.weather?.feels ?? -99));
  const heat = heatLevel(feels > -99 ? feels : null);
  const late = day.acts.filter((a) => a.late && !doneToday.has(`${a.setup}|${a.code}`));
  // 4D 작업 중 TBM 에 안 걸린 것(오늘 작업으로 불러오지 않은 공정)
  const inTbm = new Set(day.tbm.flatMap((s) => s.lines.filter((l) => l.act).map((l) => `${l.act!.setup}|${l.act!.code}`)));
  const noTbm = day.acts.filter((a) => !inTbm.has(`${a.setup}|${a.code}`) && !doneToday.has(`${a.setup}|${a.code}`));
  const tbmOf = (sid: string) => day.tbm.find((s) => s.id === sid);
  const alerts: { tone: 'danger' | 'warn' | 'info'; text: string; to?: () => void }[] = [];
  if (heat.level >= 2) alerts.push({ tone: 'danger', text: heat.text, to: () => navigate(`/project/${projectId}/tbm`) });
  for (const a of bad) {
    const s = tbmOf(a.session_id);
    alerts.push({ tone: 'danger', text: `건강 이상 — ${a.worker_name}${a.team ? `(${a.team})` : ''}${s ? ` · ${s.title}` : ''}`, to: () => navigate(`/project/${projectId}/tbm?open=${a.session_id}`) });
  }
  for (const a of reports) {
    const s = tbmOf(a.session_id);
    alerts.push({ tone: 'warn', text: `근로자 제보 — ${a.worker_name}: ${(a.comment ?? '').slice(0, 40)}`, to: () => (s?.area_view ? openBimView(navigate, projectId, s.area_view) : navigate(`/project/${projectId}/tbm?open=${a.session_id}`)) });
  }
  if (late.length) alerts.push({ tone: 'warn', text: `계획 대비 지연 공정 ${late.length}건 — ${late.slice(0, 2).map((a) => a.name).join(', ')}${late.length > 2 ? ' …' : ''}`, to: () => navigate(`/project/${projectId}/4d5d`) });
  if (day.acts.length && !day.tbm.length) alerts.push({ tone: 'info', text: `금일 공정 ${day.acts.length}건 — TBM 미작성`, to: () => navigate(`/project/${projectId}/tbm`) });

  const signed = day.acks.length;
  return (
    <section className="today-site card" aria-label="금일 현장 현황">
      <header className="today-site__head">
        <h2>금일 현장 현황</h2>
        <span className="muted">{date} · 공정(4D) → TBM → 공사일보</span>
      </header>
      {alerts.length > 0 && (
        <ul className="today-site__alerts">
          {alerts.slice(0, 6).map((a, i) => (
            <li key={i} className={`is-${a.tone}`}>{a.to ? <button type="button" onClick={a.to}>{a.text}</button> : a.text}</li>
          ))}
        </ul>
      )}
      <div className="today-site__cols">
        <div className="today-site__col">
          <h3><Link to={`/project/${projectId}/4d5d`}>공정 (4D)</Link></h3>
          <b className="tabular">{day.acts.length}<small>건</small></b>
          {day.acts.length ? (
            <ul>{day.acts.slice(0, 4).map((a) => {
              const done = doneToday.has(`${a.setup}|${a.code}`);
              const today = log?.progress?.find((p) => p.setup === a.setup && p.code === a.code);
              return <li key={`${a.setup}|${a.code}`} className={done ? 'is-done' : a.late ? 'is-late' : ''}>{a.where.split(' ').slice(-1)[0]} {a.name}{done ? ' · 금일 완료' : `${today?.pct !== undefined ? ` · 금일 ${progressText(today)}` : ''}${a.late ? ' · 지연' : ''}`}</li>;
            })}</ul>
          ) : <p className="muted">금일 계획된 공정 작업이 없습니다.</p>}
          {noTbm.length > 0 && day.tbm.length > 0 && <p className="today-site__note">TBM 미등록 공정 {noTbm.length}건</p>}
        </div>
        <div className="today-site__col">
          <h3><Link to={`/project/${projectId}/tbm`}>TBM</Link></h3>
          <b className="tabular">{day.tbm.length}<small>건</small> · {signed}<small>명 서명</small></b>
          {day.tbm.length ? (
            <ul>{day.tbm.slice(0, 4).map((s) => (
              <li key={s.id}>
                <Link to={`/project/${projectId}/tbm?open=${s.id}`}>{s.title}</Link>
                <span className="muted"> · {day.acks.filter((a) => a.session_id === s.id).length}명</span>
                {s.area_view && <button type="button" className="today-site__bim" title="통합모델에서 작업 위치 보기" onClick={() => openBimView(navigate, projectId, s.area_view!)}>3D</button>}
              </li>
            ))}</ul>
          ) : <p className="muted">금일 작성된 TBM 이 없습니다.</p>}
        </div>
        <div className="today-site__col">
          <h3><Link to={`/project/${projectId}/logs`}>공사일보</Link></h3>
          {log ? (
            <>
              <b className="tabular">{log.manpower}<small>명</small> · {log.equipment}<small>대</small></b>
              <p className="muted">작성됨{log.progress?.length ? ` · 공정 실적 ${log.progress.length}건(완료 ${log.progress.filter((p) => p.state === 'done').length})` : ''}{log.safety ? ` · TBM ${log.safety.tbm.length}건 연계` : ''}</p>
            </>
          ) : (
            <>
              <b className="tabular is-muted">미작성</b>
              <p className="muted">{day.tbm.length ? '「TBM에서 불러오기」로 날씨·작업·인원·공정 실적을 불러올 수 있습니다.' : '금일 공사일보가 작성되지 않았습니다.'}</p>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
