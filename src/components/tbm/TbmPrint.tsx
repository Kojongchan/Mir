import { createPortal } from 'react-dom';
import { LANG_BY_CODE, ui } from '../../lib/tbm/langs';
import { CATS } from '../../lib/tbm/phrases';
import type { TbmAck, TbmSession } from '../../lib/tbm/data';
import { HazardLegend } from './HazardLegend';

const langLabel = (c: string) => (c === 'ko' ? '한국어' : LANG_BY_CODE[c]?.ko ?? c);

/**
 * 인쇄 화면(화면에는 안 보임, 인쇄할 때만): 'log' = TBM 일지(A4 — 정기교육 시간 인정 증빙 양식 항목),
 * 'qr' = 근로자 QR 안내문(A4 — 조회장·휴게실 부착). 앱 틀(사이드바 등) 밖 body 바로 아래에 그려 쪽 왼쪽 위부터 찍힌다.
 */
export function TbmPrint(props: Parameters<typeof PrintBody>[0]) {
  return createPortal(<PrintBody {...props} />, document.body);
}

function PrintBody({ mode, session, project, acks, qr, url, photoUrls, areaImage }: {
  mode: 'log' | 'qr';
  session: TbmSession;
  project: string;
  acks: TbmAck[];
  qr: string;
  url: string | null;
  photoUrls: Record<string, string>;
  /** 작업 구역(BIM) 사진. */
  areaImage?: string | null;
}) {
  if (mode === 'qr') {
    return (
      <div className="tbm-print tbm-print--qr" aria-hidden>
        <p className="tbm-print__kicker">{project} · 작업 전 안전점검회의(TBM)</p>
        <h1>{session.title}</h1>
        <p>{session.work_date}{session.area ? ` · ${session.area}` : ''}{session.leader ? ` · 진행 ${session.leader}` : ''}</p>
        {qr && <img className="tbm-print__qrimg" src={qr} alt="" />}
        <p className="tbm-print__langs">{['한국어', ...session.languages.map((l) => LANG_BY_CODE[l]?.native ?? l)].join(' · ')}</p>
        <ul className="tbm-print__hints">{(['ko', ...session.languages] as const).map((l) => <li key={l} lang={l}>{ui('qrHint', l)}</li>)}</ul>
        {url && <p className="tbm-print__url">{url}</p>}
      </div>
    );
  }
  const by = (k: string) => session.lines.filter((l) => l.kind === k);
  const w = session.weather;
  const langs = new Map<string, number>();
  for (const a of acks) langs.set(a.lang, (langs.get(a.lang) ?? 0) + 1);
  const comments = acks.filter((a) => a.comment);
  return (
    <div className="tbm-print tbm-print--log" aria-hidden>
      <h1>작업 전 안전점검회의(TBM) 일지</h1>
      <table className="tbm-print__meta">
        <tbody>
          <tr><th>현장</th><td colSpan={3}>{project}</td></tr>
          <tr><th>일시</th><td>{session.work_date}</td><th>장소</th><td>{session.area ?? ''}</td></tr>
          <tr><th>진행자</th><td>{session.leader ?? ''}</td><th>작업반</th><td>{session.crew ?? ''}</td></tr>
          <tr>
            <th>날씨</th>
            <td>{w.temp != null ? `${w.temp}℃` : ''}{w.humidity != null ? ` · 습도 ${w.humidity}%` : ''}{w.feels != null ? ` · 체감 ${w.feels}℃` : ''}{w.wind != null ? ` · 바람 ${w.wind}m/s` : ''}{w.rain ? ' · 비' : ''}</td>
            <th>참석</th>
            <td>{acks.length}명{langs.size ? ` (${[...langs].map(([k, n]) => `${langLabel(k)} ${n}`).join(', ')})` : ''}</td>
          </tr>
        </tbody>
      </table>
      {areaImage && (
        <div className="tbm-print__area">
          <img src={areaImage} alt="" />
          <p>작업 위치(BIM){session.area_view?.place ? ` — ${session.area_view.place}` : session.area_view?.names?.length ? ` — ${session.area_view.names.slice(0, 5).join(', ')}${session.area_view.count > 5 ? ` 외 ${session.area_view.count - Math.min(5, session.area_view.names.length)}개` : ''}` : ''}</p>
          {session.area_view?.marks?.length ? (
            <HazardLegend className="tbm-print__legend" items={session.area_view.marks} textOf={(id) => session.lines.find((l) => l.id === id)?.ko ?? null} />
          ) : null}
        </div>
      )}
      <h2>1. 작업 내용</h2>
      <ol>{by('work').map((l) => <li key={l.id}>{l.ko}</li>)}</ol>
      <h2>2. 위험요인 및 대책</h2>
      <table className="tbm-print__grid">
        <thead><tr><th style={{ width: '18%' }}>분류</th><th>위험요인·안전대책</th></tr></thead>
        <tbody>{by('rule').map((l) => <tr key={l.id}><td>{CATS.find((c) => c.key === l.cat)?.label ?? '현장'}</td><td>{l.ko}</td></tr>)}</tbody>
      </table>
      {by('note').length > 0 && (<><h2>3. 전달 사항</h2><ol>{by('note').map((l) => <li key={l.id}>{l.ko}</li>)}</ol></>)}
      <h2>{by('note').length ? 4 : 3}. 참석자 확인</h2>
      <table className="tbm-print__grid tbm-print__acks">
        <thead><tr><th>No</th><th>이름</th><th>팀</th><th>언어</th><th>몸 상태</th><th>보호구</th><th>이해</th><th>서명</th><th>시각</th></tr></thead>
        <tbody>
          {acks.map((a, i) => (
            <tr key={a.id}>
              <td>{i + 1}</td><td>{a.worker_name}</td><td>{a.team ?? ''}</td><td>{langLabel(a.lang)}</td>
              <td>{a.health === 'bad' ? '나쁨' : a.health === 'good' ? '좋음' : '-'}</td>
              <td>{a.checks?.ppe ? '○' : '-'}</td><td>{a.checks?.understood ? '○' : '-'}</td>
              <td className="tbm-print__sig">{a.signature ? <img src={a.signature} alt="" /> : ''}</td>
              <td>{new Date(a.acked_at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}</td>
            </tr>
          ))}
          {acks.length === 0 && <tr><td colSpan={9}>확인한 근로자가 없습니다.</td></tr>}
        </tbody>
      </table>
      {comments.length > 0 && (
        <>
          <h2>근로자 의견·위험 제보</h2>
          <ul>{comments.map((a) => <li key={a.id}><b>{a.worker_name}</b>({langLabel(a.lang)}): {a.comment}</li>)}</ul>
        </>
      )}
      {session.photos.length > 0 && (
        <>
          <h2>현장 사진</h2>
          <div className="tbm-print__photos">{session.photos.map((p) => (photoUrls[p.path] ? <img key={p.path} src={photoUrls[p.path]} alt="" /> : null))}</div>
        </>
      )}
      <p className="tbm-print__foot">MIR BIM · 출력 {new Date().toLocaleString('ko-KR')}</p>
    </div>
  );
}
