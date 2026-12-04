Unicode true
!include "MUI2.nsh"
!include "x64.nsh"
!include "LogicLib.nsh"

Name "MMS · My Mail Secretary"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\MMS"
RequestExecutionLevel user
SetCompressor /SOLID lzma
BrandingText "MMS ${VERSION}"
ShowInstDetails show
ShowUninstDetails show
!define REGKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\MMS-MailSecretary"
!define CONTROL "$INSTDIR\app\scripts\server-control.ps1"
!define POWERSHELL "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
!define MUI_WELCOMEPAGE_TITLE "MMS ${VERSION} 설치"
!define MUI_WELCOMEPAGE_TEXT "이 PC에서 메일, 할 일, 일정과 메모를 관리합니다.$\r$\n$\r$\n현재 Windows 사용자에게 설치합니다. 설치 후 시작 메뉴에서 MMS 시작을 선택하세요."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Korean"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "64비트 Windows가 필요합니다."
    Abort
  ${EndIf}
FunctionEnd

Section "MMS"
  SetShellVarContext current
  IfFileExists "${CONTROL}" 0 installFiles
  nsExec::ExecToLog '"${POWERSHELL}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${CONTROL}" -Action Stop'
  Pop $0
  StrCmp $0 "0" installFiles
  Abort "실행 중인 MMS 서버를 종료한 뒤 다시 설치하세요."
  installFiles:
  SetOutPath "$INSTDIR\app"
  File /r "${PAYLOAD}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateDirectory "$SMPROGRAMS\MMS"
  CreateShortcut "$SMPROGRAMS\MMS\MMS 시작.lnk" "${POWERSHELL}" '-NoProfile -ExecutionPolicy Bypass -File "${CONTROL}" -Action Start -OpenBrowser' "$INSTDIR\Uninstall.exe" 0 SW_SHOWMINIMIZED
  CreateShortcut "$SMPROGRAMS\MMS\MMS 종료.lnk" "${POWERSHELL}" '-NoProfile -ExecutionPolicy Bypass -File "${CONTROL}" -Action Stop' "$INSTDIR\Uninstall.exe" 0 SW_SHOWMINIMIZED
  CreateShortcut "$SMPROGRAMS\MMS\MMS 웹메일 연결.lnk" "$INSTDIR\app\runtime\node.exe" '"$INSTDIR\app\bin\mms.mjs" webmail'
  WriteRegStr HKCU "${REGKEY}" "DisplayName" "MMS · My Mail Secretary"
  WriteRegStr HKCU "${REGKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${REGKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${REGKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${REGKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${REGKEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  IfFileExists "${CONTROL}" 0 removeFiles
  nsExec::ExecToLog '"${POWERSHELL}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${CONTROL}" -Action Stop'
  Pop $0
  StrCmp $0 "0" removeFiles
  Abort "MMS 서버를 종료한 뒤 다시 시도하세요."
  removeFiles:
  !include "${DELETE_FILES}"
  Delete "$SMPROGRAMS\MMS\MMS 시작.lnk"
  Delete "$SMPROGRAMS\MMS\MMS 종료.lnk"
  Delete "$SMPROGRAMS\MMS\MMS 웹메일 연결.lnk"
  RMDir "$SMPROGRAMS\MMS"
  DeleteRegKey HKCU "${REGKEY}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd

