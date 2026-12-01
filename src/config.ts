// 팀원에게 보내는 공유 링크의 기본 주소 (GitHub Pages)
export const PUBLIC_URL = 'https://tmdwns0207.github.io/Code/';

/** 공유 링크를 열 주소: 지금 연 https 웹 주소가 있으면 그 주소, 아니면(Windows 앱·claude.ai 링크·팀 서버 http) 공개 웹 주소 */
export function shareBase(): string {
  const { protocol, hostname, origin, pathname } = location;
  if (protocol === 'https:' && !/(^|\.)claude\.ai$|claudeusercontent\.com$/.test(hostname)) return origin + pathname;
  return PUBLIC_URL;
}

/** 공유 코드 → 누르면 바로 열리는 링크 */
export function shareLink(code: string): string {
  return `${shareBase()}#share=${code}`;
}
