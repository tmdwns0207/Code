import { useEffect, useState } from 'react';
import { Home } from './screens/Home';
import { PlayerScreen } from './screens/Player';
import { SetupScreen } from './screens/Setup';
import { useProject } from './useProject';

type Route = { name: 'home' } | { name: 'setup'; id: string } | { name: 'play'; id: string };

// 주소 형식: #setup-<프로젝트ID>, #play-<프로젝트ID>, 비어 있으면 처음 화면
// (웹 링크에서는 '#' 뒤에 영문·숫자·하이픈만 쓸 수 있어 이 형식을 쓴다)
function parseHash(): Route {
  const h = window.location.hash.replace(/^#/, '');
  const m = h.match(/^(setup|play)-([A-Za-z0-9-]+)$/);
  if (m) return { name: m[1] as 'setup' | 'play', id: m[2] };
  return { name: 'home' };
}

export const routes = {
  home: '',
  setup: (id: string) => `setup-${id}`,
  play: (id: string) => `play-${id}`,
};

export function go(hash: string) {
  window.location.hash = hash;
}

export function App() {
  const [route, setRoute] = useState<Route>(parseHash);
  useEffect(() => {
    const on = () => setRoute(parseHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  if (route.name === 'home') return <Home />;
  return <ProjectRoute key={route.id} id={route.id} screen={route.name} />;
}

function ProjectRoute({ id, screen }: { id: string; screen: 'setup' | 'play' }) {
  const p = useProject(id);
  if (p.state.status === 'loading') return <div className="center-msg">불러오는 중…</div>;
  if (p.state.status === 'missing')
    return (
      <div className="center-msg">
        <p>프로젝트를 찾을 수 없어요. 이 기기에 저장된 프로젝트만 열 수 있어요.</p>
        <button className="btn" onClick={() => go(routes.home)}>
          처음으로
        </button>
      </div>
    );
  if (p.state.status === 'error') return <div className="center-msg">저장소를 열 수 없어요: {p.state.message}</div>;
  const record = p.state.record;
  const conflict = p.sync.conflict && (
    <div className="conflict-bar" role="alert">
      <span className="grow">다른 팀원이 먼저 이름·파트를 고쳤어요. 어느 쪽으로 맞출까요?</span>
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
      {screen === 'setup' ? (
        <SetupScreen record={record} update={p.update} videoUrl={p.videoUrl} />
      ) : (
        <PlayerScreen record={record} update={p.update} videoUrl={p.videoUrl} attachVideo={p.attachVideo} videoError={p.sync.videoError} />
      )}
    </>
  );
}
