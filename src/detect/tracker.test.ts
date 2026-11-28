import { describe, expect, it } from 'vitest';
import { sampleAt } from '../core/tracks';
import { Tracker, type Detection } from './tracker';

const person = (x: number, y = 300, h = 400): Detection => ({ x, y, w: h * 0.36, h, score: 0.9 });

describe('tracker', () => {
  it('두 사람이 걸어가는 동안 ID를 유지하고, 오래 보인 순서로 ID를 붙인다', () => {
    const tr = new Tracker();
    for (let k = 0; k <= 50; k++) {
      const t = k * 0.2;
      const dets = [person(100 + k * 5)];
      if (k >= 10) dets.push(person(1200 - k * 4, 320, 380));
      tr.update(t, dets);
    }
    const r = tr.result(0.2);
    expect(Object.keys(r)).toEqual(['1', '2']);
    expect(r['1']).toHaveLength(51);
    expect(r['1'][50][1]).toBeCloseTo(350, 0);
    expect(r['2'][0][0]).toBe(2);
  });

  it('1.5초 가려졌다 다시 나타나도 같은 ID', () => {
    const tr = new Tracker();
    for (let k = 0; k <= 40; k++) {
      const t = k * 0.2;
      const hidden = t > 3 && t < 4.5;
      tr.update(t, hidden ? [] : [person(500 + k * 3)]);
    }
    expect(Object.keys(tr.result(0.2))).toEqual(['1']);
  });

  it('4초 사라졌다 같은 자리에 돌아오면 같은 ID, 1초 미만 잡힌 오검출은 버린다', () => {
    const tr = new Tracker();
    for (let k = 0; k <= 60; k++) {
      const t = k * 0.2;
      const dets: Detection[] = [];
      if (t < 3 || t > 7) dets.push(person(500));
      if (k === 20 || k === 21) dets.push(person(1500, 100, 200));
      tr.update(t, dets);
    }
    expect(Object.keys(tr.result(0.2))).toHaveLength(1);
  });

  it('5Hz 샘플에서 한 프레임을 놓쳐도 박스가 이어진다', () => {
    const tr = new Tracker();
    for (let k = 0; k <= 10; k++) if (k !== 5) tr.update(k * 0.2, [person(500)]);
    const s = tr.result(0.2)['1'];
    expect(sampleAt(s, 1.0, 0.44)).not.toBeNull();
  });
});

describe('재식별(색·위치로 잇기)', () => {
  const feat = (hot: number) => {
    const f = new Float32Array(16);
    f[hot] = 0.8;
    f[15] = 0.2;
    return f;
  };
  it('5초 가려졌다 다른 자리에서 나온 같은 색 사람을 잇고, 다른 색 사람과는 잇지 않는다', () => {
    const tr = new Tracker({ expectedMembers: 3 });
    for (let k = 0; k <= 100; k++) {
      const t = k * 0.2;
      const dets: Detection[] = [];
      // 빨강: 0~7초, 12~20초 (가려진 사이 오른쪽으로 이동)
      if (t < 7 || t > 12) dets.push({ ...person(100 + t * 40), feat: feat(0) });
      // 파랑: 0~20초 내내
      dets.push({ ...person(1000 - t * 10, 280, 420), feat: feat(8) });
      // 초록: 0~6초만, 빨강 사라진 자리 근처
      if (t < 6) dets.push({ ...person(1500, 300, 400), feat: feat(4) });
      tr.update(t, dets);
    }
    const r = tr.result(0.2);
    const ids = Object.keys(r);
    expect(ids).toHaveLength(3);
    const red = Object.values(r).find((s) => s[0][1] < 200)!;
    expect(red[red.length - 1][0]).toBeCloseTo(20, 0);
  });
});
