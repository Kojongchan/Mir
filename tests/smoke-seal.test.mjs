// 공개 저장소의 배포 점검 기록: 금액·비율은 글에서 지우고, 화면 그림은 잠가서만 남긴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { hide, seal, unseal } from '../scripts/smoke-seal.mjs';

test('기록 글에서 금액·비율·큰 수를 지운다', () => {
  assert.equal(hide('계획 98.3% 실적 22.3% 12.5억 / 345.6억 늦음 2'), '계획 ○% 실적 ○% ○억 / ○억 늦음 2');
  assert.equal(hide('제1회 금회 1,234,567,000원 · 서류 11쪽 묶음'), '제1회 금회 ○원 · 서류 11쪽 묶음');
  assert.equal(hide('집계표 도급액 계(금회 1234567000)가 위 금회 기성(1234560000)과 다름'), '집계표 도급액 계(금회 ○)가 위 금회 기성(○)과 다름');
  assert.equal(hide('3억 5천만 원 · 1,200만원'), '○억 ○원 · ○원');
  assert.equal(hide('구조물 8줄 · 대상 605개 · 최대 1,411건 · 129ms · 2026-12-30'), '구조물 8줄 · 대상 605개 · 최대 1,411건 · 129ms · 2026-12-30');
});

test('화면 그림은 열쇠가 있어야 열리고, 한 바이트라도 바뀌면 열리지 않는다', () => {
  const files = { '01.png': Buffer.from([1, 2, 3, 250]), '02.png': Buffer.alloc(5000, 7) }, data = seal(files, 'k1');
  assert.deepEqual(unseal(data, 'k1'), files);
  assert.ok(!data.includes(Buffer.from('01.png')));
  assert.throws(() => unseal(data, 'k2'));
  const bad = Buffer.from(data); bad[40] ^= 1;
  assert.throws(() => unseal(bad, 'k1'));
});

test('점검 스크립트는 자동 작업에서 그림을 결과 폴더에 그대로 두지 않는다', () => {
  const src = fs.readFileSync('scripts/smoke-check.mjs', 'utf8');
  assert.match(src, /const SHOTS = CI \? fs\.mkdtempSync/);
  assert.equal([...src.matchAll(/page\.screenshot\(\{ path: path\.join\((\w+)/g)].every((m) => m[1] === 'SHOTS'), true);
  assert.ok(!/금회 \$\{won\}원 · 서류/.test(src));
});
