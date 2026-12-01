// 팀 공유: 팀 서버에 올린 곡(영상 + 구간)을 팀원 모두가 같이 쓴다.
// 연습 위치·속도 같은 개인 설정은 각자 기기에만 둔다.

import { emptySong, songFromJSON, songToJSON } from './core/song';
import { getProject, getVideo, listProjects, putProject, putVideo } from './core/storage';
import { readProject, updateProject } from './projectBus';
import type { ProjectRecord, Song } from './core/types';
import { call, ConflictError, loadServerConfig, normalizeUrl, upload, type ServerConfig } from './serverApi';

export interface TeamMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  size: number;
  version: number;
  duration?: number | null;
}

export interface TeamProject {
  meta: TeamMeta;
  /** 팀이 함께 고친 곡 내용 (예전 서버는 분석 JSON) */
  analysis: unknown | null;
  version: number;
}

/** 팀 서버를 쓸 수 있는지 (주소·비밀번호가 있고 연결 확인을 통과함) */
export function teamConfig(): ServerConfig | null {
  if (__SINGLE_FILE__) return null;
  const c = loadServerConfig();
  return c.url && c.password && c.verified ? c : null;
}

export const listTeam = (c: ServerConfig) => call<TeamMeta[]>(c, '/api/projects');
export const getTeam = (c: ServerConfig, pid: string) => call<TeamProject>(c, `/api/projects/${pid}`);
export const deleteTeam = (c: ServerConfig, pid: string) => call(c, `/api/projects/${pid}`, { method: 'DELETE' });

export async function teamVideoUrl(c: ServerConfig, pid: string): Promise<string> {
  const { path } = await call<{ path: string }>(c, `/api/projects/${pid}/video-url`);
  return normalizeUrl(c.url) + path;
}

/** 공유되는 부분만 서버에 저장. 버전이 다르면 ConflictError */
export async function saveTeam(c: ServerConfig, pid: string, song: Song, baseVersion: number, force = false): Promise<number> {
  const r = await call<{ version: number }>(c, `/api/projects/${pid}/analysis`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ analysis: songToJSON(song), baseVersion, force }),
  });
  return r.version;
}

/** 팀 곡을 이 기기의 곡으로 열기 (이미 연 적 있으면 그 곡) */
export async function openTeamProject(c: ServerConfig, pid: string): Promise<string> {
  const p = await getTeam(c, pid);
  const local = (await listProjects()).find((r) => r.remote?.id === pid);
  const base: ProjectRecord = local ?? {
    id: `t-${pid}`,
    song: emptySong(`t-${pid}`, p.meta.title, 1920, 1080, p.meta.duration ?? 0),
    hasVideo: false,
    updatedAt: Date.now(),
  };
  let rec: ProjectRecord = { ...base, remote: { url: normalizeUrl(c.url), id: pid, version: base.remote?.version ?? -1 } };
  if (p.analysis && p.version > (rec.remote?.version ?? -1)) rec = adoptServer(rec, p);
  await putProject(rec);
  return rec.id;
}

/** 이 기기의 공유 내용을 팀 서버에 저장. 충돌이면 ConflictError (화면이 최신 불러오기/덮어쓰기를 묻는다) */
export async function pushTeam(id: string, force = false): Promise<void> {
  const c = loadServerConfig();
  const rec = await readProject(id);
  if (!rec?.remote) return;
  const v = await saveTeam(c, rec.remote.id, rec.song, rec.remote.version < 0 ? 0 : rec.remote.version, force);
  // 열린 화면이 있으면 그 상태로 (화면의 다음 저장이 옛 버전 번호로 덮어쓰지 않게)
  await updateProject(id, (r) => (r.remote ? { ...r, remote: { ...r.remote, version: v } } : r));
}

/** 서버의 최신 공유 내용으로 바꾸기 (개인 설정은 유지). 영상 정보(길이 등)는 이 기기 것을 우선 */
export function adoptServer(rec: ProjectRecord, current: TeamProject): ProjectRecord {
  let song = rec.song;
  if (current.analysis) {
    try {
      const s = songFromJSON(current.analysis, rec.song.project);
      const v = rec.song.project.video;
      song = { ...s, project: { ...s.project, id: rec.id, video: { ...s.project.video, duration: v.duration || s.project.video.duration } } };
    } catch {
      /* 형식이 맞지 않으면 그대로 */
    }
  }
  return { ...rec, song, remote: rec.remote ? { ...rec.remote, version: current.version } : rec.remote };
}

export { ConflictError };

/** 이 기기 곡을 팀에 올리기: 영상과 지금 구간을 그대로 공유 */
export async function shareExisting(id: string, onProgress: (r: number) => void, signal: AbortSignal): Promise<void> {
  const c = teamConfig();
  if (!c) throw new Error('팀 서버가 연결되어 있지 않아요.');
  const rec = await getProject(id);
  const blob = await getVideo(id);
  if (!rec || !blob) throw new Error('이 기기에 영상이 없어 올릴 수 없어요.');
  const name = blob instanceof File ? blob.name : 'video.mp4';
  const res = await upload<{ meta: TeamMeta }>(c, blob, { title: rec.song.project.title, analyze: 'false' }, onProgress, signal, '/api/projects', name);
  await updateProject(id, (r) => ({ ...r, remote: { url: normalizeUrl(c.url), id: res.meta.id, version: 0 }, shareToTeam: false }));
  await pushTeam(id, true);
}

/** 팀 영상을 이 기기에 저장 (서버 없이도, 오프라인에서도 보게) */
export async function saveTeamVideoLocally(id: string, onProgress: (r: number) => void): Promise<void> {
  const c = teamConfig();
  const rec = await getProject(id);
  if (!c || !rec?.remote) throw new Error('팀 서버가 연결되어 있지 않아요.');
  const res = await fetch(await teamVideoUrl(c, rec.remote.id));
  if (!res.ok || !res.body) throw new Error('영상을 받지 못했어요.');
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (total) onProgress(got / total);
  }
  await putVideo(id, new Blob(chunks as BlobPart[], { type: res.headers.get('content-type') ?? 'video/mp4' }));
  await updateProject(id, (r) => ({ ...r, hasVideo: true }));
}
