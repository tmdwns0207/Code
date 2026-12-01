import { describe, expect, it } from 'vitest';
import { parseLibrary, planExport } from './siteLibrary';
import type { ProjectRecord, Setlist } from './core/types';

const rec = (id: string, title: string, v: Partial<ProjectRecord['song']['project']['video']>, extra: Partial<ProjectRecord> = {}): ProjectRecord => ({
  id,
  hasVideo: false,
  updatedAt: 0,
  song: { project: { id, title, video: { width: 1280, height: 720, duration: 100, ...v } }, sections: [{ name: '후렴', start: 30 }] },
  ...extra,
});

describe('모두의 곡 목록', () => {
  it('형식이 틀린 항목·위험한 경로는 버린다', () => {
    const lib = parseLibrary({
      songs: [
        { id: 'a', title: '유튜브 곡', youtubeId: 'dQw4w9WgXcQ', sections: [{ name: '인트로', start: 0 }] },
        { id: 'b', title: '파일 곡', file: 'library/videos/b.mp4' },
        { id: 'c', title: '밖 파일', file: '../secret.mp4' },
        { id: 'd e', title: '나쁜 id', youtubeId: 'dQw4w9WgXcQ' },
        { id: 'e', title: '영상 없음' },
      ],
      setlists: [
        { id: 's1', title: '공연', songs: ['b', 'a', 'zzz'] },
        { id: 's2', title: '빈 세트', songs: ['zzz'] },
      ],
    });
    expect(lib.songs.map((s) => s.id)).toEqual(['a', 'b']);
    expect(lib.setlists).toEqual([{ id: 's1', title: '공연', gap: undefined, songs: ['b', 'a'] }]);
  });

  it('고른 곡·세트리스트로 목록 파일 만들기 (영상 파일 곡은 올릴 파일 이름까지)', () => {
    const projects = [
      rec('p-1', 'Hype Boy 커버', { youtubeId: 'dQw4w9WgXcQ' }),
      rec('p-2', '우리 연습 영상', {}, { hasVideo: true }),
      rec('site-x', '이미 올린 곡', { file: 'library/videos/x.mp4' }, { site: { id: 'x', rev: '' } }),
      rec('p-3', '영상 없음', {}),
    ];
    const sets: Setlist[] = [{ id: 's-1', title: 'Main Set', items: ['p-2', 'p-1'], gap: 3, updatedAt: 0 }];
    const plan = planExport(projects, sets, ['site-x', 'p-3'], ['s-1'], new Map([['p-2', 'mov']]));
    expect(plan.library.songs.map((s) => [s.id, s.youtubeId ?? s.file])).toEqual([
      ['hype-boy', 'dQw4w9WgXcQ'],
      ['song', 'library/videos/song.mov'],
      ['x', 'library/videos/x.mp4'],
    ]);
    expect(plan.files).toEqual([{ projectId: 'p-2', name: 'song.mov', title: '우리 연습 영상' }]);
    expect(plan.library.setlists).toEqual([{ id: 'main-set', title: 'Main Set', gap: 3, songs: ['song', 'hype-boy'] }]);
    expect(parseLibrary(JSON.parse(JSON.stringify(plan.library))).songs).toHaveLength(3);
  });
});
