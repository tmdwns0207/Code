// 팀 분석 서버(팀원 GPU PC)와 통신: 연결 확인, 영상 올리기, 진행 상황, 결과 받기
// 서버 주소·팀 비밀번호는 이 기기에만 저장한다.

import type { Beats, Part, Stage, TrackSample } from '../core/types';

export interface ServerConfig {
  url: string;
  password: string;
  /** 연결 확인을 통과한 적이 있는지 (자동 분석 위치 판단용) */
  verified?: boolean;
}

export interface ServerInfo {
  authorized: boolean;
  gpu?: string | null;
  model?: string;
  version?: string;
}

export interface ServerResult {
  width: number;
  height: number;
  fps: number;
  duration: number;
  sampleRate: number;
  tracks: Record<string, TrackSample[]>;
  beats: Beats | null;
  parts: Part[];
  /** 무대 위 인원 (알려주지 않았으면 서버 추정) */
  members?: number;
  /** 관객으로 보고 뺀 ID */
  excluded?: number[];
}

export interface ServerProgress {
  stage: 'uploading' | 'queued' | 'detecting' | 'linking' | 'beats' | 'done';
  ratio: number;
  etaSec?: number | null;
}

export class ServerError extends Error {}

/** 다른 팀원이 먼저 고쳐서 저장이 거절됨. current = 서버의 최신 내용 */
export class ConflictError extends ServerError {
  constructor(readonly current: unknown) {
    super('다른 팀원이 먼저 고쳤어요.');
  }
}

const KEY = 'mirrorstep:server';

export function loadServerConfig(): ServerConfig {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as ServerConfig;
  } catch {
    /* 저장소를 못 쓰는 환경 */
  }
  // 앱을 분석 서버가 직접 내보낸 경우(http://PC주소:8000) 같은 주소를 기본으로
  const sameOrigin = location.protocol === 'http:' || location.protocol === 'https:' ? location.origin : '';
  return { url: sameOrigin, password: '' };
}

export function saveServerConfig(c: ServerConfig) {
  try {
    localStorage.setItem(KEY, JSON.stringify(c));
  } catch {
    /* 무시 */
  }
}

export function normalizeUrl(u: string): string {
  let s = u.trim().replace(/\/+$/, '');
  if (s && !/^https?:\/\//i.test(s)) s = `http://${s}`;
  // 포트를 빼먹으면 기본 8000
  try {
    const url = new URL(s);
    if (!url.port && url.protocol === 'http:' && !/^(localhost|127\.)/.test(url.hostname) && /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)) url.port = '8000';
    return url.origin;
  } catch {
    return s;
  }
}

function headers(c: ServerConfig): Record<string, string> {
  // 헤더에는 한글을 못 넣어 URL 인코딩해서 보낸다 (서버가 풀어서 비교)
  return { 'X-Team-Password': encodeURIComponent(c.password) };
}

export async function call<T>(c: ServerConfig, path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(normalizeUrl(c.url) + path, { ...init, headers: { ...headers(c), ...(init.headers ?? {}) } });
  } catch {
    throw new ServerError(
      location.protocol === 'https:' && normalizeUrl(c.url).startsWith('http:')
        ? '이 화면(https)에서는 http 분석 서버에 연결할 수 없어요. 서버 주소를 브라우저로 직접 열어 그 화면에서 분석하거나, Windows 앱을 쓰세요.'
        : '분석 서버에 연결할 수 없어요. 서버 PC가 켜져 있는지, 같은 와이파이인지, 주소·포트가 맞는지 확인하세요.',
    );
  }
  if (res.status === 401) throw new ServerError('팀 비밀번호가 맞지 않아요.');
  if (res.status === 409) throw new ConflictError(((await res.json()) as { current?: unknown }).current);
  if (!res.ok) {
    let msg = `서버 오류 (${res.status})`;
    try {
      const j = (await res.json()) as { detail?: string };
      if (j.detail) msg = j.detail;
    } catch {
      /* 본문 없음 */
    }
    throw new ServerError(msg);
  }
  return (await res.json()) as T;
}

export async function checkServer(c: ServerConfig): Promise<ServerInfo> {
  const info = await call<ServerInfo & { app?: string }>(c, '/api/health');
  if (info.app !== 'mirrorstep') throw new ServerError('이 주소는 MirrorStep 분석 서버가 아니에요.');
  if (!info.authorized) throw new ServerError('팀 비밀번호가 맞지 않아요.');
  return info;
}

export function upload<T = { id: string; status: string }>(
  c: ServerConfig,
  video: Blob,
  fields: Record<string, string>,
  onProgress: (r: number) => void,
  signal: AbortSignal,
  path = '/api/jobs',
  filename = 'video.mp4',
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', normalizeUrl(c.url) + path);
    for (const [k, v] of Object.entries(headers(c))) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      if (xhr.status === 401) reject(new ServerError('팀 비밀번호가 맞지 않아요.'));
      else if (xhr.status === 413) reject(new ServerError('영상이 너무 커요 (4GB 이하).'));
      else if (xhr.status >= 300) {
        let msg = `서버 오류 (${xhr.status})`;
        try {
          msg = (JSON.parse(xhr.responseText) as { detail?: string }).detail ?? msg;
        } catch {
          /* 무시 */
        }
        reject(new ServerError(msg));
      } else resolve(JSON.parse(xhr.responseText) as T);
    };
    xhr.onerror = () => reject(new ServerError('영상을 올리는 중 연결이 끊겼어요. 같은 와이파이인지 확인하세요.'));
    signal.addEventListener('abort', () => {
      xhr.abort();
      reject(new DOMException('분석을 멈췄어요.', 'AbortError'));
    });
    const form = new FormData();
    form.append('video', video, filename);
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    xhr.send(form);
  });
}

export async function analyzeOnServer(
  c: ServerConfig,
  video: Blob,
  opts: { expectedMembers?: number; stage?: Stage; onProgress: (p: ServerProgress) => void; signal: AbortSignal },
): Promise<ServerResult> {
  const fields: Record<string, string> = {};
  if (opts.expectedMembers) fields.expectedMembers = String(opts.expectedMembers);
  if (opts.stage) fields.stageCorners = JSON.stringify(opts.stage.corners);
  opts.onProgress({ stage: 'uploading', ratio: 0 });
  const job = await upload(c, video, fields, (r) => opts.onProgress({ stage: 'uploading', ratio: r }), opts.signal);
  const cancel = () => void call(c, `/api/jobs/${job.id}`, { method: 'DELETE' }).catch(() => {});
  opts.signal.addEventListener('abort', cancel);
  try {
    for (;;) {
      if (opts.signal.aborted) throw new DOMException('분석을 멈췄어요.', 'AbortError');
      const j = await call<{ status: string; stage: string; progress: number; etaSec: number | null; error: string | null }>(c, `/api/jobs/${job.id}`);
      if (j.status === 'done') break;
      if (j.status === 'error') throw new ServerError(`서버 분석 실패: ${j.error ?? '알 수 없는 오류'}`);
      if (j.status === 'cancelled') throw new DOMException('분석을 멈췄어요.', 'AbortError');
      opts.onProgress({ stage: (j.status === 'queued' ? 'queued' : j.stage) as ServerProgress['stage'], ratio: j.progress, etaSec: j.etaSec });
      await new Promise((r) => setTimeout(r, 1000));
    }
    return await call<ServerResult>(c, `/api/jobs/${job.id}/result`);
  } finally {
    opts.signal.removeEventListener('abort', cancel);
  }
}
