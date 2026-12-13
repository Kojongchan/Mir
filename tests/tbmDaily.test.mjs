import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function compile(file, modules = {}) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function('exports', 'require', code)(exports, name => {
    if (name in modules) return modules[name];
    throw new Error(`unexpected require ${name}`);
  });
  return exports;
}
const core = { heatLevel: (f) => (f == null ? { level: 0, text: '' } : f >= 33 ? { level: 2, text: '체감 33 ℃ 이상' } : f >= 31 ? { level: 1, text: '체감 31 ℃ 이상' } : { level: 0, text: '' }) };
const phrases = { CATS: [{ key: 'concrete', label: '철근·콘크리트', hints: [] }, { key: 'bridge', label: '교량', hints: [] }] };
const D = compile('src/lib/tbm/daily.ts', { './core': core, './phrases': phrases });

const sess = (id, over = {}) => ({
  id, project_id: 'p', work_date: '2026-12-13', title: `TBM ${id}`, area: '연제교 P3~P5', cats: ['fall', 'concrete'],
  lines: [{ id: `${id}w`, kind: 'work', ko: '코핑 거푸집 설치' }, { id: `${id}r`, kind: 'rule', ko: '안전대' }],
  weather: { temp: 30, humidity: 70, feels: 33.4 }, languages: [], translations: {}, public_code: null, status: 'published',
  leader: '김반장', crew: '철근 2반', photos: [{ path: 'p/tbm/a.jpg', name: 'a.jpg', at: '' }],
  area_view: { place: '연제교(상선) · 하부공 P3~P5 · 코핑', marks: [{ label: '추락' }, { label: '낙하물' }] },
  created_by: null, created_at: `2026-12-13T0${id}:00:00Z`, updated_at: '', ...over,
});
const ack = (sid, name, team, over = {}) => ({ id: name, session_id: sid, lang: 'vi', worker_name: name, team, acked_at: '', health: 'good', checks: {}, signature: null, comment: null, via: 'qr', ...over });

test('TBM → 일보: 날씨·작업·서명 인원·안전 기록·사진', () => {
  const f = D.dailyFromTbm({
    sessions: [sess('1'), sess('2', { crew: '형틀 1반', cats: ['bridge'], weather: {}, photos: [], area_view: null, area: null })],
    acks: [ack('1', '응우옌', '철근 2반'), ack('1', '쩐', ''), ack('1', '레', '철근 2반', { health: 'bad', comment: '난간이 흔들립니다' }), ack('2', '김', '')],
  });
  assert.equal(f.weather, '기온 30℃ · 습도 70% · 체감 33.4℃(폭염 경고)');
  assert.deepEqual(f.content, ['연제교(상선) · 하부공 P3~P5 · 코핑 — 코핑 거푸집 설치 (철근 2반 · 반장 김반장)', '코핑 거푸집 설치 (형틀 1반 · 반장 김반장)']);
  assert.deepEqual(f.crews, [{ trade: '철근·콘크리트', company: '철근 2반', count: 3 }, { trade: '교량', company: '형틀 1반', count: 1 }]);
  assert.equal(f.safety.attendees, 4);
  assert.deepEqual(f.safety.bad, ['레']);
  assert.deepEqual(f.safety.reports, [{ name: '레', lang: 'vi', text: '난간이 흔들립니다' }]);
  assert.equal(f.safety.tbm[0].place, '연제교(상선) · 하부공 P3~P5 · 코핑');
  assert.deepEqual(f.safety.tbm[0].hazards, ['추락', '낙하물']);
  assert.equal(f.safety.heat, '체감 33 ℃ 이상');
  assert.equal(f.photos.length, 1);
});

test('합치기: 같은 공종·업체는 인원 바꿈, 작업 줄은 겹치지 않게, 내일 작업 → 줄', () => {
  assert.deepEqual(D.mergeCrews([{ trade: '철근·콘크리트', company: '철근 2반', count: 9 }, { trade: '토공', company: 'A', count: 2 }], [{ trade: '철근·콘크리트', company: '철근 2반', count: 3 }, { trade: '교량', company: 'B', count: 1 }]),
    [{ trade: '철근·콘크리트', company: '철근 2반', count: 3 }, { trade: '토공', company: 'A', count: 2 }, { trade: '교량', company: 'B', count: 1 }]);
  assert.equal(D.mergeContent('가\n나', ['나', '다']), '가\n나\n다');
  assert.equal(D.mergeContent('', ['다']), '다');
  assert.deepEqual(D.planLines('- P6 코핑 거푸집\n2) P7 철근 조립\n\n• 자재 반입'), ['P6 코핑 거푸집', 'P7 철근 조립', '자재 반입']);
});
