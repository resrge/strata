; Strata installer (Inno Setup 6 or 7)
; Normally compiled by build-installer.ps1, which passes AppVersion, AppBuild and SourceDir.

#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif
#ifndef AppBuild
  #define AppBuild "00000000"
#endif
#ifndef SourceDir
  #define SourceDir "..\dist\win-unpacked"
#endif

#define AppName "Strata"
#define AppExe "Strata.exe"
#define AppPublisher "resrge"
#define AppURL "https://github.com/resrge/strata"
#define AppUserModel "com.resrge.strata"
#define ProgId "Strata.Project"

[Setup]
; Keep this AppId the same forever so upgrades replace the old install
AppId={{8649759C-0CA2-4D89-90E3-333D1A4CC6A4}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} v{#AppVersion} build {#AppBuild}
VersionInfoVersion={#AppVersion}.0
VersionInfoProductTextVersion=v{#AppVersion} build {#AppBuild}
AppPublisher={#AppPublisher}
AppPublisherURL={#AppURL}
AppSupportURL={#AppURL}/issues
AppUpdatesURL={#AppURL}/releases
; Full install into C:\Program Files\Strata (asks for admin)
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
PrivilegesRequired=admin
; Show the full wizard: Welcome -> Install folder -> Start Menu folder -> Options -> Ready -> Finish
DisableWelcomePage=no
DisableDirPage=no
DisableProgramGroupPage=no
DisableReadyPage=no
AllowNoIcons=yes
UsePreviousAppDir=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir=Output
OutputBaseFilename=Strata-Setup-{#AppVersion}-build{#AppBuild}
SetupIconFile=..\build\icon.ico
WizardImageFile=..\build\installer-sidebar.bmp
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppName}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ChangesAssociations=yes
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "assocstrata"; Description: "Open .strata project files with Strata"; GroupDescription: "File types:"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
; AppUserModelID matches the app so Windows groups its taskbar button and notifications
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExe}"; AppUserModelID: "{#AppUserModel}"
Name: "{group}\Uninstall {#AppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon; AppUserModelID: "{#AppUserModel}"

[Registry]
; .strata projects open in Strata (optional task); images and PSDs offer "Open with > Strata"
Root: HKA; Subkey: "Software\Classes\.strata"; ValueType: string; ValueName: ""; ValueData: "{#ProgId}"; Flags: uninsdeletevalue; Tasks: assocstrata
Root: HKA; Subkey: "Software\Classes\.strata\OpenWithProgids"; ValueType: string; ValueName: "{#ProgId}"; ValueData: ""; Flags: uninsdeletevalue
Root: HKA; Subkey: "Software\Classes\{#ProgId}"; ValueType: string; ValueName: ""; ValueData: "Strata Project"; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\{#ProgId}\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: "{app}\{#AppExe},0"
Root: HKA; Subkey: "Software\Classes\{#ProgId}\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#AppExe}"" ""%1"""
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}"; ValueType: string; ValueName: "FriendlyAppName"; ValueData: "{#AppName}"; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#AppExe}"" ""%1"""
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}\SupportedTypes"; ValueType: string; ValueName: ".strata"; ValueData: ""
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}\SupportedTypes"; ValueType: string; ValueName: ".psd"; ValueData: ""
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}\SupportedTypes"; ValueType: string; ValueName: ".png"; ValueData: ""
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}\SupportedTypes"; ValueType: string; ValueName: ".jpg"; ValueData: ""
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}\SupportedTypes"; ValueType: string; ValueName: ".jpeg"; ValueData: ""
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}\SupportedTypes"; ValueType: string; ValueName: ".webp"; ValueData: ""
Root: HKA; Subkey: "Software\Classes\.psd\OpenWithProgids"; ValueType: string; ValueName: "{#ProgId}"; ValueData: ""; Flags: uninsdeletevalue
Root: HKA; Subkey: "Software\Classes\.png\OpenWithList\{#AppExe}"; ValueType: string; ValueName: ""; ValueData: ""; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\.jpg\OpenWithList\{#AppExe}"; ValueType: string; ValueName: ""; ValueData: ""; Flags: uninsdeletekey

[Run]
; Normal install: optional "Launch Strata" checkbox on the last page
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent
; In-app update (silent install with /RELAUNCH): reopen Strata when done
Filename: "{app}\{#AppExe}"; Flags: nowait runasoriginaluser; Check: ShouldRelaunch

[UninstallRun]
Filename: "{sys}\taskkill.exe"; Parameters: "/IM {#AppExe} /F"; Flags: runhidden; RunOnceId: "StopStrata"

[UninstallDelete]
; Settings live in %APPDATA%\Strata and your images wherever you saved them; neither is
; touched. Only leftovers in the install folder are removed.
Type: filesandordirs; Name: "{app}"

[Code]
const
  // Strata 0.13 to 0.16 used a per-user NSIS installer (in %LOCALAPPDATA%\Programs\Strata).
  OldUninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\a75f2c7e-0ffe-523d-8d90-2e2ebdfbc389';

function ShouldRelaunch: Boolean;
begin
  Result := WizardSilent and (Pos('/RELAUNCH', Uppercase(GetCmdTail)) > 0);
end;

// True while Strata.exe is running (tasklist | find, exit code 0 = found).
function StrataRunning: Boolean;
var
  ResultCode: Integer;
begin
  Result := Exec(ExpandConstant('{cmd}'), '/C tasklist /FI "IMAGENAME eq {#AppExe}" /NH | find /I "{#AppExe}" >nul', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) and (ResultCode = 0);
end;

// Remove an install made by the old per-user installer so there aren't two copies.
procedure RemoveOldInstall;
var
  Cmd, Exe, Params: String;
  ResultCode, Waited, Q: Integer;
begin
  if not RegQueryStringValue(HKCU, OldUninstallKey, 'QuietUninstallString', Cmd) then
  begin
    if not RegQueryStringValue(HKCU, OldUninstallKey, 'UninstallString', Cmd) then Exit;
    Cmd := Cmd + ' /S';
  end;
  Cmd := Trim(Cmd);
  if Copy(Cmd, 1, 1) = '"' then
  begin
    Delete(Cmd, 1, 1);
    Q := Pos('"', Cmd);
    if Q = 0 then Exit;
    Exe := Copy(Cmd, 1, Q - 1);
    Params := Trim(Copy(Cmd, Q + 1, Length(Cmd)));
  end else begin
    Q := Pos(' ', Cmd);
    if Q = 0 then begin Exe := Cmd; Params := ''; end
    else begin Exe := Copy(Cmd, 1, Q - 1); Params := Trim(Copy(Cmd, Q + 1, Length(Cmd))); end;
  end;
  if not FileExists(Exe) then Exit;
  Log('Removing the old per-user Strata install: ' + Exe + ' ' + Params);
  Exec(Exe, Params, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  // The NSIS uninstaller copies itself to a temp folder and returns at once: wait for it.
  Waited := 0;
  while RegKeyExists(HKCU, OldUninstallKey) and (Waited < 30000) do
  begin
    Sleep(500);
    Waited := Waited + 500;
  end;
end;

// Make sure Strata is closed so its files can be replaced. The in-app updater starts this
// installer and then quits, so give that up to 30 seconds before closing it by force.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode, Waited: Integer;
begin
  Waited := 0;
  while StrataRunning and (Waited < 30000) do
  begin
    Sleep(500);
    Waited := Waited + 500;
  end;
  if StrataRunning then
  begin
    Log('Strata still running after 30 s: closing it.');
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM {#AppExe} /F', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    Sleep(800);
  end;
  RemoveOldInstall;
  Result := '';
end;
