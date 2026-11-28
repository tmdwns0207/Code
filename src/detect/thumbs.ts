// 찾은 사람마다 영상에서 얼굴·몸이 보이는 작은 사진을 잘라 멤버 카드에 보여준다 (누가 누구인지 알아보기용)

import type { Box } from '../core/types';

export interface ThumbRequest {
  id: number;
  t: number;
  box: Box;
}

export async function makeThumbs(videoUrl: string, reqs: ThumbRequest[], signal: AbortSignal): Promise<Record<number, string>> {
  const out: Record<number, string> = {};
  if (reqs.length === 0) return out;
  const v = document.createElement('video');
  v.muted = true;
  v.preload = 'auto';
  v.playsInline = true;
  await new Promise<void>((res, rej) => {
    v.onloadeddata = () => res();
    v.onerror = () => rej(new Error('영상을 열 수 없어요'));
    if (/^https?:/.test(videoUrl)) v.crossOrigin = 'anonymous';
    v.src = videoUrl;
  });
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 152;
  const ctx = c.getContext('2d')!;
  for (const r of reqs) {
    if (signal.aborted) break;
    await new Promise<void>((res) => {
      const done = () => {
        v.removeEventListener('seeked', done);
        res();
      };
      v.addEventListener('seeked', done);
      v.currentTime = r.t;
    });
    // 박스보다 조금 넓게, 카드 비율(128:152)에 맞춰 자른다
    const aspect = c.width / c.height;
    let h = r.box.h * 1.1;
    let w = h * aspect;
    if (w < r.box.w * 1.2) {
      w = r.box.w * 1.2;
      h = w / aspect;
    }
    const cx = r.box.x + r.box.w / 2;
    const cy = r.box.y + r.box.h / 2;
    ctx.fillStyle = '#25272e';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(v, cx - w / 2, cy - h / 2, w, h, 0, 0, c.width, c.height);
    out[r.id] = c.toDataURL('image/jpeg', 0.8);
  }
  v.removeAttribute('src');
  v.load();
  return out;
}
