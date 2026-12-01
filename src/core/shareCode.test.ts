import { describe, expect, it } from 'vitest';
import { decodeShare, encodeShare, ShareCodeError, type SharedPayload } from './shareCode';

const payload: SharedPayload = {
  setTitle: '12월 공연',
  gap: 5,
  songs: [
    {
      title: '첫 곡 — 무대 커버',
      youtubeId: 'dQw4w9WgXcQ',
      duration: 213.4,
      width: 1280,
      height: 720,
      members: [{ trackId: 100, name: '수빈', color: '#FF8A65' }],
      parts: [{ start: 0, end: 20.5, trackIds: [100], type: 'solo', source: 'manual', label: '인트로' }],
      loops: [{ name: '후렴', start: 51.25, end: 66.5 }],
      beats: { bpm: 120, countOneAt: 1.5, times: [1.5, 2, 2.5] },
      zoom: [
        [3.5, 100.4, 50, 200, 400],
        [9, 700, 60, 210, 420],
      ],
    },
    { title: '파일 곡', duration: 180, width: 1920, height: 1080, members: [], parts: [], loops: [] },
  ],
};

describe('공유 코드', () => {
  it('만들고 다시 열면 같은 내용', async () => {
    const code = await encodeShare(payload);
    expect(code.startsWith('MS1.')).toBe(true);
    const back = await decodeShare(`이거 붙여넣어줘\n${code}\n고마워`);
    expect(back.setTitle).toBe('12월 공연');
    expect(back.gap).toBe(5);
    expect(back.songs).toHaveLength(2);
    expect(back.songs[0].zoom).toEqual([
      [3.5, 100, 50, 200, 400],
      [9, 700, 60, 210, 420],
    ]);
    expect(back.songs[1].zoom).toBeUndefined();
    expect(back.songs[0].youtubeId).toBe('dQw4w9WgXcQ');
    expect(back.songs[0].loops[0]).toEqual({ name: '후렴', start: 51.25, end: 66.5 });
    expect(back.songs[0].parts[0].label).toBe('인트로');
    expect(back.songs[0].members[0].name).toBe('수빈');
    expect(back.songs[0].beats?.bpm).toBe(120);
    expect(back.songs[1].youtubeId).toBeUndefined();
  });
  it('잘못된 코드', async () => {
    await expect(decodeShare('안녕')).rejects.toBeInstanceOf(ShareCodeError);
    await expect(decodeShare('MS1.abcdef')).rejects.toBeInstanceOf(ShareCodeError);
  });
});
