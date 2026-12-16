# Build PermTree: standalone binaries + Synology .spk packages.
#
#   .\build.ps1                     # build all arches, unsigned package user
#   .\build.ps1 -RunAsRoot          # same but runs as root (DSM 7 may refuse)
#   .\build.ps1 -Arch x86_64        # single arch
#   .\build.ps1 -SkipTests -NoSpk   # just the local binary

param(
    # Version is read from the VERSION file in the repository root (single
    # source of truth); -Version overrides it.
    [string]$Version = '',
    [string[]]$Arch = @('x86_64', 'armv8', 'armv7'),
    [switch]$RunAsRoot,
    [switch]$SkipTests,
    [switch]$NoSpk,
    [string]$GoExe = ''
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
Set-Location $root
if (-not $Version) { $Version = (Get-Content (Join-Path $root 'VERSION') -Raw).Trim() }
if (-not $GoExe) {
    $GoExe = Join-Path $root '.toolchain\go\bin\go.exe'
    if (-not (Test-Path $GoExe)) { $GoExe = 'go' }
}
$env:GOFLAGS = '-mod=mod'
if (-not $env:GOPROXY) { $env:GOPROXY = 'https://goproxy.cn,direct' }
# Keep the checksum database on: it cross-validates every downloaded module.
# Set GOSUMDB=off explicitly only if you know why you need to.
if (-not $env:GOSUMDB) { $env:GOSUMDB = 'sum.golang.org' }
$env:CGO_ENABLED = '0'

$dist = Join-Path $root 'dist'
$work = Join-Path $dist 'work'
New-Item -ItemType Directory -Force -Path $dist | Out-Null

function Log($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }

if (-not $SkipTests) {
    Log 'gofmt gate (must print nothing)'
    $gofmtExe = Join-Path (Split-Path $GoExe) 'gofmt.exe'
    if (-not (Test-Path $gofmtExe)) { $gofmtExe = 'gofmt' }
    $fmtIssues = & $gofmtExe -l main.go internal tools 2>$null
    if ($LASTEXITCODE -ne 0 -or $fmtIssues) { throw "gofmt failed for: $fmtIssues" }
    Log 'go test ./...'
    & $GoExe test ./... 2>&1 | Write-Host
    if ($LASTEXITCODE -ne 0) { throw 'tests failed' }
    Log 'node tests/shell.test.mjs'
    node (Join-Path $root 'tests\shell.test.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'shell test failed' }
}
# Local binary for the current platform (handy for demo / SSH mode)
Log 'building local binary (build\permtree.exe)'
New-Item -ItemType Directory -Force -Path (Join-Path $root 'build') | Out-Null
Push-Location $root
try {
    $env:GOOS = 'windows'; $env:GOARCH = 'amd64'
    & $GoExe build -trimpath -ldflags "-s -w -X main.version=$Version" -o (Join-Path $root 'build\permtree.exe') .
    if ($LASTEXITCODE -ne 0) { throw 'local build failed' }
} finally { Pop-Location }

if ($NoSpk) { Log 'done (-NoSpk)'; exit 0 }

# mkspk (runs on the build host)
Log 'building mkspk'
$mkspk = Join-Path $dist 'mkspk.exe'
$env:GOOS = 'windows'; $env:GOARCH = 'amd64'
& $GoExe build -trimpath -o $mkspk ./tools/mkspk
if ($LASTEXITCODE -ne 0) { throw 'mkspk build failed' }


# Icons
Log 'generating icons'
node (Join-Path $root 'tools\make-icons.mjs') | Out-Null

$archMap = @{
    x86_64 = @{ Go = 'amd64'; GoArm = '' }
    armv8  = @{ Go = 'arm64'; GoArm = '' }
    armv7  = @{ Go = 'arm';   GoArm = '7' }
}

$suffix = if ($RunAsRoot) { '-root' } else { '' }

if (Test-Path $work) { Remove-Item -Recurse -Force $work }

foreach ($a in $Arch) {
    if (-not $archMap.ContainsKey($a)) { throw "unknown arch $a" }
    $map = $archMap[$a]
    Log "packaging $a"
    $base = Join-Path $work $a
    $payload = Join-Path $base 'payload'
    $stage = Join-Path $base 'stage'
    New-Item -ItemType Directory -Force -Path (Join-Path $payload 'bin') | Out-Null
    New-Item -ItemType Directory -Force -Path $stage | Out-Null

    Push-Location $root
    try {
        $env:GOOS = 'linux'; $env:GOARCH = $map.Go
        if ($map.GoArm) { $env:GOARM = $map.GoArm } else { Remove-Item Env:\GOARM -ErrorAction SilentlyContinue }
        & $GoExe build -trimpath -ldflags "-s -w -X main.version=$Version" -o (Join-Path $payload 'bin\permtree') .
        if ($LASTEXITCODE -ne 0) { throw "build failed for $a" }
    } finally { Pop-Location }

    Copy-Item (Join-Path $root 'LICENSE') (Join-Path $payload 'LICENSE') -Force
    Copy-Item (Join-Path $root 'spk\NOTICE.txt') (Join-Path $payload 'README.txt') -Force

    # ui/: versioned shell filename so DSM/browser caches never serve an old build
    $uiDst = Join-Path $payload 'ui'
    New-Item -ItemType Directory -Force -Path $uiDst | Out-Null
    Copy-Item (Join-Path $root 'spk\ui\images') (Join-Path $uiDst 'images') -Recurse -Force
    Copy-Item (Join-Path $root 'spk\ui\api.cgi') (Join-Path $uiDst 'api.cgi') -Force
    $shellJs = "app-$Version.js"
    Copy-Item (Join-Path $root 'spk\ui\app.js') (Join-Path $uiDst $shellJs) -Force
    $cfg = [IO.File]::ReadAllText((Join-Path $root 'spk\ui\config.tmpl'), [Text.Encoding]::UTF8)
    $cfg = $cfg.Replace('__SHELL_JS__', $shellJs)
    [IO.File]::WriteAllText((Join-Path $uiDst 'config'), $cfg, (New-Object System.Text.UTF8Encoding($false)))

    $wwwDst = Join-Path $uiDst 'www'
    New-Item -ItemType Directory -Force -Path $wwwDst | Out-Null
    Copy-Item (Join-Path $root 'web\*') $wwwDst -Recurse -Force
    $idxPath = Join-Path $wwwDst 'index.html'
    $idx = [IO.File]::ReadAllText($idxPath, [Text.Encoding]::UTF8).Replace('__VERSION__', $Version)
    [IO.File]::WriteAllText($idxPath, $idx, (New-Object System.Text.UTF8Encoding($false)))

    # inner payload -> package.tgz
    & $mkspk -inner -in $payload -out (Join-Path $stage 'package.tgz')
    if ($LASTEXITCODE -ne 0) { throw 'mkspk (inner) failed' }

    # outer files
    $infoText = [IO.File]::ReadAllText((Join-Path $root 'spk\INFO.tmpl'), [Text.Encoding]::UTF8)
    $infoText = $infoText.Replace('__VERSION__', $Version).Replace('__ARCH__', $a).Replace('__MAINTAINER__', 'PermTree')
    [IO.File]::WriteAllText((Join-Path $stage 'INFO'), $infoText, (New-Object System.Text.UTF8Encoding($false)))
    Copy-Item (Join-Path $root 'spk\scripts') $stage -Recurse -Force
    Copy-Item (Join-Path $root 'spk\WIZARD_UIFILES') $stage -Recurse -Force
    New-Item -ItemType Directory -Force -Path (Join-Path $stage 'conf') | Out-Null
    if ($RunAsRoot) {
        Copy-Item (Join-Path $root 'spk\conf\privilege.root') (Join-Path $stage 'conf\privilege') -Force
    } else {
        Copy-Item (Join-Path $root 'spk\conf\privilege') (Join-Path $stage 'conf\privilege') -Force
    }
    Copy-Item (Join-Path $root 'spk\PACKAGE_ICON.PNG') $stage -Force
    Copy-Item (Join-Path $root 'spk\PACKAGE_ICON_256.PNG') $stage -Force
    Copy-Item (Join-Path $root 'LICENSE') (Join-Path $stage 'LICENSE') -Force

    $outFile = Join-Path $dist "permtree-$Version-$a$suffix.spk"
    Push-Location $root
    try {
        & $mkspk -in $stage -out $outFile
        if ($LASTEXITCODE -ne 0) { throw 'mkspk (outer) failed' }
    } finally { Pop-Location }
}

Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue

# Gate: every produced .spk must pass the structural verification before it
# can be considered a build result.
if (-not $SkipTests) {
    Log 'verify-spk'
    node (Join-Path $root 'tests\verify-spk.mjs') (Get-ChildItem $dist -Filter '*.spk' | ForEach-Object { $_.FullName })
    if ($LASTEXITCODE -ne 0) { throw 'verify-spk failed' }
}

Log "done. packages in $dist"
Get-ChildItem $dist -Filter '*.spk' | ForEach-Object { "    {0}  ({1:N1} MB)" -f $_.Name, ($_.Length / 1MB) }
