// 캔버스 그리기. 영상은 숨긴 <video>에서 재생하고 보이는 화면은 매 프레임 캔버스에 그린다.
// 거울모드: 영상은 scale(-1, 1)로 그리고, 박스·동선 좌표는 x' = W - x로 반전, 글자는 반전 없이 그린다.

import { drawDemoFrame } from '../core/demo';
import type { Box } from '../core/types';

export interface View {
  s: number;
  ox: number;
  oy: number;
  cw: number;
  ch: number;
  mirror: boolean;
}

export function fitContain(cw: number, ch: number, W: number, H: number, mirror: boolean): View {
  const s = Math.min(cw / W, ch / H);
  return { s, ox: (cw - W * s) / 2, oy: (ch - H * s) / 2, cw, ch, mirror };
}

export interface Cam {
  cx: number;
  cy: number;
  vh: number;
}

export function cropView(cw: number, ch: number, cam: Cam, mirror: boolean): View {
  const s = ch / cam.vh;
  return { s, ox: cw / 2 - cam.cx * s, oy: ch / 2 - cam.cy * s, cw, ch, mirror };
}

export function toScreen(v: View, x: number, y: number): [number, number] {
  let sx = v.ox + x * v.s;
  if (v.mirror) sx = v.cw - sx;
  return [sx, v.oy + y * v.s];
}

export type FrameSource = { kind: 'video'; el: HTMLVideoElement } | { kind: 'demo'; t: number };

export function drawFrame(ctx: CanvasRenderingContext2D, v: View, src: FrameSource, W: number, H: number): void {
  ctx.save();
  ctx.fillStyle = '#121317';
  ctx.fillRect(0, 0, v.cw, v.ch);
  if (v.mirror) {
    ctx.translate(v.cw, 0);
    ctx.scale(-1, 1);
  }
  ctx.translate(v.ox, v.oy);
  ctx.scale(v.s, v.s);
  ctx.beginPath();
  ctx.rect(0, 0, W, H);
  ctx.clip();
  if (src.kind === 'video') {
    if (src.el.readyState >= 2) ctx.drawImage(src.el, 0, 0, W, H);
  } else {
    drawDemoFrame(ctx, src.t);
  }
  ctx.restore();
}

export interface Overlay {
  id: number;
  name: string;
  color: string;
  box: Box;
  /** focus: 선택 멤버, dim: 선택 외 멤버 */
  emphasis: 'normal' | 'focus' | 'dim';
}

function screenRect(v: View, b: Box) {
  const [x1, y1] = toScreen(v, b.x, b.y);
  const [x2, y2] = toScreen(v, b.x + b.w, b.y + b.h);
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

export function hexA(hex: string, a: number): string {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

export function drawBoxes(ctx: CanvasRenderingContext2D, v: View, items: Overlay[], opts: { labels: boolean; uiScale?: number } = { labels: true }): void {
  const k = opts.uiScale ?? 1;
  // 박스가 큰 멤버(앞쪽)를 나중에 그려 위에 오게
  const sorted = [...items].sort((a, b) => (a.emphasis === 'focus' ? 1 : 0) - (b.emphasis === 'focus' ? 1 : 0) || a.box.y + a.box.h - (b.box.y + b.box.h));
  for (const it of sorted) {
    const r = screenRect(v, it.box);
    const alpha = it.emphasis === 'dim' ? 0.45 : 1;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = it.color;
    ctx.lineWidth = (it.emphasis === 'focus' ? 3 : 2) * k;
    ctx.beginPath();
    ctx.roundRect(r.x, r.y, r.w, r.h, 8 * k);
    ctx.stroke();
    if (opts.labels) {
      const fs = Math.round(13 * k);
      ctx.font = `700 ${fs}px Pretendard, -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif`;
      const tw = ctx.measureText(it.name).width;
      const ph = fs + 10 * k;
      const pw = tw + 16 * k;
      const px = r.x;
      const py = Math.max(2, r.y - ph - 6 * k);
      ctx.fillStyle = it.color;
      ctx.beginPath();
      ctx.roundRect(px, py, pw, ph, 5 * k);
      ctx.fill();
      ctx.fillStyle = '#111';
      ctx.textBaseline = 'middle';
      ctx.fillText(it.name, px + 8 * k, py + ph / 2 + 0.5);
    }
    ctx.restore();
  }
}

/** 크롭 카메라: 박스가 흔들려도 점프 없이 부드럽게 따라간다 (지수 이동 평균, 약 0.5초 지연) */
export class Camera {
  cam: Cam | null = null;

  target(b: Box, cw: number, ch: number, W: number, H: number, zoom = 1.4): Cam {
    let vh = Math.max(b.h * zoom, 180);
    const aspect = cw / ch;
    vh = Math.max(vh, (b.w * 2.2) / aspect);
    vh = Math.min(vh, H);
    const vw = vh * aspect;
    let cx = b.x + b.w / 2;
    let cy = b.y + b.h / 2;
    if (vw < W) cx = Math.max(vw / 2, Math.min(W - vw / 2, cx));
    else cx = W / 2;
    cy = Math.max(vh / 2, Math.min(H - vh / 2, cy));
    return { cx, cy, vh };
  }

  update(target: Cam | null, dt: number): Cam | null {
    if (!target) return this.cam;
    if (!this.cam) {
      this.cam = { ...target };
      return this.cam;
    }
    const a = 1 - Math.exp(-Math.max(0, Math.min(dt, 0.25)) / 0.18);
    this.cam = {
      cx: this.cam.cx + (target.cx - this.cam.cx) * a,
      cy: this.cam.cy + (target.cy - this.cam.cy) * a,
      vh: this.cam.vh + (target.vh - this.cam.vh) * a,
    };
    return this.cam;
  }

  reset() {
    this.cam = null;
  }
}

export interface MiniPoint {
  id: number;
  color: string;
  u: number;
  v: number;
  next?: [number, number];
  tail: [number, number][];
  focus: boolean;
}

/** 위에서 본 무대. 아래쪽이 객석 쪽. 점선 = 다음 8카운트 이동 */
export function drawMinimap(ctx: CanvasRenderingContext2D, cw: number, ch: number, pts: MiniPoint[], mirror: boolean): void {
  ctx.clearRect(0, 0, cw, ch);
  const pad = 18;
  const x0 = pad;
  const y0 = pad;
  const w = cw - pad * 2;
  const h = ch - pad * 2;
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.roundRect(4, 4, cw - 8, ch - 8, 8);
  ctx.stroke();
  // 센터 라인
  ctx.strokeStyle = 'rgba(255,255,255,0.05)';
  ctx.beginPath();
  ctx.moveTo(cw / 2, 8);
  ctx.lineTo(cw / 2, ch - 8);
  ctx.stroke();

  const P = (u: number, v: number): [number, number] => {
    const uu = Math.max(0, Math.min(1, mirror ? 1 - u : u));
    const vv = Math.max(0, Math.min(1, v));
    return [x0 + uu * w, y0 + vv * h];
  };
  for (const p of pts) {
    if (p.tail.length > 1) {
      ctx.strokeStyle = hexA(p.color, 0.35);
      ctx.lineWidth = 2;
      ctx.setLineDash([]);
      ctx.beginPath();
      p.tail.forEach(([u, v], i) => {
        const [x, y] = P(u, v);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
    if (p.next) {
      const [ax, ay] = P(p.u, p.v);
      const [bx, by] = P(p.next[0], p.next[1]);
      if (Math.hypot(bx - ax, by - ay) > 4) {
        ctx.strokeStyle = hexA(p.color, p.focus ? 0.95 : 0.5);
        ctx.lineWidth = p.focus ? 2 : 1.5;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = hexA(p.color, p.focus ? 0.9 : 0.45);
        ctx.beginPath();
        ctx.arc(bx, by, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  for (const p of pts) {
    const [x, y] = P(p.u, p.v);
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(x, y, p.focus ? 9 : 7, 0, Math.PI * 2);
    ctx.fill();
    if (p.focus) {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }
}

/** DPR에 맞춰 캔버스 크기 조정. CSS 픽셀 크기를 돌려준다 */
export function fitCanvas(canvas: HTMLCanvasElement): { cw: number; ch: number; ctx: CanvasRenderingContext2D } | null {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { cw: rect.width, ch: rect.height, ctx };
}
