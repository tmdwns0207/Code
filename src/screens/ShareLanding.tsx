// 공유 링크로 들어왔을 때: 바로 곡·세트리스트를 넣고 무엇이 생겼는지 보여 준다.
import { useEffect, useRef, useState } from 'react';
import { go, playSetSong, routes } from '../App';
import { ShareCodeError } from '../core/shareCode';
import { importShareCode, type ImportResult } from '../library';

export function ShareLanding({ code }: { code: string }) {
  const [res, setRes] = useState<ImportResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    importShareCode(code).then(
      (r) => {
        setRes(r);
        // 새로고침해도 다시 넣지 않게 주소에서 코드를 지운다
        history.replaceState(null, '', location.pathname + location.search);
      },
      (e) => setErr(e instanceof ShareCodeError ? e.message : `공유 링크를 열 수 없어요: ${e instanceof Error ? e.message : String(e)}`),
    );
  }, [code]);

  if (err)
    return (
      <div className="page center-msg">
        <h2>공유 링크를 열 수 없어요</h2>
        <p className="muted">{err}</p>
        <button className="btn" onClick={() => go(routes.home)}>
          처음 화면
        </button>
      </div>
    );
  if (!res) return <div className="center-msg">공유받은 곡을 넣는 중…</div>;
  return (
    <div className="page share-landing">
      <div className="card">
        <div className="muted small">공유받았어요</div>
        <h1>{res.setTitle ?? res.titles[0] ?? '곡'}</h1>
        <p className="muted">
          {res.setTitle ? `${res.titles.length}곡 세트리스트` : '곡 1개'}
          {res.updated ? ` · 이미 있던 ${res.updated}곡은 보낸 사람의 구간으로 맞췄어요` : ''}
        </p>
        {res.setTitle && (
          <ol className="set-list">
            {res.titles.map((t, i) => (
              <li key={i}>
                <span className="set-no">{i + 1}</span> {t}
              </li>
            ))}
          </ol>
        )}
        {res.needFile > 0 && <p className="warn small">영상 파일로 만든 곡 {res.needFile}개는 같은 영상 파일을 이 기기에서 골라 연결해야 재생돼요.</p>}
        <div className="row gap wrap">
          <button
            className="btn primary grow"
            onClick={() => (res.setlistId ? playSetSong(res.setlistId, 0) : res.projectIds[0] ? go(routes.play(res.projectIds[0])) : go(routes.home))}
          >
            {res.setlistId ? '처음 곡부터 연습' : '연습하기'}
          </button>
          <button className="btn ghost" onClick={() => go(routes.home)}>
            처음 화면
          </button>
        </div>
      </div>
    </div>
  );
}
