import { useState } from 'react';
import { cancelAnalysis, defaultWhere, startAnalysis, useAnalysisJob, type Where } from '../analysisManager';
import { QUALITY_LABEL, type Quality } from '../detect/quality';
import type { ProjectRecord } from '../core/types';
import { JobBanner } from './JobBanner';

/** 자동 사람 찾기 (실험 기능). 같은 의상·잦은 화면 전환·컬러 조명에서는 자주 틀려서 기본으로는 하지 않는다. */
export function AutoDetect({ record }: { record: ProjectRecord }) {
  const a = record.analysis;
  const job = useAnalysisJob(record.id);
  const hasDetected = Object.keys(a.tracks.data).length > 0;
  const [count, setCount] = useState(a.expectedMembers ? String(a.expectedMembers) : '');
  const [quality, setQuality] = useState<Quality>('accurate');
  const [where, setWhere] = useState<Where>(defaultWhere);
  const [confirm, setConfirm] = useState(false);
  const running = job?.status === 'running';

  function run() {
    if (hasDetected && !confirm) {
      setConfirm(true);
      return;
    }
    setConfirm(false);
    const n = Number(count);
    void startAnalysis(record.id, { where, quality, expectedMembers: Number.isFinite(n) && n > 0 ? n : undefined, rerun: true });
  }

  return (
    <div className="card detect-card">
      {job ? <JobBanner projectId={record.id} inline /> : null}
      {!running && (
        <details className="redetect">
          <summary className="strong">{hasDetected ? '자동 사람 찾기 다시 하기 (실험 기능)' : '자동 사람 찾기 (실험 기능)'}</summary>
          <p className="warn small">
            같은 의상, 잦은 화면 전환, 컬러·역광 조명 영상에서는 사람이 자주 바뀌어 잡혀요. 내 자리를 크게 보는 건 연습 화면의 "확대 위치 편집"이 더 정확해요.
          </p>
          <p className="muted small">
            {where === 'device'
              ? '이 기기 안에서 분석해요. 영상은 밖으로 나가지 않아요.'
              : '팀 분석 서버(팀원 PC)로 보내 분석해요. 가장 정확하고 박자·파트 후보도 찾아요.'}{' '}
            멤버 수를 알려주면 더 정확해요.
          </p>
          <div className="row gap wrap">
            {!__SINGLE_FILE__ && (
              <div className="seg-toggle" role="radiogroup" aria-label="분석 위치">
                <button role="radio" aria-checked={where === 'device'} className={where === 'device' ? 'on' : ''} onClick={() => setWhere('device')}>
                  이 기기
                </button>
                <button role="radio" aria-checked={where === 'server'} className={where === 'server' ? 'on' : ''} onClick={() => setWhere('server')}>
                  팀 분석 서버
                </button>
              </div>
            )}
            <label className="field">
              <span>멤버 수 (모르면 비움)</span>
              <input id="expected-count" className="input time" inputMode="numeric" placeholder="자동" value={count} onChange={(e) => setCount(e.target.value.replace(/[^0-9]/g, '').slice(0, 2))} />
            </label>
            {where === 'device' && (
              <label className="field">
                <span>정확도</span>
                <select id="detect-quality" className="input" value={quality} onChange={(e) => setQuality(e.target.value as Quality)}>
                  {(['accurate', 'fast', 'best'] as Quality[]).map((q) => (
                    <option key={q} value={q}>
                      {QUALITY_LABEL[q]}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {where === 'server' && <p className="muted small">서버 주소·비밀번호는 처음 화면의 "팀 서버"에서 정해요.</p>}
          {confirm && <p className="warn small">다시 찾으면 이름·ID 교환·합치기 보정이 초기화돼요. 직접 추가한 멤버와 파트 구간은 남아요.</p>}
          <div className="row gap">
            <button className={`btn grow ${confirm ? 'danger' : 'primary'}`} onClick={run}>
              {confirm ? '초기화하고 다시 찾기' : hasDetected ? '다시 찾기' : '자동 사람 찾기 시작'}
            </button>
            {confirm && (
              <button className="btn ghost" onClick={() => setConfirm(false)}>
                취소
              </button>
            )}
          </div>
        </details>
      )}
      {running && (
        <button className="btn small ghost" onClick={() => cancelAnalysis(record.id)}>
          멈추기
        </button>
      )}
    </div>
  );
}
