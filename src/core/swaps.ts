// 동선이 교차할 때 추적 ID가 뒤바뀐 지점을 찾아 "A↔B 교환" 제안을 만든다.
// 두 멤버가 겹치는 순간 앞뒤 속도를 비교해, 서로 바꿨을 때 움직임이 더 자연스러우면 제안한다.

import { TrackResolver, boxCenter } from './tracks';
import type { Analysis, Box } from './types';

export interface SwapSuggestion {
  at: number;
  a: number;
  b: number;
  key: string;
}

const STEP = 0.1;

function velocity(r: TrackResolver, id: number, t0: number, t1: number): [number, number] | null {
  const b0 = r.box(id, t0);
  const b1 = r.box(id, t1);
  if (!b0 || !b1) return null;
  const [x0, y0] = boxCenter(b0);
  const [x1, y1] = boxCenter(b1);
  const dt = t1 - t0;
  return [(x1 - x0) / dt, (y1 - y0) / dt];
}

function dist(a: [number, number], b: [number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function close(a: Box, b: Box): boolean {
  const ax = a.x + a.w / 2;
  const bx = b.x + b.w / 2;
  const footA = a.y + a.h;
  const footB = b.y + b.h;
  return Math.abs(ax - bx) < 0.6 * ((a.w + b.w) / 2) && Math.abs(footA - footB) < 0.5 * ((a.h + b.h) / 2);
}

export function swapKey(at: number, a: number, b: number): string {
  const [x, y] = a < b ? [a, b] : [b, a];
  return `${Math.round(at)}:${x}-${y}`;
}

export function suggestSwaps(analysis: Analysis, memberIds: number[], dismissed: string[] = []): SwapSuggestion[] {
  const r = new TrackResolver(analysis);
  const dur = analysis.project.video.duration;
  const out: SwapSuggestion[] = [];
  const skip = new Set(dismissed);
  for (let i = 0; i < memberIds.length; i++) {
    for (let j = i + 1; j < memberIds.length; j++) {
      const A = memberIds[i];
      const B = memberIds[j];
      let runStart = -1;
      for (let t = 0; t <= dur + STEP; t += STEP) {
        const ba = t <= dur ? r.box(A, t) : null;
        const bb = t <= dur ? r.box(B, t) : null;
        const isClose = !!(ba && bb && close(ba, bb));
        if (isClose && runStart < 0) runStart = t;
        if (!isClose && runStart >= 0) {
          const tm = Math.round(((runStart + t - STEP) / 2) * 10) / 10;
          runStart = -1;
          // 이미 그 근처에 교환이 있으면 건너뜀
          if (analysis.idFixes.some((f) => Math.abs(f.at - tm) < 1 && f.swap.includes(A) && f.swap.includes(B))) continue;
          const vaB = velocity(r, A, tm - 1.0, tm - 0.3);
          const vbB = velocity(r, B, tm - 1.0, tm - 0.3);
          const vaA = velocity(r, A, tm + 0.3, tm + 1.0);
          const vbA = velocity(r, B, tm + 0.3, tm + 1.0);
          if (!vaB || !vbB || !vaA || !vbA) continue;
          const keep = dist(vaB, vaA) + dist(vbB, vbA);
          const swap = dist(vaB, vbA) + dist(vbB, vaA);
          if (keep > 80 && swap < keep * 0.5) {
            const key = swapKey(tm, A, B);
            if (!skip.has(key)) out.push({ at: tm, a: A, b: B, key });
          }
        }
      }
    }
  }
  return out.sort((x, y) => x.at - y.at);
}
