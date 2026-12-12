#requires -Version 7.2
# Package a completed x64 NSIS build. No upload, signing, or installation.
[CmdletBinding()]
param([string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (!$IsWindows) { throw 'Build and package this release on Windows.' }
$repo = Split-Path -Parent $PSScriptRoot
$release = Join-Path $repo 'desktop/target/release'
$runtime = Join-Path $release 'runtime'
$version = (Get-Content -LiteralPath (Join-Path $repo 'package.json') -Raw | ConvertFrom-Json).version
$label = "Agent-Hub-Studio-$version-windows-x64"
$binary = Join-Path $release 'agent-hub-desktop.exe'
$installer = Join-Path $release "bundle/nsis/Agent Hub Studio_${version}_x64-setup.exe"
if (!$OutputDirectory) { $OutputDirectory = Join-Path $repo "desktop/target/studio-v$version" }
$output = [IO.Path]::GetFullPath($OutputDirectory)
$zipPath = Join-Path $output "$label.zip"
$setupPath = Join-Path $output "$label-setup.exe"
$checksums = Join-Path $output 'SHA256SUMS.txt'
foreach ($file in $zipPath, $setupPath, $checksums) {
    if (Test-Path -LiteralPath $file) { throw "Release asset already exists. Use a fresh folder for $file" }
}

node (Join-Path $PSScriptRoot 'studio-version.mjs')
if ($LASTEXITCODE) { throw 'Version check failed.' }
foreach ($executable in $binary, $installer) {
    $item = Get-Item -LiteralPath $executable
    if ($item.VersionInfo.ProductVersion -ne $version -or $item.VersionInfo.ProductName -ne 'Agent Hub Studio') {
        throw "Product or version mismatch in $executable"
    }
}
$manifest = [ordered]@{ 'agent-hub-desktop.exe' = $binary }
foreach ($file in 'LICENSE', 'CHANGELOG.md', 'docs/STUDIO.md', 'docs/studio-board.png') {
    $manifest[$file] = (Get-Item -LiteralPath (Join-Path $repo $file)).FullName
}

# Verify the staged payload against tracked source files. Do not copy any profile or local files.
$source = @(git -C $repo ls-files -- 'src/' 'LICENSE' 'package.json' 'mcp-stdio.mjs' 'cli.mjs')
if ($LASTEXITCODE -or $source.Count -lt 5) { throw 'Could not enumerate runtime sources.' }
$seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
foreach ($item in Get-ChildItem -LiteralPath $runtime -File -Recurse -Force) {
    $name = [IO.Path]::GetRelativePath($runtime, $item.FullName).Replace('\', '/')
    if ($name -eq '.gitignore') { continue }
    if ($source -cnotcontains $name -or $item.LinkType -or $name -match '(\.sqlite|\.token|\.env|\.log|\.pdb|hub\.config\.json)') {
        throw "Unexpected file in staged runtime: $name"
    }
    $expected = (Get-FileHash -LiteralPath (Join-Path $repo $name) -Algorithm SHA256).Hash
    if ((Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash -ne $expected) {
        throw "Rebuild the desktop runtime. Its copy of $name is stale."
    }
    $null = $seen.Add($name)
    $manifest["runtime/$name"] = $item.FullName
}
foreach ($name in $source) {
    if (!$seen.Contains($name)) { throw "Missing staged file: $name" }
}

$null = New-Item -ItemType Directory -Path $output -Force
$zip = [IO.Compression.ZipFile]::Open($zipPath, [IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($pair in $manifest.GetEnumerator()) {
        $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $pair.Value, "$label/$($pair.Key)", [IO.Compression.CompressionLevel]::Optimal)
    }
} finally {
    $zip.Dispose()
}
[IO.File]::Copy($installer, $setupPath, $false)
$lines = foreach ($file in $setupPath, $zipPath) {
    $digest = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
    "$digest  $([IO.Path]::GetFileName($file))"
}
[IO.File]::WriteAllText($checksums, ($lines -join "`n") + "`n", [Text.UTF8Encoding]::new($false))
$lines
