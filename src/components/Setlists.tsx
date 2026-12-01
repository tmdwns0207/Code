// 처음 화면: 세트리스트(공연 순서대로 이어서 연습) 목록·편집, 공유 코드로 열기
import { useEffect, useState } from 'react';
import { go, playSetSong, routes } from '../App';
import { fmtTime } from '../core/format';
import { ShareCodeError } from '../core/shareCode';
import { deleteSetlist, listSetlists, putSetlist } from '../core/storage';
import type { ProjectRecord, Setlist } from '../core/types';
import { createYouTubeProject, importShareCode, LinkError, makeShareCode, newSetlist } from '../library';
import { ShareCodeDialog } from './ShareCodeDialog';

const GAPS = [0, 3, 5, 10, 15, 30];

export function Setlists({ projects, onChanged }: { projects: ProjectRecord[] | null; onChanged: () => void }) {
  const [sets, setSets] = useState<Setlist[] | null>(null);
  const [editing, setEditing] = useState<Setlist | null>(null);
  const [code, setCode] = useState<{ code: string; note?: string } | null>(null);
  const [del, setDel] = useState<string | null>(null);
  const refresh = () =>
    listSetlists()
      .then(setSets)
      .catch(() => setSets([]));
  useEffect(() => {
    void refresh();
  }, []);

  const byId = new Map((projects ?? []).map((p) => [p.id, p]));
  const songsOf = (s: Setlist) => s.items.map((id) => byId.get(id)).filter((p): p is ProjectRecord => !!p);

  async function share(s: Setlist) {
    const r = await makeShareCode({ setlist: s });
    setCode({ code: r.code, note: r.fileSongs ? `영상 파일로 연 곡 ${r.fileSongs}개는 받은 사람도 같은 영상 파일이 있어야 해요 (곡 이름·구간만 전달돼요).` : undefined });
  }

  if (editing)
    return (
      <SetlistEditor
        initial={editing}
        projects={projects ?? []}
        onDone={async (s) => {
          setEditing(null);
          if (s) await putSetlist(s);
          onChanged();
          void refresh();
        }}
      />
    );

  return (
    <section>
      <div className="section-row">
        <h2 className="section-title">세트리스트</h2>
        <button className="link small" onClick={() => setEditing(newSetlist(`세트리스트 ${(sets?.length ?? 0) + 1}`))}>
          + 새로 만들기
        </button>
      </div>
      {sets?.length === 0 && <p className="muted small">여러 곡을 공연 순서대로 묶어 두면, 편집·업로드 없이 거울로 이어서 연습할 수 있어요.</p>}
      <ul className="project-list">
        {sets?.map((s) => {
          const songs = songsOf(s);
          const total = songs.reduce((t, p) => t + (p.song.project.video.duration || 0), 0);
          return (
            <li key={s.id} className="card project-item set-item">
              <button className="thumb-sm set-thumb" onClick={() => songs.length && playSetSong(s.id, 0)} aria-label={`${s.title} 처음부터 재생`}>
                {songs.length}곡
              </button>
              <div className="grow">
                <div className="project-title">
                  {s.title}
                  {s.site && <span className="badge lime site-badge">모두의 세트</span>}
                </div>
                <div className="muted small">
                  {songs.length}곡{total > 0 ? ` · ${fmtTime(total)}` : ''} · 곡 사이 {s.gap}초
                </div>
                <div className="muted tiny set-songs">{songs.map((p) => p.song.project.title).join(' → ')}</div>
              </div>
              <div className="item-actions">
                <button className="btn small primary" disabled={!songs.length} onClick={() => playSetSong(s.id, 0)}>
                  처음부터
                </button>
                {!s.site && (
                  <button className="btn small ghost" onClick={() => setEditing(s)}>
                    편집
                  </button>
                )}
                <button className="btn small ghost" disabled={!songs.length} onClick={() => void share(s)}>
                  공유 코드
                </button>
                {!s.site && (
                <button
                  className={`btn small ${del === s.id ? 'danger' : 'ghost'}`}
                  onBlur={() => setDel(null)}
                  onClick={() => {
                    if (del !== s.id) return setDel(s.id);
                    setDel(null);
                    void deleteSetlist(s.id).then(refresh);
                  }}
                >
                  {del === s.id ? '정말 삭제' : '삭제'}
                </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {code && <ShareCodeDialog code={code.code} note={code.note} onClose={() => setCode(null)} />}
    </section>
  );
}

function SetlistEditor({ initial, projects, onDone }: { initial: Setlist; projects: ProjectRecord[]; onDone: (s: Setlist | null) => void }) {
  const [s, setS] = useState<Setlist>(initial);
  const [extra, setExtra] = useState<ProjectRecord[]>([]);
  const [link, setLink] = useState('');
  const [pick, setPick] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const all = [...projects, ...extra.filter((x) => !projects.some((p) => p.id === x.id))];
  const byId = new Map(all.map((p) => [p.id, p]));
  const items = s.items.filter((id) => byId.has(id));
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= items.length) return;
    const next = [...items];
    [next[i], next[j]] = [next[j], next[i]];
    setS({ ...s, items: next });
  };

  async function addLink() {
    setErr(null);
    try {
      const { id } = await createYouTubeProject(link);
      const { getProject } = await import('../core/storage');
      const rec = await getProject(id);
      if (rec) setExtra((x) => [...x, rec]);
      setS((cur) => ({ ...cur, items: [...cur.items, id] }));
      setLink('');
    } catch (e) {
      setErr(e instanceof LinkError ? e.message : String(e));
    }
  }

  return (
    <section className="card set-editor">
      <h2 className="section-title">세트리스트 {initial.items.length ? '편집' : '만들기'}</h2>
      <label className="field">
        <span className="small muted">이름</span>
        <input className="input" value={s.title} onChange={(e) => setS({ ...s, title: e.target.value })} aria-label="세트리스트 이름" />
      </label>
      <div className="field">
        <span className="small muted">곡 사이 쉬는 시간</span>
        <div className="row gap-s wrap">
          {GAPS.map((g) => (
            <button key={g} className={`rate-btn s${s.gap === g ? ' on' : ''}`} onClick={() => setS({ ...s, gap: g })}>
              {g === 0 ? '바로' : `${g}초`}
            </button>
          ))}
        </div>
      </div>

      <ol className="set-list">
        {items.map((id, i) => {
          const p = byId.get(id)!;
          return (
            <li key={`${id}-${i}`} className="set-row">
              <span className="set-no">{i + 1}</span>
              <span className="grow set-name">
                {p.song.project.title}
                <span className="muted tiny">
                  {' '}
                  {p.song.project.video.youtubeId ? '유튜브' : '영상 파일'}
                  {p.song.project.video.duration ? ` · ${fmtTime(p.song.project.video.duration)}` : ''}
                </span>
              </span>
              <button className="icon-btn s" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`${i + 1}번 곡 위로`}>
                ▲
              </button>
              <button className="icon-btn s" onClick={() => move(i, 1)} disabled={i === items.length - 1} aria-label={`${i + 1}번 곡 아래로`}>
                ▼
              </button>
              <button className="icon-btn s" onClick={() => setS({ ...s, items: items.filter((_, j) => j !== i) })} aria-label={`${i + 1}번 곡 빼기`}>
                ✕
              </button>
            </li>
          );
        })}
        {items.length === 0 && <li className="muted small">아래에서 곡을 더해주세요.</li>}
      </ol>

      <div className="field">
        <span className="small muted">이 기기에 있는 곡 더하기</span>
        <div className="row gap-s">
          <select className="input grow" value={pick} onChange={(e) => setPick(e.target.value)} aria-label="더할 곡">
            <option value="">곡 고르기…</option>
            {all.map((p) => (
              <option key={p.id} value={p.id}>
                {p.song.project.title}
              </option>
            ))}
          </select>
          <button
            className="btn"
            disabled={!pick}
            onClick={() => {
              setS({ ...s, items: [...items, pick] });
              setPick('');
            }}
          >
            더하기
          </button>
        </div>
      </div>
      <form
        className="field"
        onSubmit={(e) => {
          e.preventDefault();
          void addLink();
        }}
      >
        <span className="small muted">유튜브 링크로 더하기</span>
        <div className="row gap-s">
          <input className="input grow" type="url" inputMode="url" placeholder="https://youtu.be/…" value={link} onChange={(e) => setLink(e.target.value)} aria-label="더할 유튜브 링크" />
          <button className="btn" type="submit" disabled={!link.trim()}>
            더하기
          </button>
        </div>
      </form>
      {err && <p className="error small">{err}</p>}

      <div className="row gap">
        <button className="btn primary grow" onClick={() => onDone({ ...s, items, title: s.title.trim() || '세트리스트' })}>
          저장
        </button>
        <button className="btn ghost" onClick={() => onDone(null)}>
          취소
        </button>
      </div>
    </section>
  );
}

/** 공유 코드 붙여넣어 열기 */
export function ShareImport({ onChanged }: { onChanged: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function open() {
    setBusy(true);
    setErr(null);
    try {
      const r = await importShareCode(text);
      setText('');
      onChanged();
      if (r.setlistId) go(routes.set(r.setlistId, 0));
      else if (r.projectIds[0]) go(routes.play(r.projectIds[0]));
    } catch (e) {
      setErr(e instanceof ShareCodeError ? e.message : `공유 코드를 열 수 없어요: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack">
      <p className="muted small">팀원이 보낸 공유 코드(MS1.…)를 메시지째 붙여넣어도 돼요. 유튜브 곡은 바로 열리고, 영상 파일 곡은 같은 영상 파일을 골라 연결하면 돼요.</p>
      <textarea className="input code-box" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="MS1.…" aria-label="공유 코드" />
      {err && <p className="error small">{err}</p>}
      <button className="btn" disabled={!text.trim() || busy} onClick={() => void open()}>
        {busy ? '여는 중…' : '열기'}
      </button>
    </div>
  );
}
