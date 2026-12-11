param(
  [string]$Server = 'ubm-vps',
  [string]$VoiceId = 'vi-adam'
)
$ErrorActionPreference = 'Stop'

Write-Host ''
Write-Host '=== THEM KHOA SAYDIVOICE CHO VPS ===' -ForegroundColor Cyan
Write-Host 'Dan khoa API SaydiVoice (bat dau bang sv_live_...) roi nhan Enter.'
Write-Host 'Khoa se duoc an khi go, khong hien ra man hinh.' -ForegroundColor DarkGray
Write-Host ''

$secure = Read-Host -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
  $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}
$key = ([string]$key).Trim()

if (-not $key) {
  Write-Host 'Ban chua nhap khoa. Da huy.' -ForegroundColor Red
  exit 1
}
if ($key -notmatch '^sv_[A-Za-z0-9_\-]+$') {
  Write-Host 'Khoa khong dung dinh dang (phai bat dau bang sv_...). Da huy.' -ForegroundColor Red
  exit 1
}
if ($VoiceId -notmatch '^[A-Za-z0-9_\-]+$') {
  Write-Host 'Ma giong khong hop le. Da huy.' -ForegroundColor Red
  exit 1
}

$template = @'
set -e
cd /ubm-vps
echo "==> Ghi khoa vao apps/backend/.env..."
touch apps/backend/.env
sed -i '/^SAYDI_API_KEY=/d' apps/backend/.env
sed -i '/^SAYDI_VOICE_ID=/d' apps/backend/.env
printf 'SAYDI_API_KEY=%s\n' '__KEY__' >> apps/backend/.env
printf 'SAYDI_VOICE_ID=%s\n' '__VOICE__' >> apps/backend/.env
echo "==> Khoi dong lai backend..."
docker compose up -d --force-recreate backend
sleep 6
echo "==> Kiem tra:"
docker compose exec -T backend sh -lc 'test -n "$SAYDI_API_KEY" && echo KEY_OK || echo KEY_MISSING'
'@

$remote = $template.Replace('__KEY__', $key).Replace('__VOICE__', $VoiceId)
$temp = Join-Path $env:TEMP ('ubm-saydi-key-' + [Guid]::NewGuid().ToString('N') + '.sh')
[IO.File]::WriteAllText($temp, ($remote -replace "`r`n", "`n"), (New-Object System.Text.UTF8Encoding($false)))

try {
  Write-Host ''
  Write-Host '==> Dang cap nhat VPS...' -ForegroundColor Yellow
  cmd /c "ssh -o BatchMode=yes -o ConnectTimeout=15 $Server bash -s < `"$temp`" 2>&1"
  $code = $LASTEXITCODE
  Write-Host ''
  if ($code -eq 0) {
    Write-Host 'XONG! Khoa da duoc them va backend da khoi dong lai.' -ForegroundColor Green
    Write-Host 'Mo Admin -> Trung tam thong bao -> Soan ban tin moi, nho nhan Ctrl+F5 truoc.' -ForegroundColor Green
  } else {
    Write-Host "Co loi (ma $code). Xem thong bao phia tren." -ForegroundColor Red
  }
} finally {
  Remove-Item $temp -Force -ErrorAction SilentlyContinue
}

Write-Host ''
Read-Host 'Nhan Enter de dong cua so'
