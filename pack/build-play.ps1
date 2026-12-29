param(
  [Parameter(Mandatory = $true)]
  [string]$PlayFolder
)

$ErrorActionPreference = "Stop"
$src = Split-Path -Parent $PSScriptRoot
$play = $PlayFolder

if (-not (Test-Path $play)) {
  New-Item -ItemType Directory -Path $play | Out-Null
}

Push-Location $src
try {
  npx vite build --outDir (Join-Path $play "www") --emptyOutDir
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
finally {
  Pop-Location
}

$serverDest = Join-Path $play "server"
if (Test-Path $serverDest) {
  Remove-Item -LiteralPath $serverDest -Recurse -Force
}
New-Item -ItemType Directory -Path $serverDest | Out-Null
Copy-Item -Path (Join-Path $src "server\*") -Destination $serverDest -Recurse -Force
Get-ChildItem -Path $serverDest -Recurse -Filter "*.test.ts" | Remove-Item -Force

Copy-Item (Join-Path $src "config.example.json") (Join-Path $play "config.example.json") -Force
Copy-Item (Join-Path $PSScriptRoot "start.mjs") (Join-Path $play "start.mjs") -Force
$oldStarter = Join-Path $play "启动my-ai-game.bat"
if (Test-Path $oldStarter) {
  Remove-Item -LiteralPath $oldStarter -Force
}
Copy-Item (Join-Path $PSScriptRoot "启动ai-self-growing-rpg-world.bat") (Join-Path $play "启动ai-self-growing-rpg-world.bat") -Force
Copy-Item (Join-Path $PSScriptRoot "怎么玩.txt") (Join-Path $play "怎么玩.txt") -Force

$runtime = Join-Path $play "runtime"
if (-not (Test-Path $runtime)) {
  New-Item -ItemType Directory -Path $runtime | Out-Null
}
$node = (Get-Command node).Source
Copy-Item $node (Join-Path $runtime "node.exe") -Force

Write-Output "play_folder=$play"
Write-Output "kept_config=$(Test-Path (Join-Path $play 'config.json'))"
Write-Output "kept_data=$(Test-Path (Join-Path $play 'data'))"
