// 구간 반복 패널: 시작·끝을 (1) 지금 위치로 찍고 ±0.5초로 다듬거나 (2) 시간을 직접 넣거나
// (3) 바에서 차례로 눌러 정한다. 둘 다 정해지면 바로 반복한다.
import { useEffect, useState } from 'react';
import { fmtTime } from '../core/format';

export type Draft = { a: number | null; b: number | null };

/** "1:02", "1:02.5", "62", "62.5" → 초. 못 읽으면 null */
export function parseClock(text: string): number | null {
  const s = text.trim().replace(/[：]/g, ':');
  if (!s) return null;
  const m = /^(?:(\d+):)?(\d+(?:\.\d+)?)$/.exec(s);
  if (!m) return null;
  const min = m[1] ? Number(m[1]) : 0;
  const sec = Number(m[2]);
  if (m[1] && sec >= 60) return null;
  return min * 60 + sec;
}

/** 0.1초까지 보여주기: 1:02.5 */
export function fmtClockFine(t: number): string {
  const whole = Math.floor(t);
  const tenth = Math.round((t - whole) * 10);
  return tenth === 10 ? fmtTime(whole + 1) : `${fmtTime(whole)}${tenth ? `.${tenth}` : ''}`;
}

function PointRow({
  label,
  value,
  onSet,
  onNow,
}: {
  label: string;
  value: number | null;
  onSet: (t: number) => void;
  onNow: () => void;
}) {
  const [text, setText] = useState(value === null ? '' : fmtClockFine(value));
  const [bad, setBad] = useState(false);
  useEffect(() => {
    setText(value === null ? '' : fmtClockFine(value));
    setBad(false);
  }, [value]);
  const commit = () => {
    if (!text.trim()) return;
    const t = parseClock(text);
    if (t === null) return setBad(true);
    setBad(false);
    onSet(t);
  };
  return (
    <div className="lp-row">
      <span className="lp-label">{label}</span>
      <input
        className={`input lp-time${bad ? ' bad' : ''}`}
        inputMode="decimal"
        placeholder="0:00"
        value={text}
        aria-label={`${label} 시간 (예: 1:02)`}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
        }}
      />
      <button className="lp-btn" disabled={value === null} onClick={() => value !== null && onSet(value - 0.5)} aria-label={`${label} 0.5초 앞으로`}>
        −0.5
      </button>
      <button className="lp-btn" disabled={value === null} onClick={() => value !== null && onSet(value + 0.5)} aria-label={`${label} 0.5초 뒤로`}>
        +0.5
      </button>
      <button className="lp-btn now" onClick={onNow} title={`${label}을 지금 재생 위치로`} aria-label={`${label}을 지금 위치로`}>
        지금
      </button>
    </div>
  );
}

export function LoopPanel({
  draft,
  picking,
  loopOn,
  loopCount,
  onStart,
  onEnd,
  onNowStart,
  onNowEnd,
  onPick,
  onClose,
  saveButton,
  loopTimes = 0,
  options,
}: {
  draft: Draft;
  /** 바에서 고르는 중이면 다음에 정할 쪽 */
  picking: 'a' | 'b' | null;
  loopOn: boolean;
  loopCount: number;
  onStart: (t: number) => void;
  onEnd: (t: number) => void;
  onNowStart: () => void;
  onNowEnd: () => void;
  onPick: () => void;
  onClose: () => void;
  saveButton?: React.ReactNode;
  /** 정한 반복 횟수 (0 = 계속) */
  loopTimes?: number;
  /** 반복 횟수·앞뒤 여유 고르기 */
  options?: React.ReactNode;
}) {
  const status =
    picking === 'a'
      ? '아래 바에서 시작할 곳을 누르세요'
      : picking === 'b'
        ? '이제 바에서 끝낼 곳을 누르세요'
        : loopOn && draft.a !== null && draft.b !== null
          ? `${fmtClockFine(draft.a)} – ${fmtClockFine(draft.b)} 반복 중 (${loopTimes ? `${loopCount}/${loopTimes}회` : `${loopCount}회째`})`
          : draft.a === null
            ? '시작과 끝을 정하면 바로 반복해요'
            : '끝을 정하면 바로 반복해요';
  return (
    <section className="loop-panel" aria-label="구간 반복">
      <div className="lp-head">
        <b>구간 반복</b>
        <span className={`small ${loopOn || picking ? 'lime-text' : 'muted'}`}>{status}</span>
        <button className="lp-close" onClick={onClose} aria-label="구간 반복 끄기">
          끄기
        </button>
      </div>
      <PointRow label="시작" value={draft.a} onSet={onStart} onNow={onNowStart} />
      <PointRow label="끝" value={draft.b} onSet={onEnd} onNow={onNowEnd} />
      {options}
      <div className="lp-foot">
        <button className={`lp-btn${picking ? ' armed' : ''}`} onClick={onPick}>
          {picking ? '바에서 고르기 취소' : '바에서 차례로 고르기'}
        </button>
        {saveButton}
      </div>
    </section>
  );
}
