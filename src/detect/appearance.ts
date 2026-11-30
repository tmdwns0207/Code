// 재식별(Re-ID)용 겉모습 특징: 사람 박스를 머리·상의·하의 세 부분으로 나눠 부분마다 색 분포(색상 12칸 + 무채색 밝기 4칸)
// 아이돌 무대는 의상이 같거나 비슷한 경우가 많다. 그래도 머리색·하의는 다른 경우가 많아,
// 부분별로 비교하면 몸통 색 하나만 볼 때보다 사람을 더 잘 구분한다. 위치·움직임과 함께 쓴다.

/** 한 부분의 칸 수 */
export const BINS = 16;
/** 머리, 상의, 하의 */
export const PARTS = 3;
export const FEAT_LEN = BINS * PARTS;

/** 부분별 세로 범위(박스 높이 비율)와 가로로 볼 가운데 폭 */
const REGIONS: { y0: number; y1: number; wFrac: number }[] = [
  { y0: 0.02, y1: 0.17, wFrac: 0.5 }, // 머리(머리카락·얼굴)
  { y0: 0.2, y1: 0.55, wFrac: 0.6 }, // 상의
  { y0: 0.58, y1: 0.92, wFrac: 0.5 }, // 하의
];
/** 비교할 때 부분별 기본 무게 (영상마다 사람 사이 차이가 큰 부분을 따로 재서 바꿔 쓴다: partWeights) */
export const DEFAULT_WEIGHTS = [0.34, 0.4, 0.26];

function histInto(f: Float32Array, off: number, img: ImageData, x0f: number, y0f: number, x1f: number, y1f: number) {
  const x0 = Math.max(0, Math.floor(x0f));
  const x1 = Math.min(img.width, Math.ceil(x1f));
  const y0 = Math.max(0, Math.floor(y0f));
  const y1 = Math.min(img.height, Math.ceil(y1f));
  if (x1 - x0 < 2 || y1 - y0 < 2) return;
  const stepX = Math.max(1, Math.floor((x1 - x0) / 20));
  const stepY = Math.max(1, Math.floor((y1 - y0) / 14));
  const d = img.data;
  for (let yy = y0; yy < y1; yy += stepY) {
    for (let xx = x0; xx < x1; xx += stepX) {
      const i = (yy * img.width + xx) * 4;
      const r = d[i] / 255;
      const g = d[i + 1] / 255;
      const b = d[i + 2] / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const s = max === 0 ? 0 : (max - min) / max;
      if (s < 0.25 || max < 0.15) {
        f[off + 12 + Math.min(3, Math.floor(max * 4))] += 1;
      } else {
        let hue: number;
        if (max === r) hue = ((g - b) / (max - min) + 6) % 6;
        else if (max === g) hue = (b - r) / (max - min) + 2;
        else hue = (r - g) / (max - min) + 4;
        f[off + Math.min(11, Math.floor(hue * 2))] += 1;
      }
    }
  }
}

/** 사람 박스 → 머리·상의·하의 색 특징 (각 부분 합이 1, 화면 밖 부분은 0) */
export function colorFeature(img: ImageData, x: number, y: number, w: number, h: number): Float32Array {
  const f = new Float32Array(FEAT_LEN);
  REGIONS.forEach((r, k) => {
    const cx = x + w / 2;
    histInto(f, k * BINS, img, cx - (w * r.wFrac) / 2, y + h * r.y0, cx + (w * r.wFrac) / 2, y + h * r.y1);
  });
  return normalize(f);
}

/** 부분마다 합이 1이 되게 (비어 있는 부분은 0으로 둔다) */
export function normalize(f: Float32Array): Float32Array {
  const parts = f.length === FEAT_LEN ? PARTS : 1;
  const len = f.length / parts;
  for (let k = 0; k < parts; k++) {
    let sum = 0;
    for (let i = k * len; i < (k + 1) * len; i++) sum += f[i];
    if (sum > 0) for (let i = k * len; i < (k + 1) * len; i++) f[i] /= sum;
  }
  return f;
}

function bhattacharyya(a: ArrayLike<number>, b: ArrayLike<number>, from: number, to: number): number | null {
  let sa = 0;
  let sb = 0;
  let bc = 0;
  for (let i = from; i < to; i++) {
    sa += a[i];
    sb += b[i];
    bc += Math.sqrt(Math.max(0, a[i]) * Math.max(0, b[i]));
  }
  if (sa < 1e-6 || sb < 1e-6) return null;
  return Math.max(0, 1 - bc / Math.sqrt(sa * sb));
}

/** 한 부분만의 거리 (비어 있으면 null) */
export function partDistance(a: ArrayLike<number>, b: ArrayLike<number>, k: number): number | null {
  return bhattacharyya(a, b, k * BINS, (k + 1) * BINS);
}

/** 0(같음) ~ 1(전혀 다름). 부분별 거리를 무게대로 평균 (한쪽이라도 비어 있는 부분은 뺀다) */
export function featDistance(a: Float32Array | number[], b: Float32Array | number[], weights: readonly number[] = DEFAULT_WEIGHTS): number {
  if (a.length !== FEAT_LEN || b.length !== FEAT_LEN) return bhattacharyya(a, b, 0, Math.min(a.length, b.length)) ?? 0.3;
  let sum = 0;
  let wsum = 0;
  for (let k = 0; k < PARTS; k++) {
    const d = partDistance(a, b, k);
    if (d === null) continue;
    sum += d * weights[k];
    wsum += weights[k];
  }
  return wsum > 0 ? sum / wsum : 0.3;
}

/**
 * 이 영상에서 사람끼리 잘 구분되는 부분에 무게를 더 준다.
 * 확실히 다른 사람들(동시에 보인 사람들)의 특징끼리 부분별 평균 거리를 재고, 잡음 수준(0.1)을 뺀 값의 제곱에 비례.
 * 예: 모두 같은 의상이면 상의 무게가 거의 0이 되고 머리색·하의로 구분한다.
 */
export function partWeights(feats: (Float32Array | null)[]): number[] {
  const fs = feats.filter((f): f is Float32Array => !!f && f.length === FEAT_LEN);
  if (fs.length < 2) return [...DEFAULT_WEIGHTS];
  const w: number[] = [];
  for (let k = 0; k < PARTS; k++) {
    let sum = 0;
    let n = 0;
    for (let i = 0; i < fs.length; i++)
      for (let j = i + 1; j < fs.length; j++) {
        const d = partDistance(fs[i], fs[j], k);
        if (d !== null) {
          sum += d;
          n++;
        }
      }
    const m = n ? sum / n : 0;
    w.push(Math.max(0.02, m - 0.1) ** 2);
  }
  const tot = w.reduce((a, b) => a + b, 0);
  return w.map((v) => v / tot);
}

/** 포즈로 찾은 몸통(어깨~골반) 사각형 → 그 사람 박스를 짐작해 같은 방식의 특징 */
export function rectFeature(img: ImageData, x: number, y: number, w: number, h: number): Float32Array {
  // 몸통은 박스 높이의 대략 20~55%, 폭의 60%
  const H = h / 0.35;
  const W = w / 0.6;
  return colorFeature(img, x + w / 2 - W / 2, y - 0.2 * H, W, H);
}
