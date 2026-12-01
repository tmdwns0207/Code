// 폰 리모컨 화면: 팀 서버를 거쳐 연습 화면(PC)을 조작한다.
import { useEffect, useRef, useState } from 'react';
import { go, routes } from '../App';
import { fmtTime } from '../core/format';
import { readRemote, sendRemote, type RemoteCommand, type RemoteState } from '../player/remote';

export function RemoteScreen({ code: initial }: { code?: string }) {
  const [code, setCode] = useState(initial ?? '');
  const [joined, setJoined] = useState<string | null>(initial && /^\d{6}$/.test(initial) ? initial : null);
  const [state, setState] = useState<RemoteState | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [lastAt, setLastAt] = useState(0);
  const failRef = useRef(0);

  useEffect(() => {
    if (!joined) return;
    let alive = true;
    const poll = async () => {
      try {
        const s = await readRemote(joined);
        if (!alive) return;
        failRef.current = 0;
        setState(s);
        setErr(s ? null : '연습 화면이 아직 연결되지 않았어요.');
        setLastAt(Date.now());
      } catch (e) {
        if (!alive) return;
        failRef.current++;
        if (failRef.current >= 3) setErr(e instanceof Error ? e.message : String(e));
      }
    };
    void poll();
    const iv = window.setInterval(() => void poll(), 1000);
    return () => {
      alive = false;
      window.clearInterval(iv);
    };
  }, [joined]);

  const send = (cmd: RemoteCommand) => {
    if (!joined) return;
    navigator.vibrate?.(15);
    sendRemote(joined, cmd).then(
      () => setErr(null),
      (e) => setErr(e instanceof Error ? e.message : String(e)),
    );
  };

  if (!joined)
    return (
      <div className="page remote-join">
        <h1>폰 리모컨</h1>
        <p className="muted">연습 화면(PC)의 "폰 리모컨"에 나온 6자리 코드를 넣으세요.</p>
        <form
          className="row gap"
          onSubmit={(e) => {
            e.preventDefault();
            if (/^\d{6}$/.test(code)) {
              setJoined(code);
              go(`remote-${code}`);
            } else setErr('6자리 숫자를 넣어주세요.');
          }}
        >
          <input className="input grow remote-input" inputMode="numeric" maxLength={6} placeholder="000000" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
          <button className="btn primary" type="submit">
            연결
          </button>
        </form>
        {err && <p className="error">{err}</p>}
        <button className="btn ghost" onClick={() => go(routes.home)}>
          처음 화면
        </button>
      </div>
    );

  const s = state;
  return (
    <div className="page remote-pad">
      <header className="row gap">
        <div className="grow">
          <div className="strong ellipsis">{s?.title ?? '연결 중…'}</div>
          <div className="muted small">
            {s ? `${fmtTime(s.t)} / ${fmtTime(s.duration)} · ${s.rate}x${s.mirror ? ' · 거울' : ''}${s.set ? ` · 세트 ${s.set}` : ''}` : `코드 ${joined}`}
          </div>
        </div>
        <button
          className="btn small ghost"
          onClick={() => {
            setJoined(null);
            setState(null);
            go('remote');
          }}
        >
          끊기
        </button>
      </header>
      {err && <p className="error small">{err}</p>}
      {s?.loopOn && <div className="remote-loop">반복 중 · {s.loopLabel}</div>}
      {s && s.current >= 0 && <div className="remote-now">{s.sections[s.current]}</div>}

      <button className="remote-big" onClick={() => send({ c: 'toggle' })} disabled={!s}>
        {s?.playing ? '❚❚ 정지' : '▶ 재생'}
      </button>
      <div className="remote-grid">
        <button onClick={() => send({ c: 'prevSection' })}>⏮ 이전 구간</button>
        <button onClick={() => send({ c: 'nextSection' })}>다음 구간 ⏭</button>
        <button onClick={() => send({ c: 'nudge', sec: -10 })}>−10초</button>
        <button onClick={() => send({ c: 'nudge', sec: 10 })}>+10초</button>
        <button onClick={() => send({ c: 'nudge', sec: -5 })}>−5초</button>
        <button onClick={() => send({ c: 'nudge', sec: 5 })}>+5초</button>
        <button className={s?.loopOn ? 'on' : ''} onClick={() => send(s?.loopOn ? { c: 'loopOff' } : { c: 'loopCurrent' })}>
          {s?.loopOn ? '반복 끄기' : '지금 구간 반복'}
        </button>
        <button className={s?.mirror ? 'on' : ''} onClick={() => send({ c: 'mirror' })}>
          거울
        </button>
        <button onClick={() => send({ c: 'slower' })}>느리게</button>
        <button onClick={() => send({ c: 'faster' })}>빠르게</button>
      </div>
      {s && s.sections.length > 0 && (
        <>
          <div className="label">구간 (길게 누르면 반복)</div>
          <div className="sec-chips">
            {s.sections.map((n, i) => (
              <LongButton key={`${n}-${i}`} className={`sec-chip${i === s.current ? ' on' : ''}`} onTap={() => send({ c: 'section', i })} onLong={() => send({ c: 'loopSection', i })}>
                <span className="sec-no">{i + 1}</span>
                {n}
              </LongButton>
            ))}
          </div>
        </>
      )}
      <p className="muted tiny">{lastAt ? '연결됨' : ''}</p>
    </div>
  );
}

function LongButton({ onTap, onLong, className, children }: { onTap: () => void; onLong: () => void; className?: string; children: React.ReactNode }) {
  const st = useRef<{ timer: number; fired: boolean } | null>(null);
  return (
    <button
      className={className}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={() => {
        const x = { timer: 0, fired: false };
        x.timer = window.setTimeout(() => {
          x.fired = true;
          onLong();
        }, 500);
        st.current = x;
      }}
      onPointerUp={() => {
        const x = st.current;
        st.current = null;
        if (!x) return;
        window.clearTimeout(x.timer);
        if (!x.fired) onTap();
      }}
      onPointerLeave={() => {
        if (st.current) window.clearTimeout(st.current.timer);
        st.current = null;
      }}
    >
      {children}
    </button>
  );
}
