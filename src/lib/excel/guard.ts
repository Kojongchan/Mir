/**
 * 떼어 낸 곳을 쓸 수 없을 때의 마지막 방어: 읽는 동안 공용 원형(Object.prototype 등)에 무엇이 더해졌으면 지우고 실패로 처리한다.
 * 조작한 엑셀이 xlsx 0.18.5 의 결함(GHSA-4r6h-8v6p-xvw6)으로 다른 기능의 값까지 바꾸는 것을 막는다. 읽기는 동기라 그 사이에 다른 일이 끼지 않는다.
 */
const SHARED: object[] = [Object.prototype, Array.prototype, Function.prototype, String.prototype, Number.prototype, Boolean.prototype];

export function withCleanPrototypes<T>(read: () => T): T {
  const before = SHARED.map((p) => new Set(Reflect.ownKeys(p)));
  const sweep = () => {
    let found = false;
    SHARED.forEach((p, i) => { for (const k of Reflect.ownKeys(p)) if (!before[i].has(k)) { Reflect.deleteProperty(p, k); found = true; } });
    return found;
  };
  let out: T;
  try { out = read(); } catch (e) { sweep(); throw e; }
  if (sweep()) throw new Error('엑셀 파일의 내부 구조가 비정상이라 읽지 않았습니다. 엑셀에서 다른 이름으로 저장한 뒤 다시 등록하세요.');
  return out;
}
