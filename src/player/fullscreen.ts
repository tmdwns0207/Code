// 연습 화면 전체화면 (브라우저 주소창·작업 표시줄 숨기기)
// - PC·아이패드·안드로이드·Windows 앱: Fullscreen API (사파리는 webkit 접두사)
// - 아이폰 사파리: 웹 페이지 전체화면을 지원하지 않음 → 홈 화면 앱 안내
import { useCallback, useEffect, useState } from 'react';

type WDoc = Document & {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type WEl = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };

const doc = () => document as WDoc;
export const fullscreenSupported = () => !!(doc().fullscreenEnabled || doc().webkitFullscreenEnabled);
export const isFullscreen = () => !!(doc().fullscreenElement || doc().webkitFullscreenElement);
export const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

export async function enterFullscreen(): Promise<boolean> {
  const el = document.documentElement as WEl;
  try {
    if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: 'hide' });
    else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen();
    else return false;
    return true;
  } catch {
    return false;
  }
}

export async function exitFullscreen(): Promise<void> {
  if (!isFullscreen()) return;
  try {
    if (document.exitFullscreen) await document.exitFullscreen();
    else await doc().webkitExitFullscreen?.();
  } catch {
    /* 이미 나간 경우 */
  }
}

/** 전체화면 상태와 토글. 지원하지 않는 기기에서는 안내 문구를 돌려줌 */
export function useFullscreen(notify: (msg: string) => void) {
  const [on, setOn] = useState(isFullscreen);
  useEffect(() => {
    const sync = () => setOn(isFullscreen());
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('webkitfullscreenchange', sync);
    };
  }, []);
  // 연습 화면을 떠나면 전체화면도 끝냄
  useEffect(() => () => void exitFullscreen(), []);

  const toggle = useCallback(async () => {
    if (isFullscreen()) return exitFullscreen();
    if (!fullscreenSupported()) {
      notify(
        isStandalone()
          ? '이 기기는 전체화면을 지원하지 않아요. 지금도 주소창 없이 보이고 있어요'
          : '아이폰은 전체화면을 지원하지 않아요. 공유 → "홈 화면에 추가" 후 열면 주소창 없이 볼 수 있어요',
      );
      return;
    }
    if (!(await enterFullscreen())) notify('전체화면으로 바꿀 수 없어요');
  }, [notify]);

  return { on, toggle, supported: fullscreenSupported() };
}
