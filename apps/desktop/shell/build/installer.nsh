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
