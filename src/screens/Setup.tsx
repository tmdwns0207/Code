import { useEffect, useMemo, useRef, useState } from 'react';
import { go, routes } from '../App';
import { IconBack, IconSwap, IconTrash } from '../components/Icons';
import { AutoDetect } from '../components/AutoDetect';
import { ReviewMoments } from '../components/ReviewMoments';
import { StagePicker } from '../components/StagePicker';
import { findMoments } from '../core/moments';
import { makeStageFilter } from '../core/stage';
import { PartBar } from '../components/PartBar';
import { makeThumbs, type ThumbRequest } from '../detect/thumbs';
import { audienceTrackIds } from '../detect/audience';
import { getRecording } from '../analysisManager';
import { makeBeatGrid } from '../core/beats';
import { fmtTime, josa, parseTime } from '../core/format';
import { hasTrackData, memberCoverage, memberName, memberSide, nextFreeColor, nextManualId, PALETTE, shortTrackIds, suggestMergeTarget, visibleMembers } from '../core/members';
import { deletePart, moveBoundary, partColor, partTitle, splitPart, TYPE_LABEL, updatePart } from '../core/parts';
import { suggestSwaps } from '../core/swaps';
import { TrackResolver } from '../core/tracks';
import type { Analysis, Member, Part, PartType, ProjectRecord } from '../core/types';
import { Camera, cropView, drawFrame, fitCanvas } from '../player/render';

type Update = (fn: (r: ProjectRecord) => ProjectRecord) => void;

function MemberThumb({ a, id, color, isDemo, dashed, src }: { a: Analysis; id: number; color: string; isDemo: boolean; dashed?: boolean; src?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !isDemo) return;
    const fit = fitCanvas(c);
    if (!fit) return;
    const r = new TrackResolver(a);
    const cov = memberCoverage(a, id);
    if (!cov) return;
    const t = cov.first + (cov.last - cov.first) * 0.15;
    const b = r.rawMerged(id, t) ?? r.raw(id, cov.first);
    if (!b) return;
    const cam = new Camera().target(b, fit.cw, fit.ch, a.project.video.width, a.project.video.height, 1.15);
    drawFrame(fit.ctx, cropView(fit.cw, fit.ch, cam, false), { kind: 'demo', t }, a.project.video.width, a.project.video.height);
  }, [a, id, isDemo]);
  return (
    <div className={`thumb${dashed ? ' dashed' : ''}`} style={{ borderColor: dashed ? undefined : color }}>
      {isDemo && <canvas ref={ref} />}
      {!isDemo && src && <img src={src} alt="" />}
    </div>
  );
}

function TimeInput({ value, onCommit, label }: { value: number; onCommit: (t: number) => void; label: string }) {
  const [text, setText] = useState(fmtTime(value) + (value % 1 ? `.${Math.round((value % 1) * 10)}` : ''));
  useEffect(() => {
    setText(fmtTime(value) + (value % 1 ? `.${Math.round((value % 1) * 10)}` : ''));
  }, [value]);
  return (
    <input
      className="input time"
      aria-label={label}
      value={text}
      inputMode="decimal"
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        const t = parseTime(text);
        if (t === null) setText(fmtTime(value));
        else onCommit(t);
      }}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

export function SetupScreen({ record, update, videoUrl }: { record: ProjectRecord; update: Update; videoUrl: string | null }) {
  const a = record.analysis;
  const dur = a.project.video.duration;
  const members = visibleMembers(a, false);
  const byId = useMemo(() => new Map(a.members.map((m) => [m.trackId, m])), [a.members]);
  const shorts = useMemo(() => shortTrackIds(a), [a]);
  const swaps = useMemo(
    () => (record.analyzed ? suggestSwaps(a, members.map((m) => m.trackId), record.dismissedSwaps) : []),
    [a.tracks, a.idFixes, a.merges, a.members, record.dismissedSwaps, record.analyzed],
  );
  const [selPart, setSelPart] = useState<number | null>(null);
  const [manual, setManual] = useState({ a: '', b: '', at: '' });
  const [bpmText, setBpmText] = useState(a.beats ? String(a.beats.bpm) : '');
  const [firstText, setFirstText] = useState(a.beats ? String(a.beats.countOneAt) : '0');
  const hidden = a.members.filter((m) => m.hidden);
  // 이미 분석한 결과에서 관객으로 보이는 ID (아직 빼지 않은 것)
  const audienceIds = useMemo(
    () => (hasTrackData(a) ? audienceTrackIds(a.tracks.data, a.project.video.height).filter((id) => !a.members.find((m) => m.trackId === id)?.hidden) : []),
    // eslint 없음: 추적 결과·숨김이 바뀔 때만
    [a.tracks, a.members, a.project.video.height],
  );
  /** 개발용: 검출 기록 + 지금 이름·교환 보정을 파일로 (영상은 담지 않음) */
  const recording = record.isDemo ? undefined : getRecording(record.id);
  async function exportRecording() {
    if (!recording) return;
    const payload = {
      v: 1,
      kind: 'mirrorstep-detections',
      title: a.project.title,
      duration: a.project.video.duration,
      ...recording,
      members: a.members,
      idFixes: a.idFixes,
      merges: a.merges,
      expectedMembersSet: a.expectedMembers,
      tracks: a.tracks,
    };
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    let blob: Blob = new Blob([bytes], { type: 'application/json' });
    let ext = 'json';
    if (typeof CompressionStream === 'function') {
      blob = await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
      ext = 'json.gz';
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${a.project.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)}.mirrorstep-dets.${ext}`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    const size = blob.size >= 1024 * 1024 ? `${(blob.size / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(blob.size / 1024))}KB`;
    setStageNote(`분석 데이터를 내보냈어요 (${size}, 영상은 들어 있지 않아요). 이 파일을 Claude 대화에 첨부해 주세요.`);
  }

  function hideAudience() {
    setA((x) => {
      const have = new Set(x.members.map((m) => m.trackId));
      const members = x.members.map((m) => (audienceIds.includes(m.trackId) ? { ...m, hidden: true } : m));
      for (const id of audienceIds) if (!have.has(id)) members.push({ trackId: id, name: '', color: '#8C929C', hidden: true });
      return { ...x, members };
    });
    setStageNote(`관객으로 보이는 ID ${audienceIds.join(', ')}을(를) 멤버에서 뺐어요. 아래 "뺀 것"에서 되돌릴 수 있어요.`);
  }
  const thumbs = useVideoThumbs(record.isDemo ? null : videoUrl, a);
  const [panel, setPanel] = useState<'review' | 'stage' | null>(null);
  const [stageNote, setStageNote] = useState<string | null>(null);
  const hasTracks = hasTrackData(a);
  const momentsLeft = useMemo(() => {
    if (!hasTracks || panel) return 0;
    const done = new Set(record.checkedMoments ?? []);
    return findMoments(a, members.map((m) => m.trackId)).filter((m) => !done.has(m.key)).length;
    // eslint 없음: 멤버 목록·추적·보정이 바뀔 때만 다시 계산
  }, [a.tracks, a.idFixes, a.merges, a.members, record.checkedMoments, panel, hasTracks]);

  function saveStage(stage: Analysis['stage']) {
    const filter = makeStageFilter(stage);
    let hiddenNow: number[] = [];
    setA((x) => {
      if (!filter) return { ...x, stage };
      // 발이 80% 넘게 무대 밖에 있던 ID는 "멤버 아님"으로
      hiddenNow = Object.entries(x.tracks.data)
        .filter(([, s]) => s.length > 0 && s.filter((r) => !filter(r[1], r[2], r[3], r[4])).length / s.length > 0.8)
        .map(([k]) => Number(k));
      return { ...x, stage, members: x.members.map((m) => (hiddenNow.includes(m.trackId) ? { ...m, hidden: true } : m)) };
    });
    setStageNote(
      !stage ? '무대 영역을 없앴어요.' : hiddenNow.length ? `무대 밖에 있던 ID ${hiddenNow.join(', ')}을(를) 멤버에서 뺐어요. 아래에서 되돌릴 수 있어요.` : '무대 영역을 저장했어요. 다음 자동 찾기부터 무대 밖 사람은 빼요.',
    );
    setPanel(null);
  }

  const [confirmDel, setConfirmDel] = useState<number | null>(null);

  function addMember() {
    setA((x) => ({ ...x, members: [...x.members, { trackId: nextManualId(x), name: '', color: nextFreeColor(x) }] }));
  }

  function deleteMember(id: number) {
    if (confirmDel !== id) {
      setConfirmDel(id);
      return;
    }
    setConfirmDel(null);
    setA((x) => ({
      ...x,
      members: x.members.filter((m) => m.trackId !== id),
      // 이 멤버가 담당이던 파트는 전원 파트로 돌린다
      parts: x.parts.map((p) => {
        if (!p.trackIds.includes(id)) return p;
        const rest = p.trackIds.filter((t) => t !== id);
        return p.type === 'all' ? { ...p, trackIds: rest } : rest.length ? { ...p, trackIds: rest } : { ...p, type: 'all' as const, trackIds: rest };
      }),
    }));
    if (record.myTrackId === id) update((r) => ({ ...r, myTrackId: undefined }));
  }

  const setA = (fn: (a: Analysis) => Analysis) => update((r) => ({ ...r, analysis: fn(r.analysis) }));
  const setMember = (id: number, patch: Partial<Member>) =>
    setA((x) => ({ ...x, members: x.members.map((m) => (m.trackId === id ? { ...m, ...patch } : m)) }));
  const setParts = (parts: Part[]) => setA((x) => ({ ...x, parts }));

  function cycleColor(m: Member) {
    const i = PALETTE.findIndex((c) => c.toLowerCase() === m.color.toLowerCase());
    setMember(m.trackId, { color: PALETTE[(i + 1) % PALETTE.length] });
  }

  function applySwap(at: number, x: number, y: number) {
    setA((an) => ({ ...an, idFixes: [...an.idFixes, { at, swap: [x, y] }] }));
  }

  function applyManual() {
    const x = Number(manual.a);
    const y = Number(manual.b);
    const at = parseTime(manual.at);
    if (!x || !y || x === y || at === null) return;
    applySwap(at, x, y);
    setManual({ a: '', b: '', at: '' });
  }

  function applyBeats() {
    const bpm = Number(bpmText);
    const first = parseTime(firstText) ?? 0;
    if (!Number.isFinite(bpm) || bpm < 40 || bpm > 240) return;
    setA((x) => ({ ...x, beats: makeBeatGrid(bpm, first, dur) }));
  }

  function setPartWho(i: number, value: string) {
    const p = a.parts[i];
    if (value === 'all') setParts(updatePart(a.parts, i, { type: 'all', trackIds: members.map((m) => m.trackId) }));
    else setParts(updatePart(a.parts, i, { trackIds: [Number(value)], type: p.type === 'all' ? 'solo' : p.type }));
  }

  function setPartStart(i: number, t: number) {
    const prev = a.parts[i - 1];
    if (prev && Math.abs(prev.end - a.parts[i].start) < 0.05) setParts(moveBoundary(a.parts, i - 1, t));
    else setParts(updatePart(a.parts, i, { start: Math.max(0, Math.min(t, a.parts[i].end - 0.5)) }));
  }

  if (panel === 'review') return <ReviewMoments record={record} update={update} videoUrl={record.isDemo ? null : videoUrl} onClose={() => setPanel(null)} />;
  if (panel === 'stage') return <StagePicker analysis={a} videoUrl={record.isDemo ? null : videoUrl} onSave={saveStage} onClose={() => setPanel(null)} />;

  return (
    <div className="page setup">
      <div className="topbar">
        <button className="icon-btn" onClick={() => go(routes.home)} aria-label="처음으로">
          <IconBack />
        </button>
        <input
          id="project-title"
          className="title-input"
          aria-label="프로젝트 이름"
          value={a.project.title}
          maxLength={60}
          onChange={(e) => setA((x) => ({ ...x, project: { ...x.project, title: e.target.value } }))}
          onBlur={(e) => !e.target.value.trim() && setA((x) => ({ ...x, project: { ...x.project, title: '제목 없음' } }))}
        />
      </div>

      <div className="eyebrow">{record.analyzed ? '분석 완료 · 2/3 단계' : '영상만 · 2/3 단계'}</div>
      {record.analyzed && hasTrackData(a) ? (
        <>
          <h1>누가 누구인지 알려주세요</h1>
          <p className="muted lead">
            {members.filter((m) => hasTrackData(a, m.trackId)).length}명을 찾았어요. 이름을 붙이면 팀원 모두에게 같은 이름으로 보여요.
          </p>
        </>
      ) : (
        <>
          <h1>멤버와 파트를 정해주세요</h1>
          <p className="muted lead">
            멤버를 직접 추가하고 파트를 정하세요. 멤버는 파트 지정과 "내 파트만 재생"에 쓰여요. 내 자리를 크게 보려면 연습 화면의 "확대 위치 편집"을 쓰세요.
          </p>
        </>
      )}

      {!record.isDemo && record.hasVideo && <AutoDetect record={record} />}
      {recording && (
        <div className="card dev-export">
          <p className="small muted">
            <b>개발용 · 추적 개선 자료</b> — 방금 이 기기에서 분석한 검출 기록(박스 위치·점수·색 숫자만, 영상 없음)과 지금까지 고친 이름·교환을 파일로 저장해요. 이름을 다 고친 뒤 내보내면 더 정확하게 개선할 수 있어요. 앱을 닫으면 사라져요.
          </p>
          <button className="btn small" onClick={() => void exportRecording()}>
            분석 데이터 내보내기
          </button>
        </div>
      )}
      {audienceIds.length > 0 && (
        <div className="card audience-card">
          <p className="small">
            <b>관객으로 보이는 ID {audienceIds.join(', ')}</b> — 화면 아래에 머리만 보이거나 카메라 바로 앞에 있는 사람이에요. 멤버 이름이 관객과 섞였다면 "사람 찾기"를 다시 하면 처음부터 관객을 빼고 찾아요.
          </p>
          <button className="btn small primary" onClick={hideAudience}>
            멤버에서 빼기
          </button>
        </div>
      )}
      {a.project.video.youtubeId && (
        <p className="card muted small">
          유튜브 링크로 연 영상은 화면 속 사람을 자동으로 찾을 수 없어요. 아래 <b>+ 멤버 직접 추가</b>로 멤버를 넣고, 파트 타임라인에서 구간마다 누구 파트인지 정해주세요. BPM을 넣으면 8카운트도 쓸 수 있어요.
        </p>
      )}

      <div className="row gap wrap check-row">
        {hasTracks && (
          <button className={`btn grow${momentsLeft > 0 ? ' outline-lime' : ''}`} onClick={() => setPanel('review')}>
            누가 누구? 확인{momentsLeft > 0 ? ` · ${momentsLeft}곳` : ' · 모두 확인함'}
          </button>
        )}
        {(videoUrl || record.isDemo) && (
          <button className="btn grow" onClick={() => setPanel('stage')}>
            무대 영역 {a.stage ? '수정' : '지정'}
          </button>
        )}
      </div>
      {stageNote && <p className="muted small">{stageNote}</p>}

      <div className="stack">
        {members.map((m) => {
          const cov = memberCoverage(a, m.trackId);
          const mine = record.myTrackId === m.trackId;
          return (
            <div className="card member-card" key={m.trackId}>
              <button className="thumb-btn" onClick={() => cycleColor(m)} title="색 바꾸기" aria-label={`${memberName(m)} 색 바꾸기`}>
                <MemberThumb a={a} id={m.trackId} color={m.color} isDemo={record.isDemo} src={thumbs[m.trackId]} />
              </button>
              <div className="grow">
                <div className="muted small">
                  {cov ? `ID ${m.trackId} · ${memberSide(a, m.trackId)} · 등장 ${fmtTime(cov.visible)}` : '직접 추가 · 화면 박스 없음'}
                </div>
                <input
                  className="input"
                  placeholder="이름 입력"
                  value={m.name}
                  maxLength={12}
                  onChange={(e) => setMember(m.trackId, { name: e.target.value })}
                />
              </div>
              <div className="col gap-s">
                <button className={`pill${mine ? ' lime' : ''}`} onClick={() => update((r) => ({ ...r, myTrackId: mine ? undefined : m.trackId }))}>
                  내 파트
                </button>
                {cov ? (
                  <button className="link small" onClick={() => setMember(m.trackId, { hidden: true })}>
                    멤버 아님
                  </button>
                ) : (
                  <button className={`link small${confirmDel === m.trackId ? ' danger-text' : ''}`} onClick={() => deleteMember(m.trackId)} onBlur={() => setConfirmDel(null)}>
                    {confirmDel === m.trackId ? '정말 삭제' : '삭제'}
                  </button>
                )}
              </div>
            </div>
          );
        })}

        <button className="btn ghost block add-member" onClick={addMember}>
          + 멤버 직접 추가
        </button>

        {shorts.map((id) => (
          <ShortCard
            key={id}
            a={a}
            id={id}
            isDemo={record.isDemo}
            src={thumbs[id]}
            members={members.filter((m) => m.trackId !== id)}
            onMerge={(into) => setA((x) => ({ ...x, merges: [...x.merges, { from: id, into }] }))}
            onHide={() => setMember(id, { hidden: true })}
          />
        ))}

        {(hidden.length > 0 || a.merges.length > 0) && (
          <div className="muted small chips-line">
            {a.merges.map((mg) => (
              <span key={`m${mg.from}`} className="mini-chip">
                ID {mg.from} → {memberName(byId.get(mg.into), mg.into)}에 합침
                <button className="link" onClick={() => setA((x) => ({ ...x, merges: x.merges.filter((q) => q.from !== mg.from) }))}>
                  되돌리기
                </button>
              </span>
            ))}
            {hidden.map((m) => (
              <span key={`h${m.trackId}`} className="mini-chip">
                ID {m.trackId} 제외됨
                <button className="link" onClick={() => setMember(m.trackId, { hidden: undefined })}>
                  되돌리기
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="section-head">
        <h2>파트 타임라인</h2>
        <span className="muted small">{a.parts.some((p) => p.source === 'auto') ? '자동 추정 · 끌어서 수정' : '끌어서 수정'}</span>
      </div>
      {a.parts.length === 0 ? (
        <button
          className="btn block"
          onClick={() => setParts([{ start: 0, end: dur, trackIds: members.map((m) => m.trackId), type: 'all', source: 'manual' }])}
        >
          파트 나누기 시작 (전체를 한 구간으로)
        </button>
      ) : (
        <>
          <PartBar parts={a.parts} duration={dur} byId={byId} onChange={setParts} selected={selPart} onSelect={(i) => setSelPart(i === selPart ? null : i)} />
          <div className="part-rows">
            {a.parts.map((p, i) => (
              <div key={i} className="part-row-wrap">
                <button className="part-row" onClick={() => setSelPart(i === selPart ? null : i)} aria-expanded={selPart === i}>
                  <span className="part-time">
                    {fmtTime(p.start)}–{fmtTime(p.end)}
                  </span>
                  <span className={`part-chip${p.type === 'all' ? ' all' : ''}`} style={{ background: partColor(p, byId) }}>
                    {partTitle(p, byId)}
                  </span>
                </button>
                {selPart === i && (
                  <div className="part-editor card">
                    <div className="row gap wrap">
                      <label className="field">
                        <span>누구</span>
                        <select className="input" value={p.type === 'all' ? 'all' : String(p.trackIds[0] ?? '')} onChange={(e) => setPartWho(i, e.target.value)}>
                          <option value="all">전원</option>
                          {members.map((m) => (
                            <option key={m.trackId} value={m.trackId}>
                              {memberName(m)}
                            </option>
                          ))}
                        </select>
                      </label>
                      {p.type !== 'all' && (
                        <label className="field">
                          <span>종류</span>
                          <select className="input" value={p.type} onChange={(e) => setParts(updatePart(a.parts, i, { type: e.target.value as PartType }))}>
                            {(['solo', 'center', 'unit'] as PartType[]).map((t) => (
                              <option key={t} value={t}>
                                {TYPE_LABEL[t]}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <label className="field grow">
                        <span>이름</span>
                        <input
                          className="input"
                          placeholder="예: 후렴 1"
                          value={p.label ?? ''}
                          onChange={(e) => setParts(updatePart(a.parts, i, { label: e.target.value || undefined }))}
                        />
                      </label>
                    </div>
                    <div className="row gap wrap">
                      <label className="field">
                        <span>시작</span>
                        <TimeInput label="시작" value={p.start} onCommit={(t) => setPartStart(i, t)} />
                      </label>
                      <label className="field">
                        <span>끝</span>
                        <TimeInput label="끝" value={p.end} onCommit={(t) => setParts(moveBoundary(a.parts, i, t))} />
                      </label>
                      <div className="row gap end grow">
                        <button className="btn small" onClick={() => setParts(splitPart(a.parts, i))}>
                          반으로 나누기
                        </button>
                        <button
                          className="btn small ghost"
                          onClick={() => {
                            setParts(deletePart(a.parts, i));
                            setSelPart(null);
                          }}
                          aria-label="파트 삭제"
                        >
                          <IconTrash size={16} />
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      {swaps.map((s) => (
        <div className="card swap-card" key={s.key}>
          <span className="swap-icon">
            <IconSwap />
          </span>
          <p className="grow">
            {fmtTime(s.at)}에서 {josa(memberName(byId.get(s.a), s.a), '와', '과')} {josa(memberName(byId.get(s.b), s.b), '가', '이')} 바뀐 것 같나요? 그 지점에서 교환하면 이후 전체가 고쳐져요.
          </p>
          <div className="col gap-s">
            <button className="btn outline-lime" onClick={() => applySwap(s.at, s.a, s.b)}>
              교환
            </button>
            <button className="link small" onClick={() => update((r) => ({ ...r, dismissedSwaps: [...r.dismissedSwaps, s.key] }))}>
              아니요
            </button>
          </div>
        </div>
      ))}

      {record.analyzed && (
        <details className="card details">
          <summary>
            ID 교환 보정 {a.idFixes.length > 0 && <span className="muted">· {a.idFixes.length}건 적용됨</span>}
          </summary>
          {a.idFixes.map((f, i) => (
            <div key={i} className="row gap fix-row">
              <span className="grow">
                {fmtTime(f.at)}부터 {memberName(byId.get(f.swap[0]), f.swap[0])} ↔ {memberName(byId.get(f.swap[1]), f.swap[1])}
              </span>
              <button className="link" onClick={() => setA((x) => ({ ...x, idFixes: x.idFixes.filter((_, j) => j !== i) }))}>
                되돌리기
              </button>
            </div>
          ))}
          <p className="muted small">크롭이 다른 멤버를 따라가면, 바뀐 시점과 두 멤버를 골라 직접 교환하세요.</p>
          <div className="row gap wrap">
            <select className="input" value={manual.a} onChange={(e) => setManual({ ...manual, a: e.target.value })} aria-label="멤버 A">
              <option value="">멤버 A</option>
              {members.map((m) => (
                <option key={m.trackId} value={m.trackId}>
                  {memberName(m)}
                </option>
              ))}
            </select>
            <select className="input" value={manual.b} onChange={(e) => setManual({ ...manual, b: e.target.value })} aria-label="멤버 B">
              <option value="">멤버 B</option>
              {members.map((m) => (
                <option key={m.trackId} value={m.trackId}>
                  {memberName(m)}
                </option>
              ))}
            </select>
            <input className="input time" placeholder="1:27" value={manual.at} onChange={(e) => setManual({ ...manual, at: e.target.value })} aria-label="교환 시점" />
            <button className="btn small" onClick={applyManual}>
              교환
            </button>
          </div>
        </details>
      )}

      <details className="card details" open={!a.beats}>
        <summary>
          박자 {a.beats ? <span className="muted">· {a.beats.bpm} BPM</span> : <span className="muted">· 없음</span>}
        </summary>
        <p className="muted small">BPM과 첫 박(1)의 위치를 넣으면 8카운트를 만들어요. 연습 화면에서 카운트 숫자를 누르면 지금 박을 1로 다시 맞출 수 있어요.</p>
        <div className="row gap wrap">
          <label className="field">
            <span>BPM</span>
            <input className="input time" inputMode="decimal" value={bpmText} onChange={(e) => setBpmText(e.target.value)} />
          </label>
          <label className="field">
            <span>첫 박 (초 또는 m:ss)</span>
            <input className="input time" value={firstText} onChange={(e) => setFirstText(e.target.value)} />
          </label>
          <button className="btn small" onClick={applyBeats}>
            적용
          </button>
        </div>
      </details>

      <div className="bottom-cta">
        <button className="btn primary big block" onClick={() => go(routes.play(record.id))}>
          연습 시작하기
        </button>
      </div>
    </div>
  );
}

function ShortCard({
  a,
  id,
  isDemo,
  src,
  members,
  onMerge,
  onHide,
}: {
  a: Analysis;
  id: number;
  isDemo: boolean;
  src?: string;
  members: Member[];
  onMerge: (into: number) => void;
  onHide: () => void;
}) {
  const cov = memberCoverage(a, id);
  const suggested = useMemo(() => suggestMergeTarget(a, id), [a, id]);
  const [target, setTarget] = useState<string>(suggested ? String(suggested) : '');
  return (
    <div className="card short-card">
      <MemberThumb a={a} id={id} color="#888" isDemo={isDemo} dashed src={src} />
      <div className="grow">
        <div className="strong">
          {cov && cov.visible < (cov.last - cov.first) * 0.8
            ? `ID ${id} · ${fmtTime(cov.first)}~${fmtTime(cov.last)} 사이 ${fmtTime(cov.visible)} 등장`
            : `ID ${id} · ${fmtTime(cov?.first ?? 0)}~${fmtTime(cov?.last ?? 0)}에만 등장`}
        </div>
        <div className="muted small">
          {a.expectedMembers ? `멤버 수(${a.expectedMembers}명)보다 많이 잡힌 ID예요. ` : ''}다른 멤버가 가려지거나 겹친 동안 새로 잡혔을 수 있어요
        </div>
        <div className="row gap wrap short-actions">
          <select className="input small-select" value={target} onChange={(e) => setTarget(e.target.value)} aria-label="합칠 멤버">
            <option value="">합칠 멤버 선택</option>
            {members.map((m) => (
              <option key={m.trackId} value={m.trackId}>
                {memberName(m)}
                {m.trackId === suggested ? ' (추천)' : ''}
              </option>
            ))}
          </select>
          <button className="link small" onClick={onHide}>
            멤버 아님
          </button>
        </div>
      </div>
      <button className="btn white" disabled={!target} onClick={() => onMerge(Number(target))}>
        합치기
      </button>
    </div>
  );
}

/** 실제 영상에서 멤버별 썸네일 만들기 (보인 시간의 15% 지점) */
function useVideoThumbs(videoUrl: string | null, a: Analysis): Record<number, string> {
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const tracks = a.tracks;
  useEffect(() => {
    if (!videoUrl) return;
    const reqs: ThumbRequest[] = [];
    for (const [k, s] of Object.entries(tracks.data)) {
      if (s.length === 0) continue;
      // 가장 크게(가깝게) 잡힌 샘플 근처를 고른다
      const pick = s.reduce((best, r) => (r[4] * r[5] > best[4] * best[5] ? r : best), s[Math.floor(s.length * 0.15)]);
      reqs.push({ id: Number(k), t: pick[0], box: { x: pick[1], y: pick[2], w: pick[3], h: pick[4], conf: pick[5] } });
    }
    const ctrl = new AbortController();
    makeThumbs(videoUrl, reqs, ctrl.signal)
      .then((t) => !ctrl.signal.aborted && setThumbs(t))
      .catch(() => {});
    return () => ctrl.abort();
  }, [videoUrl, tracks]);
  return thumbs;
}
