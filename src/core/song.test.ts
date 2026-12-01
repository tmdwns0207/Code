import { describe, expect, it } from 'vitest';
import { migrateRecord, normalizeSections, sectionAt, sectionEnd, sectionJump, songFromJSON, suggestName } from './song';

const list = normalizeSections([
  { name: '후렴', start: 60 },
  { name: '인트로', start: 0 },
  { name: '1절', start: 15 },
  { name: '댄브', start: 90, end: 100 },
]);

describe('구간', () => {
  it('정렬·끝 시간·지금 구간', () => {
    expect(list.map((s) => s.name)).toEqual(['인트로', '1절', '후렴', '댄브']);
    expect(sectionEnd(list, 0, 200)).toBe(15);
    expect(sectionEnd(list, 2, 200)).toBe(90);
    expect(sectionEnd(list, 3, 200)).toBe(100);
    expect(sectionAt(list, 20, 200)).toBe(1);
    expect(sectionAt(list, 95, 200)).toBe(3);
    expect(sectionAt(list, 150, 200)).toBe(-1); // 댄브 끝 뒤
  });
  it('같은 시작은 하나만, 이름 없으면 "구간"', () => {
    const l = normalizeSections([
      { name: 'a', start: 10 },
      { name: ' ', start: 10.02 },
    ]);
    expect(l).toEqual([{ name: '구간', start: 10.02 }]);
  });
  it('다음·이전 구간 (이전은 2초 넘게 지났으면 지금 구간 처음)', () => {
    expect(sectionJump(list, 20, 1)).toBe(60);
    expect(sectionJump(list, 20, -1)).toBe(15);
    expect(sectionJump(list, 16, -1)).toBe(0);
    expect(sectionJump(list, 95, 1)).toBeNull();
    expect(sectionJump([], 5, 1)).toBeNull();
  });
  it('이름 추천', () => {
    expect(suggestName([])).toBe('인트로');
    expect(suggestName([{ name: '인트로', start: 0 }])).toBe('1절');
  });
});

describe('예전 데이터 옮기기', () => {
  it('분석 JSON → 곡 (반복 구간·파트 이름만)', () => {
    const s = songFromJSON({
      project: { id: 'x', title: '옛 곡', video: { width: 1920, height: 1080, duration: 120, fps: 30 } },
      tracks: { sampleRate: 10, '1': [[0, 1, 2, 3, 4, 1]] },
      parts: [{ start: 0, end: 10, trackIds: [], type: 'all', label: '인트로' }],
      loops: [{ name: '후렴', start: 40, end: 55 }],
    });
    expect(s.project.title).toBe('옛 곡');
    expect(s.sections).toEqual([
      { name: '인트로', start: 0 },
      { name: '후렴', start: 40, end: 55 },
    ]);
  });
  it('기기에 저장된 옛 레코드 → 새 레코드, 데모는 버림', () => {
    const r = migrateRecord({
      id: 'p-1',
      isDemo: false,
      hasVideo: true,
      updatedAt: 5,
      analysis: { project: { id: 'p-1', title: 't', video: { width: 1, height: 1, duration: 9, youtubeId: 'dQw4w9WgXcQ' } }, loops: [] },
      playback: { t: 3, rate: 0.75, mirror: false, selected: 2, loop: null, loopOn: false },
      myTrackId: 3,
    });
    expect(r?.song.project.video.youtubeId).toBe('dQw4w9WgXcQ');
    expect(r?.playback).toEqual({ t: 3, rate: 0.75, mirror: false, loop: null, loopOn: false });
    expect(r).not.toHaveProperty('analysis');
    expect(migrateRecord({ id: 'demo', isDemo: true, analysis: {} })).toBeNull();
  });
});
