"""MirrorStep 분석 서버 (FastAPI)

- POST /api/jobs           영상 올리기 → 작업 번호 (같은 영상·같은 설정이면 저장된 결과를 바로 돌려줌)
- GET  /api/jobs/{id}      진행 상황
- GET  /api/jobs/{id}/result  분석 결과 (앱의 분석 JSON 일부)
- DELETE /api/jobs/{id}    멈추기·지우기
- GET  /api/health         연결 확인 (비밀번호 없이도 됨, 자세한 정보는 비밀번호 필요)
- /                        앱 화면 (같은 와이파이의 폰·태블릿이 이 주소로 바로 연습)

팀 밖 사람이 쓰지 못하도록 모든 작업 요청은 X-Team-Password 헤더의 팀 비밀번호가 필요하다.
올린 영상은 분석이 끝나면 지운다. 결과(사람 위치 등 숫자 데이터)만 남는다.
"""

from __future__ import annotations

import hashlib
import json
import logging
import secrets
import shutil
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from queue import Queue
from typing import Any, Callable
from urllib.parse import unquote

from fastapi import Body, Depends, FastAPI, File, Form, Header, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import __version__
from .pipeline import Cancelled, Options
from .projects import Conflict, ProjectStore

log = logging.getLogger("mirrorstep")

MAX_UPLOAD = 4 * 1024**3  # 4GB


@dataclass
class Job:
    id: str
    key: str
    status: str = "queued"  # queued | running | done | error | cancelled
    stage: str = "queued"
    progress: float = 0.0
    error: str | None = None
    created: float = field(default_factory=time.time)
    started: float | None = None
    video: Path | None = None
    opts: Options | None = None
    cancel: bool = False
    project: str | None = None  # 팀 프로젝트에 결과를 넣을 때

    def public(self) -> dict[str, Any]:
        eta = None
        if self.status == "running" and self.started and self.stage == "detecting" and self.progress > 0.03:
            el = time.time() - self.started
            eta = round(el / self.progress * (1 - self.progress))
        return {"id": self.id, "status": self.status, "stage": self.stage, "progress": round(self.progress, 3), "etaSec": eta, "error": self.error, "project": self.project}


AnalyzeFn = Callable[[Path, Options, Callable[[str, float], None], Callable[[], bool]], dict]


class Worker:
    """분석은 몇 분 걸리므로 한 번에 하나씩 순서대로 처리한다 (GPU 하나 기준)"""

    def __init__(self, data_dir: Path, analyze_fn: AnalyzeFn) -> None:
        self.data_dir = data_dir
        self.cache_dir = data_dir / "results"
        self.upload_dir = data_dir / "uploads"
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.upload_dir.mkdir(parents=True, exist_ok=True)
        self.jobs: dict[str, Job] = {}
        self.queue: Queue[str] = Queue()
        self.analyze_fn = analyze_fn
        self.lock = threading.Lock()
        self.store: ProjectStore | None = None
        threading.Thread(target=self._loop, daemon=True).start()

    def result_path(self, key: str) -> Path:
        return self.cache_dir / f"{key}.json"

    def submit(self, key: str, video: Path, opts: Options, project: str | None = None) -> Job:
        job = Job(id=uuid.uuid4().hex[:12], key=key, video=video, opts=opts, project=project)
        with self.lock:
            self.jobs[job.id] = job
        if self.result_path(key).exists():
            # 같은 영상·같은 설정은 다시 분석하지 않는다 (설계서: 파일 해시 기준)
            job.status, job.stage, job.progress = "done", "done", 1.0
            self._deliver(job)
            if not project:
                video.unlink(missing_ok=True)
        else:
            self.queue.put(job.id)
        return job

    def _deliver(self, job: Job) -> None:
        if job.project and self.store:
            try:
                self.store.set_result(job.project, json.loads(self.result_path(job.key).read_text(encoding="utf-8")), job.id)
            except KeyError:
                pass  # 그사이 프로젝트가 지워짐

    def project_job(self, pid: str) -> Job | None:
        js = [j for j in self.jobs.values() if j.project == pid]
        return max(js, key=lambda j: j.created) if js else None

    def _loop(self) -> None:
        while True:
            jid = self.queue.get()
            job = self.jobs.get(jid)
            if not job or job.cancel:
                continue
            job.status, job.started = "running", time.time()

            def progress(stage: str, p: float, job: Job = job) -> None:
                job.stage, job.progress = stage, p

            try:
                assert job.video and job.opts
                result = self.analyze_fn(job.video, job.opts, progress, lambda job=job: job.cancel)
                result["analyzedBy"] = f"mirrorstep-server {__version__}"
                tmp = self.result_path(job.key).with_suffix(".tmp")
                tmp.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
                tmp.replace(self.result_path(job.key))
                self._deliver(job)
                job.status, job.stage, job.progress = "done", "done", 1.0
            except Cancelled:
                job.status, job.stage = "cancelled", "cancelled"
            except Exception as e:  # noqa: BLE001
                log.exception("분석 실패")
                job.status, job.stage, job.error = "error", "error", str(e) or e.__class__.__name__
            finally:
                # 팀 프로젝트 영상은 팀이 다시 보도록 남긴다
                if job.video and not job.project:
                    job.video.unlink(missing_ok=True)


def gpu_name() -> str | None:
    try:
        import torch

        if torch.cuda.is_available():
            return torch.cuda.get_device_name(0)
    except Exception:  # noqa: BLE001
        pass
    return None


def create_app(password: str, data_dir: Path, static_dir: Path | None = None, analyze_fn: AnalyzeFn | None = None, default_model: str = "yolo11m-pose.pt", device: str | None = None) -> FastAPI:
    if not password or len(password) < 4:
        raise ValueError("팀 비밀번호는 4자 이상으로 정해주세요.")
    if analyze_fn is None:
        from .pipeline import analyze as analyze_fn  # type: ignore[assignment]
    worker = Worker(data_dir, analyze_fn)  # type: ignore[arg-type]
    store = ProjectStore(data_dir / "projects", secret=password + "|video")
    worker.store = store
    app = FastAPI(title="MirrorStep 분석 서버", version=__version__)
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
        ok = matches(x_team_password)
        info: dict[str, Any] = {"ok": True, "app": "mirrorstep", "version": __version__, "needsPassword": True, "authorized": ok}
        if ok:
            info.update({"gpu": gpu_name(), "model": default_model, "queue": worker.queue.qsize()})
        return info

    async def save_upload(video: UploadFile) -> tuple[Path, str]:
        dest = worker.upload_dir / f"{uuid.uuid4().hex}.video"
        h = hashlib.sha256()
        size = 0
        with dest.open("wb") as f:
            while chunk := await video.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_UPLOAD:
                    f.close()
                    dest.unlink(missing_ok=True)
                    raise HTTPException(status_code=413, detail="영상이 너무 커요 (4GB 이하).")
                h.update(chunk)
                f.write(chunk)
        if size == 0:
            dest.unlink(missing_ok=True)
            raise HTTPException(status_code=400, detail="빈 파일이에요.")
        return dest, h.hexdigest()

    def parse_corners(stage_corners: str | None) -> list[list[float]] | None:
        if not stage_corners:
            return None
        try:
            c = json.loads(stage_corners)
            if isinstance(c, list) and len(c) == 4:
                return [[float(p[0]), float(p[1])] for p in c]
        except (ValueError, TypeError, IndexError):
            pass
        raise HTTPException(status_code=400, detail="무대 꼭짓점 형식이 맞지 않아요.")

    def job_key(sha: str, opts: Options) -> str:
        return hashlib.sha256(json.dumps([sha, opts.expected_members, opts.stage_corners, default_model]).encode()).hexdigest()[:32]

    # ───────── 팀 프로젝트 ─────────

    @app.get("/api/projects", dependencies=[Depends(auth)])
    def list_projects() -> list[dict]:
        out = []
        for m in store.list():
            j = worker.project_job(m["id"])
            out.append({**m, "job": j.public() if j else None})
        return out

    @app.post("/api/projects", dependencies=[Depends(auth)])
    async def create_project(
        video: UploadFile = File(...),
        title: str = Form(default="제목 없음"),
        expectedMembers: int | None = Form(default=None),
        stageCorners: str | None = Form(default=None),
        analyze: bool = Form(default=True),
    ) -> dict:
        corners = parse_corners(stageCorners)
        path, sha = await save_upload(video)
        ext = Path(video.filename or "").suffix or ".mp4"
        meta = store.create(title, path, ext)
        job = None
        if analyze:
            vpath, _ = store.video_path(meta["id"])
            opts = Options(expected_members=expectedMembers if expectedMembers and expectedMembers > 0 else None, stage_corners=corners, model=default_model, device=device)
            job = worker.submit(job_key(sha, opts), vpath, opts, project=meta["id"])
        return {"meta": meta, "job": job.public() if job else None}

    @app.get("/api/projects/{pid}", dependencies=[Depends(auth)])
    def get_project(pid: str) -> dict:
        try:
            p = store.get(pid)
        except KeyError:
            raise HTTPException(status_code=404, detail="팀 프로젝트를 찾을 수 없어요.") from None
        j = worker.project_job(pid)
        return {**p, "job": j.public() if j else None}

    @app.put("/api/projects/{pid}/analysis", dependencies=[Depends(auth)])
    def save_project(pid: str, body: dict = Body(...)) -> dict:
        analysis = body.get("analysis")
        if not isinstance(analysis, dict):
            raise HTTPException(status_code=400, detail="분석 데이터가 없어요.")
        try:
            v = store.save_analysis(pid, analysis, int(body.get("baseVersion", -1)), force=bool(body.get("force")))
        except KeyError:
            raise HTTPException(status_code=404, detail="팀 프로젝트를 찾을 수 없어요.") from None
        except Conflict as c:
            return JSONResponse(status_code=409, content={"detail": "다른 팀원이 먼저 고쳤어요.", "current": c.current})
        return {"version": v}

    @app.post("/api/projects/{pid}/analyze", dependencies=[Depends(auth)])
    def reanalyze(pid: str, body: dict = Body(default={})) -> dict:
        try:
            vpath, _ = store.video_path(pid)
        except KeyError:
            raise HTTPException(status_code=404, detail="팀 프로젝트를 찾을 수 없어요.") from None
        n = body.get("expectedMembers")
        corners = body.get("stageCorners")
        opts = Options(expected_members=int(n) if n else None, stage_corners=corners if isinstance(corners, list) and len(corners) == 4 else None, model=default_model, device=device)
        h = hashlib.sha256()
        with vpath.open("rb") as f:
            while chunk := f.read(1024 * 1024):
                h.update(chunk)
        job = worker.submit(job_key(h.hexdigest(), opts), vpath, opts, project=pid)
        return job.public()

    @app.get("/api/projects/{pid}/video-url", dependencies=[Depends(auth)])
    def video_url(pid: str) -> dict:
        try:
            store.video_path(pid)
        except KeyError:
            raise HTTPException(status_code=404, detail="팀 프로젝트를 찾을 수 없어요.") from None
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
            raise HTTPException(status_code=404, detail="팀 프로젝트를 찾을 수 없어요.") from None
        return {"ok": True}

    # ───────── 분석만 (영상은 남기지 않음) ─────────

    @app.post("/api/jobs", dependencies=[Depends(auth)])
    async def create_job(
        video: UploadFile = File(...),
        expectedMembers: int | None = Form(default=None),
        stageCorners: str | None = Form(default=None),
    ) -> dict:
        corners = parse_corners(stageCorners)
        dest, sha = await save_upload(video)
        opts = Options(expected_members=expectedMembers if expectedMembers and expectedMembers > 0 else None, stage_corners=corners, model=default_model, device=device)
        job = worker.submit(job_key(sha, opts), dest, opts)
        return job.public()

    @app.get("/api/jobs/{job_id}", dependencies=[Depends(auth)])
    def get_job(job_id: str) -> dict:
        job = worker.jobs.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="작업을 찾을 수 없어요.")
        return job.public()

    @app.get("/api/jobs/{job_id}/result", dependencies=[Depends(auth)])
    def get_result(job_id: str) -> JSONResponse:
        job = worker.jobs.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="작업을 찾을 수 없어요.")
        if job.status != "done":
            raise HTTPException(status_code=409, detail="아직 분석이 끝나지 않았어요.")
        return JSONResponse(json.loads(worker.result_path(job.key).read_text(encoding="utf-8")))

    @app.delete("/api/jobs/{job_id}", dependencies=[Depends(auth)])
    def cancel_job(job_id: str) -> dict:
        job = worker.jobs.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="작업을 찾을 수 없어요.")
        job.cancel = True
        if job.status == "queued":
            job.status = job.stage = "cancelled"
            if job.video:
                job.video.unlink(missing_ok=True)
        return job.public()

    if static_dir and (static_dir / "index.html").exists():
        # 앱 화면도 같이 내보낸다 → 폰·태블릿은 http://<이 PC 주소>:8000 으로 접속
        app.mount("/assets", StaticFiles(directory=static_dir / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str) -> FileResponse:
            f = (static_dir / path).resolve()
            if path and f.is_file() and static_dir.resolve() in f.parents:
                return FileResponse(f)
            return FileResponse(static_dir / "index.html")

    app.state.worker = worker
    return app


def clear_cache(data_dir: Path) -> None:
    shutil.rmtree(data_dir / "results", ignore_errors=True)
