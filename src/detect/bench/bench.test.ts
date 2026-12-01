// 추적 정확도 비교: 개선 전(LegacyTracker) vs 개선 후(Tracker)
// npx vitest run src/detect/bench --silent=false 로 표를 볼 수 있다.
import { describe, expect, it } from 'vitest';
import { BINS } from '../appearance';
import { dropAudience } from '../audience';
import { Tracker } from '../tracker';
import { LegacyTracker } from './legacy';
import { evaluate, SCENARIOS, simulate, type Metrics } from './sim';

function runLegacy(frames: ReturnType<typeof simulate>, n: number) {
  const tr = new LegacyTracker();
  for (const f of frames) tr.update(f.t, f.dets.filter((d) => d.score >= 0.3));
  return tr.result(0.2, n);
}

function runNew(frames: ReturnType<typeof simulate>, n: number, opts: { torsoOnly?: boolean; classic?: boolean } = {}) {
  const tr = new Tracker({ expectedMembers: n, ...(opts.classic ? { repair: false, fillGaps: 0 } : { frameH: 1080 }) });
  for (const f of frames) {
    // 이전 방식 비교용: 머리·하의 색을 지워 몸통 색만 쓰게, 관객 거르기 없이
    const dets = opts.torsoOnly ? f.dets.map((d) => ({ ...d, feat: torsoOnly(d.feat) })) : dropAudience(f.dets, 1920, 1080);
    tr.update(f.t, dets, { cut: f.cut });
  }
  const out = tr.result(0.2);
  // 관객으로 뺀 ID는 앱에서 '멤버 아님'으로 숨겨지므로 평가에서도 뺀다
  for (const k of tr.excluded) delete out[String(k)];
  return out;
}

function torsoOnly(f: Float32Array): Float32Array {
  const g = new Float32Array(f.length);
  for (let i = BINS; i < 2 * BINS; i++) g[i] = f[i];
  return g;
}

const fmt = (m: Metrics) => `따라감 ${(m.correctFollow * 100).toFixed(1)}% · ID 바뀜 ${m.idSwitches} · 놓침 ${(m.lost * 100).toFixed(1)}% · ID ${m.ids}개 · 관객 ID ${m.audienceIds}개`;

describe('추적 정확도 (시뮬레이션)', () => {
  for (const sc of SCENARIOS) {
    it(sc.name, () => {
      const frames = simulate(sc);
      const n = sc.members.length;
      const old = evaluate(frames, runLegacy(frames, n));
      const prev = evaluate(frames, runNew(frames, n, { torsoOnly: true, classic: true }));
      const neu = evaluate(frames, runNew(frames, n));
      console.log(`${sc.name.padEnd(8)}\n  처음:   ${fmt(old)}\n  지난번: ${fmt(prev)}\n  지금:   ${fmt(neu)}`);
      expect(neu.correctFollow).toBeGreaterThanOrEqual(old.correctFollow - 0.01);
      expect(neu.audienceIds).toBe(0);
    });
  }

  // 시나리오마다 5가지 무작위 조건의 평균으로 지난번 방식과 비교 (한 번의 운에 맞추지 않게)
  it('여러 번 평균: 지난번보다 나아야 함', () => {
    let sp = 0;
    let sn = 0;
    let lp = 0;
    let ln = 0;
    const rows: string[] = [];
    for (const sc of SCENARIOS) {
      let ap = 0;
      let an = 0;
      for (let k = 0; k < 5; k++) {
        const fr = simulate({ ...sc, seed: 100 + k * 17 + sc.seed });
        const p = evaluate(fr, runNew(fr, sc.members.length, { torsoOnly: true, classic: true }));
        const q = evaluate(fr, runNew(fr, sc.members.length));
        ap += p.correctFollow;
        an += q.correctFollow;
        lp += p.lost;
        ln += q.lost;
      }
      rows.push(`${sc.name} ${((ap / 5) * 100).toFixed(1)}% → ${((an / 5) * 100).toFixed(1)}%`);
      sp += ap;
      sn += an;
      // 쉬운 조건에서도 크게(3%p 넘게) 나빠지면 안 된다
      expect(an / 5).toBeGreaterThanOrEqual(ap / 5 - 0.03);
    }
    const N = SCENARIOS.length * 5;
    console.log(`${N}번 평균 따라감 ${((sp / N) * 100).toFixed(1)}% → ${((sn / N) * 100).toFixed(1)}% · 놓침 ${((lp / N) * 100).toFixed(1)}% → ${((ln / N) * 100).toFixed(1)}%\n  ${rows.join('\n  ')}`);
    expect(sn).toBeGreaterThan(sp);
    expect(ln).toBeLessThan(lp);
  }, 120_000);
});

// 멤버 수를 알려주지 않았을 때 무대 위 인원을 맞게 세는지 (관객·어두운 조명·붙어 있는 동선 포함)
describe('자동 인원 추정', () => {
  it('모든 시뮬레이션에서 5명', () => {
    for (const sc of SCENARIOS) {
      const frames = simulate(sc);
      const tr = new Tracker({ frameH: 1080 });
      for (const f of frames) tr.update(f.t, dropAudience(f.dets, 1920, 1080), { cut: f.cut });
      tr.result(0.2);
      expect(tr.estimated, sc.name).toBe(5);
    }
  }, 120_000);
});
