"""영상 하나를 분석해 앱의 분석 JSON(tracks·beats·parts)을 만든다.

1) 전처리: OpenCV로 프레임을 초당 10번 꺼냄 (원본은 다시 인코딩하지 않음)
2) 장면 전환 검출: 색 분포가 갑자기 바뀌면 컷 → 추적기 초기화, 컷 너머는 옷 색으로 다시 잇기
3) 사람 검출 + 포즈 + 추적: YOLO 포즈 모델 + BoT-SORT(재식별·카메라 움직임 보정)
4) 재식별: 두 사람이 맞닿는 순간 조각을 끊고, 끝난 뒤 움직임 방향·옷 색으로 N명에게 묶기
5) 포즈: 발목으로 발 위치, 어깨~엉덩이로 옷 색
6) 비트 검출: librosa로 BPM·박자 위치
7) 파트 후보: 앞쪽·가운데에 오래 있는 멤버 구간 (자동 추정, 앱에서 고쳐 쓰는 용도)
"""

from __future__ import annotations

import logging
import math
import subprocess
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

import cv2
import numpy as np

from .appearance import FEAT_LEN, box_feature, rect_feature
from .audience import audience_mask, split_audience
from .grouping import Piece, estimate_members, estimate_seen, estimate_stage, group_by_members, to_tracks, visible_time

log = logging.getLogger("mirrorstep")

STEP = 0.1  # 초 (10Hz, 설계서 기준)
WORK_WIDTH = 640  # 색 특징 계산용 축소 폭
ProgressFn = Callable[[str, float], None]


class Cancelled(Exception):
    pass


@dataclass
class Options:
    expected_members: int | None = None
    stage_corners: list[list[float]] | None = None
    model: str = "yolo11m-pose.pt"
    device: str | None = None  # None = 자동 (GPU 있으면 GPU)
    imgsz: int = 960
    tracker_cfg: str | None = None


# ───────── 장면 전환 ─────────


class CutDetector:
    def __init__(self) -> None:
        self.prev: np.ndarray | None = None
        self.recent: list[float] = []

    def push(self, frame_bgr: np.ndarray) -> bool:
        small = cv2.resize(frame_bgr, (64, 36), interpolation=cv2.INTER_AREA)
        hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
        hist = cv2.calcHist([hsv], [0, 1, 2], None, [8, 4, 4], [0, 180, 0, 256, 0, 256]).flatten()
        hist /= max(hist.sum(), 1)
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255
        grid = cv2.resize(gray, (4, 3), interpolation=cv2.INTER_AREA).flatten()
        sig = np.concatenate([hist, grid])
        if self.prev is None:
            self.prev = sig
            return False
        bc = float(np.sqrt(self.prev[:-12] * sig[:-12]).sum())
        g = float(np.abs(self.prev[-12:] - sig[-12:]).mean())
        d = min(1.0, (1 - bc) * 0.6 + g * 1.6)
        self.prev = sig
        base = sum(self.recent) / len(self.recent) if self.recent else 0.0
        self.recent = (self.recent + [d])[-10:]
        return d > 0.35 and d > base * 3 + 0.1


# ───────── 무대 영역 ─────────


def make_stage_filter(corners: list[list[float]] | None):
    if not corners or len(corners) != 4:
        return None
    cx = sum(p[0] for p in corners) / 4
    cy = sum(p[1] for p in corners) / 4
    poly = np.array([[cx + (x - cx) * 1.15, cy + (y - cy) * 1.15] for x, y in corners], dtype=np.float32)
    return lambda fx, fy: cv2.pointPolygonTest(poly, (float(fx), float(fy)), False) >= 0


# ───────── 조각 만들기 ─────────


@dataclass
class Builder:
    samples: list[list[float]] = field(default_factory=list)
    feat_sum: np.ndarray = field(default_factory=lambda: np.zeros(FEAT_LEN))
    feat_n: int = 0
    contact: bool = False
    seg: int = 0

    def piece(self) -> Piece | None:
        if not self.samples:
            return None
        return Piece(samples=self.samples, feat=self.feat_sum / self.feat_n if self.feat_n else None, seg=self.seg, contact=self.contact)


def _close(a: list[float], b: list[float]) -> bool:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    return abs(ax + aw / 2 - (bx + bw / 2)) < 0.75 * max(aw, bw) and abs(ay + ah - (by + bh)) < 0.45 * max(ah, bh)


def _iou(a: list[float], b: list[float]) -> float:
    x1, y1 = max(a[0], b[0]), max(a[1], b[1])
    x2, y2 = min(a[0] + a[2], b[0] + b[2]), min(a[1] + a[3], b[1] + b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    return inter / (a[2] * a[3] + b[2] * b[3] - inter + 1e-9)


# COCO 17점: 5,6 어깨 / 11,12 엉덩이 / 15,16 발목
def _box_from_pose(box: list[float], kp: np.ndarray | None, kc: np.ndarray | None) -> tuple[list[float], list[float] | None]:
    """박스 아래 끝을 발목에 맞추고, 몸통(어깨~엉덩이) 사각형을 돌려준다"""
    x, y, w, h = box
    torso = None
    if kp is None or kc is None:
        return box, None
    ank = [kp[i] for i in (15, 16) if kc[i] > 0.5]
    if ank:
        bottom = max(p[1] for p in ank) + h * 0.03
        if y + h * 0.6 < bottom < y + h * 1.15:
            h = bottom - y
    sh = [kp[i] for i in (5, 6) if kc[i] > 0.5]
    hp = [kp[i] for i in (11, 12) if kc[i] > 0.5]
    if sh and hp:
        xs = [p[0] for p in sh + hp]
        sy = sum(p[1] for p in sh) / len(sh)
        hy = sum(p[1] for p in hp) / len(hp)
        if max(xs) - min(xs) > 4 and hy - sy > 4:
            torso = [min(xs), sy, max(xs) - min(xs), hy - sy]
    return [x, y, w, h], torso


def track_people(video_path: Path, opts: Options, progress: ProgressFn, cancelled: Callable[[], bool]) -> dict:
    from ultralytics import YOLO  # 무거워서 필요할 때 불러옴

    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise ValueError("영상을 열 수 없어요. MP4(H.264) 파일인지 확인하세요.")
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    n_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    W = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    H = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    duration = n_frames / fps if n_frames else 0.0

    model = YOLO(opts.model)
    # NVIDIA GPU면 반정밀도(FP16)로 — 속도는 거의 2배, 정확도 차이는 무시할 만함
    try:
        import torch

        use_half = torch.cuda.is_available() and opts.device not in ("cpu",)
    except Exception:  # noqa: BLE001
        use_half = False
    tracker_cfg = opts.tracker_cfg or str(Path(__file__).with_name("botsort_dance.yaml"))
    on_stage = make_stage_filter(opts.stage_corners)
    scale = W / WORK_WIDTH if W > WORK_WIDTH else 1.0

    cuts = CutDetector()
    seg = 0
    builders: dict[tuple[int, int], Builder] = {}
    finished: list[Piece] = []
    counts: list[int] = []
    # 프레임별 (시각, 점수 0.3 이상 사람 수) — 어둡거나 멤버가 늘 붙어 있어도 인원을 적게 세지 않게
    seen: list[tuple[float, int]] = []
    next_t = 0.0
    idx = -1
    last_box: dict[tuple[int, int], list[float]] = {}
    last_seen: dict[tuple[int, int], float] = {}

    def finish(key: tuple[int, int]) -> None:
        b = builders.pop(key, None)
        if b:
            p = b.piece()
            if p:
                finished.append(p)

    while True:
        if cancelled():
            cap.release()
            raise Cancelled()
        ok = cap.grab()
        if not ok:
            break
        idx += 1
        t = idx / fps
        if t + 1e-6 < next_t:
            continue
        next_t = round(next_t + STEP, 3)
        ok, frame = cap.retrieve()
        if not ok:
            continue

        if cuts.push(frame):
            seg += 1
            for key in list(builders):
                finish(key)
            # 추적기를 새로 시작 (컷 너머는 묶기 단계에서 옷 색으로 잇는다)
            try:
                for tr in model.predictor.trackers:  # type: ignore[union-attr]
                    tr.reset()
            except Exception:  # noqa: BLE001 - 첫 프레임 전이면 추적기가 없다
                pass

        res = model.track(frame, persist=True, tracker=tracker_cfg, classes=[0], imgsz=opts.imgsz, device=opts.device, half=use_half, verbose=False, conf=0.1)[0]
        small = cv2.cvtColor(cv2.resize(frame, (int(W / scale), int(H / scale)), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB)

        boxes = res.boxes
        dets: list[tuple[tuple[int, int], list[float], float, np.ndarray | None]] = []
        n_high = 0
        n_seen = 0
        if boxes is not None and boxes.id is not None:
            xyxy = boxes.xyxy.cpu().numpy()
            ids = boxes.id.int().cpu().numpy()
            conf = boxes.conf.cpu().numpy()
            kps = res.keypoints
            kxy = kps.xy.cpu().numpy() if kps is not None else None
            kcf = kps.conf.cpu().numpy() if kps is not None and kps.conf is not None else None
            posed = []
            for i in range(len(ids)):
                x1, y1, x2, y2 = (float(v) for v in xyxy[i])
                posed.append(_box_from_pose([x1, y1, x2 - x1, y2 - y1], kxy[i] if kxy is not None else None, kcf[i] if kcf is not None else None))
            # 관객(화면 아래 잘린 앞줄 머리, 카메라 바로 앞 사람)은 무대 영역을 정하지 않아도 뺀다
            is_audience = audience_mask([p[0] for p in posed], [float(c) for c in conf], H)
            for i in range(len(ids)):
                box, torso = posed[i]
                if is_audience[i]:
                    continue
                if on_stage and not on_stage(box[0] + box[2] / 2, box[1] + box[3]):
                    continue
                if conf[i] >= 0.45:
                    n_high += 1
                if conf[i] >= 0.3:
                    n_seen += 1
                feat = None
                overlapped = any(_iou(box, [float(v) for v in (xyxy[j][0], xyxy[j][1], xyxy[j][2] - xyxy[j][0], xyxy[j][3] - xyxy[j][1])]) > 0.15 for j in range(len(ids)) if j != i)
                if not overlapped and conf[i] >= 0.45:
                    r = torso if torso else None
                    feat = rect_feature(small, *(v / scale for v in r)) if r else box_feature(small, *(v / scale for v in box))
                dets.append(((seg, int(ids[i])), box, float(conf[i]), feat))
        counts.append(n_high)
        seen.append((t, n_seen))

        # 맞닿음 판단 → 상태가 바뀌면 조각을 끊는다
        live_keys = [d[0] for d in dets]
        touching: set[tuple[int, int]] = set()
        for a in range(len(dets)):
            for b in range(a + 1, len(dets)):
                if _close(dets[a][1], dets[b][1]):
                    touching.add(dets[a][0])
                    touching.add(dets[b][0])
        # 방금 가려진 사람: 가린 사람과 맞닿은 것으로
        for key, lb in last_box.items():
            if key not in live_keys and key in builders and t - last_seen[key] <= 0.3 and any(_close(lb, d[1]) for d in dets):
                touching.add(key)
                for d in dets:
                    if _close(lb, d[1]):
                        touching.add(d[0])
        for key, box, cf, feat in dets:
            b = builders.get(key)
            c = key in touching
            if b is None:
                b = builders[key] = Builder(contact=c, seg=seg)
            elif b.contact != c:
                finish(key)
                b = builders[key] = Builder(contact=c, seg=seg)
            b.samples.append([round(t, 2), float(box[0]), float(box[1]), float(box[2]), float(box[3]), float(cf)])
            if feat is not None:
                b.feat_sum = b.feat_sum + feat
                b.feat_n += 1
            last_box[key] = box
            last_seen[key] = t
        # 오래 안 보인 트랙의 조각은 닫는다
        for key in list(builders):
            if t - last_seen.get(key, t) > 2.0:
                finish(key)

        if duration:
            progress("detecting", min(0.99, t / duration))

    cap.release()
    for key in list(builders):
        finish(key)

    progress("linking", 1.0)
    # 영상 전체로 보아 관객인 조각(거의 안 움직이고 무대 바닥 밖·더 크게 보임)은 멤버 묶기에서 뺀다
    stage_pieces, audience = split_audience(finished, H)
    n = opts.expected_members if opts.expected_members and opts.expected_members > 0 else (max(estimate_stage(stage_pieces), estimate_seen(seen, audience)) or estimate_members(counts))
    groups = group_by_members(stage_pieces, n)
    tracks = to_tracks(groups, STEP)
    # 관객으로 뺀 조각도 뒤 번호로 남겨 두고(되돌릴 수 있게) excluded 에 적는다
    excluded = []
    k = len(tracks)
    for p in audience:
        rows = [[round(float(c), 2) if j in (0, 5) else round(float(c), 1) for j, c in enumerate(r)] for r in sorted(p.samples, key=lambda r: r[0])]
        if visible_time(rows, STEP) < 1.0:
            continue
        k += 1
        tracks[str(k)] = rows
        excluded.append(k)
    return {"width": W, "height": H, "fps": fps, "duration": duration, "sampleRate": round(1 / STEP), "tracks": tracks, "members": n, "excluded": excluded}


# ───────── 비트 ─────────


def detect_beats(video_path: Path) -> dict | None:
    """BPM과 박자 위치. 소리가 없거나 실패하면 None"""
    try:
        import imageio_ffmpeg
        import librosa
    except ImportError:
        return None
    with tempfile.TemporaryDirectory() as td:
        wav = Path(td) / "audio.wav"
        cmd = [imageio_ffmpeg.get_ffmpeg_exe(), "-v", "error", "-y", "-i", str(video_path), "-vn", "-ac", "1", "-ar", "22050", str(wav)]
        r = subprocess.run(cmd, capture_output=True, check=False)
        if r.returncode != 0 or not wav.exists() or wav.stat().st_size < 1000:
            return None
        y, sr = librosa.load(str(wav), sr=22050, mono=True)
        if len(y) < sr:
            return None
        tempo, frames = librosa.beat.beat_track(y=y, sr=sr, units="frames")
        times = librosa.frames_to_time(frames, sr=sr).tolist()
        bpm = float(np.atleast_1d(tempo)[0])
        if len(times) < 8 or not math.isfinite(bpm) or bpm <= 0:
            return None
        times = [round(float(x), 3) for x in times]
        # BPM은 실제 박자 간격의 중앙값으로 (템포 추정값보다 박자 위치와 잘 맞는다)
        gaps = sorted(b - a for a, b in zip(times, times[1:]))
        med = gaps[len(gaps) // 2]
        # 중앙값 근처(±25%) 간격만 평균 — 오디오 프레임 단위 반올림 오차를 줄이고, 놓친 박·끼어든 박은 뺀다
        good = [g for g in gaps if abs(g - med) <= med * 0.25]
        if good and sum(good) > 0:
            bpm = 60.0 * len(good) / sum(good)
        return {"bpm": round(bpm, 1), "times": times, "countOneAt": times[0]}


# ───────── 파트 후보 ─────────


def estimate_parts(tracks: dict[str, list[list[float]]], width: int, duration: float) -> list[dict]:
    """1초 단위로 "앞쪽·가운데에 다른 멤버보다 눈에 띄게 있는 사람"을 찾아 4초 이상 이어지면 파트 후보로.
    나머지는 전원 파트. 정확하지 않으므로 앱에서 고쳐 쓰는 후보로만 쓴다."""
    ids = list(tracks)
    if len(ids) < 2 or duration <= 0:
        return []

    def box_at(s: list[list[float]], t: float):
        best = None
        for row in s:
            if abs(row[0] - t) <= 0.35 and (best is None or abs(row[0] - t) < abs(best[0] - t)):
                best = row
        return best

    lead: list[str | None] = []
    sec = int(math.ceil(duration))
    for k in range(sec):
        scores = []
        for i in ids:
            vals = []
            for dt in (0.25, 0.5, 0.75):
                r = box_at(tracks[i], k + dt)
                if r:
                    cx = (r[1] + r[3] / 2) / width
                    vals.append((r[4], cx))
            if vals:
                h = sum(v[0] for v in vals) / len(vals)
                cx = sum(v[1] for v in vals) / len(vals)
                scores.append((h * (1 - min(abs(cx - 0.5) * 1.5, 0.9)), h, i))
        if len(scores) < 2:
            lead.append(None)
            continue
        scores.sort(reverse=True)
        top, second = scores[0], scores[1]
        others_h = sorted(s[1] for s in scores[1:])
        med = others_h[len(others_h) // 2]
        lead.append(top[2] if top[0] > second[0] * 1.2 and top[1] > med * 1.12 else None)

    parts: list[dict] = []
    k = 0
    while k < sec:
        j = k
        while j < sec and lead[j] == lead[k]:
            j += 1
        who = lead[k]
        if who is not None and j - k < 4:
            who = None
        start, end = float(k), float(min(j, duration))
        if parts and parts[-1]["_who"] == who:
            parts[-1]["end"] = end
        else:
            parts.append({"start": start, "end": end, "_who": who})
        k = j
    out = []
    for p in parts:
        if p["_who"] is None:
            out.append({"start": p["start"], "end": p["end"], "trackIds": [int(i) for i in ids], "type": "all", "source": "auto"})
        else:
            out.append({"start": p["start"], "end": p["end"], "trackIds": [int(p["_who"])], "type": "center", "source": "auto"})
    return out


def analyze(video_path: Path, opts: Options, progress: ProgressFn, cancelled: Callable[[], bool]) -> dict:
    progress("detecting", 0.0)
    result = track_people(video_path, opts, progress, cancelled)
    progress("beats", 1.0)
    beats = detect_beats(video_path)
    parts = estimate_parts(result["tracks"], result["width"], result["duration"])
    result["beats"] = beats
    result["parts"] = parts
    return result
