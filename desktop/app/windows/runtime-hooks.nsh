; Tauri's per-user installer owns the files; the Python hooks own the scheduled task.
!define BITCADENCE_RUNTIME_SOURCE "${__FILEDIR__}\..\..\..\src\mco\runtime"

!macro BITCADENCE_PREFLIGHT
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File /oname=bootstrap-task.ps1 "${BITCADENCE_RUNTIME_SOURCE}\bootstrap-task.ps1"
  SetOutPath "$INSTDIR"
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\bootstrap-task.ps1" -InstallerCommand "$INSTDIR\bitcadence-runtime\pythonw.exe"'
  Pop $0
  ${If} $0 != "0"
    SetErrorLevel 1
    MessageBox MB_ICONSTOP "Unable to verify the BitCadence sign-in task. If a standalone task exists, remove it before installing." /SD IDOK
    Abort
  ${EndIf}
!macroend

!macro BITCADENCE_RUNTIME operation
  nsExec::ExecToLog '"$INSTDIR\bitcadence-runtime\python.exe" -B -m mco.runtime.installer ${operation}'
  Pop $0
  ${If} $0 != "0"
    SetErrorLevel 1
    MessageBox MB_ICONSTOP "BitCadence runtime ${operation} failed. See the installer log for details." /SD IDOK
    Abort
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro BITCADENCE_PREFLIGHT
  ${If} ${FileExists} "$INSTDIR\bitcadence-runtime\python.exe"
    !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
    !insertmacro BITCADENCE_RUNTIME upgrade
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro BITCADENCE_RUNTIME install
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} ${FileExists} "$INSTDIR\bitcadence-runtime\python.exe"
    !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
    !insertmacro BITCADENCE_RUNTIME uninstall
  ${EndIf}
!macroend
