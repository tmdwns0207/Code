import { useCallback, useEffect, useRef, useState } from 'react';
import { createDemoAnalysis, DEMO_ID } from './core/demo';
import { getProject, getVideo, putProject, putVideo } from './core/storage';
import type { ProjectRecord } from './core/types';

export function newDemoRecord(): ProjectRecord {
  return {
    id: DEMO_ID,
    analysis: createDemoAnalysis(),
    isDemo: true,
    hasVideo: false,
    myTrackId: 1,
    dismissedSwaps: [],
    analyzed: true,
    updatedAt: Date.now(),
  };
}

export type LoadState = { status: 'loading' } | { status: 'missing' } | { status: 'error'; message: string } | { status: 'ready'; record: ProjectRecord };

/** 프로젝트를 IndexedDB에서 읽고, 고칠 때마다 잠시 후 저장한다 */
export function useProject(id: string) {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const saveTimer = useRef<number | undefined>(undefined);
  const latest = useRef<ProjectRecord | null>(null);

  useEffect(() => {
    let cancelled = false;
    let url: string | null = null;
    setState({ status: 'loading' });
    (async () => {
      try {
        let rec = await getProject(id);
        if (!rec && id === DEMO_ID) {
          rec = newDemoRecord();
          await putProject(rec);
        }
        if (cancelled) return;
        if (!rec) {
          setState({ status: 'missing' });
          return;
        }
        latest.current = rec;
        if (!rec.isDemo && rec.hasVideo) {
          const blob = await getVideo(id);
          if (blob && !cancelled) {
            url = URL.createObjectURL(blob);
            setVideoUrl(url);
          }
        }
        if (!cancelled) setState({ status: 'ready', record: rec });
      } catch (e) {
        if (!cancelled) setState({ status: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
      setVideoUrl(null);
    };
  }, [id]);

  const flush = useCallback(() => {
    window.clearTimeout(saveTimer.current);
    if (latest.current) void putProject(latest.current);
  }, []);

  useEffect(() => () => flush(), [flush]);

  const update = useCallback((fn: (r: ProjectRecord) => ProjectRecord) => {
    setState((prev) => {
      if (prev.status !== 'ready') return prev;
      const next = fn(prev.record);
      latest.current = next;
      window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => void putProject(next), 300);
      return { status: 'ready', record: next };
    });
  }, []);

  /** 저장된 영상이 없을 때(분석 JSON만 불러온 경우) 영상 파일을 연결 */
  const attachVideo = useCallback(
    async (file: File) => {
      await putVideo(id, file);
      setVideoUrl((old) => {
        if (old) URL.revokeObjectURL(old);
        return URL.createObjectURL(file);
      });
      update((r) => ({ ...r, hasVideo: true }));
    },
    [id, update],
  );

  return { state, videoUrl, update, attachVideo, flush };
}
