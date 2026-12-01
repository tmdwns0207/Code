// 곡(프로젝트)·세트리스트 만들기와 공유 코드 주고받기
import { uid } from './core/format';
import { decodeShare, encodeShare, type SharedPayload, type SharedSong } from './core/shareCode';
import { emptySong, normalizeSections } from './core/song';
import { getProject, listProjects, listSetlists, putProject, putSetlist } from './core/storage';
import type { ProjectRecord, Setlist } from './core/types';
import { parseYouTubeId, parseYouTubeStart, YT_DEFAULT_TITLE, youTubeThumb } from './core/youtube';

export class LinkError extends Error {}

/** 유튜브 링크로 곡 만들기. 같은 영상을 이미 열었으면 그 곡을 돌려준다 */
export async function createYouTubeProject(link: string): Promise<{ id: string; existed: boolean }> {
  const vid = parseYouTubeId(link);
  if (!vid) throw new LinkError('유튜브 영상 링크를 알아볼 수 없어요. 유튜브에서 공유 → 링크 복사한 주소를 붙여넣어 주세요.');
  const same = (await listProjects()).find((p) => p.song.project.video.youtubeId === vid);
  if (same) return { id: same.id, existed: true };
  const start = parseYouTubeStart(link);
  const id = uid('p');
  const title = (await fetchYouTubeTitle(vid)) ?? YT_DEFAULT_TITLE;
  const song = emptySong(id, title, 1280, 720, 0);
  song.project.video = { ...song.project.video, youtubeId: vid, url: `https://www.youtube.com/watch?v=${vid}` };
  await putProject({
    id,
    song,
    hasVideo: false,
    updatedAt: Date.now(),
    lastOpenedAt: Date.now(),
    thumb: youTubeThumb(vid),
    playback: start > 0 ? { t: start, rate: 1, mirror: true, loop: null, loopOn: false } : undefined,
  });
  return { id, existed: false };
}

/** 유튜브 제목 미리 받기 (실패하면 null — 재생할 때 플레이어가 알려줌) */
async function fetchYouTubeTitle(vid: string): Promise<string | null> {
  try {
    const ctrl = new AbortController();
    const h = window.setTimeout(() => ctrl.abort(), 4000);
    const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${vid}`)}`, { signal: ctrl.signal });
    window.clearTimeout(h);
    if (!r.ok) return null;
    const j = (await r.json()) as { title?: unknown };
    return typeof j.title === 'string' && j.title.trim() ? j.title.trim().slice(0, 200) : null;
  } catch {
    return null;
  }
}

export function newSetlist(title: string, items: string[] = [], gap = 5): Setlist {
  return { id: uid('s'), title, items, gap, updatedAt: Date.now() };
}

function toShared(r: ProjectRecord): SharedSong {
  const p = r.song.project;
  return { title: p.title, youtubeId: p.video.youtubeId, duration: p.video.duration, width: p.video.width, height: p.video.height, sections: r.song.sections };
}

/** 곡 하나 또는 세트리스트 → 공유 코드 */
export async function makeShareCode(target: { project: ProjectRecord } | { setlist: Setlist }): Promise<{ code: string; fileSongs: number }> {
  let payload: SharedPayload;
  if ('project' in target) payload = { songs: [toShared(target.project)] };
  else {
    const recs = (await Promise.all(target.setlist.items.map((id) => getProject(id)))).filter((r): r is ProjectRecord => !!r);
    payload = { setTitle: target.setlist.title, gap: target.setlist.gap, songs: recs.map(toShared) };
  }
  return { code: await encodeShare(payload), fileSongs: payload.songs.filter((s) => !s.youtubeId).length };
}

export interface ImportResult {
  setlistId?: string;
  setTitle?: string;
  projectIds: string[];
  titles: string[];
  /** 영상 파일을 각자 연결해야 하는 곡 수 */
  needFile: number;
  added: number;
  updated: number;
}

/** 받은 곡과 같은 이 기기 곡: 유튜브면 영상 ID, 영상 파일이면 제목·길이로 찾는다 */
function findSame(existing: ProjectRecord[], s: SharedSong): ProjectRecord | undefined {
  if (s.youtubeId) return existing.find((p) => p.song.project.video.youtubeId === s.youtubeId);
  return existing.find((p) => !p.song.project.video.youtubeId && p.song.project.title === s.title && (!s.duration || Math.abs(p.song.project.video.duration - s.duration) < 1.5));
}

/**
 * 공유 코드·링크 열기 → 곡(과 세트리스트) 만들기.
 * 이미 있는 곡은 보낸 사람의 구간으로 맞추고(보낸 구간이 있을 때), 같은 이름의 세트리스트는 새로 만들지 않고 바꾼다.
 * 그래서 고친 뒤 같은 링크를 다시 보내면 받은 사람은 최신으로 맞춰진다.
 */
export async function importShareCode(text: string): Promise<ImportResult> {
  const payload = await decodeShare(text);
  const existing = await listProjects();
  const res: ImportResult = { projectIds: [], titles: [], needFile: 0, added: 0, updated: 0 };
  for (const s of payload.songs) {
    res.titles.push(s.title);
    const same = findSame(existing, s);
    if (same) {
      const song = s.sections.length ? { ...same.song, sections: normalizeSections(s.sections) } : same.song;
      await putProject({ ...same, song });
      res.projectIds.push(same.id);
      res.updated++;
      if (!s.youtubeId && !same.hasVideo && !same.remote) res.needFile++;
      continue;
    }
    const id = uid('p');
    const base = emptySong(id, s.title, s.width, s.height, s.duration);
    base.project.video = { ...base.project.video, youtubeId: s.youtubeId, url: s.youtubeId ? `https://www.youtube.com/watch?v=${s.youtubeId}` : undefined };
    await putProject({
      id,
      song: { ...base, sections: normalizeSections(s.sections) },
      hasVideo: false,
      updatedAt: Date.now(),
      thumb: s.youtubeId ? youTubeThumb(s.youtubeId) : undefined,
    });
    existing.push((await getProject(id))!);
    if (!s.youtubeId) res.needFile++;
    res.projectIds.push(id);
    res.added++;
  }
  if (payload.setTitle !== undefined) {
    const title = payload.setTitle || '받은 세트리스트';
    const old = (await listSetlists()).find((x) => x.title === title);
    const sl = old ? { ...old, items: res.projectIds, gap: payload.gap ?? old.gap } : newSetlist(title, res.projectIds, payload.gap ?? 5);
    await putSetlist(sl);
    res.setlistId = sl.id;
    res.setTitle = title;
  }
  return res;
}
