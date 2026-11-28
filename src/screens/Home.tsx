import { useEffect, useState } from 'react';
import { go, routes } from '../App';
import { DEMO_ID } from '../core/demo';
import { fmtTime, uid } from '../core/format';
import { AnalysisFormatError, emptyAnalysis, fromAnalysisJSON } from '../core/io';
import { visibleMembers } from '../core/members';
import { deleteProject, listProjects, putProject, putVideo } from '../core/storage';
import type { ProjectRecord } from '../core/types';
import { newDemoRecord } from '../useProject';

function readVideoMeta(file: File): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(file);
    v.preload = 'metadata';
    v.muted = true;
    v.onloadedmetadata = () => {
      const meta = { duration: v.duration, width: v.videoWidth || 1920, height: v.videoHeight || 1080 };
      URL.revokeObjectURL(url);
      resolve(meta);
    };
    v.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('이 브라우저에서 열 수 없는 영상 형식이에요. MP4(H.264)로 바꿔서 올려주세요.'));
    };
    v.src = url;
  });
}

export function Home() {
  const [projects, setProjects] = useState<ProjectRecord[] | null>(null);
  const [video, setVideo] = useState<File | null>(null);
  const [json, setJson] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warn, setWarn] = useState<string | null>(null);

  const refresh = () =>
    listProjects()
      .then(setProjects)
      .catch(() => setProjects([]));
  useEffect(() => {
    void refresh();
  }, []);

  async function create() {
    if (!video) return;
    setBusy(true);
    setError(null);
    setWarn(null);
    try {
      const meta = await readVideoMeta(video);
      const id = uid('p');
      const title = video.name.replace(/\.[^.]+$/, '');
      let analysis = emptyAnalysis(id, title, meta.width, meta.height, meta.duration);
      let analyzed = false;
      if (json) {
        const parsed = fromAnalysisJSON(JSON.parse(await json.text()));
        analysis = { ...parsed, project: { ...parsed.project, video: { ...parsed.project.video, duration: meta.duration } } };
        analyzed = true;
        if (Math.abs(parsed.project.video.duration - meta.duration) > 2) {
          setWarn(`분석 JSON의 영상 길이(${fmtTime(parsed.project.video.duration)})와 실제 영상 길이(${fmtTime(meta.duration)})가 달라요. 다른 영상의 분석 결과일 수 있어요.`);
        }
      }
      await putVideo(id, video);
      await putProject({ id, analysis, isDemo: false, hasVideo: true, dismissedSwaps: [], analyzed, updatedAt: Date.now() });
      go(routes.setup(id));
    } catch (e) {
      if (e instanceof SyntaxError) setError('분석 JSON 파일을 읽을 수 없어요 (JSON 형식 오류).');
      else if (e instanceof AnalysisFormatError) setError(`분석 JSON 형식이 맞지 않아요: ${e.message}`);
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function resetDemo() {
    await putProject(newDemoRecord());
    await refresh();
  }

  // 삭제는 두 번 눌러 확인 (웹 링크에서는 확인 창을 띄울 수 없음)
  const [confirmId, setConfirmId] = useState<string | null>(null);
  async function remove(p: ProjectRecord) {
    if (confirmId !== p.id) {
      setConfirmId(p.id);
      return;
    }
    setConfirmId(null);
    await deleteProject(p.id);
    await refresh();
  }

  return (
    <div className="page home">
      <header className="home-hero">
        <div className="logo">
          Mirror<span>Step</span>
        </div>
        <p className="tagline">내 파트만, 거울로, 느리게.</p>
        <p className="muted">무대 영상을 멤버별로 나눠 거울모드·속도 조절·멤버 확대로 바로 연습해요.</p>
      </header>

      <section className="card demo-card">
        <div>
          <h2>데모로 체험하기</h2>
          <p className="muted">5인 무대(3:12) 분석 결과가 들어 있어요. 멤버 지정 → 연습 화면까지 모든 기능을 눌러볼 수 있어요.</p>
        </div>
        <button className="btn primary" onClick={() => go(routes.setup(DEMO_ID))}>
          데모 열기
        </button>
      </section>

      <section className="card">
        <h2>내 영상으로 시작</h2>
        <p className="muted small">본인이 가진 영상 파일만 올려주세요. 영상은 이 기기 안에만 저장되고 다시 인코딩하지 않아요.</p>
        <label className="file-row">
          <span className="file-label">영상 파일 (필수)</span>
          <input type="file" accept="video/*" onChange={(e) => setVideo(e.target.files?.[0] ?? null)} />
        </label>
        <label className="file-row">
          <span className="file-label">분석 JSON (선택)</span>
          <input type="file" accept="application/json,.json" onChange={(e) => setJson(e.target.files?.[0] ?? null)} />
        </label>
        <p className="muted small">
          분석 서버가 아직 연결되지 않았어요. 분석 JSON이 없으면 거울모드·속도·A-B 반복은 바로 쓸 수 있고, 파트·박자는 직접 입력할 수 있어요.
        </p>
        {error && <p className="error">{error}</p>}
        {warn && <p className="warn">{warn}</p>}
        <button className="btn primary block" disabled={!video || busy} onClick={create}>
          {busy ? '여는 중…' : '프로젝트 만들기'}
        </button>
      </section>

      <section>
        <h2 className="section-title">이 기기의 프로젝트</h2>
        {projects === null && <p className="muted">불러오는 중…</p>}
        {projects?.length === 0 && <p className="muted">아직 없어요.</p>}
        <ul className="project-list">
          {projects?.map((p) => {
            const n = visibleMembers(p.analysis, false).length;
            return (
              <li key={p.id} className="card project-item">
                <div className="grow">
                  <div className="project-title">{p.analysis.project.title}</div>
                  <div className="muted small">
                    {p.analyzed ? `${n}인 · ` : ''}
                    {fmtTime(p.analysis.project.video.duration)} · {p.analyzed ? '분석 완료' : '영상만'}
                    {!p.isDemo && !p.hasVideo ? ' · 영상 연결 필요' : ''}
                  </div>
                </div>
                <div className="row gap">
                  <button className="btn small" onClick={() => go(routes.setup(p.id))}>
                    멤버·파트
                  </button>
                  <button className="btn small primary" onClick={() => go(routes.play(p.id))}>
                    연습
                  </button>
                  {p.isDemo ? (
                    <button className="btn small ghost" onClick={resetDemo} title="데모를 처음 상태로">
                      초기화
                    </button>
                  ) : (
                    <button className={`btn small ${confirmId === p.id ? 'danger' : 'ghost'}`} onClick={() => remove(p)} onBlur={() => setConfirmId(null)}>
                      {confirmId === p.id ? '정말 삭제' : '삭제'}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <footer className="muted small notice">
        아이돌 무대·뮤직비디오 영상의 저작권은 저작권자에게 있어요. 팀 내부 비공개 연습용으로만 사용하고, 변환한 화면을 SNS 등에 올리지 마세요. 유튜브 다운로드
        기능은 제공하지 않아요.
      </footer>
    </div>
  );
}
