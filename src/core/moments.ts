// "누가 누구?" 확인할 순간 찾기: 추적이 틀리기 쉬운 곳만 골라 사용자에게 보여준다.
// - 맞닿음: 두 멤버 이상이 겹치거나 교차한 구간 (끝난 직후에 이름이 바뀌었을 수 있음)
// - 다시 나타남: 1초 넘게 안 보이다가 다시 잡힌 순간 (다른 사람으로 이어졌을 수 있음)

import { TrackResolver } from './tracks';
import type { Analysis, Box } from './types';

export interface Moment {
  key: string;
  kind: 'contact' | 'reappear';
  /** 겹침이 시작된 시각 (교환을 적용할 시각) */
  start: number;
  /** 겹침이 끝난 시각 (확인용 화면을 보여줄 시각) */
  end: number;
  ids: number[];
}

const STEP = 0.1;

function close(a: Box, b: Box): boolean {
  return Math.abs(a.x + a.w / 2 - (b.x + b.w / 2)) < 0.75 * Math.max(a.w, b.w) && Math.abs(a.y + a.h - (b.y + b.h)) < 0.45 * Math.max(a.h, b.h);
}

export function momentKey(kind: string, start: number, ids: number[]): string {
  return `${kind}:${Math.round(start * 10)}:${[...ids].sort((x, y) => x - y).join('-')}`;
}

export function findMoments(a: Analysis, memberIds: number[], limit = 40): Moment[] {
  const r = new TrackResolver(a);
  const dur = a.project.video.duration;
  const out: Moment[] = [];

  // 맞닿음: 프레임마다 가까운 멤버 쌍을 묶어 구간으로
  let open: { start: number; last: number; ids: Set<number> } | null = null;
  for (let t = 0; t <= dur + STEP; t += STEP) {
    const boxes = t <= dur ? memberIds.map((id) => ({ id, b: r.box(id, t) })).filter((x): x is { id: number; b: Box } => !!x.b) : [];
    const touching = new Set<number>();
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++)
        if (close(boxes[i].b, boxes[j].b)) {
          touching.add(boxes[i].id);
          touching.add(boxes[j].id);
        }
    if (touching.size) {
      if (open && t - open.last <= 0.5) {
        touching.forEach((id) => open!.ids.add(id));
        open.last = t;
      } else {
        if (open) out.push(contact(open));
        open = { start: t, last: t, ids: touching };
      }
    }
  }
  if (open) out.push(contact(open));

  // 다시 나타남
  for (const id of memberIds) {
    let lastSeen: number | null = null;
    for (let t = 0; t <= dur; t += STEP) {
      const b = r.box(id, t);
      if (b) {
        if (lastSeen !== null && t - lastSeen > 1.0) {
          out.push({ key: momentKey('reappear', t, [id]), kind: 'reappear', start: Math.round(t * 10) / 10, end: Math.round(t * 10) / 10, ids: [id] });
        }
        lastSeen = t;
      }
    }
  }

  // 아주 짧게 스친 맞닿음(0.3초 미만)은 대부분 문제없어 뒤로 미룬다
  return out
    .sort((x, y) => x.start - y.start)
    .filter((m, i, arr) => i === 0 || m.key !== arr[i - 1].key)
    .slice(0, limit);
}

function contact(o: { start: number; last: number; ids: Set<number> }): Moment {
  const ids = [...o.ids].sort((x, y) => x - y);
  const start = Math.round(o.start * 10) / 10;
  return { key: momentKey('contact', start, ids), kind: 'contact', start, end: Math.round(o.last * 10) / 10, ids };
}
