// 구간 나누기: 곡을 인트로·1절·후렴처럼 나눠 두면 버튼·숫자키·리모컨으로 바로 이동하고, 길게 눌러 반복한다.
import { useEffect, useState } from 'react';
import { fmtTime } from '../core/format';
import { SECTION_NAMES, sectionEnd, suggestName } from '../core/song';
import type { Section } from '../core/types';
import { fmtClockFine, parseClock } from './LoopPanel';

function TimeInput({ value, onSet, label }: { value: number; onSet: (t: number) => void; label: string }) {
  const [text, setText] = useState(fmtClockFine(value));
  const [bad, setBad] = useState(false);
  useEffect(() => {
    setText(fmtClockFine(value));
    setBad(false);
  }, [value]);
  const commit = () => {
    const t = parseClock(text);
    if (t === null) return setBad(true);
    setBad(false);
    if (Math.abs(t - value) > 0.04) onSet(t);
  };
  return (
    <input
      className={`input lp-time${bad ? ' bad' : ''}`}
      inputMode="decimal"
      value={text}
      aria-label={label}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
      }}
    />
  );
}

export function SectionPanel({
  sections,
  current,
  duration,
  now,
  onChange,
  onSeek,
  onClose,
}: {
  sections: Section[];
  current: number;
  duration: number;
  now: () => number;
  onChange: (fn: (l: Section[]) => Section[]) => void;
  onSeek: (t: number) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(() => suggestName(sections));
  const [confirmClear, setConfirmClear] = useState(false);
  useEffect(() => setName(suggestName(sections)), [sections]);
  const add = () => {
    const t = Math.round(now() * 10) / 10;
    onChange((l) => [...l, { name: name.trim() || suggestName(l), start: t }]);
  };
  const patch = (i: number, p: Partial<Section>) => onChange((l) => l.map((x, j) => (j === i ? { ...x, ...p } : x)));
  return (
    <section className="loop-panel sec-panel" aria-label="구간 나누기">
      <div className="lp-head">
        <b>구간 나누기</b>
        <span className="small muted">재생하다가 구간이 시작되는 곳에서 이름을 고르고 "지금부터"를 누르세요</span>
        <button className="lp-close" onClick={onClose}>
          닫기
        </button>
      </div>
      <div className="sec-add">
        <div className="sec-names" role="group" aria-label="구간 이름 고르기">
          {SECTION_NAMES.map((n) => (
            <button key={n} className={`lp-btn${name === n ? ' armed' : ''}`} onClick={() => setName(n)}>
              {n}
            </button>
          ))}
        </div>
        <div className="row gap">
          <input
            className="input grow"
            value={name}
            maxLength={30}
            aria-label="새 구간 이름"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') add();
            }}
          />
          <button className="btn small primary" onClick={add}>
            지금부터 "{name.trim() || '구간'}"
          </button>
        </div>
      </div>
      {sections.length > 0 && (
        <ol className="sec-list">
          {sections.map((x, i) => (
            <li key={`${x.start}-${i}`} className={i === current ? 'on' : ''}>
              <span className="sec-no">{i + 1}</span>
              <input
                className="input sec-name"
                defaultValue={x.name}
                maxLength={30}
                aria-label={`${i + 1}번 구간 이름`}
                onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== x.name && patch(i, { name: e.target.value.trim() })}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
                }}
              />
              <TimeInput value={x.start} label={`${x.name} 시작 시간`} onSet={(t) => patch(i, { start: Math.max(0, Math.min(duration, t)) })} />
              <button className="lp-btn now" onClick={() => patch(i, { start: Math.round(now() * 10) / 10 })} title="시작을 지금 위치로">
                지금
              </button>
              <button className="lp-btn" onClick={() => onSeek(x.start)} title="여기로 이동">
                ▶
              </button>
              <span className="muted tiny sec-end">
                ~{fmtTime(sectionEnd(sections, i, duration))}
                {x.end !== undefined && (
                  <button className="x" title="끝을 다음 구간 시작에 맞추기" aria-label={`${x.name} 끝 지정 풀기`} onClick={() => patch(i, { end: undefined })}>
                    ×
                  </button>
                )}
              </span>
              <button className="x" aria-label={`${x.name} 삭제`} onClick={() => onChange((l) => l.filter((_, j) => j !== i))}>
                🗑
              </button>
            </li>
          ))}
        </ol>
      )}
      {sections.length > 0 && (
        <div className="lp-foot">
          <span className="muted tiny grow">구간 버튼을 누르면 이동, 길게 누르면 반복 · 숫자키 1~9 · 리모컨 다음/이전</span>
          <button
            className={`btn small ${confirmClear ? 'danger' : 'ghost'}`}
            onBlur={() => setConfirmClear(false)}
            onClick={() => {
              if (!confirmClear) return setConfirmClear(true);
              setConfirmClear(false);
              onChange(() => []);
            }}
          >
            {confirmClear ? '정말 모두 지우기' : '모두 지우기'}
          </button>
        </div>
      )}
    </section>
  );
}
