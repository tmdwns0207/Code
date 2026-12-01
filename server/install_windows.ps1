# MirrorStep 팀 서버 설치 (Windows, 처음 한 번)
# 1) Python 확인  2) 가상환경 만들기  3) 필요한 것 설치
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here

function Say($msg, $color = 'White') { Write-Host $msg -ForegroundColor $color }

Say "`n=== MirrorStep 팀 서버 설치 ===`n" Cyan

# 1) Python
$py = $null
foreach ($v in @('3.13', '3.12', '3.11', '3.10')) {
  try { & py "-$v" --version *> $null; if ($LASTEXITCODE -eq 0) { $py = @('py', "-$v"); break } } catch {}
}
if (-not $py) {
  Say "Python 3.10 이상이 필요해요." Yellow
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

# 3) 필요한 것 설치 (작아서 금방 끝나요. GPU·AI 모델은 필요 없어요)
Say "팀 서버 설치 중..."
& $vpy -m pip install -r requirements.txt
if ($LASTEXITCODE -ne 0) { Say "설치 실패. 인터넷 연결을 확인하고 다시 실행하세요." Red; Read-Host; exit 1 }

Say "`n설치 끝! 이제 'start-server.bat'을 더블클릭하세요.`n" Green
Read-Host "엔터를 누르면 닫혀요"
