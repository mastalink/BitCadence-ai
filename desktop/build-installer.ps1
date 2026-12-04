# Build an unsigned Windows x64 bundle. This script never runs it.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$version = '3.14.3'
$expected = 'AD4961A479DEDBEB7C7D113253F8DB1B1935586B73C27488712BEEC4F2C894E6'
$repo = Split-Path $PSScriptRoot
$payload = Join-Path $PSScriptRoot 'app/bitcadence-runtime'
$zip = Join-Path ([IO.Path]::GetTempPath()) ([IO.Path]::GetRandomFileName() + '.zip')

if (Test-Path -LiteralPath $payload) {
    throw "The staging directory already exists. Use a fresh checkout for each bundle build."
}
python -c "import sys, sysconfig; assert sys.version_info[:2] == (3, 14) and sysconfig.get_platform() == 'win-amd64'"
try {
    Invoke-WebRequest "https://www.python.org/ftp/python/$version/python-$version-embed-amd64.zip" -OutFile $zip
    if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) {
        throw 'The embedded Python download failed SHA-256 verification.'
    }
    Expand-Archive -LiteralPath $zip -DestinationPath $payload
} finally {
    Remove-Item -LiteralPath $zip -ErrorAction SilentlyContinue
}

# Seed a private build environment with the verified backend. The embeddable
# runtime has no pip or user site, and the project build cannot resolve packages.
$buildEnv = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([IO.Path]::GetRandomFileName()))
try {
    python -m venv --without-pip $buildEnv.FullName
    $buildPython = Join-Path $buildEnv.FullName 'Scripts/python.exe'
    python -m pip --isolated --python $buildPython install --disable-pip-version-check --only-binary=:all: --require-hashes -r "$PSScriptRoot/installer-build.lock"
    python -m pip --isolated --python $buildPython install --disable-pip-version-check --no-compile --only-binary=:all: --require-hashes -r "$PSScriptRoot/installer-runtime.lock" --target "$payload/site-packages"
    python -m pip --isolated --python $buildPython install --disable-pip-version-check --no-compile --no-index --no-deps --no-build-isolation --target "$payload/site-packages" $repo
} finally {
    $tempRoot = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path.TrimEnd('\')
    $buildPath = (Resolve-Path -LiteralPath $buildEnv.FullName).Path
    if ((Split-Path -Parent $buildPath) -eq $tempRoot) {
        Remove-Item -LiteralPath $buildPath -Recurse -Force
    }
}
# pip records the checkout URL and embeds the build interpreter path in wrappers.
# The bundle invokes modules directly, so it ships neither kind of build metadata.
Get-ChildItem "$payload/site-packages" -Directory -Filter 'bitcadence-*.dist-info' | ForEach-Object {
    Remove-Item -LiteralPath (Join-Path $_.FullName 'direct_url.json') -ErrorAction SilentlyContinue
}
if (Test-Path -LiteralPath "$payload/site-packages/Scripts") {
    Get-ChildItem -LiteralPath "$payload/site-packages/Scripts" -File | Remove-Item
    Remove-Item -LiteralPath "$payload/site-packages/Scripts"
}
if (Test-Path -LiteralPath "$payload/site-packages/bin") {
    Get-ChildItem -LiteralPath "$payload/site-packages/bin" -File | Remove-Item
    Remove-Item -LiteralPath "$payload/site-packages/bin"
}
# Keep startup inside the bundled paths. Running site would load roaming
# user packages, so declare PyWin32's paths and colocate its native DLLs.
@('python314.zip', '.', 'site-packages', 'site-packages/win32', 'site-packages/win32/lib', 'site-packages/pythonwin') |
    Set-Content -LiteralPath "$payload/python314._pth" -Encoding ascii
Get-ChildItem -LiteralPath "$payload/site-packages/pywin32_system32" -Filter '*.dll' -File |
    Copy-Item -Destination $payload
& "$payload/python.exe" -B -c "import sys, pathlib, win32cred, mco.runtime.installer; root = pathlib.Path(sys.executable).parent; assert all(pathlib.Path(p).is_relative_to(root) for p in sys.path); assert pathlib.Path(win32cred.__file__).is_relative_to(root)"

# Tauri's normal maintenance page offers to run the old uninstaller first.
# Always replace an existing BitCadence runtime in place so it can be restored.
$template = Join-Path $PSScriptRoot 'app/windows/installer.generated.nsi'
$tauriTemplate = 'https://raw.githubusercontent.com/tauri-apps/tauri/tauri-cli-v2.12.6/crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi'
$templateHash = 'D00089D3B1A2C4A30D7B6E098079100CB8F25E980F84D4515ACA4597B95E967D'
if (Test-Path -LiteralPath $template) { throw 'The generated NSIS template already exists.' }
Invoke-WebRequest -Uri $tauriTemplate -OutFile $template
try {
    if ((Get-FileHash -LiteralPath $template -Algorithm SHA256).Hash -ne $templateHash) {
        throw 'The Tauri NSIS template failed SHA-256 verification.'
    }
    $page = 'Function PageReinstall'
    $inPlace = @'
Function PageReinstall
  ReadRegStr $R7 SHCTX "${MANUPRODUCTKEY}" ""
  ${If} $R7 != ""
    ${If} ${FileExists} "$R7\bitcadence-runtime\python.exe"
      Abort ; Skip the maintenance page for a bundled runtime.
    ${EndIf}
  ${EndIf}
'@
    $upstreamTemplate = [IO.File]::ReadAllText($template)
    $pageDefinition = '(?m)^' + [regex]::Escape($page) + '(?=\r?$)'
    if ([regex]::Matches($upstreamTemplate, $pageDefinition).Count -ne 1) {
        throw 'The pinned Tauri template changed its maintenance page definition.'
    }
    [IO.File]::WriteAllText($template, [regex]::Replace($upstreamTemplate, $pageDefinition, { param($match) $inPlace }))
    Push-Location (Join-Path $PSScriptRoot 'app')
    try {
        ../ui/node_modules/.bin/tauri.cmd build --ci --target x86_64-pc-windows-msvc --config tauri.installer.conf.json -- --locked
    } finally {
        Pop-Location
    }
} finally {
    Remove-Item -LiteralPath $template
}
