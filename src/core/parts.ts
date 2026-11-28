import { memberName, NEUTRAL } from './members';
import type { Member, Part, PartType } from './types';

export const MIN_PART = 0.5;

export const TYPE_LABEL: Record<PartType, string> = {
  all: '전원',
  solo: '솔로',
  center: '센터',
  unit: '유닛',
};

export function sortParts(parts: Part[]): Part[] {
  return [...parts].sort((a, b) => a.start - b.start);
}

export function partIndexAt(parts: Part[], t: number): number {
  for (let i = 0; i < parts.length; i++) {
    if (t >= parts[i].start && t < parts[i].end) return i;
  }
  return -1;
}

export function partAt(parts: Part[], t: number): Part | null {
  const i = partIndexAt(parts, t);
  return i >= 0 ? parts[i] : null;
}

export function nextPart(parts: Part[], t: number): Part | null {
  for (const p of parts) if (p.start > t + 0.01) return p;
  return null;
}

/** 파트의 주인공 멤버들(전원 파트면 빈 배열) */
export function leadIds(p: Part): number[] {
  return p.type === 'all' ? [] : p.trackIds;
}

export function partColor(p: Part, byId: Map<number, Member>): string {
  if (p.type === 'all') return NEUTRAL;
  const m = byId.get(p.trackIds[0]);
  return m?.color ?? NEUTRAL;
}

/** "수빈 · 솔로", "전원 · 인트로" */
export function partTitle(p: Part, byId: Map<number, Member>): string {
  if (p.type === 'all') return p.label ? `전원 · ${p.label}` : '전원';
  const names = p.trackIds.map((id) => memberName(byId.get(id), id)).join('·');
  return `${names} · ${p.label && p.type === 'unit' ? p.label : TYPE_LABEL[p.type]}`;
}

/** "수빈 솔로", "전원 후렴 1" — 한 줄 짧은 표기 */
export function partShort(p: Part, byId: Map<number, Member>): string {
  if (p.type === 'all') return p.label ? `전원 ${p.label}` : '전원 안무';
  const names = p.trackIds.map((id) => memberName(byId.get(id), id)).join('·');
  return `${names} ${TYPE_LABEL[p.type]}`;
}

/** "내 파트만 재생"용: 내 멤버가 주인공인 구간들(겹치면 합침) */
export function mySegments(parts: Part[], myId: number | undefined): { start: number; end: number }[] {
  if (myId === undefined) return [];
  const segs = sortParts(parts)
    .filter((p) => p.type !== 'all' && p.trackIds.includes(myId))
    .map((p) => ({ start: p.start, end: p.end }));
  const out: { start: number; end: number }[] = [];
  for (const s of segs) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end + 0.05) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

/** 내 파트만 재생 중일 때, t가 구간 밖이면 이동할 시간. 구간 안이면 null */
export function myPartJump(segs: { start: number; end: number }[], t: number): number | null {
  if (segs.length === 0) return null;
  for (const s of segs) if (t >= s.start - 0.02 && t < s.end) return null;
  const next = segs.find((s) => s.start > t);
  return next ? next.start : segs[0].start;
}

function adjacent(a: Part, b: Part): boolean {
  return Math.abs(a.end - b.start) < 0.05;
}

/** 경계(앞 파트 끝 = 뒤 파트 시작)를 끌어서 옮긴다 */
export function moveBoundary(parts: Part[], index: number, time: number): Part[] {
  const out = parts.map((p) => ({ ...p }));
  const a = out[index];
  const b = out[index + 1];
  if (!a) return parts;
  const lo = a.start + MIN_PART;
  const hi = b ? b.end - MIN_PART : Infinity;
  const t = Math.round(Math.max(lo, Math.min(hi, time)) * 10) / 10;
  const linked = b && adjacent(a, b);
  a.end = t;
  a.source = 'manual';
  if (linked) {
    b.start = t;
    b.source = 'manual';
  }
  return out;
}

export function splitPart(parts: Part[], index: number, at?: number): Part[] {
  const p = parts[index];
  if (!p) return parts;
  const mid = at ?? Math.round(((p.start + p.end) / 2) * 10) / 10;
  if (mid - p.start < MIN_PART || p.end - mid < MIN_PART) return parts;
  const a: Part = { ...p, end: mid, source: 'manual' };
  const b: Part = { ...p, start: mid, source: 'manual' };
  return [...parts.slice(0, index), a, b, ...parts.slice(index + 1)];
}

/** 삭제하면 앞 파트(없으면 뒤 파트)가 그 시간을 이어받는다 */
export function deletePart(parts: Part[], index: number): Part[] {
  const p = parts[index];
  if (!p) return parts;
  const out = parts.map((x) => ({ ...x }));
  const prev = out[index - 1];
  const next = out[index + 1];
  if (prev && adjacent(prev, p)) prev.end = p.end;
  else if (next && adjacent(p, next)) next.start = p.start;
  out.splice(index, 1);
  return out;
}

export function updatePart(parts: Part[], index: number, patch: Partial<Part>): Part[] {
  return parts.map((p, i) => (i === index ? { ...p, ...patch, source: 'manual' } : p));
}
