<#
.SYNOPSIS
  CoWork OS Standalone Auto-Updater & Delayed Startup Launcher.
.DESCRIPTION
  1. Optionally waits for Windows to finish booting (-StartupDelaySeconds).
  2. Checks origin/main for updates; if new commits exist, pulls (--rebase --autostash)
     and rebuilds electron, renderer, web, and cli bundles.
  3. Starts CoWork OS in production standalone mode (no Vite dev server required)
     with Web UI enabled (port 18789) and Ollama defaults merged if unconfigured.
  4. Launches the CoWork OS desktop widget if not already running.
#>
param(
  [int]$StartupDelaySeconds = 0,
  [switch]$SkipUpdate,
  [switch]$Restart,
  [switch]$NoWidget
)

$ErrorActionPreference = "Continue"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$LogDir = Join-Path $env:LOCALAPPDATA "CoWorkOS\logs"
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$LogFile = Join-Path $LogDir "standalone.log"

function Write-Log {
  param([string]$Message)
  $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
  $line = "[$ts] $Message"
  Add-Content -Path $LogFile -Value $line -Encoding UTF8
  Write-Output $line
}

function Test-TcpPort {
  param([string]$HostName = "127.0.0.1", [int]$Port = 18789)
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $iar = $client.BeginConnect($HostName, $Port, $null, $null)
    $ok = $iar.AsyncWaitHandle.WaitOne(800, $false)
    if ($ok -and $client.Connected) {
      $client.EndConnect($iar)
      $client.Close()
      return $true
    }
    $client.Close()
  } catch {}
  return $false
}

Set-Location $RepoRoot
Write-Log "=== CoWork OS Standalone Launcher starting (delay=${StartupDelaySeconds}s, restart=$Restart) ==="

if ($StartupDelaySeconds -gt 0) {
  Write-Log "Waiting ${StartupDelaySeconds}s for Windows boot & background services..."
  Start-Sleep -Seconds $StartupDelaySeconds
}

# Set process priority below normal so startup never impacts desktop responsiveness
try {
  [System.Diagnostics.Process]::GetCurrentProcess().PriorityClass = [System.Diagnostics.ProcessPriorityClass]::BelowNormal
} catch {}

$Updated = $false
if (-not $SkipUpdate) {
  try {
    $branch = (git rev-parse --abbrev-ref HEAD 2>$null).Trim()
    if ($branch -eq "main") {
      Write-Log "Checking origin/main for updates..."
      git fetch origin main 2>&1 | Out-Null
      $localSha = (git rev-parse HEAD 2>$null).Trim()
      $remoteSha = (git rev-parse origin/main 2>$null).Trim()
      if ($localSha -and $remoteSha -and ($localSha -ne $remoteSha)) {
        $behindCount = (git rev-list --count "HEAD..origin/main" 2>$null).Trim()
        if ([int]$behindCount -gt 0) {
          Write-Log "New commits on origin/main ($behindCount behind). Pulling..."
          $changedFiles = git diff --name-only "$localSha..$remoteSha" 2>$null
          git pull --rebase --autostash origin main 2>&1 | ForEach-Object { Write-Log "  [git] $_" }
          if ($LASTEXITCODE -eq 0) {
            $Updated = $true
            if ($changedFiles -match "package-lock\.json") {
              Write-Log "package-lock.json changed; running npm install..."
              cmd /c npm install 2>&1 | ForEach-Object { Write-Log "  [npm] $_" }
            }
          } else {
            Write-Log "git pull failed (exit $LASTEXITCODE); continuing with current local build."
          }
        } else {
          Write-Log "Local main is up to date with origin/main."
        }
      }
    } else {
      Write-Log "Current branch is '$branch' (not main); skipping auto-pull."
    }
  } catch {
    Write-Log "Auto-update check failed: $($_.Exception.Message)"
  }
}

$ElectronMain = Join-Path $RepoRoot "dist\electron\electron\main.js"
$RendererIndex = Join-Path $RepoRoot "dist\renderer\index.html"
$WebManifest = Join-Path $RepoRoot "dist\web\web-manifest.json"
$CliMain = Join-Path $RepoRoot "dist\cli\cli\main.js"

$NeedsBuild = $Updated -or -not (
  (Test-Path $ElectronMain) -and
  (Test-Path $RendererIndex) -and
  (Test-Path $WebManifest) -and
  (Test-Path $CliMain)
)

if ($NeedsBuild) {
  Write-Log "Building standalone bundles (electron, react, web, cli)..."
  foreach ($step in @("build:electron", "build:react", "build:web", "build:cli")) {
    Write-Log "Running npm run $step..."
    cmd /c "npm run $step" 2>&1 | ForEach-Object { Write-Log "  [$step] $_" }
    if ($LASTEXITCODE -ne 0) {
      Write-Log "Build step $step failed with code $LASTEXITCODE."
      break
    }
  }
}

if ($Restart -and (Test-TcpPort -Port 18789)) {
  Write-Log "Restart requested; stopping existing CoWork OS Electron processes..."
  Get-CimInstance Win32_Process -Filter "Name='electron.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like "*CoWork-OS*" } |
    ForEach-Object {
      try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {}
    }
  Start-Sleep -Seconds 2
}

if (-not (Test-TcpPort -Port 18789)) {
  # Pre-boot RAM headroom check (wait up to 30s if host RAM >= 90% so Windows stays stable)
  for ($waitIdx = 0; $waitIdx -lt 6; $waitIdx++) {
    try {
      $osInfo = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
      if ($osInfo -and $osInfo.TotalVisibleMemorySize -gt 0) {
        $usedPct = [math]::Round((($osInfo.TotalVisibleMemorySize - $osInfo.FreePhysicalMemory) / $osInfo.TotalVisibleMemorySize) * 100, 1)
        if ($usedPct -lt 90) { break }
        Write-Log "Host RAM is saturated ($usedPct%). Waiting 5s before launch..."
        Start-Sleep -Seconds 5
      } else { break }
    } catch { break }
  }

  Write-Log "Starting CoWork OS standalone Electron + Control Plane + Web UI..."
  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  $env:NODE_ENV = "production"
  if (-not $env:NODE_OPTIONS) { $env:NODE_OPTIONS = "--max-old-space-size=4096" }

  $EnvFile = Join-Path $RepoRoot ".env.standalone"
  if (-not (Test-Path $EnvFile)) { $EnvFile = Join-Path $RepoRoot ".env" }
  if (Test-Path $EnvFile) {
    Get-Content $EnvFile | ForEach-Object {
      $line = $_.Trim()
      if ($line -and -not $line.StartsWith("#")) {
        $eqIdx = $line.IndexOf("=")
        if ($eqIdx -gt 0) {
          $k = $line.Substring(0, $eqIdx).Trim()
          $v = $line.Substring($eqIdx + 1).Trim()
          [Environment]::SetEnvironmentVariable($k, $v, "Process")
        }
      }
    }
    Write-Log "Loaded environment variables from $(Split-Path $EnvFile -Leaf)"
  }

  if (-not $env:COWORK_WEB_ENABLED) { $env:COWORK_WEB_ENABLED = "1" }
  if (-not $env:COWORK_LLM_PROVIDER) { $env:COWORK_LLM_PROVIDER = "ollama" }
  if (-not $env:OLLAMA_BASE_URL) { $env:OLLAMA_BASE_URL = "http://localhost:11434" }
  if (-not $env:OLLAMA_MODEL) { $env:OLLAMA_MODEL = "qwen2.5-coder:latest" }
  if (-not $env:COWORK_IMPORT_ENV_SETTINGS) { $env:COWORK_IMPORT_ENV_SETTINGS = "1" }
  if (-not $env:COWORK_IMPORT_ENV_SETTINGS_MODE) { $env:COWORK_IMPORT_ENV_SETTINGS_MODE = "merge" }

  $ElectronCmd = Join-Path $RepoRoot "node_modules\.bin\electron.cmd"
  $AppLogOut = Join-Path $LogDir "electron-stdout.log"
  $AppLogErr = Join-Path $LogDir "electron-stderr.log"
  if (Test-Path $ElectronCmd) {
    Start-Process -FilePath "cmd.exe" `
      -ArgumentList @("/c", "`"$ElectronCmd`" . --enable-control-plane") `
      -WorkingDirectory $RepoRoot `
      -RedirectStandardOutput $AppLogOut `
      -RedirectStandardError $AppLogErr `
      -WindowStyle Hidden
    Write-Log "Launched electron.cmd (logs in $LogDir)."
  } else {
    Write-Log "electron.cmd not found; falling back to npx electron."
    Start-Process -FilePath "cmd.exe" `
      -ArgumentList @("/c", "npx electron . --enable-control-plane") `
      -WorkingDirectory $RepoRoot `
      -WindowStyle Hidden
  }
} else {
  Write-Log "CoWork OS Control Plane already listening on port 18789."
}

if (-not $NoWidget) {
  $WidgetScript = Join-Path $RepoRoot "widget\cowork_widget.py"
  $PythonW = "C:\Python314\pythonw.exe"
  if ((Test-Path $WidgetScript) -and (Test-Path $PythonW) -and -not (Test-TcpPort -Port 18799)) {
    Start-Process -FilePath $PythonW -ArgumentList "`"$WidgetScript`"" -WorkingDirectory (Split-Path $WidgetScript)
    Write-Log "Launched CoWork OS desktop widget."
  }
}

Write-Log "Standalone launcher finished."
