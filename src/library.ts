// 곡(프로젝트)·세트리스트 만들기와 공유 코드 주고받기
import { makeBeatGrid } from './core/beats';
import { uid } from './core/format';
import { emptyAnalysis } from './core/io';
import { decodeShare, encodeShare, type SharedPayload, type SharedSong } from './core/shareCode';
import { getProject, listProjects, putProject, putSetlist } from './core/storage';
import type { Analysis, Beats, ProjectRecord, Setlist } from './core/types';
import { parseYouTubeId, parseYouTubeStart, YT_DEFAULT_TITLE, youTubeThumb } from './core/youtube';

export class LinkError extends Error {}

/** 유튜브 링크로 곡 만들기. 같은 영상을 이미 열었으면 그 곡을 돌려준다 */
export async function createYouTubeProject(link: string): Promise<{ id: string; existed: boolean }> {
  const vid = parseYouTubeId(link);
  if (!vid) throw new LinkError('유튜브 영상 링크를 알아볼 수 없어요. 유튜브에서 공유 → 링크 복사한 주소를 붙여넣어 주세요.');
  const same = (await listProjects()).find((p) => p.analysis.project.video.youtubeId === vid);
  if (same) return { id: same.id, existed: true };
  const start = parseYouTubeStart(link);
  const id = uid('p');
  const title = (await fetchYouTubeTitle(vid)) ?? YT_DEFAULT_TITLE;
  const analysis = emptyAnalysis(id, title, 1280, 720, 0);
  analysis.project.video = { ...analysis.project.video, youtubeId: vid, url: `https://www.youtube.com/watch?v=${vid}` };
  await putProject({
    id,
    analysis,
    isDemo: false,
    hasVideo: false,
    dismissedSwaps: [],
    analyzed: false,
    updatedAt: Date.now(),
    lastOpenedAt: Date.now(),
    thumb: youTubeThumb(vid),
    playback: start > 0 ? { t: start, rate: 1, mirror: true, selected: null, loop: null, loopOn: false } : undefined,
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
  const a = r.analysis;
  return {
    title: a.project.title,
    youtubeId: a.project.video.youtubeId,
    duration: a.project.video.duration,
    width: a.project.video.width,
    height: a.project.video.height,
    members: a.members,
    parts: a.parts,
    loops: a.loops,
    beats: a.beats,
    zoom: r.zoom,
  };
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

function beatsFrom(b: Beats | undefined, duration: number): Beats | undefined {
  if (!b || b.bpm <= 0) return undefined;
  const step = 60 / b.bpm;
  const first = ((b.countOneAt % step) + step) % step;
  const grid = makeBeatGrid(b.bpm, first, Math.max(duration, b.countOneAt + step * 8));
  return { ...grid, countOneAt: b.countOneAt };
}

/** 받은 곡을 이 기기 곡에 반영: 이미 있는 유튜브 곡은 비어 있는 정보만 채우고 구간은 더한다 */
function mergeInto(a: Analysis, s: SharedSong): Analysis {
  const loops = [...a.loops];
  for (const l of s.loops) if (!loops.some((x) => Math.abs(x.start - l.start) < 0.05 && Math.abs(x.end - l.end) < 0.05)) loops.push(l);
  return {
    ...a,
    members: a.members.length ? a.members : s.members,
    parts: a.parts.length ? a.parts : s.parts,
    beats: a.beats ?? beatsFrom(s.beats, s.duration || a.project.video.duration),
    loops,
  };
}

export interface ImportResult {
  setlistId?: string;
  projectIds: string[];
  /** 영상 파일을 각자 연결해야 하는 곡 수 */
  needFile: number;
  added: number;
  updated: number;
}

/** 공유 코드 열기 → 곡(과 세트리스트) 만들기 */
export async function importShareCode(text: string): Promise<ImportResult> {
  const payload = await decodeShare(text);
  const existing = await listProjects();
  const res: ImportResult = { projectIds: [], needFile: 0, added: 0, updated: 0 };
  for (const s of payload.songs) {
    const same = s.youtubeId ? existing.find((p) => p.analysis.project.video.youtubeId === s.youtubeId) : undefined;
    if (same) {
      // 직접 확대는 각자 것: 이미 정해 둔 게 없을 때만 받은 것을 쓴다
      await putProject({ ...same, analysis: mergeInto(same.analysis, s), zoom: same.zoom?.length ? same.zoom : s.zoom });
      res.projectIds.push(same.id);
      res.updated++;
      continue;
    }
    const id = uid('p');
    const base = emptyAnalysis(id, s.title, s.width, s.height, s.duration);
    base.project.video = { ...base.project.video, youtubeId: s.youtubeId, url: s.youtubeId ? `https://www.youtube.com/watch?v=${s.youtubeId}` : undefined };
    const analysis = mergeInto(base, s);
    await putProject({
      id,
      analysis,
      isDemo: false,
      hasVideo: false,
      dismissedSwaps: [],
      analyzed: s.members.length > 0 || s.parts.length > 0,
      updatedAt: Date.now(),
      thumb: s.youtubeId ? youTubeThumb(s.youtubeId) : undefined,
      zoom: s.zoom?.length ? s.zoom : undefined,
    });
    if (!s.youtubeId) res.needFile++;
    res.projectIds.push(id);
    res.added++;
  }
  if (payload.setTitle !== undefined) {
    const sl = newSetlist(payload.setTitle || '받은 세트리스트', res.projectIds, payload.gap ?? 5);
    await putSetlist(sl);
    res.setlistId = sl.id;
  }
  return res;
}
