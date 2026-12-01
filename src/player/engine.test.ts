import { describe, expect, it } from 'vitest';
import type { Clock } from './clock';
import { PlayerEngine } from './engine';

class FakeClock implements Clock {
  t = 0;
  paused = true;
  rate = 1;
  constructor(readonly duration: number) {}
  currentTime() {
    return this.t;
  }
  async play() {
    this.paused = false;
  }
  pause() {
    this.paused = true;
  }
  seek(t: number) {
    this.t = t;
  }
  setRate(r: number) {
    this.rate = r;
  }
  onFrame() {
    return () => {};
  }
  dispose() {}
}

const sections = [
  { name: '인트로', start: 0 },
  { name: '1절', start: 10 },
  { name: '후렴', start: 30 },
];

describe('연습 엔진', () => {
  it('반복 횟수를 채우면 멈추고, 앞뒤 여유만큼 더 재생', async () => {
    const c = new FakeClock(100);
    const e = new PlayerEngine(c, sections, 100);
    e.setLoopTimes(3);
    e.setLoopPad(1);
    e.loopSection(1); // 10~30, 여유 1초 → 9~31
    expect(c.t).toBe(9);
    await e.togglePlay();
    for (let k = 1; k <= 3; k++) {
      expect(e.settings.loopCount).toBe(k);
      c.t = 31;
      e.tick();
      expect(c.t).toBe(9);
    }
    expect(c.paused).toBe(true);
    expect(e.settings.loopCount).toBe(1);
    expect(e.settings.loopOn).toBe(true);
  });

  it('같은 구간을 다시 반복하면 끄고, 구간 밖으로 이동하면 반복이 꺼진다', () => {
    const c = new FakeClock(100);
    const e = new PlayerEngine(c, sections, 100);
    e.setLoopPad(0);
    e.loopSection(2);
    expect(e.settings.loop).toEqual({ a: 30, b: 100 });
    e.loopSection(2);
    expect(e.settings.loopOn).toBe(false);
    e.loopSection(0);
    e.seek(50);
    expect(e.settings.loopOn).toBe(false);
  });

  it('다음·이전 구간, 구간이 없으면 10초 이동', () => {
    const c = new FakeClock(100);
    const e = new PlayerEngine(c, sections, 100);
    c.t = 12;
    e.jumpSection(1);
    expect(c.t).toBe(30);
    e.jumpSection(-1);
    expect(c.t).toBe(10);
    const e2 = new PlayerEngine(new FakeClock(100), [], 100);
    e2.jumpSection(1);
    expect(e2.clock.currentTime()).toBe(10);
  });

  it('속도 단계', () => {
    const c = new FakeClock(100);
    const e = new PlayerEngine(c, [], 100);
    e.setRate(1);
    e.rateStep(-1);
    expect(c.rate).toBe(0.75);
    e.rateStep(1);
    e.rateStep(1);
    expect(c.rate).toBe(1.25);
  });
});
