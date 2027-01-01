// 장비 운용(D57): 하중표 읽기(안전 쪽) · 관절 · 높이 지도 · 양중 검토 · 자리 찾기.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function compile(file, modules = {}) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function('exports', 'require', code)(exports, (name) => { if (name in modules) return modules[name]; throw new Error(`unexpected import ${name}`); });
  return exports;
}
const M = compile('src/lib/equip/machines.ts');
const C = compile('src/lib/equip/chart.ts', { './machines': M });
const H = compile('src/lib/equip/heights.ts');
const R = compile('src/lib/equip/rig.ts', { './machines': M });
const L = compile('src/lib/equip/lift.ts', { './chart': C, './heights': H, './machines': M, './rig': R });
const Sheet = compile('src/lib/equip/sheet.ts', { './chart': C, './heights': H, './lift': L, './rig': R });
const S = compile('src/lib/equip/suggest.ts', { './chart': C, './heights': H, './lift': L, './machines': M, './rig': R });
const P = compile('src/lib/equip/member.ts', { './machines': M });
const F = compile('src/lib/equip/series.ts', { './chart': C, './heights': H, './lift': L, './machines': M, './member': P, './rig': R, './suggest': S });
const list = JSON.parse(fs.readFileSync('public/equipment/machines.json', 'utf8')).machines;
const crane = (id) => list.find((m) => m.id === id);
const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} ≈ ${b}`);

/** 평평한 땅(칸 0.5 m) 위에 상자들을 올린 높이 지도. */
function site(size, boxes = [], cell = 0.5, ground = 0) {
  const n = Math.round(size / cell), map = { x0: -size / 2, y0: -size / 2, cell, w: n, h: n, z: new Float32Array(n * n).fill(ground), id: new Uint32Array(n * n) };
  for (const [x0, y0, x1, y1, z, id] of boxes) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = map.x0 + (i + 0.5) * cell, y = map.y0 + (j + 0.5) * cell;
    if (x > x0 && x < x1 && y > y0 && y < y1) { map.z[j * n + i] = z; map.id[j * n + i] = id; }
  }
  return map;
}

test('목록: 크레인마다 하중표·붐·받침이 있고 파일이 있다', () => {
  const cranes = list.filter(M.isCrane);
  assert.ok(cranes.length >= 12);
  for (const m of cranes) {
    assert.equal(m.boom.lengths.length, m.chart.columns.length);
    assert.equal(m.boom.head.length, m.boom.lengths.length);
    assert.equal(m.feet.length, 4);
    for (const c of m.chart.columns) { assert.equal(c.radii.length, c.loads.length); for (let i = 1; i < c.radii.length; i++) assert.ok(c.radii[i] > c.radii[i - 1]); }
  }
  for (const m of list) { assert.ok(fs.existsSync(`public/equipment/${m.id}.glb`), m.id); assert.ok(m.source.name); assert.ok(m.triangles < 80000); }
});

test('하중표: 줄 사이는 더 작은 값, 표 밖은 못 든다', () => {
  const col = { length: 20, radii: [4, 6, 8], loads: [30, 32, 12] };
  assert.equal(C.ratedAt(col, 4), 30);
  assert.equal(C.ratedAt(col, 5), 30, '가까운 쪽이 더 작으면 그 값');
  assert.equal(C.ratedAt(col, 7), 12);
  assert.equal(C.ratedAt(col, 8), 12);
  assert.equal(C.ratedAt(col, 8.01), null);
  assert.equal(C.ratedAt(col, 3.5), null);
  assert.equal(C.ratedAt(col, 3.97), 30);
  assert.deepEqual(C.reachOf(col, 31), { from: 6, to: 6 });
  assert.equal(C.reachOf(col, 40), null);
  assert.deepEqual(C.rings(col, 20, 3).map((r) => [r.radius, r.ok]), [[4, true], [8, false]]);
});

test('사람이 붙여 넣은 하중표', () => {
  const cols = C.parseChart('반경\t10.5\t14.2 m\n3\t50\t–\n4.5\t38.5\t36\n6\t\t27\n');
  assert.deepEqual(cols, [{ length: 10.5, radii: [3, 4.5], loads: [50, 38.5] }, { length: 14.2, radii: [4.5, 6], loads: [36, 27] }]);
  assert.throws(() => C.parseChart('아무 말'), /첫 행/);
  assert.throws(() => C.parseChart('반경,10\n3,50\n3,40'), /중복/);
});

test('관절: 반경 → 붐 각도 → 다시 같은 반경, 훅은 반경 자리에 달린다', () => {
  for (const id of ['mobile-50', 'mobile-200', 'crawler-300']) {
    const m = crane(id), i = 4, r = 14, a = R.angleFor(m, i, r);
    near(R.headAt(m, i, a).radius, r, 1e-9);
    const at = R.cranePlaces(m, { length: i, angle: a, slew: 90, drop: 5 }), hook = at.get(m.boom.hook);
    near(hook[9], 0, 1e-9); near(hook[10], r, 1e-9); near(hook[11], R.headAt(m, i, a).height - 5, 1e-9);
    assert.equal(R.angleFor(m, 0, 60), null, '닿지 않는 반경');
  }
  // 와이어의 아래 끝은 훅 블록에 붙어 있다.
  const m = crane('mobile-100'), pose = { length: 3, angle: 55, slew: 20, drop: 7 }, at = R.cranePlaces(m, pose), hook = at.get(m.boom.hook);
  const rope = m.links.find((l) => l.to.body === m.boom.hook), ends = R.linkEnds(rope, at, m.boom.slew, 3);
  for (const e of ends) { assert.ok(Math.hypot(e.b[0] - hook[9], e.b[1] - hook[10], e.b[2] - hook[11]) < 0.6); near(e.a[2] - e.b[2], 7, 0.05); }
});

test('펌프카: 마디를 펴면 붐 끝이 제원의 도달 거리에 닿고 호스는 곧게 늘어진다', () => {
  for (const id of ['pump-24', 'pump-36', 'pump-42', 'pump-54']) {
    const m = crane(id), rest = m.arms.map((a) => a.value), tip = R.tipAt(m, 0, rest);
    near(tip[0], m.boomEnd[0], 0.02); near(tip[2], m.boomEnd[1], 0.02);
    const straight = m.arms.map((a, i) => (i === 0 ? 0 : 180)), far = R.tipAt(m, 0, straight);
    assert.ok(Math.abs(far[0] - m.reach.across) < 0.6, `${id} ${far[0]} / ${m.reach.across}`);
    const hose = R.armPlaces(m, 30, rest).get(m.tip.hose); near(hose[2] ** 2 + hose[5] ** 2 + hose[8] ** 2, 1, 1e-6);
  }
});

test('높이 지도: 넓히기 · 차가 갈 수 있는 땅(다리 위는 빠짐)', () => {
  const map = site(40, [[-20, 5, 20, 9, 8, 7]]);
  const wide = H.widen(map, 1), k = H.cellAt(map, 0, 4.3);
  assert.equal(map.z[k], 0); assert.equal(wide.z[k], 8); assert.equal(map.id[wide.at[k]], 7);
  const ok = H.drivable(map, [[0, 0]]);
  assert.equal(ok[H.cellAt(map, 3, -10)], 1);
  assert.equal(ok[H.cellAt(map, 0, 7)], 0, '다리 위');
  assert.equal(ok[H.cellAt(map, 0, 12)], 0, '다리 건너편은 이어지지 않음');
  // 10 % 비탈은 오르고 50 % 비탈은 못 오른다.
  const slope = (g) => { const m = site(40); for (let j = 0; j < m.h; j++) for (let i = 0; i < m.w; i++) { const x = m.x0 + (i + 0.5) * m.cell; m.z[j * m.w + i] = Math.max(0, x) * g; } return H.drivable(m, [[-5, 0]])[H.cellAt(m, 15, 0)]; };
  assert.equal(slope(0.1), 1); assert.equal(slope(0.5), 0);
  near(H.restingAt(map, 0, 0, 0.5), 0);
});

test('가리킨 곳: 눈에서 뻗은 선이 처음 닿는 표면, 다리 위는 지나칠 수 있다', () => {
  const map = site(60, [[-30, 5, 30, 9, 8, 7]]), from = [0, -40, 40], aim = (x, y, z) => { const d = [x - from[0], y - from[1], z - from[2]], l = Math.hypot(...d); return d.map((v) => v / l); };
  const a = H.rayHit(map, from, aim(3, -6, 0)); near(a[0], 3, 0.6); near(a[1], -6, 0.6); near(a[2], 0);
  near(H.rayHit(map, from, aim(0, 7, 8))[2], 8);
  near(H.rayHit(map, from, aim(0, 7, 8), 2)[2], 0, 1e-6);
  assert.equal(H.rayHit(map, from, [0, -0.7, -0.7]), null);
});

const task = { load: 12, gear: 1.2, size: [10, 1.5, 1.2], sling: 3, pick: { at: [12, -6, 1.5], turn: 0 }, place: { at: [0, 14, 8], turn: 0 } };
const limits = L.LIMITS, one = (id, length = 3, at = [0, 0, 0]) => ({ ...task, machine: id, stands: [{ at, turn: 0, length }] });
const byKey = (r) => Object.fromEntries(r.checks.map((c) => [c.key, c]));

test('양중 검토: 빈 땅에서는 모두 통과하고 하중 사용률이 하중표와 같다', () => {
  const m = crane('mobile-100'), map = site(120, [[-20, 13, 20, 15, 8, 5]]), ground = L.groundOf(map, task.size[1]);
  const { checks, routes, use } = L.checkLift(m, one(m.id), ground, limits, (id) => `부재 ${id}`), route = routes[0];
  near(use, 13.2 / Math.min(C.ratedAt(m.chart.columns[3], 14), C.ratedAt(m.chart.columns[3], Math.hypot(12, 6))), 1e-9);
  assert.equal(L.worst(checks), 'ok', JSON.stringify(checks));
  near(route.travel, 9, 1e-6); // 다리(8 m) 위로 1 m 띄움
  near(route.frames[0].cx, 12, 1e-6); near(route.frames.at(-1).cy, 14, 1e-6);
});

test('양중 검토: 같은 부하율이 이어지면 가장 먼 작업반경을 적는다', () => {
  const m = crane('mobile-100'), map = site(120), plan = { ...one('mobile-100'), pick: { at: [10.2, 0, 1.5], turn: 0 }, place: { at: [0, 11.8, 4], turn: 0 } }, r = L.checkLift(m, plan, L.groundOf(map, 1.5), limits, () => ''), [route] = r.routes, far = Math.max(...route.frames.map((f) => f.radius)), col = m.chart.columns[3];
  assert.equal(route.load.can, C.ratedAt(col, far)); near(route.load.radius, far); assert.match(byKey(r).load.note, new RegExp(`작업반경 ${far.toFixed(1)} m`));
});

test('양중 검토: 무거우면 안 됨, 붐 길에 높은 것이 있으면 다른 쪽으로 돌거나 걸린다고 한다', () => {
  const m = crane('mobile-100'), open = L.groundOf(site(120), task.size[1]), check = (ground, more = {}) => L.checkLift(m, { ...one(m.id), ...more }, ground, limits, (id) => `부재 ${id}`);
  assert.equal(byKey(check(open, { load: 80 })).load.grade, 'no');
  // 들 자리와 놓을 자리 사이(짧게 도는 쪽)에 25 m 기둥 → 먼 쪽으로 돈다.
  const turned = (r) => r.routes[0].frames.at(-1).azimuth - r.routes[0].frames[0].azimuth, tower = L.groundOf(site(120, [[7, 4, 9, 6, 25, 9]]), task.size[1]);
  assert.ok(Math.abs(turned(check(open))) < 180 && Math.abs(turned(check(tower))) > 180, `${turned(check(open))} → ${turned(check(tower))}`);
  // 둘레가 모두 높으면 걸린다.
  const wall = L.groundOf(site(120, [[-9, -9, 9, -7, 25, 9], [-9, 7, 9, 9, 25, 9], [-9, -9, -7, 9, 25, 9], [7, -9, 9, 9, 25, 9]]), task.size[1]), shut = byKey(check(wall));
  assert.equal(shut.boom.grade, 'no'); assert.equal(shut.boom.note, '부재 9');
});

test('양중 검토: 받침 자리 높이 차 · 차체 자리 · 전선 · 바닥의 부재', () => {
  const m = crane('mobile-100'), by = (map, more = {}) => byKey(L.checkLift(m, { ...one(m.id), ...more }, L.groundOf(map, 1.5), limits, () => 'x'));
  assert.equal(by(site(80, [[2, -10, 20, 10, -0.5, 0]])).level.grade, 'warn');
  assert.equal(by(site(80, [[2, -10, 20, 10, -1.2, 0]])).level.grade, 'no');
  assert.equal(by(site(80, [[1, -1, 2, 1, 1.5, 3]])).body.grade, 'no');
  near(L.lineGap(22.9), 3); near(L.lineGap(50), 3); near(L.lineGap(154), 3 + 11 * 0.1); near(L.lineGap(345), 3 + 30 * 0.1);
  const line = { a: [-40, 17, 20], b: [40, 17, 20], kv: 154 };
  assert.equal(by(site(80), { lines: [line] }).line.grade, 'no');
  assert.equal(by(site(80), { lines: [{ ...line, a: [-40, 45, 20], b: [40, 45, 20] }] }).line.grade, 'ok');
  assert.equal(by(site(80), { pick: { at: [4, 4, 1.5], turn: 0 } }).near.grade, 'no');
  near(L.segmentGap([0, 0, 0], [10, 0, 0], [5, 3, 4], [5, 8, 4]), 5); near(L.segmentGap([0, 0, 0], [0, 0, 0], [3, 4, 0], [3, 4, 9]), 5);
  near(L.rectGap(0, 0, 90, 10, 2, 0, 8), 3, 1e-9); near(L.rectGap(0, 0, 90, 10, 2, 0, 3), 0);
});

test('재생: 처음은 들 자리, 끝은 놓을 자리, 가운데는 원호 위', () => {
  const m = crane('mobile-100'), plan = one(m.id), { routes } = L.checkLift(m, plan, L.groundOf(site(120), 1.5), limits, () => ''), play = L.timeline(m, plan, routes);
  assert.deepEqual(play.at(0).load.map((v) => +v.toFixed(6)), [12, -6, 1.5]);
  assert.deepEqual(play.at(1).load.map((v) => +v.toFixed(6)), [0, 14, 8]);
  for (let i = 0; i <= 40; i++) { const s = play.at(i / 40); near(Math.hypot(s.load[0], s.load[1]), s.cranes[0].radius, 1e-6); near(R.headAt(m, 3, s.cranes[0].angle).radius, s.cranes[0].radius, 1e-6); near(s.hook, s.load[2] + 1.2 + 3, 1e-9); }
  assert.ok(play.seconds > 60 && play.marks.up > 0 && play.marks.down < 1);
});

test('자리 찾기: 추천한 자리는 검토를 통과하고, 작은 크레인부터 본다', async () => {
  const map = site(120, [[-40, 13, 40, 15.2, 8, 5]]), ground = L.groundOf(map, task.size[1]), ok = H.drivable(map, [[12, -6]]);
  const found = await S.suggestCranes(list, task, ground, ok, limits, () => {}, { stride: 3 }), good = found.filter((f) => f.best);
  assert.equal(good.length, 3);
  const cap = found.map((f) => M.maxLoad(f.crane)); assert.deepEqual(cap, [...cap].sort((a, b) => a - b));
  for (const f of good) {
    const { checks, use } = L.checkLift(f.crane, { ...task, machine: f.crane.id, stands: f.best }, ground, limits, () => '');
    assert.equal(L.worst(checks), 'ok', `${f.crane.id} ${JSON.stringify(checks.filter((c) => c.grade !== 'ok'))}`);
    near(use, f.best[0].use, 0.02);
    assert.ok(f.best[0].at[1] < 13, '다리 위나 건너편이 아니다');
  }
  // 못 드는 무게면 까닭을 말한다.
  const heavy = await S.suggest(crane('mobile-30'), { ...task, load: 60 }, ground, ok, limits);
  assert.equal(heavy.best, null); assert.equal(heavy.why, 'load');
});

test('자리 찾기: 그만두면 멈춘다', async () => {
  const map = site(160), ground = L.groundOf(map, 1.5), ok = H.drivable(map, [[0, 0]]), stop = new AbortController();
  await assert.rejects(S.suggest(crane('mobile-750'), task, ground, ok, limits, { stride: 1, slice: 0, signal: stop.signal, pause: async () => { stop.abort(); } }), /그만둠/);
});

// 거더 30 m · 76 t 을 두 대로: 교각 두 개(12 m) 위에, 땅에서 나란히 들어 올린다.
const girder = { load: 76, gear: 2, size: [30, 1.1, 1.9], sling: 2, arm: 13, pick: { at: [0, -14, 1.5], turn: 0 }, place: { at: [0, 6, 12], turn: 180 } };
const piers = [[-15.5, 3, -13.5, 9, 12, 4], [13.5, 3, 15.5, 9, 12, 4]];

test('두 대로 들기: 양 끝이 부재를 따라가고 길이가 늘지 않는다', async () => {
  const map = site(140, piers), ground = L.groundOf(map, girder.size[1]), ok = H.drivable(map, [[0, -14]]), m = crane('mobile-250');
  near(L.needOf(girder), 76 * 0.55 + 2);
  const f = await S.suggest(m, girder, ground, ok, limits, { stride: 3 });
  assert.ok(f.best, `${f.why}`); assert.equal(f.best.length, 2);
  const plan = { ...girder, machine: m.id, stands: f.best }, r = L.checkLift(m, plan, ground, limits, () => '');
  assert.equal(L.worst(r.checks), 'ok', JSON.stringify(r.checks.filter((c) => c.grade !== 'ok')));
  assert.ok(r.checks.some((c) => c.key === 'pair'));
  const play = L.timeline(m, plan, r.routes);
  for (let i = 0; i <= 30; i++) {
    const s = play.at(i / 30), ends = s.cranes.map((c, k) => { const at = plan.stands[k].at, a = (c.azimuth * Math.PI) / 180; return [at[0] + c.radius * Math.cos(a), at[1] + c.radius * Math.sin(a)]; });
    near(Math.hypot(ends[0][0] - ends[1][0], ends[0][1] - ends[1][1]), 26, 0.12); // 두 훅 사이 = 달기점 사이
    near((ends[0][1] + ends[1][1]) / 2, s.load[1], 0.12);
  }
  assert.deepEqual(play.at(1).load.map((v) => +v.toFixed(3)), [0, 6, 12]);
  // 한 대로는 이 크레인이 못 든다.
  assert.equal((await S.suggest(m, { ...girder, arm: undefined, sling: 8 }, ground, ok, limits, { stride: 3 })).best, null);
});

test('두 대로 들기: 서로 너무 가까우면 안 된다고 한다', () => {
  const m = crane('mobile-250'), ground = L.groundOf(site(140, piers), 1.1), stands = [{ at: [2, -4, 0], turn: 0, length: 3 }, { at: [-2, -4, 0], turn: 0, length: 3 }];
  assert.equal(byKey(L.checkLift(m, { ...girder, machine: m.id, stands }, ground, limits, () => '')).pair.grade, 'no');
});

test('부재를 내려놓을 땅 찾기: 낮고 고른 가까운 곳, 구조물 위는 아님', () => {
  const map = site(140, [...piers, [-60, 14, 60, 40, 9, 8]]), yard = S.findYard(map, girder.place, girder.size);
  assert.ok(yard && yard.at[2] < 1 && yard.at[1] < 3, JSON.stringify(yard));
  assert.equal(S.findYard(site(20), girder.place, girder.size), null, '지도 밖');
});

test('부재 무게: 무게 속성 → 체적 × 모델의 단위 중량 → 재료 이름', () => {
  const vol = ['요소', '체적', 31.5, 'm^3'];
  near(P.weightOf([['요소', '중량', 820, 'kg'], vol]).t, 0.82);
  near(P.weightOf([vol, ['Revit 재질', 'UnitWeight', 23.6, 'kN/m³']]).t, (31.5 * 23.6) / 9.80665, 1e-9);
  near(P.weightOf([['요소', '체적', 0.2725, 'm^3'], ['Item', 'Material', 'HSB380']]).t, 0.2725 * 7.85, 1e-9);
  near(P.weightOf([vol, ['구조 재료', '이름', '@콘크리트']]).t, 31.5 * 2.5, 1e-9);
  assert.match(P.weightOf([vol]).how, /재질 미상/);
  assert.equal(P.weightOf([['Revit 재질', 'LightWeight', 0]]), null);
  // 'LightWeight' 같은 딴 속성은 무게가 아니다.
  assert.equal(P.volumeOf([['요소', '체적', '31.555541 m^3']]), 31.555541);
});

test('부재 크기: 비스듬한 부재의 길이·폭·방향', () => {
  const a = (47 * Math.PI) / 180, pts = [];
  for (const u of [-15, 0, 15]) for (const v of [-0.55, 0.55]) for (const z of [-34.5, -32.6]) pts.push(5377 + u * Math.cos(a) - v * Math.sin(a), -3968 + u * Math.sin(a) + v * Math.cos(a), z);
  const b = P.planBox(pts);
  near(b.turn, 47, 1e-6); near(b.size[0], 30, 1e-6); near(b.size[1], 1.1, 1e-6); near(b.size[2], 1.9, 1e-6);
  near(b.at[0], 5377, 1e-6); near(b.at[1], -3968, 1e-6); near(b.at[2], -34.5, 1e-9);
  assert.equal(P.planBox([]), null);
});

/** 네모 상자들을 위에서 본 높이 지도(빼고 볼 것을 뺀다). */
const looker = (list, x0, y0, w, h, cell = 0.5) => (without) => {
  const skip = new Set(without), z = new Float32Array(w * h), id = new Uint32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const x = x0 + (i + 0.5) * cell, y = y0 + (j + 0.5) * cell; for (const [n, a, b, , d, e, f] of list) if (!skip.has(n) && x >= a && x <= d && y >= b && y <= e && f > z[j * w + i]) { z[j * w + i] = f; id[j * w + i] = n; } }
  return { x0, y0, cell, w, h, z, id };
};
/** 상자들의 윗면·밑면 세모꼴. */
const shapesOf = (list) => (ids) => {
  const points = [], of = [];
  for (const [n, x0, y0, z0, x1, y1, z1] of list) if (ids.has(n)) for (const z of [z0, z1]) { points.push(x0, y0, z, x1, y0, z, x1, y1, z, x0, y0, z, x1, y1, z, x0, y1, z); of.push(n, n); }
  return { points, ids: of };
};
test('위에 놓일 것: 겹겹이 벗겨 부재에 이어진 것만 — 옆 부재와 저 위를 지나는 다른 다리는 그대로', () => {
  // 1 부재 · 2 바닥판(비탈진 긴 다리라 상자는 저 아래부터) · 3 궤도 · 4 전주 · 5 옆 부재 · 6 위를 지나는 다리
  // 7 바닥판 가장자리에 선 전주(기둥 + 부재 위로 뻗은 팔 — 한 객체).
  const list = [[1, -15, -0.6, 8, 15, 0.6, 10], [2, -16, -6, 9.8, 16, 6, 10.3], [3, -16, -2, 10.3, 16, 2, 10.9], [4, 0, -0.2, 10.9, 0.6, 0.6, 16], [5, -15, 2, 8, 15, 3.2, 10], [6, -4, -40, 24, 4, 40, 26], [7, 8, 4, 10.3, 9, 5, 18], [7, 8, -1, 17, 9, 5, 18]];
  const { points } = shapesOf(list)(new Set([1]));
  assert.deepEqual(P.stackOn(points, new Set([1]), looker(list, -20, -8, 80, 32), shapesOf(list)).sort(), [2, 3, 4, 7]);
});

test('비탈진 부재: 단면 높이와 오르는 높이를 따로', () => {
  const pts = []; for (const u of [-15, 15]) for (const v of [-0.5, 0.5]) for (const z of [0, 1.9]) pts.push(u, v, z + (u + 15) * 0.04);
  const b = P.planBox(pts), l = P.lieOf(pts, b);
  near(b.size[2], 3.1, 1e-6); near(l.depth, 1.9, 1e-6); near(Math.abs(l.rise), 1.2, 1e-6);
});

test('들고 놓을 자리가 덮여 있으면 안 된다고 하고, 무엇이 덮는지 알린다', () => {
  const m = crane('mobile-100'), open = site(120), deck = site(120, [[-20, 6, 20, 12, 9, 77]]), plan = { ...task, machine: m.id, stands: [{ at: [0, -4, 0], turn: 0, length: 4 }] };
  const place = { at: [0, 9, 4], turn: 0 }, check = (map) => byKey(L.checkLift(m, { ...plan, place }, L.groundOf(map, 1), limits, (id) => `객체 ${id}`)).cover;
  assert.equal(check(open).grade, 'ok');
  assert.equal(check(deck).grade, 'no'); assert.match(check(deck).note, /객체 77/);
});

test('바닥의 부재와 크레인: 차체·받침이 트레일러와 겹치지 않게 세우고, 겹치면 안 된다고 한다', () => {
  assert.ok(L.boxGap({ x: 0, y: 0, turn: 0, L: 10, W: 2 }, { x: 0, y: 5, turn: 0, L: 4, W: 2 }) > 2.99);
  assert.ok(L.boxGap({ x: 0, y: 0, turn: 0, L: 10, W: 2 }, { x: 4, y: 3, turn: 45, L: 8, W: 1 }) < 0);
  const m = crane('mobile-200'), ground = L.groundOf(site(140), 1.1), job = { load: 20, gear: 2, size: [30, 1.1, 2], sling: 8, pick: { at: [0, 0, 1.5], turn: 0 }, place: { at: [0, 18, 6], turn: 0 } };
  const over = { ...job, machine: m.id, stands: [{ at: [0, 9, 0], turn: -90, length: 5 }] }, near = byKey(L.checkLift(m, over, ground, limits, () => '')).near;
  assert.equal(near.grade, 'no'); assert.equal(near.value, '간섭'); assert.match(near.note, /차체·아웃트리거/);
  assert.ok(L.yardGap(m, job, 0, 9, 0).gap > L.yardGap(m, job, 0, 9, -90).gap);
});

test('작업계획서: 평면도·입면도·검토표가 들어가고, 글은 안전하게 적는다', () => {
  const m = crane('mobile-100'), map = site(120, [[-20, 13, 20, 15, 8, 5]]), ground = L.groundOf(map, task.size[1]), plan = { ...one(m.id), lines: [{ a: [30, -20, 10], b: [30, 20, 10], kv: 22.9 }] }, { checks, routes } = L.checkLift(m, plan, ground, limits, (id) => `부재 ${id}`);
  const data = { site: '시험 <현장>', title: 'G1 "양중"', day: '2027-01-05', member: 'G1', depth: 1.2, rise: 0, weightHow: '직접 입력', crane: m, plan, limits, checks, routes, map, planPic: null, sidePic: null, view: null, memo: '<script>1</script>', model: '모델', credit: '출처', author: '' }, html = Sheet.sheetHtml(data);
  assert.equal((html.match(/<section class="page">/g) ?? []).length, 2); assert.equal((html.match(/<svg /g) ?? []).length, 2);
  assert.match(html, /시험 &lt;현장&gt;/); assert.match(html, /2027년 1월 5일/); assert.ok(!html.includes('<script>')); assert.ok(!/NaN|undefined|Infinity/.test(html), html.match(/.{40}(NaN|undefined|Infinity).{40}/)?.[0]);
  assert.match(html, /감전/); assert.match(html, /작업반경 R=/); assert.match(html, /중량물 취급 작업계획서/); for (const risk of ['추락', '낙하', '전도', '협착', '붕괴']) assert.ok(html.includes(`<li>${risk} — `), risk);
  // 왜 그 판정인지 1쪽에도 — 가장 나쁜 항목과 나머지 수.
  assert.equal(L.reason([{ key: 'load', grade: 'ok', value: '64 %' }]), '');
  assert.equal(L.reason([{ key: 'load', grade: 'warn', value: '92 %', who: 2 }, { key: 'level', grade: 'no', value: '1.2 m', who: 1 }, { key: 'pair', grade: 'no', value: '겹침' }]), '아웃트리거부 지반 고저차(1호기) 1.2 m 외 1건');
  assert.match(Sheet.sheetHtml({ ...data, checks: checks.map((c) => (c.key === 'level' ? { ...c, grade: 'warn', value: '0.42 m' } : c)) }), /주의<\/span> <small>아웃트리거부 지반 고저차 0\.42 m<\/small>/);
  const out = Math.max(...routes[0].frames.map((f) => f.radius)); near(Sheet.clearRadius(plan, routes[0]), out + Math.hypot(10, 1.5) / 2 + 1, 1e-9);
});

test('입면도: 두 대면 뒤에 선 크레인의 붐 끝까지 그림에 들어온다', () => {
  // 2호는 멀리서 붐을 눕히고(무거운 쪽), 1호는 가까이서 붐을 세운다 — 1호의 붐 끝이 더 높다.
  const m = crane('mobile-250'), map = site(140, piers), plan = { ...girder, machine: m.id, stands: [{ at: [13, -3, 0], turn: 0, length: 2 }, { at: [-13, -9, 0], turn: 0, length: 2 }] };
  const { routes } = L.checkLift(m, plan, L.groundOf(map, 1.1), limits, () => ''), tips = routes.map((r, i) => R.headAt(m, plan.stands[i].length, r.angles.at(-1)).height), f = Sheet.sideFrame({ crane: m, plan, routes, map }, 1, ...Sheet.SIDE_MM);
  assert.ok(tips[0] > tips[1] + 1, `${tips}`); assert.ok(f.bottom + f.size[1] > Math.max(...tips) + 2, `${f.bottom + f.size[1]} · ${tips}`);
});

test('넣은 하중표: 붐 길이는 표대로, 모양은 가장 가까운 길이로', () => {
  const m = crane('mobile-100'), own = C.withChart(m, '협력사 장비', [{ length: 12, radii: [3, 5], loads: [90, 60] }, { length: 30, radii: [6, 10], loads: [40, 25] }]);
  assert.deepEqual(own.boom.lengths, [12, 30]); assert.deepEqual(own.boom.draw, [0, 5]);
  near(own.boom.head[1][0], m.boom.head[5][0] + 30 - m.boom.lengths[5], 1e-9);
  assert.equal(C.ratedAt(own.chart.columns[1], 9), 25);
  assert.ok(own.bodies.filter((b) => b.slide).every((b) => b.slide.length === 2));
});

// ── 장비 기준(D59): 크레인을 고정하고 부재를 차례로 ──────────────────────────────────────────────────────────────
/** 거더 `n` 본(30 m · 76 t)을 y = 6, 8, 10 … 에 나란히, 교각 위(12 m)로. */
const row = (n, more = {}) => Array.from({ length: n }, (_, i) => ({ ...girder, ...more, place: { at: [0, 6 + i * 2, 12], turn: 0 } }));
const wide = [[-15.5, 3, -13.5, 14, 12, 4], [13.5, 3, 15.5, 14, 12, 4]];
/** 상자 하나의 윗면 세모꼴 — 거치된 모습. */
const lid = (j) => { const [l, w, h] = j.size, c = Math.cos((j.place.turn * Math.PI) / 180), s = Math.sin((j.place.turn * Math.PI) / 180), at = (u, v) => [j.place.at[0] + u * c - v * s, j.place.at[1] + u * s + v * c, j.place.at[2] + h], q = [at(-l / 2, -w / 2), at(l / 2, -w / 2), at(l / 2, w / 2), at(-l / 2, w / 2)]; return [q[0], q[1], q[2], q[0], q[2], q[3]].flat(); };
const siteFor = (map, jobs) => F.siteOf(map, jobs.map((j, i) => ({ width: j.size[1], placed: F.placedOf(100 + i, lid(j), map) })));
const cranesAt = [{ at: [23, -3, 0], turn: 0, length: 2 }, { at: [-23, -3, 0], turn: 180, length: 2 }];

test('장비 기준: 앞 순서의 부재는 거치된 것으로 보고 검토하고, 지도는 원래대로 남는다', () => {
  const m = crane('mobile-400'), map = site(140, wide), before = [map.z.slice(), map.id.slice()], jobs = row(3), at = siteFor(map, jobs), plans = jobs.map((j) => ({ ...j, machine: m.id, stands: cranesAt })), got = at.review(m, plans, limits, (id) => `부재 ${id}`);
  assert.equal(got.length, 3);
  assert.deepEqual(map.z, before[0]); assert.deepEqual(map.id, before[1]);
  // 통째로 다시 만든 지도와 같은 결과.
  for (let k = 0; k < 3; k++) {
    const whole = F.mapWith(map, jobs.slice(0, k).map((j, i) => F.placedOf(100 + i, lid(j), map))), one = L.checkLift(m, plans[k], L.groundOf(whole, girder.size[1]), limits, (id) => `부재 ${id}`);
    assert.deepEqual(got[k].checks.map((c) => [c.key, c.grade, c.value]), one.checks.map((c) => [c.key, c.grade, c.value]), `${k + 1}번`);
    assert.deepEqual(at.mapAt(k).z, whole.z);
  }
  // 첫 거더는 교각만 넘고, 셋째는 먼저 거치한 거더(윗면 13.9 m)를 넘는다. 넓힌 겹도 되돌아와 있어 다시 해도 같다.
  near(got[0].routes[0].travel, 13, 1e-3); near(got[2].routes[0].travel, 14.9, 1e-3);
  assert.deepEqual(at.review(m, plans, limits, () => '').map((r) => r.use), got.map((r) => r.use));
});

test('장비 기준: 위에 놓일 부재를 먼저 거치하면 순서를 바꾸라고 한다', () => {
  const m = crane('mobile-750'), map = site(140), low = { load: 20, gear: 2, size: [10, 2, 1], sling: 3, pick: { at: [0, -14, 1.5], turn: 0 }, place: { at: [0, 14, 0], turn: 0 } }, high = { ...low, size: [12, 4, 1], place: { at: [0, 14, 1], turn: 0 } };
  const plan = (j) => ({ ...j, machine: m.id, stands: [{ at: [-16, 0, 0], turn: 90, length: 2 }] }), run = (list) => siteFor(map, list).review(m, list.map(plan), limits, (id) => `부재 ${id}`).map((r) => byKey(r).cover);
  assert.deepEqual(run([low, high]).map((c) => c.grade), ['ok', 'ok']);
  const [first, second] = run([high, low]); assert.equal(first.grade, 'ok'); assert.equal(second.grade, 'no'); assert.match(second.note, /부재 100 — 먼저 거치한 부재입니다/);
  // 중량을 모르는 부재는 검토하지 않되, 거치된 것으로는 본다.
  const gap = siteFor(map, [high, low]).review(m, [null, plan(low)], limits, () => ''); assert.equal(gap[0], null); assert.equal(byKey(gap[1]).cover.grade, 'no');
});

test('장비 기준: 크레인은 먼저 거치한 부재보다 먼저 서 있었다 — 받침은 얹기 전 지반, 지반 가까운 거치 위치는 차체와의 간섭, 머리 위 부재는 카운터웨이트와 무관', () => {
  const m = crane('mobile-100'), map = site(120), side = Math.max(...L.groundRects(m, 0, 0, 0).map((r) => r.W / 2)), stands = [{ at: [0, 0, 0], turn: 0, length: 3 }], next = { ...task, pick: { at: [16, 4, 1.5], turn: 90 }, place: { at: [0, 16, 8], turn: 0 } };
  const run = (first, H = 0.8) => { const jobs = [{ load: 5, gear: 1, size: [6, 2, H], sling: 3, pick: { at: [16, -8, 1.5], turn: 90 }, place: first }, next], at = siteFor(map, jobs), r = at.review(m, jobs.map((j) => ({ ...j, machine: m.id, stands })), limits, (id) => `부재 ${id}`).map(byKey); return { r, over: F.mapWith(map, [F.placedOf(100, lid(jobs[0]), map)]) }; };
  // 뒤쪽 아웃트리거 위로 지나가게 먼저 거치한 부재(12 m 높이): 다음 부재를 검토할 때 그 윗면을 지반으로 읽지 않는다.
  const above = run({ at: [0, 1 - side, 12], turn: 0 });
  assert.ok(L.footing(m, 0, 0, 0, above.over).spread > 5 || L.blocked(m, 0, 0, 0, 0, above.over), '얹은 지도로 보면 받침·차체가 부재 위에 있다');
  for (const key of ['level', 'body', 'tail']) assert.equal(above.r[1][key].grade, 'ok', key);
  // 바로 옆 바닥에 놓는 부재: 놓을 때 차체·아웃트리거와 간섭 검토.
  const beside = run({ at: [0, -(side + 1.1), 0], turn: 0 });
  assert.equal(beside.r[0].near.grade, 'warn'); assert.match(beside.r[0].near.note, /^거치 위치, 차체·아웃트리거 기준/); assert.equal(beside.r[1].level.grade, 'ok');
  assert.equal(run({ at: [0, -side, 0], turn: 0 }).r[0].near.grade, 'no', '받침 자리에는 놓을 수 없다');
  const tall = run({ at: [0, -(side + 1.1), 0], turn: 0 }, 1.4).r[0].near; assert.equal(tall.grade, 'no', '1 m 보다 높으면 카운터웨이트가 도는 자리도 본다'); assert.match(tall.note, /카운터웨이트 기준/);
  // 카운터웨이트 높이까지 솟은 부재는 다음 선회에 걸린다.
  assert.equal(run({ at: [0, -((m.tail ?? 0) + 0.3), 1.5], turn: 0 }).r[1].tail.grade, 'no');
});

test('장비 기준: 2대면 1호기가 가까운 쪽 끝을 든다', () => {
  const job = row(1)[0], right = F.facing(job, cranesAt), left = F.facing(job, [...cranesAt].reverse());
  assert.equal(Math.round(right.place.turn), 0); assert.equal(Math.abs(Math.round(left.place.turn)), 180); assert.equal(Math.abs(Math.round(left.pick.turn)), 180);
  // 인양할 때 거꾸로 적힌 방향도 거치할 때와 이어 준다: 같은 크레인이 처음부터 끝까지 같은 끝.
  const odd = F.facing({ ...job, pick: { ...job.pick, turn: 176 } }, cranesAt), hooks = S.hooksOf(odd, 1);
  assert.ok(hooks.pick[0] > 10 && hooks.place[0] > 10, JSON.stringify(hooks));
  assert.equal(F.facing(task, cranesAt), task, '1대는 그대로');
});

test('장비 기준: 붐 길이는 모든 부재에 맞는 가장 짧은 것, 멀어지면 늘린다', () => {
  const m = crane('mobile-400'), map = site(140, wide), jobs = row(3), at = siteFor(map, jobs), fit = (y) => { const stands = cranesAt.map((s) => ({ ...s, at: [s.at[0], y, 0] })), run = (lengths) => at.review(m, jobs.map((j) => ({ ...j, machine: m.id, stands: stands.map((s, i) => ({ ...s, length: lengths[i] })) })), limits, () => ''), got = F.fitLengths(m, jobs, stands, limits, run); return { got, run, r: run(got) }; };
  const close = fit(-3), back = fit(-8), far = fit(-34);
  assert.equal(F.overall(close.r), 'ok'); assert.notEqual(F.overall(close.run(close.got.map((v) => v - 1))), 'ok', '더 짧으면 안 된다');
  assert.ok(back.got[0] > close.got[0]); assert.notEqual(F.overall(back.r), 'no'); assert.equal(F.overall(back.run(close.got)), 'no', '짧은 붐 그대로였다면 부적합');
  // 어느 길이로도 안 되는 부재(저 멀리)가 섞여도 나머지의 붐 길이는 그대로다.
  const mixed = [...jobs, { ...jobs[0], place: { at: [40, 6, 12], turn: 0 } }], at4 = siteFor(map, mixed), run4 = (l) => at4.review(m, mixed.map((j) => ({ ...j, machine: m.id, stands: cranesAt.map((s, i) => ({ ...s, length: l[i] })) })), limits, () => '');
  assert.deepEqual(F.fitLengths(m, mixed, cranesAt, limits, run4), close.got);
  // 어느 길이로도 풀리지 않는 부적합(설치부 지장물)이 있어도, 양정이 모자란 짧은 길이를 고르지는 않는다.
  const bumpy = site(140, [...wide, [20, -4, 26, -2, 3, 9]]), at5 = siteFor(bumpy, jobs), run5 = (l) => at5.review(m, jobs.map((j) => ({ ...j, machine: m.id, stands: cranesAt.map((s, i) => ({ ...s, length: l[i] })) })), limits, () => ''), pick5 = run5(F.fitLengths(m, jobs, cranesAt, limits, run5));
  for (const r of pick5) { const k = byKey(r); assert.equal(k.body.grade, 'no'); assert.notEqual(k.room.grade, 'no'); assert.notEqual(k.load.grade, 'no'); }
  // 다 되는 길이가 없는 먼 자리에서도 무언가는 고른다(그 까닭은 검토가 말한다).
  assert.equal(far.got.length, 2); assert.equal(F.overall(far.r), 'no');
});

test('장비 기준: 인양 위치는 크레인 가까운 평탄한 지반 — 검토를 통과하는 곳', () => {
  const m = crane('mobile-400'), map = site(140, wide), [job] = row(1), at = siteFor(map, [job]), plan = (y) => ({ ...F.facing({ ...job, pick: { at: [y.at[0], y.at[1], y.at[2] + 1.55], turn: y.turn } }, cranesAt), machine: m.id, stands: cranesAt });
  const spot = F.yardBy(map, m, cranesAt, job, 1.55, limits, (y) => F.overall(at.review(m, [plan(y)], limits, () => '')) === 'ok');
  assert.ok(spot && spot.at[1] < 0 && spot.at[1] > -25 && Math.abs(spot.at[2]) < 0.01, JSON.stringify(spot));
  assert.equal(F.overall(at.review(m, [plan(spot)], limits, () => '')), 'ok');
  assert.equal(F.yardBy(site(20), m, [{ at: [0, 0, 0], turn: 0, length: 2 }], { ...job, arm: undefined }, 1.55, limits), null, '놓을 데가 없다');
  // 못 드는 크레인이어도 자리는 정한다 — 얼마나 모자란지는 검토가 말한다.
  const small = crane('mobile-100'), one1 = [{ at: [23, -3, 0], turn: 0, length: 2 }], weak = F.yardBy(map, small, one1, { ...job, arm: undefined }, 1.55, limits), said = at.review(small, [{ ...job, arm: undefined, pick: { at: [weak.at[0], weak.at[1], 1.55], turn: weak.turn }, machine: small.id, stands: one1 }], limits, () => '')[0];
  assert.equal(byKey(said).load.grade, 'no'); assert.equal(byKey(said).near.grade, 'ok');
});

test('장비 기준: 같은 위치에서 기종 비교 · 모든 부재를 인양할 위치 · 가장 불리한 부재', async () => {
  const map = site(140, wide), jobs = row(3), at = siteFor(map, jobs), use = (id) => F.rateAt(crane(id), jobs, cranesAt, limits);
  assert.ok(use('mobile-50').use > 1); assert.equal(use('mobile-50').why, 'load'); assert.ok(use('mobile-400').use < 0.8 && use('mobile-400').why === null); assert.ok(use('mobile-750').use < use('mobile-400').use);
  const m = crane('mobile-400'), ok = H.drivable(map, [[0, -14]]), run = (stands) => at.review(m, jobs.map((j) => ({ ...F.facing(j, stands), machine: m.id, stands })), limits, () => '');
  const f = await S.suggest(m, jobs, at.grounds, ok, limits, { check: (best) => F.faults(run(best)) });
  assert.ok(f.best, `${f.why}`); assert.equal(F.overall(run(f.best)), 'ok');
  const all = run(f.best), most = F.governing(all); assert.equal(all[most].use, Math.max(...all.map((r) => r.use)));
  assert.equal(F.governing([null, { checks: [{ key: 'load', grade: 'ok' }], routes: [], use: 0.7 }, { checks: [{ key: 'level', grade: 'warn' }], routes: [], use: 0.2 }]), 2); assert.equal(F.overall([null]), null);
  // 1대로도: 셋을 한 자리에서 — 교량 아래처럼 먼저 거치한 부재에 막히는 자리는 고르지 않는다.
  const big = crane('mobile-750'), single = row(3, { arm: undefined, sling: 6, load: 28 }), s1 = siteFor(map, single), look = (stands) => s1.review(big, single.map((j) => ({ ...j, machine: big.id, stands })), limits, () => ''), one1 = await S.suggest(big, single, s1.grounds, ok, limits, { check: (best) => F.faults(look(best)) });
  assert.ok(one1.best, `${one1.why}`); assert.notEqual(F.overall(look(one1.best)), 'no');
  const heavy = row(3, { arm: undefined, sling: 6, load: 50 }), s2 = siteFor(map, heavy), none = await S.suggest(big, heavy, s2.grounds, ok, limits, { check: (best) => F.faults(s2.review(big, heavy.map((j) => ({ ...j, machine: big.id, stands: best })), limits, () => '')) });
  assert.equal(none.best, null); assert.equal(none.why, 'order');
});

test('장비 기준: 처음 세우는 방향은 고른 쪽 · 재생은 부재 순서대로, 빈 훅으로 돌아와 다음 부재', () => {
  const m = crane('mobile-100'), map = site(60, [[3, -30, 30, 30, -0.7, 0]]); // 동쪽 절반이 0.7 m 낮다
  const f = L.footing(m, 0, 0, F.headingAt(m, 0, 0, map), map), worse = L.footing(m, 0, 0, 0, map); assert.ok(f.spread <= worse.spread);
  assert.equal(F.headingAt(m, 0, 0, site(60), 40), 40, '평탄하면 그대로');
  // 구조물 옆(45° 비스듬): 나란한 방향으로만 앉을 수 있다.
  const wall = site(60), big = crane('mobile-400'), half = Math.max(...L.groundRects(big, 0, 0, 0).map((r) => r.W / 2)) + 0.6; for (let j = 0; j < wall.h; j++) for (let i = 0; i < wall.w; i++) { const x = wall.x0 + (i + 0.5) * wall.cell, y = wall.y0 + (j + 0.5) * wall.cell; if ((x + y) / Math.SQRT2 > half) wall.z[j * wall.w + i] = 11; }
  const along = F.headingAt(big, 0, 0, wall, 0), at0 = (turn) => ({ at: [0, 0, 0], turn, length: 0 }); assert.equal(Math.abs(L.halfTurn(along - 135)), 0, `${along}`); assert.equal(F.sits(big, at0(along), wall), true); assert.equal(F.sits(big, at0(0), wall), false);
  for (const n of [1, 3]) for (let i = 0; i <= 20; i++) { const c = F.fromBar(i / 20, n); near(F.toBar(c, n), i / 20, 1e-9); assert.ok(c.k < n && c.t >= 0 && c.t <= 2); }
  assert.deepEqual(F.fromBar(1, 3), { k: 2, t: 1 }); assert.deepEqual(F.fromBar(0, 3), { k: 0, t: 0 });
  let c = { k: 0, t: 0 }; const seen = []; for (let i = 0; i < 400; i++) { c = F.advance(c, 3, 0.1, () => 10); seen.push(c.k * 10 + c.t); }
  assert.deepEqual(c, { k: 2, t: 1 }); assert.ok(seen.every((v, i) => !i || v >= seen[i - 1])); assert.ok(seen.some((v) => v > 1.2 && v < 1.9), '복귀');
  assert.deepEqual(F.advance({ k: 0, t: 0 }, 1, 99, () => 10), { k: 0, t: 1 });
});

test('장비 기준: 작업계획서 — 가장 불리한 부재 기준의 1·2쪽과 부재별 인양 검토표, 저장한 계획은 순서대로', () => {
  const m = crane('mobile-400'), map = site(140, wide), jobs = row(3), at = siteFor(map, jobs), plans = jobs.map((j) => ({ ...F.facing(j, cranesAt), machine: m.id, stands: cranesAt })), rs = at.review(m, plans, limits, (id) => `부재 ${id}`), main = F.governing(rs);
  const lifts = [...plans.map((plan, k) => ({ name: `G${k + 1} <거더>`, load: 76, plan, routes: rs[k].routes, checks: rs[k].checks, use: rs[k].use })), { name: 'G4', load: 0, plan: null, routes: [], checks: null, use: null }];
  const base = { site: '현장', title: '거더 양중', day: null, member: lifts[main].name, depth: 1.9, rise: 0, weightHow: '직접 입력', crane: m, plan: plans[main], limits, checks: rs[main].checks, routes: rs[main].routes, map, planPic: null, sidePic: null, view: null, memo: '', model: '모델', credit: '출처', author: '' };
  const html = Sheet.sheetHtml({ ...base, lifts, main }), pages = html.match(/<section class="page">/g).length;
  assert.equal(pages, 3); assert.equal(Sheet.pagesOf(lifts), 3); assert.equal(Sheet.pagesOf(undefined), 2); assert.equal(Sheet.pagesOf(Array(23).fill(lifts[0])), 4);
  assert.ok(!/NaN|undefined|Infinity/.test(html), html.match(/.{40}(NaN|undefined|Infinity).{40}/)?.[0]); assert.ok(!html.includes('<거더>'));
  const table = html.slice(html.indexOf('<table class="lifts">')); assert.equal((table.match(/<tr/g) ?? []).length, 5, '머리 + 부재 넷'); assert.match(table, /부재 중량 미입력/);
  assert.match(html, new RegExp(`3개 중 가장 불리한|4개 중 가장 불리한 ${main + 1}번 부재`)); assert.match(html, /반복 — 크레인을 이동하지 않고/); assert.equal((html.match(/정격총하중 곡선 — /g) ?? []).length, 2);
  // 출입통제구역·평면도 범위는 가장 넓은 부재로.
  const wide_ = Math.max(...plans.map((p, k) => Sheet.clearRadius(p, rs[k].routes[0]))); assert.match(html, new RegExp(`반경 ${Math.max(...plans.flatMap((p, k) => rs[k].routes.map((r) => Sheet.clearRadius(p, r)))).toFixed(1)} m, 적색`));
  const f = Sheet.planFrame({ crane: m, plan: plans[main], routes: rs[main].routes, lifts, main }, 166, 150); assert.ok(f.size[0] >= 46 + 2 * wide_);
  // 부재 기준은 예전 그대로 두 쪽.
  assert.equal(Sheet.sheetHtml(base).match(/<section class="page">/g).length, 2);
  const Plans = compile('src/lib/equip/plans.ts', { '../supabase': {} }), member = { guids: ['a'], name: 'G2' }, old = { member, job: { load: 76, size: [30, 1, 2], place: jobs[1].place }, weightHow: '직접 입력' };
  assert.deepEqual(Plans.liftsOf(old), [{ guids: ['a'], name: 'G2', load: 76, how: '직접 입력', size: [30, 1, 2], place: jobs[1].place }]);
  assert.deepEqual(Plans.liftsOf({ ...old, way: 'crane', lifts: [{ guids: ['x'] }, { guids: ['a'] }] }).map((l) => l.guids[0]), ['x', 'a']);
});

// ── 상세 데이터가 다 온 뒤에만 잰다 ──────────────────────────────────────────────────────────────────────────────
test('타일 기다리기: 이 구역에 필요한 정밀도의 형상이 그려져 있을 때까지', () => {
  const { settled } = compile('src/viewer2/arrive.ts');
  const tile = (geometricError, { shown = false, state = shown ? 4 : 0, leaf = shown, seen = true, list = false, content = true, refine = 'REPLACE' } = {}, children = []) => ({ geometricError, refine, children, internal: { loadingState: state, hasContent: content, hasUnrenderableContent: list }, traversal: { visible: shown, isLeaf: leaf }, engineData: { boundingVolume: { intersectsFrustum: () => seen } } });
  const on = { shown: true }, ok = (t, most = 0.15) => settled(t, null, (e) => e <= most);
  assert.equal(ok(null), false, '목록이 아직 없다');
  // 거친 위 타일이 대신 그려져 있으면 아래 것이 이미 와 있어도 아직이다(하나라도 덜 오면 바꿔 그리지 않는다).
  assert.equal(ok(tile(8, {}, [tile(2, on, [tile(0.1, { state: 4 }), tile(0.1, { state: 3 })])])), false);
  assert.equal(ok(tile(8, {}, [tile(2, {}, [tile(0.1, on), tile(0.1, on)])])), true);
  assert.equal(ok(tile(8, {}, [tile(2, {}, [tile(0.1, on), tile(0.1, { leaf: true })])])), false, '빈자리가 있다');
  // 이 구역 밖의 것은 상관없다. 더 고운 단계가 없는 거친 타일은 그것이 가장 고운 것이다.
  assert.equal(ok(tile(8, {}, [tile(2, {}, [tile(0.1, on), tile(0.1, { seen: false })])])), true); assert.equal(ok(tile(8, {}, [tile(1, on)])), true); assert.equal(ok(tile(8, {}, [tile(1, on, [tile(0.1, { seen: false })])])), true);
  // 화면 쪽 카메라가 더 고운 것을 불러 구역 밖의 아래 타일로 바뀐 것은 기다리지 않고, 이 단계에서 그리려는데 아직 안 온 것은 기다린다.
  assert.equal(ok(tile(8, {}, [tile(0.1, { leaf: false, state: 4 }, [tile(0.02, { seen: false, shown: true })])])), true); assert.equal(ok(tile(8, {}, [tile(0.1, { leaf: true, state: 2 }, [tile(0.02, { seen: false })])])), false);
  // 거친 타일의 테두리만 걸치고 그 아래 것은 모두 구역 밖이면, 그릴 것이 없는 것이다.
  assert.equal(ok(tile(8, {}, [tile(2, { leaf: true, state: 4 }, [tile(0.1, { seen: false })])])), true);
  // 정밀도를 낮추면 위 단계로도 된다. 훑지 않은 아래 · 목록이 오지 않은 다른 타일셋은 모르는 것.
  assert.equal(ok(tile(8, {}, [tile(2, on, [tile(0.1)])]), 3), true); assert.equal(ok(tile(8, {}, [{ geometricError: 0.1 }])), false);
  assert.equal(ok(tile(8, {}, [tile(8, { list: true, state: 2 })])), false); assert.equal(ok(tile(8, {}, [tile(8, { list: true, state: 4 }, [tile(0.1, on)])])), true);
  // 함께 그리는 타일(ADD)은 자기와 아래가 모두 있어야 한다.
  assert.equal(ok(tile(8, { ...on, refine: 'ADD' }, [tile(0.1, on)])), true); assert.equal(ok(tile(8, { ...on, refine: 'ADD' }, [tile(0.1)])), false); assert.equal(ok(tile(8, { content: false, refine: 'ADD' }, [tile(0.1, on)])), true);
});

test('부재 규격: 원본의 상자와 다른 형상(거친 단계)은 쓰지 않는다', () => {
  const box = [10, 20, 5, 40, 21, 7.2], corners = [10, 20, 5, 40, 21, 7.2, 25, 20.4, 6];
  assert.equal(P.matches(corners, box, 0.05), true); assert.equal(P.matches(corners.map((v, i) => (i === 5 ? 8.2 : v)), box, 0.05), false); assert.equal(P.matches([], box, 0.05), false);
});
