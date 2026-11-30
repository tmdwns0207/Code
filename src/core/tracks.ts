import type { Analysis, Box, IdFix, Merge, TrackSample } from './types';

/** 샘플 간격이 이보다 크면 그 사이는 "안 보임"으로 본다 (10Hz 기준. 샘플이 성기면 maxGapFor로 늘린다) */
const MAX_GAP = 0.35;

/** 샘플 속도에 맞춘 허용 간격: 한 샘플을 놓쳐도 이어지게 */
export function maxGapFor(sampleRate: number): number {
  return Math.max(MAX_GAP, 2.2 / Math.max(1, sampleRate));
}
/** 끝 샘플을 이 시간까지는 유지 */
const HOLD = 0.15;

function lastIndexAtOrBefore(samples: TrackSample[], t: number): number {
  let lo = 0;
  let hi = samples.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid][0] <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

function toBox(s: TrackSample): Box {
  return { x: s[1], y: s[2], w: s[3], h: s[4], conf: s[5] };
}

/** 초당 10회 샘플을 재생 시점에 선형 보간한다 */
export function sampleAt(samples: TrackSample[] | undefined, t: number, maxGap = MAX_GAP): Box | null {
  if (!samples || samples.length === 0) return null;
  const i = lastIndexAtOrBefore(samples, t);
  if (i < 0) return samples[0][0] - t <= HOLD ? toBox(samples[0]) : null;
  const a = samples[i];
  if (i === samples.length - 1) return t - a[0] <= HOLD ? toBox(a) : null;
  const b = samples[i + 1];
  const gap = b[0] - a[0];
  if (gap > maxGap) {
    if (t - a[0] <= HOLD) return toBox(a);
    if (b[0] - t <= HOLD) return toBox(b);
    return null;
  }
  const k = gap > 0 ? (t - a[0]) / gap : 0;
  return {
    x: a[1] + (b[1] - a[1]) * k,
    y: a[2] + (b[2] - a[2]) * k,
    w: a[3] + (b[3] - a[3]) * k,
    h: a[4] + (b[4] - a[4]) * k,
    conf: a[5] + (b[5] - a[5]) * k,
  };
}

export interface Coverage {
  first: number;
  last: number;
  /** 실제로 보인 총 시간(초) */
  visible: number;
}

export function coverageOf(samples: TrackSample[] | undefined, sampleRate: number): Coverage | null {
  if (!samples || samples.length === 0) return null;
  const step = 1 / sampleRate;
  const maxGap = maxGapFor(sampleRate);
  let visible = 0;
  for (let i = 1; i < samples.length; i++) {
    const d = samples[i][0] - samples[i - 1][0];
    if (d <= maxGap) visible += d;
  }
  visible += step;
  return { first: samples[0][0], last: samples[samples.length - 1][0], visible };
}

/**
 * 분석 결과 + 사용자 보정(idFixes, merges)을 합쳐 "지금 이 멤버의 박스"를 돌려준다.
 * idFixes는 원본 추적을 바꾸지 않고 위에 덮어 적용하므로 언제든 되돌릴 수 있다.
 */
export class TrackResolver {
  private fixesDesc: IdFix[];
  private mergeMap: Map<number, number[]>;
  private maxGap: number;

  constructor(private readonly analysis: Pick<Analysis, 'tracks' | 'idFixes' | 'merges'>) {
    this.fixesDesc = [...analysis.idFixes].sort((a, b) => b.at - a.at);
    this.mergeMap = buildMergeMap(analysis.merges);
    this.maxGap = maxGapFor(analysis.tracks.sampleRate);
  }

  raw(trackId: number, t: number): Box | null {
    return sampleAt(this.analysis.tracks.data[String(trackId)], t, this.maxGap);
  }

  /** 합쳐진 짧은 ID까지 포함한 원본 박스 */
  rawMerged(trackId: number, t: number): Box | null {
    const own = this.raw(trackId, t);
    if (own) return own;
    const froms = this.mergeMap.get(trackId);
    if (!froms) return null;
    for (const f of froms) {
      const b = this.raw(f, t);
      if (b) return b;
    }
    return null;
  }

  /**
   * 멤버 ID가 시간 t에 실제로 어느 원본 트랙 데이터를 써야 하는지.
   * 나중에 적용한 교환은 앞선 교환이 반영된 화면 기준이므로, 최근 것부터 거꾸로 적용한다.
   */
  sourceId(memberId: number, t: number): number {
    let id = memberId;
    for (const f of this.fixesDesc) {
      if (f.at > t) continue;
      if (id === f.swap[0]) id = f.swap[1];
      else if (id === f.swap[1]) id = f.swap[0];
    }
    return id;
  }

  box(memberId: number, t: number): Box | null {
    return this.rawMerged(this.sourceId(memberId, t), t);
  }

  /**
   * 따라가기 화면용 부드러운 박스. 분석이 끝난 영상이라 앞뒤 시간을 함께 볼 수 있으므로
   * - 위치: t 앞뒤 ±0.5초를 가우시안 무게로 평균 (지연 없이 떨림만 줄임)
   * - 크기: t 앞뒤 ±1.5초 박스 높이의 중앙값 (팔·다리 동작으로 박스가 커졌다 작아져도 확대 배율이 출렁이지 않게)
   */
  smoothBox(memberId: number, t: number): Box | null {
    const here = this.box(memberId, t);
    if (!here) return null;
    let sw = 0;
    let cx = 0;
    let fy = 0;
    for (let k = -5; k <= 5; k++) {
      const b = k === 0 ? here : this.box(memberId, t + k * 0.1);
      if (!b) continue;
      const w = Math.exp(-((k * 0.1) ** 2) / (2 * 0.2 * 0.2));
      cx += (b.x + b.w / 2) * w;
      fy += (b.y + b.h) * w;
      sw += w;
    }
    cx /= sw;
    fy /= sw;
    const hs: number[] = [];
    const ws: number[] = [];
    for (let k = -6; k <= 6; k++) {
      const b = k === 0 ? here : this.box(memberId, t + k * 0.25);
      if (b) {
        hs.push(b.h);
        ws.push(b.w);
      }
    }
    hs.sort((a, b) => a - b);
    ws.sort((a, b) => a - b);
    const h = hs[hs.length >> 1];
    const w = ws[ws.length >> 1];
    return { x: cx - w / 2, y: fy - h, w, h, conf: here.conf };
  }
}

function buildMergeMap(merges: Merge[]): Map<number, number[]> {
  const m = new Map<number, number[]>();
  for (const { from, into } of merges) {
    const list = m.get(into) ?? [];
    list.push(from);
    m.set(into, list);
  }
  return m;
}

export function boxCenter(b: Box): [number, number] {
  return [b.x + b.w / 2, b.y + b.h / 2];
}

export function footPoint(b: Box): [number, number] {
  return [b.x + b.w / 2, b.y + b.h];
}
