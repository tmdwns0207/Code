// 사이트 목록: 관리자가 사이트(GitHub Pages)에 올린 곡·세트리스트를 모든 방문자가 자동으로 받는다.
// 파일: public/library/library.json (+ 영상 파일은 public/library/videos/)
// 사이트 곡은 이 기기에 "site-<번호>" 곡으로 만들어 두고, 목록이 바뀌었을 때만 구간·제목을 다시 맞춘다.

import { PUBLIC_URL } from './config';
import { emptySong, normalizeSections } from './core/song';
import { deleteProject, deleteSetlist, listProjects, listSetlists, putProject, putSetlist } from './core/storage';
import type { ProjectRecord, Section, Setlist } from './core/types';
import { youTubeThumb } from './core/youtube';

export interface SiteSong {
  id: string;
  title: string;
  youtubeId?: string;
  /** library/videos/… (사이트에 올린 영상 파일) */
  file?: string;
  duration?: number;
  width?: number;
  height?: number;
  sections?: Section[];
}

export interface SiteSet {
  id: string;
  title: string;
  gap?: number;
  /** 곡 번호(id) 순서 */
  songs: string[];
}

export interface SiteLibrary {
  version: 1;
  updatedAt?: string;
  songs: SiteSong[];
  setlists: SiteSet[];
}

export const LIBRARY_PATH = 'library/library.json';

/** 사이트 파일 주소: 사이트·팀 서버에서 연 앱이면 같은 곳, Windows 앱·claude.ai 링크면 공개 웹 주소 */
export function siteUrl(path: string): string {
  const { protocol, hostname } = location;
  const sameSite = (protocol === 'https:' || protocol === 'http:') && !/(^|\.)claude\.ai$|claudeusercontent\.com$/.test(hostname);
  return sameSite ? new URL(path, document.baseURI).href : PUBLIC_URL + path;
}

const idOk = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(s);

/** 목록 파일 읽기 (형식이 틀린 항목은 버린다) */
export function parseLibrary(raw: unknown): SiteLibrary {
  const o = (raw ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
  const songs: SiteSong[] = (Array.isArray(o.songs) ? o.songs : [])
    .map((x: Record<string, unknown>) => ({
      id: x.id as string,
      title: typeof x.title === 'string' && x.title.trim() ? x.title.trim().slice(0, 200) : '제목 없음',
      youtubeId: typeof x.youtubeId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(x.youtubeId) ? x.youtubeId : undefined,
      file: typeof x.file === 'string' && /^library\/videos\/[^\\?#]+$/.test(x.file) && !x.file.includes('..') ? x.file : undefined,
      duration: num(x.duration),
      width: num(x.width),
      height: num(x.height),
      sections: Array.isArray(x.sections) ? normalizeSections(x.sections as Section[]) : [],
    }))
    .filter((x) => idOk(x.id) && (x.youtubeId || x.file));
  const ids = new Set(songs.map((x) => x.id));
  const setlists: SiteSet[] = (Array.isArray(o.setlists) ? o.setlists : [])
    .map((x: Record<string, unknown>) => ({
      id: x.id as string,
      title: typeof x.title === 'string' && x.title.trim() ? x.title.trim().slice(0, 100) : '세트리스트',
      gap: num(x.gap),
      songs: (Array.isArray(x.songs) ? x.songs : []).filter((s): s is string => typeof s === 'string' && ids.has(s)),
    }))
    .filter((x) => idOk(x.id) && x.songs.length > 0);
  return { version: 1, updatedAt: typeof o.updatedAt === 'string' ? o.updatedAt : undefined, songs, setlists };
}

export async function fetchLibrary(): Promise<SiteLibrary | null> {
  const r = await fetch(siteUrl(LIBRARY_PATH), { cache: 'no-store' });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`사이트 목록을 받지 못했어요 (${r.status})`);
  return parseLibrary(await r.json());
}

const songRev = (s: SiteSong) => JSON.stringify([s.title, s.youtubeId, s.file, s.duration, s.sections]);

/**
 * 받은 목록을 이 기기에 맞춘다.
 * - 목록이 바뀐 곡만 제목·구간을 다시 맞춘다 (그사이 이 기기에서 고친 구간은 목록이 바뀔 때 덮어써진다)
 * - 목록에서 빠진 사이트 곡·세트리스트는 지운다. 개인 설정(이어보기 위치 등)은 남긴다.
 */
export async function syncLibrary(lib: SiteLibrary): Promise<{ songs: number; setlists: number; changed: boolean }> {
  const all = await listProjects();
  const mine = new Map(all.filter((p) => p.site).map((p) => [p.site!.id, p]));
  let changed = false;
  for (const s of lib.songs) {
    const rev = songRev(s);
    const cur = mine.get(s.id);
    mine.delete(s.id);
    if (cur && cur.site?.rev === rev) continue;
    changed = true;
    const id = `site-${s.id}`;
    const base = cur?.song ?? emptySong(id, s.title, s.width ?? 1280, s.height ?? 720, s.duration ?? 0);
    const rec: ProjectRecord = {
      ...(cur ?? { id, hasVideo: false, updatedAt: Date.now() }),
      id,
      site: { id: s.id, rev },
      thumb: cur?.thumb ?? (s.youtubeId ? youTubeThumb(s.youtubeId) : undefined),
      song: {
        project: {
          id,
          title: s.title,
          video: {
            width: s.width ?? base.project.video.width,
            height: s.height ?? base.project.video.height,
            duration: s.duration ?? base.project.video.duration,
            youtubeId: s.youtubeId,
            url: s.youtubeId ? `https://www.youtube.com/watch?v=${s.youtubeId}` : undefined,
            file: s.youtubeId ? undefined : s.file,
          },
        },
        sections: s.sections ?? [],
      },
    };
    await putProject(rec);
  }
  for (const gone of mine.values()) {
    changed = true;
    await deleteProject(gone.id);
  }
  const sets = await listSetlists();
  const siteSets = new Map(sets.filter((x) => x.site).map((x) => [x.id, x]));
  for (const x of lib.setlists) {
    const id = `site-set-${x.id}`;
    const items = x.songs.map((s) => `site-${s}`);
    const cur = siteSets.get(id);
    siteSets.delete(id);
    if (cur && cur.title === x.title && cur.gap === (x.gap ?? 5) && cur.items.join() === items.join()) continue;
    changed = true;
    const sl: Setlist = { id, title: x.title, items, gap: x.gap ?? 5, updatedAt: Date.now(), site: true };
    await putSetlist(sl);
  }
  for (const gone of siteSets.values()) {
    changed = true;
    await deleteSetlist(gone.id);
  }
  return { songs: lib.songs.length, setlists: lib.setlists.length, changed };
}

// ───── 관리자: 이 기기의 곡·세트리스트로 사이트 목록 파일 만들기 ─────

const slug = (t: string) =>
  t
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 30);

export interface ExportPlan {
  library: SiteLibrary;
  /** 사이트에 함께 올려야 하는 영상 파일 (곡 id, 파일 이름) */
  files: { projectId: string; name: string; title: string }[];
}

/** 고른 곡·세트리스트 → 목록 파일. 세트리스트에 든 곡은 자동으로 포함 */
export function planExport(projects: ProjectRecord[], setlists: Setlist[], songIds: string[], setIds: string[], exts: Map<string, string> = new Map()): ExportPlan {
  const pickedSets = setlists.filter((s) => setIds.includes(s.id));
  const want = new Set([...songIds, ...pickedSets.flatMap((s) => s.items)]);
  const used = new Set<string>();
  const keyOf = new Map<string, string>();
  const files: ExportPlan['files'] = [];
  const songs: SiteSong[] = [];
  for (const p of projects) {
    if (!want.has(p.id)) continue;
    const v = p.song.project.video;
    if (!v.youtubeId && !v.file && !p.hasVideo) continue; // 영상 없는 곡은 올릴 수 없다
    let key = p.site?.id ?? (slug(p.song.project.title) || 'song');
    for (let k = 2; used.has(key); k++) key = `${(p.site?.id ?? slug(p.song.project.title)) || 'song'}-${k}`;
    used.add(key);
    keyOf.set(p.id, key);
    let file = v.file;
    if (!v.youtubeId && !file) {
      const ext = exts.get(p.id) ?? 'mp4';
      file = `library/videos/${key}.${ext}`;
      files.push({ projectId: p.id, name: `${key}.${ext}`, title: p.song.project.title });
    }
    songs.push({
      id: key,
      title: p.song.project.title,
      youtubeId: v.youtubeId,
      file: v.youtubeId ? undefined : file,
      duration: Math.round(v.duration * 100) / 100 || undefined,
      width: v.width,
      height: v.height,
      sections: p.song.sections,
    });
  }
  const sets: SiteSet[] = pickedSets.map((s) => ({
    id: s.id.startsWith('site-set-') ? s.id.slice(9) : slug(s.title) || s.id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 30),
    title: s.title,
    gap: s.gap,
    songs: s.items.map((i) => keyOf.get(i)).filter((x): x is string => !!x),
  }));
  // 세트리스트 id 겹침 방지
  const seen = new Set<string>();
  for (const s of sets) {
    let id = s.id || 'set';
    for (let k = 2; seen.has(id); k++) id = `${s.id}-${k}`;
    seen.add(id);
    s.id = id;
  }
  return { library: { version: 1, updatedAt: new Date().toISOString(), songs, setlists: sets }, files };
}
