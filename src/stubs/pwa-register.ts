// 단일 HTML 빌드(웹 링크용)에서는 서비스 워커를 쓰지 않는다
export function registerSW(_opts?: unknown): () => Promise<void> {
  return async () => {};
}
