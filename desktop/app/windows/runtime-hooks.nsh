; Tauri copies the desktop app. The staged Python owns the runtime transaction.
!define BITCADENCE_RUNTIME_SOURCE "${__FILEDIR__}\..\..\..\src\mco\runtime"
!define BITCADENCE_RUNTIME_PAYLOAD "${__FILEDIR__}\..\bitcadence-runtime"

!macro BITCADENCE_RUN_RUNTIME command failure
  nsExec::ExecToStack '${command}'
  Pop $0
  Pop $1
  DetailPrint "$1"
  ${If} $0 != "0"
    ClearErrors
    FileOpen $2 "$TEMP\BitCadence-runtime-setup.log" w
    ${IfNot} ${Errors}
      FileWriteUTF16LE $2 "${failure} (exit $0)$\r$\n$1"
      FileClose $2
      MessageBox MB_ICONSTOP "${failure} Details are in $TEMP\BitCadence-runtime-setup.log." /SD IDOK
    ${Else}
      MessageBox MB_ICONSTOP "${failure}$\r$\n$1" /SD IDOK
    ${EndIf}
    SetErrorLevel 1
    Abort
  ${EndIf}
!macroend

!macro BITCADENCE_PREFLIGHT
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File /oname=bootstrap-task.ps1 "${BITCADENCE_RUNTIME_SOURCE}\bootstrap-task.ps1"
  SetOutPath "$INSTDIR"
  !insertmacro BITCADENCE_RUN_RUNTIME \
    '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\bootstrap-task.ps1" -InstallerCommand "$INSTDIR\bitcadence-runtime\pythonw.exe"' \
    "Unable to verify the BitCadence sign-in task."
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro BITCADENCE_PREFLIGHT
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Keep the old runtime intact during file extraction and any NSIS copy failure.
  SetOutPath "$PLUGINSDIR\bitcadence-runtime"
  File /r "${BITCADENCE_RUNTIME_PAYLOAD}\*.*"
  SetOutPath "$INSTDIR"
  !insertmacro BITCADENCE_RUN_RUNTIME \
    '"$PLUGINSDIR\bitcadence-runtime\python.exe" -B -m mco.runtime.installer install --bundle "$INSTDIR\bitcadence-runtime"' \
    "BitCadence runtime installation failed."
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} ${FileExists} "$INSTDIR\bitcadence-runtime\python.exe"
    !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
    !insertmacro BITCADENCE_RUN_RUNTIME \
      '"$INSTDIR\bitcadence-runtime\python.exe" -B -m mco.runtime.installer uninstall' \
      "BitCadence runtime removal failed."
  ${EndIf}
  RMDir /r "$INSTDIR\bitcadence-runtime"
  RMDir /r "$INSTDIR\bitcadence-runtime.previous"
!macroend
