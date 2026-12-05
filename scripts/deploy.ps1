<#
.SYNOPSIS
  Eclipse Drama: tek komutla test -> commit -> push -> sunucuya dagit -> iOS build baslat.

.EXAMPLE
  .\scripts\deploy.ps1 -Message "Ana renk maviye cevrildi"
  .\scripts\deploy.ps1 -DryRun            # hicbir sey yapmadan ne yapacagini yazar
  .\scripts\deploy.ps1 -ServerOnly        # sadece sunucuyu guncelle (iOS build alma)
  .\scripts\deploy.ps1 -Quick             # degisen backend'i dagit, GitHub push ve iOS build atlanir
  .\scripts\deploy.ps1 -IosOnly           # sadece Codemagic iOS build'i baslat
  .\scripts\deploy.ps1 -RunTests          # testleri de calistir (varsayilan: testler calismaz)

.NOTES
  - Sifre/token yazilmaz. Codemagic icin ortam degiskeni:  $env:CODEMAGIC_TOKEN
    (kalici: setx CODEMAGIC_TOKEN "token"  -> yeni PowerShell penceresi ac)
  - Sunucuya GITHUB'a commit edilmis kod gider (git archive), calisma klasorundeki yarim dosyalar gitmez.
  - iOS build ancak app/ icinde (veya codemagic.yaml'da) degisiklik varsa baslar.
#>
[CmdletBinding()]
param(
  [string]$Message,
  [switch]$ServerOnly,
  [switch]$IosOnly,
  [switch]$Quick,
  [switch]$RunTests,     # testleri de calistir (varsayilan: calistirma, hizli dagitim)
  [switch]$SkipTests,    # eski uyumluluk icin duruyor, artik bir sey yapmaz
  [switch]$NoPush,
  [switch]$Yes,
  [switch]$DryRun,
  [switch]$NoPause
)

# ---------------------------------------------------------------- AYARLAR (gerekirse degistir)
$SshHost         = 'oracle-lab'                       # ~/.ssh/config icindeki takma ad
$RemoteDir       = '~/eclipse-drama'
$ServerHealth    = 'http://localhost:18095/health'    # sunucunun kendi icinden bakilir
$WorkerTask      = 'EclipseDramaSeriesWorker'
$CodemagicAppId  = '6b1110d89e9199bcfae3e053'
$CodemagicFlow   = 'ios-testflight-internal'          # codemagic.yaml icindeki workflow adi
$Flutter         = if ($env:FLUTTER_BIN) { $env:FLUTTER_BIN } else { 'C:\dev\flutter\bin\flutter.bat' }

# Commit'e girecek klasorler/dosyalar (baska hicbir sey otomatik eklenmez)
$IncludePaths = @('app', 'backend', 'codemagic.yaml', 'scripts', '.gitignore')

# Otomatik commit'e ve sunucuya GIRMEYEN dosyalar. Baska bir oturum/kisi bunlarin uzerinde calisiyor,
# yarim hallerinin yanlislikla yayinlanmasini onler. Kendi dosyalarini bilincli olarak elle commit'le.
$ExcludePaths = @(
  'backend/test/series.test.mjs', 'backend/test/series-worker.test.mjs'
)
# Sunucuya hic gitmeyecek (git'te olsa bile) klasorler
$ServerNever = @('backend/eval', 'backend/test', 'backend/tools')
# ---------------------------------------------------------------------------------------------

# --- Hata yakalama: pencere ASLA hemen kapanmaz, her sey scripts\deploy.log dosyasina da yazilir ---
$LogFile = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'deploy.log'
try { Start-Transcript -Path $LogFile -Force | Out-Null } catch { }
trap {
  Write-Host ""
  Write-Host "[HATA] $($_.Exception.Message)" -ForegroundColor Red
  if ($_.InvocationInfo) { Write-Host ("   satir " + $_.InvocationInfo.ScriptLineNumber + ": " + $_.InvocationInfo.Line.Trim()) -ForegroundColor DarkRed }
  Write-Host "   Ayrintili kayit: $LogFile" -ForegroundColor Yellow
  try { Stop-Transcript | Out-Null } catch { }
  if (-not $NoPause) { [void](Read-Host "Kapatmak icin Enter'a bas") }
  exit 1
}
$ErrorActionPreference = 'Stop'
$Repo = Split-Path -Parent $PSScriptRoot
Set-Location $Repo
$Marker = Join-Path $PSScriptRoot '.last-deploy'
$ServerMarker = "$Marker-server"
if ($Quick) {
  if ($IosOnly) { throw '-Quick ve -IosOnly birlikte kullanilamaz.' }
  $NoPush = $true
  $IncludePaths = @('backend', 'scripts', '.gitignore')
}

function Step($t)  { Write-Host "`n=== $t" -ForegroundColor Cyan }
function Ok($t)    { Write-Host "  [OK] $t" -ForegroundColor Green }
function Warn($t)  { Write-Host "  [!] $t" -ForegroundColor Yellow }
function PauseEnd { if (-not $NoPause) { Write-Host ""; [void](Read-Host "Kapatmak icin Enter'a bas") } }
function Fail($t)  { Write-Host "  [HATA] $t" -ForegroundColor Red; PauseEnd; exit 1 }
function Run([string]$what, [scriptblock]$cmd) {
  if ($DryRun) { Write-Host "  [dry-run] $what" -ForegroundColor DarkGray; return }
  & $cmd
  if ($LASTEXITCODE -ne 0) { Fail "$what basarisiz (cikis kodu $LASTEXITCODE)" }
}
function GitC { & git.exe @args }

function RestartSeriesWorker {
  Step 'Windows dizi isleyicisi'
  if ($DryRun) {
    Write-Host "  [dry-run] $WorkerTask yeniden baslatilir ve sunucu baglantisi kontrol edilir"
    return
  }
  $task = Get-ScheduledTask -TaskName $WorkerTask -TaskPath '\' -ErrorAction Stop
  $log = Join-Path $Repo 'backend/series-worker.log'
  $restartAt = (Get-Date).ToUniversalTime()
  if ($task.State -eq 'Running') {
    Stop-ScheduledTask -InputObject $task
    $deadline = (Get-Date).AddSeconds(15)
    do {
      Start-Sleep -Milliseconds 300
      $task = Get-ScheduledTask -TaskName $WorkerTask -TaskPath '\'
    } while ($task.State -eq 'Running' -and (Get-Date) -lt $deadline)
    if ($task.State -eq 'Running') { Fail "$WorkerTask zamaninda durmadi." }
  }
  Start-ScheduledTask -InputObject $task
  $deadline = (Get-Date).AddSeconds(30)
  do {
    Start-Sleep -Seconds 1
    if (Test-Path -LiteralPath $log) {
      $lines = Get-Content -LiteralPath $log -Encoding UTF8 -Tail 30
      foreach ($line in $lines) {
        if ($line -match '^(\S+) Sunucu ba.+do.ruland.\.$' -and
            ([DateTimeOffset]::Parse($Matches[1])).UtcDateTime -ge $restartAt) {
          Ok 'Windows isleyicisi sunucuya baglandi.'
          return
        }
      }
    }
  } while ((Get-Date) -lt $deadline)
  Fail "$WorkerTask yeniden baslatildi fakat sunucu baglantisi dogrulanamadi. Kayit: $log"
}

# ---------------------------------------------------------------- 0. Kontroller
Step 'Kontroller'
foreach ($tool in 'git', 'ssh', 'scp', 'node') { if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { Fail "$tool bulunamadi (PATH'te olmali)" } }
if (-not (Test-Path $Flutter)) { Warn "Flutter bulunamadi ($Flutter). iOS testleri atlanacak; FLUTTER_BIN ortam degiskeniyle yolu ver." }
$branch = (GitC rev-parse --abbrev-ref HEAD).Trim()
Ok "Klasor: $Repo   Dal: $branch"
if ($branch -ne 'main') { Warn "main disinda bir daldasin ($branch). Codemagic bu dali derler; sunucuya bu dalin kodu gider." }

# ---------------------------------------------------------------- 1. Neler degisti?
Step 'Degisen dosyalar'
$pathspec = @($IncludePaths) + ($ExcludePaths | ForEach-Object { ":(exclude)$_" })
$status = GitC status --short -- @pathspec
$skipped = GitC status --short -- @($ExcludePaths)
if ($status) { $status | ForEach-Object { Write-Host "   $_" } } else { Write-Host '   (commit edilecek yeni degisiklik yok)' }
if ($skipped) { Warn 'Su dosyalar bilerek ATLANDI (commit/sunucu disi liste):'; $skipped | ForEach-Object { Write-Host "   $_" -ForegroundColor DarkYellow } }

$lastDeployed = if (Test-Path $Marker) { (Get-Content $Marker -Raw).Trim() } else { $null }
$lastServer = if (Test-Path $ServerMarker) { (Get-Content $ServerMarker -Raw).Trim() } else { $lastDeployed }
$changedSince = if ($lastDeployed) { @(GitC diff --name-only "$lastDeployed..HEAD") } else { @() }
$serverChangedSince = if ($lastServer -eq $lastDeployed) { $changedSince }
  elseif ($lastServer) { @(GitC diff --name-only "$lastServer..HEAD") }
$changedWorking = @(GitC status --porcelain -- @pathspec | ForEach-Object { $_.Substring(3).Trim('"') })
$allChanged = @($changedSince) + $changedWorking
$serverChanged = @($serverChangedSince) + $changedWorking
$appChanged     = [bool]($allChanged -match '^(app/|codemagic\.yaml)') -or (-not $lastDeployed)
$backendChanged = [bool]($serverChanged -match '^backend/') -or (-not $lastServer)
$sttChanged     = [bool]($serverChanged -match '^backend/stt/') -or (-not $lastServer)
if ($Quick)      { $appChanged = $false }
if ($ServerOnly) { $appChanged = $false; $backendChanged = $true }
if ($IosOnly)    { $backendChanged = $false; $appChanged = $true }
Write-Host ("   iOS uygulamasi degisti : {0}`n   Sunucu degisti         : {1}" -f $appChanged, $backendChanged)

# ---------------------------------------------------------------- 2. Testler
if ($RunTests) {
  Step 'Testler'
  if ($backendChanged) {
    Push-Location (Join-Path $Repo 'backend')
    try { Run 'backend testleri (node --test)' { node --test --test-timeout=60000 test/ } } finally { Pop-Location }
    Ok 'backend testleri'
  }
  if ($appChanged -and (Test-Path $Flutter)) {
    Push-Location (Join-Path $Repo 'app')
    try {
      Run 'flutter analyze' { & $Flutter analyze --no-fatal-infos }
      Run 'flutter test'    { & $Flutter test }
    } finally { Pop-Location }
    Ok 'flutter analyze + test'
  }
}

# ---------------------------------------------------------------- 3. Commit
$staged = $false
if ($status) {
  Step 'Commit'
  if (-not $Message -and -not $Yes -and -not $DryRun) { $Message = Read-Host 'Commit mesaji (bos birakirsan otomatik yazilir)' }
  if (-not $Message) { $Message = "Update $(Get-Date -Format 'yyyy-MM-dd HH:mm') (deploy.ps1)" }
  if (-not $Yes -and -not $DryRun) {
    $a = Read-Host "Yukaridaki dosyalar su mesajla commit edilsin mi?  '$Message'  [E/h]"
    if ($a -match '^(h|n)') { Fail 'Iptal edildi.' }
  }
  $gn = (& git.exe config --get user.name); $ge = (& git.exe config --get user.email)
  if (-not $gn -or -not $ge) {
    Fail ("Git'te kimlik tanimli degil (commit atilamaz). Bir kere sunlari calistir:`n" +
          "     git config --global user.name  `"Adin Soyadin`"`n" +
          "     git config --global user.email `"epostan@ornek.com`"")
  }
  Run 'git add (yalnizca izinli yollar)' { GitC add -A -- @pathspec }
  Run 'git commit' { GitC commit -m $Message }
  $staged = $true
}

# ---------------------------------------------------------------- 4. Push
if (-not $NoPush) {
  Step 'GitHub push'
  Run "git push origin $branch" { GitC push origin $branch }
  Ok 'push'
} else { Warn 'Push atlandi (-NoPush)' }

$head = (GitC rev-parse HEAD).Trim()

# ---------------------------------------------------------------- 5. Sunucu
if ($backendChanged) {
  Step "Sunucu ($SshHost)"
  $tar = Join-Path $env:TEMP "eclipse-deploy-$([guid]::NewGuid().ToString('N').Substring(0,8)).tar"
  $exclude = ($ExcludePaths + $ServerNever) | ForEach-Object { ":(exclude)$_" }
  Run 'git archive (commit edilmis backend)' { GitC archive --format=tar -o $tar HEAD -- backend @exclude }
  Run 'scp -> sunucu' { scp -q $tar "${SshHost}:/tmp/eclipse-deploy.tar" }
  $services = if ($sttChanged) { 'eclipse-drama eclipse-stt' } else { 'eclipse-drama' }
  $remote = "cd $RemoteDir && tar xf /tmp/eclipse-deploy.tar --strip-components=1 && rm -f /tmp/eclipse-deploy.tar && docker compose up -d --build $services"
  Run "docker compose up --build $services" { ssh $SshHost $remote }
  if (-not $DryRun) { Remove-Item $tar -ErrorAction SilentlyContinue }
  Warn 'Sunucu yeniden basladi: calisan bir altyazi/ice aktarma isi varsa kaldigi yerden devam eder.'

  Step 'Saglik kontrolu'
  if (-not $DryRun) {
    $healthScript = 'for n in $(seq 1 20); do curl -fs --max-time 2 {0} && exit 0; sleep 1; done; exit 1' -f $ServerHealth
    $h = ssh $SshHost $healthScript
    if ($h -match '"ok":\s*true') { Ok "Sunucu ayakta: $h" } else { Fail "Saglik kontrolu basarisiz: $h" }
  } else { Write-Host '  [dry-run] curl /health' -ForegroundColor DarkGray }
} else { Write-Host "`n(sunucuda degisiklik yok, atlandi)" -ForegroundColor DarkGray }

if ($backendChanged -and ($ServerOnly -or -not $lastServer -or
    ($serverChanged -match '^backend/(lib/(series|util)\.mjs|tools/(series-worker|fetchv-episode)\.mjs)$'))) {
  RestartSeriesWorker
}

# ---------------------------------------------------------------- 6. iOS (Codemagic)
if ($appChanged) {
  Step 'iOS build (Codemagic)'
  if ($NoPush) { Warn 'Push yapilmadi; Codemagic GitHub''daki kodu derler. Build atlandi.' }
  elseif (-not $env:CODEMAGIC_TOKEN) {
    Warn 'CODEMAGIC_TOKEN tanimli degil, build otomatik baslatilamadi.'
    Write-Host '   Elle baslat: https://codemagic.io/apps -> eclipse-drama -> Start new build'
    Write-Host '   Otomatik icin: Codemagic -> Teams -> Personal account -> Integrations -> Codemagic API -> token; sonra:  setx CODEMAGIC_TOKEN "TOKEN"'
  } elseif ($DryRun) { Write-Host '  [dry-run] POST https://api.codemagic.io/builds' -ForegroundColor DarkGray }
  else {
    $body = @{ appId = $CodemagicAppId; workflowId = $CodemagicFlow; branch = $branch } | ConvertTo-Json
    try {
      $r = Invoke-RestMethod -Method Post -Uri 'https://api.codemagic.io/builds' -ContentType 'application/json' `
             -Headers @{ 'x-auth-token' = $env:CODEMAGIC_TOKEN } -Body $body
      Ok "Build baslatildi. Izle: https://codemagic.io/app/$CodemagicAppId/build/$($r.buildId)"
      Write-Host '   Bitince (yaklasik 6-15 dk) TestFlight uygulamasinda Guncelle cikar.'
    } catch { Warn "Codemagic istegi basarisiz: $($_.Exception.Message)" }
  }
} else { Write-Host "`n(uygulamada degisiklik yok, iOS build atlandi)" -ForegroundColor DarkGray }

# ---------------------------------------------------------------- 7. Isaretle
if (-not $DryRun) {
  if ($backendChanged) { Set-Content -Path $ServerMarker -Value $head }
  if (-not ($Quick -or $ServerOnly)) { Set-Content -Path $Marker -Value $head }
}
Step 'Bitti'
Write-Host "  Son dagitilan commit: $($head.Substring(0,7))" -ForegroundColor Green
PauseEnd
try { Stop-Transcript | Out-Null } catch { }
