# Instala o agente AIR neste computador (Windows). Mensagens sem acento de proposito (PowerShell 5.1).
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$base = 'https://iatimcll-blip.github.io/Acompanhamento-Jarvis/scraper'
$dir = Join-Path $env:LOCALAPPDATA 'JarvisAirAgente'

$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $chrome) { Write-Host 'Instale o Google Chrome e rode este instalador de novo.' -ForegroundColor Yellow; return }
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node -or [int]((& $node -p "process.versions.node.split('.')[0]")) -lt 18) {
  Write-Host 'Falta o Node.js. Instale a versao LTS em https://nodejs.org e rode este instalador de novo.' -ForegroundColor Yellow; return
}

New-Item -ItemType Directory -Force -Path $dir | Out-Null
foreach ($f in 'air_export.js', 'air_local.js') { Invoke-WebRequest -UseBasicParsing "$base/$f" -OutFile (Join-Path $dir $f) }
Set-Content -Path (Join-Path $dir 'package.json') -Encoding ascii -Value '{"name":"jarvis-air-agente","private":true,"dependencies":{"playwright":"1.65.2"}}'
Push-Location $dir
$env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1'
cmd /c 'npm install --no-audit --no-fund'
$ok = $LASTEXITCODE -eq 0
Pop-Location
if (-not $ok) { Write-Host 'Falha ao instalar os componentes (npm). Confira a internet e rode de novo.' -ForegroundColor Yellow; return }

# inicia sozinho (sem janela) quando o Windows abrir
$script = Join-Path $dir 'air_local.js'
$vbs = Join-Path ([Environment]::GetFolderPath('Startup')) 'jarvis-air-agente.vbs'
Set-Content -Path $vbs -Encoding Unicode -Value "CreateObject(""WScript.Shell"").Run """"""$node"""" """"$script"""""", 0, False"

Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*air_local.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Process wscript.exe -ArgumentList "`"$vbs`""
Start-Sleep -Seconds 4
if (Get-NetTCPConnection -LocalPort 47831 -State Listen -ErrorAction SilentlyContinue) {
  Write-Host 'Agente AIR instalado e rodando. Volte ao painel e clique em Atualizar.' -ForegroundColor Green
  Write-Host 'Se o navegador perguntar sobre acesso a rede local, clique em Permitir.'
} else {
  Write-Host 'Instalado, mas o agente nao respondeu. Reinicie o computador e tente de novo.' -ForegroundColor Yellow
}
Write-Host "Para desinstalar: apague $vbs e a pasta $dir"
