"""폰 리모컨 중계.

연습 화면(PC)이 방을 만들면 6자리 코드가 나온다. 폰은 그 코드로 명령을 보내고 상태를 읽는다.
- PC: 팀 비밀번호로 방 만들기 → 받은 token으로 명령 받기(길게 기다리기)·상태 올리기·닫기
- 폰: 코드만으로 명령 보내기·상태 읽기 (팀 비밀번호를 폰마다 넣지 않게)
코드를 마구 넣어 보는 것을 막으려고 틀린 코드가 잦은 주소는 잠시 막는다.
방은 메모리에만 있고, PC가 10분 동안 찾지 않으면 사라진다.
"""

from __future__ import annotations

import asyncio
import secrets
import time
from dataclasses import dataclass, field
from typing import Any

IDLE_SEC = 600
MAX_ROOMS = 50
MAX_QUEUE = 200


@dataclass
class Room:
    code: str
    token: str
    cmds: list[tuple[int, Any]] = field(default_factory=list)
    last: int = 0
    state: Any = None
    host_seen: float = field(default_factory=time.time)
    event: asyncio.Event | None = None
    loop: asyncio.AbstractEventLoop | None = None


class Remote:
    def __init__(self) -> None:
        self.rooms: dict[str, Room] = {}
        self.fails: dict[str, list[float]] = {}

    def _sweep(self) -> None:
        now = time.time()
        for code in [c for c, r in self.rooms.items() if now - r.host_seen > IDLE_SEC]:
            self.rooms.pop(code, None)

    def create(self) -> Room:
        self._sweep()
        if len(self.rooms) >= MAX_ROOMS:
            oldest = min(self.rooms.values(), key=lambda r: r.host_seen)
            self.rooms.pop(oldest.code, None)
        while True:
            code = f"{secrets.randbelow(1_000_000):06d}"
            if code not in self.rooms:
                break
        room = Room(code=code, token=secrets.token_urlsafe(18))
        self.rooms[code] = room
        return room

    def blocked(self, ip: str) -> bool:
        now = time.time()
        recent = [t for t in self.fails.get(ip, []) if now - t < 60]
        self.fails[ip] = recent
        return len(recent) >= 20

    def find(self, code: str, ip: str) -> Room | None:
        self._sweep()
        room = self.rooms.get(code)
        if not room:
            self.fails.setdefault(ip, []).append(time.time())
        return room

    def host(self, code: str, token: str) -> Room | None:
        room = self.rooms.get(code)
        if not room or not secrets.compare_digest(room.token, token):
            return None
        room.host_seen = time.time()
        return room

    @staticmethod
    def push(room: Room, cmd: Any) -> None:
        room.last += 1
        room.cmds.append((room.last, cmd))
        del room.cmds[:-MAX_QUEUE]
        # 명령은 다른 스레드(동기 요청 처리)에서 올 수 있어, 기다리는 쪽 루프에서 깨운다
        ev, loop = room.event, room.loop
        if ev and loop and not loop.is_closed():
            loop.call_soon_threadsafe(ev.set)

    @staticmethod
    async def wait(room: Room, after: int, timeout: float) -> list[tuple[int, Any]]:
        if not any(n > after for n, _ in room.cmds):
            ev = asyncio.Event()
            room.event, room.loop = ev, asyncio.get_running_loop()
            if any(n > after for n, _ in room.cmds):
                ev.set()
            try:
                await asyncio.wait_for(ev.wait(), timeout)
            except asyncio.TimeoutError:
                pass
        return [(n, c) for n, c in room.cmds if n > after]
