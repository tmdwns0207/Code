import type { Beats } from './types';

export function beatIndexAt(times: number[], t: number): number {
  let lo = 0;
  let hi = times.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t + 1e-6) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

export function nearestBeatIndex(times: number[], t: number): number {
  if (times.length === 0) return -1;
  const i = beatIndexAt(times, t);
  if (i < 0) return 0;
  if (i >= times.length - 1) return times.length - 1;
  return t - times[i] <= times[i + 1] - t ? i : i + 1;
}

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

/** 현재 8카운트 중 몇 번째(1~8)인지. 첫 박 이전이면 null */
export function countAt(beats: Beats | undefined, t: number): number | null {
  if (!beats || beats.times.length === 0) return null;
  const idx = beatIndexAt(beats.times, t);
  if (idx < 0) return null;
  const one = nearestBeatIndex(beats.times, beats.countOneAt);
  return mod(idx - one, 8) + 1;
}

/** n카운트(박) 앞/뒤로 이동한 시간. 박 안에서의 위치는 유지한다 */
export function shiftByCounts(beats: Beats | undefined, t: number, n: number, duration: number): number {
  if (!beats || beats.times.length < 2) {
    return Math.max(0, Math.min(duration, t + n * 0.5));
  }
  const times = beats.times;
  const idx = Math.max(0, beatIndexAt(times, t));
  const frac = Math.max(0, t - times[idx]);
  const target = Math.max(0, Math.min(times.length - 1, idx + n));
  return Math.max(0, Math.min(duration, times[target] + frac));
}

/** 8카운트 한 번에 걸리는 시간(초) */
export function eightCountDuration(beats: Beats | undefined): number {
  if (!beats || beats.bpm <= 0) return 4;
  return (60 / beats.bpm) * 8;
}

export function makeBeatGrid(bpm: number, firstBeat: number, duration: number): Beats {
  const step = 60 / bpm;
  const times: number[] = [];
  for (let t = firstBeat; t <= duration + 1e-6; t += step) times.push(Math.round(t * 1000) / 1000);
  return { bpm, times, countOneAt: times[0] ?? firstBeat };
}

/** 탭한 시각들에서 BPM 추정 (간격 중앙값) */
export function bpmFromTaps(taps: number[]): number | null {
  if (taps.length < 4) return null;
  const d: number[] = [];
  for (let i = 1; i < taps.length; i++) d.push(taps[i] - taps[i - 1]);
  d.sort((a, b) => a - b);
  const med = d[Math.floor(d.length / 2)];
  if (med <= 0.2 || med > 2) return null;
  return Math.round((60 / med) * 10) / 10;
}
