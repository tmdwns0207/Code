// 헝가리안(Kuhn–Munkres) 알고리즘: 비용 합이 가장 작은 1:1 짝짓기.
// 직사각형 행렬 지원, Infinity는 "짝지을 수 없음". 반환: 행마다 짝지은 열(-1 = 없음)

export function hungarian(cost: number[][]): number[] {
  const n = cost.length;
  if (n === 0) return [];
  const m = cost[0].length;
  if (m === 0) return new Array(n).fill(-1);
  const size = Math.max(n, m);
  const BIG = 1e6;
  // 정사각 행렬로 채우고, 불가능한 칸은 큰 비용
  const a: number[][] = [];
  for (let i = 0; i < size; i++) {
    const row: number[] = [];
    for (let j = 0; j < size; j++) {
      const v = i < n && j < m ? cost[i][j] : 0;
      row.push(Number.isFinite(v) ? v : BIG);
    }
    a.push(row);
  }
  // e-maxx 구현 (1-indexed 보조 배열)
  const u = new Array(size + 1).fill(0);
  const v = new Array(size + 1).fill(0);
  const p = new Array(size + 1).fill(0);
  const way = new Array(size + 1).fill(0);
  for (let i = 1; i <= size; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array(size + 1).fill(Infinity);
    const used = new Array(size + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= size; j++) {
        if (used[j]) continue;
        const cur = a[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= size; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0);
  }
  const res = new Array(n).fill(-1);
  for (let j = 1; j <= size; j++) {
    const i = p[j] - 1;
    if (i < n && j - 1 < m && Number.isFinite(cost[i][j - 1])) res[i] = j - 1;
  }
  return res;
}
