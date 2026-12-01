import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { go, playSetSong, routes, takeSetAuto, type SetContext } from '../App';
import { ShareCodeDialog } from '../components/ShareCodeDialog';
import { LoopPanel, type Draft } from '../components/LoopPanel';
import { SectionPanel } from '../components/SectionPanel';
import { RemoteDialog } from '../components/RemoteDialog';
import { makeShareCode } from '../library';
import { IconBack, IconExitFullscreen, IconFullscreen, IconMirror, IconPause, IconPlay, IconRemote, IconRepeat, IconShare } from '../components/Icons';
import { Timeline } from '../components/Timeline';
import { useKeepAwake } from '../player/keepAwake';
import { useFullscreen } from '../player/fullscreen';
import { getProject, putProject } from '../core/storage';
import { notifyChanged } from '../projectBus';
import { captureThumb } from '../player/thumb';
import { fmtTime } from '../core/format';
import { normalizeSections, sectionAt, sectionEnd, suggestName } from '../core/song';
import type { ProjectRecord, Section } from '../core/types';
import { VideoClock } from '../player/clock';
import { YouTubeClock } from '../player/youtubeClock';
import { YT_DEFAULT_TITLE, youTubeErrorText, youTubeWatchUrl } from '../core/youtube';
import { LOOP_PADS, LOOP_TIMES, PlayerEngine, RATES } from '../player/engine';
import { bindMediaSession, keyToCommand, runCommand, type RemoteCommand, type RemoteHost } from '../player/remote';
import { teamConfig } from '../team';
import { useUpload } from '../uploads';

type Update = (fn: (r: ProjectRecord) => ProjectRecord) => void;

function useMedia(q: string): boolean {
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [q]);
  return m;
}

export function PlayerScreen({
  record,
  update,
  videoUrl,
  attachVideo,
  videoError,
  setCtx,
}: {
  record: ProjectRecord;
  update: Update;
  videoUrl: string | null;
  attachVideo: (f: File) => Promise<void>;
  videoError?: string | null;
  setCtx?: SetContext;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [engine, setEngine] = useState<PlayerEngine | null>(null);
  const [videoReady, setVideoReady] = useState(false);
  const song = record.song;
  const duration = song.project.video.duration;
  const youtubeId = song.project.video.youtubeId;
  // 세트리스트에서 넘어온 곡: 처음부터 바로 재생
  const [setAuto] = useState(() => (setCtx ? takeSetAuto(setCtx.setlist.id, setCtx.index) : false));
  const resume = setAuto ? { ...(record.playback ?? { rate: 1, mirror: true }), t: 0, loop: null, loopOn: false } : record.playback;

  useEffect(() => {
    let e: PlayerEngine | null = null;
    if (youtubeId) e = new PlayerEngine(new YouTubeClock(youtubeId, duration), song.sections, duration, resume);
    else if (videoUrl && videoRef.current && videoReady) e = new PlayerEngine(new VideoClock(videoRef.current), song.sections, duration, resume);
    setEngine(e);
    if (e && setAuto) void e.togglePlay();
    return () => e?.dispose();
    // 엔진은 영상이 바뀔 때만 새로 만든다. 구간 변경은 아래 effect에서 전달
    // 유튜브는 길이를 플레이어가 알려줘서 바뀌므로 길이로 다시 만들지 않는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoUrl, videoReady, youtubeId, youtubeId ? 0 : duration]);

  useEffect(() => {
    engine?.setSections(song.sections, duration);
  }, [engine, song.sections, duration]);

  // 팀에서 가져온 곡 등 목록 사진이 없으면 영상이 준비됐을 때 한 장 찍어 둔다
  useEffect(() => {
    const v = videoRef.current;
    if (!videoReady || !v || record.thumb) return;
    const shot = () => {
      const thumb = captureThumb(v);
      if (thumb) update((r) => ({ ...r, thumb }));
    };
    if (v.currentTime > 0.5) shot();
    else {
      const once = () => {
        v.removeEventListener('timeupdate', once);
        shot();
      };
      v.addEventListener('timeupdate', once);
      return () => v.removeEventListener('timeupdate', once);
    }
  }, [videoReady, record.thumb, update]);

  // 영상 파일의 실제 길이를 곡 정보에 맞춘다
  useEffect(() => {
    const v = videoRef.current;
    if (!videoReady || !v || !Number.isFinite(v.duration) || v.duration <= 0) return;
    if (Math.abs(v.duration - duration) > 0.5)
      update((r) => ({ ...r, song: { ...r.song, project: { ...r.song.project, video: { ...r.song.project.video, duration: v.duration } } } }));
  }, [videoReady, duration, update]);

  // 팀 곡은 영상 주소를 받는 동안 잠시 기다린다
  const needsVideo = !youtubeId && !videoUrl && (!record.remote || record.hasVideo || !!videoError);

  return (
    <>
      {needsVideo ? (
        <div className="page center-msg">
          <h2>{videoError ? '영상을 열 수 없어요' : '영상 파일을 연결해주세요'}</h2>
          <p className="muted">{videoError ?? '이 기기에 저장된 영상이 없어요. 같은 영상 파일을 골라주세요.'}</p>
          {videoError && <p className="muted small">같은 영상 파일이 이 기기에 있으면 아래에서 골라도 돼요.</p>}
          <input type="file" accept="video/*" onChange={(e) => e.target.files?.[0] && void attachVideo(e.target.files[0])} />
          <button className="btn ghost" onClick={() => go(routes.home)}>
            처음으로
          </button>
        </div>
      ) : (
        <PlayerInner
          engine={engine}
          record={record}
          update={update}
          setCtx={setCtx}
          video={
            !youtubeId && videoUrl ? (
              <video
                ref={videoRef}
                className="stage-video"
                src={videoUrl}
                crossOrigin={/^https?:/.test(videoUrl) ? 'anonymous' : undefined}
                playsInline
                preload="auto"
                onLoadedData={() => setVideoReady(true)}
                onError={() => setVideoReady(false)}
              />
            ) : null
          }
        />
      )}
    </>
  );
}

function PlayerInner({
  engine,
  record,
  update,
  setCtx,
  video,
}: {
  engine: PlayerEngine | null;
  record: ProjectRecord;
  update: Update;
  setCtx?: SetContext;
  video: React.ReactNode;
}) {
  // 영상 파일은 <video>가 있어야 엔진이 생기므로, 엔진이 없을 때도 화면 틀은 그린다
  const snap = useSyncExternalStore(engine?.subscribe ?? noopSub, engine?.getSnapshot ?? emptySnap);
  const { settings: s, time, playing } = snap;
  const song = record.song;
  const sections = song.sections;
  const duration = engine?.duration || song.project.video.duration || 1;
  const yt = engine?.clock instanceof YouTubeClock ? engine.clock : null;
  const wide = useMedia('(min-width: 900px) and (orientation: landscape)');
  const current = sectionAt(sections, time, duration);
  const loopRange = s.loopOn && engine ? engine.loopRange() : null;

  // 매 프레임 반복 처리·시간 갱신
  useEffect(() => {
    if (!engine) return;
    let raf = 0;
    const stopFrame = engine.clock.onFrame(() => engine.tick());
    const frame = () => {
      engine.tick();
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      stopFrame();
    };
  }, [engine]);

  // ───── 토스트 ─────
  const [toast, setToast] = useState<string | null>(null);
  const [toastAt, setToastAt] = useState(0);
  const showToast = useMemo(
    () => (msg: string) => {
      setToast(msg);
      setToastAt(performance.now());
    },
    [],
  );
  useEffect(() => {
    if (snap.toast) showToast(snap.toast.msg);
  }, [snap.toast, showToast]);
  useEffect(() => {
    if (!toastAt) return;
    const h = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(h);
  }, [toastAt]);
  const fs = useFullscreen(showToast);

  // 화면 꺼짐 방지: 재생 중이거나 전체화면일 때
  useKeepAwake(playing || fs.on);

  // 이어보기: 위치·속도·거울·반복 구간을 5초마다, 화면을 떠날 때 저장
  useEffect(() => {
    if (!engine) return;
    let last = '';
    const save = () => {
      const pb = engine.playbackState();
      const key = JSON.stringify(pb);
      if (key === last) return;
      last = key;
      update((r) => ({ ...r, playback: pb, lastOpenedAt: Date.now() }));
    };
    const iv = window.setInterval(save, 5000);
    const onHide = () => document.visibilityState === 'hidden' && save();
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.clearInterval(iv);
      document.removeEventListener('visibilitychange', onHide);
      // 화면을 떠날 때는 상위 화면이 먼저 사라질 수 있어 저장소에 바로 쓴다
      const pb = engine.playbackState();
      void getProject(record.id).then((r) => r && putProject({ ...r, playback: pb, lastOpenedAt: Date.now() }).then(() => notifyChanged(record.id)));
    };
  }, [engine, update, record.id]);

  // ───── 명령 (화면 버튼·키보드·리모컨 모두 여기로) ─────
  const currentRef = useRef(current);
  currentRef.current = current;
  const send = useMemo(
    () => (cmd: RemoteCommand) => {
      if (engine) runCommand(engine, cmd, () => currentRef.current);
    },
    [engine],
  );

  // 이어폰·블루투스 리모컨의 미디어 버튼
  useEffect(() => bindMediaSession(song.project.title, send), [song.project.title, send]);

  // ───── 폰 리모컨 (팀 서버) ─────
  const [remote, setRemote] = useState<RemoteHost | null>(null);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const remoteRef = useRef<RemoteHost | null>(null);
  remoteRef.current = remote;
  useEffect(() => () => remoteRef.current?.close(), []);
  const canRemote = !!teamConfig();
  const sectionNames = useMemo(() => sections.map((x) => x.name), [sections]);
  useEffect(() => {
    if (!remote) return;
    const loopLabel = s.loopOn && s.loop ? (sections.find((x, i) => Math.abs(x.start - s.loop!.a) < 0.05 && Math.abs(sectionEnd(sections, i, duration) - s.loop!.b) < 0.05)?.name ?? `${fmtTime(s.loop.a)}–${fmtTime(s.loop.b)}`) : '';
    remote.pushState({
      title: song.project.title,
      t: Math.floor(time),
      duration: Math.round(duration),
      playing,
      rate: s.rate,
      mirror: s.mirror,
      loopOn: s.loopOn,
      loopLabel: loopLabel ? `${loopLabel}${s.loopTimes ? ` ${s.loopCount}/${s.loopTimes}` : ''}` : '',
      sections: sectionNames,
      current,
      set: setCtx ? `${setCtx.index + 1}/${setCtx.songs.length}` : undefined,
    });
  }, [remote, time, playing, s, sections, sectionNames, current, duration, song.project.title, setCtx]);

  // ───── 키보드 (PC·클리커·블루투스 리모컨) ─────
  const [help, setHelp] = useState(false);
  const keyLoop = useRef<(() => void) | null>(null);
  const keySections = useRef<(() => void) | null>(null);
  const keyNav = useRef<((d: number) => void) | null>(null);
  const fsToggleRef = useRef(fs.toggle);
  fsToggleRef.current = fs.toggle;
  const fsExitRef = useRef(fs.exit);
  fsExitRef.current = fs.exit;

  // ───── 전체화면: 영상만 크게, 조작 막대는 아래에 작게. 재생 중 3초 가만히 있으면 숨김 ─────
  const immersive = fs.on;
  const [barShown, setBarShown] = useState(true);
  const barTimer = useRef<number | undefined>(undefined);
  const barHover = useRef(false);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const poke = useMemo(
    () => () => {
      setBarShown(true);
      window.clearTimeout(barTimer.current);
      barTimer.current = window.setTimeout(() => {
        if (playingRef.current && !barHover.current) setBarShown(false);
      }, 3000);
    },
    [],
  );
  useEffect(() => {
    if (immersive) poke();
    else setBarShown(true);
  }, [immersive, playing, poke]);
  useEffect(() => () => window.clearTimeout(barTimer.current), []);
  const barShownRef = useRef(barShown);
  barShownRef.current = barShown;
  const immersiveRef = useRef(immersive);
  immersiveRef.current = immersive;
  useEffect(() => {
    if (!engine) return;
    const on = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const rc = keyToCommand(e);
      if (rc) {
        e.preventDefault();
        send(rc);
        return;
      }
      const digit = /^Digit([1-9])$/.exec(e.code);
      if (digit) {
        const i = Number(digit[1]) - 1;
        if (e.shiftKey) send({ c: 'loopSection', i });
        else send({ c: 'section', i });
        return;
      }
      if (e.key === ' ') {
        e.preventDefault();
        send({ c: 'toggle' });
      } else if (e.key === 'ArrowLeft') engine.nudge(e.shiftKey ? -10 : -5);
      else if (e.key === 'ArrowRight') engine.nudge(e.shiftKey ? 10 : 5);
      else if (e.key === 'ArrowUp') {
        e.preventDefault();
        send({ c: 'prevSection' });
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        send({ c: 'nextSection' });
      } else if (e.key === ',') engine.nudge(-10);
      else if (e.key === '.') engine.nudge(10);
      else if (e.key === 'm' || e.key === 'M') engine.toggleMirror();
      else if (e.key === 'r' || e.key === 'R') send({ c: 'loopCurrent' });
      else if (e.key === '?') setHelp((h) => !h);
      else if (e.key === 'l' || e.key === 'L') keyLoop.current?.();
      else if (e.key === 's' || e.key === 'S') keySections.current?.();
      else if (e.key === 'n' || e.key === 'N') keyNav.current?.(1);
      else if (e.key === 'p' || e.key === 'P') keyNav.current?.(-1);
      else if (e.key === 'f' || e.key === 'F') void fsToggleRef.current();
      else if (e.key === 'Escape') fsExitRef.current();
      else if (e.key === '[') engine.rateStep(-1);
      else if (e.key === ']') engine.rateStep(1);
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [engine, send]);

  // ───── 무대 화면 누르기: 한 번 = 재생/정지, 양옆 두 번 = 5초, 가운데 두 번 = 거울 ─────
  const [ripple, setRipple] = useState<{ side: 'l' | 'c' | 'r'; text: string; id: number } | null>(null);
  const tapRef = useRef<{ t: number; timer: number } | null>(null);
  const showRipple = (side: 'l' | 'c' | 'r', text: string) => {
    const id = Date.now();
    setRipple({ side, text, id });
    window.setTimeout(() => setRipple((cur) => (cur && cur.id === id ? null : cur)), 650);
  };
  const stageGestures = {
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
      if (!engine) return;
      if ((e.target as HTMLElement).closest('button,select,label,a,input')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      // 전체화면에서 조작 막대가 숨어 있으면 첫 누르기는 막대만 보여 준다
      if (immersiveRef.current && !barShownRef.current && e.pointerType !== 'mouse') {
        poke();
        return;
      }
      const rect = e.currentTarget.getBoundingClientRect();
      const fx = (e.clientX - rect.left) / rect.width;
      const now = performance.now();
      const prev = tapRef.current;
      if (prev && now - prev.t < 300) {
        window.clearTimeout(prev.timer);
        tapRef.current = null;
        if (fx < 0.38) {
          engine.nudge(-5);
          showRipple('l', '−5초');
        } else if (fx > 0.62) {
          engine.nudge(5);
          showRipple('r', '+5초');
        } else {
          engine.toggleMirror();
          showRipple('c', engine.settings.mirror ? '거울 켬' : '거울 끔');
        }
        return;
      }
      const timer = window.setTimeout(() => {
        tapRef.current = null;
        const wasPlaying = !engine.clock.paused;
        void engine.togglePlay();
        showRipple('c', wasPlaying ? '일시정지' : '재생');
      }, 260);
      tapRef.current = { t: now, timer };
    },
  };

  // ───── 유튜브 플레이어 상태 (길이·제목 저장, 오류, 직접 눌러야 하는 기기) ─────
  const [ytTap, setYtTap] = useState(false);
  const [ytErr, setYtErr] = useState<string | null>(null);
  useEffect(() => {
    if (!yt) return;
    return yt.onEvent((ev) => {
      if (ev.type === 'ready') {
        update((r) => {
          const pj = r.song.project;
          const needDur = ev.duration > 0 && Math.abs(pj.video.duration - ev.duration) > 0.5;
          const needTitle = !!ev.title && pj.title === YT_DEFAULT_TITLE;
          if (!needDur && !needTitle) return r;
          return {
            ...r,
            song: { ...r.song, project: { ...pj, title: needTitle ? ev.title! : pj.title, video: { ...pj.video, duration: needDur ? ev.duration : pj.video.duration } } },
          };
        });
      } else if (ev.type === 'error') setYtErr(youTubeErrorText(ev.code));
      else if (ev.type === 'timeout') setYtErr('유튜브 플레이어를 불러오지 못했어요. 인터넷 연결을 확인해주세요. 이 화면에서 유튜브가 막혀 있다면 Windows 앱이나 브라우저 주소로 열어주세요.');
      else if (ev.type === 'needTap') {
        setYtTap(true);
        showToast('유튜브 화면의 ▶를 한 번 눌러주세요. 그다음부터는 아래 버튼으로 조작돼요');
      } else if (ev.type === 'playing') {
        setYtTap(false);
        setYtErr(null);
      }
    });
  }, [yt, update, showToast]);

  // ───── 제목 바꾸기 ─────
  const [titleEdit, setTitleEdit] = useState<string | null>(null);
  const commitTitle = () => {
    const t = titleEdit?.trim();
    if (t) update((r) => ({ ...r, song: { ...r.song, project: { ...r.song.project, title: t.slice(0, 100) } } }));
    setTitleEdit(null);
  };

  // ───── 구간 (곡 안 바로가기) ─────
  const setSections = (fn: (l: Section[]) => Section[]) => update((r) => ({ ...r, song: { ...r.song, sections: normalizeSections(fn(r.song.sections)) } }));
  const [sectionsOpen, setSectionsOpen] = useState(false);
  keySections.current = () => setSectionsOpen((o) => !o);
  const longPress = useRef<{ timer: number; fired: boolean } | null>(null);
  const chipHandlers = (i: number) => ({
    onPointerDown: () => {
      const st = { timer: 0, fired: false };
      st.timer = window.setTimeout(() => {
        st.fired = true;
        send({ c: 'loopSection', i });
      }, 500);
      longPress.current = st;
    },
    onPointerUp: () => {
      const st = longPress.current;
      longPress.current = null;
      if (!st) return;
      window.clearTimeout(st.timer);
      if (!st.fired) send({ c: 'section', i });
    },
    onPointerLeave: () => {
      if (longPress.current) window.clearTimeout(longPress.current.timer);
      longPress.current = null;
    },
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  });
  const loopingSection = (i: number) => {
    if (!s.loopOn || !s.loop) return false;
    return Math.abs(s.loop.a - sections[i].start) < 0.05 && Math.abs(s.loop.b - sectionEnd(sections, i, duration)) < 0.05;
  };
  const sectionChips = (
    <div className="sec-chips" role="group" aria-label="구간 바로가기">
      {sections.map((x, i) => (
        <button
          key={`${x.start}-${i}`}
          className={`sec-chip${i === current ? ' on' : ''}${loopingSection(i) ? ' looping' : ''}`}
          {...chipHandlers(i)}
          title={`${x.name} ${fmtTime(x.start)} — 누르면 이동, 길게 누르면 반복${i < 9 ? ` (숫자키 ${i + 1})` : ''}`}
        >
          {i < 9 && <span className="sec-no">{i + 1}</span>}
          {x.name}
          {loopingSection(i) && <IconRepeat size={14} />}
        </button>
      ))}
      <button className={`sec-chip add${sectionsOpen ? ' on' : ''}`} onClick={() => setSectionsOpen((o) => !o)}>
        {sections.length ? '구간 고치기' : '+ 구간 나누기'}
      </button>
    </div>
  );
  const sectionPanelEl = sectionsOpen && engine && (
    <SectionPanel
      sections={sections}
      current={current}
      duration={duration}
      now={() => engine.clock.currentTime()}
      onChange={setSections}
      onSeek={(t) => engine.seek(t)}
      onClose={() => setSectionsOpen(false)}
    />
  );

  // ───── 구간 반복 ─────
  const [loopOpen, setLoopOpen] = useState(() => s.loopOn);
  const [draft, setDraft] = useState<Draft>(() => (s.loopOn && s.loop ? { a: s.loop.a, b: s.loop.b } : { a: null, b: null }));
  const [picking, setPicking] = useState<'a' | 'b' | null>(null);
  const clampT = (t: number) => Math.round(Math.max(0, Math.min(duration, t)) * 10) / 10;
  const applyDraft = (d: Draft) => {
    setDraft(d);
    if (!engine) return;
    if (d.a !== null && d.b !== null) engine.setLoop(d.a, d.b);
    else engine.stopLoop();
  };
  const setPoint = (which: 'a' | 'b', raw: number) => {
    const t = clampT(raw);
    if (which === 'a') {
      const b = draft.b !== null && draft.b - t >= 0.3 ? draft.b : null;
      if (draft.b !== null && b === null) showToast('시작이 끝보다 뒤라서 끝을 다시 정해주세요');
      applyDraft({ a: t, b });
    } else {
      if (draft.a === null) return showToast('시작을 먼저 정해주세요');
      if (t - draft.a < 0.3) return showToast('끝은 시작보다 뒤여야 해요');
      applyDraft({ a: draft.a, b: t });
    }
  };
  const openLoop = () => {
    setLoopOpen(true);
    if (draft.a !== null && draft.b !== null) engine?.setLoop(draft.a, draft.b);
  };
  const closeLoop = () => {
    setLoopOpen(false);
    setPicking(null);
    engine?.stopLoop();
  };
  const toggleLoopPanel = () => (loopOpen ? closeLoop() : openLoop());
  keyLoop.current = toggleLoopPanel;
  // 구간 바로가기·리모컨으로 바뀐 반복 범위를 패널에 맞춘다
  useEffect(() => {
    if (s.loopOn && s.loop) {
      setLoopOpen(true);
      setDraft((d) => (d.a === s.loop!.a && d.b === s.loop!.b ? d : { a: s.loop!.a, b: s.loop!.b }));
    }
  }, [s.loopOn, s.loop]);
  /** 바를 누르면 이동. 구간을 바에서 고르는 중이면 시작 → 끝 차례로 정한다 */
  const onBarTap = (t: number) => {
    if (picking === 'a') {
      applyDraft({ a: clampT(t), b: null });
      setPicking('b');
    } else if (picking === 'b') {
      if (draft.a !== null && clampT(t) - draft.a >= 0.3) {
        setPoint('b', t);
        setPicking(null);
      } else showToast('끝은 시작보다 뒤를 눌러주세요');
    } else engine?.seek(t);
  };
  const loopSaved = !!s.loop && sections.some((x, i) => Math.abs(x.start - s.loop!.a) < 0.05 && Math.abs(sectionEnd(sections, i, duration) - s.loop!.b) < 0.05);
  const saveLoop = () => {
    if (!s.loop) return;
    const name = suggestName(sections);
    setSections((l) => [...l, { name, start: s.loop!.a, end: s.loop!.b }]);
    showToast(`"${name}" 구간으로 저장했어요. 구간 고치기에서 이름을 바꿀 수 있어요`);
  };
  const choice = (label: string, values: number[], cur: number, fmt: (v: number) => string, set: (v: number) => void) => (
    <div className="lp-row lp-opts">
      <span className="lp-label">{label}</span>
      {values.map((v) => (
        <button key={v} className={`lp-btn${cur === v ? ' armed' : ''}`} aria-pressed={cur === v} onClick={() => set(v)}>
          {fmt(v)}
        </button>
      ))}
    </div>
  );
  const loopPanelEl = loopOpen && engine && (
    <LoopPanel
      draft={draft}
      picking={picking}
      loopOn={s.loopOn}
      loopCount={s.loopCount}
      loopTimes={s.loopTimes}
      onStart={(t) => setPoint('a', t)}
      onEnd={(t) => setPoint('b', t)}
      onNowStart={() => setPoint('a', engine.clock.currentTime())}
      onNowEnd={() => setPoint('b', engine.clock.currentTime())}
      onPick={() => setPicking((p) => (p ? null : 'a'))}
      onClose={closeLoop}
      options={
        <>
          {choice('횟수', LOOP_TIMES, s.loopTimes, (v) => (v ? `${v}번` : '계속'), (v) => engine.setLoopTimes(v))}
          {choice('여유', LOOP_PADS, s.loopPad, (v) => (v ? `앞뒤 ${v}초` : '없음'), (v) => engine.setLoopPad(v))}
        </>
      }
      saveButton={
        s.loopOn && !loopSaved ? (
          <button className="loop-chip add" onClick={saveLoop}>
            + 구간으로 저장
          </button>
        ) : undefined
      }
    />
  );

  // ───── 공유 코드 ─────
  const [codeDlg, setCodeDlg] = useState<string | null>(null);
  const openShareCode = () => void makeShareCode({ project: record }).then((r) => setCodeDlg(r.code));
  const codeEl = codeDlg && (
    <ShareCodeDialog
      code={codeDlg}
      note={song.project.video.youtubeId ? undefined : '영상 파일로 연 곡이라 받은 사람도 같은 영상 파일이 있어야 해요 (제목·구간만 전달돼요).'}
      onClose={() => setCodeDlg(null)}
    />
  );

  // ───── 세트리스트 이어 재생 ─────
  const [setListOpen, setSetListOpen] = useState(false);
  const [gapLeft, setGapLeft] = useState<number | null>(null);
  const nextSong = setCtx && setCtx.index + 1 < setCtx.songs.length ? setCtx.songs[setCtx.index + 1] : null;
  const goSong = (i: number) => setCtx && playSetSong(setCtx.setlist.id, i);
  keyNav.current = setCtx
    ? (d: number) => {
        const i = setCtx.index + d;
        if (i >= 0 && i < setCtx.songs.length) goSong(i);
      }
    : null;
  const prevPlaying = useRef(playing);
  useEffect(() => {
    const was = prevPlaying.current;
    prevPlaying.current = playing;
    if (!setCtx || !was || playing || s.loopOn) return;
    // 끝까지 간 게 아니라 중간에 멈춘 것 (유튜브는 길이를 반올림해 알려줘서 조금 앞에서 끝남)
    if (time < duration - 1.5) return;
    if (!nextSong) {
      showToast('세트리스트 마지막 곡까지 끝났어요. 수고했어요!');
      return;
    }
    setGapLeft(setCtx.setlist.gap);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);
  useEffect(() => {
    if (gapLeft === null || !setCtx) return;
    if (gapLeft <= 0) {
      goSong(setCtx.index + 1);
      return;
    }
    const h = window.setTimeout(() => setGapLeft((g) => (g === null ? null : g - 1)), 1000);
    return () => window.clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gapLeft]);
  const setBar = setCtx && (
    <div className="set-bar">
      <button className="btn small ghost" disabled={setCtx.index === 0} onClick={() => goSong(setCtx.index - 1)} aria-label="이전 곡">
        ◀ 이전
      </button>
      <button className="set-bar-mid grow" onClick={() => setSetListOpen(true)} aria-label="세트리스트 곡 목록">
        <b>
          {setCtx.setlist.title} {setCtx.index + 1}/{setCtx.songs.length}
        </b>{' '}
        <span className="muted">{nextSong ? `다음: ${nextSong.title}` : '마지막 곡'}</span>
      </button>
      <button className="btn small ghost" disabled={!nextSong} onClick={() => goSong(setCtx.index + 1)} aria-label="다음 곡">
        다음 ▶
      </button>
    </div>
  );
  const gapEl = gapLeft !== null && nextSong && (
    <div className="help-overlay" role="dialog" aria-label="다음 곡">
      <div className="card next-card">
        <div className="muted small">다음 곡</div>
        <h2>{nextSong.title}</h2>
        <div className="next-count" aria-live="polite">
          {gapLeft}
        </div>
        <div className="row gap">
          <button className="btn primary grow" onClick={() => goSong(setCtx!.index + 1)}>
            지금 시작
          </button>
          <button className="btn ghost" onClick={() => setGapLeft(null)}>
            여기서 멈추기
          </button>
        </div>
      </div>
    </div>
  );
  const setList = setCtx && (
    <ol className="set-list">
      {setCtx.songs.map((x, i) => (
        <li key={`${x.id}-${i}`}>
          <button
            className={`set-jump${i === setCtx.index ? ' on' : ''}`}
            onClick={() => {
              setSetListOpen(false);
              goSong(i);
            }}
          >
            <span className="set-no">{i + 1}</span> <span className="set-name">{x.title}</span>
          </button>
        </li>
      ))}
    </ol>
  );
  const setListEl = setListOpen && setCtx && (
    <div className="help-overlay" role="dialog" aria-label="세트리스트" onClick={() => setSetListOpen(false)}>
      <div className="card" onClick={(e) => e.stopPropagation()}>
        <h2>{setCtx.setlist.title}</h2>
        {setList}
        <button className="btn ghost block" onClick={() => setSetListOpen(false)}>
          닫기
        </button>
      </div>
    </div>
  );

  const upload = useUpload(record.id);
  const uploadEl = upload?.status === 'running' ? (
    <div className="upload-bar small">팀 서버에 올리는 중 {Math.round(upload.ratio * 100)}% · 연습은 계속할 수 있어요</div>
  ) : upload?.status === 'error' ? (
    <div className="upload-bar small error">팀에 올리지 못했어요: {upload.error}</div>
  ) : null;

  const remoteEl = remoteOpen && (
    <RemoteDialog
      host={remote}
      onOpen={(h) => setRemote(h)}
      onCommand={send}
      onLost={(msg) => {
        setRemote(null);
        showToast(`폰 리모컨 연결이 끊겼어요: ${msg}`);
      }}
      onStop={() => {
        remote?.close();
        setRemote(null);
      }}
      onClose={() => setRemoteOpen(false)}
    />
  );

  const curSec = current >= 0 ? sections[current] : null;
  const statusText = s.loopOn && s.loop
    ? `${fmtTime(s.loop.a)}–${fmtTime(s.loop.b)} 반복 ${s.loopTimes ? `${s.loopCount}/${s.loopTimes}회` : `${s.loopCount}회째`}`
    : (curSec?.name ?? '');

  const stage = (
    <section className={`p-stage${wide ? ' wide' : ''}${immersive ? ' full' : ''}`} {...stageGestures}>
      {yt ? (
        <div className="yt-wrap">
          <YouTubeSlot clock={yt} mirror={s.mirror} />
          {!ytTap && <div className="yt-shield" aria-hidden="true" />}
          {ytErr && (
            <div className="yt-error" role="alert">
              <p>{ytErr}</p>
              <a className="btn small" href={youTubeWatchUrl(yt.videoId)} target="_blank" rel="noreferrer">
                유튜브에서 열기
              </a>
              {nextSong && (
                <button className="btn small primary" onClick={() => goSong(setCtx!.index + 1)}>
                  다음 곡으로 넘기기
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className={`video-wrap${s.mirror ? ' mirror' : ''}`}>{video}</div>
      )}
      {!engine && <div className="center-msg stage-wait">영상 준비 중…</div>}
      {ripple && (
        <div key={ripple.id} className={`ripple ${ripple.side}`} aria-hidden="true">
          {ripple.text}
        </div>
      )}
      <div className="stage-badges">
        {s.mirror && <span className="badge lime">거울</span>}
        <span className="badge dark">{s.rate}x</span>
        {s.loopOn && <span className="badge lime">반복 {s.loopTimes ? `${s.loopCount}/${s.loopTimes}` : `${s.loopCount}`}</span>}
        {remote && <span className="badge dark">폰 리모컨 {remote.room.code}</span>}
      </div>
      {curSec && <div className="now-sec">{curSec.name}</div>}
    </section>
  );

  const transport = (
    <div className="transport">
      <button className="round-btn" onClick={() => engine?.nudge(-10)} aria-label="10초 뒤로">
        -10
      </button>
      <button className="round-btn" onClick={() => engine?.nudge(-5)} aria-label="5초 뒤로">
        -5
      </button>
      <button className="play-btn big" onClick={() => send({ c: 'toggle' })} aria-label={playing ? '일시정지' : '재생'} disabled={!engine}>
        {playing ? <IconPause size={34} /> : <IconPlay size={34} />}
      </button>
      <button className="round-btn" onClick={() => engine?.nudge(5)} aria-label="5초 앞으로">
        +5
      </button>
      <button className="round-btn" onClick={() => engine?.nudge(10)} aria-label="10초 앞으로">
        +10
      </button>
    </div>
  );

  const controls = (
    <div className="p-controls">
      <div className="tl-labels small">
        <span>{fmtTime(time)}</span>
        <span className="tl-mid">{statusText}</span>
        <span>{fmtTime(duration)}</span>
      </div>
      <Timeline sections={sections} current={current} duration={duration} time={time} loop={loopRange} onSeek={onBarTap} mark={loopOpen && draft.a !== null && draft.b === null ? draft.a : null} />
      {sectionChips}
      {sectionPanelEl}
      {loopPanelEl}
      {transport}
      <div className="rates">
        {RATES.map((r) => (
          <button key={r} className={`rate-btn${s.rate === r ? ' on' : ''}`} onClick={() => engine?.setRate(r)}>
            {r}x
          </button>
        ))}
      </div>
      <div className="tools">
        <button className={`tool${s.mirror ? ' on' : ''}`} onClick={() => engine?.toggleMirror()} aria-pressed={s.mirror}>
          <IconMirror />
          거울
        </button>
        <button className={`tool${loopOpen ? ' on' : ''}`} onClick={toggleLoopPanel} aria-pressed={loopOpen}>
          <IconRepeat />
          구간 반복
        </button>
        <button
          className={`tool${current >= 0 && loopingSection(current) ? ' on' : ''}`}
          onClick={() => send({ c: 'loopCurrent' })}
          disabled={current < 0}
          title="지금 구간 반복 (R)"
        >
          <IconRepeat />
          지금 구간
        </button>
        {canRemote && (
          <button className={`tool${remote ? ' on' : ''}`} onClick={() => setRemoteOpen(true)}>
            <IconRemote />
            폰 리모컨
          </button>
        )}
      </div>
      <p className="muted tiny center-text">
        화면 한 번 = 재생·정지 · 양옆 두 번 = 5초 이동 · 가운데 두 번 = 거울 · 구간 버튼 길게 = 그 구간 반복
      </p>
    </div>
  );

  const fsBtn = (
    <button className={`icon-btn${fs.on ? ' on' : ''}`} onClick={() => void fs.toggle()} aria-pressed={fs.on} aria-label={fs.on ? '전체화면 끄기' : '전체화면'} title={fs.on ? '전체화면 끄기 (F)' : '전체화면 (F)'}>
      {fs.on ? <IconExitFullscreen /> : <IconFullscreen />}
    </button>
  );

  const overlays = (
    <>
      {help && (
        <div className="help-overlay" role="dialog" aria-label="단축키" onClick={() => setHelp(false)}>
          <div className="card">
            <h2>단축키 · 리모컨</h2>
            <dl className="keys">
              <dt>Space</dt>
              <dd>재생·정지</dd>
              <dt>← →</dt>
              <dd>5초 이동 (Shift 또는 , . 는 10초)</dd>
              <dt>↑ ↓</dt>
              <dd>이전·다음 구간</dd>
              <dt>1 ~ 9</dt>
              <dd>그 구간으로 이동 (Shift + 숫자 = 그 구간 반복)</dd>
              <dt>R</dt>
              <dd>지금 구간 반복 켜기·끄기</dd>
              <dt>L · S</dt>
              <dd>구간 반복 패널 · 구간 고치기</dd>
              <dt>[ ]</dt>
              <dd>속도 낮추기·높이기</dd>
              <dt>M · F</dt>
              <dd>거울 · 전체화면 (Esc로 나가기)</dd>
              <dt>N · P</dt>
              <dd>세트리스트 다음·이전 곡</dd>
              <dt>리모컨</dt>
              <dd>이어폰·블루투스 리모컨: 재생/정지, 다음·이전 곡 버튼 = 다음·이전 구간. 발표용 클리커: Page Down/Up = 다음·이전 구간, 화면 가리기(B) = 재생/정지</dd>
            </dl>
            <p className="muted small">아무 곳이나 누르면 닫혀요</p>
          </div>
        </div>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
      {codeEl}
      {gapEl}
      {setListEl}
      {remoteEl}
    </>
  );

  if (immersive) {
    return (
      <div
        className={`player2 immersive${barShown ? ' bar-on' : ''}`}
        onPointerMove={(e) => e.pointerType === 'mouse' && poke()}
        onPointerDown={(e) => e.pointerType === 'mouse' && poke()}
      >
        {stage}
        <div
          className="fs-bar"
          onPointerEnter={() => (barHover.current = true)}
          onPointerLeave={() => (barHover.current = false)}
          onPointerDown={poke}
          aria-hidden={!barShown}
        >
          <Timeline sections={sections} current={current} duration={duration} time={time} loop={loopRange} onSeek={(t) => engine?.seek(t)} />
          <div className="fs-row">
            <button className="fs-btn play" onClick={() => send({ c: 'toggle' })} aria-label={playing ? '일시정지' : '재생'} disabled={!engine}>
              {playing ? <IconPause size={22} /> : <IconPlay size={22} />}
            </button>
            <button className="fs-btn" onClick={() => engine?.nudge(-5)} aria-label="5초 뒤로">
              -5
            </button>
            <button className="fs-btn" onClick={() => engine?.nudge(5)} aria-label="5초 앞으로">
              +5
            </button>
            <span className="fs-time small">
              {fmtTime(time)} / {fmtTime(duration)}
              {statusText ? ` · ${statusText}` : ''}
            </span>
            <div className="fs-secs">
              {sections.map((x, i) => (
                <button key={`${x.start}-${i}`} className={`sec-chip${i === current ? ' on' : ''}${loopingSection(i) ? ' looping' : ''}`} {...chipHandlers(i)} title="누르면 이동, 길게 누르면 반복">
                  {i < 9 && <span className="sec-no">{i + 1}</span>}
                  {x.name}
                </button>
              ))}
            </div>
            <button className="fs-btn" onClick={() => engine?.rateStep(-1)} aria-label="느리게">
              −
            </button>
            <span className="fs-rate small">{s.rate}x</span>
            <button className="fs-btn" onClick={() => engine?.rateStep(1)} aria-label="빠르게">
              +
            </button>
            <button className={`fs-btn${s.mirror ? ' on' : ''}`} onClick={() => engine?.toggleMirror()} aria-pressed={s.mirror} aria-label="거울" title="거울 (M)">
              <IconMirror size={20} />
            </button>
            <button
              className={`fs-btn${s.loopOn ? ' on' : ''}`}
              onClick={() => send(s.loopOn ? { c: 'loopOff' } : { c: 'loopCurrent' })}
              aria-pressed={s.loopOn}
              aria-label={s.loopOn ? '반복 끄기' : '지금 구간 반복'}
              title={s.loopOn ? '반복 끄기' : '지금 구간 반복 (R)'}
            >
              <IconRepeat size={20} />
            </button>
            {fsBtn}
          </div>
        </div>
        {overlays}
      </div>
    );
  }

  return (
    <div className={`player2${wide ? ' wide' : ''}`}>
      <header className="p-head">
        <button className="icon-btn" onClick={() => go(routes.home)} aria-label="처음 화면으로">
          <IconBack />
        </button>
        {titleEdit !== null ? (
          <input
            className="input grow"
            autoFocus
            value={titleEdit}
            maxLength={100}
            aria-label="곡 제목"
            onChange={(e) => setTitleEdit(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') commitTitle();
              if (e.key === 'Escape') setTitleEdit(null);
            }}
          />
        ) : (
          <button className="p-title grow" onClick={() => setTitleEdit(song.project.title)} title="제목 바꾸기">
            <h1>{song.project.title}</h1>
            <span className="muted small">
              {fmtTime(duration)}
              {sections.length ? ` · 구간 ${sections.length}개` : ''} ✎
            </span>
          </button>
        )}
        <button className="btn small ghost" onClick={() => setHelp(true)} aria-label="단축키 보기">
          ?
        </button>
        <button className="icon-btn" onClick={openShareCode} aria-label="공유 코드 만들기" title="공유 코드">
          <IconShare />
        </button>
        {fsBtn}
      </header>
      {uploadEl}
      {setBar}
      {wide ? (
        <div className="p-body">
          <div className="p-main">{stage}</div>
          <aside className="p-side">
            {controls}
            {setCtx && (
              <div className="card side-set">
                <div className="panel-title">{setCtx.setlist.title}</div>
                {setList}
                <div className="muted tiny">곡이 끝나면 {setCtx.setlist.gap ? `${setCtx.setlist.gap}초 쉬고 ` : '바로 '}다음 곡으로 넘어가요 · N/P 키로 다음·이전</div>
              </div>
            )}
          </aside>
        </div>
      ) : (
        <>
          {stage}
          {controls}
        </>
      )}
      {overlays}
    </div>
  );
}

const noopSub = () => () => {};
const EMPTY = {
  settings: { mirror: true, rate: 1, loop: null, loopOn: false, loopCount: 1, loopTimes: 0, loopPad: 0 },
  time: 0,
  playing: false,
  toast: null,
};
const emptySnap = () => EMPTY;

/** 유튜브 플레이어 자리. 거울은 화면을 뒤집어 보여준다 */
function YouTubeSlot({ clock, mirror }: { clock: YouTubeClock; mirror: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => (ref.current ? clock.mount(ref.current) : undefined), [clock]);
  return <div ref={ref} className={`yt-slot${mirror ? ' mirror' : ''}`} />;
}
