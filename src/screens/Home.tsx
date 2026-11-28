import { useEffect, useRef, useState } from 'react';
import { go, routes } from '../App';
import { startAnalysis, useAnalysisJob } from '../analysisManager';
import { DEMO_ID } from '../core/demo';
import { fmtTime, uid } from '../core/format';
import { AnalysisFormatError, emptyAnalysis, fromAnalysisJSON } from '../core/io';
import { parseYouTubeId, parseYouTubeStart, YT_DEFAULT_TITLE, youTubeThumb } from '../core/youtube';
import { visibleMembers } from '../core/members';
import { deleteProject, listProjects, putProject, putVideo } from '../core/storage';
import type { ProjectRecord } from '../core/types';
import { checkServer, loadServerConfig, saveServerConfig, type ServerConfig } from '../detect/server';
import { onProjectChanged } from '../projectBus';
import { deleteTeam, listTeam, openTeamProject, saveTeamVideoLocally, shareExisting, teamConfig, type TeamMeta } from '../team';
import { newDemoRecord } from '../useProject';
import { captureThumb } from '../player/thumb';

/** 영상 길이·크기와 목록용 작은 장면 */
function readVideoMeta(file: File): Promise<{ duration: number; width: number; height: number; thumb?: string }> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(file);
    v.preload = 'auto';
    v.muted = true;
    v.playsInline = true;
    let meta: { duration: number; width: number; height: number } | null = null;
    const done = (thumb?: string) => {
      URL.revokeObjectURL(url);
      if (meta) resolve({ ...meta, thumb });
    };
    v.onloadedmetadata = () => {
      meta = { duration: v.duration, width: v.videoWidth || 1920, height: v.videoHeight || 1080 };
      v.currentTime = Math.min(v.duration * 0.3, Math.max(0, v.duration - 0.1));
    };
    v.onseeked = () => done(captureThumb(v));
    v.onerror = () => {
      URL.revokeObjectURL(url);
      if (meta) resolve(meta);
      else reject(new Error('이 브라우저에서 열 수 없는 영상 형식이에요. MP4(H.264)로 바꿔서 올려주세요.'));
    };
    setTimeout(() => done(), 4000); // 장면을 못 잡아도 진행
    v.src = url;
  });
}

const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

function fmtBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)}GB`;
  if (n < 1024 ** 2) return '1MB 미만';
  return `${Math.round(n / 1024 ** 2)}MB`;
}

export function Home() {
  const [projects, setProjects] = useState<ProjectRecord[] | null>(null);
  const [team, setTeam] = useState<TeamMeta[] | null>(null);
  const [teamErr, setTeamErr] = useState<string | null>(null);
  const [share, setShare] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [ytLink, setYtLink] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [storage, setStorage] = useState<{ used: number; quota: number; persisted: boolean } | null>(null);
  const [cfgVersion, setCfgVersion] = useState(0);
  const [delTeam, setDelTeam] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const tc = teamConfig();

  const refresh = () =>
    listProjects()
      .then((ps) => setProjects(ps.sort((a, b) => (b.lastOpenedAt ?? b.updatedAt) - (a.lastOpenedAt ?? a.updatedAt))))
      .catch(() => setProjects([]));

  const refreshTeam = () => {
    const c = teamConfig();
    if (!c) return setTeam(null);
    listTeam(c)
      .then((t) => {
        setTeam(t);
        setTeamErr(null);
      })
      .catch((e) => setTeamErr(e instanceof Error ? e.message : String(e)));
  };

  useEffect(() => {
    void refresh();
    refreshTeam();
    const off = onProjectChanged(() => void refresh());
    const iv = window.setInterval(refreshTeam, 10000);
    void navigator.storage
      ?.estimate?.()
      .then(async (e) => setStorage({ used: e.usage ?? 0, quota: e.quota ?? 0, persisted: (await navigator.storage.persisted?.()) ?? false }))
      .catch(() => {});
    return () => {
      off();
      window.clearInterval(iv);
    };
    // eslint 없음: 서버 설정이 바뀌면 다시 읽는다
  }, [cfgVersion]);

  async function openVideo(file: File) {
    setBusy('영상 여는 중…');
    setError(null);
    try {
      // 영상이 나중에 지워지지 않게 브라우저에 영구 저장을 요청 (아이폰·아이패드는 홈 화면에 추가해야 확실)
      void navigator.storage?.persist?.().catch(() => false);
      const meta = await readVideoMeta(file);
      const id = uid('p');
      const title = file.name.replace(/\.[^.]+$/, '');
      await putVideo(id, file);
      const rec: ProjectRecord = {
        id,
        analysis: emptyAnalysis(id, title, meta.width, meta.height, meta.duration),
        isDemo: false,
        hasVideo: true,
        dismissedSwaps: [],
        analyzed: false,
        updatedAt: Date.now(),
        lastOpenedAt: Date.now(),
        thumb: meta.thumb,
        shareToTeam: !!tc && share,
      };
      await putProject(rec);
      // 멤버 찾기는 뒤에서 자동으로: 팀 서버가 있으면 서버, 없으면 이 기기
      void startAnalysis(id);
      go(routes.play(id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  /** 유튜브 링크로 열기: 영상은 받지 않고 유튜브 플레이어로 재생 (사람 찾기 없음) */
  async function openYouTube() {
    const vid = parseYouTubeId(ytLink);
    if (!vid) {
      setError('유튜브 영상 링크를 알아볼 수 없어요. 유튜브에서 공유 → 링크 복사한 주소를 붙여넣어 주세요.');
      return;
    }
    setError(null);
    const start = parseYouTubeStart(ytLink);
    // 같은 영상을 이미 열었으면 그 프로젝트로 (이름·파트·이어보기 유지)
    const same = (await listProjects()).find((p) => p.analysis.project.video.youtubeId === vid);
    if (same) {
      setYtLink('');
      go(routes.play(same.id));
      return;
    }
    const id = uid('p');
    const analysis = emptyAnalysis(id, YT_DEFAULT_TITLE, 1280, 720, 0);
    analysis.project.video = { ...analysis.project.video, youtubeId: vid, url: `https://www.youtube.com/watch?v=${vid}` };
    const rec: ProjectRecord = {
      id,
      analysis,
      isDemo: false,
      hasVideo: false,
      dismissedSwaps: [],
      analyzed: false,
      updatedAt: Date.now(),
      lastOpenedAt: Date.now(),
      thumb: youTubeThumb(vid),
      playback: start > 0 ? { t: start, rate: 1, mirror: true, selected: null, loop: null, loopOn: false } : undefined,
    };
    await putProject(rec);
    setYtLink('');
    go(routes.play(id));
  }

  async function openTeam(pid: string) {
    const c = teamConfig();
    if (!c) return;
    setBusy('팀 프로젝트 여는 중…');
    try {
      const id = await openTeamProject(c, pid);
      go(routes.play(id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const localTeamIds = new Set(projects?.flatMap((p) => (p.remote ? [p.remote.id] : [])) ?? []);
  const showIosTip = isIOS() && !isStandalone();

  return (
    <div className="page home">
      <header className="home-hero">
        <div className="logo">
          Mirror<span>Step</span>
        </div>
        <p className="tagline">내 파트만, 거울로, 느리게.</p>
      </header>

      <section className="card open-card">
        <button className="btn primary big block" onClick={() => fileRef.current?.click()} disabled={!!busy}>
          {busy ?? '영상 열기'}
        </button>
        <input ref={fileRef} type="file" accept="video/*" hidden onChange={(e) => e.target.files?.[0] && void openVideo(e.target.files[0])} />
        {tc && (
          <label className="check-line">
            <input id="share-team" type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />
            <span>팀에 공유 · 팀원도 같은 이름·파트로 연습 (팀 서버에 영상이 올라가요)</span>
          </label>
        )}
        <p className="muted small">
          열면 바로 연습할 수 있고, 멤버 찾기는 {tc ? '팀 서버에서' : '이 기기에서'} 뒤에서 자동으로 진행돼요. 본인이 가진 영상만 올려주세요.
        </p>
        <form
          className="yt-link"
          onSubmit={(e) => {
            e.preventDefault();
            void openYouTube();
          }}
        >
          <input
            className="input"
            type="url"
            inputMode="url"
            placeholder="또는 유튜브 링크 붙여넣기"
            aria-label="유튜브 링크"
            value={ytLink}
            onChange={(e) => setYtLink(e.target.value)}
          />
          <button className="btn" type="submit" disabled={!ytLink.trim() || !!busy}>
            열기
          </button>
        </form>
        <p className="muted small">유튜브 링크는 거울·속도·반복·파트로 연습할 수 있어요. 화면 속 멤버 찾기·확대·동선은 영상 파일로 열어야 해요.</p>
        {error && <p className="error">{error}</p>}
      </section>

      {showIosTip && (
        <section className="card tip-card">
          <strong>아이폰·아이패드에서는 홈 화면에 추가하세요</strong>
          <p className="muted small">
            사파리는 홈 화면에 추가하지 않은 사이트의 저장 데이터를 오래 안 쓰면(7일) 지울 수 있어요. 공유 버튼 → "홈 화면에 추가"를 누르면 올린 영상이 그대로 남아요. 팀 프로젝트는 서버에 있어 언제든 다시 열 수 있어요.
          </p>
        </section>
      )}

      <section>
        <div className="section-row">
          <h2 className="section-title">이어서 연습</h2>
        </div>
        {projects === null && <p className="muted">불러오는 중…</p>}
        {projects?.length === 0 && <p className="muted">아직 없어요. 위에서 영상을 열거나 아래 데모를 눌러보세요.</p>}
        <ul className="project-list">
          {projects?.map((p) => (
            <ProjectItem key={p.id} p={p} canShare={!!tc} onChanged={refresh} />
          ))}
        </ul>
      </section>

      {tc && (
        <section>
          <div className="section-row">
            <h2 className="section-title">팀 프로젝트</h2>
            <button className="link small" onClick={refreshTeam}>
              새로고침
            </button>
          </div>
          {teamErr && <p className="error small">{teamErr}</p>}
          {team?.length === 0 && <p className="muted small">아직 팀에 올린 영상이 없어요.</p>}
          <ul className="project-list">
            {team?.map((t) => (
              <li key={t.id} className="card project-item">
                <div className="thumb-sm team" aria-hidden="true">
                  팀
                </div>
                <div className="grow">
                  <div className="project-title">{t.title}</div>
                  <div className="muted small">
                    {t.members ? `${t.members}인 · ` : ''}
                    {t.duration ? `${fmtTime(t.duration)} · ` : ''}
                    {fmtBytes(t.size)}
                    {t.job && (t.job.status === 'running' || t.job.status === 'queued') ? ` · 서버 분석 중 ${Math.round(t.job.progress * 100)}%` : ''}
                    {localTeamIds.has(t.id) ? ' · 이 기기에 있음' : ''}
                  </div>
                </div>
                <div className="item-actions">
                  <button className="btn small primary" onClick={() => void openTeam(t.id)} disabled={!!busy}>
                    {localTeamIds.has(t.id) ? '열기' : '가져와 연습'}
                  </button>
                  <button
                    className={`btn small ${delTeam === t.id ? 'danger' : 'ghost'}`}
                    onBlur={() => setDelTeam(null)}
                    onClick={() => {
                      if (delTeam !== t.id) return setDelTeam(t.id);
                      setDelTeam(null);
                      const c = teamConfig();
                      if (c) void deleteTeam(c, t.id).then(refreshTeam, (e) => setTeamErr(e instanceof Error ? e.message : String(e)));
                    }}
                  >
                    {delTeam === t.id ? '팀 전체에서 삭제' : '삭제'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!__SINGLE_FILE__ && <TeamServerCard onSaved={() => setCfgVersion((v) => v + 1)} />}

      <section className="card demo-card">
        <div className="grow">
          <h2>데모로 체험하기</h2>
          <p className="muted small">5인 무대(3:12) 분석 결과로 모든 기능을 눌러볼 수 있어요.</p>
        </div>
        <button className="btn" onClick={() => go(routes.play(DEMO_ID))}>
          데모 열기
        </button>
      </section>

      <details className="card details">
        <summary>분석 JSON으로 만들기</summary>
        <JsonImport />
      </details>

      <footer className="muted small notice">
        {storage && (
          <p>
            이 기기에 저장: {fmtBytes(storage.used)}
            {storage.quota ? ` / 쓸 수 있는 공간 약 ${fmtBytes(storage.quota)}` : ''} · {storage.persisted ? '지워지지 않게 보관 중' : '공간이 부족하면 브라우저가 지울 수 있음'}
          </p>
        )}
        <p>
          아이돌 무대·뮤직비디오 영상의 저작권은 저작권자에게 있어요. 팀 내부 비공개 연습용으로만 사용하고, 변환한 화면을 SNS 등에 올리지 마세요. 유튜브 다운로드 기능은 제공하지 않아요.
        </p>
      </footer>
    </div>
  );
}

function ProjectItem({ p, canShare, onChanged }: { p: ProjectRecord; canShare: boolean; onChanged: () => void }) {
  const job = useAnalysisJob(p.id);
  const [confirmDel, setConfirmDel] = useState(false);
  const [work, setWork] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const n = visibleMembers(p.analysis, false).length;
  const resumeAt = p.playback?.t ?? 0;

  async function run(label: string, fn: (prog: (r: number) => void) => Promise<void>) {
    setErr(null);
    setWork(label);
    try {
      await fn((r) => setWork(`${label} ${Math.round(r * 100)}%`));
      onChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setWork(null);
    }
  }

  async function remove() {
    if (!confirmDel) return setConfirmDel(true);
    await deleteProject(p.id);
    onChanged();
  }

  async function resetDemo() {
    await putProject(newDemoRecord());
    onChanged();
  }

  return (
    <li className="card project-item">
      <button className="thumb-sm" onClick={() => go(routes.play(p.id))} aria-label={`${p.analysis.project.title} 연습`}>
        {p.thumb ? <img src={p.thumb} alt="" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} /> : <span aria-hidden="true">▶</span>}
      </button>
      <div className="grow">
        <div className="project-title">{p.analysis.project.title}</div>
        <div className="muted small">
          {p.analyzed ? `${n}인 · ` : ''}
          {fmtTime(p.analysis.project.video.duration)}
          {resumeAt > 1 ? ` · ${fmtTime(resumeAt)}까지 봄` : ''}
          {p.remote ? ' · 팀' : ''}
          {p.remote && !p.hasVideo ? ' (서버 영상)' : ''}
          {p.analysis.project.video.youtubeId ? ' · 유튜브' : ''}
        </div>
        {job?.status === 'running' && <div className="small lime-text">멤버 찾는 중 {Math.round(job.ratio * 100)}%</div>}
        {work && <div className="small lime-text">{work}</div>}
        {err && <div className="small error">{err}</div>}
      </div>
      <div className="item-actions">
        <button className="btn small primary" onClick={() => go(routes.play(p.id))}>
          {resumeAt > 1 ? '이어서' : '연습'}
        </button>
        <button className="btn small" onClick={() => go(routes.setup(p.id))}>
          멤버·파트
        </button>
        {canShare && !p.remote && !p.isDemo && p.hasVideo && (
          <button className="btn small ghost" disabled={!!work} onClick={() => void run('팀에 올리는 중', (prog) => shareExisting(p.id, prog, new AbortController().signal))}>
            팀에 공유
          </button>
        )}
        {p.remote && !p.hasVideo && (
          <button className="btn small ghost" disabled={!!work} onClick={() => void run('기기에 저장하는 중', (prog) => saveTeamVideoLocally(p.id, prog))}>
            기기에 저장
          </button>
        )}
        {p.isDemo ? (
          <button className="btn small ghost" onClick={() => void resetDemo()}>
            초기화
          </button>
        ) : (
          <button className={`btn small ${confirmDel ? 'danger' : 'ghost'}`} onClick={() => void remove()} onBlur={() => setConfirmDel(false)}>
            {confirmDel ? (p.remote ? '이 기기에서만 삭제' : '정말 삭제') : '삭제'}
          </button>
        )}
      </div>
    </li>
  );
}

function TeamServerCard({ onSaved }: { onSaved: () => void }) {
  const [c, setC] = useState<ServerConfig>(loadServerConfig);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [checking, setChecking] = useState(false);
  // 처음 열 때만 자동으로 펼친다 (연결 확인 뒤 접히지 않게)
  const [initiallyOpen] = useState(() => !c.verified && !!c.url);
  async function test() {
    setChecking(true);
    setMsg(null);
    try {
      const info = await checkServer(c);
      const saved = { ...c, verified: true };
      saveServerConfig(saved);
      setC(saved);
      setMsg({ ok: true, text: `연결됨 · ${info.gpu ? `GPU ${info.gpu}` : 'GPU 없음(분석이 느림)'}` });
      onSaved();
    } catch (e) {
      saveServerConfig({ ...c, verified: false });
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
      onSaved();
    } finally {
      setChecking(false);
    }
  }
  return (
    <details className="card details" open={initiallyOpen || undefined}>
      <summary>
        팀 서버 {c.verified ? <span className="lime-text">· 연결됨</span> : <span className="muted">· 없음</span>}
      </summary>
      <p className="muted small">팀원 PC에서 분석 서버를 켜 두면, 가장 정확하게 분석하고 팀 프로젝트를 함께 써요. 설치 방법은 server 폴더의 안내를 보세요.</p>
      <div className="row gap wrap">
        <label className="field grow">
          <span>서버 주소</span>
          <input id="server-url" className="input" placeholder="예: 192.168.0.12:8000" value={c.url} onChange={(e) => setC({ ...c, url: e.target.value, verified: false })} />
        </label>
        <label className="field grow">
          <span>팀 비밀번호</span>
          <input id="server-password" className="input" type="password" value={c.password} onChange={(e) => setC({ ...c, password: e.target.value, verified: false })} />
        </label>
      </div>
      <div className="row gap wrap">
        <button className="btn small" onClick={() => void test()} disabled={checking || !c.url || !c.password}>
          {checking ? '확인 중…' : '연결 확인'}
        </button>
        {msg && <span className={`small ${msg.ok ? 'lime-text' : 'error'}`}>{msg.text}</span>}
      </div>
    </details>
  );
}

function JsonImport() {
  const [video, setVideo] = useState<File | null>(null);
  const [json, setJson] = useState<File | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [warn, setWarn] = useState<string | null>(null);
  async function create() {
    if (!json) return;
    setErr(null);
    try {
      const id = uid('p');
      const parsed = fromAnalysisJSON(JSON.parse(await json.text()));
      const yid = parsed.project.video.youtubeId;
      if (yid && !video) {
        // 유튜브 링크로 만든 분석: 영상 파일 없이 유튜브로 재생
        const analysis = { ...parsed, project: { ...parsed.project, id } };
        await putProject({ id, analysis, isDemo: false, hasVideo: false, dismissedSwaps: [], analyzed: true, updatedAt: Date.now(), thumb: youTubeThumb(yid) });
        go(routes.setup(id));
        return;
      }
      if (!video) {
        setErr('이 분석 파일에는 유튜브 링크가 없어요. 같은 영상 파일도 골라주세요.');
        return;
      }
      const meta = await readVideoMeta(video);
      if (Math.abs(parsed.project.video.duration - meta.duration) > 2)
        setWarn(`분석 JSON의 영상 길이(${fmtTime(parsed.project.video.duration)})와 실제 영상 길이(${fmtTime(meta.duration)})가 달라요. 다른 영상의 분석 결과일 수 있어요.`);
      const analysis = { ...parsed, project: { ...parsed.project, id, video: { ...parsed.project.video, duration: meta.duration } } };
      await putVideo(id, video);
      await putProject({ id, analysis, isDemo: false, hasVideo: true, dismissedSwaps: [], analyzed: true, updatedAt: Date.now(), thumb: meta.thumb });
      go(routes.setup(id));
    } catch (e) {
      if (e instanceof SyntaxError) setErr('분석 JSON 파일을 읽을 수 없어요 (JSON 형식 오류).');
      else if (e instanceof AnalysisFormatError) setErr(`분석 JSON 형식이 맞지 않아요: ${e.message}`);
      else setErr(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <div className="stack">
      <p className="muted small">다른 기기에서 내보낸 분석 파일(.mirrorstep.json)과 같은 영상을 함께 고르세요. 유튜브 링크로 만든 분석 파일은 영상 없이 분석 JSON만 고르면 돼요.</p>
      <label className="file-row">
        <span className="file-label">영상 파일</span>
        <input type="file" accept="video/*" onChange={(e) => setVideo(e.target.files?.[0] ?? null)} />
      </label>
      <label className="file-row">
        <span className="file-label">분석 JSON</span>
        <input type="file" accept="application/json,.json" onChange={(e) => setJson(e.target.files?.[0] ?? null)} />
      </label>
      {err && <p className="error">{err}</p>}
      {warn && <p className="warn">{warn}</p>}
      <button className="btn" disabled={!json} onClick={() => void create()}>
        만들기
      </button>
    </div>
  );
}
