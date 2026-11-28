/** 목록에 보여줄 작은 장면 (JPEG data URL). 그릴 수 없으면 undefined */
export function captureThumb(v: HTMLVideoElement): string | undefined {
  try {
    const c = document.createElement('canvas');
    c.width = 192;
    c.height = Math.round((192 * (v.videoHeight || 9)) / (v.videoWidth || 16));
    c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.7);
  } catch {
    return undefined;
  }
}
