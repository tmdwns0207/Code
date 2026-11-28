import { useRef, useState } from 'react';
import { fmtTime } from '../core/format';
import { PALETTE } from '../core/members';
import type { Analysis, Beats, Member, Part, ProjectRecord, TrackSample } from '../core/types';
import { analyzeVideo, QUALITY_LABEL, type AnalyzeProgress, type Quality } from '../detect/analyze';
import { analyzeOnServer, checkServer, loadServerConfig, saveServerConfig, type ServerConfig, type ServerInfo, type ServerProgress } from '../detect/server';

type Where = 'device' | 'server';
const WHERE_KEY = 'mirrorstep:analyze-where';

function loadWhere(): Where {
  // 웹 링크(단일 HTML) 화면은 다른 주소로 요청을 보낼 수 없어 분석 서버를 못 쓴다
  if (__SINGLE_FILE__) return 'device';
  try {
    return localStorage.getItem(WHERE_KEY) === 'server' ? 'server' : 'device';
  } catch {
    return 'device';
  }
}

type Progress = { kind: 'device'; p: AnalyzeProgress } | { kind: 'server'; p: ServerProgress };

const SERVER_STAGE: Record<ServerProgress['stage'], string> = {
  uploading: '영상 올리는 중',
  queued: '서버에서 차례 기다리는 중',
  detecting: '서버에서 사람 찾는 중',
  linking: '끊긴 추적을 잇는 중',
  beats: '박자 찾는 중',
  done: '마무리 중',
};

type Update = (fn: (r: ProjectRecord) => ProjectRecord) => void;

/** 영상에서 사람을 자동으로 찾는 카드 (이 기기 안 또는 팀 분석 서버) */
export function AutoDetect({ record, update, videoUrl }: { record: ProjectRecord; update: Update; videoUrl: string }) {
  const a = record.analysis;
  const hasDetected = Object.keys(a.tracks.data).length > 0;
  const [count, setCount] = useState(String(a.expectedMembers ?? 5));
  const [quality, setQuality] = useState<Quality>('accurate');
  const [progress, setProgress] = useState<Progress | null>(null);
  const [where, setWhereState] = useState<Where>(loadWhere);
  const [server, setServer] = useState<ServerConfig>(loadServerConfig);
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const setWhere = (w: Where) => {
    setWhereState(w);
    try {
      localStorage.setItem(WHERE_KEY, w);
    } catch {
      /* 무시 */
    }
  };

  async function testServer() {
    setChecking(true);
    setError(null);
    setServerInfo(null);
    try {
      setServerInfo(await checkServer(server));
      saveServerConfig(server);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setChecking(false);
    }
  }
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
      const expectedMembers = Number.isFinite(n) && n > 0 ? n : undefined;
      let res: { data: Record<string, TrackSample[]>; sampleRate: number; width: number; height: number; beats?: Beats | null; parts?: Part[] };
      if (where === 'server') {
        saveServerConfig(server);
        const blob = await (await fetch(videoUrl)).blob();
        const r = await analyzeOnServer(server, blob, { expectedMembers, stage: a.stage, onProgress: (p) => setProgress({ kind: 'server', p }), signal: ctrl.signal });
        res = { data: r.tracks, sampleRate: r.sampleRate, width: r.width, height: r.height, beats: r.beats, parts: r.parts };
      } else {
        res = await analyzeVideo(videoUrl, { quality, expectedMembers, stage: a.stage, onProgress: (p) => setProgress({ kind: 'device', p }), signal: ctrl.signal });
      }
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
          expectedMembers,
          // 서버가 찾은 박자는 박자 정보가 없을 때만 넣는다 (직접 맞춘 박자를 덮지 않음)
          beats: old.beats ?? res.beats ?? undefined,
          // 파트 후보는 파트가 없거나 모두 자동 추정일 때만 바꾼다 (직접 고친 파트를 덮지 않음)
          parts: res.parts && res.parts.length && old.parts.every((p) => p.source === 'auto') ? res.parts : old.parts,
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
            {where === 'device'
              ? '이 기기 안에서 분석해요. 영상은 밖으로 나가지 않아요. 3분 영상이면 몇 분 걸리고, 멤버가 겹치는 장면에서는 ID가 바뀔 수 있어요. 바뀐 곳은 아래에서 교환·합치기로 고쳐요.'
              : '팀원 PC의 분석 서버로 영상을 보내 분석해요. 가장 정확하고, 박자와 파트 후보도 찾아요. 영상은 분석이 끝나면 서버에서 지워져요.'}
          </div>
        </div>
        {!__SINGLE_FILE__ && (
        <div className="seg-toggle" role="radiogroup" aria-label="분석 위치">
          <button role="radio" aria-checked={where === 'device'} className={where === 'device' ? 'on' : ''} disabled={running} onClick={() => setWhere('device')}>
            이 기기
          </button>
          <button role="radio" aria-checked={where === 'server'} className={where === 'server' ? 'on' : ''} disabled={running} onClick={() => setWhere('server')}>
            팀 분석 서버
          </button>
        </div>
        )}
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
        {where === 'device' && (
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
        )}
      </div>
      {where === 'server' && !running && (
        <div className="server-box">
          <div className="row gap wrap">
            <label className="field grow">
              <span>서버 주소</span>
              <input id="server-url" className="input" placeholder="예: 192.168.0.12:8000" value={server.url} onChange={(e) => setServer({ ...server, url: e.target.value })} />
            </label>
            <label className="field grow">
              <span>팀 비밀번호</span>
              <input id="server-password" className="input" type="password" value={server.password} onChange={(e) => setServer({ ...server, password: e.target.value })} />
            </label>
          </div>
          <div className="row gap wrap">
            <button className="btn small" onClick={testServer} disabled={checking || !server.url || !server.password}>
              {checking ? '확인 중…' : '연결 확인'}
            </button>
            {serverInfo && <span className="small lime-text">연결됨 · {serverInfo.gpu ? `GPU ${serverInfo.gpu}` : 'GPU 없음(느림)'}</span>}
          </div>
        </div>
      )}
      {running ? (
        <div className="progress-wrap">
          <div className="progress" role="progressbar" aria-valuenow={Math.round(progress.p.ratio * 100)} aria-valuemin={0} aria-valuemax={100}>
            <div style={{ width: `${progress.p.ratio * 100}%` }} />
          </div>
          <div className="row gap small muted">
            <span className="grow">
              {progress.kind === 'server'
                ? `${SERVER_STAGE[progress.p.stage]} · ${Math.round(progress.p.ratio * 100)}%${progress.p.etaSec ? ` · 약 ${fmtTime(progress.p.etaSec)} 남음` : ''}`
                : progress.p.stage === 'loading'
                  ? '검출 모델 준비 중…'
                  : progress.p.stage === 'linking'
                    ? '끊긴 추적을 옷 색·위치로 잇는 중…'
                    : `${Math.round(progress.p.ratio * 100)}% · 지금 화면에 ${progress.p.people ?? 0}명${progress.p.etaSec !== undefined ? ` · 약 ${fmtTime(progress.p.etaSec)} 남음` : ''}`}
            </span>
            <button className="btn small ghost" onClick={() => abort.current?.abort()}>
              멈추기
            </button>
          </div>
        </div>
      ) : (
        <>
          {confirmRerun && <p className="warn small">다시 찾으면 이름·ID 교환·합치기 보정이 초기화돼요. 직접 추가한 멤버와 파트 구간은 남지만, 파트 담당 멤버는 다시 확인해야 해요.</p>}
          <button className={`btn block ${confirmRerun ? 'danger' : 'primary'}`} onClick={run} disabled={where === 'server' && (!server.url || !server.password)}>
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
