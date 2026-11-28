// 장면 전환(카메라 컷) 감지: 작은 크기로 줄인 화면의 색 분포가 갑자기 크게 바뀌면 컷으로 본다.
// 무대 영상은 조명이 자주 바뀌므로, 밝기만이 아니라 색상·위치 분포를 함께 본다.

export interface FrameSig {
  hist: Float32Array; // 색상 8 x 밝기 4
  grid: Float32Array; // 4x3 칸 평균 밝기
}

export function frameSignature(img: ImageData): FrameSig {
  const hist = new Float32Array(32);
  const grid = new Float32Array(12);
  const gridN = new Float32Array(12);
  const d = img.data;
  for (let y = 0; y < img.height; y++)
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      const r = d[i] / 255;
      const g = d[i + 1] / 255;
      const b = d[i + 2] / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      let hue = 0;
      if (max > min) {
        if (max === r) hue = ((g - b) / (max - min) + 6) % 6;
        else if (max === g) hue = (b - r) / (max - min) + 2;
        else hue = (r - g) / (max - min) + 4;
      }
      const hb = max - min < 0.1 ? 0 : 1 + Math.min(6, Math.floor((hue / 6) * 7));
      hist[hb * 4 + Math.min(3, Math.floor(max * 4))] += 1;
      const gi = Math.min(2, Math.floor((y / img.height) * 3)) * 4 + Math.min(3, Math.floor((x / img.width) * 4));
      grid[gi] += (r + g + b) / 3;
      gridN[gi] += 1;
    }
  const n = img.width * img.height;
  for (let i = 0; i < 32; i++) hist[i] /= n;
  for (let i = 0; i < 12; i++) grid[i] = gridN[i] ? grid[i] / gridN[i] : 0;
  return { hist, grid };
}

/** 0(같음)~1(전혀 다름) */
export function sigDistance(a: FrameSig, b: FrameSig): number {
  let bc = 0;
  for (let i = 0; i < a.hist.length; i++) bc += Math.sqrt(a.hist[i] * b.hist[i]);
  let g = 0;
  for (let i = 0; i < a.grid.length; i++) g += Math.abs(a.grid[i] - b.grid[i]);
  return Math.min(1, (1 - bc) * 0.6 + (g / a.grid.length) * 1.6);
}

/** 바로 앞 프레임과 차이가 크고, 그 직전 변화량보다도 훨씬 크면 컷 */
export class CutDetector {
  private prev: FrameSig | null = null;
  private recent: number[] = [];
  push(sig: FrameSig): boolean {
    if (!this.prev) {
      this.prev = sig;
      return false;
    }
    const d = sigDistance(this.prev, sig);
    this.prev = sig;
    const base = this.recent.length ? this.recent.reduce((a, b) => a + b, 0) / this.recent.length : 0;
    this.recent.push(d);
    if (this.recent.length > 10) this.recent.shift();
    return d > 0.35 && d > base * 3 + 0.1;
  }
}
