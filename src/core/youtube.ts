// 유튜브 링크 → 영상 ID (영상은 내려받지 않고 유튜브 플레이어로만 재생한다)

const ID = /^[A-Za-z0-9_-]{11}$/;

/** 여러 형태의 유튜브 주소에서 11자리 영상 ID를 꺼낸다. 아니면 null */
export function parseYouTubeId(input: string): string | null {
  const s = input.trim();
  if (ID.test(s)) return s;
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  let id: string | null = null;
  if (host === 'youtu.be') id = u.pathname.split('/')[1] ?? null;
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts[0] === 'watch') id = u.searchParams.get('v');
    else if (['shorts', 'embed', 'live', 'v', 'e'].includes(parts[0])) id = parts[1] ?? null;
    else id = u.searchParams.get('v');
  }
  return id && ID.test(id) ? id : null;
}

/** 링크의 시작 시간(t=1m30s, t=90, start=90) — 없으면 0 */
export function parseYouTubeStart(input: string): number {
  try {
    const u = new URL(/^https?:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`);
    const v = u.searchParams.get('t') ?? u.searchParams.get('start');
    if (!v) return 0;
    if (/^\d+$/.test(v)) return Number(v);
    const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(v);
    return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
  } catch {
    return 0;
  }
}

export const youTubeWatchUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;
export const youTubeThumb = (id: string) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

/** 유튜브 플레이어 오류 번호 → 안내 */
export function youTubeErrorText(code: number): string {
  if (code === 2) return '유튜브 링크가 올바르지 않아요.';
  if (code === 5) return '이 기기에서 유튜브 영상을 재생할 수 없어요.';
  if (code === 100) return '영상을 찾을 수 없어요 (삭제됐거나 비공개).';
  if (code === 101 || code === 150) return '이 영상은 다른 앱·사이트에서 재생할 수 없어요 (영상 주인이 막았거나, 없는·비공개 영상). 유튜브에서 직접 보거나, 가진 영상 파일로 열어주세요.';
  if (code === 152 || code === 153) return '유튜브가 이 화면에서의 재생을 거부했어요. 앱을 최신으로 업데이트하거나 다른 버전(웹·Windows 앱)에서 열어주세요.';
  return `유튜브 플레이어 오류 (${code})`;
}

/** 제목을 아직 모를 때의 이름 (플레이어가 제목을 알려주면 바꾼다) */
export const YT_DEFAULT_TITLE = '유튜브 영상';
