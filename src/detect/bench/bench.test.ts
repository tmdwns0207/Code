// 추적 정확도 비교: 개선 전(LegacyTracker) vs 개선 후(Tracker)
// npx vitest run src/detect/bench --silent=false 로 표를 볼 수 있다.
import { describe, expect, it } from 'vitest';
import { Tracker } from '../tracker';
import { LegacyTracker } from './legacy';
import { evaluate, SCENARIOS, simulate, type Metrics } from './sim';

function runLegacy(frames: ReturnType<typeof simulate>, n: number) {
  const tr = new LegacyTracker();
  for (const f of frames) tr.update(f.t, f.dets.filter((d) => d.score >= 0.3));
  return tr.result(0.2, n);
}

function runNew(frames: ReturnType<typeof simulate>, n: number) {
  const tr = new Tracker({ expectedMembers: n });
  for (const f of frames) tr.update(f.t, f.dets, { cut: f.cut });
  return tr.result(0.2);
}

const fmt = (m: Metrics) => `따라감 ${(m.correctFollow * 100).toFixed(1)}% · ID 바뀜 ${m.idSwitches} · ID ${m.ids}개`;

describe('추적 정확도 (시뮬레이션)', () => {
  const rows: { name: string; old: Metrics; neu: Metrics }[] = [];
  for (const sc of SCENARIOS) {
    it(sc.name, () => {
      const frames = simulate(sc);
      const old = evaluate(frames, runLegacy(frames, sc.members.length));
      const neu = evaluate(frames, runNew(frames, sc.members.length));
      rows.push({ name: sc.name, old, neu });
      console.log(`${sc.name.padEnd(8)} | 이전: ${fmt(old)} | 개선: ${fmt(neu)}`);
      // 개선 후가 개선 전보다 나빠지면 안 된다
      expect(neu.correctFollow).toBeGreaterThanOrEqual(old.correctFollow - 0.01);
    });
  }
});
