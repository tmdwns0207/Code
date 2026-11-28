import { useState } from 'react';
import { fmtTime } from '../core/format';
import type { Analysis, Stage } from '../core/types';
import { FramePeek } from './FramePeek';

const ORDER = ['앞(객석 쪽) 왼쪽', '앞(객석 쪽) 오른쪽', '뒤 오른쪽', '뒤 왼쪽'];

/** 무대 바닥 네 꼭짓점 찍기: 동선 미니맵을 정확하게 하고, 무대 밖(관객·스태프) 사람을 무시하는 데 쓴다 */
export function StagePicker({
  analysis,
  videoUrl,
  onSave,
  onClose,
}: {
  analysis: Analysis;
  videoUrl: string | null;
  onSave: (stage: Stage | undefined) => void;
  onClose: () => void;
}) {
  const [pts, setPts] = useState<[number, number][]>(analysis.stage?.corners ?? []);
  const dur = analysis.project.video.duration;
  const [t, setT] = useState(Math.round(dur * 0.3 * 10) / 10);

  return (
    <div className="review" role="dialog" aria-label="무대 영역 지정">
      <div className="review-head">
        <div>
          <div className="eyebrow">무대 영역</div>
          <h2>{pts.length < 4 ? `무대 바닥의 ${ORDER[pts.length]} 꼭짓점을 누르세요 (${pts.length + 1}/4)` : '네 꼭짓점을 찍었어요'}</h2>
          <p className="muted small">발이 이 바닥 밖에 있는 사람(관객·스태프)은 자동으로 찾기에서 빼고, 동선 미니맵도 이 바닥 기준으로 그려요.</p>
        </div>
        <button className="btn small" onClick={onClose}>
          닫기
        </button>
      </div>
      <FramePeek analysis={analysis} videoUrl={videoUrl} t={t} showBoxes={false} points={pts} onPickPoint={pts.length < 4 ? (x, y) => setPts([...pts, [x, y]]) : undefined} label="장면. 무대 바닥 꼭짓점을 누르세요" />
      <label className="field">
        <span>장면 고르기 · {fmtTime(t)} (무대 바닥이 잘 보이는 장면)</span>
        <input id="stage-time" type="range" min={0} max={Math.max(0, dur - 0.1)} step={0.5} value={t} onChange={(e) => setT(Number(e.target.value))} />
      </label>
      <div className="row gap wrap review-nav">
        <button className="btn ghost" onClick={() => setPts(pts.slice(0, -1))} disabled={pts.length === 0}>
          한 점 지우기
        </button>
        {analysis.stage && (
          <button className="btn ghost" onClick={() => onSave(undefined)}>
            영역 없애기
          </button>
        )}
        <button className="btn primary grow" disabled={pts.length !== 4} onClick={() => onSave({ corners: pts })}>
          저장
        </button>
      </div>
    </div>
  );
}
