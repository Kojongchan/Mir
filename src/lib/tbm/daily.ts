/**
 * 메뉴 연계 ② TBM → 공사일보: 그날 TBM(들)에서 일보에 채울 것을 만든다(순수 함수 — 화면이 미리 보여 주고 사람이 고른다).
 *  · 날씨: TBM 의 기온·습도·체감온도(폭염 단계)
 *  · 작업 내용: TBM 의 오늘 작업 줄(작업 구역·작업반과 함께)
 *  · 인원: TBM 확인 서명을 작업반(소속)별로 센 수 — 실제로 나온 사람(공종은 TBM 위험 분류에서 짐작, 고쳐 쓸 수 있음)
 *  · 안전 기록: TBM 건수·서명 인원·몸 상태 나쁨·근로자 질문/위험 제보·폭염
 *  · 현장 사진: TBM 사진(저장할 때 일보 첨부로 복사)
 *  · 작업 위치(BIM): TBM 작업 위치(일보에서는 TBM 것을 보여 준다 — 사진을 두 번 저장하지 않게)
 *  · 공정 실적(③): TBM 에 공정(4D)에서 불러온 작업 줄이 있으면 그 작업을 「오늘 진행」으로(완료는 사람이 바꾼다)
 */
import { heatLevel, type TbmWeather } from './core';
import { CATS } from './phrases';
import type { TbmAck, TbmSession } from './data';
import type { CrewLine, DailySafety } from '../dashboard';
import type { DayProgress } from '../sim45d/today';

export interface TbmDay { sessions: TbmSession[]; acks: TbmAck[] }

export interface DailyFromTbm {
  weather: string | null;
  content: string[];
  crews: CrewLine[];
  safety: DailySafety;
  photos: { path: string; name: string }[];
  progress: DayProgress[];
}

/** 일보 인원 표의 「공종」으로 쓸 만한 위험 분류(일·작업 종류에 가까운 것) — 앞의 것 먼저. */
const TRADE_CATS = ['concrete', 'bridge', 'tunnel', 'excav', 'elec', 'lift', 'fire', 'confined'];
const TRADE_LABEL: Record<string, string> = { concrete: '철근·콘크리트', bridge: '교량', tunnel: '터널', excav: '토공', elec: '전기', lift: '양중', fire: '용접', confined: '밀폐' };

export function tradeOf(s: Pick<TbmSession, 'cats'>): string {
  const k = TRADE_CATS.find((c) => s.cats?.includes(c));
  return k ? TRADE_LABEL[k] ?? CATS.find((c) => c.key === k)?.label ?? '' : '';
}

export function weatherText(w: TbmWeather | null | undefined): string | null {
  if (!w) return null;
  const parts: string[] = [];
  if (w.temp != null) parts.push(`기온 ${w.temp}℃`);
  if (w.humidity != null) parts.push(`습도 ${w.humidity}%`);
  if (w.feels != null) {
    const h = heatLevel(w.feels);
    parts.push(`체감 ${w.feels}℃${h.level ? `(${['', '폭염 주의', '폭염 경고', '폭염 위험', '폭염 긴급'][h.level]})` : ''}`);
  }
  if (w.wind != null) parts.push(`바람 ${w.wind} m/s`);
  if (w.rain) parts.push('비');
  return parts.length ? parts.join(' · ') : null;
}

export function dailyFromTbm(d: TbmDay): DailyFromTbm {
  const sessions = [...d.sessions].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const acksOf = (id: string) => d.acks.filter((a) => a.session_id === id);
  // 날씨: 값이 가장 많이 적힌 TBM 의 것.
  const filled = (w: TbmWeather) => [w.temp, w.humidity, w.feels, w.wind].filter((v) => v != null).length + (w.rain ? 1 : 0);
  const wBest = sessions.map((s) => s.weather).filter(Boolean).sort((a, b) => filled(b) - filled(a))[0];
  const weather = weatherText(wBest);
  // 작업 내용: 「작업 구역 — 작업 (작업반)」.
  const content: string[] = [];
  for (const s of sessions) {
    const where = s.area_view?.place || s.area || '';
    const who = [s.crew, s.leader ? `반장 ${s.leader}` : ''].filter(Boolean).join(' · ');
    for (const l of s.lines.filter((x) => x.kind === 'work')) content.push(`${where ? `${where} — ` : ''}${l.ko}${who ? ` (${who})` : ''}`);
  }
  // 인원: TBM 별로 확인 서명을 소속(없으면 그 TBM 의 작업반)으로 묶어 센다.
  const crewMap = new Map<string, CrewLine>();
  for (const s of sessions) {
    const trade = tradeOf(s);
    for (const a of acksOf(s.id)) {
      const company = (a.team ?? '').trim() || (s.crew ?? '').trim() || '소속 미기재';
      const key = `${trade}\u0001${company}`;
      const row = crewMap.get(key) ?? { trade, company, count: 0 };
      row.count += 1;
      crewMap.set(key, row);
    }
  }
  const crews = [...crewMap.values()].sort((a, b) => b.count - a.count);
  // 안전 기록.
  const feels = wBest?.feels ?? null, heat = heatLevel(feels);
  const safety: DailySafety = {
    tbm: sessions.map((s) => {
      const acks = acksOf(s.id);
      return {
        id: s.id, title: s.title, crew: s.crew, leader: s.leader, status: s.status,
        acks: acks.length, bad: acks.filter((a) => a.health === 'bad').length,
        place: s.area_view?.place ?? s.area ?? null,
        hazards: (s.area_view?.marks ?? []).map((m) => m.label),
        area: !!s.area_view,
      };
    }),
    attendees: sessions.reduce((t, s) => t + acksOf(s.id).length, 0),
    bad: d.acks.filter((a) => a.health === 'bad').map((a) => a.worker_name),
    reports: d.acks.filter((a) => (a.comment ?? '').trim()).map((a) => ({ name: a.worker_name, lang: a.lang, text: (a.comment ?? '').trim() })),
    heat: heat.level ? heat.text : null,
  };
  const photos = sessions.flatMap((s) => s.photos ?? []).map((p) => ({ path: p.path, name: p.name }));
  const progress: DayProgress[] = [];
  for (const s of sessions) for (const l of s.lines) {
    if (l.kind !== 'work' || !l.act || progress.some((p) => p.setup === l.act!.setup && p.code === l.act!.code)) continue;
    progress.push({ setup: l.act.setup, code: l.act.code, name: l.ko, state: 'work' });
  }
  return { weather, content, crews, safety, photos, progress };
}

/** 인원 표 합치기: 같은 공종·업체는 TBM 인원으로 바꾸고, 없던 줄은 더한다. */
export function mergeCrews(cur: readonly CrewLine[], add: readonly CrewLine[]): CrewLine[] {
  const out = cur.map((c) => ({ ...c }));
  for (const a of add) {
    const hit = out.find((c) => c.trade.trim() === a.trade && c.company.trim() === a.company);
    if (hit) hit.count = a.count; else out.push({ ...a });
  }
  return out;
}

/** 작업 내용 합치기: 이미 있는 줄은 빼고 뒤에 더한다. */
export function mergeContent(cur: string, add: readonly string[]): string {
  const have = new Set(cur.split('\n').map((x) => x.trim()).filter(Boolean));
  const fresh = add.filter((x) => !have.has(x.trim()));
  return [cur.trimEnd(), ...fresh].filter(Boolean).join('\n');
}

/** 일보의 「내일 작업」 → 다음 날 TBM 작업 줄(한 줄에 하나, 앞의 -·• 번호는 뗀다). */
export function planLines(tomorrow: string | null | undefined): string[] {
  return (tomorrow ?? '').split('\n').map((x) => x.replace(/^\s*(?:[-•·*]|\d+[.)])\s*/, '').trim()).filter((x) => x.length > 1).slice(0, 30);
}
