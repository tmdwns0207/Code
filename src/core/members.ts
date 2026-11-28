import { coverageOf, TrackResolver, boxCenter } from './tracks';
import type { Analysis, Member } from './types';

export const PALETTE = ['#FF8A65', '#5AB0FF', '#F5C04A', '#B98CFF', '#3FDDA0', '#FF6FAE', '#7FE0FF', '#E6E86A', '#FFA94D'];
export const NEUTRAL = '#8C929C';

export function memberName(m: Member | undefined, fallbackId?: number): string {
  if (m && m.name.trim()) return m.name.trim();
  const id = m?.trackId ?? fallbackId;
  return id === undefined ? '?' : `ID ${id}`;
}

export function trackIds(a: Analysis): number[] {
  return Object.keys(a.tracks.data)
    .map(Number)
    .filter((n) => Number.isFinite(n))
    .sort((x, y) => x - y);
}

/** 트랙은 있는데 멤버 항목이 없으면 기본 이름·색으로 채운다 */
export function ensureMembers(a: Analysis): Analysis {
  const have = new Set(a.members.map((m) => m.trackId));
  const extra: Member[] = [];
  for (const id of trackIds(a)) {
    if (have.has(id)) continue;
    extra.push({ trackId: id, name: '', color: PALETTE[(id - 1 + PALETTE.length) % PALETTE.length] });
  }
  if (extra.length === 0) return a;
  return { ...a, members: [...a.members, ...extra].sort((x, y) => x.trackId - y.trackId) };
}

/** 화면에 보여줄 멤버: 합쳐진 ID, "멤버 아님"으로 뺀 ID는 제외. includeShort=false면 짧은 ID도 제외 */
export function visibleMembers(a: Analysis, includeShort = true): Member[] {
  const merged = new Set(a.merges.map((m) => m.from));
  const short = includeShort ? new Set<number>() : new Set(shortTrackIds(a));
  return a.members.filter((m) => !m.hidden && !merged.has(m.trackId) && !short.has(m.trackId));
}

/**
 * 합칠 후보 ID: 영상 일부에만 잠깐 잡힌 ID(가려진 동안 새로 잡힌 경우가 많다).
 * 멤버 수를 알려줬다면, 오래 보인 순서로 그 수를 넘는 ID도 후보로 본다.
 */
export function shortTrackIds(a: Analysis): number[] {
  const dur = a.project.video.duration;
  const threshold = Math.max(8, dur * 0.1);
  const merged = new Set(a.merges.map((m) => m.from));
  const hidden = new Set(a.members.filter((m) => m.hidden).map((m) => m.trackId));
  const ranked: { id: number; visible: number }[] = [];
  for (const id of trackIds(a)) {
    if (merged.has(id) || hidden.has(id)) continue;
    const c = coverageOf(a.tracks.data[String(id)], a.tracks.sampleRate);
    if (c) ranked.push({ id, visible: c.visible });
  }
  ranked.sort((x, y) => y.visible - x.visible);
  const n = a.expectedMembers;
  return ranked
    .filter((r, i) => r.visible < threshold || (n !== undefined && n > 0 && i >= n))
    .map((r) => r.id)
    .sort((x, y) => x - y);
}

/** 직접 추가한 멤버의 ID (분석 ID와 겹치지 않게 100부터) */
export function nextManualId(a: Analysis): number {
  const ids = [...a.members.map((m) => m.trackId), ...trackIds(a)];
  return Math.max(99, ...ids) + 1;
}

export function hasTrackData(a: Analysis, id?: number): boolean {
  if (id === undefined) return Object.values(a.tracks.data).some((s) => s.length > 0);
  return (a.tracks.data[String(id)]?.length ?? 0) > 0 || a.merges.some((m) => m.into === id);
}

export function memberCoverage(a: Analysis, id: number) {
  return coverageOf(a.tracks.data[String(id)], a.tracks.sampleRate);
}

/** "화면 중앙 / 왼쪽 / 오른쪽" — 처음 등장한 5초 동안의 평균 위치(원본, 거울 아님 기준) */
export function memberSide(a: Analysis, id: number): string {
  const s = a.tracks.data[String(id)];
  if (!s || s.length === 0) return '';
  const until = s[0][0] + 5;
  let sum = 0;
  let n = 0;
  for (const r of s) {
    if (r[0] > until) break;
    sum += r[1] + r[3] / 2;
    n++;
  }
  const avg = sum / n / a.project.video.width;
  if (avg < 0.4) return '왼쪽';
  if (avg > 0.6) return '오른쪽';
  return '화면 중앙';
}

/** 짧은 ID를 합칠 대상 추천: 그 시간 동안 사라졌던 멤버, 동점이면 가까운 멤버 */
export function suggestMergeTarget(a: Analysis, shortId: number): number | null {
  const cov = memberCoverage(a, shortId);
  if (!cov) return null;
  const resolver = new TrackResolver(a);
  const candidates = visibleMembers(a, false).filter((m) => m.trackId !== shortId);
  let best: { id: number; missing: number; dist: number } | null = null;
  for (const m of candidates) {
    let missing = 0;
    let n = 0;
    for (let t = cov.first; t <= cov.last; t += 0.2) {
      n++;
      if (!resolver.box(m.trackId, t)) missing++;
    }
    const frac = n ? missing / n : 0;
    const sb = resolver.raw(shortId, cov.first);
    const mb = resolver.box(m.trackId, cov.first - 0.3) ?? resolver.box(m.trackId, cov.last + 0.3);
    let dist = Infinity;
    if (sb && mb) {
      const [ax, ay] = boxCenter(sb);
      const [bx, by] = boxCenter(mb);
      dist = Math.hypot(ax - bx, ay - by);
    }
    if (!best || frac > best.missing + 0.05 || (Math.abs(frac - best.missing) <= 0.05 && dist < best.dist)) {
      best = { id: m.trackId, missing: frac, dist };
    }
  }
  return best ? best.id : null;
}

export function nextFreeColor(a: Analysis): string {
  const used = new Set(a.members.map((m) => m.color.toLowerCase()));
  return PALETTE.find((c) => !used.has(c.toLowerCase())) ?? PALETTE[a.members.length % PALETTE.length];
}
