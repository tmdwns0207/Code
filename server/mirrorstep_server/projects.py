"""팀 프로젝트 보관: 팀원 누구나 열어 같은 이름·파트로 연습할 수 있게.

data/projects/<id>/
  video.<확장자>   올린 영상 (팀 안에서만, 비밀번호 필요)
  meta.json        제목·크기·만든 때 등
  analysis.json    앱이 고친 분석 데이터(이름·파트·보정) + version
  result.json      서버의 자동 분석 결과 (앱이 열 때 반영)
"""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import shutil
import threading
import time
import uuid
from pathlib import Path
from typing import Any

VIDEO_EXT = {".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mkv": "video/x-matroska"}


class Conflict(Exception):
    def __init__(self, current: dict[str, Any]) -> None:
        super().__init__("conflict")
        self.current = current


class ProjectStore:
    def __init__(self, root: Path, secret: str) -> None:
        self.root = root
        self.root.mkdir(parents=True, exist_ok=True)
        self.secret = secret.encode()
        self.lock = threading.Lock()

    def _dir(self, pid: str) -> Path:
        if not re.fullmatch(r"[a-f0-9]{12}", pid):
            raise KeyError(pid)
        d = self.root / pid
        if not d.is_dir():
            raise KeyError(pid)
        return d

    @staticmethod
    def _read(p: Path) -> Any:
        return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None

    @staticmethod
    def _write(p: Path, data: Any) -> None:
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        tmp.replace(p)

    def create(self, title: str, src_video: Path, ext: str) -> dict[str, Any]:
        pid = uuid.uuid4().hex[:12]
        d = self.root / pid
        d.mkdir(parents=True)
        ext = ext.lower() if ext.lower() in VIDEO_EXT else ".mp4"
        shutil.move(str(src_video), d / f"video{ext}")
        now = time.time()
        meta = {"id": pid, "title": title[:80] or "제목 없음", "createdAt": now, "updatedAt": now, "size": (d / f"video{ext}").stat().st_size, "ext": ext, "version": 0, "resultId": None}
        self._write(d / "meta.json", meta)
        return meta

    def video_path(self, pid: str) -> tuple[Path, str]:
        d = self._dir(pid)
        for p in d.glob("video.*"):
            return p, VIDEO_EXT.get(p.suffix.lower(), "video/mp4")
        raise KeyError(pid)

    def list(self) -> list[dict[str, Any]]:
        out = []
        for d in self.root.iterdir():
            m = self._read(d / "meta.json") if d.is_dir() else None
            if m:
                a = self._read(d / "analysis.json")
                m = {**m, "members": len([x for x in (a or {}).get("analysis", {}).get("members", []) if not x.get("hidden")]) if a else None, "duration": (a or {}).get("analysis", {}).get("project", {}).get("video", {}).get("duration")}
                out.append(m)
        return sorted(out, key=lambda m: -m["updatedAt"])

    def get(self, pid: str) -> dict[str, Any]:
        d = self._dir(pid)
        meta = self._read(d / "meta.json")
        a = self._read(d / "analysis.json")
        return {"meta": meta, "analysis": a["analysis"] if a else None, "version": meta["version"], "result": self._read(d / "result.json")}

    def save_analysis(self, pid: str, analysis: dict[str, Any], base_version: int, force: bool = False) -> int:
        """버전이 맞을 때만 저장 (다른 팀원이 먼저 고쳤으면 Conflict)"""
        with self.lock:
            d = self._dir(pid)
            meta = self._read(d / "meta.json")
            if not force and base_version != meta["version"]:
                raise Conflict(self.get(pid))
            meta["version"] += 1
            meta["updatedAt"] = time.time()
            if isinstance(analysis.get("project"), dict) and analysis["project"].get("title"):
                meta["title"] = str(analysis["project"]["title"])[:80]
            self._write(d / "analysis.json", {"analysis": analysis})
            self._write(d / "meta.json", meta)
            return meta["version"]

    def set_result(self, pid: str, result: dict[str, Any], result_id: str) -> None:
        with self.lock:
            d = self._dir(pid)
            self._write(d / "result.json", {**result, "resultId": result_id})
            meta = self._read(d / "meta.json")
            meta["resultId"] = result_id
            meta["updatedAt"] = time.time()
            self._write(d / "meta.json", meta)

    def delete(self, pid: str) -> None:
        shutil.rmtree(self._dir(pid))

    # 영상 주소 토큰: <video src>는 헤더를 못 보내므로 짧게 유효한 서명을 주소에 붙인다
    def video_token(self, pid: str, ttl: int = 12 * 3600) -> str:
        exp = int(time.time()) + ttl
        sig = hmac.new(self.secret, f"{pid}.{exp}".encode(), hashlib.sha256).hexdigest()[:32]
        return f"{exp}.{sig}"

    def check_token(self, pid: str, token: str) -> bool:
        try:
            exp_s, sig = token.split(".", 1)
            exp = int(exp_s)
        except ValueError:
            return False
        if exp < time.time():
            return False
        good = hmac.new(self.secret, f"{pid}.{exp}".encode(), hashlib.sha256).hexdigest()[:32]
        return hmac.compare_digest(good, sig)
