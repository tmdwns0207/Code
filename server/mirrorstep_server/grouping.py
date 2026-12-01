"""추적 조각을 멤버별로 묶기 (앱의 src/detect/tracker.ts 의 groupByMembers 를 옮긴 것).

1) 가장 많은 사람이 동시에 또렷하게 보인 순간의 조각들로 N명을 정한다
2) 그 순간에서 앞·뒤로 시간을 따라가며, 비슷한 시각에 나타난 조각들을 한꺼번에(헝가리안)
   움직임 방향·옷 색이 가장 잘 맞는 사람에게 붙인다
3) 짧은 조각·맞닿은 동안의 조각은 마지막에 들어갈 자리가 있으면 붙인다
4) 두 사람의 "어느 순간 이후"를 맞바꿔 보고 더 자연스러우면 바꾼다 (교차하며 뒤바뀐 이름 바로잡기)
겉모습은 머리·상의·하의 부분별로 비교하고, 이 영상에서 사람을 잘 가르는 부분에 무게를 둔다.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np
from scipy.optimize import linear_sum_assignment

from .appearance import BINS, DEFAULT_WEIGHTS, FEAT_LEN, PARTS, feat_distance, part_weights

INF = math.inf


@dataclass
class Piece:
    samples: list[list[float]]  # [t, x, y, w, h, conf]
    feat: np.ndarray | None
    seg: int
    contact: bool
    start: float = 0.0
    end: float = 0.0
    length: int = 0
    v_start: tuple[float, float] = (0.0, 0.0)
    v_end: tuple[float, float] = (0.0, 0.0)

    def __post_init__(self) -> None:
        self.samples.sort(key=lambda s: s[0])
        self.start = self.samples[0][0]
        self.end = self.samples[-1][0]
        self.length = len(self.samples)
        self.v_start = _velocity(self.samples, False)
        self.v_end = _velocity(self.samples, True)


def _velocity(s: list[list[float]], from_end: bool) -> tuple[float, float]:
    k = min(len(s), 6)
    if k < 2:
        return (0.0, 0.0)
    part = s[-k:] if from_end else s[:k]
    a, b = part[0], part[-1]
    dt = b[0] - a[0]
    if dt <= 0:
        return (0.0, 0.0)
    return ((b[1] + b[3] / 2 - (a[1] + a[3] / 2)) / dt, (b[2] + b[4] - (a[2] + a[4])) / dt)


def _at(p: Piece, which: str) -> tuple[float, float, float]:
    s = p.samples[0] if which == "start" else p.samples[-1]
    return s[1] + s[3] / 2, s[2] + s[4], s[4]


def overlaps_in_time(a: Piece, b: Piece) -> bool:
    return min(a.end, b.end) - max(a.start, b.start) > 0.05


def motion_cost(a: Piece, b: Piece) -> float:
    """조각 a가 끝난 뒤 b로 같은 사람이 이어질 때의 움직임 비용 (INF = 불가)"""
    gap = b.start - a.end
    if gap < -0.05:
        return INF
    g = max(0.0, gap)
    if a.seg != b.seg or g > 8:
        return 0.6 + 0.01 * min(g, 20)
    ex, ey, eh = _at(a, "end")
    sx, sy, sh = _at(b, "start")
    h = (eh + sh) / 2
    tp = min(g, 1.0)
    px = ex + a.v_end[0] * tp
    py = ey + a.v_end[1] * tp
    dist = min(math.hypot(px - sx, py - sy), math.hypot(ex - sx, ey - sy) * 1.3) / h
    allowed = 0.5 + 1.0 * g
    if dist > allowed:
        return INF
    dv = math.hypot(a.v_end[0] - b.v_start[0], a.v_end[1] - b.v_start[1]) / h if a.length >= 3 and b.length >= 3 else 0.5
    size_jump = abs(math.log(sh / eh))
    return (dist / allowed) * 0.6 + min(dv, 3) * 0.25 + size_jump * 0.8 + 0.01 * g


@dataclass
class Identity:
    pieces: list[Piece] = field(default_factory=list)
    feat_sum: np.ndarray = field(default_factory=lambda: np.zeros(FEAT_LEN))
    feat_w: float = 0.0

    def add(self, p: Piece) -> None:
        self.pieces.append(p)
        if p.feat is not None and not p.contact and p.length >= 3:
            self.feat_sum = self.feat_sum + p.feat * p.length
            self.feat_w += p.length

    def feat(self) -> np.ndarray | None:
        return self.feat_sum / self.feat_w if self.feat_w > 0 else None


def fit_cost(ident: Identity, p: Piece, w=DEFAULT_WEIGHTS) -> float:
    before = after = None
    for q in ident.pieces:
        if overlaps_in_time(q, p):
            return INF
        if q.end <= p.start + 0.05 and (before is None or q.end > before.end):
            before = q
        if q.start >= p.end - 0.05 and (after is None or q.start < after.start):
            after = q
    m = 0.0
    k = 0
    if before is not None:
        c = motion_cost(before, p)
        if c == INF:
            return INF
        m += c
        k += 1
    if after is not None:
        c = motion_cost(p, after)
        if c == INF:
            return INF
        m += c
        k += 1
    f = ident.feat()
    app = feat_distance(f, p.feat, w) if f is not None and p.feat is not None else 0.3
    solid = not p.contact and p.length >= 3
    if solid and app > 0.5:
        return INF
    return (m / k if k else 0.6) + app * (1 if solid else 0.3)


def _hungarian(cost: list[list[float]]) -> list[int]:
    """행마다 짝지은 열(-1 = 없음). INF 칸은 짝지을 수 없음"""
    if not cost or not cost[0]:
        return [-1] * len(cost)
    big = 1e6
    a = np.array([[c if c != INF else big for c in row] for row in cost])
    rows, cols = linear_sum_assignment(a)
    res = [-1] * len(cost)
    for r, c in zip(rows, cols):
        if cost[r][c] != INF:
            res[r] = int(c)
    return res


def group_by_members(pieces: list[Piece], n: int, repair: bool = True) -> list[list[Piece]]:
    solid = [p for p in pieces if not p.contact and p.length >= 5]
    minor = [p for p in pieces if not (not p.contact and p.length >= 5)]
    ids: list[Identity] = []
    extras: list[list[Piece]] = []

    # 1) 씨앗
    seed: list[Piece] = []
    seed_score = -1.0
    times = sorted({t for p in solid for t in (p.start + 0.01, (p.start + p.end) / 2)})
    for t in times:
        live = sorted([p for p in solid if p.start <= t <= p.end], key=lambda p: -p.length)[:n]
        score = len(live) * 1e6 + sum(p.length for p in live)
        if score > seed_score:
            seed_score = score
            seed = live
    for p in seed:
        ident = Identity()
        ident.add(p)
        ids.append(ident)
    seeded = {id(p) for p in seed}
    # 씨앗(확실히 다른 사람들)끼리 비교해 이 영상에서 사람을 잘 가르는 부분(머리·상의·하의)에 무게
    w = part_weights([p.feat for p in seed])

    # 2) 앞·뒤로 시간을 따라가며 한꺼번에 짝짓기
    seed_t = max((p.start for p in seed), default=0.0)
    rest = [p for p in solid if id(p) not in seeded]
    forward = sorted([p for p in rest if p.start >= seed_t], key=lambda p: p.start)
    backward = sorted([p for p in rest if p.start < seed_t], key=lambda p: -p.end)
    new_cost = 1.5

    def run(lst: list[Piece], direction: int) -> None:
        i = 0
        key = (lambda p: p.start) if direction == 1 else (lambda p: -p.end)
        while i < len(lst):
            k0 = key(lst[i])
            batch: list[Piece] = []
            while i < len(lst) and key(lst[i]) < k0 + 0.3:
                batch.append(lst[i])
                i += 1
            slots_new = max(0, n - len(ids))
            cost: list[list[float]] = []
            for p in batch:
                row: list[float] = []
                for ident in ids:
                    nb = None
                    bad = False
                    for q in ident.pieces:
                        if overlaps_in_time(q, p):
                            bad = True
                            break
                        if direction == 1 and q.end <= p.start + 0.05 and (nb is None or q.end > nb.end):
                            nb = q
                        if direction == -1 and q.start >= p.end - 0.05 and (nb is None or q.start < nb.start):
                            nb = q
                    if bad:
                        row.append(INF)
                        continue
                    m = (motion_cost(nb, p) if direction == 1 else motion_cost(p, nb)) if nb is not None else 0.6
                    if m == INF:
                        row.append(INF)
                        continue
                    f = ident.feat()
                    app = feat_distance(f, p.feat, w) if f is not None and p.feat is not None else 0.3
                    row.append(INF if app > 0.5 else m + app)
                row += [new_cost] * slots_new
                cost.append(row)
            for bi, col in enumerate(_hungarian(cost)):
                p = batch[bi]
                if col < 0:
                    extras.append([p])
                elif col < len(ids):
                    ids[col].add(p)
                else:
                    ident = Identity()
                    ident.add(p)
                    ids.append(ident)

    run(forward, 1)
    run(backward, -1)

    # 3) 짧은·맞닿은 조각
    for p in sorted(minor, key=lambda p: -p.length):
        best, best_cost = -1, INF
        for gi, ident in enumerate(ids):
            c = fit_cost(ident, p, w)
            if c < best_cost:
                best, best_cost = gi, c
        if best >= 0:
            ids[best].add(p)
        elif len(ids) < n and p.length >= 5:
            ident = Identity()
            ident.add(p)
            ids.append(ident)
        elif p.length >= 5:
            extras.append([p])
    groups = [ident.pieces for ident in ids]
    if repair:
        repair_swaps(groups, w)
    return groups + extras


# ───────── 교차 뒤 뒤바뀜 바로잡기 (앱의 repairSwaps 와 같은 방식) ─────────

BROKEN = 2.0  # 이어질 수 없는 움직임 한 번의 벌점


def chain_cost(ps: list[Piece], w) -> float:
    s = sorted(ps, key=lambda p: p.start)
    c = 0.0
    for i in range(1, len(s)):
        if overlaps_in_time(s[i - 1], s[i]):
            return INF
        m = motion_cost(s[i - 1], s[i])
        c += m if m != INF else BROKEN
    good = [p for p in s if p.feat is not None and not p.contact and p.length >= 3]
    if good:
        tot = sum(p.length for p in good)
        mean = sum(p.feat * p.length for p in good) / tot
        for p in good:
            c += feat_distance(mean, p.feat, w) * min(p.length, 30) * 0.3
    return c


def _link(p: Piece | None, q: Piece | None) -> float:
    if p is None or q is None:
        return 0.0
    if overlaps_in_time(p, q):
        return INF
    m = motion_cost(p, q)
    return m if m != INF else BROKEN


def _app_total(ps: list[Piece], w) -> float:
    """겉모습 비용 (chain_cost 의 겉모습 부분과 같음), numpy 로 한꺼번에"""
    good = [p for p in ps if p.feat is not None and not p.contact and p.length >= 3]
    if not good:
        return 0.0
    X = np.array([p.feat for p in good], dtype=np.float64)
    L = np.array([p.length for p in good], dtype=np.float64)
    mean = (X * L[:, None]).sum(0) / L.sum()
    num = np.zeros(len(good))
    den = np.zeros(len(good))
    for k in range(PARTS):
        xa = X[:, k * BINS : (k + 1) * BINS]
        mb = mean[k * BINS : (k + 1) * BINS]
        sa = xa.sum(1)
        sb = mb.sum()
        if sb < 1e-6:
            continue
        ok = sa >= 1e-6
        bc = np.sqrt(np.clip(xa, 0, None) * np.clip(mb, 0, None)).sum(1)
        d = np.maximum(0.0, 1.0 - bc / np.sqrt(np.maximum(sa, 1e-12) * sb))
        num += np.where(ok, d * w[k], 0.0)
        den += np.where(ok, w[k], 0.0)
    dist = np.where(den > 0, num / np.maximum(den, 1e-12), 0.3)
    return float((dist * np.minimum(L, 30) * 0.3).sum())


def repair_swaps(groups: list[list[Piece]], w) -> None:
    """교차 지점 바로잡기 (앱의 repairSwaps 와 같은 방식).
    두 사람 사이에서 [t1, t2) 구간 조각을 맞바꿔 보고 전체 비용이 줄면 바꾼다.
    t2 = 끝이면 "어느 순간 이후 통째로", 다음 경계 1~4개면 "그 사이만"(잠깐 바뀌었다 돌아온 경우).
    """
    window = 4

    def lower(ps: list[Piece], t: float) -> int:
        lo, hi = 0, len(ps)
        while lo < hi:
            mid = (lo + hi) >> 1
            if ps[mid].start < t:
                lo = mid + 1
            else:
                hi = mid
        return lo

    def edge(P, seg, s0, s1, N) -> float:
        return _link(P, N) if s0 == s1 else _link(P, seg[s0]) + _link(seg[s1 - 1], N)

    for _ in range(6):
        improved = False
        for a in range(len(groups)):
            for b in range(a + 1, len(groups)):
                A = sorted(groups[a], key=lambda p: p.start)
                B = sorted(groups[b], key=lambda p: p.start)
                app_now = _app_total(A, w) + _app_total(B, w)
                times = sorted({p.start for p in A + B})
                cands = []
                for i in range(1, len(times)):
                    t1 = times[i]
                    a0, b0 = lower(A, t1), lower(B, t1)
                    for t2 in [INF] + times[i + 1 : i + 1 + window]:
                        a1 = len(A) if t2 == INF else lower(A, t2)
                        b1 = len(B) if t2 == INF else lower(B, t2)
                        if a0 == a1 and b0 == b1:
                            continue
                        def at(ps, k):
                            return ps[k] if 0 <= k < len(ps) else None
                        m_before = edge(at(A, a0 - 1), A, a0, a1, at(A, a1)) + edge(at(B, b0 - 1), B, b0, b1, at(B, b1))
                        m_after = edge(at(A, a0 - 1), B, b0, b1, at(A, a1)) + edge(at(B, b0 - 1), A, a0, a1, at(B, b1))
                        if m_after == INF:
                            continue
                        na = A[:a0] + B[b0:b1] + A[a1:]
                        nb = B[:b0] + A[a0:a1] + B[b1:]
                        gain = m_before - m_after + app_now - (_app_total(na, w) + _app_total(nb, w))
                        if gain > 0.05:
                            cands.append((gain, na, nb))
                cands.sort(key=lambda c: -c[0])
                for _, na, nb in cands:
                    if chain_cost(na, w) != INF and chain_cost(nb, w) != INF:
                        groups[a], groups[b] = na, nb
                        improved = True
                        break
        if not improved:
            break


def fill_gaps(s: list[list[float]], max_gap: float, step: float) -> list[list[float]]:
    """잠깐 가려져 끊긴 구간(최대 max_gap초)을 앞뒤 위치로 이어 메운다 (앱의 fillGaps 와 같음)"""
    if max_gap <= 0 or len(s) < 2:
        return s
    out = [s[0]]
    for i in range(1, len(s)):
        a, b = s[i - 1], s[i]
        gap = b[0] - a[0]
        if step * 1.6 < gap <= max_gap:
            h = (a[4] + b[4]) / 2
            dist = math.hypot(b[1] + b[3] / 2 - (a[1] + a[3] / 2), b[2] + b[4] - (a[2] + a[4])) / h
            if dist <= 0.6 + 0.8 * gap:
                k = int(gap // step)
                for j in range(1, k):
                    u = j * step / gap
                    out.append([round(a[0] + j * step, 2), *(round(a[c] + (b[c] - a[c]) * u, 1) for c in (1, 2, 3, 4)), 0.05])
        out.append(b)
    return out


def merge_samples(group: list[Piece]) -> list[list[float]]:
    allv = sorted((s for p in group for s in p.samples), key=lambda s: s[0])
    out: list[list[float]] = []
    for s in allv:
        if out and abs(out[-1][0] - s[0]) < 1e-3:
            if s[5] > out[-1][5]:
                out[-1] = s
        else:
            out.append(s)
    return out


def visible_time(s: list[list[float]], step: float) -> float:
    v = step
    for i in range(1, len(s)):
        d = s[i][0] - s[i - 1][0]
        if d <= step * 1.75:
            v += d
    return v


def estimate_seen(seen: list[tuple[float, int]], audience) -> int:
    """무대 위 사람 수 추정 (앱의 estimateSeen 과 같음): 점수 0.3 이상 검출 수의 상위 15% 지점에서 그 순간 관객 수를 뺀다"""
    if not seen:
        return 0
    adj = sorted(n - sum(1 for p in audience if p.start <= t <= p.end) for t, n in seen)
    return max(0, adj[int(len(adj) * 0.85)])


def estimate_stage(pieces: list[Piece]) -> int:
    """무대 위 사람 수 추정: 조각이 동시에 몇 개 있었는지의 상위 10% 지점 (앱의 estimateStage 와 같음, 붙어 있던 조각도 셈)"""
    solid = [p for p in pieces if p.length >= 5]
    if not solid:
        return 0
    t0 = min(p.start for p in solid)
    t1 = max(p.end for p in solid)
    counts = []
    t = t0
    while t <= t1:
        counts.append(sum(1 for p in solid if p.start <= t <= p.end))
        t += 0.5
    return estimate_members(counts)


def estimate_members(counts: list[int]) -> int:
    if not counts:
        return 1
    s = sorted(counts)
    return max(1, s[int(len(s) * 0.9)])


def to_tracks(groups: list[list[Piece]], step: float, min_visible: float = 1.0, fill: float = 1.5) -> dict[str, list[list[float]]]:
    """묶음 → 앱의 tracks 형식. 오래 보인 사람부터 ID 1, 2, 3… 잠깐 끊긴 곳은 메운다"""
    items = []
    for g in groups:
        s = fill_gaps(merge_samples(g), fill, step)
        v = visible_time(s, step)
        if v >= min_visible:
            items.append((v, s[0][0], s))
    items.sort(key=lambda x: (-x[0], x[1]))
    return {str(i + 1): [[round(float(c), 2) if j in (0, 5) else round(float(c), 1) for j, c in enumerate(row)] for row in s] for i, (_, _, s) in enumerate(items)}
