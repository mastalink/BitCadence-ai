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
python -c "import sys, struct; assert sys.version_info[:2] == (3, 14) and struct.calcsize('P') == 8"
try {
    Invoke-WebRequest "https://www.python.org/ftp/python/$version/python-$version-embed-amd64.zip" -OutFile $zip
    if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) {
        throw 'The embedded Python download failed SHA-256 verification.'
    }
    Expand-Archive -LiteralPath $zip -DestinationPath $payload
} finally {
    Remove-Item -LiteralPath $zip -ErrorAction SilentlyContinue
}

# Install wheels with the build interpreter. The bundled interpreter has no pip or user site.
python -m pip install --disable-pip-version-check --no-compile --only-binary=:all: --target "$payload/site-packages" $repo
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
@('python314.zip', '.', 'site-packages', 'installer-policy.zip', 'import site') |
    Set-Content -LiteralPath "$payload/python314._pth" -Encoding ascii
# A zip-based sitecustomize can disable bytecode without creating an untracked cache file itself.
python -c "from zipfile import ZipFile; import sys; z = ZipFile(sys.argv[1], 'w'); z.writestr('sitecustomize.py', 'import sys\nsys.dont_write_bytecode = True\n'); z.close()" "$payload/installer-policy.zip"
& "$payload/python.exe" -c "import sys, mco.runtime.installer; assert sys.dont_write_bytecode"

Push-Location (Join-Path $PSScriptRoot 'app')
try {
    ../ui/node_modules/.bin/tauri.cmd build --ci --target x86_64-pc-windows-msvc --config tauri.installer.conf.json -- --locked
} finally {
    Pop-Location
}
