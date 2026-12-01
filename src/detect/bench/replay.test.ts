// 실제 영상의 검출 기록(앱 '분석 데이터 내보내기' 파일)으로 추적기를 다시 돌려 본다. 영상 없이 비교할 수 있다.
// REPLAY=/경로/파일.mirrorstep-dets.json.gz npx vitest run src/detect/bench/replay.test.ts --silent=false
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { it } from 'vitest';
import { TrackResolver } from '../../core/tracks';
import type { Box, IdFix, Member, Merge, TrackSample } from '../../core/types';
import { dropAudience } from '../audience';
import { Tracker, type Detection } from '../tracker';

interface Dump {
  title: string;
  width: number;
  height: number;
  expectedMembers?: number;
  expectedMembersSet?: number;
  frames: [number, 0 | 1, number[][]][];
  members: Member[];
  idFixes: IdFix[];
  merges: Merge[];
  tracks: { sampleRate: number; data: Record<string, TrackSample[]> };
}

export function loadDump(path: string): Dump {
  const raw = readFileSync(path);
  const text = path.endsWith('.gz') ? gunzipSync(raw).toString('utf8') : raw.toString('utf8');
  return JSON.parse(text);
}

export function replay(d: Dump, opts: Partial<ConstructorParameters<typeof Tracker>[0]> = {}) {
  const n = d.expectedMembers ?? d.expectedMembersSet;
  const tr = new Tracker({ expectedMembers: n, ...opts });
  for (const [t, cut, dets] of d.frames) {
    const ds: Detection[] = dets.map((v) => ({ x: v[0], y: v[1], w: v[2], h: v[3], score: v[4], feat: v.length > 5 ? Float32Array.from(v.slice(5)) : undefined }));
    tr.update(t, dropAudience(ds, d.width, d.height), { cut: !!cut });
  }
  return tr.result(0.2);
}

const iou = (a: Box, b: Box) => {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return i / (a.w * a.h + b.w * b.h - i);
};

/** 사용자가 고친 결과(원래 추적 + 교환·합치기 보정)를 정답으로 보고, 새 추적이 같은 사람을 따라간 비율 */
export function agreement(d: Dump, out: Record<string, TrackSample[]>) {
  const truth = new TrackResolver({ tracks: d.tracks, idFixes: d.idFixes, merges: d.merges });
  const named = d.members.filter((m) => !m.hidden && m.name.trim());
  const ids = Object.keys(out);
  const times = [...new Set(d.frames.map((f) => f[0]))];
  const counts = new Map<number, Map<string, number>>();
  let total = 0;
  for (const t of times)
    for (const m of named) {
      const tb = truth.box(m.trackId, t);
      if (!tb) continue;
      total++;
      let best: string | null = null;
      let bi = 0.3;
      for (const k of ids) {
        const s = out[k].find((x) => Math.abs(x[0] - t) < 0.01);
        if (!s) continue;
        const v = iou(tb, { x: s[1], y: s[2], w: s[3], h: s[4], conf: 1 });
        if (v > bi) {
          bi = v;
          best = k;
        }
      }
      if (best) {
        const c = counts.get(m.trackId) ?? counts.set(m.trackId, new Map()).get(m.trackId)!;
        c.set(best, (c.get(best) ?? 0) + 1);
      }
    }
  const pairs: { m: number; k: string; n: number }[] = [];
  counts.forEach((c, m) => c.forEach((n, k) => pairs.push({ m, k, n })));
  pairs.sort((x, y) => y.n - x.n);
  const um = new Set<number>();
  const uk = new Set<string>();
  let ok = 0;
  for (const p of pairs) {
    if (um.has(p.m) || uk.has(p.k)) continue;
    um.add(p.m);
    uk.add(p.k);
    ok += p.n;
  }
  return { follow: total ? ok / total : 0, named: named.length, fixes: d.idFixes.length };
}

it.skipIf(!process.env.REPLAY)('실제 영상 검출 기록으로 다시 추적', () => {
  const d = loadDump(process.env.REPLAY!);
  const t0 = performance.now();
  const out = replay(d);
  const ms = performance.now() - t0;
  const vis = Object.entries(out).map(([k, s]) => `${k}:${s.length}`).join(' ');
  console.log(`${d.title} · 프레임 ${d.frames.length} · 멤버 수 ${d.expectedMembers ?? d.expectedMembersSet ?? '자동'} · 결과 ID ${Object.keys(out).length}개 (${vis}) · ${Math.round(ms)}ms`);
  const before = agreement(d, d.tracks.data);
  const after = agreement(d, out);
  console.log(`사용자 보정 기준 따라감: 내보낼 때 결과 ${(before.follow * 100).toFixed(1)}% → 지금 추적기 ${(after.follow * 100).toFixed(1)}% (이름 붙인 멤버 ${after.named}명, 교환 보정 ${after.fixes}개)`);
}, 600_000);
