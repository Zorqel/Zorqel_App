; Everything of a user is below this folder. A test of these lines sets another one.
!ifndef ZORQEL_DATA
  !define ZORQEL_DATA "$APPDATA\Zorqel"
!endif

; The model that runs on this device and its engine. They are large, so they are not in the folder that Windows may copy to other devices.
!ifndef ZORQEL_LARGE
  !define ZORQEL_LARGE "$LOCALAPPDATA\Zorqel"
!endif

!ifndef ZORQEL_DISM
  !define ZORQEL_DISM "$WINDIR\Sysnative\dism.exe"
  !define ZORQEL_RIGHTS "runas"
!endif

; Asked only when a person removes the app, never during an update or a silent uninstall.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    SetShellVarContext current
    !insertmacro removeZorqelData
  ${endIf}
!macroend

!macro removeZorqelData
  ; Zorqel is gone, so Windows must not try to start it.
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Zorqel"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "Zorqel"
  ; Packages and temporary files that Zorqel made for its tests. They are of no use without Zorqel.
  RMDir /r "${ZORQEL_DATA}\data\sandbox"
  ; Left by version 0.1.0, which could also turn on Windows Sandbox.
  RMDir /r "${ZORQEL_DATA}\data\clean"
  ; Only when Zorqel turned it on. Other programs or the user may need it by now, so this is a question too.
  ${if} ${FileExists} "${ZORQEL_DATA}\data\windows-sandbox-by-zorqel.txt"
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Zorqel turned on Windows Sandbox, a feature of Windows. Turn it off again?$\r$\n$\r$\nWindows asks for administrator rights, and it takes effect at the next restart. Choose No if you use Windows Sandbox yourself." /SD IDNO IDNO keepFeature
      ; The uninstaller is a 32-bit program, and this is the way to the real system folder.
      ExecShellWait "${ZORQEL_RIGHTS}" "${ZORQEL_DISM}" "/online /disable-feature /featurename:Containers-DisposableClientVM /norestart" SW_HIDE
      Delete "${ZORQEL_DATA}\data\windows-sandbox-by-zorqel.txt"
    keepFeature:
  ${endIf}
  ; Python, Node.js and Git that Zorqel got. Projects may still use them, so this is a question. Nothing else on the device was changed.
  ${if} ${FileExists} "${ZORQEL_DATA}\data\tools\*.*"
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete the tools that Zorqel got for your projects (Python, Node.js or Git)?$\r$\n$\r$\nPrograms that were made with them stop working, for example a project with a .venv folder. Choose No to keep them." /SD IDNO IDNO keepTools
      RMDir /r "${ZORQEL_DATA}\data\tools"
    keepTools:
  ${endIf}
  ; Only the folders that Zorqel makes there. A model on another drive, and files that the user already had, stay.
  ${if} ${FileExists} "${ZORQEL_LARGE}\s\*.*"
  ${orIf} ${FileExists} "${ZORQEL_LARGE}\models\*.*"
  ${orIf} ${FileExists} "${ZORQEL_LARGE}\voice\*.*"
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete the models on this device, their engine and the one for voice input? They can take more than 30 GB.$\r$\n$\r$\nA model that Zorqel put on another drive stays there, in the folder $\"Zorqel models$\". Model files that you already had stay too." /SD IDNO IDNO keepLarge
      RMDir /r "${ZORQEL_LARGE}\s"
      RMDir /r "${ZORQEL_LARGE}\models"
      RMDir /r "${ZORQEL_LARGE}\voice"
      RMDir "${ZORQEL_LARGE}"
    keepLarge:
  ${endIf}
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete your Zorqel chats, settings and saved keys?$\r$\n$\r$\nChoose No to keep them for a later installation." /SD IDNO IDNO keepData
    ; The answer about the tools counts here too.
    ${if} ${FileExists} "${ZORQEL_DATA}\data\tools\*.*"
      Rename "${ZORQEL_DATA}\data\tools" "${ZORQEL_DATA}-tools"
      RMDir /r "${ZORQEL_DATA}"
      CreateDirectory "${ZORQEL_DATA}\data"
      Rename "${ZORQEL_DATA}-tools" "${ZORQEL_DATA}\data\tools"
    ${else}
      RMDir /r "${ZORQEL_DATA}"
    ${endIf}
  keepData:
!macroend
