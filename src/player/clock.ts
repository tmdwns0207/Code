// 재생 시계: 영상 파일(<video>)과 유튜브 플레이어를 같은 인터페이스로 다룬다.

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
