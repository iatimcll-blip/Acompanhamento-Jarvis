# Instala o espelho do OFS neste computador (Windows). Mensagens sem acento de proposito (PowerShell 5.1).
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$base = 'https://iatimcll-blip.github.io/Acompanhamento-Jarvis/scraper'
$dir = Join-Path $env:LOCALAPPDATA 'JarvisOfsEspelho'

$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $chrome) { Write-Host 'Instale o Google Chrome e rode este instalador de novo.' -ForegroundColor Yellow; return }
# Node.js: usa o do computador; se nao houver, baixa a copia oficial (nodejs.org) so para o agente,
# sem instalar no Windows e sem precisar de administrador. O arquivo e conferido pelo SHA256 oficial.
$ProgressPreference = 'SilentlyContinue'
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node -or [int]((& $node -p "process.versions.node.split('.')[0]")) -lt 18 -or -not (Get-Command npm -ErrorAction SilentlyContinue)) {
  $ver = 'v24.22.1'
  $nome = "node-$ver-win-x64"
  $node = Join-Path (Join-Path $dir $nome) 'node.exe'
  if (-not (Test-Path (Join-Path (Join-Path $dir $nome) 'npm.cmd'))) {
    Write-Host 'Baixando o Node.js (cerca de 36 MB, do site oficial nodejs.org)...'
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $zip = Join-Path $dir "$nome.zip"
    try {
      Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/$ver/$nome.zip" -OutFile $zip
      $somas = [string](Invoke-RestMethod -UseBasicParsing "https://nodejs.org/dist/$ver/SHASUMS256.txt")
    } catch {
      Write-Host 'Nao consegui baixar o Node.js. Confira se este computador acessa https://nodejs.org e rode de novo.' -ForegroundColor Yellow; return
    }
    $linha = $somas -split "`n" | Where-Object { $_.Trim().EndsWith("  $nome.zip") } | Select-Object -First 1
    $esperado = if ($linha) { $linha.Trim().Split(' ')[0] }
    if (-not $esperado -or (Get-FileHash $zip -Algorithm SHA256).Hash -ne $esperado) {
      Remove-Item $zip -Force
      Write-Host 'O arquivo do Node.js chegou incompleto ou alterado e foi apagado. Rode de novo.' -ForegroundColor Yellow; return
    }
    Write-Host 'Extraindo...'
    if (Test-Path (Join-Path $dir $nome)) { Remove-Item (Join-Path $dir $nome) -Recurse -Force }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $dir)
    Remove-Item $zip -Force
  }
}
$env:Path = (Split-Path $node) + ';' + $env:Path

New-Item -ItemType Directory -Force -Path $dir | Out-Null
foreach ($f in 'ofs_espelho.js') { Invoke-WebRequest -UseBasicParsing "$base/$f" -OutFile (Join-Path $dir $f) }
Set-Content -Path (Join-Path $dir 'package.json') -Encoding ascii -Value '{"name":"jarvis-ofs-espelho","private":true,"dependencies":{"playwright":"1.65.2"}}'
Push-Location $dir
$env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1'
cmd /c 'npm install --no-audit --no-fund'
$ok = $LASTEXITCODE -eq 0
Pop-Location
if (-not $ok) { Write-Host 'Falha ao instalar os componentes (npm). Confira a internet e rode de novo.' -ForegroundColor Yellow; return }

# inicia sozinho (sem janela) quando o Windows abrir
$script = Join-Path $dir 'ofs_espelho.js'
$vbs = Join-Path ([Environment]::GetFolderPath('Startup')) 'jarvis-ofs-espelho.vbs'
Set-Content -Path $vbs -Encoding Unicode -Value "CreateObject(""WScript.Shell"").Run """"""$node"""" """"$script"""""", 0, False"

Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*ofs_espelho.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Process wscript.exe -ArgumentList "`"$vbs`""
Start-Sleep -Seconds 4
if (Get-NetTCPConnection -LocalPort 47832 -State Listen -ErrorAction SilentlyContinue) {
  Write-Host 'Espelho do OFS instalado e rodando. Volte ao painel OFS e clique em Entrar no OFS.' -ForegroundColor Green
  Write-Host 'Se o navegador perguntar sobre acesso a rede local, clique em Permitir.'
} else {
  Write-Host 'Instalado, mas o agente nao respondeu. Reinicie o computador e tente de novo.' -ForegroundColor Yellow
}
Write-Host "Para desinstalar: apague $vbs e a pasta $dir"
