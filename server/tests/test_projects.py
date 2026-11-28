"""팀 프로젝트: 올리기 → 서버 분석 결과 → 팀원이 열어 고치기(버전 충돌) → 영상 스트리밍(Range)"""

import time
from urllib.parse import quote

from fastapi.testclient import TestClient

from mirrorstep_server.main import create_app
from tests.test_api import fake_analyze

H = {"X-Team-Password": quote("팀비번1234")}


def make(tmp_path):
    return TestClient(create_app("팀비번1234", tmp_path / "data", None, analyze_fn=fake_analyze))


def wait_result(c, pid):
    for _ in range(100):
        p = c.get(f"/api/projects/{pid}", headers=H).json()
        if p["result"]:
            return p
        time.sleep(0.05)
    raise AssertionError("결과가 오지 않음")


def test_team_project_flow(tmp_path):
    c = make(tmp_path)
    video = bytes(range(256)) * 400
    r = c.post("/api/projects", files={"video": ("무대.mp4", video)}, data={"title": "무대 커버", "expectedMembers": "5"}, headers=H)
    assert r.status_code == 200
    pid = r.json()["meta"]["id"]
    # 목록
    lst = c.get("/api/projects", headers=H).json()
    assert lst[0]["id"] == pid and lst[0]["title"] == "무대 커버"
    # 서버 분석 결과가 프로젝트에 들어옴, 영상은 남아 있음
    p = wait_result(c, pid)
    assert p["result"]["tracks"]["1"]
    assert p["analysis"] is None and p["version"] == 0
    # 팀원 A가 이름을 붙여 저장
    a = {"project": {"title": "무대 커버", "video": {"duration": 20}}, "members": [{"trackId": 1, "name": "수빈"}]}
    assert c.put(f"/api/projects/{pid}/analysis", json={"analysis": a, "baseVersion": 0}, headers=H).json()["version"] == 1
    # 팀원 B가 옛 버전으로 저장 → 충돌, 최신 내용을 돌려줌
    r = c.put(f"/api/projects/{pid}/analysis", json={"analysis": {**a, "members": []}, "baseVersion": 0}, headers=H)
    assert r.status_code == 409
    assert r.json()["current"]["analysis"]["members"][0]["name"] == "수빈"
    # 강제로 덮어쓰기
    assert c.put(f"/api/projects/{pid}/analysis", json={"analysis": a, "baseVersion": 0, "force": True}, headers=H).json()["version"] == 2
    # 영상: 비밀번호 대신 짧은 서명 주소, 부분 요청(Range) 지원
    path = c.get(f"/api/projects/{pid}/video-url", headers=H).json()["path"]
    full = c.get(path)
    assert full.status_code == 200 and full.content == video
    part = c.get(path, headers={"Range": "bytes=10-19"})
    assert part.status_code == 206 and part.content == video[10:20]
    assert c.get(f"/api/projects/{pid}/video?token=1.bad").status_code == 401
    assert c.get(path.replace(pid, "0" * 12)).status_code in (401, 404)
    # 지우기
    assert c.delete(f"/api/projects/{pid}", headers=H).json()["ok"]
    assert c.get(f"/api/projects/{pid}", headers=H).status_code == 404


def test_projects_need_password(tmp_path):
    c = make(tmp_path)
    assert c.get("/api/projects").status_code == 401
    assert c.post("/api/projects", files={"video": ("a.mp4", b"x")}).status_code == 401
