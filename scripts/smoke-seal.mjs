// 배포 점검 기록 가리기 — 이 저장소는 공개라 점검 로그·요약·첨부 파일을 누구나 볼 수 있다. 글에서는 금액·비율을 지우고, 화면 그림은
// 암호(VERCEL_BYPASS_SECRET)로 잠가 남긴다. 여는 법: VERCEL_BYPASS_SECRET=… node scripts/smoke-seal.mjs <screens.sealed> <풀 폴더>
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

/** 금액 · 비율 · 아주 큰 수를 ○ 로. */
export const hide = (text) => String(text)
  .replace(/\d[\d,.]*\s*(?:조|억|천만|백만|만|천)?\s*원/g, '○원')
  .replace(/\d[\d,.]*\s*(조|억)/g, '○$1')
  .replace(/\d[\d.]*\s*%/g, '○%')
  .replace(/\d{1,3}(?:,\d{3}){2,}|\d{8,}/g, '○');

const keyOf = (secret) => crypto.scryptSync(secret, 'mir-smoke-screens', 32);

/** 파일들(이름 → 내용)을 잠근 한 덩어리로(AES-256-GCM: iv 12 · 내용 · 꼬리표 16). */
export function seal(files, secret) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', keyOf(secret), iv);
  const plain = zlib.gzipSync(JSON.stringify(Object.fromEntries(Object.entries(files).map(([n, b]) => [n, Buffer.from(b).toString('base64')]))));
  return Buffer.concat([iv, c.update(plain), c.final(), c.getAuthTag()]);
}
export function unseal(data, secret) {
  const d = crypto.createDecipheriv('aes-256-gcm', keyOf(secret), data.subarray(0, 12));
  d.setAuthTag(data.subarray(-16));
  const plain = zlib.gunzipSync(Buffer.concat([d.update(data.subarray(12, -16)), d.final()]));
  return Object.fromEntries(Object.entries(JSON.parse(plain.toString('utf8'))).map(([n, b]) => [n, Buffer.from(b, 'base64')]));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [, , file, out = 'smoke-screens'] = process.argv, secret = process.env.VERCEL_BYPASS_SECRET;
  if (!file || !secret) { console.error('VERCEL_BYPASS_SECRET=… node scripts/smoke-seal.mjs <screens.sealed> <풀 폴더>'); process.exit(2); }
  fs.mkdirSync(out, { recursive: true });
  for (const [n, b] of Object.entries(unseal(fs.readFileSync(file), secret))) { fs.writeFileSync(path.join(out, path.basename(n)), b); console.log(path.join(out, path.basename(n))); }
}
