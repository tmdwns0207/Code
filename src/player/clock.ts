// 재생 시계: 실제 영상(<video>) 또는 데모(가상 시계)를 같은 인터페이스로 다룬다.

export interface Clock {
  readonly duration: number;
  readonly paused: boolean;
  currentTime(): number;
  play(): Promise<void>;
  pause(): void;
  seek(t: number): void;
  setRate(r: number): void;
  /** 영상 프레임이 바뀔 때마다 콜백 (가능하면 requestVideoFrameCallback) */
  onFrame(cb: () => void): () => void;
  dispose(): void;
}

type VideoWithRVFC = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (h: number) => void;
  webkitPreservesPitch?: boolean;
  mozPreservesPitch?: boolean;
};

export class VideoClock implements Clock {
  constructor(private readonly video: VideoWithRVFC) {
    // 속도를 바꿔도 음정 유지
    video.preservesPitch = true;
    video.webkitPreservesPitch = true;
    video.mozPreservesPitch = true;
  }
  get duration() {
    return Number.isFinite(this.video.duration) ? this.video.duration : 0;
  }
  get paused() {
    return this.video.paused;
  }
  currentTime() {
    return this.video.currentTime;
  }
  async play() {
    if (this.video.ended) this.video.currentTime = 0;
    await this.video.play();
  }
  pause() {
    this.video.pause();
  }
  seek(t: number) {
    this.video.currentTime = Math.max(0, Math.min(this.duration, t));
  }
  setRate(r: number) {
    this.video.playbackRate = r;
  }
  onFrame(cb: () => void) {
    const v = this.video;
    if (!v.requestVideoFrameCallback) return () => {};
    let handle = 0;
    let alive = true;
    const loop = () => {
      if (!alive) return;
      cb();
      handle = v.requestVideoFrameCallback!(loop);
    };
    handle = v.requestVideoFrameCallback(loop);
    return () => {
      alive = false;
      v.cancelVideoFrameCallback?.(handle);
    };
  }
  dispose() {
    this.video.pause();
  }
}

/** 데모용 가상 시계 */
export class DemoClock implements Clock {
  private base = 0;
  private startedAt = 0;
  private rate = 1;
  private _paused = true;

  constructor(readonly duration: number) {}

  get paused() {
    return this._paused;
  }
  currentTime() {
    if (this._paused) return this.base;
    const t = this.base + ((performance.now() - this.startedAt) / 1000) * this.rate;
    if (t >= this.duration) {
      this.base = this.duration;
      this._paused = true;
      return this.duration;
    }
    return t;
  }
  async play() {
    if (!this._paused) return;
    if (this.base >= this.duration) this.base = 0;
    this.startedAt = performance.now();
    this._paused = false;
  }
  pause() {
    if (this._paused) return;
    this.base = this.currentTime();
    this._paused = true;
  }
  seek(t: number) {
    this.base = Math.max(0, Math.min(this.duration, t));
    this.startedAt = performance.now();
  }
  setRate(r: number) {
    this.base = this.currentTime();
    this.startedAt = performance.now();
    this.rate = r;
  }
  onFrame() {
    return () => {};
  }
  dispose() {
    this._paused = true;
  }
}
