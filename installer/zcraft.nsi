; ============================================================
; ZCraft · Windows installer
; ============================================================
Unicode true
ManifestDPIAware true
SetCompressor /SOLID lzma
SetCompressorDictSize 64

!define APPNAME   "ZCraft"
!define FULLNAME  "ZCraft Embedded AI Agent"
!define COMPANY   "ZCraft"
!ifndef VERSION
  !define VERSION "1.0.0"
!endif
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ZCraft"

Name "${FULLNAME}"
OutFile "ZCraft-Setup-${VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\ZCraft"
InstallDirRegKey HKCU "Software\ZCraft" "InstallDir"
RequestExecutionLevel user
BrandingText "${COMPANY} · Embedded AI Agent"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${FULLNAME}"
VIAddVersionKey "CompanyName" "${COMPANY}"
VIAddVersionKey "FileDescription" "${FULLNAME} 安装程序"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "© ${COMPANY}"

!include "MUI2.nsh"
!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!define MUI_ABORTWARNING
!define MUI_WELCOMEFINISHPAGE_BITMAP "welcome.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "welcome.bmp"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP "header.bmp"
!define MUI_WELCOMEPAGE_TITLE "欢迎安装 ${FULLNAME}"
!define MUI_WELCOMEPAGE_TEXT "ZCraft 是专注于嵌入式开发的 AI 编程助手：$\r$\n$\r$\n  · 描述需求，AI 帮你写代码、编译、下载、串口验证$\r$\n  · 支持 Keil 与内置 GCC 工具链$\r$\n  · 串口助手、波形、计算器、驱动库、芯片资料$\r$\n$\r$\n安装大约需要 1 分钟，不需要管理员权限。$\r$\n$\r$\n点击「下一步」继续。"
!define MUI_FINISHPAGE_RUN "$INSTDIR\ZCraft.exe"
!define MUI_FINISHPAGE_RUN_TEXT "立即启动 ZCraft"
!define MUI_FINISHPAGE_TITLE "安装完成"
!define MUI_FINISHPAGE_TEXT "${FULLNAME} 已安装到你的电脑。$\r$\n$\r$\n桌面上已经创建了快捷方式，首次启动时在「设置 → AI 接口」里填写你自己的 AI 接口地址和 Key 即可开始使用。"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  ; 关闭正在运行的旧版本，避免文件被占用
  nsExec::Exec 'taskkill /IM ZCraft.exe /F'
  nsExec::Exec 'taskkill /IM claude.exe /F /FI "MODULES eq ZCraft*"'
FunctionEnd

Section "ZCraft" SecMain
  SectionIn RO
  SetOutPath "$INSTDIR"
  ; 升级时先清掉旧的程序文件（不影响用户数据，用户数据在 %APPDATA%\ZCraft）
  RMDir /r "$INSTDIR\resources"
  File /r "..\app\dist\win-unpacked\*.*"

  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\ZCraft" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayName" "${FULLNAME}"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayIcon" "$INSTDIR\ZCraft.exe"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTKEY}" "Publisher" "${COMPANY}"
  WriteRegStr HKCU "${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNINSTKEY}" "EstimatedSize" 780000

  CreateShortCut "$DESKTOP\${FULLNAME}.lnk" "$INSTDIR\ZCraft.exe" "" "$INSTDIR\ZCraft.exe" 0
  CreateDirectory "$SMPROGRAMS\ZCraft"
  CreateShortCut "$SMPROGRAMS\ZCraft\${FULLNAME}.lnk" "$INSTDIR\ZCraft.exe" "" "$INSTDIR\ZCraft.exe" 0
  CreateShortCut "$SMPROGRAMS\ZCraft\卸载 ZCraft.lnk" "$INSTDIR\Uninstall.exe"
SectionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /IM ZCraft.exe /F'
  Delete "$DESKTOP\${FULLNAME}.lnk"
  RMDir /r "$SMPROGRAMS\ZCraft"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINSTKEY}"
  DeleteRegKey HKCU "Software\ZCraft"
  ; 用户的对话和项目记录保存在 %APPDATA%\ZCraft，卸载时保留，重新安装后可继续使用
SectionEnd
