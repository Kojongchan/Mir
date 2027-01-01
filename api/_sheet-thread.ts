// 서버(AI 연결)에서 올린 엑셀을 별도 스레드로 읽는다(까닭은 src/lib/excel/readSheets.ts).
// 스레드는 자기만의 전역을 가지므로 조작한 파일이 다른 요청에 영향을 주지 못하고, 시간·메모리를 넘기면 그 스레드만 끝난다.
import { Worker } from 'node:worker_threads';
import { readHere, type SheetReader, type SheetRows } from '../src/lib/excel/readSheets.js';

// 파일을 따로 두지 않고 글로 넘긴다 — 함수 묶음에 스레드 파일이 빠지는 일이 없게. 쓰는 모듈 주소는 부르는 쪽이 넘긴다.
const CODE = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  let loaded = false;
  try {
    const [{ parseSheets }, XLSX] = await Promise.all([import(workerData.parse), import(workerData.xlsx)]);
    loaded = true;
    parentPort.postMessage({ sheets: parseSheets(XLSX, workerData.bytes, workerData.want) });
  } catch (e) { parentPort.postMessage({ problem: String((e && e.message) || e), loaded }); }
})();`;

type Reply = { sheets: SheetRows[] } | { problem: string; loaded: boolean };

/** modules: 해석해 둔 모듈 주소(file:). 스레드가 모듈을 못 찾으면 같은 곳에서 읽는다(원형 검사 포함). */
export function threadReader(modules: { parse: string; xlsx: string }, limitMs = 60_000, maxMemoryMb = 1024): SheetReader {
  return (bytes, want) => new Promise((resolve, reject) => {
    const w = new Worker(CODE, { eval: true, workerData: { ...modules, bytes, want }, resourceLimits: { maxOldGenerationSizeMb: maxMemoryMb } });
    let done = false;
    const t0 = Date.now();
    const end = (then: () => void) => { if (done) return; done = true; clearTimeout(timer); void w.terminate(); then(); };
    const timer = setTimeout(() => end(() => reject(new Error(`엑셀 파일을 읽는 데 ${Math.round(limitMs / 1000)}초가 넘어 중단했습니다. 파일이 손상되었거나 너무 큽니다.`))), limitMs);
    w.on('message', (m: Reply) => end(() => {
      // 운영에서 실제로 스레드로 읽었는지·얼마나 걸리는지 로그로 확인한다(파일 이름·내용은 적지 않는다)
      if ('sheets' in m) { console.info(`엑셀 읽기(스레드) ${Math.ceil(bytes.byteLength / 1024)} KB ${Date.now() - t0} ms`); resolve(m.sheets); return; }
      if (m.loaded) { reject(new Error(m.problem)); return; }
      console.warn(`엑셀 스레드 모듈을 불러오지 못해 같은 곳에서 읽음: ${m.problem}`);
      resolve(readHere(bytes, want));
    }));
    w.on('error', (e: Error) => end(() => reject((e as { code?: string }).code === 'ERR_WORKER_OUT_OF_MEMORY' ? new Error('엑셀 파일이 너무 커서 읽지 못했습니다.') : e)));
    w.on('exit', () => end(() => reject(new Error('엑셀 읽기가 중간에 끝났습니다.'))));
  });
}
