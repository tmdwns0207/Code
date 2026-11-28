"""실행: python -m mirrorstep_server --password 팀비밀번호 [--port 8000]"""

from __future__ import annotations

import argparse
import logging
import os
import socket
from pathlib import Path


def lan_addresses() -> list[str]:
    ips: set[str] = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))  # 실제로 보내지 않음, 바깥으로 나가는 인터페이스 주소만 확인
        ips.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.add(str(info[4][0]))
    except OSError:
        pass
    return sorted(ip for ip in ips if not ip.startswith("127."))


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    p = argparse.ArgumentParser(description="MirrorStep 분석 서버")
    p.add_argument("--password", default=os.environ.get("MIRRORSTEP_PASSWORD"), help="팀 비밀번호 (앱에 같은 값을 넣는다)")
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--host", default="0.0.0.0", help="0.0.0.0 = 같은 와이파이의 다른 기기에서도 접속")
    p.add_argument("--data", default=str(root / "data"), help="분석 결과 저장 폴더")
    p.add_argument("--static", default=str(root.parent / "dist"), help="앱 화면 폴더 (npm run build 결과)")
    p.add_argument("--model", default="yolo11m-pose.pt", help="YOLO 포즈 모델 (GPU가 약하면 yolo11s-pose.pt)")
    p.add_argument("--device", default=None, help="예: 0 (첫 번째 GPU), cpu")
    a = p.parse_args()
    if not a.password:
        p.error("--password 로 팀 비밀번호를 정해주세요 (4자 이상).")

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    import uvicorn

    from .main import create_app, gpu_name

    static = Path(a.static)
    app = create_app(a.password, Path(a.data), static if static.exists() else None, default_model=a.model, device=a.device)
    gpu = gpu_name()
    print()
    print("  MirrorStep 분석 서버")
    print(f"  GPU: {gpu or '없음 (CPU로 분석, 느림)'}")
    print(f"  모델: {a.model}")
    for ip in lan_addresses() or ["<이 PC의 IP>"]:
        print(f"  앱에 넣을 서버 주소: http://{ip}:{a.port}")
    if static.exists():
        print("  폰·태블릿은 위 주소를 브라우저로 열면 앱이 바로 열려요.")
    print()
    uvicorn.run(app, host=a.host, port=a.port, log_level="warning")


if __name__ == "__main__":
    main()
