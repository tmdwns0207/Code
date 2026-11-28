// 데모 프로젝트: 분석 서버 없이도 모든 기능을 눌러볼 수 있도록
// "분석 결과 JSON"과 그 JSON이 나온 가상 무대 영상(캔버스 그림)을 함께 만든다.
// 실제 추적 오류를 흉내 내기 위해 1:27 부근에서 지아·하린 ID가 뒤바뀌고,
// 0:41~0:44에는 서연이 가려져 ID 6으로 새로 잡힌다.

import { makeBeatGrid } from './beats';
import type { Analysis, Box, Part, TrackSample } from './types';

export const DEMO_ID = 'demo';
const W = 1920;
const H = 1080;
const DURATION = 192;
const BPM = 124;
const TRANS = 3;

// 멤버(정답) : 1 수빈, 2 지아, 3 하린, 4 유나, 5 서연
const COLORS: Record<number, string> = { 1: '#FF8A65', 2: '#5AB0FF', 3: '#F5C04A', 4: '#B98CFF', 5: '#3FDDA0', 6: '#8C929C' };
const NAMES: Record<number, string> = { 1: '수빈', 2: '지아', 3: '', 4: '유나', 5: '서연' };

type Formation = Record<number, [number, number]>; // [좌우 0~1, 깊이 0(뒤)~1(앞)]

const SECTIONS: { start: number; f: Formation }[] = [
  { start: 0, f: { 4: [0.1, 0.5], 2: [0.3, 0.5], 1: [0.5, 0.5], 3: [0.7, 0.5], 5: [0.9, 0.5] } },
  { start: 23, f: { 1: [0.5, 0.88], 2: [0.3, 0.35], 3: [0.7, 0.35], 4: [0.1, 0.3], 5: [0.9, 0.3] } },
  { start: 38, f: { 2: [0.5, 0.88], 1: [0.28, 0.45], 3: [0.7, 0.35], 4: [0.08, 0.3], 5: [0.9, 0.3] } },
  { start: 51, f: { 4: [0.1, 0.4], 2: [0.3, 0.55], 1: [0.5, 0.78], 3: [0.7, 0.55], 5: [0.9, 0.4] } },
  { start: 72, f: { 3: [0.5, 0.88], 1: [0.74, 0.5], 2: [0.3, 0.5], 4: [0.12, 0.35], 5: [0.92, 0.35] } },
  { start: 86, f: { 2: [0.7, 0.55], 3: [0.3, 0.55], 1: [0.5, 0.75], 4: [0.1, 0.4], 5: [0.9, 0.4] } },
  { start: 100, f: { 4: [0.5, 0.88], 3: [0.25, 0.45], 1: [0.4, 0.38], 2: [0.62, 0.4], 5: [0.84, 0.45] } },
  { start: 114, f: { 5: [0.5, 0.88], 4: [0.15, 0.4], 3: [0.32, 0.45], 1: [0.7, 0.42], 2: [0.87, 0.4] } },
  { start: 128, f: { 4: [0.1, 0.4], 2: [0.3, 0.55], 1: [0.5, 0.78], 3: [0.7, 0.55], 5: [0.9, 0.4] } },
  { start: 170, f: { 4: [0.1, 0.6], 2: [0.3, 0.6], 1: [0.5, 0.6], 3: [0.7, 0.6], 5: [0.9, 0.6] } },
];

const PARTS: Part[] = [
  { start: 0, end: 23, trackIds: [1, 2, 3, 4, 5], type: 'all', source: 'auto', label: '인트로' },
  { start: 23, end: 38, trackIds: [1], type: 'solo', source: 'auto' },
  { start: 38, end: 51, trackIds: [2], type: 'center', source: 'auto' },
  { start: 51, end: 72, trackIds: [1, 2, 3, 4, 5], type: 'all', source: 'auto', label: '후렴 1' },
  { start: 72, end: 86, trackIds: [3], type: 'solo', source: 'auto' },
  { start: 86, end: 100, trackIds: [1, 2, 3, 4, 5], type: 'all', source: 'auto', label: '2절' },
  { start: 100, end: 114, trackIds: [4], type: 'solo', source: 'auto' },
  { start: 114, end: 128, trackIds: [5], type: 'solo', source: 'auto' },
  { start: 128, end: 170, trackIds: [1, 2, 3, 4, 5], type: 'all', source: 'auto', label: '후렴 2' },
  { start: 170, end: 192, trackIds: [1, 2, 3, 4, 5], type: 'all', source: 'auto', label: '엔딩' },
];

const CORNERS: [number, number][] = [
  [210, 880],
  [1710, 880],
  [1490, 420],
  [430, 420],
];

function smooth(u: number): number {
  const k = Math.max(0, Math.min(1, u));
  return k * k * (3 - 2 * k);
}

function formationPos(member: number, t: number): [number, number] {
  let k = 0;
  for (let i = 0; i < SECTIONS.length; i++) if (SECTIONS[i].start <= t) k = i;
  const cur = SECTIONS[k].f[member];
  if (k === 0 || t >= SECTIONS[k].start + TRANS) return cur;
  const prev = SECTIONS[k - 1].f[member];
  const e = smooth((t - SECTIONS[k].start) / TRANS);
  return [prev[0] + (cur[0] - prev[0]) * e, prev[1] + (cur[1] - prev[1]) * e];
}

function toImage(xn: number, z: number): Box {
  const footY = 420 + z * 460;
  const left = 430 + (210 - 430) * z;
  const right = 1490 + (1710 - 1490) * z;
  const cx = left + xn * (right - left);
  const h = 300 + 170 * z;
  const w = h * 0.36;
  return { x: cx - w / 2, y: footY - h, w, h, conf: 0.93 };
}

const BEAT = 60 / BPM;

/** 정답 위치(춤 흔들림 포함) */
export function demoTruthBox(member: number, t: number): Box {
  const [xn, z] = formationPos(member, t);
  const b = toImage(xn, z);
  const sway = Math.sin((2 * Math.PI * t) / (BEAT * 4) + member) * 6;
  const bounce = -Math.abs(Math.sin((Math.PI * t) / BEAT)) * 5;
  return { ...b, x: b.x + sway, y: b.y + bounce };
}

function crossingTime(): number {
  for (let t = 86; t <= 89; t += 0.01) {
    const j = demoTruthBox(2, t);
    const h = demoTruthBox(3, t);
    if (j.x + j.w / 2 >= h.x + h.w / 2) return Math.round(t * 10) / 10;
  }
  return 87.3;
}

/** 지아·하린 ID가 뒤바뀌는 시각 (데모 추적 오류) */
export const DEMO_SWAP_AT = crossingTime();
const OCCLUDE_FROM = 41.0;
const OCCLUDE_TO = 44.2;

function rawIdFor(member: number, t: number): number {
  if (member === 2 && t >= DEMO_SWAP_AT) return 3;
  if (member === 3 && t >= DEMO_SWAP_AT) return 2;
  if (member === 5 && t >= OCCLUDE_FROM && t < OCCLUDE_TO) return 6;
  return member;
}

function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

export function createDemoAnalysis(): Analysis {
  const rand = prng(7);
  const data: Record<string, TrackSample[]> = {};
  const r1 = (v: number) => Math.round(v * 10) / 10;
  for (let k = 0; k <= DURATION * 10; k++) {
    const t = k / 10;
    for (let m = 1; m <= 5; m++) {
      // 서연이 가려진 순간엔 원래 ID도, 새 ID도 잠깐 비어 있다
      if (m === 5 && t >= OCCLUDE_FROM - 0.3 && t < OCCLUDE_FROM + 0.1) continue;
      const b = demoTruthBox(m, t);
      const id = String(rawIdFor(m, t));
      const n = () => (rand() - 0.5) * 6;
      (data[id] ??= []).push([t, r1(b.x + n()), r1(b.y + n()), r1(b.w + n() / 2), r1(b.h + n() / 2), Math.round((0.86 + rand() * 0.12) * 100) / 100]);
    }
  }
  return {
    project: {
      id: DEMO_ID,
      title: '[데모] 무대 커버',
      teamId: 't_demo',
      video: { fps: 30, width: W, height: H, duration: DURATION },
    },
    members: [1, 2, 3, 4, 5, 6].map((id) => ({ trackId: id, name: NAMES[id] ?? '', color: COLORS[id] })),
    tracks: { sampleRate: 10, data },
    parts: PARTS.map((p) => ({ ...p })),
    beats: makeBeatGrid(BPM, 0.48, DURATION),
    stage: { corners: CORNERS },
    loops: [{ name: '후렴 1', start: 51, end: 72 }],
    idFixes: [],
    merges: [],
  };
}

// ───────── 가상 무대 영상 그리기 (영상 픽셀 좌표계) ─────────

function leadAt(t: number): number[] {
  const p = PARTS.find((x) => t >= x.start && t < x.end);
  if (!p || p.type === 'all') return [];
  return p.trackIds;
}

function drawFigure(ctx: CanvasRenderingContext2D, b: Box, color: string, t: number, energy: number, seed: number) {
  const cx = b.x + b.w / 2;
  const top = b.y + b.h * 0.08;
  const headR = b.h * 0.075;
  const neckY = top + headR * 2.1;
  const hipY = b.y + b.h * 0.58;
  const footY = b.y + b.h * 0.95;
  const a = (t / BEAT) * Math.PI + seed;
  const arm = b.h * 0.2;
  const fore = b.h * 0.17;
  const legLen = footY - hipY;

  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(3, b.h * 0.022);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  ctx.beginPath();
  ctx.arc(cx, top + headR, headR, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(cx, neckY);
  ctx.lineTo(cx, hipY);
  ctx.stroke();

  // 각도는 "아래 방향 = 0", 화면 오른쪽(+)
  const shoulderY = neckY + b.h * 0.05;
  const lUp = -(0.5 + energy * 1.2 * (0.5 + 0.5 * Math.sin(a)));
  const lFo = lUp - energy * 0.9 * (0.5 + 0.5 * Math.cos(a));
  const rUp = 0.5 + energy * 1.6 * (0.5 + 0.5 * Math.sin(a + 1.3));
  const rFo = rUp + energy * 0.8 * (0.5 + 0.5 * Math.sin(a * 0.5));
  const seg = (x: number, y: number, ang: number, len: number): [number, number] => [x + Math.sin(ang) * len, y + Math.cos(ang) * len];
  const [lex, ley] = seg(cx, shoulderY, lUp, arm);
  const [lhx, lhy] = seg(lex, ley, lFo, fore);
  const [rex, rey] = seg(cx, shoulderY, rUp, arm);
  const [rhx, rhy] = seg(rex, rey, rFo, fore);
  ctx.beginPath();
  ctx.moveTo(lhx, lhy);
  ctx.lineTo(lex, ley);
  ctx.lineTo(cx, shoulderY);
  ctx.lineTo(rex, rey);
  ctx.lineTo(rhx, rhy);
  ctx.stroke();

  const step = Math.sin(a) * energy;
  const lLeg = -0.22 - 0.12 * step;
  const rLeg = 0.22 - 0.12 * step;
  ctx.beginPath();
  ctx.moveTo(...seg(cx, hipY, lLeg, legLen / Math.cos(lLeg)));
  ctx.lineTo(cx, hipY);
  ctx.lineTo(...seg(cx, hipY, rLeg, legLen / Math.cos(rLeg)));
  ctx.stroke();
}

function shade(hex: string, k: number): string {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.round(((n >> 16) & 255) * k);
  const g = Math.round(((n >> 8) & 255) * k);
  const b = Math.round((n & 255) * k);
  return `rgb(${r},${g},${b})`;
}

export function drawDemoFrame(ctx: CanvasRenderingContext2D, t: number): void {
  // 무대 배경
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#15171c');
  bg.addColorStop(0.45, '#1b1d23');
  bg.addColorStop(1, '#23262e');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = '#2a2d36';
  ctx.beginPath();
  ctx.moveTo(...CORNERS[0]);
  ctx.lineTo(...CORNERS[1]);
  ctx.lineTo(...CORNERS[2]);
  ctx.lineTo(...CORNERS[3]);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.05)';
  ctx.lineWidth = 2;
  for (let i = 1; i < 6; i++) {
    const k = i / 6;
    ctx.beginPath();
    ctx.moveTo(CORNERS[3][0] + (CORNERS[0][0] - CORNERS[3][0]) * k, CORNERS[3][1] + (CORNERS[0][1] - CORNERS[3][1]) * k);
    ctx.lineTo(CORNERS[2][0] + (CORNERS[1][0] - CORNERS[2][0]) * k, CORNERS[2][1] + (CORNERS[1][1] - CORNERS[2][1]) * k);
    ctx.stroke();
  }

  const leads = leadAt(t);
  const order = [1, 2, 3, 4, 5]
    .map((m) => ({ m, b: demoTruthBox(m, t) }))
    .sort((p, q) => p.b.y + p.b.h - (q.b.y + q.b.h));

  for (const { m, b } of order) {
    if (leads.includes(m)) {
      const g = ctx.createRadialGradient(b.x + b.w / 2, b.y + b.h, 10, b.x + b.w / 2, b.y + b.h, b.h * 0.7);
      g.addColorStop(0, 'rgba(255,255,230,0.16)');
      g.addColorStop(1, 'rgba(255,255,230,0)');
      ctx.fillStyle = g;
      ctx.fillRect(b.x - b.h, b.y - 40, b.w + b.h * 2, b.h + 80);
    }
  }
  for (const { m, b } of order) {
    // 서연이 다른 멤버 뒤로 가려지는 순간 (데모 추적 오류의 원인)
    if (m === 5 && t >= OCCLUDE_FROM - 0.3 && t < OCCLUDE_FROM + 0.1) continue;
    const energy = leads.length === 0 ? 0.9 : leads.includes(m) ? 1 : 0.3;
    drawFigure(ctx, b, shade(COLORS[m], 0.85), t, energy, leads.includes(m) ? 0.7 : 0);
  }
}

export const DEMO_SIZE = { width: W, height: H, duration: DURATION };
