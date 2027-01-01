/** 목록·표·그래프를 읽는 동안의 자리 표시 — 그동안 「없음」이나 「0」으로 잘못 읽히지 않게 한다. */
export function LoadingRows({ rows = 3, height = 40, label = '불러오는 중' }: { rows?: number; height?: number; label?: string }) {
  return (
    <div className="loading-rows" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton" style={{ height }} />)}
    </div>
  );
}
