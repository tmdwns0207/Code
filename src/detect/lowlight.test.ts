import { describe, expect, it } from 'vitest';
import { applyBoost, boostFor, isDark, lightStats, smoothBoost } from './lowlight';

const frame = (v: number, n = 1000) => {
  const d = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) d.set([v, v, v, 255], i * 4);
  return d;
};

describe('어두운 영상 보정', () => {
  it('밝은 화면은 보정하지 않음', () => {
    const s = lightStats(frame(150));
    expect(isDark(s)).toBe(false);
    expect(boostFor(s)).toBeNull();
  });
  it('어두운 화면은 밝게 (색 비율은 그대로)', () => {
    // 0~60 사이 어두운 값이 고르게 있는 화면
    const d = new Uint8ClampedArray(1000 * 4);
    for (let i = 0; i < 1000; i++) {
      const v = Math.round((i / 999) * 60);
      d.set([v, v, v, 255], i * 4);
    }
    d.set([40, 20, 10, 255], 0);
    const b = boostFor(lightStats(d))!;
    expect(b).not.toBeNull();
    const mid = 500 * 4;
    const before = d[mid];
    applyBoost(d, b);
    expect(d[mid]).toBeGreaterThan(before * 2);
    // 빨강 > 초록 > 파랑 순서 유지
    expect(d[0]).toBeGreaterThan(d[1]);
    expect(d[1]).toBeGreaterThan(d[2]);
  });
  it('보정 값은 천천히 바뀐다', () => {
    const a = { lo: 0, hi: 0.4, gamma: 0.6 };
    const b = { lo: 0, hi: 0.5, gamma: 0.7 };
    const m = smoothBoost(a, b)!;
    expect(m.gamma).toBeGreaterThan(0.6);
    expect(m.gamma).toBeLessThan(0.7);
  });
});
