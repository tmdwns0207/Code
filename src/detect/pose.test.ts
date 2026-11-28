import { describe, expect, it } from 'vitest';
import { fusePose, poseToBox, type PosePoint } from './pose';
import type { Detection } from './tracker';

/** 키 400px, 발이 (cx, foot)에 있는 서 있는 사람의 관절점 */
function standing(cx: number, foot = 800, h = 400): PosePoint[] {
  const pts: PosePoint[] = Array.from({ length: 33 }, () => ({ x: cx, y: foot - h / 2, v: 0.1 }));
  const set = (i: number, x: number, y: number) => (pts[i] = { x, y, v: 0.95 });
  set(0, cx, foot - h * 0.9); // 코
  set(11, cx - h * 0.1, foot - h * 0.8);
  set(12, cx + h * 0.1, foot - h * 0.8);
  set(13, cx - h * 0.15, foot - h * 0.65);
  set(14, cx + h * 0.15, foot - h * 0.65);
  set(23, cx - h * 0.07, foot - h * 0.5);
  set(24, cx + h * 0.07, foot - h * 0.5);
  set(25, cx - h * 0.08, foot - h * 0.27);
  set(26, cx + h * 0.08, foot - h * 0.27);
  set(27, cx - h * 0.08, foot - h * 0.04);
  set(28, cx + h * 0.08, foot - h * 0.04);
  return pts;
}

describe('포즈 보정', () => {
  it('관절점으로 박스: 아래 끝이 발목 근처', () => {
    const p = poseToBox(standing(500))!;
    expect(p.box.y + p.box.h).toBeGreaterThan(790);
    expect(p.box.y + p.box.h).toBeLessThan(830);
    expect(p.box.y).toBeLessThan(450);
    expect(p.torso).not.toBeNull();
  });

  it('겹친 두 사람이 검출기 박스 하나로 합쳐지면 포즈로 둘로 나눈다', () => {
    const merged: Detection = { x: 380, y: 380, w: 300, h: 430, score: 0.8 };
    const poses = [poseToBox(standing(470))!, poseToBox(standing(590))!];
    const out = fusePose([merged], poses, () => undefined);
    expect(out).toHaveLength(2);
    expect(Math.abs(out[0].x + out[0].w / 2 - 470)).toBeLessThan(20);
  });

  it('검출기가 놓친 사람은 포즈로 추가하고, 이미 있는 사람은 하나로 합친다', () => {
    const d: Detection = { x: 420, y: 390, w: 160, h: 420, score: 0.9 };
    const out = fusePose([d], [poseToBox(standing(500))!, poseToBox(standing(1200))!], () => new Float32Array(16).fill(1 / 16));
    expect(out).toHaveLength(2);
    expect(out[0].feat).toBeDefined();
  });
});
