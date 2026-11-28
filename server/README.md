# MirrorStep 분석 서버 (팀원 Windows GPU PC용)

팀원 중 한 명의 NVIDIA 그래픽카드 PC에서 켜 두면, 팀원 모두가 같은 와이파이에서 영상을 보내 **가장 정확하게** 분석할 수 있어요.
앱의 "이 기기" 분석보다 정확하고, **박자(BPM)와 파트 후보**도 찾아줘요.

| | 이 기기 분석 | 팀 분석 서버 |
|---|---|---|
| 사람 찾기 | MediaPipe (가벼움) | YOLO11 포즈 모델 |
| 추적 | 앱 자체 추적기 | BoT-SORT (재식별·카메라 움직임 보정) + 같은 묶기 단계 |
| 박자 | 직접 입력 | 자동 (librosa) |
| 파트 | 직접 입력 | 자동 후보 (앞·가운데에 있는 멤버 기준, 고쳐 써야 함) |
| 3분 영상 | 수 분 (기기 성능에 따라) | GPU 기준 1~3분 예상 (확인 전) |

## 준비물

- Windows 10/11 PC, NVIDIA 그래픽카드 (GTX 1660 이상 권장, VRAM 6GB 이상이면 큰 모델 사용)
- 인터넷 (처음 설치 때 약 3~4GB 내려받음)
- 팀원 기기와 **같은 와이파이**

## 설치 (처음 한 번)

1. GitHub의 **Actions → "Windows 앱 빌드"** 최신 실행에서 `MirrorStep-Server` 를 내려받아 압축을 풀어요.
   (저장소를 직접 받았다면 `npm install && npm run build` 로 `dist` 폴더를 먼저 만들어야 해요.)
2. `server` 폴더의 **`install.bat`** 을 더블클릭해요.
   - Python 3.12가 없으면 설치 방법을 알려줘요. 설치 후 다시 실행하세요.
   - NVIDIA GPU를 찾으면 CUDA판 PyTorch를, 없으면 CPU판을 설치해요.
   - 마지막에 `GPU 사용: True` 가 나오면 성공이에요.

## 켜기

1. **`start-server.bat`** 을 더블클릭해요.
2. 처음 한 번 **팀 비밀번호**를 정해요 (4자 이상, 한글 가능). `config.txt` 에 저장돼요.
3. 처음 켤 때 "Windows 보안 경고"가 뜨면 **개인 네트워크**에 체크하고 **허용**을 눌러요.
4. 창에 나온 주소 (예: `http://192.168.0.12:8000`)를 팀원에게 알려줘요.

창을 닫으면 서버가 꺼져요. 연습 중에는 켜 두세요.

## 앱에서 쓰기

- **폰·태블릿**: 브라우저로 위 주소를 열면 앱이 바로 열려요. 멤버·파트 화면 → "팀 분석 서버" → 비밀번호 입력 → 연결 확인 → 사람 찾기.
- **Windows 앱**: 같은 화면에서 서버 주소와 비밀번호를 넣어요.
- 웹 링크(claude.ai) 버전은 보안 정책 때문에 분석 서버에 연결할 수 없어요.

## 개인정보·저작권

- 올린 영상은 분석이 끝나면 서버에서 **바로 지워요**. 사람 위치 같은 숫자 결과만 `data/results` 에 남아요 (같은 영상을 다시 분석하지 않으려고).
- 팀 비밀번호가 없으면 아무 작업도 할 수 없어요. 인터넷(공유기 밖)에 이 포트를 열지 마세요.
- 결과를 지우려면 `data` 폴더를 지우면 돼요.

## 문제 해결

| 증상 | 해결 |
|---|---|
| 앱에서 "연결할 수 없어요" | 서버 창이 켜져 있는지, 같은 와이파이인지, 주소에 `:8000` 이 있는지 확인. 방화벽 허용을 놓쳤다면 Windows 설정 → 방화벽 → 앱 허용에서 python 을 "개인"으로 허용 |
| `GPU 사용: False` | NVIDIA 드라이버 최신으로 업데이트 후 `install.bat` 다시 실행 |
| 분석 중 메모리 부족(CUDA out of memory) | `start_windows.ps1` 의 모델을 `yolo11s-pose.pt` 로 바꾸기 |
| https 주소의 앱에서 연결 안 됨 | 브라우저 보안상 https 화면은 http 서버에 못 붙어요. 서버 주소를 직접 열어서 쓰세요 |

## 개발자용

```bash
cd server
python -m venv .venv && .venv/bin/pip install torch -r requirements.txt pytest httpx
.venv/bin/python -m pytest            # 테스트 (묶기 단계가 앱과 같은 결과인지 포함)
.venv/bin/python -m mirrorstep_server --password 팀비번 --static ../dist
```

API: `GET /api/health`, `POST /api/jobs` (video, expectedMembers, stageCorners), `GET /api/jobs/{id}`, `GET /api/jobs/{id}/result`, `DELETE /api/jobs/{id}`.
모든 작업 요청은 `X-Team-Password` 헤더(URL 인코딩)가 필요해요.
