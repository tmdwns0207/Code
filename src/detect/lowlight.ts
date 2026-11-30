// 어두운 영상 보정: 검출 전에 프레임 밝기를 재서, 어두우면 밝기 범위를 넓히고(레벨) 감마로 중간 밝기를 끌어올린다.
// 연습실 조명이 약하거나 무대 조명이 어두운 곡에서 사람 검출이 크게 떨어지는 것을 막는다.
// 프레임마다 값이 튀면 깜빡이듯 보여 검출이 불안정해지므로, 보정 값은 천천히 바꾼다.

export interface LightStats {
  /** 평균 밝기 0~1 */
  mean: number;
  /** 어두운 쪽 2%, 밝은 쪽 98% 밝기 */
  lo: number;
  hi: number;
}

/** 밝기 통계 (픽셀을 듬성듬성 본다) */
export function lightStats(data: Uint8ClampedArray, step = 7): LightStats {
  const hist = new Uint32Array(256);
  let n = 0;
  let sum = 0;
  for (let i = 0; i < data.length; i += 4 * step) {
    // 밝기(BT.601)
    const y = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    hist[y]++;
    sum += y;
    n++;
  }
  if (!n) return { mean: 0.5, lo: 0, hi: 1 };
  const pick = (q: number) => {
    let acc = 0;
    const target = n * q;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= target) return v / 255;
    }
    return 1;
  };
  return { mean: sum / n / 255, lo: pick(0.02), hi: pick(0.98) };
}

export interface Boost {
  lo: number;
  hi: number;
  gamma: number;
}

/** 이만큼 어두우면 보정한다 */
export function isDark(s: LightStats): boolean {
  return s.mean < 0.3 || s.hi < 0.55;
}

export interface BoostOptions {
  /** 밝은 쪽 끝을 이 밝기까지 끌어올림(레벨) — 1이면 끝까지 */
  stretch: number;
  /** 보정 후 평균 밝기 목표 */
  target: number;
  /** 감마 하한 (작을수록 세게) */
  gammaMin: number;
}

export const DEFAULT_BOOST: BoostOptions = { stretch: 1, target: 0.42, gammaMin: 0.35 };

/** 통계 → 보정 값. 밝은 영상이면 null */
export function boostFor(s: LightStats, o: BoostOptions = DEFAULT_BOOST): Boost | null {
  if (!isDark(s)) return null;
  const lo = Math.min(s.lo, 0.15);
  // 밝은 쪽 끝을 1까지 다 늘리지 않고 stretch 만큼만 (잡음이 덜 커지게)
  const hiRaw = Math.max(lo + 0.15, s.hi);
  const hi = hiRaw + (1 - hiRaw) * (1 - o.stretch);
  const m = Math.min(0.95, Math.max(0.02, (s.mean - lo) / (hi - lo)));
  const gamma = Math.min(1, Math.max(o.gammaMin, Math.log(o.target) / Math.log(m)));
  return { lo, hi, gamma };
}

/** 보정 값을 천천히 따라가게 (깜빡임 방지). 컷 직후처럼 크게 바뀌면 바로 맞춘다 */
export function smoothBoost(prev: Boost | null, next: Boost | null, k = 0.3): Boost | null {
  if (!next) return prev && prev.gamma < 0.97 ? { lo: prev.lo * (1 - k), hi: prev.hi + (1 - prev.hi) * k, gamma: prev.gamma + (1 - prev.gamma) * k } : null;
  if (!prev || Math.abs(prev.gamma - next.gamma) > 0.3) return next;
  return { lo: prev.lo + (next.lo - prev.lo) * k, hi: prev.hi + (next.hi - prev.hi) * k, gamma: prev.gamma + (next.gamma - prev.gamma) * k };
}

/** 픽셀에 보정 적용 (RGB 각각 같은 곡선 → 색상은 그대로, 밝기만 올라감) */
export function applyBoost(data: Uint8ClampedArray, b: Boost): void {
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    const x = Math.min(1, Math.max(0, (v / 255 - b.lo) / (b.hi - b.lo)));
    lut[v] = Math.round(Math.pow(x, b.gamma) * 255);
  }
  for (let i = 0; i < data.length; i += 4) {
    data[i] = lut[data[i]];
    data[i + 1] = lut[data[i + 1]];
    data[i + 2] = lut[data[i + 2]];
  }
}
