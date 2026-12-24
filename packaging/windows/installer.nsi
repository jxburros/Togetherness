; The Windows installer: the release zip plus a copy of Node.js, installed for
; the current user only, so neither it nor in-app updates need administrator
; rights. Built by scripts/installer.mjs, which defines VERSION, STAGE, ICON and OUTPUT.
;
;   Togetherness-Setup-<version>.exe /S /D=C:\some folder     (silent; /D last, no quotes)
Unicode true
SetCompressor /SOLID lzma
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "WinVer.nsh"
!include "x64.nsh"

!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Togetherness"

Name "Togetherness"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\Togetherness"
RequestExecutionLevel user
ManifestDPIAware true
BrandingText "Togetherness ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Togetherness"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "FileDescription" "Togetherness Setup"
VIAddVersionKey "LegalCopyright" "MIT License"

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Start Togetherness"
!define MUI_FINISHPAGE_RUN_FUNCTION StartApp
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

; Windows will not open a program for writing while it runs.
!macro WAIT_UNTIL_CLOSED
  ${Do}
    ${IfNot} ${FileExists} "$INSTDIR\runtime\node.exe"
      ${ExitDo}
    ${EndIf}
    ClearErrors
    FileOpen $0 "$INSTDIR\runtime\node.exe" a
    ${IfNot} ${Errors}
      FileClose $0
      ${ExitDo}
    ${EndIf}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Togetherness is running. Choose Quit on its Settings page (or close its window, if it has one), then choose Retry. Your data is kept." /SD IDCANCEL IDRETRY +3
    SetErrorLevel 2
    Quit
  ${Loop}
!macroend

Function .onInit
  ${IfNot} ${AtLeastWin10}
  ${OrIfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "Togetherness needs 64-bit Windows 10 or newer." /SD IDOK
    SetErrorLevel 3
    Quit
  ${EndIf}
FunctionEnd

Function StartApp
  ExecShell "" "$SMPROGRAMS\Togetherness.lnk"
FunctionEnd

Section
  !insertmacro WAIT_UNTIL_CLOSED
  ; Program files only. Connections, agents and runs are in %APPDATA%\Togetherness.
  ${If} ${FileExists} "$INSTDIR\launcher.mjs"
    RMDir /r "$INSTDIR\versions"
    RMDir /r "$INSTDIR\runtime"
  ${EndIf}
  SetOutPath "$INSTDIR"
  File /r "${STAGE}/*"
  File "/oname=icon.ico" "${ICON}"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Togetherness.lnk" "$INSTDIR\Togetherness.cmd" "" "$INSTDIR\icon.ico" 0 SW_SHOWMINIMIZED
  ; No DisplayVersion: in-app updates would leave it out of date.
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "Togetherness"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "URLInfoAbout" "https://github.com/jxburros/Togetherness"
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  !insertmacro WAIT_UNTIL_CLOSED
  SetOutPath "$TEMP"
  ; Only what was installed, in case the folder holds anything else.
  RMDir /r "$INSTDIR\versions"
  RMDir /r "$INSTDIR\runtime"
  Delete "$INSTDIR\launcher.mjs"
  Delete "$INSTDIR\Togetherness.cmd"
  Delete "$INSTDIR\Togetherness-Server.cmd"
  Delete "$INSTDIR\current.json"
  Delete "$INSTDIR\current.json.new"
  Delete "$INSTDIR\togetherness.log"
  Delete "$INSTDIR\start-error.txt"
  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\Togetherness.lnk"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
SectionEnd
