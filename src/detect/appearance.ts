// 재식별(Re-ID)용 겉모습 특징: 몸통 부분의 색 분포(색상 12칸 + 무채색 밝기 4칸)
// 아이돌 무대는 의상이 비슷해 완벽하지 않지만, 끊긴 추적 조각을 이을 때 위치와 함께 쓴다.

export const FEAT_LEN = 16;

export function colorFeature(img: ImageData, x: number, y: number, w: number, h: number): Float32Array {
  const f = new Float32Array(FEAT_LEN);
  // 몸통: 가로 가운데 60%, 세로 15%~60%
  const x0 = Math.max(0, Math.floor(x + w * 0.2));
  const x1 = Math.min(img.width, Math.ceil(x + w * 0.8));
  const y0 = Math.max(0, Math.floor(y + h * 0.15));
  const y1 = Math.min(img.height, Math.ceil(y + h * 0.6));
  const stepX = Math.max(1, Math.floor((x1 - x0) / 24));
  const stepY = Math.max(1, Math.floor((y1 - y0) / 24));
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
        f[12 + Math.min(3, Math.floor(max * 4))] += 1;
      } else {
        let hue: number;
        if (max === r) hue = ((g - b) / (max - min) + 6) % 6;
        else if (max === g) hue = (b - r) / (max - min) + 2;
        else hue = (r - g) / (max - min) + 4;
        f[Math.min(11, Math.floor(hue * 2))] += 1;
      }
    }
  }
  return normalize(f);
}

export function normalize(f: Float32Array): Float32Array {
  let sum = 0;
  for (const v of f) sum += v;
  if (sum > 0) for (let i = 0; i < f.length; i++) f[i] /= sum;
  return f;
}

/** 0(같음) ~ 1(전혀 다름) */
export function featDistance(a: Float32Array | number[], b: Float32Array | number[]): number {
  let bc = 0;
  for (let i = 0; i < a.length; i++) bc += Math.sqrt(a[i] * b[i]);
  return Math.max(0, 1 - bc);
}

/** 사각형 영역 전체의 색 특징 (포즈로 찾은 몸통 영역용) */
export function rectFeature(img: ImageData, x: number, y: number, w: number, h: number): Float32Array {
  // colorFeature는 박스의 가로 20~80%, 세로 15~60%만 보므로, 그 범위가 정확히 이 사각형이 되게 박스를 넓혀 넘긴다
  const W = w / 0.6;
  const H = h / 0.45;
  return colorFeature(img, x - 0.2 * W, y - 0.15 * H, W, H);
}
