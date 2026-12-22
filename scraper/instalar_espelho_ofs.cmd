@echo off
echo Instalando o espelho do OFS do Jarvis neste computador...
powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol='Tls12'; irm https://iatimcll-blip.github.io/Acompanhamento-Jarvis/scraper/instalar_espelho_ofs.ps1 | iex"
pause
