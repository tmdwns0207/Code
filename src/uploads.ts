// 팀에 올리기 진행 상황: 어느 화면에서든 같은 진행률을 보이게 한 곳에서 관리한다.
import { useSyncExternalStore } from 'react';

export interface UploadState {
  status: 'running' | 'done' | 'error';
  ratio: number;
  error?: string;
}

const jobs = new Map<string, UploadState>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function useUpload(id: string): UploadState | undefined {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => jobs.get(id),
  );
}

/** 이 기기 곡을 팀 서버에 올린다 (이미 올리는 중이면 무시) */
export async function shareToTeam(id: string): Promise<void> {
  if (jobs.get(id)?.status === 'running') return;
  jobs.set(id, { status: 'running', ratio: 0 });
  emit();
  try {
    const { shareExisting } = await import('./team');
    await shareExisting(
      id,
      (r) => {
        jobs.set(id, { status: 'running', ratio: r });
        emit();
      },
      new AbortController().signal,
    );
    jobs.set(id, { status: 'done', ratio: 1 });
  } catch (e) {
    jobs.set(id, { status: 'error', ratio: 0, error: e instanceof Error ? e.message : String(e) });
  }
  emit();
}
