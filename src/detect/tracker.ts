// 사람 추적기 (기기 안 분석용). ByteTrack·BoT-SORT의 핵심 아이디어를 가볍게 옮겼다.
//
// 1) 칼만 필터로 다음 위치·크기를 예측
// 2) 위치(IoU)·움직임·옷 색을 합친 비용으로 전체 최적 짝짓기(헝가리안)
// 3) 2단계 연결: 확실한 검출로 먼저 잇고, 남은 트랙은 신뢰도 낮은 검출(반쯤 가려진 사람)로 한 번 더 잇기
// 4) 카메라 컷이면 위치 예측을 버리고 옷 색만으로 다시 잇기
// 5) 두 사람이 맞닿는(교차·겹침) 순간에는 추적을 "조각"으로 끊는다. 겹친 채로 이어 가다 사람이 뒤바뀌는 것을 막기 위해서다.
// 6) 끝난 뒤, 조각들을 시간 순서대로 N명에게 나눠 묶는다 (헝가리안).
//    교차 전 움직이던 방향·속도로 교차 후 위치를 예측하고, 옷 색과 함께 비교한다.
//    동시에 보인 조각은 같은 사람일 수 없다. N은 알려준 멤버 수, 없으면 화면에 동시에 보인 사람 수로 추정한다.
//
// 남는 오류(ID 뒤바뀜, 짧은 ID)는 멤버 지정 화면의 교환·합치기·"누가 누구?" 확인으로 고친다.

import type { TrackSample } from '../core/types';
import { DEFAULT_WEIGHTS, featDistance, FEAT_LEN, partWeights } from './appearance';
import { splitAudience } from './audience';
import { hungarian } from './hungarian';

export interface Detection {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  /** 겉모습 특징(색 분포) — 재식별용 */
  feat?: Float32Array;
}

export interface TrackerOptions {
  /** 이 시간(초) 동안 안 보여도 같은 ID로 다시 이을 수 있다 */
  keepAlive: number;
  /** 이 점수 이상이면 "확실한 검출" (새 ID를 만들 수 있음) */
  highScore: number;
  /** 이 점수 이상이면 2단계에서 기존 트랙을 이어 주는 데만 쓴다 */
  lowScore: number;
  /** 이보다 짧게 보인 트랙은 버린다(초) */
  minVisible: number;
  /** 알려준 멤버 수 (없으면 전역 묶기 대신 단순 잇기) */
  expectedMembers?: number;
  /** 묶은 뒤 교차 지점에서 뒤바뀐 이름을 바로잡는 단계 */
  repair: boolean;
  /** 이 시간(초) 이하로 끊긴 구간은 앞뒤를 이어 박스를 메운다 (0 = 안 함) */
  fillGaps: number;
  /** 영상 높이(픽셀) — 영상 전체로 관객을 가를 때 씀 (없으면 안 가름) */
  frameH?: number;
}

const DEFAULTS: TrackerOptions = { keepAlive: 2, highScore: 0.45, lowScore: 0.1, minVisible: 1, repair: true, fillGaps: 1.5 };

export function iou(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

// ───────── 칼만 필터 (위치·속도, 축마다 독립) ─────────

class Kalman1D {
  x: number;
  v = 0;
  // 공분산 [[p00, p01], [p01, p11]]
  p00: number;
  p01 = 0;
  p11: number;
  constructor(
    x0: number,
    private readonly q: number,
    private readonly r: number,
    scale: number,
  ) {
    this.x = x0;
    this.p00 = r;
    this.p11 = scale * scale;
  }
  predict(dt: number): number {
    this.x += this.v * dt;
    this.p00 += dt * (2 * this.p01 + dt * this.p11) + this.q * dt;
    this.p01 += dt * this.p11;
    this.p11 += this.q * dt * 4;
    return this.x;
  }
  peek(dt: number): number {
    return this.x + this.v * dt;
  }
  update(z: number) {
    const s = this.p00 + this.r;
    const k0 = this.p00 / s;
    const k1 = this.p01 / s;
    const y = z - this.x;
    this.x += k0 * y;
    this.v += k1 * y;
    const p00 = (1 - k0) * this.p00;
    const p01 = (1 - k0) * this.p01;
    const p11 = this.p11 - k1 * this.p01;
    this.p00 = p00;
    this.p01 = p01;
    this.p11 = p11;
  }
}

interface Track {
  id: number;
  kx: Kalman1D; // 중심 x
  ky: Kalman1D; // 발 y
  kh: Kalman1D; // 키(박스 높이)
  aspect: number; // w/h
  lastT: number;
  last: Detection;
  hits: number;
  /** 옷 색 (겹치지 않을 때만 갱신한 이동 평균) */
  feat: Float32Array | null;
  /** 지금 쌓고 있는 조각 */
  cur: PieceBuilder;
  /** 다른 사람과 맞닿아 있는지 */
  contact: boolean;
  /** 카메라 구간 번호 (컷마다 증가) */
  segLast: number;
}

interface PieceBuilder {
  samples: TrackSample[];
  featSum: Float32Array;
  featN: number;
  contact: boolean;
  seg: number;
}

function newBuilder(contact: boolean, seg: number): PieceBuilder {
  return { samples: [], featSum: new Float32Array(FEAT_LEN), featN: 0, contact, seg };
}

function makeTrack(id: number, t: number, d: Detection, seg: number): Track {
  const cx = d.x + d.w / 2;
  const fy = d.y + d.h;
  const tr: Track = {
    id,
    kx: new Kalman1D(cx, d.h * d.h * 0.5, (0.05 * d.h) ** 2, d.h),
    ky: new Kalman1D(fy, d.h * d.h * 0.2, (0.05 * d.h) ** 2, d.h * 0.5),
    kh: new Kalman1D(d.h, d.h * d.h * 0.02, (0.05 * d.h) ** 2, d.h * 0.2),
    aspect: d.w / d.h,
    lastT: t,
    last: d,
    hits: 1,
    feat: d.feat ? new Float32Array(d.feat) : null,
    cur: newBuilder(false, seg),
    contact: false,
    segLast: seg,
  };
  tr.cur.samples.push(sample(t, d));
  addFeat(tr, d, true);
  return tr;
}

function predictedBox(tr: Track, dt: number) {
  const h = Math.max(10, tr.kh.peek(dt));
  const w = h * tr.aspect;
  const cx = tr.kx.peek(dt);
  const fy = tr.ky.peek(dt);
  return { x: cx - w / 2, y: fy - h, w, h };
}

export class Tracker {
  private active: Track[] = [];
  /** 끝난 조각들 */
  private pieces: PieceBuilder[] = [];
  /** 프레임별 확실한 검출 수 (멤버 수 추정용) */
  private counts: number[] = [];
  /** 프레임별 [시각, 점수 0.3 이상 검출 수] — 어둡거나 멤버가 늘 붙어 있어도 인원을 적게 세지 않게 */
  private seenCounts: [number, number][] = [];
  private nextId = 1;
  private seg = 0;
  private opts: TrackerOptions;

  constructor(opts: Partial<TrackerOptions> = {}) {
    this.opts = { ...DEFAULTS, ...opts };
  }

  /** 두 트랙이 서로 가까운지(겹침 구간) — 분석기가 이때 더 촘촘하게 샘플링한다 */
  crowded(): boolean {
    return this.active.some((tr) => tr.contact && tr.lastT === this.lastT);
  }

  private lastT = -Infinity;
  /** 최근 프레임들의 가장 높은 검출 점수 (어두워 점수가 전반적으로 낮은 영상 판단용) */
  private topScores: number[] = [];

  /**
   * "확실한 검출" 기준. 어두운 영상은 사람이 또렷해도 점수가 낮게 나오므로,
   * 최근 40프레임에서 프레임마다 가장 높은 점수의 중앙값이 낮으면 기준을 함께 낮춘다(0.28 아래로는 안 내림).
   */
  private highThreshold(): number {
    const base = this.opts.highScore;
    if (this.topScores.length < 10) return base;
    const s = [...this.topScores].sort((a, b) => a - b);
    const med = s[s.length >> 1];
    return Math.max(Math.min(0.28, base), Math.min(base, med * 0.75));
  }

  update(t: number, detsIn: Detection[], info: { cut?: boolean } = {}): void {
    const o = this.opts;
    this.lastT = t;
    if (info.cut) this.seg++;
    // 오래 안 보인 트랙 정리 (컷 직후에는 옷 색으로 다시 이을 수 있게 잠시 더 둔다)
    const alive: Track[] = [];
    for (const tr of this.active) {
      if (t - tr.lastT > o.keepAlive) this.finishPiece(tr);
      else alive.push(tr);
    }
    this.active = alive;
    if (info.cut) for (const tr of this.active) this.split(tr, false);

    if (detsIn.length) {
      this.topScores.push(Math.max(...detsIn.map((d) => d.score)));
      if (this.topScores.length > 40) this.topScores.shift();
    }
    const hs = this.highThreshold();
    const high = detsIn.filter((d) => d.score >= hs);
    this.counts.push(high.length);
    this.seenCounts.push([t, detsIn.filter((d) => d.score >= 0.3).length]);
    const low = detsIn.filter((d) => d.score >= o.lowScore && d.score < hs);
    // 겹친 검출: 색이 섞이므로 트랙 색 갱신에서 뺀다
    const overlapped = (d: Detection) => detsIn.some((e) => e !== d && iou(d, e) > 0.15);

    const matched = new Set<Track>();
    const assign = (tr: Track, d: Detection) => {
      const dt = Math.max(1e-3, t - tr.lastT);
      tr.kx.predict(dt);
      tr.ky.predict(dt);
      tr.kh.predict(dt);
      if (tr.segLast !== this.seg) {
        // 컷 뒤 첫 연결: 위치·속도를 새로 시작
        tr.kx = new Kalman1D(d.x + d.w / 2, d.h * d.h * 0.5, (0.05 * d.h) ** 2, d.h);
        tr.ky = new Kalman1D(d.y + d.h, d.h * d.h * 0.2, (0.05 * d.h) ** 2, d.h * 0.5);
        tr.kh = new Kalman1D(d.h, d.h * d.h * 0.02, (0.05 * d.h) ** 2, d.h * 0.2);
        tr.segLast = this.seg;
        tr.cur.seg = this.seg;
      } else {
        tr.kx.update(d.x + d.w / 2);
        tr.ky.update(d.y + d.h);
        tr.kh.update(d.h);
      }
      // 반쯤 가려진 검출은 박스 폭이 잘려 있어 비율을 갱신하지 않는다
      if (d.score >= hs) tr.aspect = tr.aspect * 0.8 + (d.w / d.h) * 0.2;
      tr.lastT = t;
      tr.last = d;
      tr.hits++;
      tr.cur.samples.push(sample(t, d));
      addFeat(tr, d, !overlapped(d) && d.score >= hs);
      matched.add(tr);
    };

    // ── 1단계: 확실한 검출 ↔ 모든 트랙 ──
    const tracks = this.active;
    const cost1 = tracks.map((tr) => high.map((d) => this.cost(tr, d, t, false)));
    const m1 = hungarian(cost1);
    const usedHigh = new Set<number>();
    m1.forEach((di, ti) => {
      if (di >= 0) {
        assign(tracks[ti], high[di]);
        usedHigh.add(di);
      }
    });

    // ── 2단계: 남은 트랙(방금까지 보이던 것) ↔ 신뢰도 낮은 검출, 위치만으로 ──
    const rest = tracks.filter((tr) => !matched.has(tr) && t - tr.lastT <= 0.6 && tr.segLast === this.seg);
    const cost2 = rest.map((tr) =>
      low.map((d) => {
        const p = predictedBox(tr, t - tr.lastT);
        const ov = iou(p, d);
        return ov >= 0.25 ? 1 - ov : Infinity;
      }),
    );
    hungarian(cost2).forEach((di, ti) => {
      if (di >= 0) assign(rest[ti], low[di]);
    });

    // ── 남은 확실한 검출: 새 트랙 ──
    high.forEach((d, di) => {
      if (usedHigh.has(di)) return;
      // 이미 이어진 트랙과 크게 겹치면 중복 검출
      if ([...matched].some((tr) => tr.lastT === t && iou(tr.last, d) > 0.6)) return;
      const tr = makeTrack(this.nextId++, t, d, this.seg);
      this.active.push(tr);
      matched.add(tr);
    });

    // ── 맞닿음 판단: 상태가 바뀌는 순간 조각을 끊는다 ──
    const live = this.active.filter((tr) => tr.lastT === t);
    const touching = new Set<Track>();
    for (let i = 0; i < live.length; i++)
      for (let j = i + 1; j < live.length; j++)
        if (close(live[i].last, live[j].last)) {
          touching.add(live[i]);
          touching.add(live[j]);
        }
    // 방금 안 보이게 된(가려진) 트랙은 가린 사람과 맞닿은 것으로 본다
    for (const tr of this.active)
      if (tr.lastT < t && t - tr.lastT <= 0.3 && live.some((q) => close(predictedBox(tr, t - tr.lastT), q.last))) touching.add(tr);
    for (const tr of this.active) {
      const c = touching.has(tr);
      if (c !== tr.contact) {
        // 마지막 샘플은 새 조각의 시작으로 옮긴다 (경계 프레임 하나를 양쪽에 두지 않음)
        const moved = tr.lastT === t ? tr.cur.samples.pop() : undefined;
        this.split(tr, c);
        if (moved) tr.cur.samples.push(moved);
      }
    }
  }

  private finishPiece(tr: Track) {
    if (tr.cur.samples.length) this.pieces.push(tr.cur);
  }

  private split(tr: Track, contact: boolean) {
    this.finishPiece(tr);
    tr.cur = newBuilder(contact, this.seg);
    tr.contact = contact;
  }

  /** 트랙-검출 짝짓기 비용 (작을수록 좋음, Infinity = 불가) */
  private cost(tr: Track, d: Detection, t: number, _low: boolean): number {
    const dt = t - tr.lastT;
    const app = tr.feat && d.feat ? featDistance(tr.feat, d.feat) : 0.3;
    if (tr.segLast !== this.seg) {
      // 컷 뒤: 위치는 의미가 없어 옷 색으로만
      return app < 0.25 ? 0.5 + app : Infinity;
    }
    const p = predictedBox(tr, dt);
    const ov = iou(p, d);
    const h = Math.max(p.h, 1);
    const dist = Math.hypot(p.x + p.w / 2 - (d.x + d.w / 2), p.y + p.h - (d.y + d.h)) / h;
    const sizeRatio = d.h / h;
    // 안 보인 시간이 길수록 멀리 이동했을 수 있다
    const gate = 0.45 + 1.0 * Math.min(dt, 2);
    if (dist > gate || sizeRatio < 0.6 || sizeRatio > 1.6) return Infinity;
    if (app > 0.55) return Infinity;
    return (1 - ov) * 0.45 + (dist / gate) * 0.25 + app * 0.6;
  }

  /**
   * 추적 결과. 오래 보인 사람부터 ID 1, 2, 3… 을 붙인다.
   * @param step 샘플 간격(초) — 보인 시간 계산용
   */
  result(step: number): Record<string, TrackSample[]> {
    const all0 = [...this.pieces, ...this.active.map((tr) => tr.cur)].filter((p) => p.samples.length > 0);
    // 영상 전체로 보아 관객인 조각(거의 안 움직이고 무대 바닥 밖·더 크게 보임)은 멤버 묶기에서 뺀다
    const split = splitAudience(all0.map(toPiece), this.opts.frameH ?? 0);
    const pieces = split.stage;
    const n = this.opts.expectedMembers && this.opts.expectedMembers > 0 ? this.opts.expectedMembers : Math.max(estimateStage(pieces), estimateSeen(this.seenCounts, split.audience)) || estimateMembers(this.counts);
    this.estimated = n;
    const groups = groupByMembers(pieces, n, { repair: this.opts.repair });
    const all = groups
      .map((g) => ({ samples: fillGaps(mergeSamples(g), this.opts.fillGaps, step), visible: 0 }))
      .map((x) => ({ ...x, visible: visibleTime(x.samples, step) }))
      .filter((x) => x.visible >= this.opts.minVisible)
      .sort((a, b) => b.visible - a.visible || a.samples[0][0] - b.samples[0][0]);
    const out: Record<string, TrackSample[]> = {};
    all.forEach((x, i) => (out[String(i + 1)] = x.samples));
    // 관객으로 뺀 조각도 결과에는 남겨 두되(잘못 뺐을 때 되돌릴 수 있게) 뒤 번호로, excluded 에 적는다
    this.excluded = [];
    let k = all.length;
    for (const p of split.audience) {
      if (visibleTime(p.samples, step) < this.opts.minVisible) continue;
      out[String(++k)] = p.samples;
      this.excluded.push(k);
    }
    return out;
  }

  /** 마지막 result()에서 관객으로 보고 뺀 ID */
  excluded: number[] = [];
  /** 마지막 result()에서 쓴 멤버 수 (알려주지 않았으면 추정값) */
  estimated = 0;
}

function sample(t: number, d: Detection): TrackSample {
  const r = (v: number) => Math.round(v * 10) / 10;
  return [Math.round(t * 100) / 100, r(d.x), r(d.y), r(d.w), r(d.h), Math.round(d.score * 100) / 100];
}

export function visibleTime(s: TrackSample[], step: number): number {
  let v = step;
  for (let i = 1; i < s.length; i++) {
    const d = s[i][0] - s[i - 1][0];
    if (d <= step * 1.75) v += d;
  }
  return v;
}

function addFeat(tr: Track, d: Detection, clean: boolean) {
  if (!d.feat || !clean) return;
  for (let i = 0; i < FEAT_LEN; i++) tr.cur.featSum[i] += d.feat[i];
  tr.cur.featN++;
  if (!tr.feat) tr.feat = new Float32Array(d.feat);
  else for (let i = 0; i < FEAT_LEN; i++) tr.feat[i] = tr.feat[i] * 0.9 + d.feat[i] * 0.1;
}

// ───────── 조각 잇기 / 멤버 수로 묶기 ─────────

export interface Piece {
  samples: TrackSample[];
  feat: Float32Array | null;
  start: number;
  end: number;
  seg: number;
  len: number;
  contact: boolean;
  /** 시작·끝 무렵 움직임 (발 위치 기준, 픽셀/초) */
  vStart: [number, number];
  vEnd: [number, number];
}

function velocity(s: TrackSample[], fromEnd: boolean): [number, number] {
  const k = Math.min(s.length, 6);
  if (k < 2) return [0, 0];
  const part = fromEnd ? s.slice(s.length - k) : s.slice(0, k);
  const a = part[0];
  const b = part[part.length - 1];
  const dt = b[0] - a[0];
  if (dt <= 0) return [0, 0];
  return [(b[1] + b[3] / 2 - (a[1] + a[3] / 2)) / dt, (b[2] + b[4] - (a[2] + a[4])) / dt];
}

function toPiece(b: PieceBuilder): Piece {
  const s = b.samples;
  return {
    samples: s,
    feat: b.featN > 0 ? b.featSum.map((v) => v / b.featN) : null,
    start: s[0][0],
    end: s[s.length - 1][0],
    seg: b.seg,
    len: s.length,
    contact: b.contact,
    vStart: velocity(s, false),
    vEnd: velocity(s, true),
  };
}

function close(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean {
  return Math.abs(a.x + a.w / 2 - (b.x + b.w / 2)) < 0.75 * Math.max(a.w, b.w) && Math.abs(a.y + a.h - (b.y + b.h)) < 0.45 * Math.max(a.h, b.h);
}

/**
 * 무대 위 사람 수 추정 (프레임별 검출 수로): 점수 0.3 이상 검출 수의 상위 15% 지점에서, 그 순간 관객으로 본 사람 수를 뺀다.
 * 조각 단위 추정은 멤버들이 늘 붙어 있거나 화면 전환이 잦으면 조각이 잘게 끊겨 인원을 적게 센다.
 */
function estimateSeen(seen: [number, number][], audience: Piece[]): number {
  if (!seen.length) return 0;
  const adj = seen.map(([t, n]) => n - audience.filter((p) => p.start <= t && p.end >= t).length);
  const s = adj.sort((a, b) => a - b);
  return Math.max(0, s[Math.floor(s.length * 0.85)]);
}

/** 무대 위 사람 수 추정: 또렷한 조각이 동시에 몇 개 있었는지의 상위 10% 지점 (관객 조각을 뺀 뒤) */
function estimateStage(pieces: Piece[]): number {
  // 붙어 있던 동안의 조각도 센다 (멤버들이 늘 가까이 붙어 춤추는 영상에서 인원을 적게 세지 않게)
  const solid = pieces.filter((p) => p.len >= 5);
  if (!solid.length) return 0;
  const t0 = Math.min(...solid.map((p) => p.start));
  const t1 = Math.max(...solid.map((p) => p.end));
  const counts: number[] = [];
  for (let t = t0; t <= t1; t += 0.5) counts.push(solid.filter((p) => p.start <= t && p.end >= t).length);
  return estimateMembers(counts);
}

/** 화면에 동시에 보인 사람 수 추정 (확실한 검출 수의 상위 10% 지점) */
export function estimateMembers(counts: number[]): number {
  if (counts.length === 0) return 1;
  const s = [...counts].sort((a, b) => a - b);
  return Math.max(1, s[Math.floor(s.length * 0.9)]);
}

function mergeSamples(g: Piece[]): TrackSample[] {
  const all = g.flatMap((p) => p.samples).sort((a, b) => a[0] - b[0]);
  // 같은 시각 샘플이 겹치면 신뢰도 높은 쪽만
  const out: TrackSample[] = [];
  for (const s of all) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - s[0]) < 1e-3) {
      if (s[5] > last[5]) out[out.length - 1] = s;
    } else out.push(s);
  }
  return out;
}

/**
 * 잠깐 가려져 끊긴 구간(최대 maxGap초)을 앞뒤 위치로 이어 박스를 메운다.
 * 끊기기 전후 위치가 너무 멀면(다른 곳으로 이동) 메우지 않는다. 메운 샘플은 신뢰도를 낮게(0.05) 둔다.
 */
export function fillGaps(s: TrackSample[], maxGap: number, step: number): TrackSample[] {
  if (maxGap <= 0 || s.length < 2) return s;
  const out: TrackSample[] = [s[0]];
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1];
    const b = s[i];
    const gap = b[0] - a[0];
    if (gap > step * 1.6 && gap <= maxGap) {
      const h = (a[4] + b[4]) / 2;
      const dist = Math.hypot(b[1] + b[3] / 2 - (a[1] + a[3] / 2), b[2] + b[4] - (a[2] + a[4])) / h;
      if (dist <= 0.6 + 0.8 * gap) {
        const k = Math.floor(gap / step);
        for (let j = 1; j < k; j++) {
          const u = (j * step) / gap;
          const r = (v: number) => Math.round(v * 10) / 10;
          out.push([Math.round((a[0] + j * step) * 100) / 100, r(a[1] + (b[1] - a[1]) * u), r(a[2] + (b[2] - a[2]) * u), r(a[3] + (b[3] - a[3]) * u), r(a[4] + (b[4] - a[4]) * u), 0.05]);
        }
      }
    }
    out.push(b);
  }
  return out;
}

function at(p: Piece, which: 'start' | 'end') {
  const s = which === 'start' ? p.samples[0] : p.samples[p.samples.length - 1];
  return { t: s[0], cx: s[1] + s[3] / 2, fy: s[2] + s[4], h: s[4] };
}

/**
 * 조각 a가 끝난 뒤 조각 b로 같은 사람이 이어질 때의 "움직임" 비용. Infinity = 불가.
 * - 같은 카메라 구간이면: a가 움직이던 방향·속도로 예측한 위치와 b의 시작 위치, 움직임 방향이 이어지는지 비교
 * - 컷을 넘거나 오래 끊겼으면: 위치는 판단할 수 없어 일정한 값
 */
function motionCost(a: Piece, b: Piece): number {
  const gap = b.start - a.end;
  if (gap < -0.05) return Infinity;
  const g = Math.max(0, gap);
  if (a.seg !== b.seg || g > 8) return 0.6 + 0.01 * Math.min(g, 20);
  const e = at(a, 'end');
  const s = at(b, 'start');
  const h = (e.h + s.h) / 2;
  const tp = Math.min(g, 1);
  const px = e.cx + a.vEnd[0] * tp;
  const py = e.fy + a.vEnd[1] * tp;
  const dist = Math.min(Math.hypot(px - s.cx, py - s.fy), Math.hypot(e.cx - s.cx, e.fy - s.fy) * 1.3) / h;
  const allowed = 0.5 + 1.0 * g;
  if (dist > allowed) return Infinity;
  // 움직이던 방향이 이어지는지 (교차할 때 가장 강한 단서)
  const dv = a.len >= 3 && b.len >= 3 ? Math.hypot(a.vEnd[0] - b.vStart[0], a.vEnd[1] - b.vStart[1]) / h : 0.5;
  const sizeJump = Math.abs(Math.log(s.h / e.h));
  return (dist / allowed) * 0.6 + Math.min(dv, 3) * 0.25 + sizeJump * 0.8 + 0.01 * g;
}

interface Identity {
  pieces: Piece[];
  featSum: Float32Array;
  featW: number;
}

function identityFeat(id: Identity): Float32Array | null {
  return id.featW > 0 ? id.featSum.map((v) => v / id.featW) : null;
}

function addToIdentity(id: Identity, p: Piece) {
  id.pieces.push(p);
  if (p.feat && !p.contact && p.len >= 3) {
    for (let i = 0; i < FEAT_LEN; i++) id.featSum[i] += p.feat[i] * p.len;
    id.featW += p.len;
  }
}

function newIdentity(p: Piece): Identity {
  const id: Identity = { pieces: [], featSum: new Float32Array(FEAT_LEN), featW: 0 };
  addToIdentity(id, p);
  return id;
}

/** 조각 p를 사람 id에 넣을 때의 비용: 앞뒤 조각과의 움직임 + 옷 색. Infinity = 불가 */
function fitCost(id: Identity, p: Piece, w: readonly number[] = DEFAULT_WEIGHTS): number {
  let before: Piece | null = null;
  let after: Piece | null = null;
  for (const q of id.pieces) {
    if (overlapsInTime(q, p)) return Infinity;
    if (q.end <= p.start + 0.05 && (!before || q.end > before.end)) before = q;
    if (q.start >= p.end - 0.05 && (!after || q.start < after.start)) after = q;
  }
  let m = 0;
  let k = 0;
  if (before) {
    const c = motionCost(before, p);
    if (!Number.isFinite(c)) return Infinity;
    m += c;
    k++;
  }
  if (after) {
    const c = motionCost(p, after);
    if (!Number.isFinite(c)) return Infinity;
    m += c;
    k++;
  }
  const f = identityFeat(id);
  const appRaw = f && p.feat ? featDistance(f, p.feat, w) : 0.3;
  // 맞닿은 동안·아주 짧은 조각은 색이 섞였거나 불확실해 색 비교를 약하게
  const solid = !p.contact && p.len >= 3;
  if (solid && appRaw > 0.5) return Infinity;
  return (k ? m / k : 0.6) + appRaw * (solid ? 1 : 0.3);
}

/**
 * 조각들을 N명에게 나눠 묶는다.
 * 1) 가장 많은 사람이 동시에 또렷하게 보인 순간의 조각들로 N명을 정한다
 * 2) 그 순간에서 앞·뒤로 시간을 따라가며, 비슷한 시각에 나타난 조각들을 한꺼번에(헝가리안) 움직임·옷 색이 맞는 사람에게 붙인다
 * 3) 짧은 조각·맞닿은 동안의 조각은 마지막에 들어갈 자리가 있으면 붙인다
 * 어디에도 안 맞는 긴 조각은 따로 둔다(화면에서 "합치기" 후보). 아주 짧은 것은 버린다.
 */
export function groupByMembers(pieces: Piece[], n: number, opts: { repair?: boolean } = {}): Piece[][] {
  const solid = pieces.filter((p) => !p.contact && p.len >= 5);
  const minor = pieces.filter((p) => !(!p.contact && p.len >= 5));
  const ids: Identity[] = [];
  const extras: Piece[][] = [];

  // 1) 씨앗: 동시에 보인 조각 수가 가장 많고(최대 N), 그 조각들이 가장 긴 순간
  const seed = seedPieces(solid, n);
  for (const p of seed) ids.push(newIdentity(p));
  const seeded = new Set(seed);
  // 씨앗(확실히 다른 사람들)끼리 비교해, 이 영상에서 사람을 잘 가르는 부분(머리·상의·하의)에 무게를 둔다
  const w = partWeights(seed.map((p) => p.feat));

  const place = (p: Piece, allowNew: boolean): boolean => {
    let best = -1;
    let bestCost = Infinity;
    ids.forEach((id, gi) => {
      const c = fitCost(id, p, w);
      if (c < bestCost) {
        bestCost = c;
        best = gi;
      }
    });
    if (best >= 0) {
      addToIdentity(ids[best], p);
      return true;
    }
    if (allowNew && ids.length < n) {
      ids.push(newIdentity(p));
      return true;
    }
    return false;
  };

  // 2) 씨앗 시점에서 앞·뒤로 시간을 따라가며, 비슷한 시각에 나타난 조각들을 한꺼번에 짝짓기(헝가리안)
  const seedT = seed.length ? Math.max(...seed.map((p) => p.start)) : 0;
  const rest = solid.filter((q) => !seeded.has(q));
  const forward = rest.filter((p) => p.start >= seedT).sort((x, y) => x.start - y.start);
  const backward = rest.filter((p) => p.start < seedT).sort((x, y) => y.end - x.end);
  const NEW_COST = 1.5;

  const runBatches = (list: Piece[], dir: 1 | -1) => {
    let i = 0;
    while (i < list.length) {
      const key = (p: Piece) => (dir === 1 ? p.start : -p.end);
      const k0 = key(list[i]);
      const batch: Piece[] = [];
      while (i < list.length && key(list[i]) < k0 + 0.3) batch.push(list[i++]);
      const slotsNew = Math.max(0, n - ids.length);
      const cost = batch.map((p) => [
        ...ids.map((id) => {
          // 진행 방향으로 이웃한 조각과의 움직임 + 옷 색
          let nb: Piece | null = null;
          for (const q of id.pieces) {
            if (overlapsInTime(q, p)) return Infinity;
            if (dir === 1 && q.end <= p.start + 0.05 && (!nb || q.end > nb.end)) nb = q;
            if (dir === -1 && q.start >= p.end - 0.05 && (!nb || q.start < nb.start)) nb = q;
          }
          const m = nb ? (dir === 1 ? motionCost(nb, p) : motionCost(p, nb)) : 0.6;
          if (!Number.isFinite(m)) return Infinity;
          const f = identityFeat(id);
          const app = f && p.feat ? featDistance(f, p.feat, w) : 0.3;
          if (app > 0.5) return Infinity;
          return m + app;
        }),
        ...Array.from({ length: slotsNew }, () => NEW_COST),
      ]);
      hungarian(cost).forEach((col, bi) => {
        const p = batch[bi];
        if (col < 0) extras.push([p]);
        else if (col < ids.length) addToIdentity(ids[col], p);
        else ids.push(newIdentity(p));
      });
    }
  };
  runBatches(forward, 1);
  runBatches(backward, -1);

  // 3) 짧은·맞닿은 조각: 들어갈 자리가 있으면 붙이고, 아주 짧은 것은 버린다
  for (const p of minor.sort((x, y) => y.len - x.len)) {
    if (!place(p, false) && p.len >= 5) extras.push([p]);
  }
  const groups = ids.map((id) => id.pieces);
  if (opts.repair !== false) repairSwaps(groups, w);
  return [...groups, ...extras];
}

// ───────── 교차 뒤 뒤바뀜 바로잡기 ─────────

const BROKEN = 2; // 이어질 수 없는 움직임 한 번의 벌점

/** 한 사람(조각 목록)의 비용: 이어지는 조각 사이 움직임 + 각 조각 옷 색이 그 사람 평균과 다른 정도 */
function chainCost(ps: Piece[], w: readonly number[]): number {
  const s = [...ps].sort((a, b) => a.start - b.start);
  let c = 0;
  for (let i = 1; i < s.length; i++) {
    if (overlapsInTime(s[i - 1], s[i])) return Infinity;
    const m = motionCost(s[i - 1], s[i]);
    c += Number.isFinite(m) ? m : BROKEN;
  }
  // 겉모습: 또렷한 조각들의 길이 가중 평균과 비교
  let wsum = 0;
  const mean = new Float32Array(FEAT_LEN);
  for (const p of s)
    if (p.feat && !p.contact && p.len >= 3) {
      for (let i = 0; i < FEAT_LEN; i++) mean[i] += p.feat[i] * p.len;
      wsum += p.len;
    }
  if (wsum > 0) {
    for (let i = 0; i < FEAT_LEN; i++) mean[i] /= wsum;
    for (const p of s) if (p.feat && !p.contact && p.len >= 3) c += featDistance(mean, p.feat, w) * Math.min(p.len, 30) * 0.3;
  }
  return c;
}

/** 이어지는 두 조각 사이 움직임 비용 (겹치면 불가, 이어질 수 없으면 벌점) */
function linkCost(p: Piece | undefined, q: Piece | undefined): number {
  if (!p || !q) return 0;
  if (overlapsInTime(p, q)) return Infinity;
  const m = motionCost(p, q);
  return Number.isFinite(m) ? m : BROKEN;
}

/** 이 사람(조각 목록)의 평균 겉모습 */
function meanFeat(ps: Piece[]): Float32Array | null {
  let wsum = 0;
  const mean = new Float32Array(FEAT_LEN);
  for (const p of ps)
    if (p.feat && !p.contact && p.len >= 3) {
      for (let i = 0; i < FEAT_LEN; i++) mean[i] += p.feat[i] * p.len;
      wsum += p.len;
    }
  if (!wsum) return null;
  for (let i = 0; i < FEAT_LEN; i++) mean[i] /= wsum;
  return mean;
}

function lowerBound(ps: Piece[], t: number): number {
  let lo = 0;
  let hi = ps.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ps[mid].start < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * 교차 지점 바로잡기: 두 사람 사이에서 [t1, t2) 구간의 조각을 맞바꿔 보고 전체 비용이 줄면 바꾼다.
 * - t2 = 끝이면 "어느 순간 이후 통째로" (교차하며 이름이 뒤바뀐 채 이어진 경우)
 * - t2 = 다음 경계 1~4개면 "그 사이만" (교차하며 잠깐 바뀌었다 돌아온 경우)
 * 빠르게 고르기 위해 후보마다 바뀌는 경계의 움직임 비용과 옮겨지는 조각의 겉모습 차이만 계산하고,
 * 고른 후보는 전체 비용으로 다시 확인한 뒤 적용한다. 더 나아지지 않을 때까지 반복(최대 6바퀴).
 */
export function repairSwaps(groups: Piece[][], w: readonly number[]): void {
  const WINDOW = 4;
  /** 겉모습 비용: 조각들의 평균 겉모습과 각 조각의 차이 (chainCost의 겉모습 부분과 같음) */
  const appTotal = (ps: Piece[]) => {
    const f = meanFeat(ps);
    if (!f) return 0;
    let c = 0;
    for (const p of ps) if (p.feat && !p.contact && p.len >= 3) c += featDistance(f, p.feat, w) * Math.min(p.len, 30) * 0.3;
    return c;
  };
  for (let round = 0; round < 6; round++) {
    let improved = false;
    for (let a = 0; a < groups.length; a++)
      for (let b = a + 1; b < groups.length; b++) {
        const A = [...groups[a]].sort((x, y) => x.start - y.start);
        const B = [...groups[b]].sort((x, y) => x.start - y.start);
        const appNow = appTotal(A) + appTotal(B);
        // 앞 조각 P → 구간 조각들 → 뒤 조각 N 의 경계 움직임 비용 (구간 안쪽 연결은 그대로 따라간다)
        const edge = (P: Piece | undefined, seg: Piece[], s0: number, s1: number, N: Piece | undefined) =>
          s0 === s1 ? linkCost(P, N) : linkCost(P, seg[s0]) + linkCost(seg[s1 - 1], N);
        const times = [...new Set([...A, ...B].map((p) => p.start))].sort((x, y) => x - y);
        const cands: { gain: number; na: Piece[]; nb: Piece[] }[] = [];
        for (let i = 1; i < times.length; i++) {
          const t1 = times[i];
          const a0 = lowerBound(A, t1);
          const b0 = lowerBound(B, t1);
          const ends = [Infinity, ...times.slice(i + 1, i + 1 + WINDOW)];
          for (const t2 of ends) {
            const a1 = t2 === Infinity ? A.length : lowerBound(A, t2);
            const b1 = t2 === Infinity ? B.length : lowerBound(B, t2);
            if (a0 === a1 && b0 === b1) continue;
            const mBefore = edge(A[a0 - 1], A, a0, a1, A[a1]) + edge(B[b0 - 1], B, b0, b1, B[b1]);
            const mAfter = edge(A[a0 - 1], B, b0, b1, A[a1]) + edge(B[b0 - 1], A, a0, a1, B[b1]);
            if (!Number.isFinite(mAfter)) continue;
            const na = [...A.slice(0, a0), ...B.slice(b0, b1), ...A.slice(a1)];
            const nb = [...B.slice(0, b0), ...A.slice(a0, a1), ...B.slice(b1)];
            const gain = mBefore - mAfter + appNow - (appTotal(na) + appTotal(nb));
            if (gain > 0.05) cands.push({ gain, na, nb });
          }
        }
        // 가장 이득이 큰 후보부터, 떨어진 조각끼리 시간이 겹치지 않는지 전체로 확인하고 적용
        cands.sort((x, y) => y.gain - x.gain);
        for (const c of cands) {
          if (Number.isFinite(chainCost(c.na, w)) && Number.isFinite(chainCost(c.nb, w))) {
            groups[a] = c.na;
            groups[b] = c.nb;
            improved = true;
            break;
          }
        }
      }
    if (!improved) break;
  }
}

/** 동시에 또렷이 보인 조각이 가장 많고(최대 N) 그 조각들이 가장 긴 순간의 조각들 = 확실히 서로 다른 사람들 */
function seedPieces(solid: Piece[], n: number): Piece[] {
  let seed: Piece[] = [];
  let seedScore = -1;
  const times = [...new Set(solid.flatMap((p) => [p.start + 0.01, (p.start + p.end) / 2]))];
  for (const t of times) {
    const live = solid.filter((p) => p.start <= t && p.end >= t).sort((a, b) => b.len - a.len).slice(0, n);
    const score = live.length * 1e6 + live.reduce((acc, p) => acc + p.len, 0);
    if (score > seedScore) {
      seedScore = score;
      seed = live;
    }
  }
  return seed;
}

function overlapsInTime(a: Piece, b: Piece): boolean {
  const lo = Math.max(a.start, b.start);
  const hi = Math.min(a.end, b.end);
  return hi - lo > 0.05;
}
