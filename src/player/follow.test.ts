// 따라가기 화면이 다른 사람으로 튀는지: 이전(추적 ID 그대로) vs 지금(튐 막기)
// 시뮬레이션 추적 결과로 60fps 따라가기를 흉내 내고, 화면 가운데가 다른 사람에게 가 있는 시간과 튄 횟수를 센다.
import { describe, expect, it } from 'vitest';
import { TrackResolver } from '../core/tracks';
import type { Box } from '../core/types';
import { dropAudience } from '../detect/audience';
import { evaluate, SCENARIOS, simulate } from '../detect/bench/sim';
import { Tracker } from '../detect/tracker';
import { followBox } from './follow';
import { Camera } from './render';

function run(sc: (typeof SCENARIOS)[number]) {
  const frames = simulate(sc);
  const tr = new Tracker({ expectedMembers: 5 });
  for (const f of frames) tr.update(f.t, dropAudience(f.dets, 1920, 1080), { cut: f.cut });
  const out = tr.result(0.2);
  const resolver = new TrackResolver({ tracks: { sampleRate: 5, data: out }, idFixes: [], merges: [] });
  const ids = Object.keys(out).map(Number);
  // 정답 멤버 ↔ 출력 ID (가장 많이 겹친 쌍)
  const truthAt = (t: number) => frames[Math.min(frames.length - 1, Math.max(0, Math.round((t - sc.from) / sc.step)))].truth;
  const pairs: { gt: number; oid: number }[] = [];
  const used = new Set<number>();
  for (const gt of sc.members) {
    let best = -1;
    let bestN = 0;
    for (const oid of ids) {
      if (used.has(oid)) continue;
      let n = 0;
      for (const s of out[String(oid)]) {
        const tb = truthAt(s[0]).find((x) => x.id === gt)!.box;
        if (Math.abs(tb.x + tb.w / 2 - (s[1] + s[3] / 2)) < tb.w * 0.5 && Math.abs(tb.y - s[2]) < tb.h * 0.3) n++;
      }
      if (n > bestN) {
        bestN = n;
        best = oid;
      }
    }
    if (best >= 0) {
      used.add(best);
      pairs.push({ gt, oid: best });
    }
  }
  const helper = new Camera();
  const measure = (get: (id: number, t: number) => Box | null) => {
    let wrong = 0;
    let n = 0;
    let jumps = 0;
    for (const { gt, oid } of pairs) {
      const cam = new Camera();
      let last: { cx: number; cy: number } | null = null;
      for (let t = sc.from + 1; t < sc.to - 1; t += 1 / 30) {
        const b = get(oid, t);
        const c = cam.update(b ? helper.target(b, 640, 640, 1920, 1080) : null, 1 / 30);
        if (!c) continue;
        const truth = truthAt(t);
        const me = truth.find((x) => x.id === gt)!.box;
        const dMe = Math.hypot(me.x + me.w / 2 - c.cx, me.y + me.h / 2 - c.cy);
        const dOther = Math.min(...truth.filter((x) => x.id !== gt).map((x) => Math.hypot(x.box.x + x.box.w / 2 - c.cx, x.box.y + x.box.h / 2 - c.cy)));
        // 화면 가운데에 다른 사람이 더 가깝고, 원래 멤버는 화면 가장자리 밖
        if (dOther < dMe && dMe > c.vh * 0.35) wrong++;
        if (last && Math.hypot(c.cx - last.cx, c.cy - last.cy) > c.vh * 0.5) jumps++;
        last = { cx: c.cx, cy: c.cy };
        n++;
      }
    }
    return { wrong: wrong / Math.max(1, n), jumps };
  };
  const before = measure((id, t) => resolver.smoothBox(id, t));
  const after = measure((id, t) => followBox(resolver, ids, id, t));
  return { before, after, follow: evaluate(frames, out).correctFollow };
}

describe('따라가기 화면이 다른 사람으로 튀지 않게', () => {
  it('다른 사람에게 가 있는 시간이 줄어든다', () => {
    let wb = 0;
    let wa = 0;
    for (const sc of SCENARIOS.filter((s) => ['기본(고정캠)', '카메라 컷', '어두운 조명', '나쁜 조건'].includes(s.name))) {
      const r = run(sc);
      console.log(
        `${sc.name}: 다른 사람 비추는 시간 ${(r.before.wrong * 100).toFixed(1)}% → ${(r.after.wrong * 100).toFixed(1)}% · 화면 튐 ${r.before.jumps} → ${r.after.jumps}회`,
      );
      wb += r.before.wrong;
      wa += r.after.wrong;
      // 화면 전환이 있는 영상에서도 나빠지지 않아야
      expect(r.after.wrong).toBeLessThanOrEqual(r.before.wrong + 0.005);
    }
    expect(wa).toBeLessThan(wb);
  }, 180_000);
});
