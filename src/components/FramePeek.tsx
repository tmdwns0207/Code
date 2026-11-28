import { useEffect, useMemo, useRef } from 'react';
import { memberName, visibleMembers } from '../core/members';
import { TrackResolver } from '../core/tracks';
import type { Analysis } from '../core/types';
import { drawBoxes, drawFrame, fitCanvas, fitContain, type Overlay, type View } from '../player/render';

/**
 * 영상의 한 장면을 보여주고, 멤버 박스나 화면 위 점을 누를 수 있게 한다.
 * videoUrl이 없으면 데모 무대 그림을 그린다.
 */
export function FramePeek({
  analysis,
  videoUrl,
  t,
  highlight = [],
  showBoxes = true,
  points,
  onPickMember,
  onPickPoint,
  label,
}: {
  analysis: Analysis;
  videoUrl: string | null;
  t: number;
  highlight?: number[];
  showBoxes?: boolean;
  points?: [number, number][];
  onPickMember?: (id: number) => void;
  onPickPoint?: (x: number, y: number) => void;
  label?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const viewRef = useRef<View | null>(null);
  const W = analysis.project.video.width;
  const H = analysis.project.video.height;
  const resolver = useMemo(() => new TrackResolver(analysis), [analysis]);
  const members = useMemo(() => visibleMembers(analysis), [analysis]);

  const overlays = (time: number): Overlay[] =>
    showBoxes
      ? members.flatMap((m) => {
          const box = resolver.box(m.trackId, time);
          if (!box) return [];
          const emphasis: Overlay['emphasis'] = highlight.length === 0 ? 'normal' : highlight.includes(m.trackId) ? 'focus' : 'dim';
          return [{ id: m.trackId, name: memberName(m), color: m.color, box, emphasis }];
        })
      : [];

  useEffect(() => {
    let cancelled = false;
    const paint = () => {
      const c = ref.current;
      if (!c || cancelled) return;
      const fit = fitCanvas(c);
      if (!fit) return;
      const view = fitContain(fit.cw, fit.ch, W, H, false);
      viewRef.current = view;
      if (videoUrl && videoRef.current) drawFrame(fit.ctx, view, { kind: 'video', el: videoRef.current }, W, H);
      else drawFrame(fit.ctx, view, { kind: 'demo', t }, W, H);
      drawBoxes(fit.ctx, view, overlays(t), { labels: true });
      if (points && points.length) {
        const ctx = fit.ctx;
        const sp = points.map(([x, y]) => [view.ox + x * view.s, view.oy + y * view.s]);
        ctx.strokeStyle = '#c8ff4d';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        sp.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        if (sp.length === 4) ctx.closePath();
        ctx.stroke();
        ctx.setLineDash([]);
        sp.forEach(([x, y], i) => {
          ctx.fillStyle = '#c8ff4d';
          ctx.beginPath();
          ctx.arc(x, y, 11, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#111';
          ctx.font = '700 12px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(i + 1), x, y + 0.5);
          ctx.textAlign = 'start';
        });
      }
    };
    if (!videoUrl) {
      paint();
      return () => {
        cancelled = true;
      };
    }
    let v = videoRef.current;
    if (!v) {
      v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.preload = 'auto';
      if (/^https?:/.test(videoUrl)) v.crossOrigin = 'anonymous';
      v.src = videoUrl;
      videoRef.current = v;
    }
    const video = v;
    const seekTo = () => {
      const target = Math.max(0, Math.min((video.duration || t) - 0.01, t));
      if (Math.abs(video.currentTime - target) < 0.01 && video.readyState >= 2) paint();
      else {
        video.addEventListener('seeked', paint, { once: true });
        video.currentTime = target;
      }
    };
    if (video.readyState >= 1) seekTo();
    else video.addEventListener('loadedmetadata', seekTo, { once: true });
    const onResize = () => paint();
    window.addEventListener('resize', onResize);
    return () => {
      cancelled = true;
      window.removeEventListener('resize', onResize);
      video.removeEventListener('seeked', paint);
    };
    // eslint 규칙 없음: overlays는 analysis/highlight로 결정됨
  }, [t, videoUrl, analysis, highlight.join(','), points?.map((p) => p.join(':')).join(','), showBoxes, W, H]);

  useEffect(
    () => () => {
      const v = videoRef.current;
      if (v) {
        v.removeAttribute('src');
        v.load();
      }
    },
    [],
  );

  function onClick(e: React.MouseEvent<HTMLCanvasElement>) {
    const view = viewRef.current;
    if (!view) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left - view.ox) / view.s;
    const y = (e.clientY - r.top - view.oy) / view.s;
    if (x < 0 || y < 0 || x > W || y > H) return;
    if (onPickPoint) {
      onPickPoint(Math.round(x), Math.round(y));
      return;
    }
    if (onPickMember) {
      // 앞쪽(발이 아래)에 있는 사람이 먼저 눌린다
      const hits = overlays(t)
        .filter((o) => x >= o.box.x && x <= o.box.x + o.box.w && y >= o.box.y && y <= o.box.y + o.box.h)
        .sort((a, b) => b.box.y + b.box.h - (a.box.y + a.box.h));
      if (hits[0]) onPickMember(hits[0].id);
    }
  }

  const clickable = !!(onPickMember || onPickPoint);
  return (
    <div className="frame-peek" style={{ aspectRatio: `${W} / ${H}` }}>
      <canvas ref={ref} onClick={onClick} style={{ cursor: clickable ? 'pointer' : undefined }} aria-label={label ?? '영상 장면'} role={clickable ? 'button' : 'img'} />
    </div>
  );
}
