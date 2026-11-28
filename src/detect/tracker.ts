// 프레임별 사람 박스를 이어 붙여 ID를 유지하는 간단한 추적기 (ByteTrack 계열 아이디어의 축소판)
// - 다음 위치를 속도로 예측해 IoU로 짝짓는다
// - 가려진 동안에도 ID를 2초 유지하고, 다시 나타나면 위치·크기가 비슷한 박스와 잇는다
// 원본 추적 오류(ID 뒤바뀜, 짧은 ID)는 멤버 지정 화면의 교환·합치기로 고친다.

import type { TrackSample } from '../core/types';
import { featDistance, FEAT_LEN } from './appearance';

export interface Detection {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  /** 겉모습 특징(색 분포) — 재식별용 */
  feat?: Float32Array;
}

interface Active {
  id: number;
  last: Detection;
  lastT: number;
  vx: number;
  vy: number;
  samples: TrackSample[];
  featSum: Float32Array;
  featN: number;
}

export interface TrackerOptions {
  /** 이 시간(초) 동안 안 보여도 같은 ID로 다시 이을 수 있다 */
  keepAlive: number;
  /** 새 ID를 만들 최소 점수 */
  newTrackScore: number;
  /** 이보다 짧게 보인 트랙은 버린다(초) */
  minVisible: number;
}

const DEFAULTS: TrackerOptions = { keepAlive: 2, newTrackScore: 0.5, minVisible: 1 };

export function iou(a: Detection, b: Detection): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

export class Tracker {
  private active: Active[] = [];
  private done: Active[] = [];
  private nextId = 1;
  private opts: TrackerOptions;

  constructor(opts: Partial<TrackerOptions> = {}) {
    this.opts = { ...DEFAULTS, ...opts };
  }

  update(t: number, dets: Detection[]): void {
    // 오래 안 보인 트랙 정리
    const alive: Active[] = [];
    for (const tr of this.active) (t - tr.lastT > this.opts.keepAlive ? this.done : alive).push(tr);
    this.active = alive;

    const pairs: { ti: number; di: number; score: number }[] = [];
    this.active.forEach((tr, ti) => {
      const gap = Math.min(t - tr.lastT, 1);
      const pred: Detection = { ...tr.last, x: tr.last.x + tr.vx * gap, y: tr.last.y + tr.vy * gap };
      dets.forEach((d, di) => {
        const ov = iou(pred, d);
        if (ov >= 0.2) {
          pairs.push({ ti, di, score: 1 + ov });
          return;
        }
        // 가려졌다 다시 나타난 경우: 중심 거리·크기로 잇기
        if (t - tr.lastT > 0.3) {
          const dx = pred.x + pred.w / 2 - (d.x + d.w / 2);
          const dy = pred.y + pred.h - (d.y + d.h);
          const dist = Math.hypot(dx, dy);
          const ratio = d.h / pred.h;
          const lim = 0.6 * pred.h;
          if (dist < lim && ratio > 0.7 && ratio < 1.4) pairs.push({ ti, di, score: 1 - dist / lim });
        }
      });
    });
    pairs.sort((a, b) => b.score - a.score);

    const usedT = new Set<number>();
    const usedD = new Set<number>();
    for (const p of pairs) {
      if (usedT.has(p.ti) || usedD.has(p.di)) continue;
      usedT.add(p.ti);
      usedD.add(p.di);
      const tr = this.active[p.ti];
      const d = dets[p.di];
      const dt = t - tr.lastT;
      if (dt > 0) {
        const vx = (d.x - tr.last.x) / dt;
        const vy = (d.y - tr.last.y) / dt;
        tr.vx = tr.vx * 0.5 + vx * 0.5;
        tr.vy = tr.vy * 0.5 + vy * 0.5;
      }
      tr.last = d;
      tr.lastT = t;
      tr.samples.push(sample(t, d));
      addFeat(tr, d);
    }

    dets.forEach((d, di) => {
      if (usedD.has(di) || d.score < this.opts.newTrackScore) return;
      // 이미 있는 트랙과 크게 겹치면 중복 검출로 보고 무시
      if (this.active.some((tr) => tr.lastT === t && iou(tr.last, d) > 0.5)) return;
      const tr: Active = { id: this.nextId++, last: d, lastT: t, vx: 0, vy: 0, samples: [sample(t, d)], featSum: new Float32Array(FEAT_LEN), featN: 0 };
      addFeat(tr, d);
      this.active.push(tr);
    });
  }

  /**
   * 추적 결과. 오래 보인 트랙부터 ID 1, 2, 3… 을 다시 붙인다.
   * @param step 샘플 간격(초) — 보인 시간 계산용
   */
  result(step: number, expectedMembers?: number): Record<string, TrackSample[]> {
    const pieces = [...this.done, ...this.active].filter((tr) => visibleTime(tr.samples, step) >= Math.min(0.6, this.opts.minVisible));
    let linked = stitch(pieces, { maxGap: 8, maxApp: 0.22 });
    // 멤버 수보다 많으면 조건을 조금 풀어 한 번 더 잇는다
    if (expectedMembers && countMain(linked, step) > expectedMembers) linked = stitch(linked, { maxGap: 20, maxApp: 0.35 });
    const all = linked
      .map((tr) => ({ tr, visible: visibleTime(tr.samples, step) }))
      .filter((x) => x.visible >= this.opts.minVisible)
      .sort((a, b) => b.visible - a.visible || a.tr.samples[0][0] - b.tr.samples[0][0]);
    const out: Record<string, TrackSample[]> = {};
    all.forEach((x, i) => (out[String(i + 1)] = x.tr.samples));
    return out;
  }
}

function sample(t: number, d: Detection): TrackSample {
  const r = (v: number) => Math.round(v * 10) / 10;
  return [Math.round(t * 100) / 100, r(d.x), r(d.y), r(d.w), r(d.h), Math.round(d.score * 100) / 100];
}

function visibleTime(s: TrackSample[], step: number): number {
  let v = step;
  for (let i = 1; i < s.length; i++) {
    const d = s[i][0] - s[i - 1][0];
    if (d <= step * 1.75) v += d;
  }
  return v;
}

function addFeat(tr: Active, d: Detection) {
  if (!d.feat) return;
  for (let i = 0; i < FEAT_LEN; i++) tr.featSum[i] += d.feat[i];
  tr.featN++;
}

function meanFeat(tr: Active): Float32Array | null {
  if (tr.featN === 0) return null;
  return tr.featSum.map((v) => v / tr.featN);
}

function countMain(trs: Active[], step: number): number {
  const vis = trs.map((t) => visibleTime(t.samples, step));
  const longest = Math.max(0, ...vis);
  return vis.filter((v) => v >= longest * 0.25).length;
}

/**
 * 재식별: 끝난 조각(a)과 나중에 시작한 조각(b)을 겉모습 색·위치가 맞으면 하나로 잇는다.
 * 사람이 1초에 키의 0.8배 이상 움직였다고 봐야 하는 연결은 하지 않는다.
 */
export function stitch(trs: Active[], opt: { maxGap: number; maxApp: number }): Active[] {
  const items = [...trs].sort((a, b) => a.samples[0][0] - b.samples[0][0]);
  const feats = items.map(meanFeat);
  const cand: { a: number; b: number; cost: number }[] = [];
  for (let i = 0; i < items.length; i++) {
    const A = items[i].samples;
    const aEnd = A[A.length - 1];
    for (let j = 0; j < items.length; j++) {
      if (i === j) continue;
      const B = items[j].samples;
      const bStart = B[0];
      const gap = bStart[0] - aEnd[0];
      if (gap <= 0 || gap > opt.maxGap) continue;
      const fa = feats[i];
      const fb = feats[j];
      const app = fa && fb ? featDistance(fa, fb) : 0.5;
      if (app > opt.maxApp) continue;
      const hAvg = (aEnd[4] + bStart[4]) / 2;
      const dist = Math.hypot(aEnd[1] + aEnd[3] / 2 - (bStart[1] + bStart[3] / 2), aEnd[2] + aEnd[4] - (bStart[2] + bStart[4])) / hAvg;
      const allowed = 0.6 + 0.8 * gap;
      if (dist > allowed) continue;
      cand.push({ a: i, b: j, cost: app + 0.15 * (dist / allowed) + 0.01 * gap });
    }
  }
  cand.sort((x, y) => x.cost - y.cost);
  const next = new Map<number, number>();
  const prev = new Map<number, number>();
  for (const c of cand) {
    if (next.has(c.a) || prev.has(c.b)) continue;
    // 고리 방지
    let k: number | undefined = c.b;
    let loop = false;
    while (k !== undefined) {
      if (k === c.a) {
        loop = true;
        break;
      }
      k = next.get(k);
    }
    if (loop) continue;
    next.set(c.a, c.b);
    prev.set(c.b, c.a);
  }
  const out: Active[] = [];
  items.forEach((it, i) => {
    if (prev.has(i)) return;
    const chain: Active = { ...it, samples: [...it.samples], featSum: new Float32Array(it.featSum), featN: it.featN };
    let k = next.get(i);
    while (k !== undefined) {
      const n = items[k];
      chain.samples.push(...n.samples);
      for (let f = 0; f < FEAT_LEN; f++) chain.featSum[f] += n.featSum[f];
      chain.featN += n.featN;
      k = next.get(k);
    }
    out.push(chain);
  });
  return out;
}
