import { useEffect, useRef, useState } from 'react';
import { go, routes } from '../App';
import { fmtTime, uid } from '../core/format';
import { emptySong } from '../core/song';
import { createYouTubeProject, LinkError } from '../library';
import { Setlists, ShareImport } from '../components/Setlists';
import { deleteProject, listProjects, putProject, putVideo } from '../core/storage';
import type { ProjectRecord } from '../core/types';
import { checkServer, loadServerConfig, saveServerConfig, type ServerConfig } from '../serverApi';
import { onProjectChanged } from '../projectBus';
import { deleteTeam, listTeam, openTeamProject, saveTeamVideoLocally, teamConfig, type TeamMeta } from '../team';
import { shareToTeam, useUpload } from '../uploads';
import { captureThumb } from '../player/thumb';
import { fetchLibrary, syncLibrary } from '../siteLibrary';
import { SiteExport } from '../components/SiteExport';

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
  const [siteRev, setSiteRev] = useState(0);
  const [siteErr, setSiteErr] = useState<string | null>(null);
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

  // 사이트 목록(관리자가 올린 곡)을 받아 이 기기에 맞춘다
  useEffect(() => {
    fetchLibrary()
      .then(async (lib) => {
        if (!lib) return;
        const r = await syncLibrary(lib);
        setSiteErr(null);
        if (r.changed) {
          await refresh();
          setSiteRev((v) => v + 1);
        }
      })
      .catch(() => setSiteErr('사이트 곡 목록을 받지 못했어요. 인터넷 연결을 확인해 주세요 (이 기기에 받아 둔 곡은 그대로 쓸 수 있어요).'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
        song: emptySong(id, title, meta.width, meta.height, meta.duration),
        hasVideo: true,
        updatedAt: Date.now(),
        lastOpenedAt: Date.now(),
        thumb: meta.thumb,
        shareToTeam: !!tc && share,
      };
      await putProject(rec);
      // 팀에 공유하기로 한 영상은 뒤에서 팀 서버에 올린다 (그동안에도 연습 가능)
      if (rec.shareToTeam) void shareToTeam(id);
      go(routes.play(id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  /** 유튜브 링크로 열기: 영상은 받지 않고 유튜브 플레이어로 재생 */
  async function openYouTube() {
    setError(null);
    try {
      const { id } = await createYouTubeProject(ytLink);
      setYtLink('');
      go(routes.play(id));
    } catch (e) {
      setError(e instanceof LinkError ? e.message : String(e));
    }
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

  const siteSongs = (projects ?? []).filter((p) => p.site);
  const mySongs = (projects ?? []).filter((p) => !p.site);
  const localTeamIds = new Set(projects?.flatMap((p) => (p.remote ? [p.remote.id] : [])) ?? []);
  const showIosTip = isIOS() && !isStandalone();

  return (
    <div className="page home">
      <header className="home-hero">
        <div className="logo">
          Mirror<span>Step</span>
        </div>
        <p className="tagline">거울로, 느리게, 원하는 구간만.</p>
      </header>

      <section className="card open-card">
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
            placeholder="유튜브 링크 붙여넣기 (공유 → 링크 복사)"
            aria-label="유튜브 링크"
            value={ytLink}
            onChange={(e) => setYtLink(e.target.value)}
          />
          <button className="btn primary" type="submit" disabled={!ytLink.trim() || !!busy}>
            열기
          </button>
        </form>
        <p className="muted small">영상을 내려받거나 편집할 필요 없이 거울·속도·구간 반복·세트리스트로 바로 연습해요.</p>
        <button className="btn big block" onClick={() => fileRef.current?.click()} disabled={!!busy}>
          {busy ?? '영상 파일 열기'}
        </button>
        <input ref={fileRef} type="file" accept="video/*" hidden onChange={(e) => e.target.files?.[0] && void openVideo(e.target.files[0])} />
        {tc && (
          <label className="check-line">
            <input id="share-team" type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />
            <span>팀에 공유 · 팀원도 같은 영상·구간으로 연습 (팀 서버에 영상이 올라가요)</span>
          </label>
        )}
        <p className="muted small">유튜브에 없는 연습 영상은 파일로 열어요. 본인이 가진 영상만 올려주세요.</p>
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

      {(siteSongs.length > 0 || siteErr) && (
        <section>
          <div className="section-row">
            <h2 className="section-title">모두의 곡</h2>
            <span className="muted small">관리자가 올린 곡이에요</span>
          </div>
          {siteErr && <p className="warn small">{siteErr}</p>}
          <ul className="project-list">
            {siteSongs.map((p) => (
              <ProjectItem key={p.id} p={p} canShare={false} onChanged={refresh} />
            ))}
          </ul>
        </section>
      )}

      <Setlists key={siteRev} projects={projects} onChanged={refresh} />

      <section>
        <div className="section-row">
          <h2 className="section-title">내 곡</h2>
        </div>
        {projects === null && <p className="muted">불러오는 중…</p>}
        {projects !== null && mySongs.length === 0 && <p className="muted">아직 없어요. 위에서 유튜브 링크나 영상을 열어보세요.</p>}
        <ul className="project-list">
          {mySongs.map((p) => (
            <ProjectItem key={p.id} p={p} canShare={!!tc} onChanged={refresh} />
          ))}
        </ul>
      </section>

      <details className="card details">
        <summary>공유 코드로 열기 (링크를 받았다면 링크를 누르기만 하면 돼요)</summary>
        <ShareImport onChanged={refresh} />
      </details>

      {tc && (
        <section>
          <div className="section-row">
            <h2 className="section-title">팀 곡</h2>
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
                    {t.duration ? `${fmtTime(t.duration)} · ` : ''}
                    {fmtBytes(t.size)}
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

      <SiteExport projects={projects ?? []} />

      {(tc || location.protocol === 'http:') && !__SINGLE_FILE__ && (
        <section className="card demo-card">
          <div className="grow">
            <h2>폰 리모컨</h2>
            <p className="muted small">연습 화면(PC)의 "폰 리모컨" 코드를 넣으면 이 기기로 재생·구간 이동·반복을 조작해요. 팀 서버가 필요해요.</p>
          </div>
          <button className="btn" onClick={() => go(routes.remote)}>
            리모컨 열기
          </button>
        </section>
      )}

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
  const up = useUpload(p.id);
  const [confirmDel, setConfirmDel] = useState(false);
  const [work, setWork] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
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

  return (
    <li className="card project-item">
      <button className="thumb-sm" onClick={() => go(routes.play(p.id))} aria-label={`${p.song.project.title} 연습`}>
        {p.thumb ? <img src={p.thumb} alt="" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} /> : <span aria-hidden="true">▶</span>}
      </button>
      <div className="grow">
        <div className="project-title">{p.song.project.title}</div>
        <div className="muted small">
          {p.song.sections.length ? `구간 ${p.song.sections.length}개 · ` : ''}
          {fmtTime(p.song.project.video.duration)}
          {resumeAt > 1 ? ` · ${fmtTime(resumeAt)}까지 봄` : ''}
          {p.remote ? ' · 팀' : ''}
          {p.remote && !p.hasVideo ? ' (서버 영상)' : ''}
          {p.song.project.video.youtubeId ? ' · 유튜브' : ''}
          {p.site ? ' · 모두의 곡' : ''}
          {!p.hasVideo && !p.remote && !p.song.project.video.youtubeId && !p.song.project.video.file ? ' · 영상 파일 연결 필요' : ''}
        </div>
        {up?.status === 'running' && <div className="small lime-text">팀에 올리는 중 {Math.round(up.ratio * 100)}%</div>}
        {up?.status === 'error' && <div className="small error">팀에 올리지 못했어요: {up.error}</div>}
        {work && <div className="small lime-text">{work}</div>}
        {err && <div className="small error">{err}</div>}
      </div>
      <div className="item-actions">
        <button className="btn small primary" onClick={() => go(routes.play(p.id))}>
          {resumeAt > 1 ? '이어서' : '연습'}
        </button>
        {canShare && !p.remote && p.hasVideo && (
          <button className="btn small ghost" disabled={up?.status === 'running'} onClick={() => void shareToTeam(p.id).then(onChanged)}>
            팀에 공유
          </button>
        )}
        {p.remote && !p.hasVideo && (
          <button className="btn small ghost" disabled={!!work} onClick={() => void run('기기에 저장하는 중', (prog) => saveTeamVideoLocally(p.id, prog))}>
            기기에 저장
          </button>
        )}
        {!p.site && (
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
      setMsg({ ok: true, text: `연결됨${info.version ? ` · 서버 ${info.version}` : ''}` });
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
      <p className="muted small">팀원 PC 한 대에서 팀 서버를 켜 두면 영상·구간을 팀이 함께 쓰고, 폰을 리모컨으로 쓸 수 있어요. 설치 방법은 MirrorStep-Server 폴더의 안내를 보세요.</p>
      {location.protocol === 'https:' && (
        <p className="warn small">이 웹 주소(https)에서는 보안 정책 때문에 팀 서버(http)에 연결할 수 없어요. 팀 곡·폰 리모컨은 Windows 앱이나 팀 서버 주소(http://…:8000)로 열어서 쓰세요.</p>
      )}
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
