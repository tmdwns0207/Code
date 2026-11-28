// 연습 플레이어 상태와 동작. 재생 위치는 Clock이 갖고, 엔진은 반복·내 파트만·카운트를 관리한다.

import { beatIndexAt, countAt, shiftByCounts } from '../core/beats';
import { myPartJump, mySegments, partAt } from '../core/parts';
import type { Analysis } from '../core/types';
import type { Clock } from './clock';

export const RATES = [0.5, 0.75, 1, 1.25, 1.5];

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
    localStorage.setItem(PREF_KEY, JSON.stringify({ mirror: s.mirror, rate: s.rate, voice: s.voice }));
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
  ) {
    this.analysis = analysis;
    this.myTrackId = myTrackId;
    const prefs = loadPrefs();
    const settings: PlayerSettings = {
      mirror: prefs.mirror ?? true,
      rate: prefs.rate && RATES.includes(prefs.rate) ? prefs.rate : 1,
      selected: myTrackId ?? null,
      loop: null,
      loopOn: false,
      loopCount: 0,
      myPartOnly: false,
      showMinimap: false,
      voice: prefs.voice ?? false,
    };
    clock.setRate(settings.rate);
    this.snap = { settings, time: 0, playing: false, toast: null };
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
        if (playing) this.set({ loopCount: s.loopCount + 1 });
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

  private ensureAudio() {
    if (!this.opts.metronome) return;
    try {
      this.audio ??= new AudioContext();
      if (this.audio.state === 'suspended') void this.audio.resume();
    } catch {
      /* 오디오 미지원 */
    }
  }

  async togglePlay() {
    this.ensureAudio();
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
    this.clock.seek(tt);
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
    this.clock.dispose();
    void this.audio?.close();
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }
}
