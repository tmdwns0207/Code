import { describe, expect, it } from 'vitest';
import { parseYouTubeId, parseYouTubeStart } from './youtube';

describe('유튜브 링크', () => {
  it('여러 형태의 주소에서 ID를 꺼낸다', () => {
    const id = 'dQw4w9WgXcQ';
    for (const s of [
      `https://www.youtube.com/watch?v=${id}`,
      `https://youtube.com/watch?v=${id}&list=PL123&index=2`,
      `https://m.youtube.com/watch?v=${id}`,
      `https://music.youtube.com/watch?v=${id}`,
      `https://youtu.be/${id}?si=abc`,
      `youtu.be/${id}`,
      `https://www.youtube.com/shorts/${id}`,
      `https://www.youtube.com/embed/${id}?start=10`,
      `https://www.youtube.com/live/${id}`,
      `https://www.youtube-nocookie.com/embed/${id}`,
      `  ${id}  `,
    ])
      expect(parseYouTubeId(s), s).toBe(id);
  });
  it('유튜브가 아니거나 ID가 없으면 null', () => {
    for (const s of ['', 'https://vimeo.com/123', 'https://www.youtube.com/', 'https://www.youtube.com/watch?v=short', '안녕하세요', 'https://evil.com/watch?v=dQw4w9WgXcQ'])
      expect(parseYouTubeId(s), s).toBeNull();
  });
  it('시작 시간', () => {
    expect(parseYouTubeStart('https://youtu.be/dQw4w9WgXcQ?t=90')).toBe(90);
    expect(parseYouTubeStart('https://youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s')).toBe(90);
    expect(parseYouTubeStart('https://youtube.com/watch?v=dQw4w9WgXcQ')).toBe(0);
  });
});
