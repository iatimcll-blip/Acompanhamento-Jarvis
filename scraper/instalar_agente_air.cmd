@echo off
echo Instalando o agente AIR do Jarvis neste computador...
powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol='Tls12'; irm https://iatimcll-blip.github.io/Acompanhamento-Jarvis/scraper/instalar_agente_air.ps1 | iex"
pause
