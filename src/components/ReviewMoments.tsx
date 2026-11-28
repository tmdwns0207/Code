import { useMemo, useState } from 'react';
import { fmtTime, josa } from '../core/format';
import { memberName, visibleMembers } from '../core/members';
import { findMoments, type Moment } from '../core/moments';
import { TrackResolver } from '../core/tracks';
import type { Analysis, ProjectRecord } from '../core/types';
import { FramePeek } from './FramePeek';

type Update = (fn: (r: ProjectRecord) => ProjectRecord) => void;

/** 추적이 틀리기 쉬운 순간만 골라 "이름이 맞나요?"를 물어보는 화면 */
export function ReviewMoments({ record, update, videoUrl, onClose }: { record: ProjectRecord; update: Update; videoUrl: string | null; onClose: () => void }) {
  const a = record.analysis;
  const members = useMemo(() => visibleMembers(a), [a]);
  const byId = useMemo(() => new Map(a.members.map((m) => [m.trackId, m])), [a.members]);
  // 순간 목록은 열 때 한 번만 계산 (교환을 적용해도 목록 순서가 흔들리지 않게)
  const [moments] = useState<Moment[]>(() => findMoments(a, members.map((m) => m.trackId)));
  const checked = new Set(record.checkedMoments ?? []);
  const firstOpen = moments.findIndex((m) => !checked.has(m.key));
  const [idx, setIdx] = useState(firstOpen >= 0 ? firstOpen : 0);
  const [picking, setPicking] = useState<number | null>(null);
  const [showBefore, setShowBefore] = useState(false);

  if (moments.length === 0) {
    return (
      <div className="review">
        <div className="review-head">
          <h2>누가 누구? 확인</h2>
          <button className="btn small" onClick={onClose}>
            닫기
          </button>
        </div>
        <p className="muted">확인할 순간이 없어요. 멤버끼리 겹치거나 사라졌다 나타난 순간이 없었어요.</p>
      </div>
    );
  }

  const m = moments[Math.min(idx, moments.length - 1)];
  const remaining = moments.filter((x) => !checked.has(x.key)).length;
  const tAfter = Math.min(a.project.video.duration - 0.05, m.end + 0.3);
  const tBefore = Math.max(0, m.start - 0.4);
  const names = m.ids.map((id) => memberName(byId.get(id), id));

  const markChecked = () => update((r) => ({ ...r, checkedMoments: [...new Set([...(r.checkedMoments ?? []), m.key])] }));
  const next = () => {
    markChecked();
    setPicking(null);
    setShowBefore(false);
    const after = moments.findIndex((x, i) => i > idx && !checked.has(x.key));
    if (after >= 0) setIdx(after);
    else if (idx < moments.length - 1) setIdx(idx + 1);
    else onClose();
  };

  /** 지금 "from" 이름이 붙은 박스가 실제로는 "to"라고 고친다: 겹침이 시작된 때부터 두 이름을 맞바꾼다 */
  function relabel(from: number, to: number) {
    if (from === to) {
      setPicking(null);
      return;
    }
    const at = m.kind === 'contact' ? m.start : Math.max(0, m.start - 0.05);
    update((r) => {
      const an: Analysis = r.analysis;
      // to가 그 시각에 화면에 없으면(다시 나타난 경우) 교환 대신 이어 붙이기가 필요하지만,
      // 교환으로도 이후 구간 이름이 바르게 바뀐다
      return { ...r, analysis: { ...an, idFixes: [...an.idFixes, { at, swap: [from, to] }] } };
    });
    setPicking(null);
  }

  const desc =
    m.kind === 'contact'
      ? `${fmtTime(m.start) === fmtTime(m.end) ? fmtTime(m.start) : `${fmtTime(m.start)}~${fmtTime(m.end)}`}에 ${josa(names.join('·'), '가', '이')} 겹쳤어요. 겹친 뒤 이름이 맞나요?`
      : `${josa(names[0], '가', '이')} ${fmtTime(m.start)}에 다시 나타났어요. 같은 사람이 맞나요?`;

  const resolver = new TrackResolver(a);
  const visibleNow = members.filter((x) => resolver.box(x.trackId, tAfter));

  return (
    <div className="review" role="dialog" aria-label="누가 누구? 확인">
      <div className="review-head">
        <div>
          <div className="eyebrow">
            누가 누구? 확인 · {idx + 1}/{moments.length}
            {remaining > 0 ? ` · 남은 ${remaining}곳` : ' · 모두 확인함'}
          </div>
          <h2>{desc}</h2>
        </div>
        <button className="btn small" onClick={onClose}>
          닫기
        </button>
      </div>

      <FramePeek
        analysis={a}
        videoUrl={videoUrl}
        t={showBefore ? tBefore : tAfter}
        highlight={m.ids}
        onPickMember={showBefore ? undefined : (id) => setPicking(id)}
        label="장면. 이름이 틀린 사람을 누르세요"
      />
      <div className="row gap wrap review-tools">
        <button className={`btn small${showBefore ? ' primary' : ''}`} onClick={() => setShowBefore(!showBefore)}>
          {showBefore ? '겹치기 전 보는 중' : '겹치기 전 보기'}
        </button>
        <span className="muted small">{showBefore ? `${fmtTime(tBefore)} 장면` : `${fmtTime(tAfter)} 장면 · 이름이 틀린 사람을 누르세요`}</span>
      </div>

      {picking !== null && (
        <div className="card pick-card">
          <div className="strong">
            지금 "{memberName(byId.get(picking), picking)}"(으)로 표시된 사람은 누구인가요?
          </div>
          <div className="chips wrap-chips">
            {visibleNow.concat(members.filter((x) => !visibleNow.includes(x))).map((x) => (
              <button key={x.trackId} className="chip small-chip" style={{ borderColor: x.color }} onClick={() => relabel(picking, x.trackId)}>
                {memberName(x)}
              </button>
            ))}
          </div>
          <p className="muted small">고르면 {fmtTime(m.start)}부터 두 사람 이름을 맞바꿔요. 멤버·파트 화면의 "ID 교환 보정"에서 되돌릴 수 있어요.</p>
        </div>
      )}

      <div className="row gap review-nav">
        <button className="btn ghost" disabled={idx === 0} onClick={() => setIdx(idx - 1)}>
          이전
        </button>
        <button className="btn primary grow" onClick={next}>
          {checked.has(m.key) ? '다음' : '맞아요 · 다음'}
        </button>
      </div>
    </div>
  );
}
