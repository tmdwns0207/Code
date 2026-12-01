// 곡 데이터 도우미: 구간(인트로·후렴 …) 다루기, 저장 형식 읽고 쓰기, 예전 형식에서 옮기기

import type { ProjectInfo, ProjectRecord, Section, Song } from './types';

export function emptySong(id: string, title: string, width: number, height: number, duration: number): Song {
  return { project: { id, title, video: { width, height, duration } }, sections: [] };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** 시작 순 정렬, 같은 시작(0.05초 안)은 뒤에 넣은 것만 남김 */
export function normalizeSections(list: Section[]): Section[] {
  const out: Section[] = [];
  for (const s of list) {
    if (!Number.isFinite(s.start)) continue;
    const start = Math.max(0, r2(s.start));
    const end = s.end !== undefined && Number.isFinite(s.end) && s.end - start >= 0.3 ? r2(s.end) : undefined;
    const name = (s.name ?? '').trim().slice(0, 30) || '구간';
    const i = out.findIndex((x) => Math.abs(x.start - start) < 0.05);
    const item: Section = end !== undefined ? { name, start, end } : { name, start };
    if (i >= 0) out[i] = item;
    else out.push(item);
  }
  return out.sort((a, b) => a.start - b.start);
}

/** i번째 구간이 끝나는 시간 */
export function sectionEnd(list: Section[], i: number, duration: number): number {
  const s = list[i];
  if (s.end !== undefined) return s.end;
  const next = list.slice(i + 1).find((x) => x.start > s.start + 0.05);
  return next ? next.start : Math.max(s.start + 0.3, duration);
}

/** t 순간에 해당하는 구간 번호 (시작이 t 이하인 마지막 구간, 끝을 지났으면 -1) */
export function sectionAt(list: Section[], t: number, duration: number): number {
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].start <= t + 0.05) return t < sectionEnd(list, i, duration) ? i : -1;
  }
  return -1;
}

/** 다음·이전 구간으로 갈 시간. 이전은 지금 구간 시작에서 2초 넘게 지났으면 지금 구간 처음으로 */
export function sectionJump(list: Section[], t: number, dir: 1 | -1): number | null {
  if (!list.length) return null;
  if (dir > 0) {
    const n = list.find((s) => s.start > t + 0.3);
    return n ? n.start : null;
  }
  const before = list.filter((s) => s.start <= t + 0.05);
  const cur = before[before.length - 1];
  if (cur && t - cur.start > 2) return cur.start;
  const prev = before[before.length - 2];
  return prev ? prev.start : cur ? cur.start : null;
}

export const SECTION_NAMES = ['인트로', '1절', '프리코러스', '후렴', '2절', '브릿지', '댄스 브레이크', '아웃트로'];

/** 다음에 넣을 구간 이름 추천 (이미 쓴 이름은 "후렴 2"처럼 번호) */
export function suggestName(list: Section[]): string {
  const used = new Set(list.map((s) => s.name));
  const base = SECTION_NAMES.find((n) => !used.has(n));
  if (base) return base;
  let k = 2;
  while (used.has(`구간 ${k}`)) k++;
  return `구간 ${k}`;
}

// ───── 저장 형식 ─────

export class SongFormatError extends Error {}

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);

/** 예전 형식의 반복 구간·파트 이름 → 구간 */
function legacySections(o: Record<string, unknown>): Section[] {
  const out: Section[] = [];
  const parts = Array.isArray(o.parts) ? (o.parts as Record<string, unknown>[]) : [];
  for (const p of parts) if (p && typeof p.label === 'string' && p.label.trim()) out.push({ name: p.label, start: num(p.start) });
  const loops = Array.isArray(o.loops) ? (o.loops as Record<string, unknown>[]) : [];
  for (const l of loops) if (l) out.push({ name: str(l.name, '구간'), start: num(l.start), end: num(l.end) });
  return out;
}

export function songToJSON(s: Song): Record<string, unknown> {
  return { v: 2, project: s.project, sections: s.sections };
}

/** 팀 서버 등에 저장한 곡 내용 읽기 (예전 분석 JSON 형식도 받는다) */
export function songFromJSON(input: unknown, fallback?: ProjectInfo): Song {
  if (!input || typeof input !== 'object') throw new SongFormatError('곡 데이터가 없어요.');
  const o = input as Record<string, unknown>;
  const p = (o.project ?? {}) as Record<string, unknown>;
  const v = (p.video ?? {}) as Record<string, unknown>;
  const yid = typeof v.youtubeId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(v.youtubeId) ? v.youtubeId : undefined;
  const project: ProjectInfo = {
    id: str(p.id, fallback?.id ?? 'p'),
    title: str(p.title, fallback?.title ?? '제목 없음').slice(0, 200),
    video: {
      url: typeof v.url === 'string' ? v.url : fallback?.video.url,
      youtubeId: yid ?? fallback?.video.youtubeId,
      width: num(v.width, fallback?.video.width ?? 1280) || 1280,
      height: num(v.height, fallback?.video.height ?? 720) || 720,
      duration: num(v.duration, fallback?.video.duration ?? 0),
    },
  };
  const raw = Array.isArray(o.sections) ? (o.sections as Record<string, unknown>[]) : legacySections(o);
  const sections = normalizeSections(
    raw.slice(0, 200).map((s) => ({ name: str((s as Section).name, '구간'), start: num((s as Section).start), end: (s as Section).end === undefined ? undefined : num((s as Section).end) })),
  );
  return { project, sections };
}

/**
 * IndexedDB에서 읽은 레코드를 지금 형식으로.
 * 예전 형식(analysis: 분석 결과·멤버·파트·반복 구간)은 반복 구간과 파트 이름만 구간으로 옮긴다. 데모는 버린다.
 */
export function migrateRecord(raw: unknown): ProjectRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.isDemo === true) return null;
  if (r.song && typeof r.song === 'object') return r as unknown as ProjectRecord;
  if (!r.analysis || typeof r.analysis !== 'object') return null;
  const song = songFromJSON(r.analysis);
  const pb = r.playback as Record<string, unknown> | undefined;
  return {
    id: str(r.id),
    song,
    hasVideo: r.hasVideo === true,
    updatedAt: num(r.updatedAt, Date.now()),
    playback: pb
      ? { t: num(pb.t), rate: num(pb.rate, 1) || 1, mirror: pb.mirror !== false, loop: (pb.loop as { a: number; b: number } | null) ?? null, loopOn: pb.loopOn === true }
      : undefined,
    thumb: typeof r.thumb === 'string' ? r.thumb : undefined,
    lastOpenedAt: typeof r.lastOpenedAt === 'number' ? r.lastOpenedAt : undefined,
    remote: r.remote as ProjectRecord['remote'],
    shareToTeam: r.shareToTeam === true ? true : undefined,
  };
}
