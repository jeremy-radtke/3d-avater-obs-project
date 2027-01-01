@echo off
cd /d "%~dp0"
title VTuber Engine
where py >nul 2>nul && (py -3 server.py %* & goto ende)
where python >nul 2>nul && (python server.py %* & goto ende)
echo Python 3.9 oder neuer fehlt. Bitte installieren und nochmal starten:
echo https://www.python.org/downloads/
:ende
if errorlevel 1 pause
