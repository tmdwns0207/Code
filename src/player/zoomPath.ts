// 직접 확대: 사용자가 몇몇 시점에 "여기를 크게 보기" 박스를 정해 두면, 그 사이를 부드럽게 이어 확대한다.
// 자동 사람 찾기와 달리 틀릴 일이 없고, 유튜브 영상에도 쓸 수 있다.
// 지점 = [시간, x, y, w, h] (영상 픽셀 좌표)

import type { Box } from '../core/types';
import type { Cam } from './render';

export type ZoomKey = [number, number, number, number, number];

/** 지점 시간 순 정렬 + 소수 둘째 자리로 */
export function normalizeKeys(keys: ZoomKey[]): ZoomKey[] {
  const r = (n: number) => Math.round(n * 100) / 100;
  return keys
    .filter((k) => k.every((v) => Number.isFinite(v)) && k[3] > 0 && k[4] > 0)
    .map((k) => k.map(r) as ZoomKey)
    .sort((a, b) => a[0] - b[0]);
}

/** 앞뒤를 천천히 출발·도착하게 (지점 사이 이동이 부드럽게) */
const ease = (u: number) => u * u * (3 - 2 * u);

/** t 순간에 볼 박스. 첫 지점 전·마지막 지점 뒤는 그 지점 그대로 */
export function zoomAt(keys: ZoomKey[], t: number): Box | null {
  if (!keys.length) return null;
  const box = (k: ZoomKey): Box => ({ x: k[1], y: k[2], w: k[3], h: k[4], conf: 1 });
  if (t <= keys[0][0]) return box(keys[0]);
  const last = keys[keys.length - 1];
  if (t >= last[0]) return box(last);
  let lo = 0;
  let hi = keys.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid][0] <= t) lo = mid;
    else hi = mid;
  }
  const a = keys[lo];
  const b = keys[hi];
  // 기록한 경로처럼 촘촘한 지점은 그대로 잇고, 멀리 떨어진 지점 사이는 천천히 출발·도착
  const span = b[0] - a[0];
  const u0 = span > 0 ? (t - a[0]) / span : 1;
  const u = span > 0.6 ? ease(u0) : u0;
  const lerp = (i: number) => a[i] + (b[i] - a[i]) * u;
  return { x: lerp(1), y: lerp(2), w: lerp(3), h: lerp(4), conf: 1 };
}

/** 한 지점 넣기: 같은 순간(±tol초)의 지점은 바꾼다 */
export function putKey(keys: ZoomKey[], k: ZoomKey, tol = 0.15): ZoomKey[] {
  return normalizeKeys([...keys.filter((x) => Math.abs(x[0] - k[0]) > tol), k]);
}

/** 가장 가까운 지점 하나 지우기 (±tol초 안에 없으면 그대로) */
export function removeNear(keys: ZoomKey[], t: number, tol = 0.5): ZoomKey[] {
  let best = -1;
  let bd = Infinity;
  keys.forEach((k, i) => {
    const d = Math.abs(k[0] - t);
    if (d <= tol && d < bd) {
      bd = d;
      best = i;
    }
  });
  return best < 0 ? keys : keys.filter((_, i) => i !== best);
}

/**
 * 재생하며 따라간 기록으로 그 시간 범위의 지점을 바꾼다.
 * 손떨림을 줄이려고 앞뒤 평균을 내고, 0.2초 간격으로 줄인다.
 */
export function applyRecording(keys: ZoomKey[], rec: ZoomKey[]): ZoomKey[] {
  if (rec.length === 0) return keys;
  const s = [...rec].sort((a, b) => a[0] - b[0]);
  const smooth: ZoomKey[] = s.map((k, i) => {
    const win = s.slice(Math.max(0, i - 2), i + 3);
    const avg = (j: number) => win.reduce((acc, w) => acc + w[j], 0) / win.length;
    return [k[0], avg(1), avg(2), k[3], k[4]];
  });
  const thin: ZoomKey[] = [];
  for (const k of smooth) if (!thin.length || k[0] - thin[thin.length - 1][0] >= 0.2) thin.push(k);
  const lastRec = smooth[smooth.length - 1];
  if (thin[thin.length - 1] !== lastRec) thin.push(lastRec);
  const t0 = thin[0][0] - 0.05;
  const t1 = thin[thin.length - 1][0] + 0.05;
  return normalizeKeys([...keys.filter((k) => k[0] < t0 || k[0] > t1), ...thin]);
}

/** 가운데 점과 높이로 박스 (사람 모양으로 세로가 긴 박스) */
export function boxAround(cx: number, cy: number, h: number, W: number, H: number): Box {
  const hh = Math.max(40, Math.min(H, h));
  const w = Math.min(W, hh * 0.5);
  return { x: cx - w / 2, y: cy - hh / 2, w, h: hh, conf: 1 };
}

/** 박스가 화면에 꽉 차게(가로세로 비율은 화면에 맞춰 넓힘) 보는 카메라 */
export function fitCam(b: Box, cw: number, ch: number, W: number, H: number): Cam {
  const aspect = cw / Math.max(1, ch);
  let vh = Math.max(b.h, b.w / aspect, Math.min(H, 120));
  vh = Math.min(vh, H);
  const vw = vh * aspect;
  let cx = b.x + b.w / 2;
  let cy = b.y + b.h / 2;
  cx = vw < W ? Math.max(vw / 2, Math.min(W - vw / 2, cx)) : W / 2;
  cy = vh < H ? Math.max(vh / 2, Math.min(H - vh / 2, cy)) : H / 2;
  return { cx, cy, vh };
}
