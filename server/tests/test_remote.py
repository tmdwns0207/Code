"""폰 리모컨 중계: 방 만들기 → 폰 명령 → PC가 받기, 상태 주고받기, 잘못된 코드·명령 막기"""

import threading
import time
from urllib.parse import quote

from fastapi.testclient import TestClient

from mirrorstep_server.main import create_app

H = {"X-Team-Password": quote("팀비번1234")}


def make(tmp_path):
    return TestClient(create_app("팀비번1234", tmp_path / "data", None))


def test_remote_flow(tmp_path):
    c = make(tmp_path)
    room = c.post("/api/remote", headers=H).json()
    code, token = room["code"], room["token"]
    assert len(code) == 6 and code.isdigit()
    # 아직 상태 없음
    assert c.get(f"/api/remote/{code}/state").json()["state"] is None
    # PC가 상태 올림 → 폰이 읽음
    assert c.put(f"/api/remote/{code}/state?token={token}", json={"title": "곡", "playing": False}).json()["ok"]
    assert c.get(f"/api/remote/{code}/state").json()["state"]["title"] == "곡"
    # 폰 명령 → PC가 받음
    assert c.post(f"/api/remote/{code}/cmd", json={"cmd": {"c": "toggle"}}).json()["ok"]
    assert c.post(f"/api/remote/{code}/cmd", json={"cmd": {"c": "section", "i": 2}}).json()["ok"]
    got = c.get(f"/api/remote/{code}/commands?token={token}&after=0&wait=0").json()
    assert [x["cmd"]["c"] for x in got["cmds"]] == ["toggle", "section"] and got["last"] == 2
    assert c.get(f"/api/remote/{code}/commands?token={token}&after=2&wait=0").json()["cmds"] == []
    # 잘못된 명령·토큰
    assert c.post(f"/api/remote/{code}/cmd", json={"cmd": {"c": "rm -rf"}}).status_code == 400
    assert c.get(f"/api/remote/{code}/commands?token=bad&wait=0").status_code == 404
    # 닫으면 폰도 못 씀
    assert c.delete(f"/api/remote/{code}?token={token}").json()["ok"]
    assert c.post(f"/api/remote/{code}/cmd", json={"cmd": {"c": "toggle"}}).status_code == 404


def test_long_poll_wakes_on_command(tmp_path):
    c = make(tmp_path)
    room = c.post("/api/remote", headers=H).json()
    code, token = room["code"], room["token"]

    def later():
        time.sleep(0.3)
        c.post(f"/api/remote/{code}/cmd", json={"cmd": {"c": "nudge", "sec": 5}})

    threading.Thread(target=later).start()
    t0 = time.time()
    got = c.get(f"/api/remote/{code}/commands?token={token}&after=0&wait=5").json()
    assert got["cmds"][0]["cmd"] == {"c": "nudge", "sec": 5}
    assert time.time() - t0 < 3


def test_wrong_codes_are_rate_limited(tmp_path):
    c = make(tmp_path)
    room = c.post("/api/remote", headers=H).json()
    wrong = "000000" if room["code"] != "000000" else "111111"
    codes = [c.get(f"/api/remote/{wrong}/state").status_code for _ in range(25)]
    assert codes[0] == 404 and codes[-1] == 429
