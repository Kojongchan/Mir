#!/usr/bin/env node
/* global window, document, HTMLInputElement -- page.evaluate / waitForFunction 안의 콜백은 브라우저에서 돈다 */
// =====================================================================
// MIR_VDC — 배포 화면 자동 점검(스모크 테스트).
//
// 미리보기(또는 운영) 주소에 테스트 계정으로 들어가 주요 조작을 차례로 눌러 보고, 화면 상태가 맞는지 확인한다.
// 「고친 곳 말고 다른 곳이 같이 깨지는」 상태 꼬임(되돌리기 줄이 남음, 불러온 결과가 잘림 등)을 배포 전에 잡는 용도.
// 기본은 읽기만 한다(데이터를 바꾸지 않음). SMOKE_WRITES=1 이면 TEST 프로젝트에서 간섭↔이슈 상태 연동을 바꿔 보고 되돌린다.
//
//   SMOKE_BASE=https://…vercel.app node scripts/smoke-check.mjs
//
// 환경 변수:
//   SMOKE_BASE            점검할 주소(필수)
//   MIR_TEST_USERNAME     테스트 계정(필수) / MIR_TEST_PASSWORD
//   VERCEL_BYPASS_SECRET  미리보기 배포 보호 통과(있으면 *.vercel.app 요청에만 붙임)
//   SMOKE_PROJECT_NAME    점검할 프로젝트 이름(기본 「TEST 프로젝트」 — 실제 ID 는 저장소에 두지 않음)
//   SMOKE_OUT             결과·캡처 폴더(기본 ./smoke-out)
//   SMOKE_WRITES          '1' 이면 쓰기 점검(연동)까지
// 결과: <SMOKE_OUT>/report.md(표), results.json, 단계별 캡처 PNG. 실패가 하나라도 있으면 종료 코드 1.
// GitHub 자동 작업에서는 기록을 누구나 볼 수 있어(공개 저장소) 금액·비율을 가리고, 캡처는 실패했을 때만 잠가서(screens.sealed) 남긴다.
// =====================================================================
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hide, seal } from './smoke-seal.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('playwright-core')); }

const BASE = (process.env.SMOKE_BASE || '').replace(/\/$/, '');
const USER = process.env.MIR_TEST_USERNAME, PASS = process.env.MIR_TEST_PASSWORD;
const BYPASS = process.env.VERCEL_BYPASS_SECRET || '';
const PROJECT_NAME = process.env.SMOKE_PROJECT_NAME || 'TEST 프로젝트';
// 4D/5D 상태 분리 점검에 쓸 현장(4D/5D 대상이 있는 곳). 없으면 위 현장에서 화면만 확인.
const FOURD_PROJECT = process.env.SMOKE_4D_PROJECT || '';
const OUT = path.resolve(process.env.SMOKE_OUT || 'smoke-out');
const WRITES = process.env.SMOKE_WRITES === '1';
if (!BASE || !USER || !PASS) {
  console.error('SMOKE_BASE, MIR_TEST_USERNAME, MIR_TEST_PASSWORD 가 필요합니다.');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
const CI = !!process.env.GITHUB_ACTIONS;
const SHOTS = CI ? fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-')) : OUT;

const results = [];
let page, projectId = '', shotNo = 0;
const t0 = Date.now();

/** 한 점검: 실패해도 다음 점검은 계속(로그인·프로젝트 찾기만 예외). */
async function check(name, fn, { fatal = false } = {}) {
  const started = Date.now();
  let ok = false, detail, skipped = false, shot;
  try {
    const r = await fn();
    if (r && typeof r === 'object' && 'skip' in r) { skipped = true; detail = r.skip; }
    else { ok = true; detail = typeof r === 'string' ? r : ''; }
  } catch (e) {
    detail = (e instanceof Error ? e.message : String(e)).split('\n')[0].slice(0, 300);
  }
  try {
    shot = `${String(++shotNo).padStart(2, '0')}.png`;
    await page.screenshot({ path: path.join(SHOTS, shot) });
  } catch { shot = ''; }
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (CI && detail) detail = hide(detail);
  results.push({ name, ok, skipped, detail, secs, shot });
  console.log(`${skipped ? 'SKIP' : ok ? 'PASS' : 'FAIL'}  ${name} (${secs}s)${detail ? ' — ' + detail : ''}`);
  if (!ok && !skipped && fatal) await finish();
}

function expect(cond, msg) { if (!cond) throw new Error(msg); }
const sleep = (ms) => page.waitForTimeout(ms);
const toolbar = (label) => page.locator(`div[role="toolbar"][aria-label="${label}"]`);
const barButton = (text) => page.locator('.threed-test__bar button, .threed-test__bar summary, .view-tools button, .view-tools summary').filter({ hasText: new RegExp(`^\\s*${text}\\s*$`) }).first();
// 새 배치(D55 — 시험 메뉴 현장의 PC): 왼쪽 떠 있는 단추로 창을 열고, 부재를 고르면 오른쪽에 부재 창이 뜬다. 예전 배치의 현장도 같은 점검을 쓴다.
const isSlim = async () => (await page.locator('.threed-test--slim').count()) > 0;
const rail = (label) => page.locator('.view-rail button', { hasText: label });
/** 모델 트리 창을 연다(새 배치는 닫힌 채 시작한다). */
const openTree = async () => {
  await page.locator('.view-rail, .threed-test__panel--left').first().waitFor({ timeout: 240000 });
  if ((await isSlim()) && (await rail('트리').getAttribute('aria-pressed')) !== 'true') await rail('트리').click();
  await page.locator('.threed-test__panel--left').waitFor({ timeout: 30000 });
};
const setsTab = async () => ((await isSlim()) ? rail('선택세트') : page.locator('.model-tree__mode button', { hasText: '선택세트' }));
const treeTab = async () => ((await isSlim()) ? rail('트리') : page.locator('.model-tree__mode button', { hasText: '구조물별' }));
const clearSelection = async () => ((await isSlim()) ? page.locator('.member-panel button[aria-label="선택 해제"]') : toolbar('선택·표시').locator('button', { hasText: /^해제$/ })).click();
/** 4D/5D 를 보기로: 준비가 끝난 대상은 처음부터 보기라 단추가 없을 수 있다(새 배치). */
const to4dView = async () => {
  await page.locator('.sim-setup__mode').waitFor({ timeout: 60000 });
  await page.locator('select[aria-label="대상"]').waitFor({ timeout: 8000 }).catch(() => {});
  const view = page.locator('.sim-setup__mode button', { hasText: '보기' });
  if (await view.count()) await view.click();
};

async function finish() {
  const failed = results.filter((r) => !r.ok && !r.skipped).length;
  const lines = [
    `## 배포 화면 자동 점검 — ${failed ? `❌ 실패 ${failed}건` : '✅ 모두 통과'}`,
    '',
    `대상: ${BASE} · 프로젝트: ${PROJECT_NAME} · 쓰기 점검: ${WRITES ? '함' : '안 함'} · 걸린 시간 ${((Date.now() - t0) / 1000).toFixed(0)}초`,
    '',
    '| 결과 | 점검 | 시간 | 내용 | 캡처 |',
    '|---|---|---|---|---|',
    ...results.map((r) => `| ${r.skipped ? '⏭ 건너뜀' : r.ok ? '✅' : '❌'} | ${r.name} | ${r.secs}s | ${(r.detail || '').replace(/\|/g, '/')} | ${r.shot} |`),
  ];
  fs.writeFileSync(path.join(OUT, 'report.md'), lines.join('\n') + '\n');
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ base: BASE, results }, null, 2));
  if (CI && failed && BYPASS) {
    const files = Object.fromEntries(fs.readdirSync(SHOTS).map((n) => [n, fs.readFileSync(path.join(SHOTS, n))]));
    fs.writeFileSync(path.join(OUT, 'screens.sealed'), seal(files, BYPASS));
  }
  console.log(`\n${failed ? `실패 ${failed}건` : '모두 통과'} — ${path.join(OUT, 'report.md')}`);
  try { await page?.context().browser()?.close(); } catch { /* closing */ }
  process.exit(failed ? 1 : 0);
}

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, locale: 'ko-KR' });
if (BYPASS) {
  // 배포 보호 통과 머리글은 vercel.app 주소에만(다른 곳으로 새지 않게).
  await ctx.route(/^https:\/\/[^/]*\.vercel\.app\//, (r) => r.continue({ headers: { ...r.request().headers(), 'x-vercel-protection-bypass': BYPASS } }));
}
page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message.slice(0, 200)));
const gotoRetry = async (url) => {
  let last;
  for (let i = 0; i < 4; i++) {
    try { await page.goto(url, { timeout: 60000 }); return; } catch (e) { last = e; await sleep(3000); }
  }
  throw last;
};

// ── 1. 로그인·프로젝트 ───────────────────────────────────────────────
await check('로그인', async () => {
  await gotoRetry(`${BASE}/login`);
  await page.locator('input').first().waitFor({ timeout: 60000 });
  await page.locator('input').nth(0).fill(USER);
  await page.locator('input').nth(1).fill(PASS);
  await page.locator('button[type=submit]').click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 60000 });
}, { fatal: true });

await check(`프로젝트 찾기(${PROJECT_NAME})`, async () => {
  if (!/\/project\//.test(page.url())) {
    await page.locator('.project-item', { hasText: PROJECT_NAME }).first().click({ timeout: 60000 });
  }
  await page.waitForURL(/\/project\/[0-9a-f-]{36}/, { timeout: 60000 });
  projectId = page.url().match(/\/project\/([0-9a-f-]{36})/)[1];
  return '찾음';
}, { fatal: true });
const P = () => `${BASE}/project/${projectId}`;

// ── 2. 협업·이슈 ─────────────────────────────────────────────────────
await check('이슈 목록·상태 필터', async () => {
  await gotoRetry(`${P()}/issues`);
  const filter = page.locator('select[aria-label="상태 필터"]');
  await filter.waitFor({ timeout: 60000 });
  // 목록이 다 들어올 때까지(「상태: 전체 (N)」의 N 이 0 이 아니게 — 이슈가 없는 프로젝트면 20초 뒤 그대로).
  await page.waitForFunction(() => {
    const t = document.querySelector('select[aria-label="상태 필터"]')?.options[0]?.textContent || '';
    return !/\(0\)/.test(t) && document.querySelectorAll('tr button.cde-link').length > 0;
  }, null, { timeout: 20000 }).catch(() => {});
  const opts = await filter.evaluate((e) => [...e.options].map((o) => o.textContent));
  expect(opts.length >= 6, `상태 필터 선택지가 ${opts.length}개`);
  expect(!opts.some((o) => /종료 \([^)]*·완료\)/.test(o)), '종료 설명에 간섭 「완료」가 붙음');
  return `선택지 ${opts.length}개`;
});

await check('간섭 이슈 상태 선택지(6단계)', async () => {
  // 간섭에서 만든 이슈(제목 「간섭」)의 상태 선택지는 신규·검토중·검토완료·수정중·완료·보류.
  const row = page.locator('tr:has(> td.cde-fname)', { hasText: '간섭' }).filter({ has: page.locator('select') }).first();
  if (!(await row.count())) return { skip: '간섭 이슈가 없음' };
  const labels = await row.locator('select').first().evaluate((e) => [...e.options].map((o) => o.textContent.trim()));
  expect(JSON.stringify(labels) === JSON.stringify(['신규', '검토중', '검토완료', '수정중', '완료', '보류']), `선택지: ${labels.join('/')}`);
  return labels.join('/');
});

let clashLinkUrl = '';
await check('간섭 이슈 상세: 연결된 간섭 결과 표시', async () => {
  // 목록의 이슈 줄만(펼친 상세 줄도 「간섭」 글자를 가져 순서가 밀리지 않게).
  const rows = page.locator('tr:has(> td.cde-fname)', { hasText: '간섭' });
  const n = Math.min(await rows.count(), 8);
  for (let i = 0; i < n; i++) {
    await rows.nth(i).locator('button.cde-link').first().click();
    const note = page.getByText(/간섭 결과 「/).first();
    // 간섭 결과는 펼친 뒤 따로 불러와 늦게 뜬다 — 기다린다.
    if (await note.waitFor({ state: 'visible', timeout: 8000 }).then(() => true, () => false)) {
      const btn = page.getByRole('button', { name: /위치 보기 \(간섭 뷰\)/ }).first();
      await btn.click();
      await page.waitForURL(/\/clash\?/, { timeout: 30000 });
      clashLinkUrl = page.url();
      return (await note.textContent().catch(() => '')) || '표시됨';
    }
    await rows.nth(i).locator('button.cde-link').first().click(); // 다시 접기
  }
  return { skip: '저장 결과와 연결된 간섭 이슈가 없음' };
});

await check('이슈 → 간섭 항목 열기', async () => {
  if (!clashLinkUrl) return { skip: '앞 단계에서 링크를 찾지 못함' };
  await page.locator('.mir-clash').waitFor({ timeout: 180000 });
  await page.waitForFunction(() => /이슈의 간섭 결과|찾지 못했습니다/.test(document.querySelector('.mir-clash__status')?.textContent || ''), null, { timeout: 180000 });
  const status = await page.locator('.mir-clash__status').innerText();
  expect(/이슈의 간섭 결과/.test(status), status);
  expect(await page.locator('.mir-clash__item.is-active').count() === 1, '선택된 항목이 없음');
  expect(await page.locator('div[role="toolbar"][aria-label="간섭 보기"]').count() === 1, '간섭 보기 줄이 없음');
  return status;
});

// ── 3. 간섭검토 창 ───────────────────────────────────────────────────
await check('간섭 창: 기본값·도움말', async () => {
  await gotoRetry(`${P()}/clash`);
  await page.locator('.mir-clash').waitFor({ timeout: 180000 });
  expect(await page.locator('.mir-clash__check input').isChecked(), '「같은 파일끼리 제외」 기본 꺼짐');
  const tips = page.locator('.mir-clash .help-tip');
  expect((await tips.count()) >= 6, `도움말 ${await tips.count()}개`);
  await tips.nth(2).hover();
  await page.locator('.help-tip__pop').waitFor({ timeout: 5000 });
  const before = await page.locator('.mir-clash__check input').isChecked();
  await page.locator('.mir-clash__check .help-tip').click();
  expect(before === (await page.locator('.mir-clash__check input').isChecked()), '도움말을 누르니 체크가 바뀜');
  await page.mouse.move(5, 5);
  return `도움말 ${await tips.count()}개`;
});

await check('간섭 창: 선택세트를 대상 A·B 로', async () => {
  const picks = page.locator('.mir-clash__set');
  await page.waitForFunction(() => document.querySelector('.mir-clash__set'), null, { timeout: 20000 }).catch(() => {});
  if (!(await picks.count())) return { skip: '선택세트가 꺼진 현장이거나 저장된 세트가 없음' };
  const names = await picks.first().locator('option').allInnerTexts();
  if (names.length < 3) return { skip: '저장된 세트가 2개 미만' };
  for (const [side, i] of [[0, 1], [1, 2]]) {
    await picks.nth(side).selectOption({ index: i });
    const want = names[i].replace(/ \([\d,]+개\)$/, '');
    await page.waitForFunction(([s, w]) => document.querySelectorAll('.mir-clash__side-h')[s]?.textContent.includes(w), [side, want], { timeout: 120000 });
  }
  const heads = (await page.locator('.mir-clash__side-h').allInnerTexts()).map(t => t.split('\n')[0].trim());
  for (const side of [0, 1]) await picks.nth(side).selectOption({ index: 0 }); // 다음 점검은 고르지 않은 상태에서
  expect(!/대상 A ·/.test(await page.locator('.mir-clash__side-h').first().innerText()), '고르기를 비웠는데 대상 A 가 남음');
  return heads.join(' ↔ ');
});

await check('간섭 창: 저장 결과 전부 불러오기(1,000건 넘음)', async () => {
  const sel = page.locator('select[aria-label="저장된 결과 불러오기"]');
  const values = await sel.evaluate((e) => [...e.options].map((o) => o.value).filter(Boolean));
  if (!values.length) return { skip: '저장된 결과가 없음' };
  // 가장 큰 결과를 찾을 수 없으니 몇 개를 차례로 불러 1,000건 넘는 것이 있으면 정확히 넘는지 본다(잘리면 정확히 1,000).
  let biggest = 0;
  for (const v of values.slice(0, 4)) {
    await sel.selectOption(v);
    await page.waitForFunction(() => /불러옴|불러오기 실패/.test(document.querySelector('.mir-clash__status')?.textContent || ''), null, { timeout: 120000 });
    const st = await page.locator('.mir-clash__status').innerText();
    expect(!/실패/.test(st), st);
    const n = Number((st.match(/불러옴 ([\d,]+)건/) || [])[1]?.replace(/,/g, '') || 0);
    expect(n !== 1000, '정확히 1,000건 — 잘린 것으로 보임');
    biggest = Math.max(biggest, n);
  }
  expect(await page.locator('.mir-clash button', { hasText: /^간섭깊이 재계산$/ }).count() === 1, '「간섭깊이 재계산」 버튼이 없음');
  return `최대 ${biggest.toLocaleString()}건`;
});

await check('간섭 창: 이전 결과와 비교(신규·잔존·해결됨)', async () => {
  const cmp = page.locator('select[aria-label="이전 결과와 비교"]');
  if (!(await cmp.count())) return { skip: '저장된 결과가 하나뿐' };
  await cmp.selectOption({ index: 1 });
  await page.waitForFunction(() => /비교:|비교 실패/.test(document.querySelector('.mir-clash__status')?.textContent || ''), null, { timeout: 120000 });
  const st = await page.locator('.mir-clash__status').innerText();
  expect(/비교:/.test(st), st);
  expect(await page.locator('.mir-clash__cmp button', { hasText: '비교 보고서' }).count() === 1, '비교 보고서 버튼 없음');
  await cmp.selectOption({ index: 0 });
  return st.replace(/^비교:\s*/, '');
});

await check('간섭 창: 보기 4가지·표시 해제', async () => {
  const head = page.locator('.mir-clash__item-h').first();
  if (!(await head.count())) return { skip: '결과가 없음' };
  await head.click();
  const bar = page.locator('div[role="toolbar"][aria-label="간섭 보기"]');
  await bar.waitFor({ timeout: 30000 });
  for (const m of ['전체 표시', '반투명', '투명', '간섭 객체만']) {
    const b = bar.locator('button', { hasText: new RegExp(`^${m}$`) });
    await b.click();
    expect((await b.getAttribute('aria-pressed')) === 'true', `${m} 가 켜지지 않음`);
  }
  await bar.locator('button', { hasText: '표시 해제' }).click();
  await sleep(500);
  expect((await bar.count()) === 0, '표시 해제 뒤에도 보기 줄이 남음');
  return '전체 표시·반투명·투명·간섭 객체만';
});

// ── 4. 통합모델(3D) ──────────────────────────────────────────────────
await check('통합모델 열기(모델 트리)', async () => {
  await page.evaluate(() => { try { localStorage.setItem('mir.viewer2.stats', '1'); } catch { /* private */ } });
  const t = Date.now();
  await gotoRetry(`${P()}/model`);
  await openTree();
  const treeSecs = ((Date.now() - t) / 1000).toFixed(1);
  await page.waitForFunction(() => /첫 화면/.test(document.querySelector('.threed-test2__stats')?.textContent || ''), null, { timeout: 120000 }).catch(() => {});
  const first = (await page.locator('.threed-test2__stats').innerText().catch(() => '')).match(/첫 화면 ([\d.]+s)/)?.[1] ?? '?';
  return `트리 ${treeSecs}s · 첫 화면(엔진) ${first}`;
});

await check('모델 트리: 구조물별 ↔ 파일별', async () => {
  const mode = page.locator('.model-tree__mode');
  if (!(await mode.count())) return '파일 순만(시험 메뉴가 꺼진 현장)';
  const first = page.locator('.model-tree__row .model-tree__name').first();
  const isFile = t => /\.(nwd|nwc|rvt|dwg|ifc|fbx)\b/i.test(t);
  await first.waitFor({ timeout: 120000 }); // 구조물 정보(속성)를 읽는 동안은 줄이 없다
  const top = (await first.innerText()).split('\n')[0];
  if (await page.locator('.model-tree__note').count()) return `구조물 속성이 없는 모델 — 파일 순으로 표시(${top})`;
  expect(!isFile(top), `구조물 순인데 첫 줄이 파일(${top})`);
  await mode.locator('button', { hasText: '파일별' }).click();
  await sleep(500);
  const file = (await first.innerText()).split('\n')[0];
  expect(isFile(file), `파일 순인데 첫 줄이 파일이 아님(${file})`);
  await mode.locator('button', { hasText: '구조물별' }).click();
  await sleep(500);
  expect((await first.innerText()).split('\n')[0] === top, '구조물 순으로 돌아오지 않음');
  return `구조물 ${await page.locator('.model-tree__row').count()}줄 ↔ 파일`;
});

await check('숨기기 → 다시 보이기: 되돌리기 줄 닫힘', async () => {
  const box = page.locator('.threed-test__panel--left input[type=checkbox]').nth(1);
  await box.uncheck();
  await sleep(800);
  expect((await toolbar('선택·표시').count()) === 1, '숨긴 뒤 「선택·표시」 줄이 없음');
  expect((await page.getByRole('button', { name: /실행 취소/ }).count()) === 1, '숨긴 뒤 실행 취소 버튼이 없음');
  await box.check();
  await sleep(800);
  expect((await toolbar('선택·표시').count()) === 0, '다시 켠 뒤에도 줄이 남음');
  return '숨김 → 줄 표시, 다시 켬 → 닫힘';
});

// 가장 큰 구조물(TEST 는 부재 11만여 개) 한 줄로 숨기기·보이기·고르기 — 화면이 멈추지 않아야 하고, 선택 줄이 오른쪽 창의 탭을 가리지 않아야 한다.
await check('구조물 통째로: 숨기기·보이기·고르기', async () => {
  if (!(await page.locator('.model-tree__mode').count())) return { skip: '구조물 순이 꺼진 현장' };
  if (await page.locator('.model-tree__note').count()) return { skip: '구조물 속성이 없는 모델' };
  const counts = await page.locator('.model-tree__row').evaluateAll(l => l.map(r => Number((r.querySelector('.model-tree__count')?.textContent ?? '0').replace(/,/g, ''))));
  const n = Math.max(...counts), row = page.locator('.model-tree__row').nth(counts.indexOf(n)), box = row.locator('input[type=checkbox]');
  const name = (await row.locator('.model-tree__name').evaluate(e => e.firstChild?.textContent ?? '')).trim();
  /** 누른 뒤 화면이 다시 그려질 때까지(ms). */
  const timed = async (act) => { const t = Date.now(); await act(); await page.evaluate(() => new Promise(r => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(r)))); return Date.now() - t; };
  const hide = await timed(() => box.uncheck());
  expect((await toolbar('선택·표시').count()) === 1, '숨긴 뒤 「선택·표시」 줄이 없음');
  const show = await timed(() => box.check());
  await toolbar('선택·표시').waitFor({ state: 'detached', timeout: 10000 });
  const pick = await timed(() => row.locator('.model-tree__name').click());
  await toolbar('선택·표시').waitFor({ timeout: 15000 });
  const bar = await toolbar('선택·표시').boundingBox();
  for (const label of ['오른쪽 창', '트리 순서']) {
    const tab = await page.locator(`[role="group"][aria-label="${label}"]`).first().boundingBox().catch(() => null);
    if (!tab) continue;
    const over = bar.x < tab.x + tab.width && tab.x < bar.x + bar.width && bar.y < tab.y + tab.height && tab.y < bar.y + bar.height;
    expect(!over, `선택 줄이 「${label}」 탭을 가림`);
  }
  const title = (await page.locator('.member-card__head strong').first().innerText({ timeout: 30000 }).catch(() => '')).trim();
  expect(!title || title.includes(name), `카드 제목(${title})이 고른 구조물(${name})이 아님`);
  await clearSelection();
  return `${name} ${n.toLocaleString()}개 — 숨기기 ${hide}ms · 보이기 ${show}ms · 고르기 ${pick}ms`;
});

// 저장 묶음(D50): 이름을 누르면 그 부재가 선택되고(저장할 때와 같은 수), 저장 칸은 열었다가 취소만 한다(쓰지 않음).
await check('선택세트: 이름으로 다시 선택', async () => {
  const tab = await setsTab();
  if (!(await tab.count())) return { skip: '저장 묶음이 꺼진 현장' };
  await tab.click();
  const rows = page.locator('.obj-sets__pick');
  await page.waitForFunction(() => document.querySelector('.obj-sets__pick, .obj-sets__empty'), null, { timeout: 20000 });
  if (!(await rows.count())) return { skip: '저장한 묶음이 없음' };
  const out = [];
  for (let i = 0; i < Math.min(2, await rows.count()); i++) {
    // 찾는 데 걸린 시간만 잰다(화면 확대는 점검 서버의 소프트웨어 그래픽이 느려 따로).
    const ms = await rows.nth(i).evaluate((b) => new Promise((done, fail) => { const t = performance.now(); b.click(); const stop = setTimeout(() => fail(new Error('90초 안에 못 찾음')), 90000);
      const tick = () => { if (!b.disabled && !/찾는 중/.test(b.textContent)) { clearTimeout(stop); done(Math.round(performance.now() - t)); } else setTimeout(tick, 20); }; setTimeout(tick, 20); }));
    const text = (await rows.nth(i).innerText()).replace(/\s*\n\s*/g, ' · '), n = Number((/([\d,]+)개/.exec(text)?.[1] ?? '0').replace(/,/g, ''));
    expect(n > 0, `부재를 찾지 못함: ${text} / ${(await page.locator('.obj-sets__note').allInnerTexts()).join(' ')}`);
    expect(!/저장할 때|못 찾음/.test(text), `저장할 때와 다름: ${text}`);
    const bar = await toolbar('선택·표시').innerText();
    expect(bar.replace(/,/g, '').includes(`선택 ${n}개`), `선택 줄이 묶음 수(${n})와 다름: ${bar.slice(0, 40)}`);
    out.push(`${text.slice(0, 60)} (${ms}ms)`);
  }
  await toolbar('선택·표시').locator('button', { hasText: '세트 저장' }).click();
  await page.locator('.obj-sets__new input').waitFor({ timeout: 5000 });
  await page.locator('.obj-sets__new button', { hasText: '취소' }).click();
  await clearSelection();
  await (await treeTab()).click();
  return out.join(' / ');
});

await check('측정: 종류·스냅·방향, 종료', async () => {
  await barButton('측정').click();
  const bar = toolbar('측정');
  await bar.waitFor({ timeout: 10000 });
  for (const k of ['각도', '면적', '거리']) {
    const b = bar.locator('button', { hasText: new RegExp(`^${k}$`) });
    await b.click();
    expect((await b.getAttribute('aria-pressed')) === 'true', `${k} 가 켜지지 않음`);
  }
  expect(await bar.locator('button', { hasText: /^스냅 (켬|끔)$/ }).count() === 1, '스냅 버튼 없음');
  for (const a of ['수평', '수직', '자유']) await bar.locator('button', { hasText: new RegExp(`^${a}$`) }).click();
  // 모델 가운데를 눌러 점 하나(맞지 않아도 됨 — 안내만 바뀜), 끝내기.
  const box = await page.locator('canvas').first().boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await sleep(1500);
  await bar.locator('button', { hasText: '종료' }).click();
  await sleep(500);
  expect((await toolbar('측정').count()) === 0, '끝내기 뒤에도 측정 줄이 남음');
  return '거리·각도·면적, 자유·수평·수직, 끝내기';
});

await check('단면: 평면 축·상자·손잡이, 끄기', async () => {
  await barButton('단면').click();
  const bar = toolbar('단면');
  await bar.waitFor({ timeout: 10000 });
  for (const a of ['X축', 'Y축', '높이']) {
    const b = bar.locator('button', { hasText: new RegExp(`^${a}$`) });
    await b.click();
    expect((await b.getAttribute('class'))?.includes('btn--primary'), `${a} 가 켜지지 않음`);
  }
  await bar.locator('button', { hasText: /^회전$/ }).click();
  await bar.locator('button', { hasText: /^상자/ }).click();
  await sleep(1000);
  expect(await bar.locator('button', { hasText: /^크기$/ }).count() === 1, '상자에 「크기」 손잡이가 없음');
  await bar.locator('button', { hasText: /^끄기$/ }).click();
  await sleep(500);
  expect((await toolbar('단면').count()) === 0, '끄기 뒤에도 단면 줄이 남음');
  expect(!((await barButton('단면').getAttribute('class')) || '').includes('btn--primary'), '끄기 뒤에도 단면 버튼이 켜져 있음');
  return '평면 X·Y·높이, 상자, 끄기';
});

await check('시점 창: 현장 공유 관측점 목록', async () => {
  await barButton('시점').click();
  const panel = page.locator('aside.mir-vp');
  await panel.waitFor({ timeout: 10000 });
  expect(await panel.locator('.mir-vp__shared').count() === 1, '「현장 공유」 표시가 없음(브라우저 저장판?)');
  await page.waitForFunction(() => !/불러오는 중/.test(document.querySelector('aside.mir-vp')?.textContent || ''), null, { timeout: 15000 });
  const n = await panel.locator('.mir-vp__list li').count();
  await panel.locator('button[aria-label="닫기"]').click();
  return `관측점 ${n}개`;
});

// ── 5. 쓰기 점검(선택): 간섭 ↔ 이슈 상태 연동, 끝에 원래대로 ─────────
if (WRITES) {
  await check('쓰기: 관측점 추가 → 목록 → 삭제', async () => {
    const name = `점검 ${Date.now().toString(36)}`;
    await page.goto(`${BASE}/project/${projectId}/model`);
    await barButton('시점').waitFor({ timeout: 180000 });
    await barButton('시점').click();
    const panel = page.locator('aside.mir-vp');
    await panel.locator('input[placeholder^="관측점 이름"]').fill(name);
    await panel.locator('button', { hasText: '현재 시점 추가' }).click();
    const row = panel.locator('.mir-vp__list li', { hasText: name });
    await row.waitFor({ timeout: 15000 });
    page.once('dialog', d => void d.accept());
    await row.locator(`button[aria-label="${name} 삭제"]`).click();
    await row.waitFor({ state: 'detached', timeout: 15000 });
    return `「${name}」 추가·삭제`;
  });

  await check('쓰기: 선택세트 저장 → 다시 선택 → 삭제', async () => {
    await gotoRetry(`${P()}/model`);
    await openTree();
    const tab = await setsTab();
    if (!(await tab.count())) return { skip: '저장 묶음이 꺼진 현장' };
    const names = page.locator('.obj-sets__pick'), NAME = '자동 점검 세트', mine = page.locator('.obj-sets li', { hasText: NAME });
    const idle = () => page.waitForFunction(() => !document.querySelector('.obj-sets li.is-busy') && ![...document.querySelectorAll('.obj-sets__pick, .obj-sets__new button[type=submit]')].some(x => /중…/.test(x.textContent)), null, { timeout: 90000 });
    const drop = async () => { await mine.first().getByRole('button', { name: /수정/ }).click(); await page.locator('.obj-sets__new button', { hasText: '삭제' }).click(); await page.locator('[role=dialog],[role=alertdialog]').getByRole('button', { name: '삭제', exact: true }).click(); await mine.first().waitFor({ state: 'detached', timeout: 20000 }); };
    const selected = async () => Number((/선택 ([\d,]+)개/.exec(await toolbar('선택·표시').innerText())?.[1] ?? '0').replace(/,/g, ''));
    const first = page.locator('.model-tree__row .model-tree__name').first();
    await first.waitFor({ timeout: 120000 });
    await tab.click(); await page.waitForFunction(() => document.querySelector('.obj-sets__pick, .obj-sets__empty'), null, { timeout: 20000 });
    if (await mine.count()) await drop(); // 지난 점검이 남긴 것
    await (await treeTab()).click();
    await first.click();
    await toolbar('선택·표시').waitFor({ timeout: 15000 });
    const n = await selected();
    await toolbar('선택·표시').locator('button', { hasText: '세트 저장' }).click();
    await page.locator('.obj-sets__new input').fill(NAME);
    await page.locator('.obj-sets__new button[type=submit]').click();
    await mine.first().waitFor({ timeout: 60000 }); await idle();
    await clearSelection();
    await names.filter({ hasText: NAME }).click(); await idle();
    await toolbar('선택·표시').waitFor({ timeout: 15000 });
    const again = await selected(), text = (await mine.first().innerText()).replace(/\s*\n\s*/g, ' · ');
    await drop();
    expect(n > 0 && again === n, `저장할 때 ${n}개, 다시 고르니 ${again}개 (${text})`);
    return `${n.toLocaleString()}개 저장 → 같은 수로 다시 고름 → 지움 (${text})`;
  });

  await check('쓰기: 이슈 상태 → 간섭 상태 연동(되돌림)', async () => {
    if (!clashLinkUrl) return { skip: '연결된 간섭 이슈가 없음' };
    await gotoRetry(`${P()}/issues`);
    const row = page.locator('tr:has(> td.cde-fname)', { hasText: '간섭' }).filter({ has: page.locator('select') }).first();
    const sel = row.locator('select').first();
    const original = await sel.inputValue();
    const target = original === 'fixing' ? 'reviewed' : 'fixing';
    await sel.selectOption(target);
    await sleep(4000);
    // 그 이슈의 간섭 항목: 상태가 같은 단계(수정중/검토완료)여야.
    await gotoRetry(clashLinkUrl);
    await page.waitForFunction(() => /이슈의 간섭 결과/.test(document.querySelector('.mir-clash__status')?.textContent || ''), null, { timeout: 180000 });
    const clashSel = page.locator('.mir-clash__item.is-active select');
    const got = await clashSel.inputValue();
    // 되돌림
    await gotoRetry(`${P()}/issues`);
    await page.locator('tr:has(> td.cde-fname)', { hasText: '간섭' }).filter({ has: page.locator('select') }).first().locator('select').first().selectOption(original);
    await sleep(4000);
    expect(got === target, `간섭 상태 ${got} (기대 ${target})`);
    return `${target} 로 바꿔 연동 확인 → ${original} 로 되돌림`;
  });
}

await check('4D/5D → 통합모델: 4D 상태가 넘어가지 않음', async () => {
  // 4D/5D 에서 기준일 중간 + 미시공 숨김 → 왼쪽 메뉴로(새로고침 없이) 통합모델 → 숨김 줄·4D 패널 없어야.
  if (FOURD_PROJECT) {
    await gotoRetry(`${BASE}/`);
    await page.locator('.project-item', { hasText: FOURD_PROJECT }).first().click();
    await page.waitForURL(/\/project\/[0-9a-f-]{36}/);
  } else await gotoRetry(P());
  await page.locator('nav.app-sidebar a', { hasText: '공정·공사비' }).click();
  await page.waitForURL(/\/4d5d/);
  let note = '4D/5D 화면 열림(대상 없음 — 화면 분리만 확인)';
  // 「보기」로: 대상 목록은 화면보다 늦게 온다(DB) — 잠깐 기다린다. 준비가 끝난 대상은 처음부터 보기로 열린다.
  await to4dView();
  const targets = page.locator('select[aria-label="대상"]:not([disabled])');
  await targets.waitFor({ timeout: FOURD_PROJECT ? 30000 : 8000 }).catch(() => {});
  if (await targets.count()) {
    await page.locator('section[aria-label="공정·공사비 패널"], .sim-time').first().waitFor({ timeout: 60000 });
    const slider = page.locator('input[aria-label="기준일"]');
    await page.waitForFunction(() => { const r = document.querySelector('input[aria-label="기준일"]'); return r && !r.disabled; }, null, { timeout: 300000 });
    if (await isSlim()) await barButton('더보기').click();
    const hide = page.locator('label', { hasText: '미시공 숨김' }).locator('input');
    if (!(await hide.isChecked())) await hide.check();
    if (await isSlim()) await barButton('더보기').click();
    await slider.evaluate(el => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String((Number(el.min) + Number(el.max)) / 2));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await sleep(3000);
    note = `4D 기준일 중간·미시공 숨김(${(await page.locator('.sim-dock__kpi, .sim-hud__rate').first().innerText()).split('·')[0].replace(/\s*\n\s*/g, ' ').trim()})`;
  }
  await page.locator('nav.app-sidebar a', { hasText: '통합모델' }).click();
  await page.waitForURL(/\/model/);
  await barButton('시점').waitFor({ timeout: 180000 });
  await sleep(5000);
  expect(await page.locator('section[aria-label="공정·공사비 패널"]').count() === 0, '통합모델에 4D/5D 패널이 남음');
  expect(await page.locator('button', { hasText: '실행 취소' }).count() === 0, '통합모델에 숨김(되돌리기 줄)이 남음');
  return `${note} → 통합모델: 패널·숨김 없음`;
});

await check('4D/5D 새 배치: 날짜 창·시간 막대·진행·지연 작업·교량 시공현황도 → 부재 창', async () => {
  await gotoRetry(`${P()}/4d5d`);
  await to4dView();
  await page.locator('.threed-test__canvas').waitFor({ timeout: 60000 });
  if (!(await isSlim())) return { skip: '예전 배치의 현장' };
  await page.locator('select[aria-label="대상"]:not([disabled])').waitFor({ timeout: 15000 }).catch(() => {});
  if (!(await page.locator('select[aria-label="대상"]:not([disabled])').count())) return { skip: '공정 대상이 없음' };
  await page.locator('.sim-hud').waitFor({ timeout: 120000 });
  expect(await page.locator('.portal-body[data-sidebar="collapsed"]').count() === 1, '3D 화면인데 옆 메뉴가 아이콘만으로 접히지 않음');
  for (const m of ['공정표 확대', '3D + 공정표']) {
    await page.locator('.view-tools button', { hasText: m }).click();
    await page.locator('.sim-panel').waitFor({ timeout: 10000 });
  }
  const now = Number(/(\d+)/.exec(await page.locator('.sim-chip', { hasText: '진행·지연' }).innerText())?.[1] ?? -1);
  await page.locator('.sim-dock__tab', { hasText: '공정표' }).click();
  await page.locator('.sim-chip', { hasText: '진행·지연' }).click();
  await sleep(500);
  const rows = await page.locator('.sgantt--view .sgantt__row').count();
  expect(now >= 0 && (now > 0 ? rows > 0 : rows === 0), `지금·늦은 작업 ${now}개인데 ${rows}줄`);
  await page.locator('button[aria-label="공정표 닫기"]').click();
  expect(await page.locator('.sim-panel').count() === 0, '닫은 뒤에도 공정표 창이 남음');
  const hud = (await page.locator('.sim-hud').innerText()).replace(/\s*\n\s*/g, ' ');
  const strip = page.locator('.sim-strip__box');
  if (!(await strip.count())) return '날짜 창·색 뜻 표시 · 다리 띠 없음(다리가 아닌 대상)';
  // 띠에서 칸 하나를 눌러 그 부재로 — 4D 연결을 찾을 때까지 기다린다.
  await page.waitForFunction(() => /[1-9]/.test([...document.querySelectorAll('.sim-hud__keys b')].map((b) => b.textContent).join('')) || document.querySelector('.sim-strip__cell.is-done'), null, { timeout: 60000 });
  await sleep(8000);
  const cell = await page.locator('.sim-strip__cell').nth(Math.floor((await page.locator('.sim-strip__cell').count()) / 2)).boundingBox();
  await page.mouse.click(cell.x + cell.width / 2, cell.y + cell.height / 2);
  await page.locator('.member-panel').waitFor({ timeout: 20000 });
  const title = (await page.locator('.member-panel .member-card__head strong').innerText()).trim();
  await clearSelection();
  expect(await page.locator('.member-panel').count() === 0, '해제한 뒤에도 부재 창이 남음');
  const only = barButton('대상 구조물만');
  await only.click();
  expect((await only.getAttribute('aria-pressed')) === 'true', '「대상 구조물만」이 켜지지 않음');
  await only.click();
  await barButton('대상 구조물 맞춤').click();
  expect((await only.getAttribute('aria-pressed')) === 'false', '「대상 구조물만」이 꺼지지 않음');
  return `날짜 창·색 뜻 표시(${(hud.match(/지연/) ?? ['지연 없음'])[0]}) · 띠에서 고름: ${title}`;
});

await check('공정·공사비: 산출서와 모델 수량 비교(읽기만)', async () => {
  // 수량분개를 저장한 대상이 있으면 물량 탭의 「산출서와 비교」에 개소별 줄이 나온다. 판정은 누르지 않는다.
  await gotoRetry(`${P()}/4d5d`);
  await to4dView();
  await page.locator('select[aria-label="대상"]:not([disabled])').waitFor({ timeout: 15000 }).catch(() => {});
  if (!(await page.locator('select[aria-label="대상"]:not([disabled])').count())) return { skip: '공정 대상이 없음' };
  if ((await isSlim()) && !(await page.locator('.sim-panel').count())) await page.locator('.view-tools button', { hasText: '3D + 공정표' }).click();
  await page.locator('.sim-dock__tab', { hasText: '물량' }).click();
  await page.locator('.mir-seg button', { hasText: '산출서와 비교' }).click();
  const sum = page.locator('.qchk__sum');
  await sum.waitFor({ timeout: 90000 }).catch(() => {});
  if (!(await sum.count())) return { skip: `비교할 것이 없음 (${(await page.locator('.sim-tab__body').innerText()).slice(0, 60)})` };
  await page.locator('.qchk__bar button', { hasText: /^전체$/ }).click();
  const n = await page.locator('.qchk__list tbody tr').count(), total = Number((/비교 ([\d,]+)개소/.exec(await sum.innerText())?.[1] ?? '0').replace(/,/g, ''));
  expect(n > 0 && n === total, `전체 ${total}개소인데 ${n}행`);
  await page.locator('.qchk__list tbody tr').first().click();
  expect(await page.locator('.qchk__verdicts button').count() === 4, '판정 단추 4개가 없음');
  return (await sum.innerText()).replace(/\s*\n\s*/g, ' ');
});

await check('공사일보: 경간 선택 입력(읽기만)', async () => {
  await gotoRetry(`${P()}/logs`);
  const find = page.locator('.daily-prog button', { hasText: '다른 작업 검색' });
  await find.waitFor({ timeout: 45000 }).catch(() => {});
  if (!(await find.count())) return { skip: '공정 실적 칸이 없음(시험 메뉴가 꺼졌거나 작업 없음)' };
  await find.click();
  await page.locator('.daily-prog__pick input').fill('거치');
  await sleep(500);
  const group = page.locator('.daily-prog__act', { hasText: '경간 선택 입력' });
  if (!(await group.count())) return { skip: '경간으로 나눈 작업이 없음' };
  await group.first().click();
  const row = page.locator('.span-row').first(), chips = row.locator('.span-chip:not([disabled])');
  await chips.first().click();
  expect(/금일 1경간/.test(await row.innerText()), '누른 경간이 세어지지 않음');
  await chips.first().click();
  expect(/금일 완료한 경간을 선택하세요/.test(await row.innerText()), '다시 눌러 풀리지 않음');
  return `경간 ${await row.locator('.span-chip').count()}개`;
});

// AI 연결 주소는 한 번 등록하면 계속 쓴다(D61) — 발급되는 주소가 실제로 열리는지 본다. 주소(열쇠)는 기록에 남기지 않는다.
await check('AI 연결: 발급된 주소로 접속(읽기만)', async () => {
  const link = await page.evaluate(async (mirProject) => {
    const key = Object.keys(window.localStorage).find((k) => /^sb-.*-auth-token$/.test(k));
    const token = JSON.parse(window.localStorage.getItem(key) ?? '{}').access_token;
    const res = await window.fetch('/api/mcp-token', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ mirProject, mode: 'look' }) });
    return { status: res.status, ...(await res.json().catch(() => ({}))) };
  }, projectId);
  expect(link.status === 200, `주소 확인 실패(${link.status})`);
  if (!link.url) return { skip: '발급한 주소 없음' };
  const { host } = new URL(link.url);
  const res = await fetch(link.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  }).catch(() => null);
  expect(res, `${host} 에 접속하지 못함`);
  const tools = (await res.json().catch(() => null))?.result?.tools;
  expect(tools?.length, `${host} 응답 ${res.status}`);
  return `${host} · 도구 ${tools.length}개`;
});

await check('3D 시험(신엔진): 메뉴 켠 현장만 · 화면 열기', async () => {
  // 시험 메뉴(D41)는 현장 메뉴 설정에서 직접 켠 현장에만 보인다. 헤드리스(소프트웨어 그래픽)는 WebGPU 가 없을 수 있어
  // 「쓸 수 없습니다」 안내나 화면 준비 중 하나가 나오면 통과(기존 통합모델과 따로라 다른 점검에 영향 없음).
  await gotoRetry(P());
  // 메뉴 목록은 현장 설정(DB)을 읽은 뒤에 그려진다 — 늘 있는 메뉴가 보일 때까지 기다린다.
  await page.locator('nav.app-sidebar a', { hasText: '통합모델' }).first().waitFor({ timeout: 60000 });
  const link = page.locator('nav.app-sidebar a', { hasText: '3D 시험' });
  if (!(await link.count())) return { skip: '이 현장에는 시험 메뉴가 꺼져 있음' };
  await link.first().click();
  await page.waitForURL(/\/lab$/);
  await page.locator('.lab-model__empty, .lab-model .threed-test2__stats').first().waitFor({ timeout: 90000 });
  const text = await page.locator('.lab-model').innerText();
  return /WebGPU 를 쓸 수 없습니다/.test(text) ? 'WebGPU 없음 안내 표시(헤드리스)' : /열지 못했습니다/.test(text) ? `열기 실패 안내: ${text.split('\n').slice(-1)[0].slice(0, 80)}` : '시험 화면 열림';
});

await check('3D 시험(신엔진): 실제로 그려지는지(소프트웨어 그래픽)', async () => {
  // 그래픽 카드가 없는 점검 컴퓨터에서 WebGPU 를 소프트웨어로 돌려(느린 것은 정상) 형상이 올라오고 그림이 나오는지 본다 — 셰이더·데이터가
  // 어긋나면 여기서 걸린다. 화면 대신 메모리 그림에 그린다(?offscreen=1).
  await gotoRetry(P());
  await page.locator('nav.app-sidebar a', { hasText: '통합모델' }).first().waitFor({ timeout: 60000 });
  if (!(await page.locator('nav.app-sidebar a', { hasText: '3D 시험' }).count())) return { skip: '이 현장에는 시험 메뉴가 꺼져 있음' };
  const other = await chromium.launch({ args: ['--enable-unsafe-webgpu'] });
  try {
    const c = await other.newContext({ viewport: { width: 960, height: 540 }, locale: 'ko-KR', storageState: await ctx.storageState() });
    if (BYPASS) await c.route(/^https:\/\/[^/]*\.vercel\.app\//, (r) => r.continue({ headers: { ...r.request().headers(), 'x-vercel-protection-bypass': BYPASS } }));
    const p = await c.newPage();
    p.on('pageerror', (e) => pageErrors.push(`신엔진: ${e.message.slice(0, 200)}`));
    await p.goto(`${P()}/lab?offscreen=1`, { timeout: 60000 });
    await p.waitForFunction(() => window.__mirLab?.crisp || document.querySelector('.lab-model__empty'), null, { timeout: 150000 });
    if (await p.locator('.lab-model__empty').count()) {
      const text = await p.locator('.lab-model__empty').innerText();
      if (/WebGPU 를 쓸 수 없습니다/.test(text)) return { skip: '이 점검 컴퓨터는 WebGPU 를 소프트웨어로도 못 돌림' };
      throw new Error(text.replace(/\n/g, ' ').slice(0, 160));
    }
    const r = await p.evaluate(async () => {
      const L = window.__mirLab, s = await L.snapshot(), d = s.data;
      let drawn = 0;
      for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - d[0]) + Math.abs(d[i + 1] - d[1]) + Math.abs(d[i + 2] - d[2]) > 24) drawn++;
      const t = L.stats();
      return { share: drawn / (s.w * s.h), triangles: t.triangles, whole: t.wholeTotal, done: t.wholeDone, size: t.wholeError };
    });
    const warn = await p.locator('.lab-model__warning').innerText().catch(() => '');
    expect(!/WebGPU 오류|끊겼습니다|받지 못하고/.test(warn), `경고: ${warn.slice(0, 160)}`);
    expect(r.triangles > 0 && r.share > 0.002, `그림이 비어 있음(${JSON.stringify(r)})`);
    return `그린 삼각형 ${r.triangles.toLocaleString()} · 전체 ${r.done}/${r.whole} 쪽(${Math.round(r.size * 100)} cm)`;
  } finally { await other.close(); }
});

await check('장비 운용: 저장한 계획 열기 → 크레인·검토·작업계획서 → 장비 기준으로 전환(읽기만)', async () => {
  // 시험 메뉴(D57·D59). 둘레의 높이 지도를 만들고 크레인을 세우는 데까지가 한 줄로 이어져 있어, 계획 하나를 열어 보면 대부분 걸린다.
  await gotoRetry(P());
  await page.locator('nav.app-sidebar a', { hasText: '통합모델' }).first().waitFor({ timeout: 60000 });
  const link = page.locator('nav.app-sidebar a', { hasText: '장비 운용' });
  if (!(await link.count())) return { skip: '이 현장에는 시험 메뉴가 꺼져 있음' };
  await link.first().click();
  await page.waitForURL(/\/equip$/);
  await page.locator('.equip-start').waitFor({ timeout: 90000 });
  const plan = page.locator('.equip-plans li > button:first-child').first();
  await plan.waitFor({ timeout: 15000 }).catch(() => {});
  if (!(await plan.count())) return '처음 화면(저장한 계획 없음)';
  await plan.click();
  await page.locator('.equip-player__now').waitFor({ timeout: 180000 });
  await page.locator('.equip-steps button').nth(2).click();
  await page.locator('.equip-checks li').first().waitFor({ timeout: 20000 });
  const n = await page.locator('.equip-checks li').count();
  expect(n >= 8, `검토 항목이 모자람(${n})`);
  const wrong = await page.locator('.equip-note.is-error').innerText().catch(() => '');
  expect(!wrong, `알림: ${wrong.slice(0, 160)}`);
  await page.getByRole('button', { name: '작업계획서' }).click();
  await page.locator('.equip-sheet iframe').waitFor({ timeout: 180000 });
  const html = await page.locator('.equip-sheet iframe').getAttribute('srcdoc');
  const pictures = (html.match(/<image /g) ?? []).length;
  expect(pictures === 2, `계획서의 실제 모델 그림이 ${pictures}장(2장이어야 함)`);
  expect(!/NaN|undefined/.test(html.replace(/data:image[^"]+/g, '')), '계획서에 빈 값');
  // 작업 방식 전환: 같은 크레인·같은 위치에서 부재가 인양 순서 목록에 들어가고 부하율이 나온다(둘레를 다시 읽지 않는다). 저장하지 않는다.
  await page.locator('.equip-sheet').getByRole('button', { name: '닫기' }).click();
  await page.locator('.equip-way button', { hasText: '장비 기준' }).click();
  await page.locator('.equip-steps button').nth(1).click();
  const first = page.locator('.equip-lift').first();
  await first.waitFor({ timeout: 20000 });
  await page.waitForFunction(() => /\d+ %|정격 밖/.test(document.querySelector('.equip-lift')?.innerText ?? ''), null, { timeout: 60000 });
  return `검토 ${n}항목 · 그림 ${pictures}장 · 인양 순서 ${await page.locator('.equip-lift').count()}개(${(await first.locator('b').innerText()).replace(/\s+/g, ' ')})`;
});

// ── 6. 기성 회차(시험 메뉴를 켠 현장) — 읽기만: 만들거나 마감하지 않는다 ─────────────
await check('기성 회차: 단계 탭·서류 미리보기·금액 일치', async () => {
  await gotoRetry(`${P()}/billing`);
  await page.locator('.dash-h1', { hasText: '기성내역' }).waitFor({ timeout: 40000 });
  await sleep(1500);
  if (!(await page.locator('.bill').count())) return { skip: '예전 기성 화면(시험 메뉴가 꺼진 현장)' };
  if (!(await page.locator('.bill-round').count())) return '회차 없음 — 시작 안내만 확인';
  await page.locator('.bill-kpis').waitFor({ timeout: 120000 }); // 모델 속성의 실적을 읽는 동안
  const now = (await page.locator('.bill-kpis b').first().innerText()).replace(/[^\d-]/g, '');
  for (const t of ['실적 확인', '내역 수량', '집계']) {
    await page.locator('.bill-main .tbm-tab', { hasText: t }).click();
    await page.locator('.bill-main table').first().waitFor({ timeout: 10000 });
  }
  const at = (await page.locator('.bill-main thead th').allInnerTexts()).findIndex(t => t.trim() === '금회');
  const total = (await page.locator('.bill-total td').nth(at).innerText()).replace(/[^\d-]/g, '');
  expect(total === now, `집계표 도급액 계(금회 ${total})가 위 금회 기성(${now})과 다름`);
  await page.locator('.bill-main .tbm-tab', { hasText: '서류' }).click();
  const doc = page.frameLocator('iframe[title="기성 서류 미리보기"]');
  await doc.locator('section.pg').first().waitFor({ timeout: 20000 });
  const text = await doc.locator('body').innerText(), won = Number(now).toLocaleString('ko-KR');
  expect(text.includes(`₩${won}`), `서류에 금회 기성 ${won}원이 없음`);
  return `${(await page.locator('.bill-round__title h2').innerText()).trim()} 금회 기성이 집계표·서류와 같음 · 서류 ${await doc.locator('section.pg').count()}쪽 묶음`;
});

// 작성 중인 회차가 있을 때만: 이번 회차 부재를 찾아 색을 칠하는 데까지 보고 「취소」로 돌아온다(저장하지 않는다).
await check('기성 현황도: 회차 부재를 3D 에 색으로', async () => {
  const start = page.getByRole('button', { name: /^(3D 현황도 작성|다시 찾기)$/ });
  if (!(await start.count())) return { skip: '작성 중인 회차 없음' };
  await start.click();
  await page.waitForURL(/\/model/, { timeout: 30000 });
  const legend = page.locator('[aria-label="부재 색상 범례"]');
  await legend.waitFor({ timeout: 180000 });
  const save = page.locator('.bim-pick .btn--primary');
  for (let i = 0; i < 60 && (await save.isDisabled()); i++) await sleep(1000);
  expect(!(await save.isDisabled()), '부재를 찾은 뒤에도 저장 버튼이 켜지지 않음');
  await sleep(6000); // 색이 칠해진 화면을 점검 사진으로
  const text = (await legend.innerText()).replace(/\s+/g, ' ').trim(), count = (await page.locator('.bim-pick__count').innerText()).replace(/\s+/g, ' ');
  expect(/금회/.test(text) && /잔여/.test(text), text);
  expect((await page.locator('.bim-pick').getByRole('button', { name: '현재 화면' }).count()) === 1, '「현재 화면」 단추 없음');
  await page.locator('.bim-pick').getByRole('button', { name: '취소' }).click();
  await page.waitForURL(/\/billing/, { timeout: 30000 });
  return `${text} · ${count}`;
});

await check('페이지 오류 없음', async () => {
  expect(pageErrors.length === 0, `페이지 오류 ${pageErrors.length}건: ${pageErrors.slice(0, 2).join(' / ')}`);
  return '없음';
});

await finish();
