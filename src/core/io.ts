// 설계서의 분석 JSON 형식 ↔ 앱 내부 형식 변환
// 설계서 형식: tracks = { sampleRate: 10, "3": [[t,x,y,w,h,conf], ...] }

import { ensureMembers } from './members';
import { sortParts } from './parts';
import type { Analysis, Beats, Part, Stage, TrackSample } from './types';

export class AnalysisFormatError extends Error {}

function num(v: unknown, name: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new AnalysisFormatError(`${name} 값이 숫자가 아니에요`);
  return v;
}

function obj(v: unknown, name: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new AnalysisFormatError(`${name} 항목이 없어요`);
  return v as Record<string, unknown>;
}

export function fromAnalysisJSON(input: unknown): Analysis {
  const root = obj(input, '분석 JSON');
  const project = obj(root.project, 'project');
  const video = obj(project.video, 'project.video');
  const tracksIn = obj(root.tracks ?? { sampleRate: 10 }, 'tracks');
  const sampleRate = typeof tracksIn.sampleRate === 'number' ? tracksIn.sampleRate : 10;
  const data: Record<string, TrackSample[]> = {};
  for (const [k, v] of Object.entries(tracksIn)) {
    if (k === 'sampleRate') continue;
    if (!Array.isArray(v)) continue;
    const rows = v
      .filter((r): r is number[] => Array.isArray(r) && r.length >= 5 && r.every((x) => typeof x === 'number'))
      .map((r) => [r[0], r[1], r[2], r[3], r[4], r[5] ?? 1] as TrackSample)
      .sort((a, b) => a[0] - b[0]);
    data[k] = rows;
  }
  const membersIn = Array.isArray(root.members) ? root.members : [];
  const partsIn = Array.isArray(root.parts) ? root.parts : [];
  const beatsIn = root.beats as Beats | undefined;
  const stageIn = root.stage as Stage | undefined;

  const a: Analysis = {
    project: {
      id: String(project.id ?? 'p_import'),
      title: String(project.title ?? '제목 없음'),
      teamId: project.teamId ? String(project.teamId) : undefined,
      video: {
        url: video.url ? String(video.url) : undefined,
        youtubeId: typeof video.youtubeId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(video.youtubeId) ? video.youtubeId : undefined,
        fps: typeof video.fps === 'number' ? video.fps : 30,
        width: num(video.width, 'video.width'),
        height: num(video.height, 'video.height'),
        duration: num(video.duration, 'video.duration'),
      },
    },
    members: membersIn.map((m) => {
      const o = obj(m, 'members[]');
      return {
        trackId: num(o.trackId, 'members.trackId'),
        name: String(o.name ?? ''),
        color: typeof o.color === 'string' ? o.color : '#8C929C',
        assignedUser: o.assignedUser ? String(o.assignedUser) : undefined,
        hidden: o.hidden === true ? true : undefined,
      };
    }),
    tracks: { sampleRate, data },
    parts: sortParts(
      partsIn.map((p): Part => {
        const o = obj(p, 'parts[]');
        const type = o.type === 'solo' || o.type === 'center' || o.type === 'unit' ? o.type : 'all';
        return {
          start: num(o.start, 'parts.start'),
          end: num(o.end, 'parts.end'),
          trackIds: Array.isArray(o.trackIds) ? o.trackIds.filter((x): x is number => typeof x === 'number') : [],
          type,
          source: o.source === 'manual' ? 'manual' : 'auto',
          ...(typeof o.label === 'string' ? { label: o.label } : {}),
        };
      }),
    ),
    beats:
      beatsIn && Array.isArray(beatsIn.times)
        ? { bpm: Number(beatsIn.bpm) || 0, times: beatsIn.times.filter((x) => typeof x === 'number'), countOneAt: Number(beatsIn.countOneAt) || beatsIn.times[0] || 0 }
        : undefined,
    stage: stageIn && Array.isArray(stageIn.corners) && stageIn.corners.length === 4 ? { corners: stageIn.corners } : undefined,
    loops: Array.isArray(root.loops) ? (root.loops as Analysis['loops']) : [],
    idFixes: Array.isArray(root.idFixes) ? (root.idFixes as Analysis['idFixes']) : [],
    merges: Array.isArray(root.merges) ? (root.merges as Analysis['merges']) : [],
    expectedMembers: typeof root.expectedMembers === 'number' ? root.expectedMembers : undefined,
    serverResultId: typeof root.serverResultId === 'string' ? root.serverResultId : undefined,
  };
  return ensureMembers(a);
}

export function toAnalysisJSON(a: Analysis): Record<string, unknown> {
  const tracks: Record<string, unknown> = { sampleRate: a.tracks.sampleRate };
  for (const [k, v] of Object.entries(a.tracks.data)) tracks[k] = v;
  return {
    project: a.project,
    members: a.members,
    tracks,
    parts: a.parts,
    beats: a.beats,
    stage: a.stage,
    loops: a.loops,
    idFixes: a.idFixes,
    merges: a.merges,
    expectedMembers: a.expectedMembers,
    serverResultId: a.serverResultId,
  };
}

/** 분석 없이 영상만 연 경우의 빈 분석 데이터 (플레이어 기본 기능만 사용) */
export function emptyAnalysis(id: string, title: string, width: number, height: number, duration: number): Analysis {
  return {
    project: { id, title, video: { fps: 30, width, height, duration } },
    members: [],
    tracks: { sampleRate: 10, data: {} },
    parts: [],
    loops: [],
    idFixes: [],
    merges: [],
  };
}
