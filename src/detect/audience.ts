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

// ───────── 영상 전체로 보는 관객 판단 (추적 조각 단위) ─────────
// 한 프레임만 보면 온몸이 보이며 서 있는 관객은 무대 위 사람과 구분이 안 된다.
// 하지만 영상 전체로 보면 공연자는 계속 움직이고(위치·자세가 바뀜) 무대 바닥 높이에 서 있는 반면,
// 관객은 거의 움직이지 않고, 무대 바닥보다 아래(카메라 쪽)나 위에 서 있거나 더 크게 보인다.

type Sample = [number, number, number, number, number, number];
export interface PieceLike {
  samples: Sample[];
}

export interface PieceStats {
  /** 움직임: 초당 (위치 변화 + 박스 모양 변화) / 키 */
  act: number;
  footY: number;
  h: number;
  cutBottom: number;
}

function median2(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : 0;
}

export function pieceStats(p: PieceLike, H: number): PieceStats {
  const s = p.samples.filter((x) => x[5] > 0.05);
  let act = 0;
  let dur = 0;
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1];
    const b = s[i];
    const dt = b[0] - a[0];
    if (dt <= 0 || dt > 0.6) continue;
    const h = (a[4] + b[4]) / 2;
    const move = Math.hypot(b[1] + b[3] / 2 - (a[1] + a[3] / 2), b[2] + b[4] - (a[2] + a[4])) / h;
    const shape = Math.abs(b[3] - a[3]) / Math.max(1, (a[3] + b[3]) / 2) + Math.abs(b[4] - a[4]) / h;
    act += move + shape;
    dur += dt;
  }
  return {
    act: dur > 0 ? act / dur : 0,
    footY: median2(s.map((x) => x[2] + x[4])),
    h: median2(s.map((x) => x[4])),
    cutBottom: s.length ? s.filter((x) => x[2] + x[4] >= H * 0.97).length / s.length : 0,
  };
}

/**
 * 조각들을 무대 위(공연자)와 관객으로 나눈다. 짧은 조각(10샘플 미만)은 판단하지 않고 무대 쪽에 둔다.
 * 기준: 움직임이 큰 조각 절반(공연자일 가능성이 큼)의 발 높이 범위·키·움직임.
 */
export function splitAudience<T extends PieceLike>(pieces: T[], H: number): { stage: T[]; audience: T[] } {
  const long = pieces.filter((p) => p.samples.length >= 10);
  if (long.length < 3 || !H) return { stage: pieces, audience: [] };
  const st = new Map<T, PieceStats>(long.map((p) => [p, pieceStats(p, H)]));
  // 움직임 큰 순으로 위쪽 절반을 기준(공연자)으로, 샘플 수로 무게
  const byAct = [...long].sort((a, b) => st.get(b)!.act - st.get(a)!.act);
  const ref = byAct.slice(0, Math.max(2, Math.ceil(byAct.length / 2)));
  const refFeet = ref.flatMap((p) => p.samples.filter((x) => x[5] > 0.05).map((x) => x[2] + x[4])).sort((a, b) => a - b);
  const q = (v: number[], k: number) => v[Math.min(v.length - 1, Math.floor(v.length * k))];
  const bandHi = q(refFeet, 0.9);
  const refH = median2(ref.map((p) => st.get(p)!.h));
  const refAct = median2(ref.map((p) => st.get(p)!.act));
  const refCut = median2(ref.map((p) => st.get(p)!.cutBottom));
  const isAudience = (p: T) => {
    const s = st.get(p);
    if (!s) return false;
    // 화면 아래로 잘린 채 계속 보이는 사람 (공연자들은 잘리지 않을 때)
    if (s.cutBottom > 0.5 && refCut < 0.3) return true;
    // 공연자들이 뚜렷이 움직이는 영상에서만 "가만히 있음"으로 판단 (다 같이 멈춘 장면 등에서 공연자를 빼지 않게)
    if (refAct < 0.15) return false;
    const still = s.act < 0.35 * refAct;
    // 관객은 카메라 쪽(무대 바닥보다 아래)에 있다. 무대 뒤쪽(위)에 가만히 선 공연자는 빼지 않는다.
    // 무대 맨 앞에 가만히 선 공연자도 빼지 않게 앞쪽은 여유를 크게
    const offBand = s.footY > bandHi + 0.3 * refH;
    const big = s.h > 1.25 * refH;
    return still && (offBand || big);
  };
  const longAud = long.filter(isAudience);
  // 짧은 조각: 무대 바닥 밖에 있고, 이미 관객으로 본 사람과 같은 자리면 관객 (끊긴 관객 조각)
  const spots = longAud.map((p) => {
    const s = p.samples.filter((x) => x[5] > 0.05);
    return { cx: median2(s.map((x) => x[1] + x[3] / 2)), foot: st.get(p)!.footY, h: st.get(p)!.h };
  });
  const shortAud = pieces.filter((p) => {
    if (p.samples.length >= 10 || !spots.length) return false;
    const s = p.samples.filter((x) => x[5] > 0.05);
    if (!s.length) return false;
    const cx = median2(s.map((x) => x[1] + x[3] / 2));
    const foot = median2(s.map((x) => x[2] + x[4]));
    const off = foot > bandHi + 0.3 * refH;
    return off && spots.some((q) => Math.abs(q.cx - cx) < 0.5 * q.h && Math.abs(q.foot - foot) < 0.3 * q.h);
  });
  const a = new Set<T>([...longAud, ...shortAud]);
  const audience = pieces.filter((p) => a.has(p));
  return { stage: pieces.filter((p) => !a.has(p)), audience };
}
