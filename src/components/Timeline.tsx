import { useRef, useState } from 'react';
import { partColor } from '../core/parts';
import type { Member, Part } from '../core/types';

/** 파트 색 타임라인. 누르거나 끌어서 이동 (반복 구간은 '구간 반복' 패널에서 정한다) */
export function Timeline({
  parts,
  duration,
  time,
  loop,
  loopOn,
  byId,
  focusId,
  onSeek,
  mark,
  ticks,
}: {
  parts: Part[];
  duration: number;
  time: number;
  loop: { a: number; b: number } | null;
  loopOn: boolean;
  byId: Map<number, Member>;
  focusId: number | null;
  onSeek: (t: number) => void;
  /** 구간 시작만 정했을 때 표시 */
  mark?: number | null;
  /** 확대 지점 시간 (편집 중 표시) */
  ticks?: number[];
}) {
  const ref = useRef<HTMLDivElement>(null);
  const down = useRef(false);
  /** 끄는 동안 보여줄 위치 (놓을 때 이동) */
  const [scrub, setScrub] = useState<number | null>(null);
  const d = duration || 1;
  const pct = (t: number) => `${(Math.max(0, Math.min(d, t)) / d) * 100}%`;
  const tAt = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.max(0, Math.min(d, ((clientX - r.left) / r.width) * d));
  };

  const shown = loopOn ? loop : null;
  const head = scrub ?? time;

  return (
    <div
      className="timeline"
      ref={ref}
      role="slider"
      aria-label="재생 위치"
      aria-valuemin={0}
      aria-valuemax={duration}
      aria-valuenow={Math.round(time)}
      tabIndex={0}
      onPointerDown={(e) => {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        down.current = true;
        setScrub(tAt(e.clientX));
      }}
      onPointerMove={(e) => {
        if (down.current) setScrub(tAt(e.clientX));
      }}
      onPointerUp={(e) => {
        if (!down.current) return;
        down.current = false;
        setScrub(null);
        onSeek(tAt(e.clientX));
      }}
      onPointerCancel={() => {
        down.current = false;
        setScrub(null);
      }}
    >
      <div className="tl-track">
        {parts.map((p, i) => {
          const isFocus = focusId !== null && p.type !== 'all' && p.trackIds.includes(focusId);
          return (
            <div
              key={i}
              className={`tl-seg${p.type === 'all' ? ' all' : ''}${isFocus ? ' focus' : ''}`}
              style={{ left: pct(p.start), width: pct(p.end - p.start), background: partColor(p, byId) }}
            />
          );
        })}
      </div>
      {shown && <div className="tl-loop" style={{ left: pct(shown.a), width: pct(shown.b - shown.a) }} />}
      {mark !== undefined && mark !== null && <div className="tl-mark" style={{ left: pct(mark) }} />}
      {ticks?.map((t, i) => <div key={i} className="tl-tick" style={{ left: pct(t) }} />)}
      <div className="tl-head" style={{ left: pct(head) }} />
    </div>
  );
}
