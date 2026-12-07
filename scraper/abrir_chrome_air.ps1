# Abre o Chrome do agente AIR com depuração remota (porta 9222) e o perfil do agente.
# Entre no AIR nessa janela uma vez (botão "Entrar com login Alloha"). Depois, deixe-a aberta:
# a rodada do botão AIR anexa a ela e usa a página já logada, sem novo login.
$chrome = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $chrome) { Write-Error "Chrome não encontrado."; exit 1 }

$perfil = Join-Path $env:USERPROFILE "JarvisAir\perfil"
New-Item -ItemType Directory -Force -Path $perfil | Out-Null

Start-Process -FilePath $chrome -ArgumentList @(
  "--remote-debugging-port=9222",
  "`"--user-data-dir=$perfil`"",
  "https://air.sumicity.net.br/logistica/"
)
Write-Output "Chrome do agente AIR aberto (porta 9222). Entre no AIR nessa janela e deixe-a aberta."
