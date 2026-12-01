// 연습 화면 전체화면 (브라우저 주소창·작업 표시줄 숨기기)
// - PC·아이패드·안드로이드·Windows 앱: Fullscreen API (사파리는 webkit 접두사)
// - 아이폰 사파리: 웹 페이지 전체화면을 지원하지 않음 → 화면 안에서 영상만 크게 (크게 보기)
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

/** 전체화면 상태와 토글. 지원하지 않는 기기(아이폰)는 화면 안에서 영상만 크게 보여 준다 */
export function useFullscreen(notify: (msg: string) => void) {
  const [on, setOn] = useState(isFullscreen);
  const [pseudo, setPseudo] = useState(false);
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
    if (pseudo) return setPseudo(false);
    if (!fullscreenSupported() || !(await enterFullscreen())) {
      setPseudo(true);
      if (!isStandalone() && !fullscreenSupported()) notify('주소창까지 숨기려면 공유 → "홈 화면에 추가" 후 열어주세요');
    }
  }, [notify, pseudo]);
  const exit = useCallback(() => {
    setPseudo(false);
    void exitFullscreen();
  }, []);

  return { on: on || pseudo, toggle, exit, supported: fullscreenSupported() };
}
