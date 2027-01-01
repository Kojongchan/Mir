/**
 * 사용자가 올린 엑셀을 읽는 한 곳. npm 의 xlsx 는 0.18.5 가 마지막이고, 조작한 파일이 프로그램 전체의 값을 바꾸거나(원형 오염)
 * 읽기가 끝나지 않게 하는(정규식 지연) 결함이 남아 있다. 그래서 읽기만 떼어 낸다:
 *   브라우저 = 작업자(browserReader.ts) · 서버(AI 연결) = 별도 스레드(api/_sheet-thread.ts). 둘 다 읽고 나면 버리고, 시간을 넘기면 멈춘다.
 * 엑셀 내려받기(쓰기)는 이 결함과 무관해 xlsx 를 그대로 쓴다.
 */
import { withCleanPrototypes } from './guard.js';
import { parseSheets, type SheetRows, type SheetWant } from './parse.js';

export type { SheetRows, SheetWant } from './parse.js';
export type SheetReader = (bytes: Uint8Array, want: SheetWant) => Promise<SheetRows[]>;

let reader: SheetReader | null = null;
/** 서버가 자기 방식(별도 스레드)을 넣는다. */
export const setSheetReader = (r: SheetReader | null) => { reader = r; };

/** 떼어 낸 곳을 못 쓸 때(작업자 파일을 못 받음·테스트): 같은 곳에서 읽되 원형이 바뀌면 되돌리고 거절한다. */
export const readHere: SheetReader = async (bytes, want) => {
  const XLSX = await import('xlsx');
  return withCleanPrototypes(() => parseSheets(XLSX, bytes, want));
};

export async function readSheets(bytes: Uint8Array, want: SheetWant = {}): Promise<SheetRows[]> {
  if (reader) return reader(bytes, want);
  if (typeof document === 'undefined' || typeof Worker === 'undefined') return readHere(bytes, want);
  return (await import('./browserReader.js')).readInWorker(bytes, want, readHere);
}
