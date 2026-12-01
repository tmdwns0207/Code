import { describe, expect, it } from 'vitest';
import { applyRecording, fitCam, putKey, removeNear, zoomAt, type ZoomKey } from './zoomPath';

describe('직접 확대 경로', () => {
  const keys: ZoomKey[] = [
    [10, 100, 100, 200, 400],
    [20, 500, 100, 200, 400],
  ];
  it('지점 사이를 잇고, 앞뒤는 그대로', () => {
    expect(zoomAt([], 5)).toBeNull();
    expect(zoomAt(keys, 0)!.x).toBe(100);
    expect(zoomAt(keys, 30)!.x).toBe(500);
    expect(zoomAt(keys, 15)!.x).toBeCloseTo(300);
    const a = zoomAt(keys, 11)!.x;
    expect(a).toBeGreaterThan(100);
    expect(a).toBeLessThan(140); // 천천히 출발
  });
  it('같은 순간 지점은 바꾸고, 가까운 지점 지우기', () => {
    const k = putKey(keys, [10.1, 0, 0, 50, 50]);
    expect(k).toHaveLength(2);
    expect(k[0][1]).toBe(0);
    expect(removeNear(k, 19.8)).toHaveLength(1);
    expect(removeNear(k, 15)).toHaveLength(2);
  });
  it('기록한 범위만 바꾸고 촘촘한 점은 줄인다', () => {
    const rec: ZoomKey[] = [];
    for (let t = 12; t <= 14; t += 0.05) rec.push([t, 300 + Math.sin(t * 40) * 5, 100, 200, 400]);
    const k = applyRecording([...keys, [13, 0, 0, 10, 10]], rec);
    expect(k.some((x) => x[1] === 0)).toBe(false);
    expect(k[0][0]).toBe(10);
    expect(k[k.length - 1][0]).toBe(20);
    expect(k.length).toBeLessThan(16);
  });
  it('박스를 화면 비율에 맞춰 영상 안에서 보기', () => {
    const c = fitCam({ x: 0, y: 0, w: 100, h: 300, conf: 1 }, 400, 300, 1280, 720);
    expect(c.vh).toBe(300);
    expect(c.cx).toBe(200); // 왼쪽 끝에 붙임
    expect(c.cy).toBe(150);
    const big = fitCam({ x: 0, y: 0, w: 2000, h: 2000, conf: 1 }, 400, 300, 1280, 720);
    expect(big.vh).toBe(720);
  });
});
