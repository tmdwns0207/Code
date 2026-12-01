"""MirrorStep 팀 서버 (FastAPI)

- GET  /api/health                     연결 확인 (비밀번호 없이도 됨, 자세한 정보는 비밀번호 필요)
- /api/projects ...                    팀 곡: 영상 올리기, 목록, 구간 저장(버전 충돌 확인), 영상 보기, 지우기
- /api/remote ...                      폰 리모컨 중계
- /                                    앱 화면 (같은 와이파이의 폰·태블릿이 이 주소로 바로 연습·리모컨)

팀 밖 사람이 쓰지 못하도록 팀 곡 요청은 X-Team-Password 헤더의 팀 비밀번호가 필요하다.
"""

from __future__ import annotations

import json
import logging
import secrets
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import unquote

from fastapi import Body, Depends, FastAPI, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

from . import __version__
from .projects import Conflict, ProjectStore
from .remote import Remote

log = logging.getLogger("mirrorstep")

MAX_UPLOAD = 4 * 1024**3  # 4GB
REMOTE_COMMANDS = {"toggle", "play", "pause", "mirror", "slower", "faster", "prevSection", "nextSection", "loopCurrent", "loopOff", "nudge", "section", "loopSection"}


def create_app(password: str, data_dir: Path, static_dir: Path | None = None) -> FastAPI:
    if not password or len(password) < 4:
        raise ValueError("팀 비밀번호는 4자 이상으로 정해주세요.")
    store = ProjectStore(data_dir / "projects", secret=password + "|video")
    upload_dir = data_dir / "uploads"
    upload_dir.mkdir(parents=True, exist_ok=True)
    remote = Remote()
    app = FastAPI(title="MirrorStep 팀 서버", version=__version__)
    # 앱은 Windows 앱(app://)·다른 주소에서도 부르므로 출처는 열어 두고, 대신 팀 비밀번호로 막는다
    app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["GET", "POST", "PUT", "DELETE"], allow_headers=["X-Team-Password", "Content-Type"])

    # 헤더에는 한글을 못 넣으므로 앱은 비밀번호를 URL 인코딩해서 보낸다
    def matches(header: str | None) -> bool:
        return bool(header) and secrets.compare_digest(unquote(header or "").encode(), password.encode())

    def auth(x_team_password: str | None = Header(default=None)) -> None:
        if not matches(x_team_password):
            raise HTTPException(status_code=401, detail="팀 비밀번호가 맞지 않아요.")

    @app.get("/api/health")
    def health(x_team_password: str | None = Header(default=None)) -> dict:
        return {"ok": True, "app": "mirrorstep", "version": __version__, "needsPassword": True, "authorized": matches(x_team_password)}

    # ───────── 팀 곡 ─────────

    async def save_upload(video: UploadFile) -> Path:
        dest = upload_dir / f"{uuid.uuid4().hex}.video"
        size = 0
        with dest.open("wb") as f:
            while chunk := await video.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_UPLOAD:
                    f.close()
                    dest.unlink(missing_ok=True)
                    raise HTTPException(status_code=413, detail="영상이 너무 커요 (4GB 이하).")
                f.write(chunk)
        if size == 0:
            dest.unlink(missing_ok=True)
            raise HTTPException(status_code=400, detail="빈 파일이에요.")
        return dest

    @app.get("/api/projects", dependencies=[Depends(auth)])
    def list_projects() -> list[dict]:
        return store.list()

    @app.post("/api/projects", dependencies=[Depends(auth)])
    async def create_project(video: UploadFile = File(...), title: str = Form(default="제목 없음")) -> dict:
        path = await save_upload(video)
        ext = Path(video.filename or "").suffix or ".mp4"
        return {"meta": store.create(title, path, ext), "job": None}

    @app.get("/api/projects/{pid}", dependencies=[Depends(auth)])
    def get_project(pid: str) -> dict:
        try:
            return store.get(pid)
        except KeyError:
            raise HTTPException(status_code=404, detail="팀 곡을 찾을 수 없어요.") from None

    @app.put("/api/projects/{pid}/analysis", dependencies=[Depends(auth)])
    def save_project(pid: str, body: dict = Body(...)) -> Any:
        song = body.get("analysis")
        if not isinstance(song, dict):
            raise HTTPException(status_code=400, detail="곡 데이터가 없어요.")
        if len(json.dumps(song)) > 2_000_000:
            raise HTTPException(status_code=413, detail="곡 데이터가 너무 커요.")
        try:
            v = store.save_analysis(pid, song, int(body.get("baseVersion", -1)), force=bool(body.get("force")))
        except KeyError:
            raise HTTPException(status_code=404, detail="팀 곡을 찾을 수 없어요.") from None
        except Conflict as c:
            return JSONResponse(status_code=409, content={"detail": "다른 팀원이 먼저 고쳤어요.", "current": c.current})
        return {"version": v}

    @app.get("/api/projects/{pid}/video-url", dependencies=[Depends(auth)])
    def video_url(pid: str) -> dict:
        try:
            store.video_path(pid)
        except KeyError:
            raise HTTPException(status_code=404, detail="팀 곡을 찾을 수 없어요.") from None
        return {"path": f"/api/projects/{pid}/video?token={store.video_token(pid)}"}

    @app.get("/api/projects/{pid}/video")
    def video(pid: str, token: str = Query(...)) -> FileResponse:
        # <video>는 헤더를 못 보내서 주소의 짧은 서명으로 확인 (Range 요청 지원 → 원하는 곳으로 바로 이동)
        if not store.check_token(pid, token):
            raise HTTPException(status_code=401, detail="영상 주소가 만료됐어요. 다시 열어주세요.")
        try:
            path, mime = store.video_path(pid)
        except KeyError:
            raise HTTPException(status_code=404, detail="영상을 찾을 수 없어요.") from None
        return FileResponse(path, media_type=mime)

    @app.delete("/api/projects/{pid}", dependencies=[Depends(auth)])
    def delete_project(pid: str) -> dict:
        try:
            store.delete(pid)
        except KeyError:
            raise HTTPException(status_code=404, detail="팀 곡을 찾을 수 없어요.") from None
        return {"ok": True}

    # ───────── 폰 리모컨 ─────────

    def ip_of(req: Request) -> str:
        return req.client.host if req.client else "?"

    def host_room(code: str, token: str):
        room = remote.host(code, token)
        if not room:
            raise HTTPException(status_code=404, detail="리모컨 연결이 끝났어요. 다시 연결해주세요.")
        return room

    def phone_room(code: str, req: Request):
        ip = ip_of(req)
        if remote.blocked(ip):
            raise HTTPException(status_code=429, detail="코드를 너무 많이 틀렸어요. 1분 뒤에 다시 해주세요.")
        room = remote.find(code, ip)
        if not room:
            raise HTTPException(status_code=404, detail="코드가 맞지 않거나 연습 화면이 연결을 끊었어요.")
        return room

    @app.post("/api/remote", dependencies=[Depends(auth)])
    def remote_create() -> dict:
        room = remote.create()
        return {"code": room.code, "token": room.token}

    @app.get("/api/remote/{code}/commands")
    async def remote_commands(code: str, token: str = Query(...), after: int = Query(default=0), wait: float = Query(default=20)) -> dict:
        room = host_room(code, token)
        got = await Remote.wait(room, after, max(0.0, min(wait, 25.0)))
        return {"cmds": [{"n": n, "cmd": c} for n, c in got], "last": room.last}

    @app.put("/api/remote/{code}/state")
    def remote_state(code: str, token: str = Query(...), state: dict = Body(...)) -> dict:
        room = host_room(code, token)
        if len(json.dumps(state)) > 20_000:
            raise HTTPException(status_code=413, detail="상태가 너무 커요.")
        room.state = state
        return {"ok": True}

    @app.delete("/api/remote/{code}")
    def remote_close(code: str, token: str = Query(...)) -> dict:
        host_room(code, token)
        remote.rooms.pop(code, None)
        return {"ok": True}

    @app.post("/api/remote/{code}/cmd")
    def remote_cmd(code: str, req: Request, body: dict = Body(...)) -> dict:
        room = phone_room(code, req)
        cmd = body.get("cmd")
        if not isinstance(cmd, dict) or cmd.get("c") not in REMOTE_COMMANDS or len(json.dumps(cmd)) > 200:
            raise HTTPException(status_code=400, detail="알 수 없는 명령이에요.")
        Remote.push(room, cmd)
        return {"ok": True}

    @app.get("/api/remote/{code}/state")
    def remote_read(code: str, req: Request) -> dict:
        room = phone_room(code, req)
        return {"state": room.state}

    if static_dir and (static_dir / "index.html").exists():
        # 앱 화면도 같이 내보낸다 → 폰·태블릿은 http://<이 PC 주소>:8000 으로 접속
        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str) -> FileResponse:
            f = (static_dir / path).resolve()
            if path and f.is_file() and static_dir.resolve() in f.parents:
                return FileResponse(f)
            return FileResponse(static_dir / "index.html")

    app.state.remote = remote
    return app
