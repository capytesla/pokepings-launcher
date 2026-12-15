; Included by electron-builder into the installer and the uninstaller.

; Always install for the current user, so Windows never asks for an administrator.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; Runs before the program files are removed. Updates and silent uninstalls never ask and keep the data.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Do you also want to delete your browsers, with their saved logins, and your settings?$\r$\n$\r$\nChoose No to keep them in case you install ${PRODUCT_NAME} again." /SD IDNO IDNO keepData
    RMDir /r "$APPDATA\${PRODUCT_FILENAME}"
    keepData:
  ${endIf}
!macroend
