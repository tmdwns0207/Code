// 리모컨: 블루투스 리모컨·이어폰 버튼·발표용 클리커(키 입력과 미디어 키),
// 그리고 팀 서버를 거쳐 폰을 리모컨으로 쓰기. 모든 조작은 같은 명령으로 바꿔 엔진에 보낸다.

import { call, loadServerConfig, normalizeUrl, type ServerConfig } from '../serverApi';
import type { PlayerEngine } from './engine';

export type RemoteCommand =
  | { c: 'toggle' | 'play' | 'pause' | 'mirror' | 'slower' | 'faster' | 'prevSection' | 'nextSection' | 'loopCurrent' | 'loopOff' }
  | { c: 'nudge'; sec: number }
  | { c: 'section'; i: number }
  | { c: 'loopSection'; i: number };

export function runCommand(e: PlayerEngine, cmd: RemoteCommand, currentSection: () => number) {
  switch (cmd.c) {
    case 'toggle':
      return void e.togglePlay();
    case 'play':
      return e.play();
    case 'pause':
      return e.pause();
    case 'mirror':
      return e.toggleMirror();
    case 'slower':
      return e.rateStep(-1);
    case 'faster':
      return e.rateStep(1);
    case 'prevSection':
      return e.jumpSection(-1);
    case 'nextSection':
      return e.jumpSection(1);
    case 'nudge':
      return e.nudge(Math.max(-60, Math.min(60, Number(cmd.sec) || 0)));
    case 'section':
      return e.gotoSection(cmd.i);
    case 'loopSection':
      return e.loopSection(cmd.i);
    case 'loopCurrent': {
      const i = currentSection();
      if (i >= 0) e.loopSection(i);
      else e.toast('지금 위치에 구간이 없어요. 구간 나누기에서 먼저 구간을 만들어 주세요.');
      return;
    }
    case 'loopOff':
      return e.stopLoop();
  }
}

/**
 * 블루투스 리모컨·클리커가 보내는 키 → 명령.
 * - 미디어 키(이어폰·리모컨): 재생/정지, 다음·이전 곡 = 다음·이전 구간
 * - 발표용 클리커: Page Down/Up = 다음·이전 구간, B·. (화면 가리기 버튼) = 재생/정지
 */
export function keyToCommand(e: KeyboardEvent): RemoteCommand | null {
  switch (e.key) {
    case 'MediaPlayPause':
      return { c: 'toggle' };
    case 'MediaPlay':
      return { c: 'play' };
    case 'MediaPause':
    case 'MediaStop':
      return { c: 'pause' };
    case 'MediaTrackNext':
    case 'PageDown':
      return { c: 'nextSection' };
    case 'MediaTrackPrevious':
    case 'PageUp':
      return { c: 'prevSection' };
    case 'MediaFastForward':
      return { c: 'nudge', sec: 5 };
    case 'MediaRewind':
      return { c: 'nudge', sec: -5 };
    case 'b':
    case 'B':
      return { c: 'toggle' };
  }
  return null;
}

/**
 * 운영체제 미디어 조작(이어폰 버튼, 잠금 화면, 블루투스 리모컨)을 이 화면에 연결한다.
 * 영상 파일 재생에서 가장 잘 된다. 유튜브는 유튜브 플레이어가 미디어 키를 먼저 가져갈 수 있다.
 */
export function bindMediaSession(title: string, send: (c: RemoteCommand) => void): () => void {
  const ms = navigator.mediaSession;
  if (!ms) return () => {};
  try {
    ms.metadata = new MediaMetadata({ title, artist: 'MirrorStep' });
  } catch {
    /* 지원 안 함 */
  }
  const handlers: [MediaSessionAction, RemoteCommand][] = [
    ['play', { c: 'play' }],
    ['pause', { c: 'pause' }],
    ['stop', { c: 'pause' }],
    ['previoustrack', { c: 'prevSection' }],
    ['nexttrack', { c: 'nextSection' }],
    ['seekbackward', { c: 'nudge', sec: -5 }],
    ['seekforward', { c: 'nudge', sec: 5 }],
  ];
  for (const [a, cmd] of handlers) {
    try {
      ms.setActionHandler(a, () => send(cmd));
    } catch {
      /* 이 브라우저가 모르는 동작 */
    }
  }
  return () => {
    for (const [a] of handlers) {
      try {
        ms.setActionHandler(a, null);
      } catch {
        /* 무시 */
      }
    }
  };
}

// ───── 폰 리모컨 (팀 서버 중계) ─────

/** 리모컨 화면에 보여 줄 연습 화면 상태 */
export interface RemoteState {
  title: string;
  t: number;
  duration: number;
  playing: boolean;
  rate: number;
  mirror: boolean;
  loopOn: boolean;
  loopLabel: string;
  sections: string[];
  current: number;
  /** 세트리스트 곡이면 "2/6" */
  set?: string;
}

export interface Room {
  code: string;
  token: string;
}


/** 연습 화면(PC) 쪽: 방을 만들고 폰이 보낸 명령을 받으며, 지금 상태를 올린다 */
export class RemoteHost {
  private stopped = false;
  private after = 0;
  private lastState = '';
  private constructor(
    private readonly c: ServerConfig,
    readonly room: Room,
    private readonly onCommand: (cmd: RemoteCommand) => void,
    private readonly onLost: (msg: string) => void,
  ) {
    void this.loop();
  }

  static async open(c: ServerConfig, onCommand: (cmd: RemoteCommand) => void, onLost: (msg: string) => void): Promise<RemoteHost> {
    const room = await call<Room>(c, '/api/remote', { method: 'POST' });
    return new RemoteHost(c, room, onCommand, onLost);
  }

  /** 폰에서 열 주소 */
  phoneUrl(): string {
    return `${normalizeUrl(this.c.url)}/#remote-${this.room.code}`;
  }

  private q() {
    return `token=${encodeURIComponent(this.room.token)}`;
  }

  private async loop() {
    let fails = 0;
    while (!this.stopped) {
      try {
        // 서버가 명령이 올 때까지(최대 20초) 기다렸다가 돌려준다
        const r = await call<{ cmds: { n: number; cmd: RemoteCommand }[]; last: number }>(this.c, `/api/remote/${this.room.code}/commands?after=${this.after}&${this.q()}`);
        fails = 0;
        for (const x of r.cmds) if (x.n > this.after) this.onCommand(x.cmd);
        this.after = Math.max(this.after, r.last);
      } catch (e) {
        if (this.stopped) return;
        fails++;
        if (fails >= 5) {
          this.stopped = true;
          this.onLost(e instanceof Error ? e.message : String(e));
          return;
        }
        await new Promise((res) => setTimeout(res, 1500 * fails));
      }
    }
  }

  /** 상태가 바뀌었을 때만 올린다 */
  pushState(s: RemoteState) {
    if (this.stopped) return;
    const body = JSON.stringify(s);
    if (body === this.lastState) return;
    this.lastState = body;
    void call(this.c, `/api/remote/${this.room.code}/state?${this.q()}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body }).catch(() => {
      this.lastState = '';
    });
  }

  close() {
    this.stopped = true;
    void call(this.c, `/api/remote/${this.room.code}?${this.q()}`, { method: 'DELETE' }).catch(() => {});
  }
}

/** 폰 쪽: 팀 서버 주소 (팀 서버가 띄운 화면이면 그 주소) */
export function remoteServer(): ServerConfig {
  const c = loadServerConfig();
  return { url: c.url || location.origin, password: c.password };
}

export function sendRemote(code: string, cmd: RemoteCommand): Promise<unknown> {
  return call(remoteServer(), `/api/remote/${code}/cmd`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cmd }) });
}

export function readRemote(code: string): Promise<RemoteState | null> {
  return call<{ state: RemoteState | null }>(remoteServer(), `/api/remote/${code}/state`).then((r) => r.state);
}
