import { describe, expect, it } from 'vitest';
import { audienceMask } from './audience';

const H = 1080;
const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h, score: 0.9 });

describe('관객 거르기 (서버 test_audience.py 와 같은 사례)', () => {
  it('앞줄 머리·카메라 바로 앞 사람은 관객', () => {
    const members = [0, 1, 2, 3, 4].map((i) => box(300 + i * 300, 300, 150, 380));
    const dets = [...members, box(200, 790, 180, 290), box(900, 820, 200, 260), box(60, 238, 287, 820)];
    expect(audienceMask(dets, 1920, H)).toEqual([false, false, false, false, false, true, true, true]);
  });
  it('확대 화면(모두 잘림)은 아무도 빼지 않음', () => {
    expect(audienceMask([box(100, 200, 400, 880), box(700, 150, 420, 930)], 1920, H)).toEqual([false, false]);
  });
  it('무대 앞으로 나온 멤버는 남김', () => {
    expect(audienceMask([box(300, 300, 150, 380), box(700, 310, 150, 380), box(1000, 260, 190, 500)], 1920, H)).toEqual([false, false, false]);
  });
});

import { audienceTrackIds } from './audience';
import { Tracker } from './tracker';
import { evaluate, SCENARIOS, simulate } from './bench/sim';

describe('이미 분석한 결과에서 관객 ID 찾기', () => {
  it('관객 ID는 찾고 멤버 ID는 건드리지 않음', () => {
    const sc = SCENARIOS.find((s) => s.name === '관객 있음')!;
    const frames = simulate(sc);
    // 관객 거르기 없이 분석한 예전 결과를 흉내
    const tr = new Tracker({ expectedMembers: 5 });
    for (const f of frames) tr.update(f.t, f.dets, { cut: f.cut });
    const out = tr.result(0.2);
    const found = new Set(audienceTrackIds(out, 1080).map(String));
    const kept = Object.fromEntries(Object.entries(out).filter(([k]) => !found.has(k)));
    const before = evaluate(frames, out);
    const after = evaluate(frames, kept);
    console.log(`관객 ID ${before.audienceIds}개 중 ${before.audienceIds - after.audienceIds}개 찾음 · 따라감 ${(before.correctFollow * 100).toFixed(1)}% → ${(after.correctFollow * 100).toFixed(1)}%`);
    expect(after.audienceIds).toBeLessThan(before.audienceIds);
    // 멤버를 잘못 빼면 따라감 비율이 떨어진다
    expect(after.correctFollow).toBeGreaterThanOrEqual(before.correctFollow - 0.005);
  });
});
