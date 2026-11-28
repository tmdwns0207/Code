import { useRef } from 'react';
import { fmtTime } from '../core/format';
import { moveBoundary, partColor } from '../core/parts';
import type { Member, Part } from '../core/types';

/** 파트 경계를 끌어서 옮기는 막대 */
export function PartBar({
  parts,
  duration,
  byId,
  onChange,
  selected,
  onSelect,
}: {
  parts: Part[];
  duration: number;
  byId: Map<number, Member>;
  onChange: (p: Part[]) => void;
  selected: number | null;
  onSelect: (i: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ index: number } | null>(null);
  const pct = (t: number) => `${(t / duration) * 100}%`;

  const timeFromEvent = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return ((e.clientX - r.left) / r.width) * duration;
  };

  return (
    <div className="partbar-wrap">
      <div
        className="partbar"
        ref={ref}
        onPointerMove={(e) => {
          if (!drag.current) return;
          onChange(moveBoundary(parts, drag.current.index, timeFromEvent(e)));
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        {parts.map((p, i) => (
          <button
            key={i}
            type="button"
            className={`partbar-seg${selected === i ? ' sel' : ''}`}
            style={{ left: pct(p.start), width: pct(p.end - p.start), background: partColor(p, byId) }}
            onClick={() => onSelect(i)}
            aria-label={`${fmtTime(p.start)}–${fmtTime(p.end)}`}
          />
        ))}
        {parts.slice(0, -1).map((p, i) =>
          Math.abs(p.end - parts[i + 1].start) < 0.05 ? (
            <div
              key={`h${i}`}
              className="partbar-handle"
              style={{ left: pct(p.end) }}
              role="slider"
              aria-label={`${i + 1}번째 경계 ${fmtTime(p.end)}`}
              aria-valuenow={p.end}
              tabIndex={0}
              onPointerDown={(e) => {
                e.preventDefault();
                (e.currentTarget.parentElement as HTMLElement).setPointerCapture(e.pointerId);
                drag.current = { index: i };
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') onChange(moveBoundary(parts, i, p.end - 0.5));
                if (e.key === 'ArrowRight') onChange(moveBoundary(parts, i, p.end + 0.5));
              }}
            />
          ) : null,
        )}
      </div>
      <div className="partbar-scale muted small">
        <span>0:00</span>
        <span>{fmtTime(duration)}</span>
      </div>
    </div>
  );
}
