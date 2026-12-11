#define AppName "AndroS"
#define AppVersion "0.2.1"
#define AppExe "andros.exe"

[Setup]
AppId={{2DC4BA84-3CF6-4906-8C45-469AC601A2EE}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=AndroS
DefaultDirName={localappdata}\Programs\AndroS
DefaultGroupName=AndroS
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=dist
OutputBaseFilename=AndroS-Setup
ArchitecturesInstallIn64BitMode=x64
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\{#AppExe}

[Languages]
Name: "french"; MessagesFile: "compiler:Languages\French.isl"

[Tasks]
Name: "desktopicon"; Description: "Créer un raccourci sur le Bureau"; GroupDescription: "Raccourcis supplémentaires :"; Flags: unchecked

[Files]
Source: "target\release\{#AppExe}"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\AndroS"; Filename: "{app}\{#AppExe}"
Name: "{userdesktop}\AndroS"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExe}"; Description: "Lancer AndroS"; Flags: nowait postinstall skipifsilent
