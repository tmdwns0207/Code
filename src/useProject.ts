import { useCallback, useEffect, useRef, useState } from 'react';
import { getProject, getVideo, putProject, putVideo } from './core/storage';
import type { ProjectRecord } from './core/types';
import { notifyChanged, registerUpdater } from './projectBus';

export type LoadState = { status: 'loading' } | { status: 'missing' } | { status: 'error'; message: string } | { status: 'ready'; record: ProjectRecord };

export interface TeamSync {
  /** 다른 팀원이 먼저 고친 내용 (최신 불러오기 / 내 것으로 덮어쓰기를 고르게) */
  conflict: unknown | null;
  saving: boolean;
  /** 팀 서버에 못 붙어 영상을 못 연 경우 */
  videoError: string | null;
}

/** 프로젝트를 IndexedDB에서 읽고, 고칠 때마다 잠시 후 저장한다. 팀 프로젝트면 팀 서버와 맞춘다. */
export function useProject(id: string) {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [sync, setSync] = useState<TeamSync>({ conflict: null, saving: false, videoError: null });
  const saveTimer = useRef<number | undefined>(undefined);
  const pushTimer = useRef<number | undefined>(undefined);
  const latest = useRef<ProjectRecord | null>(null);
  const syncedSong = useRef<unknown>(null);

  useEffect(() => {
    let cancelled = false;
    let url: string | null = null;
    setState({ status: 'loading' });
    setSync({ conflict: null, saving: false, videoError: null });
    (async () => {
      try {
        const rec = await getProject(id);
        if (cancelled) return;
        if (!rec) {
          setState({ status: 'missing' });
          return;
        }
        latest.current = rec;
        syncedSong.current = rec.song;
        if (rec.hasVideo) {
          const blob = await getVideo(id);
          if (blob && !cancelled) {
            url = URL.createObjectURL(blob);
            setVideoUrl(url);
          }
        } else if (rec.song.project.video.file && !cancelled) {
          // 관리자가 사이트에 올린 영상 파일: 사이트에서 바로 재생
          const { siteUrl } = await import('./siteLibrary');
          setVideoUrl(siteUrl(rec.song.project.video.file));
        }
        if (!cancelled) setState({ status: 'ready', record: rec });
        if (rec.remote) void refreshFromTeam(rec, !rec.hasVideo);
      } catch (e) {
        if (!cancelled) setState({ status: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    })();

    // 팀 프로젝트: 영상 주소 받기(기기에 없을 때), 서버가 더 새 버전이면 공유 내용 받기
    async function refreshFromTeam(rec: ProjectRecord, needVideo: boolean) {
      const team = await import('./team');
      const c = team.teamConfig();
      if (!c || !rec.remote) {
        if (needVideo) setSync((s) => ({ ...s, videoError: '팀 서버가 연결되어 있지 않아 영상을 열 수 없어요. 처음 화면의 "팀 서버"에서 연결하세요.' }));
        return;
      }
      try {
        if (needVideo) {
          const v = await team.teamVideoUrl(c, rec.remote.id);
          if (!cancelled) setVideoUrl(v);
        }
        const p = await team.getTeam(c, rec.remote.id);
        if (cancelled) return;
        const cur = latest.current;
        if (cur?.remote && p.version > cur.remote.version) {
          updateRef.current?.((r) => {
            const next = team.adoptServer(r, p);
            syncedSong.current = next.song;
            return next;
          });
        }
      } catch (e) {
        if (needVideo && !cancelled)
          setSync((s) => ({ ...s, videoError: `${e instanceof Error ? e.message : String(e)} 이 기기에 저장한 영상만 서버 없이 볼 수 있어요.` }));
      }
    }

    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
      setVideoUrl(null);
    };
  }, [id]);

  const pushNow = useCallback(async (force = false) => {
    const rec = latest.current;
    if (!rec?.remote) return;
    const team = await import('./team');
    setSync((s) => ({ ...s, saving: true }));
    // 보내는 내용을 먼저 "맞춘 것"으로 표시 (저장 뒤 버전 번호만 바뀌는 고침이 또 저장을 부르지 않게)
    const prevSynced = syncedSong.current;
    syncedSong.current = rec.song;
    try {
      await putProject(rec);
      await team.pushTeam(rec.id, force);
      setSync((s) => ({ ...s, saving: false, conflict: null }));
    } catch (e) {
      syncedSong.current = prevSynced;
      if (e instanceof team.ConflictError) setSync((s) => ({ ...s, saving: false, conflict: e.current }));
      else setSync((s) => ({ ...s, saving: false })); // 연결이 안 되면 다음에 고칠 때 다시 시도
    }
  }, []);

  const flush = useCallback(() => {
    window.clearTimeout(saveTimer.current);
    if (latest.current) void putProject(latest.current);
    if (pushTimer.current !== undefined) {
      window.clearTimeout(pushTimer.current);
      pushTimer.current = undefined;
      void pushNow();
    }
  }, [pushNow]);

  useEffect(() => () => flush(), [flush]);

  const update = useCallback(
    (fn: (r: ProjectRecord) => ProjectRecord) => {
      setState((prev) => {
        if (prev.status !== 'ready') return prev;
        const next = fn(prev.record);
        latest.current = next;
        window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => {
          void putProject(next).then(() => notifyChanged(next.id));
        }, 300);
        // 공유 내용(제목·구간)이 바뀌었으면 잠시 뒤 팀 서버에도 저장
        if (next.remote && next.song !== syncedSong.current) {
          window.clearTimeout(pushTimer.current);
          pushTimer.current = window.setTimeout(() => {
            pushTimer.current = undefined;
            void pushNow();
          }, 1500);
        }
        return { status: 'ready', record: next };
      });
    },
    [pushNow],
  );
  const updateRef = useRef(update);
  updateRef.current = update;

  // 다른 곳(팀에 올리기 등)에서 고친 내용이 열린 화면의 상태로 바로 들어오게
  useEffect(() => registerUpdater(id, update, () => latest.current), [id, update]);

  /** 충돌 해결: 서버 최신으로 바꾸기 */
  const takeServer = useCallback(async () => {
    const team = await import('./team');
    const cur = sync.conflict as Parameters<typeof team.adoptServer>[1] | null;
    if (!cur) return;
    update((r) => {
      const next = team.adoptServer(r, cur);
      syncedSong.current = next.song;
      return next;
    });
    setSync((s) => ({ ...s, conflict: null }));
  }, [sync.conflict, update]);

  /** 충돌 해결: 내 것으로 덮어쓰기 */
  const keepMine = useCallback(() => pushNow(true), [pushNow]);

  /** 저장된 영상이 없을 때 영상 파일을 연결 */
  const attachVideo = useCallback(
    async (file: File) => {
      await putVideo(id, file);
      setVideoUrl((old) => {
        if (old?.startsWith('blob:')) URL.revokeObjectURL(old);
        return URL.createObjectURL(file);
      });
      setSync((s) => ({ ...s, videoError: null }));
      update((r) => ({ ...r, hasVideo: true }));
    },
    [id, update],
  );

  return { state, videoUrl, update, attachVideo, flush, sync, takeServer, keepMine };
}
