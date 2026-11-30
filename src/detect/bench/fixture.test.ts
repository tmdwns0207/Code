// 서버(Python) 묶기 코드가 앱과 같은 결과를 내는지 확인하는 기준 데이터 만들기
// GEN_FIXTURES=1 npx vitest run src/detect/bench/fixture.test.ts
import { writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { groupByMembers, Tracker, type Piece } from '../tracker';
import { SCENARIOS, simulate } from './sim';

it.skipIf(!process.env.GEN_FIXTURES)('서버 비교용 조각 데이터', () => {
  const out: unknown[] = [];
  for (const sc of SCENARIOS) {
    const frames = simulate(sc);
    const tr = new Tracker({ expectedMembers: sc.members.length });
    for (const f of frames) tr.update(f.t, f.dets, { cut: f.cut });
    const raw = (tr as unknown as { pieces: { samples: number[][]; featSum: Float32Array; featN: number; contact: boolean; seg: number }[]; active: { cur: never }[] });
    const builders = [...raw.pieces, ...raw.active.map((a) => a.cur as unknown as (typeof raw.pieces)[0])].filter((b) => b.samples.length);
    const pieces = builders.map((b) => ({ samples: b.samples, feat: b.featN ? Array.from(b.featSum, (v) => v / b.featN) : null, seg: b.seg, contact: b.contact }));
    // 앱의 묶기 결과
    const asPieces: Piece[] = pieces.map((p) => {
      const s = p.samples;
      const vel = (fromEnd: boolean): [number, number] => {
        const k = Math.min(s.length, 6);
        if (k < 2) return [0, 0];
        const part = fromEnd ? s.slice(s.length - k) : s.slice(0, k);
        const a = part[0];
        const b = part[part.length - 1];
        const dt = b[0] - a[0];
        return dt <= 0 ? [0, 0] : [(b[1] + b[3] / 2 - (a[1] + a[3] / 2)) / dt, (b[2] + b[4] - (a[2] + a[4])) / dt];
      };
      return { samples: s as never, feat: p.feat ? Float32Array.from(p.feat) : null, start: s[0][0], end: s[s.length - 1][0], seg: p.seg, len: s.length, contact: p.contact, vStart: vel(false), vEnd: vel(true) };
    });
    const groups = groupByMembers(asPieces, sc.members.length);
    const groupOf = asPieces.map((p) => groups.findIndex((g) => g.includes(p)));
    out.push({ name: sc.name, n: sc.members.length, pieces, groupOf });
  }
  writeFileSync('server/tests/fixtures/pieces.json', JSON.stringify(out));
}, 120_000);
