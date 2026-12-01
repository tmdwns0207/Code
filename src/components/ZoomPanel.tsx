// 직접 확대 편집 패널: 멈춘 상태에서 화면에 박스를 그으면 그 시점의 확대 위치,
// 재생하면서 화면을 누른 채 사람을 따라가면 그 경로를 기록한다.
import { useState } from 'react';

export function ZoomPanel({
  count,
  size,
  onSize,
  playing,
  recording,
  nearKey,
  onDeleteHere,
  onClear,
  onDone,
}: {
  count: number;
  /** 따라가며 기록할 때 확대 크기 (영상 높이 대비 0.2~1) */
  size: number;
  onSize: (v: number) => void;
  playing: boolean;
  recording: boolean;
  /** 지금 시점(±0.5초)에 지점이 있는지 */
  nearKey: boolean;
  onDeleteHere: () => void;
  onClear: () => void;
  onDone: () => void;
}) {
  const [sure, setSure] = useState(false);
  return (
    <div className="loop-panel zoom-panel" role="group" aria-label="확대 위치 편집">
      <div className="lp-head">
        <b>확대 위치 편집</b>
        <span className="muted small">
          {recording
            ? '기록 중… 손가락(마우스)을 떼면 끝나요'
            : playing
              ? '화면을 누른 채 사람을 따라가면 경로가 기록돼요 (느린 속도 추천)'
              : '화면에 볼 곳을 박스로 그으면 이 시점에 저장돼요. 한 번 누르면 그 자리로 옮겨요'}
        </span>
      </div>
      <div className="lp-row">
        <span className="lp-label">크기</span>
        <input
          type="range"
          className="grow"
          min={0.2}
          max={1}
          step={0.05}
          value={size}
          onChange={(e) => onSize(Number(e.target.value))}
          aria-label="따라가며 기록할 때 확대 크기"
        />
        <span className="muted small">{size >= 0.99 ? '전체' : `${Math.round(100 / size) / 100}배`}</span>
      </div>
      <div className="lp-foot row gap wrap">
        <span className="muted small grow">지정한 지점 {count}개</span>
        <button className="btn small ghost" disabled={!nearKey} onClick={onDeleteHere}>
          이 시점 지점 지우기
        </button>
        <button
          className={`btn small ${sure ? 'danger' : 'ghost'}`}
          disabled={!count}
          onClick={() => {
            if (!sure) return setSure(true);
            setSure(false);
            onClear();
          }}
          onBlur={() => setSure(false)}
        >
          {sure ? '정말 모두 지우기' : '모두 지우기'}
        </button>
        <button className="btn small primary" onClick={onDone}>
          완료
        </button>
      </div>
    </div>
  );
}
