; Tauri's per-user installer owns the files; the Python hooks own the scheduled task.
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
