// 프로젝트 고치기 통로: 화면에 열려 있으면 그 화면의 상태로, 아니면 저장소에 바로 쓴다.
// (백그라운드 분석이 끝났을 때 어느 화면에 있든 결과가 반영되게)

import { getProject, putProject } from './core/storage';
import type { ProjectRecord } from './core/types';

type Updater = (fn: (r: ProjectRecord) => ProjectRecord) => void;

const updaters = new Map<string, Updater>();
const getters = new Map<string, () => ProjectRecord | null>();
const listeners = new Set<(id: string) => void>();

export function registerUpdater(id: string, u: Updater, get?: () => ProjectRecord | null): () => void {
  updaters.set(id, u);
  if (get) getters.set(id, get);
  return () => {
    if (updaters.get(id) === u) updaters.delete(id);
    if (get && getters.get(id) === get) getters.delete(id);
  };
}

/** 지금 화면에 열려 있는 최신 상태 (저장소 쓰기를 기다리지 않고) */
export async function readProject(id: string): Promise<ProjectRecord | undefined> {
  return getters.get(id)?.() ?? (await getProject(id));
}

export async function updateProject(id: string, fn: (r: ProjectRecord) => ProjectRecord): Promise<void> {
  const u = updaters.get(id);
  if (u) u(fn);
  else {
    const rec = await getProject(id);
    if (rec) await putProject(fn(rec));
  }
  notifyChanged(id);
}

/** 프로젝트 목록(처음 화면)이 다시 읽도록 알림 */
export function notifyChanged(id: string) {
  listeners.forEach((l) => l(id));
}

export function onProjectChanged(l: (id: string) => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}
