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

; The old "Electron" shortcut has the same app identity as Finora's. Deleting it after the
; installer wrote its own leaves a blank "Electron" taskbar button, so it has to go first. It goes
; only when it opens EXE: another program's, or one that cannot be read, stays.
; The target is read through the shell's COM interfaces, so no plugin is added. Resolve is never
; called: it may search the disk or ask the person.
!macro finoraRemoveElectronShortcut LINK EXE
  Push $0 ; IShellLinkW
  Push $1 ; IPersistFile
  Push $2 ; HRESULT
  Push $3 ; the target
  Push $4 ; LINK
  Push $5 ; EXE
  ; Through the stack, so an argument held in one of these registers is still read right.
  Push "${LINK}"
  Push "${EXE}"
  Pop $5
  Pop $4
  ${if} ${FileExists} "$4"
    ; CLSID_ShellLink, in process, IID_IShellLinkW
    System::Call 'ole32::CoCreateInstance(g "{00021401-0000-0000-C000-000000000046}", p 0, i 1, g "{000214F9-0000-0000-C000-000000000046}", *p .r0) i .r2'
    ; "==" compares text: a failed System::Call answers "error", which "=" would read as 0.
    ${if} $2 == 0
      ; QueryInterface for IID_IPersistFile
      System::Call '$0->0(g "{0000010B-0000-0000-C000-000000000046}", *p .r1) i .r2'
      ${if} $2 == 0
        System::Call '$1->5(w r4, i 0) i .r2' ; Load, STGM_READ
        ${if} $2 == 0
          System::Call '$0->3(w .r3, i ${NSIS_MAX_STRLEN}, p 0, i 0) i .r2' ; GetPath
          ; "==" also ignores letter case, as Windows paths do.
          ${if} $2 == 0
          ${andIf} $3 != ""
          ${andIf} $3 == $5
            Delete "$4"
          ${endIf}
        ${endIf}
        System::Call '$1->2()' ; Release
      ${endIf}
      System::Call '$0->2()' ; Release
    ${endIf}
  ${endIf}
  ; A leftover shortcut is never a reason to stop or flag the installation.
  ClearErrors
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

; An update keeps the old shortcut, which may still carry an old icon or lack the app identity, so
; the Start menu shortcut is rewritten with the packed icon. This runs after the template's own
; shortcut step, on a new install and on an update. The installer does not bring back a shortcut the
; person removed; the app does, at its next Windows alert (with alerts on), because Windows needs
; the shortcut to show the app's name.
!macro customInstall
  ; First, and also when the person removed Finora's own shortcut.
  !insertmacro finoraRemoveElectronShortcut "$SMPROGRAMS\Electron.lnk" "$appExe"
  ${if} ${FileExists} "$newStartMenuLink"
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$INSTDIR\resources\icon.ico" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${endIf}
  ; The template does not tell Windows after this point that shortcuts changed:
  ; SHCNE_ASSOCCHANGED, with SHCNF_FLUSH so it is delivered before the app can start.
  System::Call 'Shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'
!macroend
