import { useRef, useState } from 'react';
import { partColor } from '../core/parts';
import type { Member, Part } from '../core/types';

/** 파트 색 타임라인. 누르면 이동, 끌면 A-B 반복 구간 지정 */
export function Timeline({
  parts,
  duration,
  time,
  loop,
  loopOn,
  byId,
  focusId,
  onSeek,
  onRange,
}: {
  parts: Part[];
  duration: number;
  time: number;
  loop: { a: number; b: number } | null;
  loopOn: boolean;
  byId: Map<number, Member>;
  focusId: number | null;
  onSeek: (t: number) => void;
  onRange: (a: number, b: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const down = useRef<{ x: number; t: number } | null>(null);
  const [range, setRange] = useState<{ a: number; b: number } | null>(null);
  const d = duration || 1;
  const pct = (t: number) => `${(Math.max(0, Math.min(d, t)) / d) * 100}%`;
  const tAt = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.max(0, Math.min(d, ((clientX - r.left) / r.width) * d));
  };

  const shown = range ?? (loopOn ? loop : null);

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
        down.current = { x: e.clientX, t: tAt(e.clientX) };
      }}
      onPointerMove={(e) => {
        if (!down.current) return;
        if (Math.abs(e.clientX - down.current.x) > 8) {
          const t = tAt(e.clientX);
          setRange({ a: Math.min(t, down.current.t), b: Math.max(t, down.current.t) });
        }
      }}
      onPointerUp={(e) => {
        if (!down.current) return;
        if (range) onRange(range.a, range.b);
        else onSeek(tAt(e.clientX));
        down.current = null;
        setRange(null);
      }}
      onPointerCancel={() => {
        down.current = null;
        setRange(null);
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
      {shown && <div className={`tl-loop${range ? ' pending' : ''}`} style={{ left: pct(shown.a), width: pct(shown.b - shown.a) }} />}
      <div className="tl-head" style={{ left: pct(time) }} />
    </div>
  );
}
