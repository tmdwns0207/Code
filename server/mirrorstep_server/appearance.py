"""겉모습 특징 (앱의 src/detect/appearance.ts 와 같은 방식).

사람 박스를 머리·상의·하의 세 부분으로 나눠 부분마다 색 분포(색상 12칸 + 무채색 밝기 4칸)를 만든다.
같은 의상이어도 머리색·하의가 다른 경우가 많아, 부분별로 비교하면 사람을 더 잘 구분한다.
"""

from __future__ import annotations

import numpy as np

BINS = 16
PARTS = 3
FEAT_LEN = BINS * PARTS

# (세로 시작, 세로 끝, 가로 가운데 폭) — 박스 비율
REGIONS = [(0.02, 0.17, 0.5), (0.2, 0.55, 0.6), (0.58, 0.92, 0.5)]
DEFAULT_WEIGHTS = (0.34, 0.4, 0.26)


def _hist(pixels: np.ndarray) -> np.ndarray:
    """pixels: (N, 3) RGB 0~255"""
    f = np.zeros(BINS, dtype=np.float64)
    if pixels.size == 0:
        return f
    rgb = pixels.astype(np.float64) / 255.0
    mx = rgb.max(axis=1)
    mn = rgb.min(axis=1)
    s = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-9), 0)
    gray = (s < 0.25) | (mx < 0.15)
    gi = np.minimum(3, np.floor(mx[gray] * 4)).astype(int)
    np.add.at(f, 12 + gi, 1)
    c = rgb[~gray]
    if len(c):
        r, g, b = c[:, 0], c[:, 1], c[:, 2]
        cmx = c.max(axis=1)
        d = np.maximum(cmx - c.min(axis=1), 1e-9)
        hue = np.where(cmx == r, ((g - b) / d + 6) % 6, np.where(cmx == g, (b - r) / d + 2, (r - g) / d + 4))
        hi = np.minimum(11, np.floor(hue * 2)).astype(int)
        np.add.at(f, hi, 1)
    return f


def _region_hist(img_rgb: np.ndarray, x0f: float, y0f: float, x1f: float, y1f: float) -> np.ndarray:
    H, W = img_rgb.shape[:2]
    x0, x1 = max(0, int(np.floor(x0f))), min(W, int(np.ceil(x1f)))
    y0, y1 = max(0, int(np.floor(y0f))), min(H, int(np.ceil(y1f)))
    if x1 - x0 < 2 or y1 - y0 < 2:
        return np.zeros(BINS)
    step_x = max(1, (x1 - x0) // 20)
    step_y = max(1, (y1 - y0) // 14)
    return _hist(img_rgb[y0:y1:step_y, x0:x1:step_x].reshape(-1, 3))


def normalize(f: np.ndarray) -> np.ndarray:
    """부분마다 합이 1 (비어 있는 부분은 0)"""
    f = np.asarray(f, dtype=np.float64).copy()
    parts = PARTS if len(f) == FEAT_LEN else 1
    n = len(f) // parts
    for k in range(parts):
        s = f[k * n : (k + 1) * n].sum()
        if s > 0:
            f[k * n : (k + 1) * n] /= s
    return f


def box_feature(img_rgb: np.ndarray, x: float, y: float, w: float, h: float) -> np.ndarray | None:
    """사람 박스 → 머리·상의·하의 색 특징. 박스가 화면 밖이면 None"""
    f = np.zeros(FEAT_LEN)
    cx = x + w / 2
    for k, (y0, y1, wf) in enumerate(REGIONS):
        f[k * BINS : (k + 1) * BINS] = _region_hist(img_rgb, cx - w * wf / 2, y + h * y0, cx + w * wf / 2, y + h * y1)
    if f.sum() == 0:
        return None
    return normalize(f)


def rect_feature(img_rgb: np.ndarray, x: float, y: float, w: float, h: float) -> np.ndarray | None:
    """포즈로 찾은 몸통(어깨~골반) 사각형 → 그 사람 박스를 짐작해 같은 방식의 특징"""
    H = h / 0.35
    W = w / 0.6
    return box_feature(img_rgb, x + w / 2 - W / 2, y - 0.2 * H, W, H)


def _bhatt(a: np.ndarray, b: np.ndarray) -> float | None:
    sa, sb = float(a.sum()), float(b.sum())
    if sa < 1e-6 or sb < 1e-6:
        return None
    bc = float(np.sqrt(np.clip(a, 0, None) * np.clip(b, 0, None)).sum())
    return max(0.0, 1.0 - bc / np.sqrt(sa * sb))


def part_distance(a: np.ndarray, b: np.ndarray, k: int) -> float | None:
    return _bhatt(a[k * BINS : (k + 1) * BINS], b[k * BINS : (k + 1) * BINS])


def feat_distance(a: np.ndarray, b: np.ndarray, weights=DEFAULT_WEIGHTS) -> float:
    """0(같음) ~ 1(전혀 다름). 부분별 거리를 무게대로 평균 (비어 있는 부분은 뺀다)"""
    if len(a) != FEAT_LEN or len(b) != FEAT_LEN:
        n = min(len(a), len(b))
        d = _bhatt(np.asarray(a)[:n], np.asarray(b)[:n])
        return 0.3 if d is None else d
    s = 0.0
    ws = 0.0
    for k in range(PARTS):
        d = part_distance(a, b, k)
        if d is None:
            continue
        s += d * weights[k]
        ws += weights[k]
    return s / ws if ws > 0 else 0.3


def part_weights(feats) -> list[float]:
    """확실히 다른 사람들의 특징끼리 부분별 평균 거리 → 이 영상에서 사람을 잘 가르는 부분에 무게 (앱과 같은 식)"""
    fs = [f for f in feats if f is not None and len(f) == FEAT_LEN]
    if len(fs) < 2:
        return list(DEFAULT_WEIGHTS)
    w = []
    for k in range(PARTS):
        tot = 0.0
        n = 0
        for i in range(len(fs)):
            for j in range(i + 1, len(fs)):
                d = part_distance(fs[i], fs[j], k)
                if d is not None:
                    tot += d
                    n += 1
        m = tot / n if n else 0.0
        w.append(max(0.02, m - 0.1) ** 2)
    t = sum(w)
    return [v / t for v in w]
