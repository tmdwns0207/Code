// 연습 플레이어 상태와 동작. 재생 위치는 Clock이 갖고, 엔진은 속도·거울·구간 반복·구간 이동을 관리한다.

import { sectionEnd, sectionJump } from '../core/song';
import type { PlaybackState, Section } from '../core/types';
import type { Clock } from './clock';

export const RATES = [0.5, 0.75, 1, 1.25, 1.5];
/** 반복 횟수 (0 = 계속) */
export const LOOP_TIMES = [0, 3, 5, 10];
/** 구간 앞뒤 여유 (초) */
export const LOOP_PADS = [0, 1, 2];

const fmtClock = (t: number) => {
  const s = Math.max(0, Math.floor(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export interface PlayerSettings {
  mirror: boolean;
  rate: number;
  loop: { a: number; b: number } | null;
  loopOn: boolean;
  /** 지금 몇 번째 반복인지 (1부터) */
  loopCount: number;
  /** 정한 횟수만큼 반복하면 멈춤 (0 = 계속) */
  loopTimes: number;
  /** 구간 앞뒤로 이만큼 더 재생 (들어가는 타이밍 잡기) */
  loopPad: number;
}

export interface Snapshot {
  settings: PlayerSettings;
  time: number;
  playing: boolean;
  toast: { id: number; msg: string } | null;
}

const PREF_KEY = 'mirrorstep:prefs';

function loadPrefs(): Partial<PlayerSettings> {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    return raw ? (JSON.parse(raw) as Partial<PlayerSettings>) : {};
  } catch {
    return {};
  }
}

function savePrefs(s: PlayerSettings) {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify({ mirror: s.mirror, rate: s.rate, loopTimes: s.loopTimes, loopPad: s.loopPad }));
  } catch {
    /* 저장 불가 환경(시크릿 창 등)은 무시 */
  }
}

export class PlayerEngine {
  private listeners = new Set<() => void>();
  private snap: Snapshot;
  private lastEmitTime = -1;
  private toastId = 0;
  sections: Section[];
  private songDuration: number;

  constructor(
    readonly clock: Clock,
    sections: Section[],
    duration: number,
    resume?: PlaybackState,
  ) {
    this.sections = sections;
    this.songDuration = duration;
    const prefs = loadPrefs();
    const settings: PlayerSettings = {
      mirror: resume?.mirror ?? prefs.mirror ?? true,
      rate: resume && RATES.includes(resume.rate) ? resume.rate : prefs.rate && RATES.includes(prefs.rate) ? prefs.rate : 1,
      loop: resume?.loop ?? null,
      loopOn: resume?.loopOn ?? false,
      loopCount: 1,
      loopTimes: LOOP_TIMES.includes(prefs.loopTimes ?? -1) ? prefs.loopTimes! : 0,
      loopPad: LOOP_PADS.includes(prefs.loopPad ?? -1) ? prefs.loopPad! : 0,
    };
    clock.setRate(settings.rate);
    // 끝까지 본 영상은 처음부터 (유튜브 링크를 처음 열면 길이를 아직 모르므로 링크의 시작 시간을 그대로 쓴다)
    const startAt = resume && resume.t > 0 && (duration <= 0 || resume.t < duration - 1) ? resume.t : 0;
    if (startAt > 0) clock.seek(startAt);
    this.snap = { settings, time: startAt, playing: false, toast: null };
  }

  get duration() {
    return this.clock.duration || this.songDuration;
  }

  /** 이어보기용 지금 상태 */
  playbackState(): PlaybackState {
    const s = this.snap.settings;
    return { t: Math.round(this.clock.currentTime() * 10) / 10, rate: s.rate, mirror: s.mirror, loop: s.loop, loopOn: s.loopOn };
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = () => this.snap;

  get settings() {
    return this.snap.settings;
  }

  private emit(patch: Partial<Snapshot>) {
    this.snap = { ...this.snap, ...patch };
    this.listeners.forEach((l) => l());
  }

  private set(patch: Partial<PlayerSettings>) {
    const settings = { ...this.snap.settings, ...patch };
    savePrefs(settings);
    this.emit({ settings });
  }

  toast(msg: string) {
    this.emit({ toast: { id: ++this.toastId, msg } });
  }

  setSections(list: Section[], duration: number) {
    this.sections = list;
    this.songDuration = duration;
  }

  /** 실제로 반복 재생하는 범위 (앞뒤 여유 포함) */
  loopRange(): { a: number; b: number } | null {
    const s = this.snap.settings;
    if (!s.loop) return null;
    const d = this.duration;
    return { a: Math.max(0, s.loop.a - s.loopPad), b: d > 0 ? Math.min(d, s.loop.b + s.loopPad) : s.loop.b + s.loopPad };
  }

  /** 매 프레임 호출: 반복 처리, 시간 표시 갱신 */
  tick() {
    const s = this.snap.settings;
    let t = this.clock.currentTime();
    const playing = !this.clock.paused;
    const r = s.loopOn ? this.loopRange() : null;
    if (r) {
      const ended = t >= r.b - 0.01 || (this.duration > 0 && t >= this.duration - 0.05 && r.b >= this.duration - 0.05);
      if (ended || t < r.a - 0.25) {
        const finished = ended && playing && s.loopTimes > 0 && s.loopCount >= s.loopTimes;
        this.clock.seek(r.a);
        t = r.a;
        if (finished) {
          this.clock.pause();
          this.set({ loopCount: 1 });
          this.toast(`${s.loopTimes}번 반복했어요. 다시 누르면 처음부터 ${s.loopTimes}번 더 반복해요`);
        } else if (ended && playing) this.set({ loopCount: s.loopCount + 1 });
        if (ended && playing && !finished && this.clock.paused) void this.clock.play().catch(() => {});
      }
    }
    if (Math.abs(t - this.lastEmitTime) >= 0.1 || playing !== this.snap.playing) {
      this.lastEmitTime = t;
      this.emit({ time: t, playing });
    }
    return t;
  }

  async togglePlay() {
    if (this.clock.paused) {
      try {
        await this.clock.play();
      } catch {
        this.toast('재생을 시작할 수 없어요. 화면을 한 번 누른 뒤 다시 시도하세요.');
      }
    } else this.clock.pause();
    this.tick();
  }

  play() {
    if (this.clock.paused) void this.togglePlay();
  }

  pause() {
    if (!this.clock.paused) void this.togglePlay();
  }

  /** 사용자가 직접 이동: 반복 구간 밖으로 나가면 반복을 끈다 */
  seek(t: number) {
    const s = this.snap.settings;
    const d = this.duration;
    const tt = Math.max(0, d > 0 ? Math.min(d, t) : t);
    const r = this.loopRange();
    if (s.loopOn && r && (tt < r.a - 0.05 || tt > r.b + 0.05)) this.set({ loopOn: false });
    this.clock.seek(tt);
    this.tick();
  }

  nudge(sec: number) {
    this.seek(this.clock.currentTime() + sec);
  }

  setRate(r: number) {
    this.clock.setRate(r);
    this.set({ rate: r });
  }

  /** 속도 한 단계 올리기·내리기 */
  rateStep(d: 1 | -1) {
    const i = RATES.indexOf(this.snap.settings.rate);
    const n = RATES[Math.max(0, Math.min(RATES.length - 1, (i < 0 ? 2 : i) + d))];
    this.setRate(n);
    this.toast(`속도 ${n}x`);
  }

  toggleMirror() {
    this.set({ mirror: !this.snap.settings.mirror });
  }

  setLoop(a: number, b: number) {
    if (b - a < 0.3) return;
    this.set({ loop: { a, b }, loopOn: true, loopCount: 1 });
    const r = this.loopRange()!;
    const t = this.clock.currentTime();
    if (t < r.a || t >= r.b) this.clock.seek(r.a);
    this.tick();
  }

  /** 구간 반복 끄기 (구간 값은 남겨 둔다) */
  stopLoop() {
    if (this.snap.settings.loopOn) this.set({ loopOn: false });
  }

  setLoopTimes(n: number) {
    this.set({ loopTimes: n, loopCount: 1 });
  }

  setLoopPad(p: number) {
    this.set({ loopPad: p });
    if (this.snap.settings.loopOn) this.tick();
  }

  // ───── 곡 안 구간 ─────

  /** i번째 구간 처음으로 (반복 중이었으면 그 구간 반복으로 바꾼다) */
  gotoSection(i: number) {
    const s = this.sections[i];
    if (!s) return;
    if (this.snap.settings.loopOn) {
      this.loopSection(i);
      return;
    }
    this.seek(s.start);
    this.toast(`${s.name} ${fmtClock(s.start)}`);
  }

  /** i번째 구간 반복 켜기 (이미 그 구간을 반복 중이면 끄기) */
  loopSection(i: number) {
    const s = this.sections[i];
    if (!s) return;
    const b = sectionEnd(this.sections, i, this.duration);
    const cur = this.snap.settings;
    if (cur.loopOn && cur.loop && Math.abs(cur.loop.a - s.start) < 0.05 && Math.abs(cur.loop.b - b) < 0.05) {
      this.stopLoop();
      this.toast(`${s.name} 반복 끔`);
      return;
    }
    this.setLoop(s.start, b);
    this.clock.seek(this.loopRange()!.a);
    this.tick();
    this.toast(`${s.name} 반복`);
  }

  /** 다음·이전 구간. 구간이 없으면 10초 이동 */
  jumpSection(dir: 1 | -1) {
    const t = this.clock.currentTime();
    const target = sectionJump(this.sections, t, dir);
    if (target === null) {
      if (!this.sections.length) this.nudge(dir * 10);
      return;
    }
    const i = this.sections.findIndex((s) => Math.abs(s.start - target) < 0.01);
    this.gotoSection(i);
  }

  dispose() {
    this.clock.dispose();
  }
}
