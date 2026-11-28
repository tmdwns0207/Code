// 포즈(관절점) 결과로 사람 검출 보정 — "최고" 정확도 모드
// - 겹친 두 사람이 검출기에서 박스 하나로 합쳐지면, 포즈 두 개로 나눠 박스 두 개로 만든다
// - 박스 아래 끝을 발목 위치로 맞춰 동선(발 위치)이 정확해진다
// - 옷 색은 어깨~엉덩이(몸통) 영역에서만 뽑아 배경·옆 사람 색이 덜 섞인다

import { featDistance } from './appearance';
import type { Detection } from './tracker';

export interface PosePoint {
  x: number; // 영상 픽셀
  y: number;
  v: number; // 보이는 정도 0~1
}

/** MediaPipe 포즈 33점 중 쓰는 번호 */
const NOSE = 0;
const L_SH = 11;
const R_SH = 12;
const L_HIP = 23;
const R_HIP = 24;
const L_ANK = 27;
const R_ANK = 28;
const L_HEEL = 29;
const R_HEEL = 30;

export interface PoseBox {
  box: { x: number; y: number; w: number; h: number };
  torso: { x: number; y: number; w: number; h: number } | null;
  score: number;
}

/** 관절점들로 사람 박스 만들기. 너무 적게 보이면 null */
export function poseToBox(pts: PosePoint[]): PoseBox | null {
  const vis = pts.filter((p) => p.v >= 0.5);
  if (vis.length < 6) return null;
  const sh = [pts[L_SH], pts[R_SH]].filter((p) => p && p.v >= 0.5);
  const hip = [pts[L_HIP], pts[R_HIP]].filter((p) => p && p.v >= 0.5);
  if (sh.length === 0 || hip.length === 0) return null;
  const xs = vis.map((p) => p.x);
  const ys = vis.map((p) => p.y);
  let x0 = Math.min(...xs);
  let x1 = Math.max(...xs);
  const shY = sh.reduce((s, p) => s + p.y, 0) / sh.length;
  const hipY = hip.reduce((s, p) => s + p.y, 0) / hip.length;
  const torsoLen = Math.max(4, hipY - shY);
  // 머리 꼭대기: 코가 보이면 코 위로, 아니면 어깨 위로 몸통 길이만큼
  const nose = pts[NOSE];
  const top = nose && nose.v >= 0.5 ? nose.y - torsoLen * 0.45 : shY - torsoLen * 0.75;
  const feet = [pts[L_ANK], pts[R_ANK], pts[L_HEEL], pts[R_HEEL]].filter((p) => p && p.v >= 0.4);
  const bottom = feet.length ? Math.max(...feet.map((p) => p.y)) + torsoLen * 0.08 : Math.max(...ys, hipY + torsoLen * 1.6);
  const padX = (x1 - x0) * 0.08 + torsoLen * 0.1;
  x0 -= padX;
  x1 += padX;
  const shX = sh.map((p) => p.x);
  const hipX = hip.map((p) => p.x);
  const tx0 = Math.min(...shX, ...hipX);
  const tx1 = Math.max(...shX, ...hipX);
  const torso = tx1 - tx0 > 4 ? { x: tx0, y: shY, w: tx1 - tx0, h: torsoLen } : null;
  // 몸의 주요 관절(코·어깨·팔꿈치·손목·엉덩이·무릎·발목)이 얼마나 보이는지
  const key = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28].map((i) => pts[i]?.v ?? 0);
  const score = key.filter((v) => v >= 0.5).length / key.length;
  return { box: { x: x0, y: Math.min(top, ...ys), w: x1 - x0, h: bottom - Math.min(top, ...ys) }, torso, score };
}

function iou(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a.w * a.h + b.w * b.h - inter);
}

/** b의 중심(몸통)이 a 안에 있는지 */
function inside(b: { x: number; y: number; w: number; h: number }, a: { x: number; y: number; w: number; h: number }) {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h * 0.4;
  return cx >= a.x && cx <= a.x + a.w && cy >= a.y && cy <= a.y + a.h;
}

/**
 * 검출기 박스와 포즈 박스 합치기.
 * - 검출 박스 하나에 포즈가 둘 이상 들어 있으면 → 포즈 박스들로 나눔 (겹친 사람 분리)
 * - 포즈 하나와 잘 맞으면 → 박스는 둘의 평균(아래 끝은 발목), 색은 몸통에서
 * - 검출기가 놓친 사람을 포즈가 잡았으면 → 포즈 박스를 추가 (신뢰도 중간)
 * @param torsoFeat 몸통 영역의 색 특징을 계산하는 함수
 */
export function fusePose(dets: Detection[], poses: PoseBox[], torsoFeat: (r: { x: number; y: number; w: number; h: number }) => Float32Array | undefined): Detection[] {
  const out: Detection[] = [];
  const usedPose = new Set<number>();
  for (const d of dets) {
    const inner = poses.map((p, i) => ({ p, i })).filter(({ p, i }) => !usedPose.has(i) && inside(p.box, d));
    if (inner.length >= 2) {
      // 겹친 사람: 포즈 박스들로 나눈다
      for (const { p, i } of inner) {
        usedPose.add(i);
        out.push({ ...p.box, score: Math.max(0.5, Math.min(d.score, 0.9)), feat: p.torso ? torsoFeat(p.torso) ?? d.feat : d.feat });
      }
      continue;
    }
    let best = -1;
    let bestIou = 0.3;
    poses.forEach((p, i) => {
      if (usedPose.has(i)) return;
      const v = iou(p.box, d);
      if (v > bestIou) {
        bestIou = v;
        best = i;
      }
    });
    if (best >= 0) {
      usedPose.add(best);
      const p = poses[best];
      const bottom = p.box.y + p.box.h; // 발목 기준
      const x = (d.x + p.box.x) / 2;
      const w = (d.w + p.box.w) / 2;
      const y = Math.min(d.y, p.box.y);
      out.push({ x, y, w, h: bottom - y, score: d.score, feat: p.torso ? torsoFeat(p.torso) ?? d.feat : d.feat });
    } else out.push(d);
  }
  poses.forEach((p, i) => {
    if (usedPose.has(i) || p.score < 0.55) return;
    if (out.some((o) => iou(o, p.box) > 0.5)) return;
    out.push({ ...p.box, score: 0.5, feat: p.torso ? torsoFeat(p.torso) : undefined });
  });
  return out;
}

export { featDistance };
