import * as XLSX from 'xlsx';
import type { WorkerReply } from './browserReader';
import { parseSheets, type SheetWant } from './parse';

// 올린 엑셀을 화면과 떼어 읽는다(readSheets.ts). 결과는 값만 복사해 넘기고 작업자는 버려진다.
self.onmessage = (e: MessageEvent<{ bytes: Uint8Array; want: SheetWant }>) => {
  let reply: WorkerReply;
  try { reply = { sheets: parseSheets(XLSX, e.data.bytes, e.data.want) }; } catch (err) { reply = { problem: err instanceof Error ? err.message : String(err) }; }
  (self as unknown as Worker).postMessage(reply);
};
