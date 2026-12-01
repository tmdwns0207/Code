import { useEffect, useState } from 'react';
import { Home } from './screens/Home';
import { PlayerScreen } from './screens/Player';
import { RemoteScreen } from './screens/Remote';
import { ShareLanding } from './screens/ShareLanding';
import { useProject } from './useProject';
import type { Setlist } from './core/types';

type Route = { name: 'home' } | { name: 'play'; id: string } | { name: 'set'; setId: string; index: number } | { name: 'remote'; code?: string } | { name: 'share'; code: string };

// 주소 형식: #play-<곡ID>, #set-<세트ID>-<번호>, #remote(-<코드>), 비어 있으면 처음 화면
// (웹 링크에서는 '#' 뒤에 영문·숫자·하이픈만 쓸 수 있어 이 형식을 쓴다)
function parseHash(): Route {
  const h = window.location.hash.replace(/^#/, '');
  // 공유 링크: #share=MS1.…
  const sh = h.match(/^share=(MS[01]\.[A-Za-z0-9_-]+)$/);
  if (sh) return { name: 'share', code: sh[1] };
  // 예전 주소(#setup-…)는 연습 화면으로
  const m = h.match(/^(?:setup|play)-([A-Za-z0-9-]+)$/);
  if (m) return { name: 'play', id: m[1] };
  const rm = h.match(/^remote(?:-(\d{6}))?$/);
  if (rm) return { name: 'remote', code: rm[1] };
  const sm = h.match(/^set-([A-Za-z0-9-]+)-(\d+)$/);
  if (sm) return { name: 'set', setId: sm[1], index: Number(sm[2]) };
  return { name: 'home' };
}

export const routes = {
  home: '',
  remote: 'remote',
  play: (id: string) => `play-${id}`,
  /** 세트리스트의 i번째 곡 (0부터) */
  set: (setId: string, i: number) => `set-${setId}-${i}`,
};

export function go(hash: string) {
  window.location.hash = hash;
}

const AUTO_KEY = 'mirrorstep:set-auto';
/** 세트리스트 곡으로 이동하면서 처음부터 바로 재생하게 표시 */
export function playSetSong(setId: string, i: number) {
  try {
    sessionStorage.setItem(AUTO_KEY, `${setId}-${i}`);
  } catch {
    /* 저장 불가 환경 */
  }
  go(routes.set(setId, i));
}
/** 이 곡을 자동 재생해야 하는지 (한 번만) */
export function takeSetAuto(setId: string, i: number): boolean {
  try {
    if (sessionStorage.getItem(AUTO_KEY) !== `${setId}-${i}`) return false;
    sessionStorage.removeItem(AUTO_KEY);
    return true;
  } catch {
    return false;
  }
}

export function App() {
  const [route, setRoute] = useState<Route>(parseHash);
  useEffect(() => {
    const on = () => setRoute(parseHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  if (route.name === 'home') return <Home />;
  if (route.name === 'share') return <ShareLanding key={route.code} code={route.code} />;
  if (route.name === 'remote') return <RemoteScreen key={route.code ?? ''} code={route.code} />;
  if (route.name === 'set') return <SetRoute key={`${route.setId}-${route.index}`} setId={route.setId} index={route.index} />;
  return <ProjectRoute key={route.id} id={route.id} />;
}

/** 세트리스트 이어 재생: i번째 곡을 연습 화면으로 열고, 앞뒤 곡 정보를 넘긴다 */
function SetRoute({ setId, index }: { setId: string; index: number }) {
  const [ctx, setCtx] = useState<SetContext | null | 'missing'>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const { getSetlist, getProject } = await import('./core/storage');
      const sl = await getSetlist(setId);
      if (!sl) return alive && setCtx('missing');
      const recs = await Promise.all(sl.items.map((id) => getProject(id)));
      const songs = sl.items.flatMap((id, i) => (recs[i] ? [{ id, title: recs[i]!.song.project.title }] : []));
      if (!alive) return;
      if (!songs.length) return setCtx('missing');
      setCtx({ setlist: sl, songs, index: Math.min(index, songs.length - 1) });
    })();
    return () => {
      alive = false;
    };
  }, [setId, index]);
  if (ctx === null) return <div className="center-msg">불러오는 중…</div>;
  if (ctx === 'missing')
    return (
      <div className="center-msg">
        <p>세트리스트를 찾을 수 없거나 곡이 없어요.</p>
        <button className="btn" onClick={() => go(routes.home)}>
          처음으로
        </button>
      </div>
    );
  const song = ctx.songs[ctx.index];
  return <ProjectRoute key={song.id} id={song.id} setCtx={ctx} />;
}

export interface SetContext {
  setlist: Setlist;
  songs: { id: string; title: string }[];
  index: number;
}

function ProjectRoute({ id, setCtx }: { id: string; setCtx?: SetContext }) {
  const p = useProject(id);
  if (p.state.status === 'loading') return <div className="center-msg">불러오는 중…</div>;
  if (p.state.status === 'missing')
    return (
      <div className="center-msg">
        <p>곡을 찾을 수 없어요. 이 기기에 저장된 곡만 열 수 있어요.</p>
        <button className="btn" onClick={() => go(routes.home)}>
          처음으로
        </button>
      </div>
    );
  if (p.state.status === 'error') return <div className="center-msg">저장소를 열 수 없어요: {p.state.message}</div>;
  const record = p.state.record;
  const conflict = p.sync.conflict && (
    <div className="conflict-bar" role="alert">
      <span className="grow">다른 팀원이 먼저 구간·제목을 고쳤어요. 어느 쪽으로 맞출까요?</span>
      <button className="btn small primary" onClick={() => void p.takeServer()}>
        팀원 것 불러오기
      </button>
      <button className="btn small ghost" onClick={() => void p.keepMine()}>
        내 것으로 덮어쓰기
      </button>
    </div>
  );
  return (
    <>
      {conflict}
      <PlayerScreen record={record} update={p.update} videoUrl={p.videoUrl} attachVideo={p.attachVideo} videoError={p.sync.videoError} setCtx={setCtx} />
    </>
  );
}
