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
      sections: [
        { name: '인트로', start: 0 },
        { name: '후렴', start: 51.25 },
        { name: '2절 대형', start: 80, end: 95.5 },
      ],
    },
    { title: '파일 곡', duration: 180, width: 1920, height: 1080, sections: [] },
  ],
};

async function legacyCode(obj: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  const b64 = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `MS0.${b64}`;
}

describe('공유 코드', () => {
  it('만들고 다시 열면 같은 내용', async () => {
    const code = await encodeShare(payload);
    expect(code.startsWith('MS1.')).toBe(true);
    const back = await decodeShare(`이거 붙여넣어줘\n${code}\n고마워`);
    expect(back.setTitle).toBe('12월 공연');
    expect(back.gap).toBe(5);
    expect(back.songs).toHaveLength(2);
    expect(back.songs[0].youtubeId).toBe('dQw4w9WgXcQ');
    expect(back.songs[0].sections).toEqual(payload.songs[0].sections);
    expect(back.songs[1].sections).toEqual([]);
  });

  it('예전 코드의 파트 이름·저장 구간을 구간으로 받는다', async () => {
    const code = await legacyCode({
      v: 1,
      s: [{ t: '옛 곡', d: 100, w: 1280, h: 720, m: [[1, 'a', '#fff', 0]], p: [[0, 20, [1], 'solo', '인트로'], [20, 40, [], 'all', '']], l: [['후렴', 30, 45]] }],
    });
    const back = await decodeShare(code);
    expect(back.songs[0].sections).toEqual([
      { name: '인트로', start: 0 },
      { name: '후렴', start: 30, end: 45 },
    ]);
  });

  it('잘못된 코드', async () => {
    await expect(decodeShare('안녕')).rejects.toBeInstanceOf(ShareCodeError);
    await expect(decodeShare('MS1.abc')).rejects.toBeInstanceOf(ShareCodeError);
  });
});
