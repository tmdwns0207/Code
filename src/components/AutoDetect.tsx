import { useRef, useState } from 'react';
import { fmtTime } from '../core/format';
import { PALETTE } from '../core/members';
import type { Analysis, Member, ProjectRecord } from '../core/types';
import { analyzeVideo, QUALITY_LABEL, type AnalyzeProgress, type Quality } from '../detect/analyze';

type Update = (fn: (r: ProjectRecord) => ProjectRecord) => void;

/** 기기 안에서 사람을 자동으로 찾는 카드 */
export function AutoDetect({ record, update, videoUrl }: { record: ProjectRecord; update: Update; videoUrl: string }) {
  const a = record.analysis;
  const hasDetected = Object.keys(a.tracks.data).length > 0;
  const [count, setCount] = useState(String(a.expectedMembers ?? 5));
  const [quality, setQuality] = useState<Quality>('accurate');
  const [progress, setProgress] = useState<AnalyzeProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmRerun, setConfirmRerun] = useState(false);
  const abort = useRef<AbortController | null>(null);

  async function run() {
    if (hasDetected && !confirmRerun) {
      setConfirmRerun(true);
      return;
    }
    setConfirmRerun(false);
    setError(null);
    const ctrl = new AbortController();
    abort.current = ctrl;
    try {
      const n = Number(count);
      const res = await analyzeVideo(videoUrl, {
        quality,
        expectedMembers: Number.isFinite(n) && n > 0 ? n : undefined,
        stage: a.stage,
        onProgress: setProgress,
        signal: ctrl.signal,
      });
      update((r) => {
        const old = r.analysis;
        // 직접 추가한 멤버(트랙 없음)는 그대로 두고, 이전 분석 결과와 보정은 새 결과로 바꾼다
        const manual = old.members.filter((m) => m.trackId >= 100);
        const found: Member[] = Object.keys(res.data).map((k) => {
          const id = Number(k);
          return { trackId: id, name: '', color: PALETTE[(id - 1) % PALETTE.length] };
        });
        const analysis: Analysis = {
          ...old,
          project: { ...old.project, video: { ...old.project.video, width: res.width, height: res.height } },
          tracks: { sampleRate: res.sampleRate, data: res.data },
          members: [...found, ...manual],
          idFixes: [],
          merges: [],
          expectedMembers: Number.isFinite(n) && n > 0 ? n : undefined,
        };
        const keepMine = r.myTrackId !== undefined && r.myTrackId >= 100 ? r.myTrackId : undefined;
        return { ...r, analysis, analyzed: true, dismissedSwaps: [], checkedMoments: [], myTrackId: keepMine };
      });
      setProgress(null);
    } catch (e) {
      setProgress(null);
      if (e instanceof DOMException && e.name === 'AbortError') return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      abort.current = null;
    }
  }

  const running = progress !== null;
  return (
    <div className="card detect-card">
      <div className="row gap wrap">
        <div className="grow">
          <div className="strong">{hasDetected ? '사람 다시 찾기' : '영상에서 사람 자동으로 찾기'}</div>
          <div className="muted small">
            이 기기 안에서 분석해요. 영상은 밖으로 나가지 않아요. 3분 영상이면 몇 분 걸리고, 멤버가 겹치는 장면에서는 ID가 바뀔 수 있어요. 바뀐 곳은 아래에서 교환·합치기로 고쳐요.
          </div>
        </div>
        <label className="field">
          <span>멤버 수</span>
          <input
            id="expected-count"
            className="input time"
            inputMode="numeric"
            value={count}
            disabled={running}
            onChange={(e) => setCount(e.target.value.replace(/[^0-9]/g, '').slice(0, 2))}
          />
        </label>
        <label className="field">
          <span>정확도</span>
          <select id="detect-quality" className="input" value={quality} disabled={running} onChange={(e) => setQuality(e.target.value as Quality)}>
            {(['accurate', 'fast', 'best'] as Quality[]).map((q) => (
              <option key={q} value={q}>
                {QUALITY_LABEL[q]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {running ? (
        <div className="progress-wrap">
          <div className="progress" role="progressbar" aria-valuenow={Math.round(progress.ratio * 100)} aria-valuemin={0} aria-valuemax={100}>
            <div style={{ width: `${progress.ratio * 100}%` }} />
          </div>
          <div className="row gap small muted">
            <span className="grow">
              {progress.stage === 'loading'
                ? '검출 모델 준비 중…'
                : progress.stage === 'linking'
                  ? '끊긴 추적을 옷 색·위치로 잇는 중…'
                : `${Math.round(progress.ratio * 100)}% · 지금 화면에 ${progress.people ?? 0}명${progress.etaSec !== undefined ? ` · 약 ${fmtTime(progress.etaSec)} 남음` : ''}`}
            </span>
            <button className="btn small ghost" onClick={() => abort.current?.abort()}>
              멈추기
            </button>
          </div>
        </div>
      ) : (
        <>
          {confirmRerun && <p className="warn small">다시 찾으면 이름·ID 교환·합치기 보정이 초기화돼요. 직접 추가한 멤버와 파트 구간은 남지만, 파트 담당 멤버는 다시 확인해야 해요.</p>}
          <button className={`btn block ${confirmRerun ? 'danger' : 'primary'}`} onClick={run}>
            {confirmRerun ? '초기화하고 다시 찾기' : hasDetected ? '다시 찾기' : '사람 찾기 시작'}
          </button>
          {confirmRerun && (
            <button className="link small" onClick={() => setConfirmRerun(false)}>
              취소
            </button>
          )}
        </>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
