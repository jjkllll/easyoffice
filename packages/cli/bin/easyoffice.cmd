@echo off
rem easyoffice launcher for the packaged Windows app: <install>\resources\cli\easyoffice.cmd
setlocal
set ELECTRON_RUN_AS_NODE=1
"%~dp0..\..\EasyOffice.exe" "%~dp0easyoffice.cjs" %*
endlocal
