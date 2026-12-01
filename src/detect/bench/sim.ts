// 추적 정확도 평가용 시뮬레이션 (실제 영상 없이 추적기를 비교하기 위함)
// 데모의 5인 동선(교차·대형 변경 포함)을 정답으로 두고, 실제 검출기에서 생기는 문제를 섞는다:
// - 겹치면 뒤쪽 사람은 가려져 놓치거나(신뢰도↓) 박스가 잘림
// - 무작위 누락, 박스 흔들림, 오검출
// - 비슷한 의상(상의·하의 색이 서로 가까움, 머리색은 사람마다 다르지만 겹치기도 함), 겹칠 때 색이 섞임
// - 빠른 스텝(0.4초 안에 옆으로 크게 이동)
// - 카메라 컷(확대 화면으로 바뀌었다 돌아옴)

import { demoTruthBox } from '../../core/demo';
import { maxGapFor, sampleAt } from '../../core/tracks';
import type { Box, TrackSample } from '../../core/types';
import { BINS, FEAT_LEN, normalize } from '../appearance';

export interface SimDetection {
  /** 관객이면 음수 */
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  feat: Float32Array;
  /** 정답 멤버(오검출은 0) */
  gt: number;
}

export interface SimFrame {
  t: number;
  dets: SimDetection[];
  cut: boolean;
  truth: { id: number; box: Box }[];
}

export interface Scenario {
  name: string;
  members: number[];
  from: number;
  to: number;
  step: number;
  /** 의상 비슷한 정도 0(모두 다름)~1(거의 같음) */
  similarOutfits: number;
  missRate: number;
  jitter: number;
  falsePositives: number;
  fastSteps: boolean;
  cuts: { from: number; to: number; zoom: number; cx: number; cy: number }[];
  seed: number;
  /** 화면 아래에 걸친 앞줄 관객 수 (머리·어깨만 보임) */
  audience?: number;
  /** 무대 앞(카메라 가까이)에 서 있는 스태프·관객 수 */
  nearCrowd?: number;
  /** 무대 옆·앞에 서서 보는 관객 수 (온몸이 보이고 화면 아래로 잘리지 않음, 거의 움직이지 않음) */
  sideCrowd?: number;
  /** 어두운 정도 0~1: 검출 점수가 낮아지고 색이 어둡게 뭉개진다 */
  dim?: number;
}

export const SCENARIOS: Scenario[] = [
  { name: '기본(고정캠)', members: [1, 2, 3, 4, 5], from: 0, to: 192, step: 0.2, similarOutfits: 0.3, missRate: 0.05, jitter: 0.02, falsePositives: 0.01, fastSteps: true, cuts: [], seed: 1 },
  { name: '비슷한 의상', members: [1, 2, 3, 4, 5], from: 0, to: 192, step: 0.2, similarOutfits: 0.8, missRate: 0.05, jitter: 0.02, falsePositives: 0.01, fastSteps: true, cuts: [], seed: 2 },
  {
    name: '카메라 컷',
    members: [1, 2, 3, 4, 5],
    from: 0,
    to: 192,
    step: 0.2,
    similarOutfits: 0.4,
    missRate: 0.05,
    jitter: 0.02,
    falsePositives: 0.01,
    fastSteps: true,
    cuts: [
      { from: 30, to: 40, zoom: 1.8, cx: 960, cy: 650 },
      { from: 95, to: 104, zoom: 1.5, cx: 700, cy: 600 },
      { from: 140, to: 150, zoom: 1.6, cx: 1200, cy: 640 },
    ],
    seed: 3,
  },
  { name: '관객 있음', members: [1, 2, 3, 4, 5], from: 0, to: 192, step: 0.2, similarOutfits: 0.4, missRate: 0.05, jitter: 0.02, falsePositives: 0.01, fastSteps: true, cuts: [], seed: 5, audience: 4, nearCrowd: 1 },
  { name: '서서 보는 관객', members: [1, 2, 3, 4, 5], from: 0, to: 192, step: 0.2, similarOutfits: 0.4, missRate: 0.05, jitter: 0.02, falsePositives: 0.01, fastSteps: true, cuts: [], seed: 7, sideCrowd: 3 },
  { name: '어두운 조명', members: [1, 2, 3, 4, 5], from: 0, to: 192, step: 0.2, similarOutfits: 0.4, missRate: 0.12, jitter: 0.035, falsePositives: 0.015, fastSteps: true, cuts: [], seed: 6, dim: 0.8 },
  { name: '나쁜 조건', members: [1, 2, 3, 4, 5], from: 0, to: 192, step: 0.2, similarOutfits: 0.7, missRate: 0.12, jitter: 0.04, falsePositives: 0.03, fastSteps: true, cuts: [{ from: 60, to: 70, zoom: 1.7, cx: 900, cy: 640 }], seed: 4 },
];

function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(r: () => number) {
  return Math.sqrt(-2 * Math.log(Math.max(1e-9, r()))) * Math.cos(2 * Math.PI * r());
}

function overlapFrac(back: Box, front: Box): number {
  const x1 = Math.max(back.x, front.x);
  const y1 = Math.max(back.y, front.y);
  const x2 = Math.min(back.x + back.w, front.x + front.w);
  const y2 = Math.min(back.y + back.h, front.y + front.h);
  return (Math.max(0, x2 - x1) * Math.max(0, y2 - y1)) / (back.w * back.h);
}

const W = 1920;
const H = 1080;

export function simulate(sc: Scenario): SimFrame[] {
  const r = prng(sc.seed);
  // 멤버별 겉모습: 머리(머리카락+피부), 상의, 하의를 따로 만든다
  const block = (pairs: [number, number][]) => {
    const b = new Float32Array(BINS);
    for (const [i, v] of pairs) b[i] += v;
    return b;
  };
  // 머리색 팔레트(검정이 둘, 나머지는 다름) + 공통 피부색(색상 1칸)
  const HAIR: [number, number][][] = [
    [[12, 0.6]], // 검정
    [[1, 0.35], [13, 0.25]], // 갈색
    [[12, 0.45], [13, 0.15]], // 검정(조금 밝음)
    [[2, 0.4], [15, 0.2]], // 금발
    [[11, 0.45], [14, 0.15]], // 분홍 염색
    [[8, 0.4], [13, 0.2]], // 파랑 염색
  ];
  const commonTop = block([[12, 0.6], [13, 0.3]]);
  const commonBottom = block([[12, 0.8], [13, 0.2]]);
  const base = new Map<number, Float32Array>();
  for (const m of sc.members) {
    const f = new Float32Array(FEAT_LEN);
    const head = block([...HAIR[(m - 1) % HAIR.length], [1, 0.4]]);
    const ownTop = block([[(m * 5) % 12, 0.7], [(m * 5 + 1) % 12, 0.3]]);
    const ownBottom = block([[(m * 7 + 3) % 12, 0.5], [13, 0.5]]);
    const sim = sc.similarOutfits;
    for (let i = 0; i < BINS; i++) {
      f[i] = head[i];
      f[BINS + i] = ownTop[i] * (1 - sim) + commonTop[i] * sim;
      f[2 * BINS + i] = ownBottom[i] * (1 - sim) * 0.6 + commonBottom[i] * (1 - (1 - sim) * 0.6);
    }
    base.set(m, normalize(f));
  }
  // 빠른 스텝: 멤버마다 무작위 시점에 0.4초 동안 옆으로 이동했다 돌아옴
  const steps = new Map<number, { t: number; dx: number }[]>();
  for (const m of sc.members) {
    const list: { t: number; dx: number }[] = [];
    if (sc.fastSteps) for (let t = sc.from + 2; t < sc.to; t += 3 + r() * 6) list.push({ t, dx: (r() < 0.5 ? -1 : 1) * (0.25 + r() * 0.25) });
    steps.set(m, list);
  }
  const truthAt = (m: number, t: number): Box => {
    const b = demoTruthBox(m, t);
    let dx = 0;
    for (const s of steps.get(m)!) {
      const u = (t - s.t) / 0.8;
      if (u > 0 && u < 1) dx += Math.sin(Math.PI * u) * s.dx * b.h;
    }
    return { ...b, x: b.x + dx };
  };

  const frames: SimFrame[] = [];
  let prevCut = -1;
  for (let t = sc.from; t <= sc.to + 1e-9; t = Math.round((t + sc.step) * 1000) / 1000) {
    const cutIdx = sc.cuts.findIndex((c) => t >= c.from && t < c.to);
    const cut = cutIdx !== prevCut;
    prevCut = cutIdx;
    const cam = cutIdx >= 0 ? sc.cuts[cutIdx] : null;
    const view = (b: Box): Box => {
      if (!cam) return b;
      return { x: (b.x - cam.cx) * cam.zoom + W / 2, y: (b.y - cam.cy) * cam.zoom + H / 2, w: b.w * cam.zoom, h: b.h * cam.zoom, conf: b.conf };
    };
    const truth = sc.members.map((id) => ({ id, box: view(truthAt(id, t)) }));
    // 앞(발이 아래)에 있는 사람이 뒤 사람을 가린다
    const order = [...truth].sort((a, b) => b.box.y + b.box.h - (a.box.y + a.box.h));
    const dets: SimDetection[] = [];
    order.forEach((p, i) => {
      const b = p.box;
      if (b.x + b.w < 0 || b.x > W || b.y > H || b.y + b.h < 0) return;
      let occ = 0;
      let occluder: number | null = null;
      for (let j = 0; j < i; j++) {
        const f = overlapFrac(b, order[j].box);
        if (f > occ) {
          occ = f;
          occluder = order[j].id;
        }
      }
      if (occ > 0.65 || r() < sc.missRate) return;
      let score = 0.6 + r() * 0.35;
      let box = { ...b };
      if (occ > 0.3) {
        score = 0.12 + r() * 0.25;
        // 가려진 쪽은 보이는 부분만 박스로 잡힌다
        const ob = order.find((q) => q.id === occluder)!.box;
        if (ob.x + ob.w / 2 > b.x + b.w / 2) box.w = Math.max(b.w * 0.4, ob.x - b.x);
        else {
          const nx = Math.min(b.x + b.w * 0.6, ob.x + ob.w);
          box.w = b.x + b.w - nx;
          box.x = nx;
        }
      }
      // 어두우면 점수가 전반적으로 낮다
      if (sc.dim) score *= 1 - 0.5 * sc.dim;
      const j = sc.jitter * b.h;
      box = { x: box.x + gauss(r) * j, y: box.y + gauss(r) * j, w: box.w * (1 + gauss(r) * sc.jitter), h: box.h * (1 + gauss(r) * sc.jitter), conf: score };
      // 색: 개인 색 + 잡음, 겹치면 앞사람 색이 섞인다
      const f = new Float32Array(base.get(p.id)!);
      if (occluder !== null && occ > 0.1) {
        const of = base.get(occluder)!;
        for (let k = 0; k < FEAT_LEN; k++) f[k] = f[k] * (1 - occ) + of[k] * occ;
      }
      // 어두우면 색이 검정 쪽으로 뭉개지고 잡음이 커진다
      if (sc.dim) for (let k = 0; k < FEAT_LEN; k++) f[k] = f[k] * (1 - 0.5 * sc.dim) + (k % BINS === 12 ? 0.5 * sc.dim : 0);
      for (let k = 0; k < FEAT_LEN; k++) f[k] = Math.max(0, f[k] + gauss(r) * (0.04 + 0.03 * (sc.dim ?? 0)));
      // 머리가 화면 위로 잘리거나(확대) 너무 작으면 머리 부분은 비어 있다
      if (box.y < 0 || box.h < 120) for (let k = 0; k < BINS; k++) f[k] = 0;
      dets.push({ ...box, score, feat: normalize(f), gt: p.id });
    });
    // 관객: 화면 아래에 머리·어깨가 걸친 앞줄, 무대 앞에 선 스태프 (확대 화면에서는 안 보임)
    if (!cam) {
      for (let a = 0; a < (sc.audience ?? 0); a++) {
        const hw = 170 + ((a * 37) % 60);
        const cx = 240 + a * 430 + Math.sin(t * 0.7 + a) * 25;
        const top = H * (0.72 + 0.04 * (a % 2)) + Math.sin(t * 1.3 + a * 2) * 10;
        if (r() < 0.15) continue;
        const f = normalize(Float32Array.from({ length: FEAT_LEN }, (_, k) => ((k + a * 3) % 7 === 0 ? 0.5 : 0.02) + r() * 0.03));
        dets.push({ x: cx - hw / 2, y: top, w: hw, h: H - top, score: 0.5 + r() * 0.4, feat: f, gt: -1 - a });
      }
      // 서서 보는 관객: 무대 바닥보다 아래(카메라 쪽)에 서 있고 조금 크게 보이며 거의 움직이지 않는다
      for (let a = 0; a < (sc.sideCrowd ?? 0); a++) {
        const h = 470 + a * 25;
        const x = [90, 1650, 1380][a % 3] + Math.sin(t * 0.4 + a) * 12;
        const y = 1030 - h + Math.sin(t * 0.9 + a) * 4;
        if (r() < 0.1) continue;
        const f = normalize(Float32Array.from({ length: FEAT_LEN }, (_, k) => ((k + 2 * a + 1) % 6 === 0 ? 0.5 : 0.02) + r() * 0.03));
        dets.push({ x, y, w: h * 0.36, h, score: 0.6 + r() * 0.3, feat: f, gt: -20 - a });
      }
      for (let a = 0; a < (sc.nearCrowd ?? 0); a++) {
        const h = 820;
        const x = (a % 2 ? W - 260 : 60) + Math.sin(t * 0.3) * 40;
        const y = H * 0.98 - h - 10;
        if (r() < 0.2) continue;
        const f = normalize(Float32Array.from({ length: FEAT_LEN }, (_, k) => ((k + 5 + a) % 5 === 0 ? 0.6 : 0.02) + r() * 0.03));
        dets.push({ x, y, w: h * 0.35, h, score: 0.6 + r() * 0.3, feat: f, gt: -10 - a });
      }
    }
    if (r() < sc.falsePositives * 10) {
      const h = 150 + r() * 250;
      const f = normalize(Float32Array.from({ length: FEAT_LEN }, () => r()));
      dets.push({ x: r() * (W - 100), y: r() * (H - h), w: h * 0.4, h, score: 0.3 + r() * 0.4, feat: f, gt: 0 });
    }
    frames.push({ t, dets, cut, truth });
  }
  return frames;
}

export interface Metrics {
  /** 정답 멤버마다 가장 오래 맡은 출력 ID로 연결한 뒤, 그 ID가 실제로 그 멤버를 따라간 시간 비율 */
  correctFollow: number;
  /** 정답 멤버의 출력 ID가 바뀐 횟수 */
  idSwitches: number;
  /** 1초 이상 보인 출력 ID 개수 (멤버 수에 가까울수록 좋음) */
  ids: number;
  /** 무대 위에 있는데 그 멤버의 박스가 화면에 안 보인(놓친·끊긴) 시간 비율 — 앱 재생과 같은 보간 기준 */
  lost: number;
  /** 결과 ID 중 관객을 따라간 것의 개수 */
  audienceIds: number;
}

function iouBox(a: Box, b: { x: number; y: number; w: number; h: number }) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a.w * a.h + b.w * b.h - inter);
}

export function evaluate(frames: SimFrame[], out: Record<string, TrackSample[]>): Metrics {
  // 프레임별로 출력 샘플을 정답 멤버에 짝짓는다 (IoU가 가장 큰 정답)
  const byT = new Map<number, { oid: string; s: TrackSample }[]>();
  for (const [oid, ss] of Object.entries(out)) {
    for (const s of ss) {
      const k = Math.round(s[0] * 100);
      (byT.get(k) ?? byT.set(k, []).get(k)!).push({ oid, s });
    }
  }
  const seq = new Map<number, (string | null)[]>();
  const counts = new Map<number, Map<string, number>>();
  let visibleTotal = 0;
  for (const f of frames) {
    const items = byT.get(Math.round(f.t * 100)) ?? [];
    const detected = new Set(f.dets.map((d) => d.gt));
    for (const tr of f.truth) {
      if (!detected.has(tr.id)) continue; // 검출 자체가 없던 순간은 추적기 책임이 아님
      visibleTotal++;
      let best: string | null = null;
      let bestIou = 0.3;
      for (const it of items) {
        const v = iouBox(tr.box, { x: it.s[1], y: it.s[2], w: it.s[3], h: it.s[4] });
        if (v > bestIou) {
          bestIou = v;
          best = it.oid;
        }
      }
      (seq.get(tr.id) ?? seq.set(tr.id, []).get(tr.id)!).push(best);
      if (best) {
        const c = counts.get(tr.id) ?? counts.set(tr.id, new Map()).get(tr.id)!;
        c.set(best, (c.get(best) ?? 0) + 1);
      }
    }
  }
  // 정답 ↔ 출력 ID 1:1 연결 (많이 겹친 쌍부터)
  const pairs: { gt: number; oid: string; n: number }[] = [];
  counts.forEach((m, gt) => m.forEach((n, oid) => pairs.push({ gt, oid, n })));
  pairs.sort((a, b) => b.n - a.n);
  const usedGt = new Set<number>();
  const usedO = new Set<string>();
  let correct = 0;
  for (const p of pairs) {
    if (usedGt.has(p.gt) || usedO.has(p.oid)) continue;
    usedGt.add(p.gt);
    usedO.add(p.oid);
    correct += p.n;
  }
  // 놓침: 멤버에 연결된 출력 ID의 박스가 재생 화면에서 안 보이는 순간 (검출이 없던 순간 포함)
  const oidOf = new Map<number, string>();
  {
    const ug = new Set<number>();
    const uo = new Set<string>();
    for (const p of pairs) {
      if (ug.has(p.gt) || uo.has(p.oid)) continue;
      ug.add(p.gt);
      uo.add(p.oid);
      oidOf.set(p.gt, p.oid);
    }
  }
  let onStage = 0;
  let lostN = 0;
  for (const f of frames) {
    for (const tr of f.truth) {
      const b = tr.box;
      if (b.x + b.w < 0 || b.x > W || b.y > H || b.y + b.h < 0) continue;
      onStage++;
      const oid = oidOf.get(tr.id);
      if (!oid || !sampleAt(out[oid], f.t, maxGapFor(5))) lostN++;
    }
  }
  let idSwitches = 0;
  seq.forEach((s) => {
    let last: string | null = null;
    for (const o of s) {
      if (o === null) continue;
      if (last !== null && o !== last) idSwitches++;
      last = o;
    }
  });
  const ids = Object.values(out).filter((s) => s.length >= 5).length;
  // 관객을 따라간 결과 ID: 샘플 절반 이상이 관객 검출과 겹침
  const audDets = new Map<number, SimDetection[]>();
  for (const f of frames) audDets.set(Math.round(f.t * 100), f.dets.filter((d) => d.gt < 0));
  let audienceIds = 0;
  for (const ss of Object.values(out)) {
    if (ss.length < 5) continue;
    let hit = 0;
    for (const s of ss) {
      const ad = audDets.get(Math.round(s[0] * 100)) ?? [];
      if (ad.some((d) => iouBox({ x: s[1], y: s[2], w: s[3], h: s[4], conf: 1 }, d) > 0.4)) hit++;
    }
    if (hit / ss.length > 0.5) audienceIds++;
  }
  return { correctFollow: visibleTotal ? correct / visibleTotal : 0, idSwitches, ids, lost: onStage ? lostN / onStage : 0, audienceIds };
}
