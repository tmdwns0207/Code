// 폰 리모컨 연결: 팀 서버에 방을 만들고, 폰에서 열 주소와 코드를 보여 준다.
import { useEffect, useState } from 'react';
import { RemoteHost, type RemoteCommand } from '../player/remote';
import { teamConfig } from '../team';

export function RemoteDialog({
  host,
  onOpen,
  onCommand,
  onLost,
  onStop,
  onClose,
}: {
  host: RemoteHost | null;
  onOpen: (h: RemoteHost) => void;
  onCommand: (c: RemoteCommand) => void;
  onLost: (msg: string) => void;
  onStop: () => void;
  onClose: () => void;
}) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (host || busy) return;
    const c = teamConfig();
    if (!c) {
      setErr('팀 서버가 연결되어 있어야 폰을 리모컨으로 쓸 수 있어요. 처음 화면의 "팀 서버"에서 연결하세요.');
      return;
    }
    setBusy(true);
    RemoteHost.open(c, onCommand, onLost)
      .then(onOpen, (e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
    // 한 번만 연다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="help-overlay" role="dialog" aria-label="폰 리모컨" onClick={onClose}>
      <div className="card remote-card" onClick={(e) => e.stopPropagation()}>
        <h2>폰을 리모컨으로</h2>
        {err && <p className="error">{err}</p>}
        {!err && !host && <p className="muted">연결 준비 중…</p>}
        {host && (
          <>
            <p className="muted small">폰(같은 와이파이)에서 아래 주소를 열거나, 팀 서버 주소를 연 뒤 처음 화면의 "폰 리모컨"에 코드를 넣으세요.</p>
            <div className="remote-code" aria-label="리모컨 코드">
              {host.room.code}
            </div>
            <a className="remote-url" href={host.phoneUrl()} target="_blank" rel="noreferrer">
              {host.phoneUrl()}
            </a>
            <p className="muted tiny">재생·정지, 5·10초 이동, 구간 이동·반복, 속도, 거울을 폰에서 조작할 수 있어요. 이 화면을 닫아도 연결은 유지돼요.</p>
          </>
        )}
        <div className="row gap">
          {host && (
            <button className="btn ghost" onClick={onStop}>
              연결 끊기
            </button>
          )}
          <button className="btn primary grow" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
