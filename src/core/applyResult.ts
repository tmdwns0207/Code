// 분석 결과(기기·서버)를 프로젝트에 반영한다.
// 직접 추가한 멤버·직접 고친 파트·직접 맞춘 박자는 덮어쓰지 않는다.

import { PALETTE } from './members';
import type { Analysis, Beats, Member, Part, ProjectRecord, TrackSample } from './types';

export interface DetectResult {
  data: Record<string, TrackSample[]>;
  sampleRate: number;
  width: number;
  height: number;
  beats?: Beats | null;
  parts?: Part[];
  /** 관객으로 보고 뺀 ID — 멤버 목록에서 숨김('멤버 아님', 되돌릴 수 있음) */
  excluded?: number[];
  /** 무대 위 인원 추정 (멤버 수를 알려주지 않았을 때) */
  estimatedMembers?: number;
}

export function applyDetectResult(r: ProjectRecord, res: DetectResult, expectedMembers: number | undefined): ProjectRecord {
  const old = r.analysis;
  const manual = old.members.filter((m) => m.trackId >= 100);
  const excluded = new Set(res.excluded ?? []);
  const found: Member[] = Object.keys(res.data).map((k) => {
    const id = Number(k);
    return { trackId: id, name: '', color: PALETTE[(id - 1) % PALETTE.length], ...(excluded.has(id) ? { hidden: true } : {}) };
  });
  const analysis: Analysis = {
    ...old,
    project: { ...old.project, video: { ...old.project.video, width: res.width, height: res.height } },
    tracks: { sampleRate: res.sampleRate, data: res.data },
    members: [...found, ...manual],
    idFixes: [],
    merges: [],
    // 알려준 인원이 없으면 추정 인원으로: 그보다 많이 잡힌 ID는 '합치기 후보'로 따로 보인다
    expectedMembers: expectedMembers ?? (res.estimatedMembers && res.estimatedMembers > 0 ? res.estimatedMembers : undefined),
    // 서버가 찾은 박자는 박자 정보가 없을 때만 (직접 맞춘 박자를 덮지 않음)
    beats: old.beats ?? res.beats ?? undefined,
    // 파트 후보는 파트가 없거나 모두 자동 추정일 때만
    parts: res.parts && res.parts.length && old.parts.every((p) => p.source === 'auto') ? res.parts : old.parts,
  };
  const keepMine = r.myTrackId !== undefined && r.myTrackId >= 100 ? r.myTrackId : undefined;
  return { ...r, analysis, analyzed: true, dismissedSwaps: [], checkedMoments: [], myTrackId: keepMine };
}
