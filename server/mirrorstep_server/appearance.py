"""옷 색 특징 (앱의 src/detect/appearance.ts 와 같은 방식): 색상 12칸 + 무채색 밝기 4칸."""

from __future__ import annotations

import numpy as np

FEAT_LEN = 16


def _hist(pixels: np.ndarray) -> np.ndarray:
    """pixels: (N, 3) RGB 0~255"""
    f = np.zeros(FEAT_LEN, dtype=np.float64)
    if pixels.size == 0:
        return f
    rgb = pixels.astype(np.float64) / 255.0
    mx = rgb.max(axis=1)
    mn = rgb.min(axis=1)
    s = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-9), 0)
    gray = (s < 0.25) | (mx < 0.15)
    # 무채색: 밝기 4칸
    gi = np.minimum(3, np.floor(mx[gray] * 4)).astype(int)
    np.add.at(f, 12 + gi, 1)
    c = rgb[~gray]
    if len(c):
        r, g, b = c[:, 0], c[:, 1], c[:, 2]
        cmx = c.max(axis=1)
        d = cmx - c.min(axis=1)
        d = np.maximum(d, 1e-9)
        hue = np.where(cmx == r, ((g - b) / d + 6) % 6, np.where(cmx == g, (b - r) / d + 2, (r - g) / d + 4))
        hi = np.minimum(11, np.floor(hue * 2)).astype(int)
        np.add.at(f, hi, 1)
    return f


def normalize(f: np.ndarray) -> np.ndarray:
    s = f.sum()
    return f / s if s > 0 else f


def rect_feature(img_rgb: np.ndarray, x: float, y: float, w: float, h: float) -> np.ndarray | None:
    """사각형 영역 전체의 색 특징. 영역이 화면 밖이면 None"""
    H, W = img_rgb.shape[:2]
    x0, x1 = max(0, int(x)), min(W, int(np.ceil(x + w)))
    y0, y1 = max(0, int(y)), min(H, int(np.ceil(y + h)))
    if x1 - x0 < 2 or y1 - y0 < 2:
        return None
    step_x = max(1, (x1 - x0) // 24)
    step_y = max(1, (y1 - y0) // 24)
    px = img_rgb[y0:y1:step_y, x0:x1:step_x].reshape(-1, 3)
    return normalize(_hist(px))


def box_feature(img_rgb: np.ndarray, x: float, y: float, w: float, h: float) -> np.ndarray | None:
    """사람 박스에서 몸통(가로 가운데 60%, 세로 15~60%)의 색 특징"""
    return rect_feature(img_rgb, x + w * 0.2, y + h * 0.15, w * 0.6, h * 0.45)


def feat_distance(a: np.ndarray, b: np.ndarray) -> float:
    """0(같음) ~ 1(전혀 다름), 바타차리야 거리"""
    return float(max(0.0, 1.0 - np.sqrt(np.clip(a, 0, None) * np.clip(b, 0, None)).sum()))
