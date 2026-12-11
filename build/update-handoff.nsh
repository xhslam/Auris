; Admission, package verification, UAC, directory selection and application
; lock checks remain electron-builder's responsibility. Only suppress redundant
; installer pages on an explicit relaunch of an existing Auris installation.
; Older Auris versions request --updated --force-run without /S. New versions
; additionally request /S. Normal first installs and manual reinstalls keep UI.
!macro customInit
  ${If} ${isUpdated}
  ${AndIf} ${isForceRun}
  ${AndIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    SetSilent silent
  ${EndIf}
!macroend
