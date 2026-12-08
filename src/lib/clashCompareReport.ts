import { CLASH_STATUS_LABEL, type ClashComparison, type ClashPairRef } from './clash';

// 간섭 비교 보고서(.html): 지난 결과 대비 새로 생김·남음(깊이 변화)·해결됨을 표로. 인쇄하면 PDF 로 저장 가능.

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
const m = (v: number | null) => (v ?? 0).toFixed(3);
const who = (c: ClashPairRef, side: 'a' | 'b') => esc((side === 'a' ? c.name_a || c.global_id_a : c.name_b || c.global_id_b) ?? '');
const cat = (c: ClashPairRef) => esc([c.category_a, c.category_b].filter(Boolean).join(' ↔ '));

export function clashCompareHtml(cmp: ClashComparison, meta: { current: string; previous: string; project: string }): string {
  const deeper = cmp.remaining.filter((x) => (x.cur.depth ?? 0) > (x.prev.depth ?? 0) + 0.005);
  const shallower = cmp.remaining.filter((x) => (x.cur.depth ?? 0) < (x.prev.depth ?? 0) - 0.005);
  const rows = (list: ClashPairRef[], extra: (c: ClashPairRef) => string) =>
    list.map((c, i) => `<tr><td class="n">${i + 1}</td><td>${who(c, 'a')}</td><td>${who(c, 'b')}</td><td>${cat(c)}</td>${extra(c)}</tr>`).join('');
  const table = (title: string, cls: string, list: ClashPairRef[], head: string, extra: (c: ClashPairRef) => string) => `
<h2 class="${cls}">${title} <small>${list.length.toLocaleString()}건</small></h2>
${list.length ? `<table><thead><tr><th>#</th><th>A</th><th>B</th><th>분류</th>${head}</tr></thead><tbody>${rows(list, extra)}</tbody></table>` : '<p class="muted">없음</p>'}`;
  const remainingRows = cmp.remaining
    .slice()
    .sort((a, b) => ((b.cur.depth ?? 0) - (b.prev.depth ?? 0)) - ((a.cur.depth ?? 0) - (a.prev.depth ?? 0)))
    .map((x, i) => {
      const d = (x.cur.depth ?? 0) - (x.prev.depth ?? 0);
      const mark = d > 0.005 ? '<span class="up">▲</span>' : d < -0.005 ? '<span class="down">▼</span>' : '';
      return `<tr><td class="n">${i + 1}</td><td>${who(x.cur, 'a')}</td><td>${who(x.cur, 'b')}</td><td>${cat(x.cur)}</td>`
        + `<td class="n">${m(x.prev.depth)}</td><td class="n">${m(x.cur.depth)} ${mark}</td><td>${esc(CLASH_STATUS_LABEL[x.cur.status])}</td></tr>`;
    }).join('');
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>간섭 비교 보고서</title>
<style>
  body { font-family: 'Pretendard', 'Malgun Gothic', sans-serif; color: #111; margin: 24px; font-size: 13px; }
  h1 { font-size: 20px; margin: 0 0 4px; } h2 { font-size: 15px; margin: 22px 0 6px; } h2 small { color: #666; font-weight: 400; }
  .meta { color: #444; margin-bottom: 14px; line-height: 1.6; }
  .kpis { display: flex; gap: 10px; flex-wrap: wrap; }
  .kpi { border: 1px solid #ccc; border-radius: 8px; padding: 8px 14px; min-width: 120px; }
  .kpi b { display: block; font-size: 22px; }
  table { width: 100%; border-collapse: collapse; } th, td { border: 1px solid #bbb; padding: 4px 6px; vertical-align: top; }
  th { background: #f1f3f5; } td.n { text-align: right; white-space: nowrap; }
  .added { color: #b91c1c; } .resolved { color: #15803d; } .remain { color: #1d4ed8; }
  .up { color: #b91c1c; } .down { color: #15803d; } .muted { color: #888; }
  @media print { body { margin: 10mm; } h2 { break-after: avoid; } tr { break-inside: avoid; } }
</style></head><body>
<h1>간섭 비교 보고서</h1>
<div class="meta">${esc(meta.project)}<br>지금 결과: <b>${esc(meta.current)}</b><br>비교한 지난 결과: ${esc(meta.previous)}<br>
같은 부재 쌍(부재 고유 ID, 순서 무관)으로 맞댐 · 작성 ${new Date().toLocaleString('ko-KR')}</div>
<div class="kpis">
  <div class="kpi added">새로 생김<b>${cmp.added.length.toLocaleString()}</b></div>
  <div class="kpi remain">남음<b>${cmp.remaining.length.toLocaleString()}</b><span class="muted">깊어짐 ${deeper.length} · 얕아짐 ${shallower.length}</span></div>
  <div class="kpi resolved">해결됨<b>${cmp.resolved.length.toLocaleString()}</b></div>
</div>
${table('새로 생김', 'added', cmp.added.slice().sort((a, b) => (b.depth ?? 0) - (a.depth ?? 0)), '<th>깊이(m)</th><th>상태</th>', (c) => `<td class="n">${m(c.depth)}</td><td>${esc(CLASH_STATUS_LABEL[c.status])}</td>`)}
<h2 class="remain">남음 <small>${cmp.remaining.length.toLocaleString()}건 — 깊이 변화 큰 순</small></h2>
${cmp.remaining.length ? `<table><thead><tr><th>#</th><th>A</th><th>B</th><th>분류</th><th>지난 깊이(m)</th><th>지금 깊이(m)</th><th>상태</th></tr></thead><tbody>${remainingRows}</tbody></table>` : '<p class="muted">없음</p>'}
${table('해결됨', 'resolved', cmp.resolved, '<th>지난 깊이(m)</th><th>지난 상태</th>', (c) => `<td class="n">${m(c.depth)}</td><td>${esc(CLASH_STATUS_LABEL[c.status])}</td>`)}
</body></html>`;
}
