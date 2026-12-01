// 관리자용: 이 기기의 곡·세트리스트로 "모두의 곡" 목록 파일을 만들어 사이트(GitHub)에 올린다.
import { useEffect, useState } from 'react';
import { getVideo, listSetlists } from '../core/storage';
import type { ProjectRecord, Setlist } from '../core/types';
import { planExport, type ExportPlan } from '../siteLibrary';

const MB = 1024 * 1024;

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function SiteExport({ projects }: { projects: ProjectRecord[] }) {
  const [sets, setSets] = useState<Setlist[]>([]);
  const [songs, setSongs] = useState<Set<string>>(new Set());
  const [setIds, setSetIds] = useState<Set<string>>(new Set());
  const [plan, setPlan] = useState<ExportPlan | null>(null);
  const [sizes, setSizes] = useState<Map<string, number>>(new Map());
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    void listSetlists().then(setSets);
    // 처음 열면 이미 사이트에 있는 곡·세트리스트를 골라 둔다 (그대로 두면 지워지지 않게)
    setSongs(new Set(projects.filter((p) => p.site).map((p) => p.id)));
  }, [open, projects]);
  useEffect(() => {
    if (open) setSetIds(new Set(sets.filter((s) => s.site).map((s) => s.id)));
  }, [open, sets]);

  if (__SINGLE_FILE__) return null;
  const usable = projects.filter((p) => p.song.project.video.youtubeId || p.song.project.video.file || p.hasVideo);
  const toggle = (set: Set<string>, id: string, f: (s: Set<string>) => void) => {
    const n = new Set(set);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    f(n);
    setPlan(null);
  };

  async function make() {
    const exts = new Map<string, string>();
    const sz = new Map<string, number>();
    for (const p of usable) {
      if (p.song.project.video.youtubeId || p.song.project.video.file || !p.hasVideo) continue;
      const b = await getVideo(p.id);
      if (!b) continue;
      sz.set(p.id, b.size);
      const fromName = b instanceof File ? /\.([A-Za-z0-9]{2,4})$/.exec(b.name)?.[1]?.toLowerCase() : undefined;
      exts.set(p.id, fromName ?? (b.type.includes('webm') ? 'webm' : b.type.includes('quicktime') ? 'mov' : 'mp4'));
    }
    setSizes(sz);
    setPlan(planExport(projects, sets, [...songs], [...setIds], exts));
  }

  return (
    <details className="card details" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>관리자: "모두의 곡" 목록 만들기</summary>
      <p className="muted small">
        고른 곡·세트리스트가 사이트에 들어오는 모든 사람의 "모두의 곡"에 보여요. 만든 파일을 GitHub 저장소에 올리면 1~2분 뒤 반영돼요. 고르지 않은 사이트 곡은 목록에서 빠져요.
      </p>
      {open && (
        <>
          {sets.length > 0 && (
            <>
              <div className="label">세트리스트 (든 곡도 함께 올라가요)</div>
              <ul className="pick-list">
                {sets.map((s) => (
                  <li key={s.id}>
                    <label className="check-line">
                      <input type="checkbox" checked={setIds.has(s.id)} onChange={() => toggle(setIds, s.id, setSetIds)} />
                      <span>
                        {s.title} <span className="muted small">({s.items.length}곡)</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="label">곡</div>
          <ul className="pick-list">
            {usable.map((p) => (
              <li key={p.id}>
                <label className="check-line">
                  <input type="checkbox" checked={songs.has(p.id)} onChange={() => toggle(songs, p.id, setSongs)} />
                  <span>
                    {p.song.project.title}{' '}
                    <span className="muted small">{p.song.project.video.youtubeId ? '유튜브' : '영상 파일'}{p.site ? ' · 지금 사이트에 있음' : ''}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <button className="btn" onClick={() => void make()} disabled={!songs.size && !setIds.size}>
            올릴 파일 만들기
          </button>
          {plan && (
            <div className="stack site-plan">
              <p className="small">
                곡 {plan.library.songs.length}개 · 세트리스트 {plan.library.setlists.length}개
              </p>
              <button className="btn primary" onClick={() => download('library.json', new Blob([JSON.stringify(plan.library, null, 2)], { type: 'application/json' }))}>
                1. library.json 받기
              </button>
              {plan.files.map((f) => {
                const size = sizes.get(f.projectId) ?? 0;
                return (
                  <div key={f.name} className="row gap wrap">
                    <button className="btn small" onClick={() => void getVideo(f.projectId).then((b) => b && download(f.name, b))}>
                      2. 영상 받기: {f.name}
                    </button>
                    <span className={`small ${size > 100 * MB ? 'error' : size > 25 * MB ? 'warn' : 'muted'}`}>
                      {f.title} · {Math.round(size / MB)}MB
                      {size > 100 * MB ? ' — GitHub에 올릴 수 없는 크기예요(100MB 초과). 유튜브 일부 공개로 올려 주세요.' : size > 25 * MB ? ' — 웹에서는 25MB까지만 올라가요. GitHub Desktop으로 올려 주세요.' : ''}
                    </span>
                  </div>
                );
              })}
              <ol className="small muted site-steps">
                <li>
                  GitHub 저장소에서 <b>public/library</b> 폴더 → <b>Add file → Upload files</b> → library.json 올리기 → <b>Commit changes</b>
                </li>
                {plan.files.length > 0 && (
                  <li>
                    <b>public/library/videos</b> 폴더에 영상 파일을 같은 이름 그대로 올리기
                  </li>
                )}
                <li>1~2분 뒤 사이트를 새로 열면 모두에게 보여요 (Actions 탭에서 배포가 초록 체크인지 확인)</li>
              </ol>
              <p className="warn small">사이트와 저장소는 공개라서, 올린 영상과 유튜브 링크는 누구나 볼 수 있어요. 직접 찍은 영상만 파일로 올려 주세요.</p>
            </div>
          )}
        </>
      )}
    </details>
  );
}
