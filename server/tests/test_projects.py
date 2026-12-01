"""팀 곡: 올리기 → 팀원이 열어 구간 고치기(버전 충돌) → 영상 스트리밍(Range) → 앱 화면"""

from urllib.parse import quote

from fastapi.testclient import TestClient

from mirrorstep_server.main import create_app

H = {"X-Team-Password": quote("팀비번1234")}


def make(tmp_path, static=False):
    s = None
    if static:
        s = tmp_path / "dist"
        s.mkdir(parents=True)
        (s / "index.html").write_text("<html>app</html>")
    return TestClient(create_app("팀비번1234", tmp_path / "data", s))


def test_password(tmp_path):
    c = make(tmp_path)
    r = c.get("/api/health").json()
    assert r["app"] == "mirrorstep" and r["authorized"] is False
    assert c.get("/api/health", headers=H).json()["authorized"] is True
    assert c.get("/api/projects").status_code == 401
    assert c.post("/api/projects", files={"video": ("a.mp4", b"x")}).status_code == 401
    assert c.post("/api/remote").status_code == 401


def test_team_song_flow(tmp_path):
    c = make(tmp_path)
    video = bytes(range(256)) * 400
    r = c.post("/api/projects", files={"video": ("무대.mp4", video)}, data={"title": "무대 커버", "analyze": "false"}, headers=H)
    assert r.status_code == 200
    pid = r.json()["meta"]["id"]
    lst = c.get("/api/projects", headers=H).json()
    assert lst[0]["id"] == pid and lst[0]["title"] == "무대 커버"
    p = c.get(f"/api/projects/{pid}", headers=H).json()
    assert p["analysis"] is None and p["version"] == 0
    # 팀원 A가 구간을 나눠 저장
    a = {"v": 2, "project": {"title": "무대 커버", "video": {"duration": 20}}, "sections": [{"name": "후렴", "start": 5}]}
    assert c.put(f"/api/projects/{pid}/analysis", json={"analysis": a, "baseVersion": 0}, headers=H).json()["version"] == 1
    assert c.get("/api/projects", headers=H).json()[0]["duration"] == 20
    # 팀원 B가 옛 버전으로 저장 → 충돌, 최신 내용을 돌려줌
    r = c.put(f"/api/projects/{pid}/analysis", json={"analysis": {**a, "sections": []}, "baseVersion": 0}, headers=H)
    assert r.status_code == 409
    assert r.json()["current"]["analysis"]["sections"][0]["name"] == "후렴"
    assert c.put(f"/api/projects/{pid}/analysis", json={"analysis": a, "baseVersion": 0, "force": True}, headers=H).json()["version"] == 2
    # 영상: 비밀번호 대신 짧은 서명 주소, 부분 요청(Range) 지원
    path = c.get(f"/api/projects/{pid}/video-url", headers=H).json()["path"]
    full = c.get(path)
    assert full.status_code == 200 and full.content == video
    part = c.get(path, headers={"Range": "bytes=10-19"})
    assert part.status_code == 206 and part.content == video[10:20]
    assert c.get(f"/api/projects/{pid}/video?token=1.bad").status_code == 401
    assert c.get(path.replace(pid, "0" * 12)).status_code in (401, 404)
    assert c.delete(f"/api/projects/{pid}", headers=H).json()["ok"]
    assert c.get(f"/api/projects/{pid}", headers=H).status_code == 404


def test_serves_app(tmp_path):
    c = make(tmp_path, static=True)
    assert c.get("/").text == "<html>app</html>"
    assert c.get("/some/page").text == "<html>app</html>"
    assert "root:" not in c.get("/../../etc/passwd").text
