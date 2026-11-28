// 동선 미니맵: 발 위치(영상 좌표)를 무대 평면 좌표(0~1)로 바꾼다.
// 무대 바닥 네 꼭짓점이 있으면 호모그래피, 없으면 대략적인 상대 위치.

import type { Stage } from './types';

export type Mat3 = number[]; // 길이 9, 행 우선

/** 8x8 연립방정식 (가우스 소거) */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/** src 네 점 → dst 네 점 호모그래피 */
export function homography(src: [number, number][], dst: [number, number][]): Mat3 | null {
  if (src.length !== 4 || dst.length !== 4) return null;
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solve(A, b);
  return h ? [...h, 1] : null;
}

export function applyH(H: Mat3, x: number, y: number): [number, number] {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

/** 무대 평면: u 0(왼)~1(오), v 0(뒤)~1(앞, 객석 쪽) */
const UNIT: [number, number][] = [
  [0, 1],
  [1, 1],
  [1, 0],
  [0, 0],
];

export type StageMapper = (x: number, y: number) => [number, number];

export function makeStageMapper(stage: Stage | undefined, width: number, height: number): StageMapper {
  const H = stage && stage.corners.length === 4 ? homography(stage.corners, UNIT) : null;
  if (H) return (x, y) => applyH(H, x, y);
  // 대략적인 상대 위치: 화면 아래쪽일수록 앞(객석 쪽)
  return (x, y) => [x / width, Math.max(0, Math.min(1, (y / height - 0.35) / 0.55))];
}

export function pointInPolygon(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** 다각형을 중심에서 바깥으로 k배 넓힌다 (발이 무대 끝에 걸친 사람도 포함되게) */
export function expandPolygon(poly: [number, number][], k: number): [number, number][] {
  const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length;
  const cy = poly.reduce((s, p) => s + p[1], 0) / poly.length;
  return poly.map(([x, y]) => [cx + (x - cx) * k, cy + (y - cy) * k]);
}

/** 발 위치가 무대 바닥(조금 넓힌 범위) 안에 있는지 */
export function makeStageFilter(stage: Stage | undefined): ((x: number, y: number, w: number, h: number) => boolean) | null {
  if (!stage || stage.corners.length !== 4) return null;
  const poly = expandPolygon(stage.corners, 1.15);
  return (x, y, w, h) => pointInPolygon(x + w / 2, y + h, poly);
}
