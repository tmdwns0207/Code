import { go, routes } from '../App';
import { cancelAnalysis, dismissJob, startAnalysis, useAnalysisJob } from '../analysisManager';
import { fmtTime } from '../core/format';

/** 분석 진행 상황 띠: 연습 화면 위·멤버 화면 카드 안에서 쓴다 */
export function JobBanner({ projectId, inline, onNames }: { projectId: string; inline?: boolean; onNames?: boolean }) {
  const job = useAnalysisJob(projectId);
  if (!job) return null;
  const pct = Math.round(job.ratio * 100);
  const where = job.where === 'server' ? '팀 서버' : '이 기기';
  return (
    <div className={`job-banner ${job.status}${inline ? ' inline' : ''}`} role="status" aria-live="polite">
      {job.status === 'running' && (
        <>
          <div className="job-text">
            <span className="strong">멤버 찾는 중 {pct}%</span>
            <span className="muted small">
              {where} · {job.label} · 그동안 거울·속도·반복은 바로 쓸 수 있어요
            </span>
          </div>
          <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div style={{ width: `${pct}%` }} />
          </div>
          {!inline && (
            <button className="btn small ghost" onClick={() => cancelAnalysis(projectId)}>
              멈추기
            </button>
          )}
        </>
      )}
      {job.status === 'done' && (
        <>
          <div className="job-text">
            <span className="strong">{job.found}명을 찾았어요</span>
            <span className="muted small">
              {where}에서 {job.seconds ? `${fmtTime(job.seconds)} 걸림` : '완료'} · 이름을 붙이면 멤버별로 볼 수 있어요
            </span>
          </div>
          {onNames !== false && !inline && (
            <button
              className="btn small primary"
              onClick={() => {
                dismissJob(projectId);
                go(routes.setup(projectId));
              }}
            >
              이름 붙이기
            </button>
          )}
          <button className="btn small ghost" onClick={() => dismissJob(projectId)} aria-label="닫기">
            닫기
          </button>
        </>
      )}
      {(job.status === 'error' || job.status === 'cancelled') && (
        <>
          <div className="job-text">
            <span className="strong">{job.status === 'error' ? '멤버를 찾지 못했어요' : '멤버 찾기를 멈췄어요'}</span>
            {job.error && <span className="small error">{job.error}</span>}
          </div>
          <button className="btn small" onClick={() => void startAnalysis(projectId, { where: job.where === 'server' && job.status === 'error' ? 'device' : job.where })}>
            {job.where === 'server' && job.status === 'error' ? '이 기기에서 다시' : '다시 시작'}
          </button>
          <button className="btn small ghost" onClick={() => dismissJob(projectId)}>
            닫기
          </button>
        </>
      )}
    </div>
  );
}
