/** 이 브라우저에 남긴 값(없거나 못 쓰는 값이면 기본값). */
export const stored = <T,>(key: string, fallback: T, ok: (v: string) => boolean, map: (v: string) => T): T => {
  try { const v = localStorage.getItem(key); return v !== null && ok(v) ? map(v) : fallback; } catch { return fallback; }
};
export const keep = (key: string, v: string) => { try { localStorage.setItem(key, v); } catch { /* 비공개 창 */ } };
