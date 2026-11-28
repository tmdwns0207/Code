# MirrorStep 분석 서버 켜기 (Windows)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here
function Say($msg, $color = 'White') { Write-Host $msg -ForegroundColor $color }

$vpy = Join-Path $here ".venv\Scripts\python.exe"
if (-not (Test-Path $vpy)) { Say "먼저 'install.bat'을 실행하세요." Red; Read-Host; exit 1 }

# 팀 비밀번호: 처음 한 번 정하면 config.txt 에 저장 (이 PC에만)
$cfg = Join-Path $here "config.txt"
if (-not (Test-Path $cfg)) {
  do { $pw = Read-Host "팀 비밀번호를 정하세요 (4자 이상, 팀원들이 앱에 넣을 값)" } while ($pw.Length -lt 4)
  Set-Content -Path $cfg -Value $pw -Encoding UTF8
}
$env:MIRRORSTEP_PASSWORD = (Get-Content $cfg -Encoding UTF8 -Raw).Trim()

# GPU 메모리가 작으면(6GB 미만) 가벼운 모델
$model = 'yolo11m-pose.pt'
try {
  $mem = [int](& nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>$null | Select-Object -First 1)
  if ($mem -gt 0 -and $mem -lt 6000) { $model = 'yolo11s-pose.pt' }
} catch {}

# 방화벽: 관리자 권한이면 8000번 포트를 사설 네트워크에 연다
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($admin) {
  if (-not (Get-NetFirewallRule -DisplayName 'MirrorStep 분석 서버' -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName 'MirrorStep 분석 서버' -Direction Inbound -Protocol TCP -LocalPort 8000 -Action Allow -Profile Private | Out-Null
    Say "방화벽에서 8000번 포트를 열었어요 (사설 네트워크만)." Green
  }
} else {
  Say "처음 켤 때 'Windows 보안 경고'가 뜨면 '개인 네트워크'에 체크하고 [허용]을 누르세요." Yellow
}

$static = Join-Path (Split-Path -Parent $here) "dist"
Push-Location (Join-Path $here "models")
& $vpy -m mirrorstep_server --port 8000 --model $model --static $static --data (Join-Path $here "data")
Pop-Location
Read-Host "서버가 꺼졌어요. 엔터를 누르면 닫혀요"
