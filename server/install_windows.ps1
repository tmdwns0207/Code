# MirrorStep 분석 서버 설치 (Windows, 처음 한 번)
# 1) Python 3.12 확인  2) 가상환경 만들기  3) PyTorch(GPU면 CUDA판) 설치  4) 나머지 설치  5) 모델 미리 받기
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here

function Say($msg, $color = 'White') { Write-Host $msg -ForegroundColor $color }

Say "`n=== MirrorStep 분석 서버 설치 ===`n" Cyan

# 1) Python
$py = $null
foreach ($v in @('3.12', '3.11', '3.10')) {
  try { & py "-$v" --version *> $null; if ($LASTEXITCODE -eq 0) { $py = @('py', "-$v"); break } } catch {}
}
if (-not $py) {
  Say "Python 3.10~3.12가 필요해요." Yellow
  Say "아래 명령을 '명령 프롬프트'에 붙여 넣어 설치한 뒤, 이 파일을 다시 실행하세요:" Yellow
  Say "  winget install -e --id Python.Python.3.12" White
  Say "(또는 https://www.python.org/downloads/ 에서 3.12 설치, 'Add python.exe to PATH' 체크)" Gray
  Read-Host "`n엔터를 누르면 닫혀요"
  exit 1
}
Say ("Python: " + (& $py[0] $py[1] --version)) Green

# 2) 가상환경
if (-not (Test-Path ".venv\Scripts\python.exe")) {
  Say "가상환경 만드는 중..."
  & $py[0] $py[1] -m venv .venv
}
$vpy = Join-Path $here ".venv\Scripts\python.exe"
& $vpy -m pip install --upgrade pip --quiet

# 3) PyTorch: NVIDIA GPU가 있으면 CUDA판
$gpu = $null
try { $gpu = (& nvidia-smi --query-gpu=name --format=csv,noheader 2>$null | Select-Object -First 1) } catch {}
if ($gpu) {
  Say "NVIDIA GPU: $gpu" Green
  # RTX 50 시리즈는 CUDA 12.8 이상 필요
  $cuda = if ($gpu -match 'RTX 50') { 'cu128' } else { 'cu126' }
  Say "PyTorch (CUDA $cuda) 설치 중... 2~3GB라 시간이 걸려요."
  & $vpy -m pip install torch torchvision --index-url "https://download.pytorch.org/whl/$cuda"
} else {
  Say "NVIDIA GPU를 찾지 못했어요. CPU판으로 설치해요 (분석이 많이 느려요)." Yellow
  & $vpy -m pip install torch torchvision --index-url "https://download.pytorch.org/whl/cpu"
}
if ($LASTEXITCODE -ne 0) { Say "PyTorch 설치 실패. 인터넷 연결을 확인하고 다시 실행하세요." Red; Read-Host; exit 1 }

# 4) 나머지
Say "분석 도구 설치 중..."
& $vpy -m pip install -r requirements.txt
if ($LASTEXITCODE -ne 0) { Say "설치 실패. 위 오류를 확인하세요." Red; Read-Host; exit 1 }

# 5) 모델 미리 받기 (첫 분석이 바로 시작되게)
Say "사람 검출·포즈 모델 받는 중..."
Push-Location (Join-Path $here "models")
& $vpy -c "from ultralytics import YOLO; YOLO('yolo11m-pose.pt'); YOLO('yolo11s-pose.pt'); print('ok')"
Pop-Location

& $vpy -c "import torch; print('GPU 사용:', torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else '')"

Say "`n설치 끝! 이제 'start-server.bat'을 더블클릭하세요.`n" Green
Read-Host "엔터를 누르면 닫혀요"
