// 팀 공유: 팀 서버에 올린 프로젝트(영상 + 이름·파트·보정)를 팀원 모두가 같이 쓴다.
// "내 파트", 연습 위치 같은 개인 설정은 각자 기기에만 둔다.

import { applyDetectResult, type DetectResult } from './core/applyResult';
import { emptyAnalysis, fromAnalysisJSON, toAnalysisJSON } from './core/io';
import { getProject, listProjects, putProject } from './core/storage';
import { readProject, updateProject } from './projectBus';
import type { Analysis, Beats, Part, ProjectRecord, TrackSample } from './core/types';
import { call, ConflictError, loadServerConfig, normalizeUrl, upload, type ServerConfig } from './detect/server';

export interface TeamJob {
  id: string;
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  stage: string;
  progress: number;
  etaSec: number | null;
  error: string | null;
}

export interface TeamMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  size: number;
  version: number;
  resultId: string | null;
  members?: number | null;
  duration?: number | null;
  job?: TeamJob | null;
}

export interface TeamResult {
  resultId: string;
  width: number;
  height: number;
  duration: number;
  sampleRate: number;
  tracks: Record<string, TrackSample[]>;
  beats: Beats | null;
  parts: Part[];
  members?: number;
  excluded?: number[];
}

export interface TeamProject {
  meta: TeamMeta;
  analysis: unknown | null;
  version: number;
  result: TeamResult | null;
  job: TeamJob | null;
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

export function uploadTeam(c: ServerConfig, video: Blob, title: string, fields: Record<string, string>, onProgress: (r: number) => void, signal: AbortSignal) {
  const name = video instanceof File ? video.name : 'video.mp4';
  return upload<{ meta: TeamMeta; job: TeamJob | null }>(c, video, { title, ...fields }, onProgress, signal, '/api/projects', name);
}

export function reanalyzeTeam(c: ServerConfig, pid: string, body: { expectedMembers?: number; stageCorners?: [number, number][] }) {
  return call<TeamJob>(c, `/api/projects/${pid}/analyze`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

/** 공유되는 부분만 서버에 저장. 버전이 다르면 ConflictError */
export async function saveTeam(c: ServerConfig, pid: string, analysis: Analysis, baseVersion: number, force = false): Promise<number> {
  const r = await call<{ version: number }>(c, `/api/projects/${pid}/analysis`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ analysis: toAnalysisJSON(analysis), baseVersion, force }),
  });
  return r.version;
}

/** 서버 자동 분석 결과가 아직 반영 안 됐으면 반영 */
export function withServerResult(rec: ProjectRecord, result: TeamResult | null): ProjectRecord {
  // 팀의 누군가 이미 반영했으면(공유 데이터에 표시됨) 다시 반영하지 않는다 — 다시 하면 붙인 이름이 지워짐
  if (!result || rec.analysis.serverResultId === result.resultId || rec.appliedResultId === result.resultId) return { ...rec, appliedResultId: result?.resultId ?? rec.appliedResultId };
  const res: DetectResult = { data: result.tracks, sampleRate: result.sampleRate, width: result.width, height: result.height, beats: result.beats, parts: result.parts, excluded: result.excluded, estimatedMembers: result.members };
  const next = applyDetectResult(rec, res, rec.analysis.expectedMembers);
  return {
    ...next,
    appliedResultId: result.resultId,
    analysis: {
      ...next.analysis,
      serverResultId: result.resultId,
      project: { ...next.analysis.project, video: { ...next.analysis.project.video, duration: result.duration || next.analysis.project.video.duration } },
    },
  };
}

/** 팀 프로젝트를 이 기기의 프로젝트로 열기 (이미 연 적 있으면 그 프로젝트) */
export async function openTeamProject(c: ServerConfig, pid: string): Promise<string> {
  const p = await getTeam(c, pid);
  const local = (await listProjects()).find((r) => r.remote?.id === pid);
  const base: ProjectRecord =
    local ??
    ({
      id: `t-${pid}`,
      analysis: emptyAnalysis(`t-${pid}`, p.meta.title, p.result?.width ?? 1920, p.result?.height ?? 1080, p.result?.duration ?? p.meta.duration ?? 0),
      isDemo: false,
      hasVideo: false,
      dismissedSwaps: [],
      analyzed: false,
      updatedAt: Date.now(),
    } satisfies ProjectRecord);
  let rec: ProjectRecord = { ...base, remote: { url: normalizeUrl(c.url), id: pid, version: base.remote?.version ?? -1 } };
  // 서버가 더 새 버전이면 공유 내용(이름·파트·보정)을 받아 온다
  if (p.analysis && p.version > (rec.remote?.version ?? -1)) {
    const a = fromAnalysisJSON(p.analysis);
    rec = { ...rec, analysis: { ...a, project: { ...a.project, id: rec.id } }, analyzed: Object.keys(a.tracks.data).length > 0 || rec.analyzed, remote: { ...rec.remote!, version: p.version } };
  }
  const before = rec.appliedResultId;
  rec = withServerResult(rec, p.result);
  await putProject(rec);
  // 결과를 새로 반영했으면 팀에도 저장 (다른 팀원이 다시 반영하지 않게)
  if (rec.appliedResultId !== before) await pushTeam(rec.id).catch(() => {});
  return rec.id;
}

/** 이 기기의 공유 내용을 팀 서버에 저장. 충돌이면 ConflictError (UI가 최신 불러오기/덮어쓰기를 묻는다) */
export async function pushTeam(id: string, force = false): Promise<void> {
  const c = loadServerConfig();
  const rec = await readProject(id);
  if (!rec?.remote) return;
  const v = await saveTeam(c, rec.remote.id, rec.analysis, rec.remote.version < 0 ? 0 : rec.remote.version, force);
  // 열린 화면이 있으면 그 상태로 (화면의 다음 저장이 옛 버전 번호로 덮어쓰지 않게)
  await updateProject(id, (r) => (r.remote ? { ...r, remote: { ...r.remote, version: v } } : r));
}

/** 서버의 최신 공유 내용으로 바꾸기 (개인 설정은 유지) */
export function adoptServer(rec: ProjectRecord, current: TeamProject): ProjectRecord {
  let next = rec;
  if (current.analysis) {
    const a = fromAnalysisJSON(current.analysis);
    next = { ...next, analysis: { ...a, project: { ...a.project, id: rec.id } }, analyzed: Object.keys(a.tracks.data).length > 0 || rec.analyzed };
  }
  next = { ...next, remote: rec.remote ? { ...rec.remote, version: current.version } : rec.remote };
  return withServerResult(next, current.result);
}

export { ConflictError };

/** 이 기기 프로젝트를 팀에 올리기: 이미 붙인 이름·파트를 그대로 공유 (서버에서 다시 분석하지 않음) */
export async function shareExisting(id: string, onProgress: (r: number) => void, signal: AbortSignal): Promise<void> {
  const c = teamConfig();
  if (!c) throw new Error('팀 서버가 연결되어 있지 않아요.');
  const rec = await getProject(id);
  const { getVideo } = await import('./core/storage');
  const blob = await getVideo(id);
  if (!rec || !blob) throw new Error('이 기기에 영상이 없어 올릴 수 없어요.');
  const res = await uploadTeam(c, blob, rec.analysis.project.title, { analyze: rec.analyzed ? 'false' : 'true' }, onProgress, signal);
  await updateProject(id, (r) => ({ ...r, remote: { url: normalizeUrl(c.url), id: res.meta.id, version: 0 }, shareToTeam: false }));
  if (rec.analyzed) await pushTeam(id, true);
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
  const { putVideo } = await import('./core/storage');
  await putVideo(id, new Blob(chunks as BlobPart[], { type: res.headers.get('content-type') ?? 'video/mp4' }));
  await updateProject(id, (r) => ({ ...r, hasVideo: true }));
}
