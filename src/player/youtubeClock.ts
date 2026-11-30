// 유튜브 플레이어를 재생 시계로 쓰기 (영상은 내려받지 않음).
// 유튜브 iframe과 postMessage로 직접 대화한다(외부 스크립트를 읽지 않아 웹 링크 버전에서도 쓸 수 있게).
// 영상 화면(픽셀)은 앱이 읽을 수 없어 사람 찾기·박스·확대·동선은 쓰지 못한다.
import type { Clock } from './clock';

const YT_ORIGIN = 'https://www.youtube.com';

/** 유튜브 플레이어 상태 번호 */
const S = { unstarted: -1, ended: 0, playing: 1, paused: 2, buffering: 3, cued: 5 } as const;

export type YouTubeEvent =
  | { type: 'ready'; duration: number; title?: string }
  | { type: 'error'; code: number }
  /** 재생 요청이 막힘(아이폰 등): 유튜브 화면의 ▶를 직접 눌러야 함 */
  | { type: 'needTap' }
  | { type: 'playing' }
  /** 플레이어가 응답하지 않음(이 화면에서 유튜브가 막힘) */
  | { type: 'timeout' };

interface Info {
  currentTime?: number;
  duration?: number;
  playerState?: number;
  playbackRate?: number;
  videoData?: { title?: string };
}

let nextWidgetId = 1;

export class YouTubeClock implements Clock {
  private iframe: HTMLIFrameElement | null = null;
  private widgetId = 0;
  private listenTimer: number | undefined;
  private readyTimer: number | undefined;
  private tapTimer: number | undefined;
  private ready = false;
  private _duration: number;
  private state: number = S.unstarted;
  private rate = 1;
  /** 마지막으로 받은(또는 이동한) 시간과 그때의 시각 — 사이 시간은 직접 계산 */
  private base = 0;
  private baseAt = performance.now();
  /** 이동 직후 들어오는 이전 위치 보고를 무시하기 위한 목표 */
  private seekTarget: { t: number; until: number } | null = null;
  /** 사용자가 원하는 재생 상태 */
  private wantPlay = false;
  /** 재생 요청 뒤 실제로 재생이 시작됐는지, 다시 요청한 횟수 */
  private playConfirmed = true;
  private replays = 0;
  private title: string | undefined;
  private listeners = new Set<(e: YouTubeEvent) => void>();

  constructor(
    readonly videoId: string,
    knownDuration: number,
  ) {
    this._duration = knownDuration;
    window.addEventListener('message', this.onMessage);
  }

  get duration() {
    return this._duration;
  }
  get paused() {
    if (this.wantPlay && !this.ready) return false;
    return !(this.state === S.playing || this.state === S.buffering || (this.wantPlay && this.state !== S.ended && this.state !== S.paused));
  }
  get isReady() {
    return this.ready;
  }

  onEvent(cb: (e: YouTubeEvent) => void) {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }
  private fire(e: YouTubeEvent) {
    for (const l of this.listeners) l(e);
  }

  currentTime() {
    let t = this.base;
    if (this.state === S.playing) t += ((performance.now() - this.baseAt) / 1000) * this.rate;
    return this._duration > 0 ? Math.min(t, this._duration) : t;
  }

  async play() {
    this.wantPlay = true;
    this.playConfirmed = false;
    this.replays = 0;
    if (this.state === S.ended) this.seek(0);
    this.cmd('playVideo');
    // 일정 시간 안에 재생이 시작되지 않으면 직접 눌러야 하는 기기로 본다
    window.clearTimeout(this.tapTimer);
    if (this.ready)
      this.tapTimer = window.setTimeout(() => {
        if (this.wantPlay && this.state !== S.playing && this.state !== S.buffering) this.fire({ type: 'needTap' });
      }, 2500);
  }

  pause() {
    this.wantPlay = false;
    window.clearTimeout(this.tapTimer);
    this.freeze();
    this.state = this.state === S.playing || this.state === S.buffering ? S.paused : this.state;
    this.cmd('pauseVideo');
  }

  seek(t: number) {
    const tt = Math.max(0, this._duration > 0 ? Math.min(this._duration, t) : t);
    this.base = tt;
    this.baseAt = performance.now();
    this.seekTarget = { t: tt, until: performance.now() + 3000 };
    if (this.state === S.ended) this.state = S.paused;
    this.cmd('seekTo', [tt, true]);
  }

  setRate(r: number) {
    this.freeze();
    this.rate = r;
    this.cmd('setPlaybackRate', [r]);
  }

  onFrame() {
    return () => {};
  }

  /** 화면에 플레이어 넣기. 화면 배치가 바뀌면 지금 위치에서 다시 만든다 */
  mount(host: HTMLElement): () => void {
    this.unmountIframe();
    this.ready = false;
    this.widgetId = nextWidgetId++;
    const origin = location.origin && location.origin !== 'null' ? location.origin : '';
    const p = new URLSearchParams({
      enablejsapi: '1',
      playsinline: '1',
      controls: '0',
      disablekb: '1',
      fs: '0',
      rel: '0',
      iv_load_policy: '3',
      cc_load_policy: '0',
      modestbranding: '1',
      start: String(Math.floor(this.currentTime())),
    });
    if (origin) {
      p.set('origin', origin);
      p.set('widget_referrer', origin);
    }
    const f = document.createElement('iframe');
    f.className = 'yt-frame';
    f.src = `${YT_ORIGIN}/embed/${this.videoId}?${p}`;
    f.title = '유튜브 영상';
    f.allow = 'autoplay; encrypted-media; picture-in-picture';
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    f.setAttribute('tabindex', '-1');
    f.addEventListener('load', () => this.startListening());
    host.appendChild(f);
    this.iframe = f;
    // 응답이 없으면(웹 링크 화면 보안 정책 등) 안내
    window.clearTimeout(this.readyTimer);
    this.readyTimer = window.setTimeout(() => {
      if (!this.ready) this.fire({ type: 'timeout' });
    }, 12000);
    return () => {
      if (this.iframe === f) this.unmountIframe();
    };
  }

  dispose() {
    this.wantPlay = false;
    window.removeEventListener('message', this.onMessage);
    this.unmountIframe();
    window.clearTimeout(this.readyTimer);
    window.clearTimeout(this.tapTimer);
    this.listeners.clear();
  }

  // ───── 내부 ─────

  private freeze() {
    this.base = this.currentTime();
    this.baseAt = performance.now();
  }

  private unmountIframe() {
    window.clearInterval(this.listenTimer);
    if (this.iframe) {
      this.freeze();
      this.iframe.remove();
      this.iframe = null;
    }
    this.ready = false;
  }

  private post(msg: object) {
    const w = this.iframe?.contentWindow;
    if (!w) return;
    try {
      w.postMessage(JSON.stringify({ ...msg, id: this.widgetId, channel: 'widget' }), YT_ORIGIN);
    } catch {
      /* 플레이어가 아직 없음 */
    }
  }

  private cmd(func: string, args: unknown[] = []) {
    if (this.ready) this.post({ event: 'command', func, args });
  }

  /** 유튜브 쪽이 준비될 때까지 "듣고 있어요" 신호를 보낸다 */
  private startListening() {
    window.clearInterval(this.listenTimer);
    let n = 0;
    const send = () => {
      if (this.ready || n++ > 80) return window.clearInterval(this.listenTimer);
      this.post({ event: 'listening' });
    };
    send();
    this.listenTimer = window.setInterval(send, 250);
  }

  private onMessage = (e: MessageEvent) => {
    if (!this.iframe || e.source !== this.iframe.contentWindow) return;
    if (typeof e.data !== 'string') return;
    let m: { event?: string; info?: unknown };
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    switch (m.event) {
      case 'onReady':
        this.onReady();
        break;
      case 'initialDelivery':
      case 'infoDelivery':
        this.onInfo((m.info ?? {}) as Info);
        break;
      case 'onStateChange':
        if (typeof m.info === 'number') this.onState(m.info);
        break;
      case 'onError':
        if (typeof m.info === 'number') this.fire({ type: 'error', code: m.info });
        break;
    }
  };

  private onReady() {
    if (this.ready) return;
    this.ready = true;
    window.clearInterval(this.listenTimer);
    window.clearTimeout(this.readyTimer);
    for (const ev of ['onStateChange', 'onError', 'onPlaybackRateChange']) this.post({ event: 'command', func: 'addEventListener', args: [ev] });
    // 다시 만든 플레이어: 속도·위치·재생 상태를 이어서
    this.cmd('setPlaybackRate', [this.rate]);
    const t = this.base;
    if (t > 0) this.cmd('seekTo', [t, true]);
    if (this.wantPlay) void this.play();
    this.fire({ type: 'ready', duration: this._duration, title: this.title });
  }

  private onInfo(info: Info) {
    if (typeof info.duration === 'number' && info.duration > 0 && Math.abs(info.duration - this._duration) > 0.01) {
      this._duration = info.duration;
      if (this.ready) this.fire({ type: 'ready', duration: this._duration, title: this.title });
    }
    if (info.videoData?.title && info.videoData.title !== this.title) {
      this.title = info.videoData.title;
      if (this.ready) this.fire({ type: 'ready', duration: this._duration, title: this.title });
    }
    if (typeof info.playbackRate === 'number' && info.playbackRate > 0 && info.playbackRate !== this.rate) {
      this.freeze();
      this.rate = info.playbackRate;
    }
    if (typeof info.playerState === 'number') this.onState(info.playerState);
    // 끝난 뒤에는 끝 위치를 유지 (유튜브는 길이를 반올림해 알려줘 조금 앞 시간을 보냄)
    if (typeof info.currentTime === 'number' && this.state !== S.ended) {
      const now = performance.now();
      const st = this.seekTarget;
      if (st) {
        // 이동 직후에는 예전 위치나, 목표보다 조금 앞(유튜브는 가까운 키프레임으로 감)의 보고를 무시하고
        // 유튜브가 목표 위치를 따라잡을 때까지 기다린다 (A-B 반복이 연달아 다시 걸리지 않게)
        const behind = info.currentTime < st.t - 0.05;
        const far = info.currentTime > st.t + 1.5;
        if (now < st.until && (behind || far)) return;
        this.seekTarget = null;
      }
      // 작은 차이는 부드럽게 (시간 표시가 앞뒤로 튀지 않게)
      const mine = this.currentTime();
      if (this.state === S.playing && Math.abs(info.currentTime - mine) < 0.15) return;
      this.base = info.currentTime;
      this.baseAt = now;
    }
  }

  private onState(st: number) {
    if (st === this.state) return;
    this.freeze();
    this.state = st;
    if (st === S.playing) {
      this.wantPlay = true;
      this.playConfirmed = true;
      window.clearTimeout(this.tapTimer);
      this.fire({ type: 'playing' });
    } else if (st === S.ended) {
      this.wantPlay = false;
      if (this._duration > 0) this.base = this._duration;
    } else if (st === S.paused && this.wantPlay && !this.playConfirmed && this.replays < 3) {
      // 재생 요청 뒤 아직 한 번도 재생되지 않았는데 멈춤이 오면(준비 중 위치 이동 등) 다시 재생
      this.replays++;
      this.cmd('playVideo');
    } else if (st === S.paused && !this.seekTarget) {
      // 유튜브 쪽에서 멈춘 경우(광고 끝, 다른 탭 등)
      this.wantPlay = false;
    }
  }
}
