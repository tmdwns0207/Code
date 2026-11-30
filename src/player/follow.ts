// 따라가기(확대) 화면이 다른 사람만 비추지 않게: 따라가는 멤버가 다른 사람과 붙어 있어
// 추적이 헷갈릴 수 있는 순간에는 붙어 있는 사람까지 함께 담기게 화면을 살짝 넓힌다.
// (한 사람을 골라 확대했다가 틀리면 화면이 엉뚱한 사람만 비추게 되므로, 확실해질 때까지 둘 다 보여 준다)
// 박스를 앞뒤 시간으로 메운 순간(가려져 안 보이던 때)도 위치가 불확실하므로 조금 넓힌다.

import type { Box } from '../core/types';

export interface BoxSource {
  smoothBox(memberId: number, t: number): Box | null;
  box(memberId: number, t: number): Box | null;
}

/** 두 사람이 붙어 있는지 (앞뒤로 겹치거나 옆에 바짝) */
function touching(a: Box, b: Box): boolean {
  const h = (a.h + b.h) / 2;
  return Math.abs(a.x + a.w / 2 - (b.x + b.w / 2)) < (a.w + b.w) * 0.6 && Math.abs(a.y + a.h - (b.y + b.h)) < 0.35 * h;
}

function union(a: Box, b: Box): Box {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y, conf: Math.min(a.conf, b.conf) };
}

/**
 * 따라가기 화면이 담을 영역.
 * - 평소: 그 멤버의 부드러운 박스
 * - 앞뒤 0.4초 안에 다른 멤버와 붙어 있으면: 붙어 있는 사람까지 합친 영역
 * - 가려져 메운 구간이면: 박스를 위아래·좌우로 조금 넓힘
 */
export function followBox(src: BoxSource, memberIds: number[], id: number, t: number): Box | null {
  const me = src.smoothBox(id, t);
  if (!me) return null;
  let area = me;
  for (const other of memberIds) {
    if (other === id) continue;
    let close = false;
    for (const dt of [-0.4, -0.2, 0, 0.2, 0.4]) {
      const a = src.box(id, t + dt);
      const b = src.box(other, t + dt);
      if (a && b && touching(a, b)) {
        close = true;
        break;
      }
    }
    if (!close) continue;
    const ob = src.smoothBox(other, t);
    if (ob) area = union(area, ob);
  }
  const raw = src.box(id, t);
  if (raw && raw.conf <= 0.05) {
    // 가려져 앞뒤로 메운 위치: 불확실하니 조금 넓게
    const g = 0.25;
    area = { x: area.x - area.w * g, y: area.y - area.h * g * 0.5, w: area.w * (1 + 2 * g), h: area.h * (1 + g), conf: area.conf };
  }
  return area;
}
