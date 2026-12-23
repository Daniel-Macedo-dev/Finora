; Uninstall: ask about the user data only in an interactive uninstall that is not an update.
; Silent uninstall and updates keep the data. Default button: Nao (keep).
!macro customUnInstall
  ${ifNot} ${isUpdated}
  ${andIfNot} ${Silent}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Remover também os seus dados do Finora (contas, lançamentos, backups) em %LOCALAPPDATA%\Finora e %APPDATA%\Finora? Escolha Não para mantê-los." IDNO finoraKeepData
    RMDir /r "$LOCALAPPDATA\Finora"
    RMDir /r "$APPDATA\Finora"
    finoraKeepData:
  ${endIf}
!macroend

; Finora.exe carries Electron's icon (signAndEditExecutable: false), so the Start menu shortcut is
; rewritten with the packed one. This runs after the template's own shortcut step, on a new install
; and on an update (which keeps the old shortcut). A shortcut the person removed stays removed.
!macro customInstall
  ${if} ${FileExists} "$newStartMenuLink"
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$INSTDIR\resources\icon.ico" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${endIf}
!macroend
