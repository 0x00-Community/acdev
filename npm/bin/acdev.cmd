@echo off
setlocal DisableDelayedExpansion
if not defined ACDEV_RUNTIME set "ACDEV_RUNTIME=%~dp0..\libexec\acde.exe"
if not exist "%ACDEV_RUNTIME%" (
  echo acdev: no executable acde runtime at "%ACDEV_RUNTIME%"; install acdev 2.0 or set ACDEV_RUNTIME 1>&2
  exit /b 1
)
set "ACDEV_CLI_ROOT=%~dp0..\lib\acdev"
if not exist "%ACDEV_CLI_ROOT%\" set "ACDEV_CLI_ROOT=%~dp0.."
"%ACDEV_RUNTIME%" cli %*
exit /b %ERRORLEVEL%
