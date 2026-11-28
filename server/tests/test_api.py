"""서버 API: 팀 비밀번호, 작업 진행, 같은 영상 재분석 생략, 멈추기"""

import time
from pathlib import Path
from urllib.parse import quote

from fastapi.testclient import TestClient

from mirrorstep_server.main import create_app

CALLS = []


def fake_analyze(video: Path, opts, progress, cancelled):
    CALLS.append(video.read_bytes())
    for i in range(5):
        if cancelled():
            from mirrorstep_server.pipeline import Cancelled

            raise Cancelled()
        progress("detecting", i / 5)
        time.sleep(0.05)
    return {"width": 1280, "height": 720, "fps": 30, "duration": 20, "sampleRate": 10, "tracks": {"1": [[0, 1, 2, 3, 4, 0.9]]}, "beats": None, "parts": [], "members": opts.expected_members}


def make(tmp_path):
    static = tmp_path / "dist"
    (static / "assets").mkdir(parents=True)
    (static / "index.html").write_text("<html>app</html>")
    return TestClient(create_app("팀비번1234", tmp_path / "data", static, analyze_fn=fake_analyze))


def wait(c, jid, h):
    for _ in range(100):
        j = c.get(f"/api/jobs/{jid}", headers=h).json()
        if j["status"] in ("done", "error", "cancelled"):
            return j
        time.sleep(0.05)
    raise AssertionError("시간 초과")


def test_password_required(tmp_path):
    c = make(tmp_path)
    r = c.get("/api/health")
    assert r.json()["authorized"] is False
    assert "gpu" not in r.json()
    assert c.post("/api/jobs", files={"video": ("a.mp4", b"x")}).status_code == 401
    assert c.post("/api/jobs", files={"video": ("a.mp4", b"x")}, headers={"X-Team-Password": quote("틀림")}).status_code == 401
    assert c.get("/api/health", headers={"X-Team-Password": quote("팀비번1234")}).json()["authorized"] is True


def test_job_flow_cache_and_video_deleted(tmp_path):
    c = make(tmp_path)
    h = {"X-Team-Password": quote("팀비번1234")}
    CALLS.clear()
    r = c.post("/api/jobs", files={"video": ("a.mp4", b"video-bytes")}, data={"expectedMembers": "5"}, headers=h)
    assert r.status_code == 200
    j = wait(c, r.json()["id"], h)
    assert j["status"] == "done"
    res = c.get(f"/api/jobs/{j['id']}/result", headers=h).json()
    assert res["members"] == 5 and res["tracks"]["1"]
    # 올린 영상은 분석 뒤 지운다
    assert list((tmp_path / "data" / "uploads").iterdir()) == []
    # 같은 영상·같은 설정은 다시 분석하지 않는다
    r2 = c.post("/api/jobs", files={"video": ("b.mp4", b"video-bytes")}, data={"expectedMembers": "5"}, headers=h)
    assert r2.json()["status"] == "done"
    assert len(CALLS) == 1
    # 설정이 다르면 다시 분석
    r3 = c.post("/api/jobs", files={"video": ("b.mp4", b"video-bytes")}, data={"expectedMembers": "4"}, headers=h)
    wait(c, r3.json()["id"], h)
    assert len(CALLS) == 2


def test_cancel(tmp_path):
    c = make(tmp_path)
    h = {"X-Team-Password": quote("팀비번1234")}
    r = c.post("/api/jobs", files={"video": ("a.mp4", b"other")}, headers=h)
    c.delete(f"/api/jobs/{r.json()['id']}", headers=h)
    j = wait(c, r.json()["id"], h)
    assert j["status"] == "cancelled"


def test_serves_app(tmp_path):
    c = make(tmp_path)
    assert c.get("/").text == "<html>app</html>"
    assert c.get("/some/page").text == "<html>app</html>"
    assert c.get("/../../etc/passwd").status_code in (200, 404)
    assert "root:" not in c.get("/../../etc/passwd").text


def test_bad_stage_corners(tmp_path):
    c = make(tmp_path)
    h = {"X-Team-Password": quote("팀비번1234")}
    r = c.post("/api/jobs", files={"video": ("a.mp4", b"z")}, data={"stageCorners": "nope"}, headers=h)
    assert r.status_code == 400
