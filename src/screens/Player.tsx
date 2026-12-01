import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { go, playSetSong, routes, takeSetAuto, type SetContext } from '../App';
import { ShareCodeDialog } from '../components/ShareCodeDialog';
import { LoopPanel, type Draft } from '../components/LoopPanel';
import { ZoomPanel } from '../components/ZoomPanel';
import { applyRecording, boxAround, fitCam, putKey, removeNear, zoomAt, type ZoomKey } from '../player/zoomPath';
import { followBox } from '../player/follow';
import { makeShareCode } from '../library';
import { IconBack, IconExitFullscreen, IconFullscreen, IconMirror, IconMusic, IconPause, IconPlay, IconRepeat, IconRoute, IconShare, IconZoom } from '../components/Icons';
import { JobBanner } from '../components/JobBanner';
import { Timeline } from '../components/Timeline';
import { useKeepAwake } from '../player/keepAwake';
import { useFullscreen } from '../player/fullscreen';
import { getProject, putProject } from '../core/storage';
import { notifyChanged } from '../projectBus';
import { captureThumb } from '../player/thumb';
import { countAt, eightCountDuration, nearestBeatIndex } from '../core/beats';
import { fmtTime } from '../core/format';
import { toAnalysisJSON } from '../core/io';
import { hasTrackData, memberName, visibleMembers } from '../core/members';
import { leadIds, nextPart, partAt, partShort, TYPE_LABEL } from '../core/parts';
import { makeStageMapper } from '../core/stage';
import { footPoint, TrackResolver } from '../core/tracks';
import type { Member, ProjectRecord } from '../core/types';
import { DemoClock, VideoClock } from '../player/clock';
import { YouTubeClock } from '../player/youtubeClock';
import { YT_DEFAULT_TITLE, youTubeErrorText, youTubeWatchUrl } from '../core/youtube';
import { PlayerEngine, RATES } from '../player/engine';
import { Camera, cropView, drawBoxes, drawFrame, drawMinimap, fitCanvas, fitContain, toScreen, type MiniPoint, type Overlay, type View } from '../player/render';

type Update = (fn: (r: ProjectRecord) => ProjectRecord) => void;

/** 다른 페이지 안에 들어간 웹 링크 화면에서는 파일 저장·공유가 막혀 있어 내보내기 버튼을 숨긴다 */
const canExport = (() => {
  try {
    return window.self === window.top;
  } catch {
    return false;
  }
})();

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
  const duration = record.analysis.project.video.duration;
  const youtubeId = record.analysis.project.video.youtubeId;
  // 세트리스트에서 넘어온 곡: 처음부터 바로 재생
  const [setAuto] = useState(() => (setCtx ? takeSetAuto(setCtx.setlist.id, setCtx.index) : false));
  const resume = setAuto ? { ...(record.playback ?? { rate: 1, mirror: true, selected: null }), t: 0, loop: null, loopOn: false } : record.playback;

  useEffect(() => {
    let e: PlayerEngine | null = null;
    if (youtubeId) {
      e = new PlayerEngine(new YouTubeClock(youtubeId, duration), record.analysis, record.myTrackId, { metronome: false }, resume);
    } else if (record.isDemo) {
      e = new PlayerEngine(new DemoClock(duration), record.analysis, record.myTrackId, { metronome: true }, resume);
    } else if (videoUrl && videoRef.current && videoReady) {
      e = new PlayerEngine(new VideoClock(videoRef.current), record.analysis, record.myTrackId, { metronome: false }, resume);
    }
    setEngine(e);
    if (e && setAuto) void e.togglePlay();
    return () => e?.dispose();
    // 엔진은 영상이 바뀔 때만 새로 만든다. 분석 데이터 변경은 아래 effect에서 전달
    // 유튜브는 길이를 플레이어가 알려줘서 바뀌므로 길이로 다시 만들지 않는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record.isDemo, videoUrl, videoReady, youtubeId, youtubeId ? 0 : duration]);

  useEffect(() => {
    engine?.setAnalysis(record.analysis, record.myTrackId);
  }, [engine, record.analysis, record.myTrackId]);

  // 팀에서 가져온 프로젝트 등 목록 사진이 없으면 영상이 준비됐을 때 한 장 찍어 둔다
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

  // 팀 프로젝트는 영상 주소를 받는 동안 잠시 기다린다
  const needsVideo = !record.isDemo && !youtubeId && !videoUrl && (!record.remote || record.hasVideo || !!videoError);

  return (
    <>
      {!record.isDemo && videoUrl && (
        <video
          ref={videoRef}
          className="hidden-video"
          src={videoUrl}
          crossOrigin={/^https?:/.test(videoUrl) ? 'anonymous' : undefined}
          playsInline
          preload="auto"
          onLoadedData={() => setVideoReady(true)}
          onError={() => setVideoReady(false)}
        />
      )}
      {needsVideo ? (
        <div className="page center-msg">
          <h2>{videoError ? '영상을 열 수 없어요' : '영상 파일을 연결해주세요'}</h2>
          <p className="muted">{videoError ?? '이 기기에 저장된 영상이 없어요. 분석에 쓴 것과 같은 영상 파일을 골라주세요.'}</p>
          {videoError && <p className="muted small">같은 영상 파일이 이 기기에 있으면 아래에서 골라도 돼요.</p>}
          <input type="file" accept="video/*" onChange={(e) => e.target.files?.[0] && void attachVideo(e.target.files[0])} />
          <button className="btn ghost" onClick={() => go(routes.home)}>
            처음으로
          </button>
        </div>
      ) : engine ? (
        <PlayerInner engine={engine} record={record} update={update} setCtx={setCtx} />
      ) : (
        <div className="center-msg">영상 준비 중…</div>
      )}
    </>
  );
}

function PlayerInner({ engine, record, update, setCtx }: { engine: PlayerEngine; record: ProjectRecord; update: Update; setCtx?: SetContext }) {
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot);
  const { settings: s, time, playing } = snap;
  const a = record.analysis;
  const W = a.project.video.width;
  const H = a.project.video.height;
  const duration = engine.clock.duration || a.project.video.duration || 1;
  const yt = engine.clock instanceof YouTubeClock ? engine.clock : null;
  const wide = useMedia('(min-width: 900px) and (orientation: landscape)');

  const members = useMemo(() => visibleMembers(a), [a]);
  const byId = useMemo(() => new Map(a.members.map((m) => [m.trackId, m])), [a.members]);
  const resolver = useMemo(() => new TrackResolver(a), [a]);
  const mapper = useMemo(() => makeStageMapper(a.stage, W, H), [a.stage, W, H]);
  const hasMembers = members.length > 0;
  /** 화면 속 사람 위치(분석 결과)가 있는지 — 없으면 박스·클로즈업·동선은 못 씀 */
  const hasTracks = useMemo(() => hasTrackData(a), [a]);

  // 가로(거울 앞 모드)에서는 클로즈업 대상이 필요하므로 "전체"면 내 멤버 → 첫 멤버
  const followId = s.selected ?? (wide ? (record.myTrackId ?? members[0]?.trackId ?? null) : null);

  const stageRef = useRef<HTMLCanvasElement>(null);
  const closeRef = useRef<HTMLCanvasElement>(null);
  const miniRef = useRef<HTMLCanvasElement>(null);
  const countRef = useRef<HTMLDivElement>(null);
  const nextCountRef = useRef<HTMLDivElement>(null);
  const stageCam = useRef(new Camera());
  const closeCam = useRef(new Camera());

  // 그리기에 필요한 최신 값 (rAF 루프에서 읽음)
  /** 따라가기가 다른 사람에게 가 있을 때 바로잡는 중인 멤버 (화면에서 올바른 사람을 눌러 고른다) */
  const [pickFor, setPickFor] = useState<number | null>(null);
  const memberIds = useMemo(() => members.map((m) => m.trackId), [members]);

  // ───── 직접 확대 ─────
  const zoomKeys = useMemo(() => (record.zoom ?? []) as ZoomKey[], [record.zoom]);
  const [zoomEdit, setZoomEdit] = useState(false);
  const zoomActive = zoomKeys.length > 0 && (record.zoomOn ?? true) && !zoomEdit;
  const [zoomSize, setZoomSize] = useState(() => {
    const k = zoomKeys[zoomKeys.length - 1];
    return k ? Math.max(0.2, Math.min(1, Math.round((k[4] / H) * 20) / 20)) : 0.5;
  });
  const [recording, setRecording] = useState(false);
  const recBuf = useRef<ZoomKey[]>([]);
  const dragRef = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const editRef = useRef<HTMLCanvasElement>(null);
  const ytZoomRef = useRef<HTMLDivElement>(null);
  const setZoomKeys = (fn: (k: ZoomKey[]) => ZoomKey[]) => update((r) => ({ ...r, zoom: fn((r.zoom ?? []) as ZoomKey[]) }));

  const live = useRef({ s, members, memberIds, resolver, mapper, followId, wide, a, pickFor, zoomKeys, zoomActive, zoomEdit, zoomSize });
  live.current = { s, members, memberIds, resolver, mapper, followId, wide, a, pickFor, zoomKeys, zoomActive, zoomEdit, zoomSize };

  useEffect(() => {
    stageCam.current.reset();
  }, [s.selected, wide]);
  useEffect(() => {
    closeCam.current.reset();
  }, [followId]);

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const videoEl = engine.clock instanceof VideoClock ? (document.querySelector('video.hidden-video') as HTMLVideoElement | null) : null;
    const stopFrame = engine.clock.onFrame(() => engine.tick());

    const overlaysAt = (t: number, focus: number | null): Overlay[] => {
      const L = live.current;
      const out: Overlay[] = [];
      for (const m of L.members) {
        const box = L.resolver.box(m.trackId, t);
        if (!box) continue;
        out.push({
          id: m.trackId,
          name: memberName(m),
          color: m.color,
          box,
          emphasis: focus === null ? 'normal' : focus === m.trackId ? 'focus' : 'dim',
        });
      }
      return out;
    };

    const frame = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const t = engine.tick();
      const L = live.current;
      const src = videoEl ? ({ kind: 'video', el: videoEl } as const) : ({ kind: 'demo', t } as const);

      // 메인 무대
      const sc = stageRef.current && fitCanvas(stageRef.current);
      if (sc) {
        // 사람 바꾸기·확대 편집 중에는 전체 무대를 보여 준다
        const cropId = L.wide || L.pickFor !== null || L.zoomEdit ? null : L.s.selected;
        let view = fitContain(sc.cw, sc.ch, W, H, L.s.mirror);
        const zb = L.zoomActive && L.pickFor === null ? zoomAt(L.zoomKeys, t) : null;
        if (zb) view = cropView(sc.cw, sc.ch, fitCam(zb, sc.cw, sc.ch, W, H), L.s.mirror);
        else if (cropId !== null) {
          // 다른 사람과 붙어 있으면 둘 다 담기게 넓혀서 (헷갈리는 순간 엉뚱한 사람만 비추지 않게)
          const b = followBox(L.resolver, L.memberIds, cropId, t);
          const cam = stageCam.current.update(b ? stageCam.current.target(b, sc.cw, sc.ch, W, H) : null, dt);
          if (cam) view = cropView(sc.cw, sc.ch, cam, L.s.mirror);
        }
        drawFrame(sc.ctx, view, src, W, H);
        drawBoxes(sc.ctx, view, overlaysAt(t, L.s.selected), { labels: true });
      }

      // 유튜브 확대: 플레이어를 통째로 키워 옮긴다 (영상 화면을 직접 그릴 수 없어서)
      const yz = ytZoomRef.current;
      if (yz) {
        const zb = L.zoomActive && L.pickFor === null ? zoomAt(L.zoomKeys, t) : null;
        let tf = '';
        if (zb) {
          const cw = yz.clientWidth;
          const ch = yz.clientHeight;
          const vf = fitContain(cw, ch, W, H, false);
          const vz = cropView(cw, ch, fitCam(zb, cw, ch, W, H), false);
          const k = vz.s / vf.s;
          // 거울이면 안쪽 플레이어가 좌우로 뒤집혀 있으므로 뒤집힌 화면 기준으로 옮긴다
          const tx = L.s.mirror ? cw - vz.ox - k * (cw - vf.ox) : vz.ox - k * vf.ox;
          const ty = vz.oy - k * vf.oy;
          tf = `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px) scale(${k.toFixed(4)})`;
        }
        if (yz.style.transform !== tf) yz.style.transform = tf;
      }

      // 확대 편집: 지금 확대 위치·긋는 박스·기록 경로
      const ec = editRef.current && fitCanvas(editRef.current);
      if (ec) {
        const v = fitContain(ec.cw, ec.ch, W, H, L.s.mirror);
        ec.ctx.clearRect(0, 0, ec.cw, ec.ch);
        const rect = (b: { x: number; y: number; w: number; h: number }, v: View) => {
          const [x1, y1] = toScreen(v, b.x, b.y);
          const [x2, y2] = toScreen(v, b.x + b.w, b.y + b.h);
          return [Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1)] as const;
        };
        const cur = zoomAt(L.zoomKeys, t);
        const g = ec.ctx;
        if (cur) {
          // 실제로 보일 영역 (화면 비율에 맞춰 넓힌 것)
          const cam = fitCam(cur, ec.cw, ec.ch, W, H);
          const vw = (cam.vh * ec.cw) / ec.ch;
          const [x, y, w, h] = rect({ x: cam.cx - vw / 2, y: cam.cy - cam.vh / 2, w: vw, h: cam.vh }, v);
          g.fillStyle = 'rgba(0,0,0,0.45)';
          g.fillRect(0, 0, ec.cw, ec.ch);
          g.clearRect(x, y, w, h);
          g.strokeStyle = '#C6F432';
          g.lineWidth = 2;
          g.setLineDash([6, 5]);
          g.strokeRect(x, y, w, h);
          g.setLineDash([]);
          const near = L.zoomKeys.some((k) => Math.abs(k[0] - t) <= 0.15);
          const [bx, by, bw, bh] = rect(cur, v);
          g.strokeStyle = near ? '#C6F432' : 'rgba(198,244,50,0.6)';
          g.lineWidth = near ? 3 : 1.5;
          g.strokeRect(bx, by, bw, bh);
        }
        const rb = recBuf.current;
        if (rb.length > 1) {
          g.strokeStyle = '#FF6FAE';
          g.lineWidth = 3;
          g.beginPath();
          rb.forEach((k, i) => {
            const [px, py] = toScreen(v, k[1] + k[3] / 2, k[2] + k[4] / 2);
            if (i) g.lineTo(px, py);
            else g.moveTo(px, py);
          });
          g.stroke();
        }
        const d = dragRef.current;
        if (d) {
          g.strokeStyle = '#ffffff';
          g.lineWidth = 2;
          g.strokeRect(Math.min(d.x0, d.x1), Math.min(d.y0, d.y1), Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
        }
      }

      // 클로즈업 (가로)
      const cc = closeRef.current && fitCanvas(closeRef.current);
      if (cc) {
        const id = L.followId;
        const b = id !== null ? followBox(L.resolver, L.memberIds, id, t) : null;
        const cam = closeCam.current.update(b ? closeCam.current.target(b, cc.cw, cc.ch, W, H, 1.25) : null, dt);
        const view = cam ? cropView(cc.cw, cc.ch, cam, L.s.mirror) : fitContain(cc.cw, cc.ch, W, H, L.s.mirror);
        drawFrame(cc.ctx, view, src, W, H);
      }

      // 동선 미니맵
      const mc = miniRef.current && fitCanvas(miniRef.current);
      if (mc) {
        const ahead = eightCountDuration(L.a.beats);
        const pts: MiniPoint[] = [];
        const focus = L.followId ?? L.s.selected;
        for (const m of L.members) {
          const b = L.resolver.box(m.trackId, t);
          if (!b) continue;
          const [u, v] = L.mapper(...footPoint(b));
          const nb = L.resolver.box(m.trackId, Math.min(duration, t + ahead));
          const next = nb ? L.mapper(...footPoint(nb)) : undefined;
          const tail: [number, number][] = [];
          for (let k = 2; k >= 0; k -= 0.25) {
            const pb = L.resolver.box(m.trackId, t - k);
            if (pb) tail.push(L.mapper(...footPoint(pb)));
          }
          const isFocus = focus === m.trackId;
          pts.push({ id: m.trackId, color: m.color, u, v, next: focus === null || isFocus ? next : undefined, tail, focus: isFocus });
        }
        drawMinimap(mc.ctx, mc.cw, mc.ch, pts, L.s.mirror);
      }

      // 카운트 (DOM 직접 갱신)
      const c = countAt(L.a.beats, t);
      if (countRef.current) {
        const txt = c === null ? '' : String(c);
        if (countRef.current.textContent !== txt) countRef.current.textContent = txt;
      }
      if (nextCountRef.current) {
        const txt = c === null ? '' : [1, 2, 3].map((k) => ((c - 1 + k) % 8) + 1).join(L.wide ? ' ' : ' · ');
        if (nextCountRef.current.textContent !== txt) nextCountRef.current.textContent = txt;
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      stopFrame();
    };
  }, [engine, W, H, duration]);

  // 화면 꺼짐 방지: 거울 앞 모드이거나 재생 중일 때
  useKeepAwake(wide || playing);

  // 이어보기: 위치·속도·거울·반복 구간을 5초마다, 화면을 떠날 때 저장
  useEffect(() => {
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

  // 무대 화면 누르기: 한 번 = 재생/정지, 왼쪽·오른쪽 두 번 = 5초 뒤로·앞으로, 가운데 두 번 = 거울
  const [ripple, setRipple] = useState<{ side: 'l' | 'c' | 'r'; text: string; id: number } | null>(null);
  const tapRef = useRef<{ t: number; timer: number } | null>(null);
  const showRipple = (side: 'l' | 'c' | 'r', text: string) => {
    const id = Date.now();
    setRipple({ side, text, id });
    window.setTimeout(() => setRipple((cur) => (cur && cur.id === id ? null : cur)), 650);
  };
  /** 사람 바꾸기: 화면에서 누른 곳의 사람을 지금부터 이 멤버로 (원본 추적은 그대로, 교환 기록만 더함) */
  function pickPerson(px: number, py: number, rw: number, rh: number) {
    const id = pickFor;
    if (id === null) return;
    const t = engine.clock.currentTime();
    // 전체 무대 화면 좌표 → 영상 좌표 (거울이면 좌우 반대)
    const v = fitContain(rw, rh, W, H, s.mirror);
    const sx = s.mirror ? rw - px : px;
    const x = (sx - v.ox) / v.s;
    const y = (py - v.oy) / v.s;
    // 누른 곳을 담은 박스 중 가장 작은 것 (멤버 아닌 ID도 고를 수 있음)
    let hit: number | null = null;
    let area = Infinity;
    for (const k of Object.keys(a.tracks.data).map(Number)) {
      const b = resolver.box(k, t);
      if (!b || x < b.x || x > b.x + b.w || y < b.y || y > b.y + b.h) continue;
      if (b.w * b.h < area) {
        area = b.w * b.h;
        hit = k;
      }
    }
    const who = memberName(byId.get(id), id);
    if (hit === null) {
      showToast('사람 박스를 눌러주세요');
      return;
    }
    setPickFor(null);
    if (hit === id) {
      showToast(`이 사람이 이미 ${who}예요`);
      return;
    }
    update((r) => ({ ...r, analysis: { ...r.analysis, idFixes: [...r.analysis.idFixes, { at: Math.round(t * 100) / 100, swap: [id, hit!] as [number, number] }] } }));
    showToast(`${fmtTime(t)}부터 이 사람을 ${who}(으)로 바꿨어요. 멤버·파트 화면의 교환 기록에서 되돌릴 수 있어요.`);
  }
  const startPick = (id: number) => {
    if (!engine.clock.paused) void engine.togglePlay();
    setPickFor(id);
  };
  // ───── 직접 확대 편집: 멈춤 = 박스 긋기/누르기, 재생 중 = 누른 채 따라가며 기록 ─────
  const toVideo = (el: HTMLElement, cx: number, cy: number) => {
    const r = el.getBoundingClientRect();
    const px = cx - r.left;
    const py = cy - r.top;
    const v = fitContain(r.width, r.height, W, H, s.mirror);
    const sx = s.mirror ? r.width - px : px;
    return { px, py, x: (sx - v.ox) / v.s, y: (py - v.oy) / v.s, scale: v.s };
  };
  const recBox = (x: number, y: number): ZoomKey => {
    const b = boxAround(x, y, zoomSize * H, W, H);
    return [engine.clock.currentTime(), b.x, b.y, b.w, b.h];
  };
  const editHandlers = {
    onPointerDown: (e: React.PointerEvent<HTMLCanvasElement>) => {
      e.stopPropagation();
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const p = toVideo(e.currentTarget, e.clientX, e.clientY);
      if (!engine.clock.paused) {
        recBuf.current = [recBox(p.x, p.y)];
        setRecording(true);
      } else dragRef.current = { x0: p.px, y0: p.py, x1: p.px, y1: p.py };
    },
    onPointerMove: (e: React.PointerEvent<HTMLCanvasElement>) => {
      const p = toVideo(e.currentTarget, e.clientX, e.clientY);
      if (recBuf.current.length) {
        const k = recBox(p.x, p.y);
        const last = recBuf.current[recBuf.current.length - 1];
        if (k[0] - last[0] >= 0.05) recBuf.current.push(k);
        else if (k[0] < last[0] - 0.5) recBuf.current = [k]; // 반복 등으로 뒤로 돌아가면 새로
      } else if (dragRef.current) {
        dragRef.current.x1 = p.px;
        dragRef.current.y1 = p.py;
      }
    },
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
      e.stopPropagation();
      if (recBuf.current.length) {
        const rec = recBuf.current;
        recBuf.current = [];
        setRecording(false);
        if (rec.length >= 2) {
          setZoomKeys((k) => applyRecording(k, rec));
          showToast(`${fmtTime(rec[0][0])}–${fmtTime(rec[rec.length - 1][0])} 확대 경로를 기록했어요`);
        }
        return;
      }
      const d = dragRef.current;
      dragRef.current = null;
      if (!d) return;
      const el = e.currentTarget;
      const r = el.getBoundingClientRect();
      const a0 = toVideo(el, r.left + d.x0, r.top + d.y0);
      const a1 = toVideo(el, r.left + d.x1, r.top + d.y1);
      const t = engine.clock.currentTime();
      if (Math.abs(d.x1 - d.x0) >= 24 && Math.abs(d.y1 - d.y0) >= 24) {
        const x = Math.max(0, Math.min(a0.x, a1.x));
        const y = Math.max(0, Math.min(a0.y, a1.y));
        const w = Math.min(W, Math.max(a0.x, a1.x)) - x;
        const h = Math.min(H, Math.max(a0.y, a1.y)) - y;
        if (w < 10 || h < 10) return;
        setZoomKeys((k) => putKey(k, [t, x, y, w, h]));
        setZoomSize(Math.max(0.2, Math.min(1, Math.round((h / H) * 20) / 20)));
      } else {
        // 한 번 누르기: 지금 확대 크기 그대로 그 자리로
        const cur = zoomAt(zoomKeys, t);
        const b = cur ? { ...cur, x: a1.x - cur.w / 2, y: a1.y - cur.h / 2 } : boxAround(a1.x, a1.y, zoomSize * H, W, H);
        setZoomKeys((k) => putKey(k, [t, b.x, b.y, b.w, b.h]));
      }
    },
    onPointerCancel: () => {
      recBuf.current = [];
      dragRef.current = null;
      setRecording(false);
    },
  };
  const openZoomEdit = () => {
    setPickFor(null);
    setZoomEdit(true);
  };
  const toggleZoom = () => {
    if (!zoomKeys.length) {
      openZoomEdit();
      showToast('먼저 볼 곳을 정해주세요. 멈추고 화면에 박스를 그으면 돼요');
      return;
    }
    update((r) => ({ ...r, zoomOn: !(r.zoomOn ?? true) }));
  };
  const keyZoom = useRef<(() => void) | null>(null);
  keyZoom.current = toggleZoom;
  const editLayer = zoomEdit && <canvas ref={editRef} className="zoom-edit-layer" {...editHandlers} onClick={(e) => e.stopPropagation()} />;
  const zoomPanelEl = zoomEdit && (
    <ZoomPanel
      count={zoomKeys.length}
      size={zoomSize}
      onSize={setZoomSize}
      playing={playing}
      recording={recording}
      nearKey={zoomKeys.some((k) => Math.abs(k[0] - time) <= 0.5)}
      onDeleteHere={() => setZoomKeys((k) => removeNear(k, engine.clock.currentTime()))}
      onClear={() => update((r) => ({ ...r, zoom: [] }))}
      onDone={() => {
        setZoomEdit(false);
        if (zoomKeys.length) update((r) => ({ ...r, zoomOn: true }));
      }}
    />
  );

  const pickBar = pickFor !== null && (
    <div className="pick-bar" role="status">
      <span>올바른 {memberName(byId.get(pickFor), pickFor)}을(를) 화면에서 눌러주세요</span>
      <button className="btn small ghost" onClick={() => setPickFor(null)}>
        취소
      </button>
    </div>
  );

  const stageGestures = {
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
      if ((e.target as HTMLElement).closest('button,select,label,a')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const rect = e.currentTarget.getBoundingClientRect();
      if (pickFor !== null) {
        pickPerson(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height);
        return;
      }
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
  const rippleEl = ripple && (
    <div key={ripple.id} className={`ripple ${ripple.side}`} aria-hidden="true">
      {ripple.text}
    </div>
  );
  const countInEl = snap.countIn !== null && (
    <div className="countin" role="status" aria-live="assertive">
      {snap.countIn}
    </div>
  );

  // PC 키보드 단축키
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.key === ' ') {
        e.preventDefault();
        void engine.togglePlay();
      } else if (e.key === 'ArrowLeft') engine.nudge(e.shiftKey ? -10 : -5);
      else if (e.key === 'ArrowRight') engine.nudge(e.shiftKey ? 10 : 5);
      else if (e.key === ',') engine.nudge(-10);
      else if (e.key === '.') engine.nudge(10);
      else if (e.key === 'm' || e.key === 'M') engine.toggleMirror();
      else if (e.key === '?') setHelp((h) => !h);
      else if (e.key === 'l' || e.key === 'L') keyLoop.current?.();
      else if (e.key === 'z' || e.key === 'Z') keyZoom.current?.();
      else if (e.key === 'n' || e.key === 'N') keyNav.current?.(1);
      else if (e.key === 'p' || e.key === 'P') keyNav.current?.(-1);
      else if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) void fsToggleRef.current();
      else if (e.key === '[' || e.key === ']') {
        const i = RATES.indexOf(engine.settings.rate);
        const n = RATES[Math.max(0, Math.min(RATES.length - 1, i + (e.key === ']' ? 1 : -1)))];
        engine.setRate(n);
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [engine]);

  const [help, setHelp] = useState(false);
  /** 구간 반복 패널 열기·닫기 (L 키) */
  const keyLoop = useRef<(() => void) | null>(null);
  /** 세트리스트 이전·다음 곡 (N·P 키) */
  const keyNav = useRef<((d: number) => void) | null>(null);
  // 토스트
  const [toast, setToast] = useState<string | null>(null);
  const [toastAt, setToastAt] = useState(0);
  const showToast = useMemo(() => (msg: string) => {
    setToast(msg);
    setToastAt(performance.now());
  }, []);
  useEffect(() => {
    if (snap.toast) showToast(snap.toast.msg);
  }, [snap.toast, showToast]);
  useEffect(() => {
    if (!toastAt) return;
    const h = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(h);
  }, [toastAt]);
  const fs = useFullscreen(showToast);

  // 유튜브 플레이어 상태 (길이·제목 저장, 오류, 직접 눌러야 하는 기기)
  const [ytTap, setYtTap] = useState(false);
  const [ytErr, setYtErr] = useState<string | null>(null);
  useEffect(() => {
    if (!yt) return;
    return yt.onEvent((ev) => {
      if (ev.type === 'ready') {
        update((r) => {
          const pj = r.analysis.project;
          const needDur = ev.duration > 0 && Math.abs(pj.video.duration - ev.duration) > 0.5;
          const needTitle = !!ev.title && pj.title === YT_DEFAULT_TITLE;
          if (!needDur && !needTitle) return r;
          return {
            ...r,
            analysis: {
              ...r.analysis,
              project: { ...pj, title: needTitle ? ev.title! : pj.title, video: { ...pj.video, duration: needDur ? ev.duration : pj.video.duration } },
            },
          };
        });
      } else if (ev.type === 'error') setYtErr(youTubeErrorText(ev.code));
      else if (ev.type === 'timeout')
        setYtErr('유튜브 플레이어를 불러오지 못했어요. 인터넷 연결을 확인해주세요. 이 화면에서 유튜브가 막혀 있다면 Windows 앱이나 브라우저 주소로 열어주세요.');
      else if (ev.type === 'needTap') {
        setYtTap(true);
        showToast('유튜브 화면의 ▶를 한 번 눌러주세요. 그다음부터는 아래 버튼으로 조작돼요');
      } else if (ev.type === 'playing') {
        setYtTap(false);
        setYtErr(null);
      }
    });
  }, [yt, update, showToast]);
  const stageView = yt ? (
    <>
      <YouTubeStage clock={yt} mirror={s.mirror} passThrough={ytTap} zoomRef={ytZoomRef} />
      {ytErr && (
        <div className="yt-error" role="alert">
          <p>{ytErr}</p>
          <a className="btn small" href={youTubeWatchUrl(yt.videoId)} target="_blank" rel="noreferrer">
            유튜브에서 열기
          </a>
          {setCtx && setCtx.index + 1 < setCtx.songs.length && (
            <button className="btn small primary" onClick={() => playSetSong(setCtx.setlist.id, setCtx.index + 1)}>
              다음 곡으로 넘기기
            </button>
          )}
        </div>
      )}
    </>
  ) : (
    <canvas ref={stageRef} className="stage-canvas" />
  );
  const fsToggleRef = useRef(fs.toggle);
  fsToggleRef.current = fs.toggle;
  const fsBtn = (
    <button
      className={`icon-btn${fs.on ? ' on' : ''}`}
      onClick={() => void fs.toggle()}
      aria-pressed={fs.on}
      aria-label={fs.on ? '전체화면 끄기' : '전체화면'}
      title={fs.on ? '전체화면 끄기 (F)' : '전체화면 (F)'}
    >
      {fs.on ? <IconExitFullscreen /> : <IconFullscreen />}
    </button>
  );

  const part = partAt(a.parts, time);
  const next = nextPart(a.parts, time);
  const loopPart = s.loop ? partAt(a.parts, s.loop.a + 0.01) : null;

  function calibrateOne() {
    const beats = a.beats;
    if (!beats) {
      engine.toast('박자 정보가 없어요. 멤버 지정 화면에서 BPM을 넣어주세요.');
      return;
    }
    const i = nearestBeatIndex(beats.times, engine.clock.currentTime());
    if (i < 0) return;
    update((r) => ({ ...r, analysis: { ...r.analysis, beats: { ...beats, countOneAt: beats.times[i] } } }));
    engine.toast('지금 박자를 1로 맞췄어요.');
  }

  async function share() {
    const json = JSON.stringify(toAnalysisJSON(a));
    const name = `${a.project.title.replace(/[\\/:*?"<>|]/g, '_')}.mirrorstep.json`;
    const file = new File([json], name, { type: 'application/json' });
    try {
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: a.project.title });
        return;
      }
    } catch {
      /* 공유 취소 → 다운로드로 */
    }
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    URL.revokeObjectURL(url);
    engine.toast('분석 파일을 내보냈어요. 영상은 포함되지 않아요.');
  }

  // ───── 구간 반복 상태 ─────
  const [loopOpen, setLoopOpen] = useState(() => engine.settings.loopOn);
  const [draft, setDraft] = useState<Draft>(() => {
    const l = engine.settings.loopOn ? engine.settings.loop : null;
    return l ? { a: l.a, b: l.b } : { a: null, b: null };
  });
  const [picking, setPicking] = useState<'a' | 'b' | null>(null);
  const clampT = (t: number) => Math.round(Math.max(0, Math.min(duration, t)) * 10) / 10;
  const applyDraft = (d: Draft) => {
    setDraft(d);
    if (d.a !== null && d.b !== null) engine.setLoop(d.a, d.b);
    else engine.stopLoop();
  };
  const setPoint = (which: 'a' | 'b', raw: number) => {
    const t = clampT(raw);
    if (which === 'a') {
      // 시작이 끝을 넘으면 끝을 다시 정하게
      const b = draft.b !== null && draft.b - t >= 0.3 ? draft.b : null;
      if (draft.b !== null && b === null) showToast('시작이 끝보다 뒤라서 끝을 다시 정해주세요');
      applyDraft({ a: t, b });
    } else {
      if (draft.a === null) {
        showToast('시작을 먼저 정해주세요');
        return;
      }
      if (t - draft.a < 0.3) {
        showToast('끝은 시작보다 뒤여야 해요');
        return;
      }
      applyDraft({ a: draft.a, b: t });
    }
  };
  const openLoop = () => {
    setLoopOpen(true);
    if (draft.a !== null && draft.b !== null) engine.setLoop(draft.a, draft.b);
  };
  const closeLoop = () => {
    setLoopOpen(false);
    setPicking(null);
    engine.stopLoop();
  };
  const toggleLoopPanel = () => (loopOpen ? closeLoop() : openLoop());
  keyLoop.current = toggleLoopPanel;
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
    } else engine.seek(t);
  };
  // 반복 중 바뀐 구간(저장한 구간 누르기 등)을 패널에 맞춘다
  useEffect(() => {
    if (s.loopOn && s.loop) setDraft((d) => (d.a === s.loop!.a && d.b === s.loop!.b ? d : { a: s.loop!.a, b: s.loop!.b }));
  }, [s.loopOn, s.loop]);

  function saveLoop() {
    if (!s.loop) return;
    // 이름은 구간의 파트 이름으로 자동 지정 (웹 링크에서는 입력 창을 띄울 수 없음)
    const name = loopPart ? partShort(loopPart, byId) : `구간 ${a.loops.length + 1}`;
    update((r) => ({ ...r, analysis: { ...r.analysis, loops: [...r.analysis.loops, { name, start: s.loop!.a, end: s.loop!.b }] } }));
    engine.toast(`"${name}" 구간을 저장했어요.`);
  }

  const loopSaved = !!s.loop && a.loops.some((l) => Math.abs(l.start - s.loop!.a) < 0.05 && Math.abs(l.end - s.loop!.b) < 0.05);
  const nowPartLabel = part ? (part.type === 'all' ? partShort(part, byId) : `${partShort(part, byId)}`) : null;
  const myName = record.myTrackId !== undefined ? memberName(byId.get(record.myTrackId), record.myTrackId) : null;
  const legendMember = (s.selected ?? record.myTrackId) !== undefined && (s.selected ?? record.myTrackId) !== null ? byId.get((s.selected ?? record.myTrackId)!) : undefined;

  const timeline = (
    <Timeline
      parts={a.parts}
      duration={duration}
      time={time}
      loop={loopOpen && draft.a !== null && draft.b !== null ? { a: draft.a, b: draft.b } : null}
      loopOn={loopOpen}
      byId={byId}
      focusId={s.selected ?? record.myTrackId ?? null}
      onSeek={onBarTap}
      mark={loopOpen && draft.a !== null && draft.b === null ? draft.a : null}
      ticks={zoomEdit ? zoomKeys.map((k) => k[0]) : undefined}
    />
  );

  // 짧게 잡힌 ID(합치기 전)는 인원 수에 넣지 않는다
  const subtitle = `${record.analyzed ? `${visibleMembers(a, false).length}인 · ` : ''}${fmtTime(duration)} · ${record.analyzed ? '분석 완료' : '영상만'}`;
  const back = () => go(routes.home);
  const toSetup = () => go(routes.setup(record.id));

  // ───── 구간 반복 패널: 지금 위치로 찍기 ±0.5초, 시간 입력, 바에서 차례로 고르기 ─────
  const [renaming, setRenaming] = useState<{ i: number; text: string } | null>(null);
  const commitRename = () => {
    if (!renaming) return;
    const name = renaming.text.trim();
    if (name) update((r) => ({ ...r, analysis: { ...r.analysis, loops: r.analysis.loops.map((l, j) => (j === renaming.i ? { ...l, name } : l)) } }));
    setRenaming(null);
  };
  const loopsEl = a.loops.length > 0 && (
    <div className="loops">
      {a.loops.map((l, i) => {
        const on = s.loopOn && s.loop && Math.abs(s.loop.a - l.start) < 0.05 && Math.abs(s.loop.b - l.end) < 0.05;
        if (renaming?.i === i)
          return (
            <span key={i} className="loop-chip on">
              <input
                className="loop-name-input"
                autoFocus
                value={renaming.text}
                maxLength={30}
                aria-label="구간 이름"
                onChange={(e) => setRenaming({ i, text: e.target.value })}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') commitRename();
                  if (e.key === 'Escape') setRenaming(null);
                }}
              />
            </span>
          );
        return (
          <span key={i} className={`loop-chip${on ? ' on' : ''}`}>
            <button
              onClick={() => {
                setLoopOpen(true);
                setPicking(null);
                applyDraft({ a: l.start, b: l.end });
              }}
              title="이 구간 반복"
            >
              {l.name} <span className="muted">{fmtTime(l.start)}–{fmtTime(l.end)}</span>
            </button>
            <button className="x" aria-label={`${l.name} 이름 바꾸기`} title="이름 바꾸기" onClick={() => setRenaming({ i, text: l.name })}>
              ✎
            </button>
            <button
              className="x"
              aria-label={`${l.name} 삭제`}
              onClick={() => update((r) => ({ ...r, analysis: { ...r.analysis, loops: r.analysis.loops.filter((_, j) => j !== i) } }))}
            >
              ×
            </button>
          </span>
        );
      })}
    </div>
  );
  const loopPanelEl = loopOpen && (
    <LoopPanel
      draft={draft}
      picking={picking}
      loopOn={s.loopOn}
      loopCount={s.loopCount}
      onStart={(t) => setPoint('a', t)}
      onEnd={(t) => setPoint('b', t)}
      onNowStart={() => setPoint('a', engine.clock.currentTime())}
      onNowEnd={() => setPoint('b', engine.clock.currentTime())}
      onPick={() => setPicking((p) => (p ? null : 'a'))}
      onClose={closeLoop}
      saveButton={
        s.loopOn && !loopSaved ? (
          <button className="loop-chip add" onClick={saveLoop}>
            + 이 구간 저장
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
      note={a.project.video.youtubeId ? undefined : '영상 파일로 연 곡이라 받은 사람도 같은 영상 파일이 있어야 해요 (이름·파트·구간만 전달돼요).'}
      onClose={() => setCodeDlg(null)}
      extra={
        canExport ? (
          <button className="link small" onClick={() => void share()}>
            분석 파일(JSON)로 내보내기
          </button>
        ) : undefined
      }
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
    if (!setCtx || !was || playing || s.loopOn || s.myPartOnly) return;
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
  const setListEl = setListOpen && setCtx && (
    <div className="help-overlay" role="dialog" aria-label="세트리스트" onClick={() => setSetListOpen(false)}>
      <div className="card" onClick={(e) => e.stopPropagation()}>
        <h2>{setCtx.setlist.title}</h2>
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
                <span className="set-no">{i + 1}</span> {x.title}
              </button>
            </li>
          ))}
        </ol>
        <button className="btn ghost block" onClick={() => setSetListOpen(false)}>
          닫기
        </button>
      </div>
    </div>
  );

  const toastEl = toast && (
    <div className="toast" role="status">
      {toast}
    </div>
  );

  if (wide) {
    const follow: Member | undefined = followId !== null ? byId.get(followId) : undefined;
    const closeCaption = (() => {
      if (!follow) return '';
      let now = '';
      if (part) {
        if (part.type === 'all') now = '지금 전원 파트';
        else if (part.trackIds.includes(follow.trackId)) now = `지금 ${TYPE_LABEL[part.type]} 파트`;
        else now = `지금 ${partShort(part, byId)} 파트`;
      }
      const nx = next ? `다음: ${partShort(next, byId)} (${fmtTime(next.start)})` : '';
      return [now, nx].filter(Boolean).join(' · ');
    })();
    return (
      <div className="wide">
        <header className="wide-head">
          <button className="icon-btn" onClick={back} aria-label="처음 화면으로">
            <IconBack />
          </button>
          <h1 className="wide-title">{a.project.title}</h1>
          <button className="btn small" onClick={toSetup}>
            멤버·파트
          </button>
          <button className={`btn small${zoomEdit ? ' primary' : ''}`} onClick={() => (zoomEdit ? setZoomEdit(false) : openZoomEdit())}>
            확대 위치 편집
          </button>
          <span className="muted small">거울 앞 모드 · 화면이 꺼지지 않아요</span>
          <button className="btn small ghost" onClick={() => setHelp(true)} aria-label="단축키 보기">
            ?
          </button>
          <div className="grow" />
          <button className={`toggle${s.mirror ? ' on' : ''}`} onClick={() => engine.toggleMirror()} aria-pressed={s.mirror}>
            거울모드 {s.mirror ? '켬' : '끔'}
          </button>
          <button className="icon-btn" onClick={openShareCode} aria-label="공유 코드 만들기" title="공유 코드">
            <IconShare />
          </button>
          {fsBtn}
        </header>
        <JobBanner projectId={record.id} />
        {setBar}
        <div className="wide-body">
          <section className="panel stage-panel" {...stageGestures}>
            {stageView}
            {editLayer}
            {countInEl}
            {rippleEl}
            <div className="badge dark tl">
              {zoomEdit ? '확대 위치 편집' : zoomActive ? '직접 확대' : '전체 무대'} · {s.rate}x
            </div>
            {pickBar}
            <button className="count-box wide-count" onClick={calibrateOne} title="누르면 지금 박을 1로 맞춰요">
              <div ref={countRef} className="count-big" />
              <div ref={nextCountRef} className="count-next" />
            </button>
          </section>
          <aside className="wide-side">
            <section className="panel close-panel" style={{ borderColor: follow?.color ?? 'transparent' }}>
              {hasTracks ? (
                <>
                  <canvas ref={closeRef} className="stage-canvas" />
                  <label className="follow-badge" style={{ background: follow?.color }}>
                    <select value={followId ?? ''} onChange={(e) => engine.select(e.target.value === '' ? null : Number(e.target.value))} aria-label="따라갈 멤버">
                      {members.map((m) => (
                        <option key={m.trackId} value={m.trackId}>
                          {memberName(m)} 따라가기
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="close-caption small">{closeCaption}</div>
                  {followId !== null && pickFor === null && (
                    <button className="badge dark swap-person close-swap" onClick={() => startPick(followId)} title="따라가는 사람이 틀렸으면 눌러서 바로잡기">
                      사람 바꾸기
                    </button>
                  )}
                </>
              ) : (
                setCtx ? (
                <div className="side-set">
                  <div className="panel-title">{setCtx.setlist.title}</div>
                  <ol className="set-list">
                    {setCtx.songs.map((x, i) => (
                      <li key={`${x.id}-${i}`}>
                        <button className={`set-jump${i === setCtx.index ? ' on' : ''}`} onClick={() => playSetSong(setCtx.setlist.id, i)}>
                          <span className="set-no">{i + 1}</span> <span className="set-name">{x.title}</span>
                        </button>
                      </li>
                    ))}
                  </ol>
                  <div className="muted tiny">곡이 끝나면 {setCtx.setlist.gap ? `${setCtx.setlist.gap}초 쉬고 ` : '바로 '}다음 곡으로 넘어가요 · N/P 키로 다음·이전</div>
                </div>
                ) : (
                <div className="center-msg small muted">
                  {yt
                    ? '유튜브 영상은 옆 화면 클로즈업을 쓸 수 없어요. 내 자리를 크게 보려면 위의 "확대 위치 편집"으로 볼 곳을 정하면 왼쪽 화면이 확대돼요.'
                    : '자동 따라가기는 꺼져 있어요. 내 자리를 크게 보려면 위의 "확대 위치 편집"으로 볼 곳을 직접 정해주세요.'}
                </div>
                )
              )}
            </section>
            <section className="panel mini-panel">
              <div className="panel-title">동선 · 위에서 본 무대</div>
              {hasTracks ? <canvas ref={miniRef} className="mini-canvas" /> : <div className="muted small">분석 데이터가 필요해요.</div>}
              <div className="muted tiny">객석 쪽 ↓ · 점선 = 다음 8카운트 이동{s.mirror ? ' · 거울 기준' : ''}</div>
            </section>
          </aside>
        </div>
        {(loopPanelEl || loopsEl || zoomPanelEl) && (
          <div className="wide-loops">
            {zoomPanelEl}
            {loopPanelEl}
            {loopsEl}
          </div>
        )}
        <footer className="wide-foot">
          <button className="play-btn" onClick={() => void engine.togglePlay()} aria-label={playing ? '일시정지' : '재생'}>
            {playing ? <IconPause size={26} /> : <IconPlay size={26} />}
          </button>
          <div className="row gap-s">
            <button className="round-btn s" onClick={() => engine.nudge(-10)} aria-label="10초 뒤로">
              -10
            </button>
            <button className="round-btn s" onClick={() => engine.nudge(-5)} aria-label="5초 뒤로">
              -5
            </button>
            <button className="round-btn s" onClick={() => engine.nudge(5)} aria-label="5초 앞으로">
              +5
            </button>
            <button className="round-btn s" onClick={() => engine.nudge(10)} aria-label="10초 앞으로">
              +10
            </button>
          </div>
          <div className="wide-tl">
            <div className="tl-labels small">
              <span>{fmtTime(time)}</span>
              <span className="tl-mid">
                {s.loopOn && s.loop
                  ? `${loopPart ? partShort(loopPart, byId) + ' ' : ''}${fmtTime(s.loop.a)}–${fmtTime(s.loop.b)} 반복 중 (${s.loopCount}회째)`
                  : s.myPartOnly
                    ? `${myName} 파트만 재생 중`
                    : (nowPartLabel ?? '')}
              </span>
              <span>{fmtTime(duration)}</span>
            </div>
            {timeline}
          </div>
          <div className="row gap-s">
            {RATES.map((r) => (
              <button key={r} className={`rate-btn s${s.rate === r ? ' on' : ''}`} onClick={() => engine.setRate(r)}>
                {r}x
              </button>
            ))}
          </div>
          <div className="row gap-s">
            <button className={`mini-toggle${loopOpen ? ' on' : ''}`} onClick={toggleLoopPanel} aria-pressed={loopOpen} title="구간 반복 (L)">
              <IconRepeat size={18} />
            </button>
            <button className={`mini-toggle${zoomActive ? ' on' : ''}`} onClick={toggleZoom} aria-pressed={zoomActive} title="직접 확대 (Z)">
              <IconZoom size={18} />
            </button>
            <button className={`mini-toggle${s.myPartOnly ? ' on' : ''}`} onClick={() => engine.toggleMyPart()} aria-pressed={s.myPartOnly} title="내 파트만">
              <IconMusic size={18} />
            </button>
          </div>
        </footer>
        {help && (
          <div className="help-overlay" role="dialog" aria-label="단축키" onClick={() => setHelp(false)}>
            <div className="card">
              <h2>단축키</h2>
              <dl className="keys">
                <dt>Space</dt><dd>재생·정지</dd>
                <dt>← →</dt><dd>5초 이동</dd>
                <dt>, . (Shift+← →)</dt><dd>10초 이동</dd>
                <dt>[ ]</dt><dd>속도 낮추기·높이기</dd>
                <dt>M</dt><dd>거울</dd>
                <dt>L</dt><dd>구간 반복 패널 열기·끄기</dd>
                <dt>Z</dt><dd>직접 확대 켜기·끄기</dd>
                <dt>N · P</dt><dd>세트리스트 다음·이전 곡</dd>
                <dt>F</dt><dd>전체화면 켜기·끄기 (Esc로도 나가요)</dd>
                <dt>화면</dt><dd>한 번 누르기 재생·정지, 양옆 두 번 5초 이동</dd>
              </dl>
              <p className="muted small">아무 곳이나 누르면 닫혀요</p>
            </div>
          </div>
        )}
        {toastEl}
        {codeEl}
        {gapEl}
        {setListEl}
      </div>
    );
  }

  // ───── 폰 세로 ─────
  const leads = part ? leadIds(part) : [];
  return (
    <div className="phone">
      <header className="phone-head">
        <button className="icon-btn" onClick={back} aria-label="처음 화면으로">
          <IconBack />
        </button>
        <div className="phone-title">
          <h1>{a.project.title}</h1>
          <div className="muted small">{subtitle}</div>
        </div>
        <button className="btn small" onClick={toSetup}>
          멤버·파트
        </button>
        {fsBtn}
      </header>
      <JobBanner projectId={record.id} />
      {setBar}

      <section className="phone-stage" {...stageGestures}>
        {stageView}
        {editLayer}
        {countInEl}
        {rippleEl}
        <div className="stage-badges">
          {s.mirror && <span className="badge lime">거울모드</span>}
          {zoomActive && <span className="badge lime">확대</span>}
          <span className="badge dark">{s.rate}x</span>
          {hasTracks && s.selected !== null && pickFor === null && !zoomActive && !zoomEdit && (
            <button className="badge dark swap-person" onClick={() => startPick(s.selected!)} title="따라가는 사람이 틀렸으면 눌러서 바로잡기">
              사람 바꾸기
            </button>
          )}
        </div>
        {pickBar}
        <button className="count-box" onClick={calibrateOne} title="누르면 지금 박을 1로 맞춰요" aria-label="카운트 (누르면 지금 박을 1로)">
          <div ref={countRef} className="count-big" />
          <div ref={nextCountRef} className="count-next" />
        </button>
        {part && (
          <div className="now-part">
            지금 파트:{' '}
            {part.type === 'all' ? (
              <b>{partShort(part, byId)}</b>
            ) : (
              <>
                {leads.map((id, i) => (
                  <b key={id} style={{ color: byId.get(id)?.color }}>
                    {i > 0 ? '·' : ''}
                    {memberName(byId.get(id), id)}
                  </b>
                ))}{' '}
                {TYPE_LABEL[part.type]}
              </>
            )}
          </div>
        )}
      </section>

      <div className="phone-body">
        {s.showMinimap && hasTracks && (
          <section className="panel mini-panel inline">
            <div className="panel-title">동선 · 위에서 본 무대</div>
            <canvas ref={miniRef} className="mini-canvas" />
            <div className="muted tiny">객석 쪽 ↓ · 점선 = 다음 8카운트 이동{s.mirror ? ' · 거울 기준' : ''}</div>
          </section>
        )}

        {hasMembers && (
          <>
            <div className="label">누구를 볼까요?</div>
            <div className="chips" role="radiogroup" aria-label="볼 멤버">
              <button role="radio" aria-checked={s.selected === null} className={`chip${s.selected === null ? ' on all' : ''}`} onClick={() => engine.select(null)}>
                전체
              </button>
              {members.map((m) => {
                const on = s.selected === m.trackId;
                return (
                  <button
                    key={m.trackId}
                    role="radio"
                    aria-checked={on}
                    className={`chip${on ? ' on' : ''}`}
                    style={on ? { background: m.color, borderColor: m.color } : { borderColor: m.color }}
                    onClick={() => engine.select(m.trackId)}
                  >
                    {memberName(m)}
                  </button>
                );
              })}
            </div>
          </>
        )}

        <div className="tl-labels small">
          <span>{fmtTime(time)}</span>
          <span className="tl-mid">
            {s.loopOn && s.loop ? `A ${fmtTime(s.loop.a)} – B ${fmtTime(s.loop.b)} 반복 중` : s.myPartOnly ? `${myName} 파트만 재생 중` : (nowPartLabel ?? '')}
          </span>
          <span>{fmtTime(duration)}</span>
        </div>
        {timeline}
        <div className="legend small">
          {a.parts.length > 0 && (
            <span>
              <i style={{ background: '#5b6068' }} />
              전원 안무
            </span>
          )}
          {legendMember && (
            <span>
              <i style={{ background: legendMember.color }} />
              {memberName(legendMember)} 파트
            </span>
          )}
          <span className="lime-text">
            <i className="outline" />
            반복 구간
          </span>
          <span className="muted">구간 반복 버튼으로 구간 지정</span>
        </div>

        {zoomPanelEl}
        {loopPanelEl}
        {loopsEl}

        <div className="label">속도</div>
        <div className="rates">
          {RATES.map((r) => (
            <button key={r} className={`rate-btn${s.rate === r ? ' on' : ''}`} onClick={() => engine.setRate(r)}>
              {r}x
            </button>
          ))}
        </div>

        <div className="tools">
          <button className={`tool${s.mirror ? ' on' : ''}`} onClick={() => engine.toggleMirror()} aria-pressed={s.mirror}>
            <IconMirror />
            거울
          </button>
          <button className={`tool${loopOpen ? ' on' : ''}`} onClick={toggleLoopPanel} aria-pressed={loopOpen}>
            <IconRepeat />
            구간 반복
          </button>
          <button className={`tool${s.myPartOnly ? ' on' : ''}`} onClick={() => engine.toggleMyPart()} aria-pressed={s.myPartOnly} disabled={!a.parts.length}>
            <IconMusic />
            내 파트만
          </button>
          <button className={`tool${zoomActive ? ' on' : ''}`} onClick={toggleZoom} aria-pressed={zoomActive}>
            <IconZoom />
            확대
          </button>
          {hasTracks && (
            <button className={`tool${s.showMinimap ? ' on' : ''}`} onClick={() => engine.toggleMinimap()} aria-pressed={s.showMinimap}>
              <IconRoute />
              동선
            </button>
          )}
        </div>

        <div className="transport">
          <button className="round-btn" onClick={() => engine.nudge(-10)} aria-label="10초 뒤로">
            -10s
          </button>
          <button className="round-btn" onClick={() => engine.nudge(-5)} aria-label="5초 뒤로">
            -5s
          </button>
          <button className="play-btn big" onClick={() => void engine.togglePlay()} aria-label={playing ? '일시정지' : '재생'}>
            {playing ? <IconPause size={34} /> : <IconPlay size={34} />}
          </button>
          <button className="round-btn" onClick={() => engine.nudge(5)} aria-label="5초 앞으로">
            +5s
          </button>
          <button className="round-btn" onClick={() => engine.nudge(10)} aria-label="10초 앞으로">
            +10s
          </button>
        </div>
        <div className="row gap wrap center-row">
          <button className={`pill-toggle${zoomEdit ? ' on' : ''}`} onClick={() => (zoomEdit ? setZoomEdit(false) : openZoomEdit())}>
            확대 위치 편집
          </button>
          <button className="pill-toggle" onClick={openShareCode}>
            공유 코드
          </button>
        </div>
        <p className="muted tiny center-text">화면을 한 번 누르면 재생·정지, 양옆을 두 번 누르면 5초 이동, 가운데를 두 번 누르면 거울</p>
      </div>
      {toastEl}
      {codeEl}
      {gapEl}
      {setListEl}
    </div>
  );
}

/** 유튜브 플레이어 자리. 거울은 화면을 뒤집어 보여주고, 투명 덮개로 무대 누르기 동작을 받는다 */
function YouTubeStage({
  clock,
  mirror,
  passThrough,
  zoomRef,
}: {
  clock: YouTubeClock;
  mirror: boolean;
  passThrough: boolean;
  zoomRef: React.RefObject<HTMLDivElement | null>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => (ref.current ? clock.mount(ref.current) : undefined), [clock]);
  return (
    <div className="yt-wrap">
      <div ref={zoomRef} className="yt-zoom">
        <div ref={ref} className={`yt-slot${mirror ? ' mirror' : ''}`} />
      </div>
      {!passThrough && <div className="yt-shield" aria-hidden="true" />}
    </div>
  );
}
