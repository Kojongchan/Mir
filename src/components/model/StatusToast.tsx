import { useEffect, useState } from 'react';

/** 새 배치(D55)의 안내 글: 바뀔 때 3D 아래쪽에 잠깐 떴다가 사라진다. 일하는 중(hold)이면 끝날 때까지 남는다. */
export function StatusToast({ text, hold }: { text: string; hold: boolean }) {
  const [gone, setGone] = useState('');
  useEffect(() => {
    if (!text || hold) return;
    const t = window.setTimeout(() => setGone(text), Math.min(12000, 3500 + text.length * 60)); // 긴 글은 읽을 시간을 더
    return () => window.clearTimeout(t);
  }, [text, hold]);
  useEffect(() => { if (hold) setGone(''); }, [hold]);
  if (!text || text === gone) return null;
  return <div className="view-toast" role="status">{text}<button type="button" className="ic-only" aria-label="안내 닫기" onClick={() => setGone(text)}>✕</button></div>;
}
