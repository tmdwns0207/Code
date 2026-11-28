import { describe, expect, it } from 'vitest';
import { CutDetector, frameSignature } from './scene';

function img(fill: (x: number, y: number) => [number, number, number], w = 32, h = 18): ImageData {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fill(x, y);
      const i = (y * w + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  return { data, width: w, height: h, colorSpace: 'srgb' } as ImageData;
}

describe('장면 전환 감지', () => {
  it('사람이 조금 움직이는 건 컷이 아니고, 화면이 통째로 바뀌면 컷', () => {
    const stage = (shift: number) => img((x, y) => (Math.abs(x - 10 - shift) < 2 && y > 5 ? [220, 120, 90] : [40, 42, 50]));
    const close = img((x) => (x < 16 ? [200, 180, 160] : [90, 60, 140]));
    const c = new CutDetector();
    const res = [0, 1, 2, 3, 4].map((s) => c.push(frameSignature(stage(s))));
    expect(res.some(Boolean)).toBe(false);
    expect(c.push(frameSignature(close))).toBe(true);
    expect(c.push(frameSignature(close))).toBe(false);
  });
});
