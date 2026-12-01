// 앱 전체의 분석 작업 관리: 화면을 옮겨 다녀도 분석이 계속되고, 끝나면 프로젝트에 결과를 넣는다.
// 분석 위치는 팀 서버가 연결되어 있으면 서버, 아니면 이 기기.

import { useSyncExternalStore } from 'react';
import { applyDetectResult, type DetectResult } from './core/applyResult';
import { fmtTime } from './core/format';
import { getProject, getVideo } from './core/storage';
import type { Stage } from './core/types';
import type { Quality } from './detect/quality';
import { loadServerConfig } from './detect/server';
import { updateProject } from './projectBus';
import type { ProjectRecord } from './core/types';

export type Where = 'device' | 'server';

export interface JobState {
  projectId: string;
  where: Where;
  status: 'running' | 'done' | 'error' | 'cancelled';
  ratio: number;
  label: string;
  error?: string;
  found?: number;
  startedAt: number;
  seconds?: number;
}

const jobs = new Map<string, JobState>();
const aborts = new Map<string, AbortController>();
const listeners = new Set<() => void>();

function set(id: string, s: JobState | null) {
  if (s) jobs.set(id, s);
  else jobs.delete(id);
  listeners.forEach((l) => l());
}

export function getJob(id: string): JobState | undefined {
  return jobs.get(id);
}

export function useAnalysisJob(id: string): JobState | undefined {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => jobs.get(id),
  );
}

/** 서버를 쓸 수 있으면 서버(연결 확인을 한 번이라도 통과한 설정), 아니면 이 기기 */
export function defaultWhere(): Where {
  if (__SINGLE_FILE__) return 'device';
  const c = loadServerConfig();
  return c.url && c.password && c.verified ? 'server' : 'device';
}

export interface StartOptions {
  where?: Where;
  quality?: Quality;
  expectedMembers?: number;
  stage?: Stage;
  /** 팀 프로젝트를 서버에서 다시 분석 (설정을 바꿔서) */
  rerun?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 팀 프로젝트: 영상 올리기(필요하면) → 서버 작업 따라가기 → 결과를 반영하고 팀에 저장 */
async function runTeam(id: string, rec: ProjectRecord, opts: StartOptions, base: JobState, signal: AbortSignal): Promise<number> {
  const team = await import('./team');
  const c = team.teamConfig();
  if (!c) throw new Error('팀 서버가 연결되어 있지 않아요. 처음 화면의 "팀 서버"에서 연결하세요.');
  let pid = rec.remote?.id;
  const stage = opts.stage ?? rec.analysis.stage;
  if (!pid) {
    const blob = await getVideo(id);
    if (!blob) throw new Error('이 기기에 영상이 없어요.');
    const fields: Record<string, string> = {};
    if (opts.expectedMembers) fields.expectedMembers = String(opts.expectedMembers);
    if (stage) fields.stageCorners = JSON.stringify(stage.corners);
    const res = await team.uploadTeam(c, blob, rec.analysis.project.title, fields, (r) => set(id, { ...base, ratio: r * 0.3, label: `팀 서버에 올리는 중 ${Math.round(r * 100)}%` }), signal);
    pid = res.meta.id;
    await updateProject(id, (r) => ({ ...r, remote: { url: c.url, id: pid!, version: 0 }, shareToTeam: false }));
  } else {
    const cur = await team.getTeam(c, pid);
    // 설정을 바꿔 다시 하거나, 결과도 진행 중인 작업도 없을 때만 새로 분석
    if (opts.rerun || (!cur.job && !cur.result)) await team.reanalyzeTeam(c, pid, { expectedMembers: opts.expectedMembers, stageCorners: stage?.corners });
  }
  const STAGE: Record<string, string> = { queued: '서버 차례 기다리는 중', detecting: '서버에서 멤버 찾는 중', linking: '추적 잇는 중', beats: '박자 찾는 중', done: '마무리 중' };
  for (;;) {
    if (signal.aborted) throw new DOMException('멈춤', 'AbortError');
    const p = await team.getTeam(c, pid);
    const j = p.job;
    if (j?.status === 'error') throw new Error(`서버 분석 실패: ${j.error ?? '알 수 없는 오류'}`);
    if (j?.status === 'cancelled') throw new DOMException('멈춤', 'AbortError');
    if (p.result && (!j || j.status === 'done')) {
      await updateProject(id, (r) => team.withServerResult(r, p.result));
      await team.pushTeam(id).catch(() => {});
      return Object.keys(p.result.tracks).length;
    }
    const ratio = 0.3 + 0.7 * (j?.progress ?? 0);
    set(id, { ...base, ratio, label: `${STAGE[j?.status === 'queued' ? 'queued' : (j?.stage ?? 'queued')] ?? j?.stage}${j?.etaSec ? ` · 약 ${fmtTime(j.etaSec)} 남음` : ''}` });
    await sleep(1500);
  }
}

export function cancelAnalysis(id: string) {
  aborts.get(id)?.abort();
}

export function dismissJob(id: string) {
  const j = jobs.get(id);
  if (j && j.status !== 'running') set(id, null);
}

/** 이 기기에서 방금 분석한 검출 기록 (개발용 내보내기). 앱을 다시 열면 사라진다 */
export interface Recording {
  frames: import('./detect/analyze').RecordedFrame[];
  width: number;
  height: number;
  quality: Quality;
  expectedMembers?: number;
  delegate: string;
  seconds: number;
}
const lastRecordings = new Map<string, Recording>();
export const getRecording = (id: string) => lastRecordings.get(id);

export async function startAnalysis(id: string, opts: StartOptions = {}): Promise<void> {
  if (jobs.get(id)?.status === 'running') return;
  const where = opts.where ?? defaultWhere();
  const ctrl = new AbortController();
  aborts.set(id, ctrl);
  const base: JobState = { projectId: id, where, status: 'running', ratio: 0, label: '준비 중', startedAt: Date.now() };
  set(id, base);
  let url: string | null = null;
  try {
    const rec = await getProject(id);
    if (!rec) throw new Error('프로젝트를 찾을 수 없어요.');
    // 팀 프로젝트(또는 팀에 올리기로 한 것)는 서버에서 분석해 팀 전체가 같은 결과를 쓴다
    if ((rec.remote || rec.shareToTeam) && where === 'server') {
      const found = await runTeam(id, rec, opts, base, ctrl.signal);
      set(id, { ...base, status: 'done', ratio: 1, label: '완료', found, seconds: (Date.now() - base.startedAt) / 1000 });
      return;
    }
    let blob = await getVideo(id);
    if (!blob && rec.remote) {
      // 팀 영상을 이 기기에서 분석하려면 받아 온다
      const team = await import('./team');
      const c = team.teamConfig();
      if (c) {
        set(id, { ...base, label: '팀 영상 받는 중' });
        blob = await (await fetch(await team.teamVideoUrl(c, rec.remote.id))).blob();
      }
    }
    if (!blob) throw new Error('이 기기에 영상이 없어요. 영상을 다시 연결하세요.');
    const stage = opts.stage ?? rec.analysis.stage;
    let res: DetectResult;
    let seconds = 0;
    if (where === 'server') {
      const { analyzeOnServer } = await import('./detect/server');
      const STAGE: Record<string, string> = { uploading: '영상 올리는 중', queued: '서버 차례 기다리는 중', detecting: '서버에서 멤버 찾는 중', linking: '추적 잇는 중', beats: '박자 찾는 중', done: '마무리 중' };
      const r = await analyzeOnServer(loadServerConfig(), blob, {
        expectedMembers: opts.expectedMembers,
        stage,
        signal: ctrl.signal,
        onProgress: (p) => set(id, { ...base, ratio: p.ratio, label: `${STAGE[p.stage] ?? p.stage}${p.etaSec ? ` · 약 ${fmtTime(p.etaSec)} 남음` : ''}` }),
      });
      res = { data: r.tracks, sampleRate: r.sampleRate, width: r.width, height: r.height, beats: r.beats, parts: r.parts, excluded: r.excluded, estimatedMembers: r.members };
      seconds = (Date.now() - base.startedAt) / 1000;
    } else {
      // 분석 코드(검출 모델 포함)는 필요할 때만 불러온다
      const { analyzeVideo } = await import('./detect/analyze');
      url = URL.createObjectURL(blob);
      const r = await analyzeVideo(url, {
        quality: opts.quality ?? 'accurate',
        expectedMembers: opts.expectedMembers,
        stage,
        signal: ctrl.signal,
        onProgress: (p) =>
          set(id, {
            ...base,
            ratio: p.ratio,
            label:
              p.stage === 'loading'
                ? '검출 모델 준비 중'
                : p.stage === 'linking'
                  ? '추적 잇는 중'
                  : `멤버 찾는 중${p.people !== undefined ? ` · 화면에 ${p.people}명` : ''}${p.etaSec !== undefined ? ` · 약 ${fmtTime(p.etaSec)} 남음` : ''}`,
          }),
      });
      res = r;
      seconds = r.seconds;
      lastRecordings.set(id, { frames: r.frames, width: r.width, height: r.height, quality: opts.quality ?? 'accurate', expectedMembers: opts.expectedMembers, delegate: r.delegate, seconds: r.seconds });
    }
    await updateProject(id, (r) => applyDetectResult(r, res, opts.expectedMembers));
    if (rec.remote) {
      const team = await import('./team');
      await team.pushTeam(id).catch(() => {});
    }
    set(id, { ...base, status: 'done', ratio: 1, label: '완료', found: Object.keys(res.data).length, seconds });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') set(id, { ...base, status: 'cancelled', label: '멈춤' });
    else set(id, { ...base, status: 'error', label: '실패', error: e instanceof Error ? e.message : String(e) });
  } finally {
    aborts.delete(id);
    if (url) URL.revokeObjectURL(url);
  }
}
