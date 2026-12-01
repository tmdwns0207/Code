"""관객 자동 거르기 (앱의 src/detect/audience.ts 와 같은 규칙).

같은 프레임에 온몸이 보이는 사람(무대 위)이 있을 때만 판단한다.
- 화면 아래로 잘린 사람이 무대 위 사람들 가슴 높이보다 아래에서 시작하거나, 화면 아래까지 닿을 만큼 크면 → 관객
- 잘리지 않았어도 훨씬 크고 발이 무대 바닥보다 한참 아래면 → 무대 앞 관객·스태프
"""

from __future__ import annotations


def _median(v: list[float]) -> float:
    s = sorted(v)
    return s[len(s) >> 1]


def audience_mask(boxes: list[list[float]], scores: list[float], height: float) -> list[bool]:
    """boxes: [x, y, w, h] 목록. True = 관객"""

    def cut_bottom(b: list[float]) -> bool:
        return b[1] + b[3] >= height * 0.97

    def cut_top(b: list[float]) -> bool:
        return b[1] <= height * 0.01

    full = [b for b, s in zip(boxes, scores) if s >= 0.45 and not cut_bottom(b) and not cut_top(b) and b[3] / max(1.0, b[2]) >= 1.5]
    if not full:
        return [False] * len(boxes)
    med_top = _median([b[1] for b in full])
    med_h = _median([b[3] for b in full])
    med_foot = _median([b[1] + b[3] for b in full])
    out = []
    for b in boxes:
        if cut_bottom(b):
            out.append(b[1] > med_top + 0.45 * med_h or b[3] > 1.8 * med_h)
        else:
            out.append(b[3] > 1.6 * med_h and b[1] + b[3] > med_foot + 0.3 * med_h)
    return out


# ───────── 영상 전체로 보는 관객 판단 (앱의 splitAudience 와 같은 규칙) ─────────


def _med(v):
    s = sorted(v)
    return s[len(s) >> 1] if s else 0.0


def piece_stats(samples, height: float) -> dict:
    s = [x for x in samples if x[5] > 0.05]
    act = 0.0
    dur = 0.0
    for i in range(1, len(s)):
        a, b = s[i - 1], s[i]
        dt = b[0] - a[0]
        if dt <= 0 or dt > 0.6:
            continue
        h = (a[4] + b[4]) / 2
        move = ((b[1] + b[3] / 2 - (a[1] + a[3] / 2)) ** 2 + (b[2] + b[4] - (a[2] + a[4])) ** 2) ** 0.5 / h
        shape = abs(b[3] - a[3]) / max(1.0, (a[3] + b[3]) / 2) + abs(b[4] - a[4]) / h
        act += move + shape
        dur += dt
    return {
        "act": act / dur if dur > 0 else 0.0,
        "foot": _med([x[2] + x[4] for x in s]),
        "h": _med([x[4] for x in s]),
        "cut": (sum(1 for x in s if x[2] + x[4] >= height * 0.97) / len(s)) if s else 0.0,
    }


def split_audience(pieces, height: float):
    """조각들을 (무대 위, 관객)으로 나눈다. pieces: .samples 를 가진 객체 목록"""
    long = [p for p in pieces if len(p.samples) >= 10]
    if len(long) < 3 or not height:
        return list(pieces), []
    st = {id(p): piece_stats(p.samples, height) for p in long}
    by_act = sorted(long, key=lambda p: -st[id(p)]["act"])
    ref = by_act[: max(2, -(-len(by_act) // 2))]
    feet = sorted(x[2] + x[4] for p in ref for x in p.samples if x[5] > 0.05)

    def q(k):
        return feet[min(len(feet) - 1, int(len(feet) * k))]

    band_lo, band_hi = q(0.1), q(0.9)
    ref_h = _med([st[id(p)]["h"] for p in ref])
    ref_act = _med([st[id(p)]["act"] for p in ref])
    ref_cut = _med([st[id(p)]["cut"] for p in ref])

    def is_aud(p) -> bool:
        s = st.get(id(p))
        if s is None:
            return False
        if s["cut"] > 0.5 and ref_cut < 0.3:
            return True
        still = s["act"] < 0.35 * ref_act
        off = s["foot"] > band_hi + 0.3 * ref_h or s["foot"] < band_lo - 0.3 * ref_h
        big = s["h"] > 1.25 * ref_h
        return still and (off or big)

    long_aud = [p for p in long if is_aud(p)]
    # 짧은 조각: 무대 바닥 밖에 있고, 이미 관객으로 본 사람과 같은 자리면 관객 (끊긴 관객 조각)
    spots = []
    for p in long_aud:
        s = [x for x in p.samples if x[5] > 0.05]
        spots.append((_med([x[1] + x[3] / 2 for x in s]), st[id(p)]["foot"], st[id(p)]["h"]))

    def short_aud(p) -> bool:
        if len(p.samples) >= 10 or not spots:
            return False
        s = [x for x in p.samples if x[5] > 0.05]
        if not s:
            return False
        cx = _med([x[1] + x[3] / 2 for x in s])
        foot = _med([x[2] + x[4] for x in s])
        off = foot > band_hi + 0.3 * ref_h or foot < band_lo - 0.3 * ref_h
        return off and any(abs(qx - cx) < 0.5 * qh and abs(qf - foot) < 0.3 * qh for qx, qf, qh in spots)

    ids = {id(p) for p in long_aud} | {id(p) for p in pieces if short_aud(p)}
    aud = [p for p in pieces if id(p) in ids]
    return [p for p in pieces if id(p) not in ids], aud
