import { useRef, useState } from 'react';
import { sectionEnd } from '../core/song';
import type { Section } from '../core/types';

/** 구간이 표시된 재생 바. 누르거나 끌어서 이동 (반복 구간은 '구간 반복' 패널에서 정한다) */
export function Timeline({
  sections,
  current,
  duration,
  time,
  loop,
  onSeek,
  mark,
}: {
  sections: Section[];
  /** 지금 구간 번호 (-1 = 없음) */
  current: number;
  duration: number;
  time: number;
  /** 반복 중인 범위 (앞뒤 여유 포함) */
  loop: { a: number; b: number } | null;
  onSeek: (t: number) => void;
  /** 구간 시작만 정했을 때 표시 */
  mark?: number | null;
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
        {sections.map((s, i) => (
          <div
            key={`${s.start}-${i}`}
            className={`tl-sec${i === current ? ' on' : ''}${s.end !== undefined ? ' saved' : ''}`}
            style={{ left: pct(s.start), width: pct(sectionEnd(sections, i, d) - s.start) }}
          >
            <span>{s.name}</span>
          </div>
        ))}
      </div>
      {loop && <div className="tl-loop" style={{ left: pct(loop.a), width: pct(loop.b - loop.a) }} />}
      {mark !== undefined && mark !== null && <div className="tl-mark" style={{ left: pct(mark) }} />}
      <div className="tl-head" style={{ left: pct(head) }} />
    </div>
  );
}
