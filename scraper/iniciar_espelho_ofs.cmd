@echo off
rem Inicia o espelho do OFS deste computador (deixe esta janela aberta enquanto usar o painel OFS do Jarvis).
cd /d "%~dp0"
if not exist node_modules\playwright (
  echo Instalando dependencias...
  call npm install --no-audit --no-fund
)
node ofs_espelho.js
pause
