[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$PreviousInstaller,

  [Parameter(Mandatory = $true)]
  [string]$CandidateInstaller
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -Path $PreviousInstaller -PathType Leaf)) {
  throw "Previous release NSIS installer not found: $PreviousInstaller"
}
if (-not (Test-Path -Path $CandidateInstaller -PathType Leaf)) {
  throw "Candidate NSIS installer not found: $CandidateInstaller"
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$stateHelper = Join-Path $scriptDir 'desktop-smoke-state.mjs'
$appId = 'app.learnvault.desktop'
$installDir = Join-Path $env:LOCALAPPDATA 'LearnVault'
$appDataDir = Join-Path $env:APPDATA $appId
$dbPath = Join-Path $appDataDir 'learnvault.sqlite'
$configPath = Join-Path $appDataDir 'library.json'
$smokeDir = Join-Path ([System.IO.Path]::GetTempPath()) ("learnvault-desktop-smoke-" + [System.Guid]::NewGuid().ToString('N'))
$courseDir = Join-Path $smokeDir 'synthetic-course'
$lessonFile = Join-Path $courseDir '01-intro.mp4'

function Find-DesktopExecutable {
  if (-not (Test-Path -Path $installDir -PathType Container)) {
    throw "Install directory not found after NSIS setup: $installDir"
  }
  $exes = @(Get-ChildItem -Path $installDir -Filter '*.exe' -File | Where-Object { $_.Name -ine 'uninstall.exe' })
  if ($exes.Count -ne 1) {
    $names = ($exes | ForEach-Object { $_.Name }) -join ', '
    throw "Expected exactly one desktop executable in $installDir, found $($exes.Count): $names"
  }
  return $exes[0].FullName
}

function Invoke-SilentInstaller {
  param(
    [Parameter(Mandatory = $true)][string]$InstallerPath,
    [Parameter(Mandatory = $true)][string]$Label
  )
  Write-Host "Installing $Label silently: $InstallerPath"
  $proc = Start-Process -FilePath $InstallerPath -ArgumentList '/S' -Wait -PassThru
  if ($proc.ExitCode -ne 0) {
    throw "$Label installer exited with code $($proc.ExitCode)"
  }
}

function Start-AndStopDesktop {
  param(
    [Parameter(Mandatory = $true)][string]$Executable,
    [Parameter(Mandatory = $true)][string]$Label,
    [int]$RunSeconds = 20,
    [switch]$RequireDatabase
  )
  Write-Host "Launching ${Label}: $Executable"
  $proc = Start-Process -FilePath $Executable -PassThru
  try {
    $deadline = (Get-Date).AddSeconds($RunSeconds)
    while ((Get-Date) -lt $deadline) {
      if ($proc.HasExited) {
        throw "$Label exited prematurely with code $($proc.ExitCode)"
      }
      Start-Sleep -Seconds 1
    }
    if ($RequireDatabase -and -not (Test-Path -Path $dbPath -PathType Leaf)) {
      throw "$Label did not create database at $dbPath within ${RunSeconds}s"
    }
  } finally {
    if (-not $proc.HasExited) {
      Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
      $proc.WaitForExit(10000) | Out-Null
    }
  }
}

try {
  New-Item -ItemType Directory -Path $courseDir -Force | Out-Null
  Set-Content -Path $lessonFile -Value 'synthetic desktop smoke lesson' -Encoding UTF8

  if (Test-Path -Path $appDataDir) {
    Remove-Item -Path $appDataDir -Recurse -Force
  }

  Invoke-SilentInstaller -InstallerPath $PreviousInstaller -Label 'previous release'
  $prevExe = Find-DesktopExecutable
  Start-AndStopDesktop -Executable $prevExe -Label 'previous release desktop' -RunSeconds 20 -RequireDatabase

  $noteText = 'Smoke test note kept across Windows NSIS upgrade'
  $seedRaw = & node $stateHelper seed `
    --db $dbPath `
    --config $configPath `
    --course-path $courseDir `
    --lesson-rel '01-intro.mp4' `
    --position 123 `
    --note $noteText
  if ($LASTEXITCODE -ne 0) {
    throw "Seeding smoke test state failed with exit code $LASTEXITCODE"
  }
  Write-Host "Seeded state: $seedRaw"
  $seed = $seedRaw | ConvertFrom-Json

  Invoke-SilentInstaller -InstallerPath $CandidateInstaller -Label 'candidate release'
  $candidateExe = Find-DesktopExecutable
  Start-AndStopDesktop -Executable $candidateExe -Label 'candidate desktop' -RunSeconds 20 -RequireDatabase

  $verifyRaw = & node $stateHelper verify `
    --db $dbPath `
    --config $configPath `
    --course-path $courseDir `
    --lesson-rel '01-intro.mp4' `
    --lesson-sha256 $seed.lessonSha256 `
    --position 123 `
    --note $noteText `
    --min-schema $seed.schemaVersion
  if ($LASTEXITCODE -ne 0) {
    throw "Verifying smoke test state after upgrade failed with exit code $LASTEXITCODE"
  }
  Write-Host "Verified state: $verifyRaw"

  Write-Host 'DESKTOP_WINDOWS_SMOKE_OK'
} finally {
  if (Test-Path -Path $smokeDir) {
    Remove-Item -Path $smokeDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
