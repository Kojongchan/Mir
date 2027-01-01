// 작은 색인 두 파일(cols.json · find.json — src/viewer/QuickIndex.ts)을 속성 조각에서 만든다. 만들지 못하면 빈 목록(화면은 예전처럼 속성 조각으로).
import { gzipSync } from 'node:zlib';
import { PropSearchIndex } from '../src/viewer/PropSearchIndex.ts';
import { buildFind, packCols } from '../src/viewer/QuickIndex.ts';

/** shards: 조각 목록(번호 순), parent: tree.json 의 parent. */
export function quickFiles(shards, parent) {
  const index = new PropSearchIndex();
  for (const s of shards) index.addShard(s);
  const cols = packCols(index.quantities()), find = buildFind(shards, parent);
  if (!find) { console.warn('작은 색인: 해시가 겹쳐 만들지 않음'); return []; }
  const files = [['cols.json', cols], ['find.json', find]].map(([name, v]) => [name, gzipSync(JSON.stringify(v), { level: 9 })]);
  console.log(`작은 색인: 부재 ${cols.ids.length.toLocaleString()} · 열쇠 ${find.values.toLocaleString()} · ${files.map(([n, b]) => `${n} ${(b.length / 1024).toFixed(0)} KB`).join(' · ')}${find.path ? '' : ' · 외부 ID 는 조각에서'}`);
  return files;
}
