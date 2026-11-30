// 관객 자동 거르기 (무대 영역을 직접 지정하지 않아도)
// 객석에서 찍은 무대 영상에서 관객은 보통
//  (1) 화면 아래 가장자리에 머리·어깨만 걸쳐 보이고(박스 아래가 화면 끝에서 잘림), 그 머리 위치가 무대 위 사람들의 가슴보다 낮다
//  (2) 카메라에 훨씬 가까워 무대 위 사람보다 크게 보이고, 발 위치가 무대 바닥보다 한참 아래에 있다
// 같은 프레임에 온몸이 보이는 사람(무대 위)이 있을 때만 판단한다. 확대 화면처럼 모두가 잘려 보이면 아무도 빼지 않는다.

export interface BoxLike {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
}

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  return s[s.length >> 1];
}

/** 프레임 하나의 검출 중 관객으로 보이는 것 (true = 관객) */
export function audienceMask(dets: BoxLike[], _W: number, H: number): boolean[] {
  const cutBottom = (d: BoxLike) => d.y + d.h >= H * 0.97;
  const cutTop = (d: BoxLike) => d.y <= H * 0.01;
  // 온몸이 또렷이 보이는 사람들 = 무대 위 기준
  const full = dets.filter((d) => d.score >= 0.45 && !cutBottom(d) && !cutTop(d) && d.h / Math.max(1, d.w) >= 1.5);
  if (full.length === 0) return dets.map(() => false);
  const medTop = median(full.map((d) => d.y));
  const medH = median(full.map((d) => d.h));
  const medFoot = median(full.map((d) => d.y + d.h));
  return dets.map((d) => {
    if (cutBottom(d)) {
      // 머리가 무대 위 사람들 가슴 높이보다 아래에서 시작하고 화면 아래로 잘림 → 앞줄 관객
      // 또는 화면 아래까지 닿을 만큼 크게(카메라 바로 앞) 보이는 사람 → 무대 앞 관객·스태프
      return d.y > medTop + 0.45 * medH || d.h > 1.8 * medH;
    }
    // 훨씬 크고(카메라에 가깝고) 발이 무대 바닥보다 한참 아래 → 무대 앞 관객·스태프
    return d.h > 1.6 * medH && d.y + d.h > medFoot + 0.3 * medH;
  });
}

/** 관객으로 보이는 검출을 뺀다 */
export function dropAudience<T extends BoxLike>(dets: T[], W: number, H: number): T[] {
  const m = audienceMask(dets, W, H);
  return dets.filter((_, i) => !m[i]);
}

/**
 * 이미 분석한 결과에서 관객으로 보이는 ID 찾기 (다시 분석하지 않고 "멤버 아님"으로 빼기용).
 * 0.5초마다 그 순간 모든 ID의 박스로 audienceMask를 돌려, 보인 순간의 60% 넘게 관객으로 판단된 ID.
 */
export function audienceTrackIds(tracks: Record<string, [number, number, number, number, number, number][]>, H: number, ids?: number[]): number[] {
  const keys = (ids ?? Object.keys(tracks).map(Number)).map(String).filter((k) => tracks[k]?.length);
  if (keys.length < 2) return [];
  const t0 = Math.min(...keys.map((k) => tracks[k][0][0]));
  const t1 = Math.max(...keys.map((k) => tracks[k][tracks[k].length - 1][0]));
  const at = (s: [number, number, number, number, number, number][], t: number) => {
    // 가장 가까운 샘플 (0.3초 이내)
    let lo = 0;
    let hi = s.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (s[mid][0] < t) lo = mid + 1;
      else hi = mid;
    }
    const c = [s[lo], s[lo - 1]].filter(Boolean).sort((a, b) => Math.abs(a[0] - t) - Math.abs(b[0] - t))[0];
    return c && Math.abs(c[0] - t) <= 0.3 && c[5] > 0.05 ? c : null;
  };
  const seen = new Map<string, number>();
  const aud = new Map<string, number>();
  for (let t = t0; t <= t1; t += 0.5) {
    const live = keys.map((k) => ({ k, s: at(tracks[k], t) })).filter((x) => x.s);
    if (live.length < 2) continue;
    const mask = audienceMask(
      live.map((x) => ({ x: x.s![1], y: x.s![2], w: x.s![3], h: x.s![4], score: Math.max(0.45, x.s![5]) })),
      0,
      H,
    );
    live.forEach((x, i) => {
      seen.set(x.k, (seen.get(x.k) ?? 0) + 1);
      if (mask[i]) aud.set(x.k, (aud.get(x.k) ?? 0) + 1);
    });
  }
  return keys.filter((k) => (seen.get(k) ?? 0) >= 4 && (aud.get(k) ?? 0) / seen.get(k)! > 0.6).map(Number);
}
