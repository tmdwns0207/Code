import { describe, expect, it } from 'vitest';
import { bpmFromTaps, countAt, makeBeatGrid, shiftByCounts } from './beats';
import { createDemoAnalysis, DEMO_SWAP_AT, demoTruthBox } from './demo';
import { shortTrackIds, suggestMergeTarget, visibleMembers } from './members';
import { deletePart, moveBoundary, myPartJump, mySegments, splitPart } from './parts';
import { applyH, homography, makeStageMapper } from './stage';
import { suggestSwaps } from './swaps';
import { sampleAt, TrackResolver } from './tracks';
import type { Part, TrackSample } from './types';
import { fromAnalysisJSON, toAnalysisJSON } from './io';

describe('tracks', () => {
  const s: TrackSample[] = [
    [0, 0, 0, 10, 10, 1],
    [0.1, 10, 0, 10, 10, 1],
    [1.0, 100, 0, 10, 10, 1],
  ];
  it('10Hz 샘플을 선형 보간한다', () => {
    expect(sampleAt(s, 0.05)?.x).toBeCloseTo(5);
  });
  it('샘플 간격이 크면 그 사이는 안 보임', () => {
    expect(sampleAt(s, 0.5)).toBeNull();
    expect(sampleAt(s, 0.2)?.x).toBe(10);
  });
  it('idFixes는 이후 시간에만 적용되고, 여러 개를 겹쳐도 화면 기준으로 동작한다', () => {
    const tracks = { sampleRate: 10, data: {} };
    const r = new TrackResolver({ tracks, idFixes: [{ at: 10, swap: [1, 2] }], merges: [] });
    expect(r.sourceId(1, 5)).toBe(1);
    expect(r.sourceId(1, 10)).toBe(2);
    const r2 = new TrackResolver({
      tracks,
      idFixes: [
        { at: 10, swap: [1, 2] },
        { at: 20, swap: [1, 3] },
      ],
      merges: [],
    });
    // 20초 이후 멤버1 = (10초 교환 반영 화면의) 멤버3 = 원본 3
    expect(r2.sourceId(1, 25)).toBe(3);
    // 멤버3 = 화면상 멤버1 = 원본 2
    expect(r2.sourceId(3, 25)).toBe(2);
    expect(r2.sourceId(2, 25)).toBe(1);
  });
});

describe('demo + 보정', () => {
  const a = createDemoAnalysis();

  it('짧게 잡힌 ID 6을 찾고 서연(5)에 합치라고 추천한다', () => {
    expect(shortTrackIds(a)).toEqual([6]);
    expect(suggestMergeTarget(a, 6)).toBe(5);
  });

  it('합친 뒤에는 서연 박스가 가려진 구간에도 이어진다', () => {
    const merged = { ...a, merges: [{ from: 6, into: 5 }] };
    const r = new TrackResolver(merged);
    expect(new TrackResolver(a).box(5, 42)).toBeNull();
    expect(r.box(5, 42)).not.toBeNull();
    expect(visibleMembers(merged).map((m) => m.trackId)).toEqual([1, 2, 3, 4, 5]);
  });

  it('1:27 부근 지아↔하린 교환만 제안한다', () => {
    const merged = { ...a, merges: [{ from: 6, into: 5 }] };
    const sug = suggestSwaps(merged, [1, 2, 3, 4, 5]);
    expect(sug).toHaveLength(1);
    expect(sug[0].a).toBe(2);
    expect(sug[0].b).toBe(3);
    expect(Math.abs(sug[0].at - DEMO_SWAP_AT)).toBeLessThan(1);
    expect(Math.floor(sug[0].at)).toBe(87);
  });

  it('교환을 적용하면 이후 지아 박스가 실제 지아를 따라간다', () => {
    const fixed = { ...a, idFixes: [{ at: DEMO_SWAP_AT, swap: [2, 3] as [number, number] }] };
    const r = new TrackResolver(fixed);
    const truth = demoTruthBox(2, 95);
    const b = r.box(2, 95)!;
    expect(Math.abs(b.x - truth.x)).toBeLessThan(10);
    expect(suggestSwaps(fixed, [1, 2, 3, 4, 5])).toHaveLength(0);
  });
});

describe('beats', () => {
  const beats = makeBeatGrid(120, 0.5, 60);
  it('8카운트', () => {
    expect(countAt(beats, 0.2)).toBeNull();
    expect(countAt(beats, 0.5)).toBe(1);
    expect(countAt(beats, 2.6)).toBe(5);
    expect(countAt(beats, 4.5)).toBe(1);
    expect(countAt({ ...beats, countOneAt: 1.0 }, 1.0)).toBe(1);
    expect(countAt({ ...beats, countOneAt: 1.0 }, 0.5)).toBe(8);
  });
  it('±8카운트 이동', () => {
    expect(shiftByCounts(beats, 10.1, 8, 60)).toBeCloseTo(14.1);
    expect(shiftByCounts(beats, 1.1, -8, 60)).toBeCloseTo(0.6);
  });
  it('탭 템포', () => {
    expect(bpmFromTaps([0, 0.5, 1.0, 1.5, 2.01])).toBe(120);
    expect(bpmFromTaps([0, 0.5])).toBeNull();
  });
});

describe('parts', () => {
  const parts: Part[] = [
    { start: 0, end: 10, trackIds: [1, 2], type: 'all', source: 'auto' },
    { start: 10, end: 20, trackIds: [1], type: 'solo', source: 'auto' },
    { start: 20, end: 30, trackIds: [2], type: 'solo', source: 'auto' },
    { start: 30, end: 40, trackIds: [1], type: 'center', source: 'auto' },
  ];
  it('경계를 끌면 양쪽 파트가 같이 움직인다', () => {
    const p = moveBoundary(parts, 1, 22);
    expect(p[1].end).toBe(22);
    expect(p[2].start).toBe(22);
    expect(moveBoundary(parts, 1, 100)[1].end).toBe(29.5);
  });
  it('나누기·삭제', () => {
    const s = splitPart(parts, 0);
    expect(s).toHaveLength(5);
    expect(s[0].end).toBe(5);
    const d = deletePart(parts, 2);
    expect(d).toHaveLength(3);
    expect(d[1].end).toBe(30);
  });
  it('내 파트만 재생: 구간 밖이면 다음 내 구간으로, 마지막 뒤면 처음으로', () => {
    const segs = mySegments(parts, 1);
    expect(segs).toEqual([
      { start: 10, end: 20 },
      { start: 30, end: 40 },
    ]);
    expect(myPartJump(segs, 5)).toBe(10);
    expect(myPartJump(segs, 15)).toBeNull();
    expect(myPartJump(segs, 25)).toBe(30);
    expect(myPartJump(segs, 45)).toBe(10);
  });
});

describe('stage', () => {
  it('무대 꼭짓점 호모그래피', () => {
    const corners: [number, number][] = [
      [210, 880],
      [1710, 880],
      [1490, 420],
      [430, 420],
    ];
    const H = homography(corners, [
      [0, 1],
      [1, 1],
      [1, 0],
      [0, 0],
    ])!;
    const [u, v] = applyH(H, 210, 880);
    expect(u).toBeCloseTo(0);
    expect(v).toBeCloseTo(1);
    const map = makeStageMapper({ corners }, 1920, 1080);
    const [u2, v2] = map(960, 650);
    expect(u2).toBeCloseTo(0.5, 1);
    expect(v2).toBeGreaterThan(0.3);
    expect(v2).toBeLessThan(0.7);
  });
});

describe('io', () => {
  it('설계서 JSON 형식으로 내보내고 다시 읽을 수 있다', () => {
    const a = createDemoAnalysis();
    const json = toAnalysisJSON(a);
    expect((json.tracks as Record<string, unknown>).sampleRate).toBe(10);
    expect(Array.isArray((json.tracks as Record<string, unknown>)['1'])).toBe(true);
    const back = fromAnalysisJSON(JSON.parse(JSON.stringify(json)));
    expect(back.tracks.data['1'].length).toBe(a.tracks.data['1'].length);
    expect(back.parts).toEqual(a.parts);
  });
  it('설계서 예시 JSON을 읽는다', () => {
    const doc = {
      project: { id: 'p_01', title: '무대영상 커버', teamId: 't_01', video: { url: '...', fps: 30, width: 1920, height: 1080, duration: 192.4 } },
      members: [{ trackId: 3, name: '수빈', color: '#FF6B6B', assignedUser: 'u_07' }],
      tracks: { sampleRate: 10, '3': [[0.0, 812, 340, 120, 410, 0.94]] },
      parts: [{ start: 12.4, end: 20.1, trackIds: [3], type: 'solo', source: 'auto' }],
      beats: { bpm: 124, times: [0.48, 0.96], countOneAt: 0.48 },
      stage: { corners: [[210, 880], [1710, 880], [1490, 420], [430, 420]] },
      loops: [{ name: '후렴 1', start: 45.0, end: 53.2 }],
      idFixes: [{ at: 88.3, swap: [3, 5] }],
    };
    const a = fromAnalysisJSON(doc);
    expect(a.members[0].name).toBe('수빈');
    expect(a.tracks.data['3']).toHaveLength(1);
    expect(a.merges).toEqual([]);
  });
});

describe('멤버 수 지정', () => {
  it('멤버 수를 넘는 ID는 합칠 후보가 된다', () => {
    const a = createDemoAnalysis();
    // 6번(짧은 ID)을 서연에 합친 뒤 멤버 수를 4로 주면, 가장 덜 보인 ID가 후보
    const m = { ...a, merges: [{ from: 6, into: 5 }], expectedMembers: 4 };
    expect(shortTrackIds(m)).toHaveLength(1);
    expect(shortTrackIds({ ...m, expectedMembers: 5 })).toEqual([]);
  });
});

describe('누가 누구? 확인 순간', () => {
  it('데모: 1:27 지아·하린 교차와 서연이 가려졌다 다시 나타난 순간을 찾는다', async () => {
    const { findMoments } = await import('./moments');
    const a = createDemoAnalysis();
    const ms = findMoments(a, [1, 2, 3, 4, 5]);
    expect(ms.some((m) => m.kind === 'contact' && m.ids.includes(2) && m.ids.includes(3) && m.start <= DEMO_SWAP_AT && m.end >= DEMO_SWAP_AT)).toBe(true);
    expect(ms.some((m) => m.kind === 'reappear' && m.ids[0] === 5 && Math.abs(m.start - 44.2) < 0.5)).toBe(true);
  });
});

describe('무대 영역', () => {
  it('발이 무대 바닥 밖이면 제외', async () => {
    const { makeStageFilter } = await import('./stage');
    const f = makeStageFilter({ corners: [[210, 880], [1710, 880], [1490, 420], [430, 420]] })!;
    expect(f(900, 300, 100, 400)).toBe(true); // 발 (950, 700)
    expect(f(900, 700, 100, 350)).toBe(false); // 발 (950, 1050): 객석
    expect(f(10, 300, 60, 300)).toBe(false); // 화면 왼쪽 끝
  });
});

describe('팀: 서버 결과를 두 번 반영하지 않기', () => {
  it('다른 팀원이 이미 반영하고 이름을 붙였으면, 열 때 이름이 지워지지 않는다', async () => {
    const { withServerResult } = await import('../team');
    const { emptyAnalysis } = await import('./io');
    const result = { resultId: 'r1', width: 1280, height: 720, duration: 20, sampleRate: 10, tracks: { '1': [[0, 1, 2, 3, 4, 0.9]] as [number, number, number, number, number, number][] }, beats: null, parts: [] };
    const base = { id: 't-x', analysis: emptyAnalysis('t-x', 'a', 1280, 720, 20), isDemo: false, hasVideo: false, dismissedSwaps: [], analyzed: false, updatedAt: 0 };
    // 팀원 A: 반영 → 이름 붙임
    const a1 = withServerResult(base, result);
    expect(a1.analysis.serverResultId).toBe('r1');
    const named = { ...a1, analysis: { ...a1.analysis, members: a1.analysis.members.map((m) => ({ ...m, name: '수빈' })) } };
    // 팀원 B: 공유 데이터(이름 포함)를 받은 새 기기 → 같은 결과를 다시 반영하지 않음
    const b = withServerResult({ ...base, analysis: named.analysis }, result);
    expect(b.analysis.members[0].name).toBe('수빈');
  });
});
