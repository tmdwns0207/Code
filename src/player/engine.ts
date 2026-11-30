// 연습 플레이어 상태와 동작. 재생 위치는 Clock이 갖고, 엔진은 반복·내 파트만·카운트를 관리한다.

import { beatIndexAt, countAt, shiftByCounts } from '../core/beats';
import { myPartJump, mySegments, partAt } from '../core/parts';
import type { Analysis, PlaybackState } from '../core/types';
import type { Clock } from './clock';

export const RATES = [0.5, 0.75, 1, 1.25, 1.5];

const fmtClock = (t: number) => {
  const s = Math.max(0, Math.floor(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export interface PlayerSettings {
  mirror: boolean;
  rate: number;
  /** null = 전체 */
  selected: number | null;
  loop: { a: number; b: number } | null;
  loopOn: boolean;
  loopCount: number;
  myPartOnly: boolean;
  showMinimap: boolean;
  voice: boolean;
  /** 반복할 때마다 처음으로 돌아가 4박(5·6·7·8) 세고 시작 */
  countIn: boolean;
}

export interface Snapshot {
  settings: PlayerSettings;
  time: number;
  playing: boolean;
  toast: { id: number; msg: string } | null;
  /** 카운트인 중이면 지금 숫자 (5~8) */
  countIn: number | null;
  /** A 지점만 찍고 B를 기다리는 중이면 A 시간 */
  markA: number | null;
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
    localStorage.setItem(PREF_KEY, JSON.stringify({ mirror: s.mirror, rate: s.rate, voice: s.voice, countIn: s.countIn }));
  } catch {
    /* 저장 불가 환경(시크릿 창 등)은 무시 */
  }
}

export class PlayerEngine {
  private listeners = new Set<() => void>();
  private snap: Snapshot;
  private lastBeat = -1;
  private lastEmitTime = -1;
  private audio: AudioContext | null = null;
  private toastId = 0;
  analysis: Analysis;
  myTrackId: number | undefined;

  constructor(
    readonly clock: Clock,
    analysis: Analysis,
    myTrackId: number | undefined,
    private readonly opts: { metronome: boolean },
    resume?: PlaybackState,
  ) {
    this.analysis = analysis;
    this.myTrackId = myTrackId;
    const prefs = loadPrefs();
    // 프로젝트마다 마지막 연습 상태가 있으면 그대로 이어서
    const settings: PlayerSettings = {
      mirror: resume?.mirror ?? prefs.mirror ?? true,
      rate: resume && RATES.includes(resume.rate) ? resume.rate : prefs.rate && RATES.includes(prefs.rate) ? prefs.rate : 1,
      selected: resume ? resume.selected : (myTrackId ?? null),
      loop: resume?.loop ?? null,
      loopOn: resume?.loopOn ?? false,
      loopCount: resume?.loopOn ? 1 : 0,
      myPartOnly: false,
      showMinimap: false,
      // 음성 카운트·반복 전 카운트는 화면에서 뺐다 (예전에 켜 둔 설정도 끈다)
      voice: false,
      countIn: false,
    };
    clock.setRate(settings.rate);
    // 끝까지 본 영상은 처음부터
    // (유튜브 링크를 처음 열면 길이를 아직 모르므로 링크의 시작 시간을 그대로 쓴다)
    const d = analysis.project.video.duration;
    const startAt = resume && resume.t > 0 && (d <= 0 || resume.t < d - 1) ? resume.t : 0;
    if (startAt > 0) clock.seek(startAt);
    this.snap = { settings, time: startAt, playing: false, toast: null, countIn: null, markA: null };
  }

  /** 이어보기용 지금 상태 */
  playbackState(): PlaybackState {
    const s = this.snap.settings;
    return { t: Math.round(this.clock.currentTime() * 10) / 10, rate: s.rate, mirror: s.mirror, selected: s.selected, loop: s.loop, loopOn: s.loopOn };
  }

  private countTimer: number | undefined;

  /** 4박을 세고 재생 (반복 시작 때) */
  private startCountIn() {
    const beats = this.analysis.beats;
    const beatSec = beats && beats.bpm > 0 ? 60 / beats.bpm : 0.5;
    const ms = (beatSec / this.snap.settings.rate) * 1000;
    this.clock.pause();
    let n = 5;
    const step = () => {
      if (n > 8) {
        this.emit({ countIn: null });
        void this.clock.play();
        return;
      }
      this.emit({ countIn: n });
      if (this.snap.settings.voice && 'speechSynthesis' in window) {
        const u = new SpeechSynthesisUtterance(String(n));
        u.lang = 'ko-KR';
        u.rate = 1.6;
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(u);
      } else this.click(n === 5);
      n++;
      this.countTimer = window.setTimeout(step, ms);
    };
    window.clearTimeout(this.countTimer);
    this.ensureAudio(true);
    step();
  }

  private cancelCountIn() {
    window.clearTimeout(this.countTimer);
    if (this.snap.countIn !== null) this.emit({ countIn: null });
  }

  toggleCountIn() {
    this.set({ countIn: !this.snap.settings.countIn });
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

  setAnalysis(a: Analysis, myTrackId: number | undefined) {
    this.analysis = a;
    this.myTrackId = myTrackId;
  }

  /** 매 프레임 호출: 반복·내 파트만 처리, 카운트 소리, 시간 표시 갱신 */
  tick() {
    const s = this.snap.settings;
    let t = this.clock.currentTime();
    const playing = !this.clock.paused;

    if (s.loopOn && s.loop) {
      if (t >= s.loop.b - 0.01 || t < s.loop.a - 0.25) {
        this.clock.seek(s.loop.a);
        t = s.loop.a;
        this.lastBeat = -1;
        if (playing) {
          this.set({ loopCount: s.loopCount + 1 });
          if (s.countIn) this.startCountIn();
        }
      }
    } else if (s.myPartOnly) {
      const jump = myPartJump(mySegments(this.analysis.parts, this.myTrackId), t);
      if (jump !== null) {
        this.clock.seek(jump);
        t = jump;
        this.lastBeat = -1;
      }
    }

    const beats = this.analysis.beats;
    if (beats && playing) {
      const idx = beatIndexAt(beats.times, t);
      if (idx !== this.lastBeat) {
        const forward = idx === this.lastBeat + 1;
        this.lastBeat = idx;
        if (forward && idx >= 0) this.onBeat(countAt(beats, t) ?? 1);
      }
    } else if (!playing) {
      this.lastBeat = beats ? beatIndexAt(beats.times, t) : -1;
    }

    if (Math.abs(t - this.lastEmitTime) >= 0.1 || playing !== this.snap.playing) {
      this.lastEmitTime = t;
      this.emit({ time: t, playing });
    }
    return t;
  }

  private onBeat(count: number) {
    const s = this.snap.settings;
    if (s.voice && 'speechSynthesis' in window) {
      const u = new SpeechSynthesisUtterance(String(count));
      u.lang = 'ko-KR';
      u.rate = 1.6;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(u);
    } else if (this.opts.metronome) {
      this.click(count === 1);
    }
  }

  private click(accent: boolean) {
    const ac = this.audio;
    if (!ac || ac.state !== 'running') return;
    const o = ac.createOscillator();
    const g = ac.createGain();
    o.frequency.value = accent ? 1500 : 1000;
    g.gain.setValueAtTime(accent ? 0.18 : 0.1, ac.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.06);
    o.connect(g).connect(ac.destination);
    o.start();
    o.stop(ac.currentTime + 0.07);
  }

  /** 소리는 사용자가 누른 순간에만 켤 수 있어 재생 버튼에서 미리 준비한다 */
  private ensureAudio(force = false) {
    if (!this.opts.metronome && !force) return;
    try {
      this.audio ??= new AudioContext();
      if (this.audio.state === 'suspended') void this.audio.resume();
    } catch {
      /* 오디오 미지원 */
    }
  }

  async togglePlay() {
    this.ensureAudio(this.snap.settings.countIn);
    if (this.snap.countIn !== null) {
      // 카운트인 중에 누르면 멈춤
      this.cancelCountIn();
      this.clock.pause();
      this.tick();
      return;
    }
    if (this.clock.paused) {
      try {
        await this.clock.play();
      } catch {
        this.toast('재생을 시작할 수 없어요. 화면을 한 번 누른 뒤 다시 시도하세요.');
      }
    } else this.clock.pause();
    this.tick();
  }

  /** 사용자가 직접 이동: 반복 구간 밖으로 나가면 반복을 끈다 */
  seek(t: number) {
    const s = this.snap.settings;
    const d = this.clock.duration || this.analysis.project.video.duration;
    const tt = Math.max(0, Math.min(d, t));
    if (s.loopOn && s.loop && (tt < s.loop.a - 0.05 || tt > s.loop.b + 0.05)) this.set({ loopOn: false });
    const wasCounting = this.snap.countIn !== null;
    this.cancelCountIn();
    this.clock.seek(tt);
    if (wasCounting) void this.clock.play();
    this.lastBeat = -1;
    this.tick();
  }

  nudge(sec: number) {
    this.seek(this.clock.currentTime() + sec);
  }

  counts(n: number) {
    const d = this.clock.duration || this.analysis.project.video.duration;
    this.seek(shiftByCounts(this.analysis.beats, this.clock.currentTime(), n, d));
  }

  setRate(r: number) {
    this.clock.setRate(r);
    this.set({ rate: r });
  }

  toggleMirror() {
    this.set({ mirror: !this.snap.settings.mirror });
  }

  select(id: number | null) {
    this.set({ selected: id });
  }

  setLoop(a: number, b: number) {
    if (b - a < 0.3) return;
    this.set({ loop: { a, b }, loopOn: true, loopCount: 1, myPartOnly: false });
    const t = this.clock.currentTime();
    if (t < a || t >= b) this.clock.seek(a);
    this.tick();
  }

  /** A-B 반복: 지금 파트를 원터치 반복. 파트가 없으면 지금부터 8카운트 */
  toggleLoop() {
    const s = this.snap.settings;
    this.cancelMark();
    if (s.loopOn) {
      this.set({ loopOn: false });
      return;
    }
    const t = this.clock.currentTime();
    const p = partAt(this.analysis.parts, t);
    if (p) this.setLoop(p.start, p.end);
    else {
      const d = this.clock.duration || this.analysis.project.video.duration;
      this.setLoop(t, Math.min(d, shiftByCounts(this.analysis.beats, t, 8, d)));
    }
  }

  toggleMyPart() {
    const s = this.snap.settings;
    if (s.myPartOnly) {
      this.set({ myPartOnly: false });
      return;
    }
    if (this.myTrackId === undefined) {
      this.toast('멤버 지정 화면에서 "내 파트"를 먼저 골라주세요.');
      return;
    }
    if (mySegments(this.analysis.parts, this.myTrackId).length === 0) {
      this.toast('파트 타임라인에 내 파트(솔로·센터·유닛)가 없어요.');
      return;
    }
    this.set({ myPartOnly: true, loopOn: false });
    this.tick();
  }

  /** 구간 반복 쉽게 만들기: 재생하면서 시작에서 A, 끝에서 B */
  markA() {
    const t = this.clock.currentTime();
    this.emit({ markA: t });
    this.toast(`A ${fmtClock(t)} — 구간이 끝나는 곳에서 B를 누르세요`);
  }

  markB() {
    const a = this.snap.markA;
    const t = this.clock.currentTime();
    if (a === null) {
      // A 없이 B만 누르면 지금까지 8카운트(박자 없으면 4초)를 구간으로
      const d = this.clock.duration || this.analysis.project.video.duration;
      const start = Math.max(0, shiftByCounts(this.analysis.beats, t, -8, d));
      if (t - start < 0.5) return;
      this.setLoop(start, t);
      this.clock.seek(start);
      this.toast(`방금 ${fmtClock(start)}–${fmtClock(t)} 구간을 반복해요`);
      return;
    }
    if (t - a < 0.5) {
      this.toast('B는 A보다 뒤에서 눌러주세요');
      return;
    }
    this.emit({ markA: null });
    this.setLoop(a, t);
    this.clock.seek(a);
    this.toast(`${fmtClock(a)}–${fmtClock(t)} 반복 시작`);
  }

  cancelMark() {
    if (this.snap.markA !== null) this.emit({ markA: null });
  }

  /** 구간 반복 끄기 (구간 값은 남겨 둔다) */
  stopLoop() {
    this.cancelMark();
    if (this.snap.settings.loopOn) this.set({ loopOn: false });
  }

  toggleMinimap() {
    this.set({ showMinimap: !this.snap.settings.showMinimap });
  }

  toggleVoice() {
    const on = !this.snap.settings.voice;
    if (on && !('speechSynthesis' in window)) {
      this.toast('이 브라우저는 음성 카운트를 지원하지 않아요.');
      return;
    }
    if (on && !this.analysis.beats) this.toast('박자 정보가 없어요. 멤버 지정 화면에서 BPM을 넣어주세요.');
    this.set({ voice: on });
  }

  dispose() {
    window.clearTimeout(this.countTimer);
    this.clock.dispose();
    void this.audio?.close();
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }
}
