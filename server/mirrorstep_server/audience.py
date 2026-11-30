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
