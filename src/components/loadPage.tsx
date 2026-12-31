import type { ComponentType } from 'react';
import { EmptyState } from './EmptyState';

const KEY = 'mir.pageReloadedAt';

/** 화면 파일을 끝내 못 받았을 때 — 빈 화면 대신. */
function LoadFailed() {
  return <EmptyState title="화면을 불러오지 못했습니다" desc="인터넷 연결을 확인하고 다시 열어 주세요." cta={<button type="button" className="btn btn--primary" onClick={() => window.location.reload()}>다시 열기</button>} />;
}

/**
 * 그때그때 받는 화면 하나(`lazy(() => loadPage(import('./pages/X'), 'X'))`).
 *
 * 새 버전이 배포되면, 그 전에 열어 둔 창이 찾는 옛 파일은 서버에 없다. 그대로 두면 메뉴를 눌렀을 때 빈 화면이 되므로
 * 한 번은 저절로 새로 읽고(주소는 이미 누른 메뉴다), 그래도 안 되면 까닭과 「다시 열기」를 보인다.
 */
export async function loadPage<T extends string>(page: Promise<Record<T, ComponentType<any>>>, key: T): Promise<{ default: ComponentType<any> }> {
  try { return { default: (await page)[key] }; }
  catch (e) {
    console.error(e);
    let fresh = false;
    try { fresh = Date.now() - Number(sessionStorage.getItem(KEY) ?? 0) > 20_000; sessionStorage.setItem(KEY, String(Date.now())); } catch { /* 저장을 막아 둔 브라우저 — 되풀이될 수 있으니 저절로는 읽지 않는다 */ }
    if (!fresh || !navigator.onLine) return { default: LoadFailed };
    window.location.reload();
    return new Promise(() => { /* 새로 읽는 동안 「불러오는 중」 */ });
  }
}
