// 따라가기(크롭) 화면 흔들림 비교: 이전(박스 그대로 + 지수 평균) vs 지금(앞뒤 시간 평균 + 스프링 + 작은 움직임 무시)
// 시뮬레이션 추적 결과로 60fps 재생을 흉내 내고, 화면 흔들림과 "멤버가 화면 안에 있는 비율"을 잰다.
import { describe, expect, it } from 'vitest';
import { TrackResolver } from '../core/tracks';
import type { Box } from '../core/types';
import { Tracker } from '../detect/tracker';
import { SCENARIOS, simulate } from '../detect/bench/sim';
import { Camera, type Cam } from './render';

class OldCamera {
  cam: Cam | null = null;
  update(target: Cam | null, dt: number) {
    if (!target) return this.cam;
    if (!this.cam) return (this.cam = { ...target });
    const a = 1 - Math.exp(-Math.max(0, Math.min(dt, 0.25)) / 0.18);
    this.cam = { cx: this.cam.cx + (target.cx - this.cam.cx) * a, cy: this.cam.cy + (target.cy - this.cam.cy) * a, vh: this.cam.vh + (target.vh - this.cam.vh) * a };
    return this.cam;
  }
}

function measure(frames: ReturnType<typeof simulate>, out: Record<string, [number, number, number, number, number, number][]>, smooth: boolean) {
  const resolver = new TrackResolver({ tracks: { sampleRate: 5, data: out }, idFixes: [], merges: [] });
  const helper = new Camera();
  const cw = 640;
  const ch = 640;
  let jitter = 0;
  let inside = 0;
  let n = 0;
  // 출력 ID ↔ 정답 멤버: 가장 많이 겹친 쌍
  const truthAt = (gt: number, t: number) => frames[Math.min(frames.length - 1, Math.round(t / 0.2))].truth.find((x) => x.id === gt)!.box;
  for (const oid of Object.keys(out).slice(0, 5)) {
    const mid = out[oid][out[oid].length >> 1];
    const f = frames[Math.round(mid[0] / 0.2)];
    let gt = 0;
    let best = Infinity;
    for (const tr of f.truth) {
      const d = Math.hypot(tr.box.x - mid[1], tr.box.y - mid[2]);
      if (d < best) {
        best = d;
        gt = tr.id;
      }
    }
    const cam = smooth ? new Camera() : new OldCamera();
    const hist: Cam[] = [];
    for (let t = 2; t < 190; t += 1 / 60) {
      const b: Box | null = smooth ? resolver.smoothBox(Number(oid), t) : resolver.box(Number(oid), t);
      const c = cam.update(b ? helper.target(b, cw, ch, 1920, 1080) : null, 1 / 60);
      if (!c) continue;
      hist.push(c);
      if (hist.length >= 3) {
        const [a, bb, cc] = hist.slice(-3);
        jitter += Math.hypot(cc.cx - 2 * bb.cx + a.cx, cc.cy - 2 * bb.cy + a.cy) / c.vh;
      }
      const tb = truthAt(gt, t);
      const tx = tb.x + tb.w / 2;
      const ty = tb.y + tb.h / 2;
      // 멤버 몸 중심이 화면 가운데 80% 안에 있으면 "잘 담김"
      if (Math.abs(tx - c.cx) < c.vh * 0.4 && Math.abs(ty - c.cy) < c.vh * 0.4) inside++;
      n++;
    }
  }
  return { jitter: (jitter / n) * 1e4, inside: inside / n };
}

describe('따라가기 화면', () => {
  it('흔들림이 줄고 멤버는 계속 화면 안에', () => {
    let jo = 0;
    let jn = 0;
    let io = 0;
    let inn = 0;
    for (const sc of SCENARIOS.slice(0, 2)) {
      const frames = simulate(sc);
      const tr = new Tracker({ expectedMembers: 5 });
      for (const f of frames) tr.update(f.t, f.dets, { cut: f.cut });
      const out = tr.result(0.2);
      const o = measure(frames, out, false);
      const nn = measure(frames, out, true);
      console.log(`${sc.name}: 흔들림 ${o.jitter.toFixed(2)} → ${nn.jitter.toFixed(2)} · 화면 안 ${(o.inside * 100).toFixed(1)}% → ${(nn.inside * 100).toFixed(1)}%`);
      jo += o.jitter;
      jn += nn.jitter;
      io += o.inside;
      inn += nn.inside;
    }
    expect(jn).toBeLessThan(jo * 0.6);
    expect(inn).toBeGreaterThanOrEqual(io - 0.01);
  }, 120_000);
});
